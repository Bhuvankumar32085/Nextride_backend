import express from "express";
import mongoose from "mongoose";
import {
  addBankDetails,
  addDocuments,
  addVehicleAndUpdate,
  getAdminDetails,
  getBankDetails,
  getVehicleDetails,
  getPartnerFullDetails,
  addAndUpdatePartnerPriceDetails,
  getPendiingVehicleForAdmin,
  handleApproveConfirmationForFinalReview,
  handleRejectConfirmationForFinalReview,
  findPartnerByVehicleType,
  getVehicleByIdInternal,
} from "../controller/ride.controller.js";
import {
  isAuth,
  requireRole,
  verifyInternalCommunication,
} from "../middlewares/isAuth.js";
import upload from "../middlewares/muilter.js";

const router = express.Router();

router.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    service: "ride",
    dbReady: mongoose.connection.readyState === 1,
  });
});

router.post("/add-edit-vehicle", isAuth, addVehicleAndUpdate);
router.get("/vehicle-details", isAuth, getVehicleDetails);
router.post(
  "/add-documents",
  isAuth,
  upload.fields([
    { name: "aadharCard", maxCount: 1 },
    { name: "rc", maxCount: 1 },
    { name: "license", maxCount: 1 },
  ]),
  addDocuments,
);
router.post("/add-bank-details", isAuth, addBankDetails);
router.post(
  "/admin/approve-vehicle/:vehicleId",
  isAuth,
  requireRole("admin"),
  handleApproveConfirmationForFinalReview,
);
router.post(
  "/admin/reject-vehicle/:vehicleId",
  isAuth,
  requireRole("admin"),
  handleRejectConfirmationForFinalReview,
);
router.get("/bank-details", isAuth, getBankDetails);
router.get(
  "/admin-deshboard--details",
  isAuth,
  requireRole("admin"),
  getAdminDetails,
);
router.get(
  "/admin/pending-vehicles",
  isAuth,
  requireRole("admin"),
  getPendiingVehicleForAdmin,
);
router.post(
  "/get-vehicle-by-vehicle-type",
  verifyInternalCommunication,
  findPartnerByVehicleType,
);
router.get(
  "/internal/vehicle/:vehicleId",
  verifyInternalCommunication,
  getVehicleByIdInternal,
);
router.get(
  "/admin/partner-full-details/:userId",
  isAuth,
  requireRole("admin"),
  getPartnerFullDetails,
);
router.post(
  "/add-edit-partner-price-details",
  isAuth,
  upload.single("vehiclePhoto"),
  addAndUpdatePartnerPriceDetails,
);

export default router;
