import crypto from "node:crypto";
import axios from "axios";
import { AuthenticatedRequest } from "../middlewares/isAuth.js";
import tryCatch from "../middlewares/tryCatch.js";
import Otp from "../model/notificatio.model.js";
import { sendOtpOnEmail, sendRideSafetyEmail } from "../config/nodemailer/email.js";

const timingSafeMatch = (a: string, b: string) => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

export const createOtp = tryCatch(async (req: AuthenticatedRequest, res) => {
  const rawOtp = req.body?.otp;
  const user = req.user;

  if (!user) {
    res.status(401).json({
      message: "Unauthorized",
    });
    return;
  }

  const email = user.email?.trim().toLowerCase();

  if (!email) {
    res.status(400).json({
      message: "Email not found in token",
    });
    return;
  }

  if (typeof rawOtp !== "string" || !/^\d{6}$/.test(rawOtp.trim())) {
    res.status(400).json({ message: "Please provide a valid 6-digit OTP" });
    return;
  }

  // Delete any existing OTP for this email before creating a new one
  await Otp.deleteMany({ email });

  const newOtp = new Otp({
    email,
    otp: rawOtp.trim(),
    attempts: 0,
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  });
  await newOtp.save();
  res.status(201).json({ message: "OTP created successfully" });
});

export const verifyOtp = tryCatch(async (req, res) => {
  const rawOtp = req.body?.otp;
  const rawEmail = req.body?.email;

  if (
    typeof rawOtp !== "string" ||
    typeof rawEmail !== "string" ||
    !/^\d{6}$/.test(rawOtp.trim()) ||
    !rawEmail.trim()
  ) {
    return res
      .status(400)
      .json({ message: "Valid 6-digit OTP and email are required" });
  }

  const email = rawEmail.trim().toLowerCase();
  const otp = rawOtp.trim();

  const existingOtp = await Otp.findOne({ email });

  if (!existingOtp) {
    return res.status(400).json({ message: "Invalid or expired OTP" });
  }

  if (existingOtp.expiresAt < new Date()) {
    await Otp.deleteOne({ _id: existingOtp._id });
    return res.status(400).json({ message: "OTP has expired" });
  }

  if (existingOtp.attempts >= 5) {
    await Otp.deleteOne({ _id: existingOtp._id });
    return res
      .status(429)
      .json({ message: "Too many failed OTP attempts. Please request a new OTP." });
  }

  if (!timingSafeMatch(existingOtp.otp, otp)) {
    await Otp.updateOne({ _id: existingOtp._id }, { $inc: { attempts: 1 } });
    return res.status(400).json({ message: "Invalid OTP" });
  }

  try {
    await axios.post(
      `${process.env.AUTH_SERVICE_URL}/api/v1/user/verify-email`,
      { email },
      {
        headers: {
          "x-service-secret": process.env.COMMUNICATION_SECRET || "",
          communication_secret: process.env.COMMUNICATION_SECRET || "",
        },
        timeout: 10000,
      },
    );
  } catch (error) {
    console.error("Error verifying email after OTP is valid:", error);
    return res.status(500).json({
      message: "Failed to update email verification status in Auth service",
    });
  }

  await Otp.deleteOne({ _id: existingOtp._id });
  return res.status(200).json({ message: "OTP verified successfully" });
});

export const sendMsgOnEmail = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    const { email, data, notificationType } = req.body;

    if (typeof email !== "string" || !email.trim()) {
      return res.status(400).json({ message: "Email is required" });
    }

    // Prevent authenticated users from emailing arbitrary third parties via this endpoint
    if (
      req.user?.email &&
      email.trim().toLowerCase() !== req.user.email.trim().toLowerCase()
    ) {
      return res.status(403).json({
        message: "Forbidden: can only send verification email to your own address",
      });
    }

    if (notificationType === "OTP_VERIFICATION") {
      if (!data || typeof data.otp !== "string" || !/^\d{6}$/.test(data.otp)) {
        return res.status(400).json({ message: "Valid 6-digit OTP data is required" });
      }
      await sendOtpOnEmail(data.otp, email.trim().toLowerCase());

      return res.status(200).json({ message: "OTP email sent successfully" });
    }

    return res.status(400).json({ message: "Unsupported notification type" });
  },
);

export const sendSafetyEmailInternal = tryCatch(async (req, res) => {
  const expectedSecret = (process.env.COMMUNICATION_SECRET || "").trim();
  const providedHeader =
    req.headers["x-service-secret"] || req.headers["communication_secret"];
  const providedSecret = typeof providedHeader === "string" ? providedHeader : "";

  if (
    !expectedSecret ||
    !providedSecret ||
    !timingSafeMatch(providedSecret, expectedSecret)
  ) {
    return res.status(401).json({ message: "Unauthorized service communication" });
  }

  const {
    familyEmail,
    passengerName,
    driverName,
    driverMobileNumber,
    pickupAddress,
    dropAddress,
    trackUrl,
  } = req.body;

  if (typeof familyEmail !== "string" || typeof trackUrl !== "string" || !familyEmail.trim() || !trackUrl.trim()) {
    return res
      .status(400)
      .json({ message: "familyEmail and trackUrl are required" });
  }

  await sendRideSafetyEmail(familyEmail.trim(), {
    passengerName: String(passengerName || "NextRide Passenger"),
    driverName: String(driverName || "NextRide Partner"),
    driverMobileNumber: String(driverMobileNumber || "N/A"),
    pickupAddress: String(pickupAddress || ""),
    dropAddress: String(dropAddress || ""),
    trackUrl: trackUrl.trim(),
  });

  return res
    .status(200)
    .json({ success: true, message: "Safety tracking email sent" });
});
