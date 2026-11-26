import Lead from "../models/Lead.js";
import Followup from "../models/Followup.js";
import User from "../models/User.js";
import Course from "../models/Course.js";
import { notifyAssigneeSafely } from "../utils/assignmentNotification.js";
import { ensureLeadFollowup, refreshLeadNextFollowup } from "../utils/followupSchedule.js";
import { applyAssignmentScope, canAccessAssigned, canWorkAssigned, isExecutive, isSeller } from "../middleware/scope.js";
import { leadPhoneKey } from "../utils/leadPhone.js";

const duplicatePhoneMessage = "This phone number is already saved as a lead.";

const phoneAlreadyUsed = async (phoneKey, excludeId) => {
  if (!phoneKey) return false;
  const notCurrentLead = excludeId ? { _id: { $ne: excludeId } } : {};
  if (await Lead.exists({ ...notCurrentLead, phoneKey })) return true;

  // Records saved before phoneKey existed still need to block duplicates.
  const olderLeads = await Lead.find({
    ...notCurrentLead,
    phone: { $exists: true, $ne: "" },
    phoneKey: { $exists: false },
  }).select("phone").lean();
  return olderLeads.some((lead) => leadPhoneKey(lead.phone) === phoneKey);
};

const duplicatePhoneResponse = (res) => res.status(409).json({ success: false, code: "DUPLICATE_PHONE", message: duplicatePhoneMessage });

const validAssignee = (name) => User.exists({
  name,
  status: "Active",
  role: { $in: ["Team Lead", "Sales Executive"] },
});

const validLeadPhone = (phone, code, required = false) => {
  if (!phone) return !required;
  if (!/^\+[1-9]\d{0,2}$/.test(code || "")) return false;
  if (!String(phone).startsWith(code)) return false;
  const nationalNumber = String(phone).slice(code.length);
  return /^\d{4,14}$/.test(nationalNumber)
    && code.length - 1 + nationalNumber.length <= 15
    && (code !== "+91" || nationalNumber.length === 10);
};

