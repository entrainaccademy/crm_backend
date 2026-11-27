import express from "express";
import { checkCulinaryIntegration, importCulinaryEnquiries } from "../controllers/culinaryIntegrationController.js";

const router = express.Router();
router.get("/health", checkCulinaryIntegration);
router.post("/", importCulinaryEnquiries);
export default router;
