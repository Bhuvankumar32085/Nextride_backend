import express from "express";
import mongoose from "mongoose";
import {
  acceptBookingByPartner,
  cancelRideByPartner,
  cancelRideByUser,
  cancleBookingByUser,
  completeRideByPartner,
  createBooking,
  createPaymentOrder,
  createPaymentOrderForCOD,
  generateDropOtp,
  getAdminDashboard,
  getBooking,
  getMyActiveBooking,
  getPartnerActiveRide,
  getPartnerBookings,
  getPublicLiveTrack,
  getRideDetailsAndBookingDetailsForUser,
  getUserRide,
  razorpayWebhook,
  rejectBookingByPartner,
  shareRideWithFamily,
  startRideByPartner,
  verifyDropOtpAndCompleteRide,
  verifyPayment,
} from "../controller/bookingController.js";
import { isAuth } from "../middlewares/isAuth.js";

const router = express.Router();

router.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    service: "booking",
    dbReady: mongoose.connection.readyState === 1,
  });
});

router.post("/create-booking", isAuth, createBooking);
router.get("/bookings", isAuth, getBooking);
router.patch("/accept/:bookingId", isAuth, acceptBookingByPartner);
router.patch("/reject/:bookingId", isAuth, rejectBookingByPartner);
router.patch("/cancle/:bookingId", isAuth, cancleBookingByUser);
router.get(
  "/my-active-booking/:vehicleId/:driverId",
  isAuth,
  getMyActiveBooking,
); // for user
router.post("/create-payment-online-order", isAuth, createPaymentOrder);
router.post("/create-payment-cod-order", isAuth, createPaymentOrderForCOD);
router.post("/verify-payment", isAuth, verifyPayment);
router.post("/razorpay/webhook", razorpayWebhook);
router.get("/partner/bookings", isAuth, getPartnerBookings);
router.get("/partner/active-ride", isAuth, getPartnerActiveRide);
router.get(
  "/ride-details/:bookingId",
  isAuth,
  getRideDetailsAndBookingDetailsForUser,
);
router.patch("/start-ride/:bookingId", isAuth, startRideByPartner);
router.post("/share-ride/:bookingId", isAuth, shareRideWithFamily);
router.get("/public/track/:token", getPublicLiveTrack);
router.patch("/cancel-ride/:bookingId", isAuth, cancelRideByPartner);
router.patch("/complete-ride/:bookingId", isAuth, completeRideByPartner);
router.patch("/cancel-ride-by-user/:bookingId", isAuth, cancelRideByUser);
router.get("/user-ride/:userId", isAuth, getUserRide);

router.post("/generate-drop-otp/:bookingId", isAuth, generateDropOtp);

router.post(
  "/verify-drop-otp/:bookingId",
  isAuth,
  verifyDropOtpAndCompleteRide,
);

router.get("/admin/dashboard", isAuth, getAdminDashboard);

export default router;
