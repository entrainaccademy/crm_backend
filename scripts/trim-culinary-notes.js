import dotenv from "dotenv";
import mongoose from "mongoose";
import Lead from "../models/Lead.js";

dotenv.config();

const apply = process.argv.includes("--apply");
const HEADER = /^Culinary website enquiry \(.*\)$/;

// Old notes were: header / Course / Location / Form source / Message.
// Keep only the Message text; drop the note entirely when there is none.
const trim = (text) => {
  const lines = String(text).split("\n");
  if (!HEADER.test(lines[0])) return undefined;
  const message = lines.filter((line) => line.startsWith("Message: ")).map((line) => line.slice(9)).join("\n");
  return message;
};

try {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  const leads = await Lead.find({ "notes.author": "Culinary website" });
  let changed = 0;

  for (const lead of leads) {
    let touched = false;
    const notes = [];
    for (const note of lead.notes) {
      const message = note.author === "Culinary website" ? trim(note.text) : undefined;
      if (message === undefined) { notes.push(note); continue; }
      touched = true;
      if (message) { note.text = message; notes.push(note); }
    }
    if (!touched) continue;
    changed += 1;
    if (apply) { lead.notes = notes; await lead.save(); }
  }

  console.log(`${apply ? "Updated" : "Would update"} ${changed} leads.`);
} catch (error) {
  console.error(`Trim failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
