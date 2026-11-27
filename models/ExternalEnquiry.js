import mongoose from "mongoose";

const externalEnquirySchema = new mongoose.Schema({
  sourceKey: { type: String, required: true, unique: true },
  source: { type: String, required: true },
  leadRef: { type: mongoose.Schema.Types.ObjectId, ref: "Lead" },
  status: { type: String, enum: ["pending", "imported"], default: "pending" },
}, { timestamps: true });

export default mongoose.model("ExternalEnquiry", externalEnquirySchema);
