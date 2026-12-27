import express from "express";
import {
  createOtp,
  sendMsgOnEmail,
  sendSafetyEmailInternal,
  verifyOtp,
} from "../controller/notification.contreoller.js";
import { isAuth } from "../middlewares/isAuth.js";
const router = express.Router();

router.get("/health", (_req, res) => {
  res.status(200).json({ success: true, message: "Notification service awake" });
});
router.post("/create-otp", isAuth, createOtp);
router.post("/verify-otp", verifyOtp);
router.post("/send-message", isAuth, sendMsgOnEmail);
router.post("/internal/send-safety-email", sendSafetyEmailInternal);

export default router;