// @desc    Get all leads with filters & search
// @route   GET /api/leads
export const getLeads = async (req, res) => {
  try {
    const {
      search,
      status,
      source,
      assigned,
      priority,
      service,
      startDate,
      endDate,
      sort = "-createdAt",
      page = 1,
      limit = 100,
    } = req.query;

    const query = {};

    if (search) {
      query.$or = [
        { name: { $regex: search, $options: "i" } },
        { phone: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { service: { $regex: search, $options: "i" } },
      ];
    }

    if (status && status !== "All") query.status = status;
    if (source && source !== "All") query.source = source;
    if (assigned && assigned !== "All") query.assigned = assigned;
    if (priority && priority !== "All") query.priority = priority;
    if (service && service !== "All") query.service = service;

    if (startDate && endDate) {
      query.date = { $gte: startDate, $lte: endDate };
    }

    applyAssignmentScope(req.user, query);
    const leads = await Lead.find(query)
      .sort(sort)
      .limit(Number(limit))
      .skip((Number(page) - 1) * Number(limit));

    const total = await Lead.countDocuments(query);

    res.json({
      success: true,
      count: leads.length,
      total,
      data: leads,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get single lead by ID
// @route   GET /api/leads/:id
export const getLeadById = async (req, res) => {
  try {
    const { id } = req.params;
    const query = isNaN(id) ? { _id: id } : { customId: Number(id) };
    const lead = await Lead.findOne(query);

    if (!lead) {
      return res.status(404).json({ success: false, message: "Lead not found" });
    }
    if (!canAccessAssigned(req.user, lead)) return res.status(403).json({ success: false, message: "Access denied" });

    res.json({ success: true, data: lead });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create a new lead
// @route   POST /api/leads
export const createLead = async (req, res) => {
  const creationRequestId = typeof req.body.creationRequestId === "string" ? req.body.creationRequestId.trim() : "";
  try {
    if (creationRequestId) {
      const existing = await Lead.findOne({ creationRequestId });
      if (existing) {
        if (!canAccessAssigned(req.user, existing)) return res.status(403).json({ success: false, message: "Access denied" });
        return res.json({ success: true, data: existing });
      }
    }
    const highestLead = await Lead.findOne().sort("-customId");
    const nextCustomId = (highestLead?.customId || 0) + 1;

    const leadData = {
      ...req.body,
      customId: req.body.customId || nextCustomId,
      created: req.body.created || new Date().toISOString().split("T")[0],
      date: req.body.date ?? "",
      creationRequestId: creationRequestId || undefined,
    };
    leadData.phoneKey = leadPhoneKey(leadData.phone) || undefined;
    if (leadData.phoneCountryCode && !validLeadPhone(leadData.phone, leadData.phoneCountryCode, true)) {
      return res.status(400).json({ success: false, message: "Enter a valid phone country code and number" });
    }
    if (leadData.whatsappCountryCode && !validLeadPhone(leadData.whatsapp, leadData.whatsappCountryCode)) {
      return res.status(400).json({ success: false, message: "Enter a valid WhatsApp country code and number" });
    }
    if (isSeller(req.user)) {
      leadData.assigned = req.user.name;
    }
    if (req.user.role === "Data Analytics Manager") {
      leadData.status = "";
      leadData.priority = "";
      leadData.date = "";
      leadData.time = "";
    }
    leadData.convertedAt = ["Converted", "Won", "Sale"].includes(leadData.status) ? new Date() : null;
    leadData.saleAt = leadData.status === "Sale" ? new Date() : null;
    if (!leadData.assigned || !await validAssignee(leadData.assigned)) {
      return res.status(400).json({ success: false, message: "Choose an active Team Lead or Sales Executive" });
    }
    if (!await Course.exists({ name: leadData.service, status: "Active" })) {
      return res.status(400).json({ success: false, message: "Choose an active course" });
    }
    if (await phoneAlreadyUsed(leadData.phoneKey)) return duplicatePhoneResponse(res);

    // If initial activity is not provided, add default
    if (!leadData.activities || leadData.activities.length === 0) {
      leadData.activities = [
        {
          text: `Lead created from ${leadData.source || "Website"}`,
          time: new Date().toLocaleString("en-US", {
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ];
      if (leadData.assigned && leadData.assigned !== "Unassigned") {
        leadData.activities.push({
          text: `Assigned to ${leadData.assigned}`,
          time: new Date().toLocaleString("en-US", {
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
        });
      }
    }

    const lead = await Lead.create(leadData);

    await ensureLeadFollowup(lead);
    await notifyAssigneeSafely([lead], lead.assigned, req.user);

    res.status(201).json({ success: true, data: lead });
  } catch (error) {
    if (error.code === 11000 && creationRequestId) {
      const existing = await Lead.findOne({ creationRequestId });
      if (existing) {
        if (!canAccessAssigned(req.user, existing)) return res.status(403).json({ success: false, message: "Access denied" });
        return res.json({ success: true, data: existing });
      }
    }
    if (error.code === 11000 && error.keyPattern?.phoneKey) return duplicatePhoneResponse(res);
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Update lead
// @route   PUT /api/leads/:id
export const updateLead = async (req, res) => {
  try {
    const { id } = req.params;
    const query = isNaN(id) ? { _id: id } : { customId: Number(id) };

    const oldLead = await Lead.findOne(query);
    if (!oldLead) {
      return res.status(404).json({ success: false, message: "Lead not found" });
    }
    if (!canAccessAssigned(req.user, oldLead)) return res.status(403).json({ success: false, message: "Access denied" });
    if (!canWorkAssigned(req.user, oldLead)) return res.status(403).json({ success: false, message: "Only your assigned leads can be changed" });

    const updates = { ...req.body };
    delete updates.phoneKey;
    const nextPhoneKey = updates.phone === undefined ? leadPhoneKey(oldLead.phone) : leadPhoneKey(updates.phone);
    const oldPhoneKey = leadPhoneKey(oldLead.phone);
    if (updates.phoneCountryCode && !validLeadPhone(updates.phone ?? oldLead.phone, updates.phoneCountryCode, true)) {
      return res.status(400).json({ success: false, message: "Enter a valid phone country code and number" });
    }
    if (updates.whatsappCountryCode && !validLeadPhone(updates.whatsapp ?? oldLead.whatsapp, updates.whatsappCountryCode)) {
      return res.status(400).json({ success: false, message: "Enter a valid WhatsApp country code and number" });
    }
    delete updates._id;
    delete updates.id;
    delete updates.customId;
    delete updates.creationRequestId;
    delete updates.createdAt;
    delete updates.updatedAt;
    delete updates.convertedAt;
    delete updates.saleAt;
    if (isSeller(req.user) && updates.assigned !== undefined && updates.assigned !== req.user.name) return res.status(403).json({ success: false, message: "Access denied" });
    if (updates.assigned && updates.assigned !== oldLead.assigned && !await validAssignee(updates.assigned)) return res.status(400).json({ success: false, message: "Choose an active Team Lead or Sales Executive" });
    if (updates.service !== undefined && updates.service !== oldLead.service && !await Course.exists({ name: updates.service, status: "Active" })) {
      return res.status(400).json({ success: false, message: "Choose an active course" });
    }
    if (updates.phone !== undefined && nextPhoneKey !== oldPhoneKey) {
      if (await phoneAlreadyUsed(nextPhoneKey, oldLead._id)) return duplicatePhoneResponse(res);
      updates.phoneKey = nextPhoneKey || null;
    }

    // Record activity if status changed
    if (updates.status && updates.status !== oldLead.status) {
      updates.saleAt = updates.status === "Sale" ? new Date() : null;
      updates.convertedAt = ["Converted", "Won", "Sale"].includes(updates.status)
        ? (["Converted", "Won", "Sale"].includes(oldLead.status) ? oldLead.convertedAt || oldLead.updatedAt : new Date())
        : null;
      const nowStr = new Date().toLocaleString("en-US", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      oldLead.activities.unshift({
        text: `Status changed from ${oldLead.status || "No status"} to ${updates.status}`,
        time: nowStr,
        type: "status_change",
      });
      updates.activities = oldLead.activities;
    }
    if (["Converted", "Won", "Sale"].includes(oldLead.status) && !oldLead.convertedAt && updates.convertedAt === undefined) {
      updates.convertedAt = oldLead.updatedAt;
    }

    // Record activity if assignment changed
    if (updates.assigned && updates.assigned !== oldLead.assigned) {
      const nowStr = new Date().toLocaleString("en-US", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      oldLead.activities.unshift({
        text: `Reassigned to ${updates.assigned}`,
        time: nowStr,
        type: "assignment",
      });
      updates.activities = oldLead.activities;
    }

    let lead = await Lead.findOneAndUpdate(query, updates, {
      new: true,
      runValidators: true,
    });
    const followupFields = ["name", "phone", "whatsapp", "email", "location", "service", "source", "assigned", "priority"];
    if (followupFields.some((field) => String(oldLead[field] ?? "") !== String(lead[field] ?? ""))) {
      await Followup.updateMany(
        { leadId: oldLead.customId },
        { $set: Object.fromEntries(followupFields.map((field) => [field, lead[field]])) },
      );
    }
    if (oldLead.date !== lead.date || oldLead.time !== lead.time) {
      await ensureLeadFollowup(lead, { date: oldLead.date, time: oldLead.time });
      if (oldLead.date && !lead.date) {
        await refreshLeadNextFollowup(lead.customId);
        lead = await Lead.findOne(query);
      }
    }
    if (lead.assigned !== oldLead.assigned) {
      await notifyAssigneeSafely([lead], lead.assigned, req.user);
    }

    res.json({ success: true, data: lead });
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.phoneKey) return duplicatePhoneResponse(res);
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Delete lead
// @route   DELETE /api/leads/:id
export const deleteLead = async (req, res) => {
  try {
    if (isExecutive(req.user)) return res.status(403).json({ success: false, message: "Access denied" });
    const { id } = req.params;
    const query = isNaN(id) ? { _id: id } : { customId: Number(id) };
    applyAssignmentScope(req.user, query);

    const lead = await Lead.findOneAndDelete(query);
    if (!lead) {
      return res.status(404).json({ success: false, message: "Lead not found" });
    }
    // Also remove associated follow-ups
    await Followup.deleteMany({ leadId: lead.customId });

    res.json({ success: true, message: "Lead removed successfully", data: lead });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Add Note to lead
// @route   POST /api/leads/:id/notes
export const addLeadNote = async (req, res) => {
  try {
    const { id } = req.params;
    const { text, author = "User" } = req.body;

    const query = isNaN(id) ? { _id: id } : { customId: Number(id) };
    const lead = await Lead.findOne(query);

    if (!lead) {
      return res.status(404).json({ success: false, message: "Lead not found" });
    }
    if (!canAccessAssigned(req.user, lead)) return res.status(403).json({ success: false, message: "Access denied" });
    if (!canWorkAssigned(req.user, lead)) return res.status(403).json({ success: false, message: "Only your assigned leads can be changed" });

    lead.notes.unshift({ text, author, createdAt: new Date() });
    lead.activities.unshift({
      text: `Note added: "${text.substring(0, 40)}${text.length > 40 ? "..." : ""}"`,
      time: new Date().toLocaleString("en-US", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
      type: "note",
    });

    await lead.save();

    res.json({ success: true, data: lead });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Batch assign leads
// @route   POST /api/leads/batch-assign
export const batchAssignLeads = async (req, res) => {
  try {
    if (isExecutive(req.user)) return res.status(403).json({ success: false, message: "Access denied" });
    const { leadIds, assigned } = req.body;
    if (!leadIds || !leadIds.length) {
      return res.status(400).json({ success: false, message: "No lead IDs provided" });
    }
    if (!await validAssignee(assigned)) {
      return res.status(400).json({ success: false, message: "Choose an active Team Lead or Sales Executive" });
    }

    const leadsToAssign = await Lead.find(
      applyAssignmentScope(req.user, { customId: { $in: leadIds }, assigned: { $ne: assigned } }),
    );
    await Lead.updateMany(
      { _id: { $in: leadsToAssign.map((lead) => lead._id) } },
      { $set: { assigned } }
    );
    await Followup.updateMany({ leadId: { $in: leadsToAssign.map((lead) => lead.customId) } }, { $set: { assigned } });
    await notifyAssigneeSafely(leadsToAssign, assigned, req.user);

    res.json({ success: true, message: `Successfully assigned ${leadsToAssign.length} leads to ${assigned}` });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
