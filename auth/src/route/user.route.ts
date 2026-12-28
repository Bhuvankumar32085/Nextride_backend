import express from "express";
import mongoose from "mongoose";
import {
  addmobileNumber,
  addFamilyEmail,
  checkPartnerOnboardingStatusIS6,
  findTotalPartner,
  getCurrentUser,
  getFinderById,
  getPartnerWithIn5_Km,
  getPendingVideoKycPartners,
  getUserByIdInternal,
  getUserDetailsForAdmin,
  googleLogin,
  handlePartnerVideoKysReApply,
  handleVideoKycResult,
  login,
  logout,
  partnerReview,
  register,
  startVideoKyc,
  verifyEmailAfterOtpIsValid,
} from "../controller/user.controller.js";
import { isAuth, requireRole } from "../middlewares/isAuth.js";
import { verifyInternalCommunication } from "../middlewares/verifyInternalCommunication .js";
import { createRateLimiter } from "../middlewares/rateLimit.js";

const router = express.Router();

router.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    service: "auth",
    dbReady: mongoose.connection.readyState === 1,
  });
});

const authRateLimit = createRateLimiter(15 * 60 * 1000, 30);
const searchRateLimit = createRateLimiter(60 * 1000, 60);

router.post("/register", authRateLimit, register);
router.post("/google-login", authRateLimit, googleLogin);
router.post("/login", authRateLimit, login);
router.post(
  "/verify-email",
  verifyInternalCommunication,
  verifyEmailAfterOtpIsValid,
);
router.get("/current-user", getCurrentUser);
router.get("/admin/get-partners", verifyInternalCommunication, findTotalPartner);
router.post("/logout", logout);
router.post(
  "/admin/partner-review/:partnerId",
  isAuth,
  requireRole("admin"),
  partnerReview,
);
router.patch(
  "/admin/video-kyc/start",
  isAuth,
  requireRole("admin"),
  startVideoKyc,
);
router.get(
  "/admin/user-details/:userId",
  verifyInternalCommunication,
  getUserDetailsForAdmin,
);
router.get(
  "/admin/pending-video-kyc",
  isAuth,
  requireRole("admin"),
  getPendingVideoKycPartners,
);
router.get(
  "/admin/check-partner-onboarding",
  verifyInternalCommunication,
  checkPartnerOnboardingStatusIS6,
);
router.post(
  "/admin/video-kyc/result",
  isAuth,
  requireRole("admin"),
  handleVideoKycResult,
);
router.post(
  "/admin/video-kyc/re-apply",
  isAuth,
  requireRole("partner"),
  handlePartnerVideoKysReApply,
);
router.post(
  "/get-partnet-with-in-5km",
  isAuth,
  searchRateLimit,
  getPartnerWithIn5_Km,
);
router.post("/add-user-mobileNumber", isAuth, addmobileNumber);
router.post("/add-family-email", isAuth, addFamilyEmail);
router.get(
  "/find/:finderRole/:finderId",
  verifyInternalCommunication,
  getFinderById,
);
router.get(
  "/internal/user/:userId",
  verifyInternalCommunication,
  getUserByIdInternal,
);

export default router;
