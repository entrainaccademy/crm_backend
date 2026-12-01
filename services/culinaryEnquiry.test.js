import test from "node:test";
import assert from "node:assert/strict";
import { culinaryEnquiryNote, normalizeCulinaryEnquiry } from "./culinaryEnquiry.js";

const row = {
  sourceKey: `culinary:${"a".repeat(64)}`,
  submittedAt: "2026-11-23T13:02:05.309Z",
  name: "Example Student",
  phone: "8433056857",
  location: "Meerut",
  course: "Professional Bakery and Pastry Chef Course",
  message: "Interested in the course",
  source: "Contact form",
};

test("maps an enquiry without changing its course or message", () => {
  const item = normalizeCulinaryEnquiry(row);
  assert.equal(item.phoneKey, "+918433056857");
  assert.equal(item.course, row.course);
  assert.match(culinaryEnquiryNote(item), /Interested in the course/);
  assert.doesNotMatch(culinaryEnquiryNote(item), /Meerut|Course:|Form source/);
});

test("rejects incomplete rows before CRM writes", () => {
  assert.throws(() => normalizeCulinaryEnquiry({ ...row, phone: "" }), /required/);
  assert.throws(() => normalizeCulinaryEnquiry({ ...row, sourceKey: "bad" }), /source key/);
});
