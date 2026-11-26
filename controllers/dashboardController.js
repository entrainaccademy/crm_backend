import Lead from "../models/Lead.js";
import Followup from "../models/Followup.js";
import Call from "../models/Call.js";
import { applyAssignmentScope, isExecutive } from "../middleware/scope.js";

const day = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

// Send only widget data, never full CRM records.
export const getDashboardStats = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || "") || !/^\d{4}-\d{2}-\d{2}$/.test(endDate || "") || startDate > endDate) {
      return res.status(400).json({ success: false, message: "Choose a valid date range" });
    }
    const scope = {};
    applyAssignmentScope(req.user, scope);
    const [leads, followups, calls] = await Promise.all([
      Lead.find(scope).select("created createdAt status convertedAt updatedAt saleAt saleAmount activities assigned").lean(),
      Followup.find({ ...scope, completed: false }).select("date").lean(),
      Call.find(isExecutive(req.user) ? { $or: [{ assigned: req.user.name }, { executiveId: req.user._id }] } : {})
        .select("name phone assigned callTime callStatus callDate startedAt createdAt").lean(),
    ]);
    const inRange = (value) => Boolean(value && value >= startDate && value <= endDate);
    const salesByDay = new Map();
    let totalLeads = 0, added = 0, due = 0, overdue = 0, conversions = 0, sales = 0, revenue = 0;
    for (const lead of leads) {
      const created = day(lead.createdAt || lead.created);
      if (!created || created <= endDate) totalLeads++;
      if (inRange(created)) added++;
      if (["Won", "Converted", "Sale"].includes(lead.status) && inRange(day(lead.convertedAt || lead.updatedAt))) conversions++;
      if (lead.status === "Sale") {
        const activity = lead.activities?.find((entry) => entry.type === "status_change" && / to Sale$/.test(entry.text || ""));
        const sold = day(lead.saleAt || activity?.time || lead.convertedAt || lead.updatedAt);
        if (inRange(sold)) {
          sales++;
          revenue += Number(lead.saleAmount) || 0;
          salesByDay.set(sold, (salesByDay.get(sold) || 0) + (Number(lead.saleAmount) || 0));
        }
      }
    }
    for (const followup of followups) {
      const date = day(followup.date);
      if (inRange(date)) due++;
      else if (date && date < startDate) overdue++;
    }
    const periodCalls = calls.filter((call) => {
      const date = day(call.callDate === "Today" ? new Date() : call.callDate || call.startedAt || call.createdAt);
      return (!isExecutive(req.user) || call.assigned === req.user.name) && inRange(date);
    });
    res.json({ success: true, data: {
      totalLeads, leadsAddedToday: added, followupsToday: due, overdueFollowups: overdue,
      callsToday: periodCalls.length, convertedLeads: conversions, salesLeads: sales,
      totalAchievedSales: revenue, salesByDay: Object.fromEntries(salesByDay),
      recentCalls: periodCalls.slice(0, 5),
    } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
