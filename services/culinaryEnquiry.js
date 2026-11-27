import { leadPhoneKey } from "../utils/leadPhone.js";

const clean = (value, max) => String(value ?? "").trim().slice(0, max);

export const normalizeCulinaryEnquiry = (input) => {
  const sourceKey = clean(input?.sourceKey, 80);
  const name = clean(input?.name, 120);
  const phone = clean(input?.phone, 30);
  const phoneKey = leadPhoneKey(phone);
  const course = clean(input?.course, 200);
  const location = clean(input?.location, 200);
  const message = clean(input?.message, 2000);
  const source = clean(input?.source, 80);
  const submittedAt = new Date(input?.submittedAt);
  if (!/^culinary:[a-f0-9]{64}$/.test(sourceKey)) throw new Error("Invalid source key");
  if (!name || !phoneKey || !course || Number.isNaN(submittedAt.getTime())) {
    throw new Error("Name, phone, course, and submission time are required");
  }
  return { sourceKey, name, phone: phoneKey, phoneKey, course, location, message, source, submittedAt };
};

export const culinaryEnquiryNote = (item) => [
  `Culinary website enquiry (${item.submittedAt.toISOString()})`,
  `Course: ${item.course}`,
  item.location ? `Location: ${item.location}` : "",
  item.source ? `Form source: ${item.source}` : "",
  item.message ? `Message: ${item.message}` : "",
].filter(Boolean).join("\n");
