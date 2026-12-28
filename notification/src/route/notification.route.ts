import express, { NextFunction, Request, Response } from "express";
import {
  createOtp,
  sendMsgOnEmail,
  sendSafetyEmailInternal,
  verifyOtp,
} from "../controller/notification.contreoller.js";
import { isAuth } from "../middlewares/isAuth.js";

const router = express.Router();

const buckets = new Map<string, { count: number; resetAt: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [key, b] of buckets.entries()) {
    if (b.resetAt <= now) buckets.delete(key);
  }
}, 60_000).unref();

const otpRateLimit = (req: Request, res: Response, next: NextFunction) => {
  const ip =
    (typeof req.headers["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",")[0]?.trim()
      : undefined) ||
    req.ip ||
    "unknown";
  const key = `${req.path}:${ip}`;
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return next();
  }
  if (bucket.count >= 15) {
    return res
      .status(429)
      .json({ message: "Too many OTP attempts. Please try again later." });
  }
  bucket.count += 1;
  next();
};

router.get("/health", (_req, res) => {
  res.status(200).json({ success: true, message: "Notification service awake" });
});
router.post("/create-otp", isAuth, otpRateLimit, createOtp);
router.post("/verify-otp", otpRateLimit, verifyOtp);
router.post("/send-message", isAuth, otpRateLimit, sendMsgOnEmail);
router.post("/internal/send-safety-email", sendSafetyEmailInternal);

export default router;
