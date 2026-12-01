import { createHash, timingSafeEqual } from "node:crypto";
import Lead from "../models/Lead.js";
import User from "../models/User.js";
import ExternalEnquiry from "../models/ExternalEnquiry.js";
import { culinaryEnquiryNote, normalizeCulinaryEnquiry } from "../services/culinaryEnquiry.js";
import { leadPhoneKey } from "../utils/leadPhone.js";

const authorized = (req) => {
  const configured = process.env.CULINARY_SHEET_SECRET || "";
  const supplied = req.get("x-integration-key") || "";
  if (configured.length < 32 || !supplied) return false;
  return timingSafeEqual(createHash("sha256").update(configured).digest(), createHash("sha256").update(supplied).digest());
};

const owner = async () => {
  const email = (process.env.CULINARY_LEAD_OWNER_EMAIL || "").trim().toLowerCase();
  if (!email) return null;
  return User.findOne({ email, status: "Active", role: { $in: ["Data Analytics Manager", "Team Lead", "Sales Executive"] } }).select("name role").lean();
};

const findMatchingLead = async (phoneKey) => {
  const indexed = await Lead.findOne({ phoneKey });
  if (indexed) return indexed;
  // Older leads may predate phoneKey. Preserve them instead of creating duplicates.
  const legacy = await Lead.find({ phoneKey: { $exists: false }, phone: { $exists: true, $ne: "" } }).select("phone").lean();
  const match = legacy.find((lead) => leadPhoneKey(lead.phone) === phoneKey);
  return match ? Lead.findById(match._id) : null;
};

const importOne = async (input, assignee) => {
  const item = normalizeCulinaryEnquiry(input);
  const receipt = await ExternalEnquiry.findOneAndUpdate(
    { sourceKey: item.sourceKey },
    { $setOnInsert: { sourceKey: item.sourceKey, source: "culinary-sheet" } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  if (receipt.status === "imported") return { sourceKey: item.sourceKey, result: "already-imported" };

  const noteText = culinaryEnquiryNote(item);
  const note = noteText ? { text: noteText, author: "Culinary website", createdAt: item.submittedAt } : null;
  const activity = { text: "Culinary website enquiry received", time: item.submittedAt.toLocaleString("en-US"), type: "action" };
  let lead = await findMatchingLead(item.phoneKey);
  let created = false;
  if (!lead) {
    for (let attempt = 0; attempt < 3 && !lead; attempt++) {
      const highest = await Lead.findOne().sort("-customId").select("customId").lean();
      try {
        lead = await Lead.create({
          customId: (highest?.customId || 0) + 1,
          creationRequestId: item.sourceKey,
          name: item.name, phone: item.phone, phoneKey: item.phoneKey,
          location: item.location, service: item.course, source: "Website",
          assigned: assignee.name, status: "", priority: "",
          created: item.submittedAt.toISOString().slice(0, 10),
          createdAt: item.submittedAt, updatedAt: item.submittedAt,
          notes: note ? [note] : [], activities: [activity], externalEnquiryKeys: [item.sourceKey],
        });
        created = true;
      } catch (error) {
        if (error.code !== 11000) throw error;
        lead = await Lead.findOne({ creationRequestId: item.sourceKey }) || await findMatchingLead(item.phoneKey);
        if (!lead && !error.keyPattern?.customId) throw error;
      }
    }
    if (!lead) throw new Error("Could not allocate a lead ID; retry the import");
  }

  const alreadyLinked = lead.externalEnquiryKeys?.includes(item.sourceKey);
  if (!alreadyLinked) {
    await Lead.updateOne(
      { _id: lead._id, externalEnquiryKeys: { $ne: item.sourceKey } },
      { $addToSet: { externalEnquiryKeys: item.sourceKey }, $push: { ...(note && { notes: note }), activities: activity } },
    );
  }
  await ExternalEnquiry.updateOne({ sourceKey: item.sourceKey }, { $set: { status: "imported", leadRef: lead._id } });
  return { sourceKey: item.sourceKey, result: created ? "created" : alreadyLinked ? "already-imported" : "linked", leadId: lead.customId };
};

export const checkCulinaryIntegration = async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ success: false, message: "Unauthorized" });
  try {
    const assignee = await owner();
    res.json({ success: Boolean(assignee), ownerReady: Boolean(assignee), message: assignee ? "Ready" : "Set CULINARY_LEAD_OWNER_EMAIL to an active CRM account" });
  } catch (error) {
    console.error("Culinary integration health check failed:", error);
    res.status(503).json({ success: false, message: "CRM database is unavailable" });
  }
};

export const importCulinaryEnquiries = async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ success: false, message: "Unauthorized" });
  let assignee;
  try {
    assignee = await owner();
  } catch (error) {
    console.error("Culinary integration owner check failed:", error);
    return res.status(503).json({ success: false, message: "CRM database is unavailable" });
  }
  if (!assignee) return res.status(503).json({ success: false, message: "Culinary lead owner is unavailable" });
  const items = req.body?.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    return res.status(400).json({ success: false, message: "Send 1 to 50 enquiries" });
  }
  const results = [];
  for (const input of items) {
    try {
      results.push(await importOne(input, assignee));
    } catch (error) {
      console.error("Culinary enquiry import failed:", error);
      results.push({ sourceKey: input?.sourceKey, result: "error", message: error.message.startsWith("Name,") || error.message === "Invalid source key" ? error.message : "Import failed; retry or check server logs" });
    }
  }
  res.status(results.some((item) => item.result === "error") ? 207 : 200).json({ success: true, results });
};
