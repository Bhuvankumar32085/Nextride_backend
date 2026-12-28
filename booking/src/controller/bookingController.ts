import axios from "axios";
import mongoose from "mongoose";
import { Request } from "express";
import { AuthenticatedRequest } from "../middlewares/isAuth.js";
import tryCatch from "../middlewares/tryCatch.js";
import { serviceApi } from "../utils/serviceRequest.js";
import Booking from "../model/booking.model.js";
import { sendError, sendSuccess } from "../utils/apiResponse.js";
import { publishEvent } from "../config/rabbitmq.js";
import crypto from "node:crypto";
import { razorpay } from "../config/razorpay.js";
import { bookingCache } from "../utils/memoryCache.js";

interface InternalUserSummary {
  _id: string;
  name?: string;
  email?: string;
  mobileNumber?: string;
  familyEmail?: string;
  image?: string;
  location?: {
    type?: string;
    coordinates?: [number, number];
  };
}

interface InternalVehicleSummary {
  _id: string;
  owner: string;
  baseFare?: number;
  pricePerKM?: number;
  status: string;
}

const timingSafeMatch = (a: string, b: string) => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const haversineDistanceKm = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
) => {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
};

const computeRouteDistanceKm = async (
  pLon: number,
  pLat: number,
  dLon: number,
  dLat: number,
): Promise<number> => {
  try {
    const res = await axios.get(
      `https://router.project-osrm.org/route/v1/driving/${pLon},${pLat};${dLon},${dLat}?overview=false`,
      { timeout: 3500 },
    );
    const meters = res.data?.routes?.[0]?.distance;
    if (typeof meters === "number" && Number.isFinite(meters) && meters >= 0) {
      return Number((meters / 1000).toFixed(2));
    }
  } catch {
    // Fallback to Haversine if OSRM times out
  }
  return Number(haversineDistanceKm(pLat, pLon, dLat, dLon).toFixed(2));
};

const isValidEmail = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

const buildLiveTrackUrl = (token: string) => {
  const baseUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(
    /\/$/,
    "",
  );
  return `${baseUrl}/track/${token}`;
};

const triggerSafetyEmailForBooking = async (
  booking: InstanceType<typeof Booking>,
  overrideFamilyEmail?: string,
) => {
  const [passenger, driver] = await Promise.all([
    serviceApi
      .get<InternalUserSummary>(
        `${process.env.AUTH_SERVICE_URL}/internal/user/${booking.userId}`,
      )
      .catch(() => null),
    serviceApi
      .get<InternalUserSummary>(
        `${process.env.AUTH_SERVICE_URL}/internal/user/${booking.driverId}`,
      )
      .catch(() => null),
  ]);

  const resolvedEmail = (
    overrideFamilyEmail ||
    booking.familyEmail ||
    passenger?.familyEmail ||
    ""
  )
    .trim()
    .toLowerCase();

  if (!isValidEmail(resolvedEmail)) {
    return null;
  }

  if (!booking.liveShareToken) {
    booking.liveShareToken = crypto.randomBytes(24).toString("hex");
  }
  booking.familyEmail = resolvedEmail;
  booking.safetyEmailSentAt = new Date();
  await booking.save();

  const trackUrl = buildLiveTrackUrl(booking.liveShareToken);
  const safetyPayload = {
    familyEmail: resolvedEmail,
    passengerName: passenger?.name || "NextRide Passenger",
    driverName: driver?.name || "NextRide Partner",
    driverMobileNumber: booking.driverMobileNumber,
    pickupAddress: booking.pickupAddress,
    dropAddress: booking.dropAddress,
    trackUrl,
    bookingId: booking._id.toString(),
  };

  // Prefer HTTP call so sleeping Render free-tier notification service wakes up immediately
  const notificationBaseUrl = (
    process.env.NOTIFICATION_SERVICE_URL || "http://localhost:5001"
  ).replace(/\/$/, "");

  try {
    await axios.post(
      `${notificationBaseUrl}/api/v1/notification/internal/send-safety-email`,
      safetyPayload,
      {
        headers: {
          communication_secret: process.env.COMMUNICATION_SECRET || "",
        },
        timeout: 8000,
      },
    );
    return { familyEmail: resolvedEmail, trackUrl };
  } catch (httpErr) {
    console.warn(
      "Direct HTTP safety email failed, falling back to RabbitMQ:",
      httpErr instanceof Error ? httpErr.message : httpErr,
    );
  }

  await publishEvent("notification.safety", {
    event: "SEND_RIDE_SAFETY_EMAIL",
    payload: safetyPayload,
  });

  return { familyEmail: resolvedEmail, trackUrl };
};

export const createBooking = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    const {
      partnerId,
      vehicleId,
      pickup,
      dropoff,
      pickupLocation,
      dropLocation,
      userMobileNumber,
      familyEmail,
    } = req.body;

    if (!req.user || !req.user._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    if (
      typeof partnerId !== "string" ||
      typeof vehicleId !== "string" ||
      !mongoose.isValidObjectId(partnerId) ||
      !mongoose.isValidObjectId(vehicleId) ||
      typeof pickup !== "string" ||
      !pickup.trim() ||
      typeof dropoff !== "string" ||
      !dropoff.trim() ||
      !Array.isArray(pickupLocation) ||
      !Array.isArray(dropLocation) ||
      pickupLocation.length !== 2 ||
      dropLocation.length !== 2
    ) {
      return sendError(res, "Valid booking details and coordinates are required");
    }

    const pLon = Number(pickupLocation[0]);
    const pLat = Number(pickupLocation[1]);
    const dLon = Number(dropLocation[0]);
    const dLat = Number(dropLocation[1]);
    if (
      !Number.isFinite(pLon) ||
      !Number.isFinite(pLat) ||
      !Number.isFinite(dLon) ||
      !Number.isFinite(dLat)
    ) {
      return sendError(res, "Invalid pickup or drop coordinates");
    }

    const rideServiceBase = (
      process.env.RIDE_SERVICE_URL || "http://localhost:5002/api/v1/ride"
    ).replace(/\/$/, "");

    const [driver, vehicle] = await Promise.all([
      serviceApi
        .get<InternalUserSummary>(
          `${process.env.AUTH_SERVICE_URL}/find/partner/${encodeURIComponent(partnerId)}`,
        )
        .catch(() => null),
      serviceApi
        .get<InternalVehicleSummary>(
          `${rideServiceBase}/internal/vehicle/${encodeURIComponent(vehicleId)}`,
        )
        .catch(() => null),
    ]);

    if (!driver) {
      return sendError(res, "Driver Not Found", null, 404);
    }

    if (
      !vehicle ||
      String(vehicle.owner) !== String(partnerId) ||
      vehicle.status !== "approved"
    ) {
      return sendError(res, "Approved vehicle not found for this partner", null, 400);
    }

    const distanceKm = await computeRouteDistanceKm(pLon, pLat, dLon, dLat);
    const authoritativeBaseFare = Math.max(0, Number(vehicle.baseFare || 0));
    const authoritativePerKm = Math.max(0, Number(vehicle.pricePerKM || 0));
    const authoritativeTotalFare = Math.max(
      1,
      Math.round(authoritativeBaseFare + distanceKm * authoritativePerKm),
    );
    const authoritativeDriverMobile = String(driver.mobileNumber || "N/A");

    // 1. Check if user already has an active ongoing ride
    const userActiveBooking = await Booking.findOne({
      userId: req.user?._id,
      bookingStatus: {
        $in: ["awaiting_payment", "confirmed", "started"],
      },
    });

    if (userActiveBooking) {
      return sendError(
        res,
        "You already have an ongoing active ride",
        userActiveBooking,
        409,
      );
    }

    // 2. Check if the driver is currently busy on an active ride
    const driverActiveBooking = await Booking.findOne({
      driverId: partnerId,
      bookingStatus: {
        $in: ["awaiting_payment", "confirmed", "started"],
      },
    });

    if (driverActiveBooking) {
      return sendError(
        res,
        "This partner is currently busy on another ride. Please choose another partner.",
        null,
        409,
      );
    }

    const existRequestedBooking = await Booking.findOne({
      userId: req.user?._id,
      driverId: partnerId,
      vehicleId,
      bookingStatus: "requested",
    });

    if (existRequestedBooking) {
      return sendSuccess(
        res,
        "Ride request already pending with this partner",
        existRequestedBooking,
        200,
      );
    }

    const normalizedFamilyEmail = isValidEmail(familyEmail)
      ? familyEmail.trim().toLowerCase()
      : undefined;

    const booking = await Booking.create({
      userId: req.user?._id,
      driverId: partnerId,
      vehicleId,
      pickupAddress: pickup.trim(),
      dropAddress: dropoff.trim(),

      pickupLocation: {
        type: "Point",
        coordinates: [pLon, pLat],
      },

      dropLocation: {
        type: "Point",
        coordinates: [dLon, dLat],
      },
      distance: distanceKm,
      userMobileNumber: String(userMobileNumber || ""),
      driverMobileNumber: authoritativeDriverMobile,
      fare: authoritativeBaseFare,
      totalFare: authoritativeTotalFare,
      bookingStatus: "requested",
      ...(normalizedFamilyEmail ? { familyEmail: normalizedFamilyEmail } : {}),
    });

    // sockit event emit for partner notifiy
    try {
      await publishEvent("notify-partner", {
        event: "NOTIFY_PARTNER_FOR_BOOKING",
        payload: {
          userId: partnerId.toString(),
          booking,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Booking created Successsfully", booking);
  },
);

export const getMyActiveBooking = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { driverId, vehicleId } = req.params;

    if (!driverId || !vehicleId) {
      return sendError(res, "Driver And Vehicle Ids are Required", null, 401);
    }

    const booking = await Booking.findOne({
      userId: req.user._id,
      driverId,
      vehicleId,
      bookingStatus: {
        $in: ["requested", "awaiting_payment", "confirmed", "started"],
      },
    }).sort({
      createdAt: -1,
    });

    return sendSuccess(res, "Booking fetched successfully", booking);
  },
);

export const getBooking = tryCatch(async (req: AuthenticatedRequest, res) => {
  if (!req.user || !req.user._id) {
    return sendError(res, "Please Login First", null, 401);
  }

  const partnerId = req.user._id;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

  const bookings = await Booking.find({
    driverId: partnerId,
    bookingStatus: "requested",
  })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  return sendSuccess(res, "Booking fetch Successsfully", bookings);
});

export const acceptBookingByPartner = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;
    if (!bookingId) {
      return sendError(res, "Booking id is required", null, 401);
    }

    // Check if driver is already on an active trip or awaiting payment
    const activeBooking = await Booking.findOne({
      driverId: req.user._id,
      bookingStatus: {
        $in: ["awaiting_payment", "confirmed", "started"],
      },
    });

    if (activeBooking) {
      return sendError(res, "You already have an active booking or trip in progress", null, 409);
    }

    const paymentDeadline = new Date(Date.now() + 5 * 60 * 1000);

    // Atomic update to eliminate race condition
    const booking = await Booking.findOneAndUpdate(
      {
        _id: bookingId,
        driverId: req.user._id,
        bookingStatus: "requested",
      },
      {
        $set: {
          bookingStatus: "awaiting_payment",
          paymentDeadline,
          expireAt: paymentDeadline,
        },
      },
      { new: true },
    );

    if (!booking) {
      return sendError(res, "Booking is no longer available or already processed", null, 409);
    }

    try {
      await publishEvent("notify-user-by-partner", {
        event: "NOTIFY_USER_FOR_ACCEPT_BOOKING_BY_PARTNER",
        payload: {
          userId: booking.userId.toString(),
          booking,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Booking accepted successfully", booking);
  },
);

export const cancleBookingByUser = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;

    if (!bookingId) {
      return sendError(res, "Booking id is required", null, 401);
    }

    const booking = await Booking.findOneAndUpdate(
      {
        _id: bookingId,
        userId: req.user._id,
        bookingStatus: { $in: ["requested", "awaiting_payment"] },
      },
      {
        $set: {
          bookingStatus: "cancelled",
          cancelledBy: "user",
        },
      },
      { new: true },
    );

    if (!booking) {
      return sendError(res, "Booking cannot be cancelled in its current state", null, 400);
    }

    try {
      await publishEvent("notify-partner", {
        event: "NOTIFY_PARTNER_IF_USER_CANCLE_BOOKING",
        payload: {
          userId: booking.driverId.toString(),
          booking,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Booking cancle successfully", booking);
  },
);

export const rejectBookingByPartner = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;

    if (!bookingId) {
      return sendError(res, "Booking id is required", null, 401);
    }

    const booking = await Booking.findOneAndUpdate(
      {
        _id: bookingId,
        driverId: req.user._id,
        bookingStatus: "requested",
      },
      {
        $set: {
          bookingStatus: "rejected",
        },
      },
      { new: true },
    );

    if (!booking) {
      return sendError(res, "Booking is not in requested state", null, 409);
    }

    try {
      await publishEvent("notify-user-by-partner", {
        event: "NOTIFY_USER_FOR_ACCEPT_BOOKING_BY_PARTNER",
        payload: {
          userId: booking.userId.toString(),
          booking,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Booking rejected successfully", booking);
  },
);

export const createPaymentOrder = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.body;
    if (typeof bookingId !== "string" || !mongoose.isValidObjectId(bookingId)) {
      return sendError(res, "Valid bookingId is required", null, 400);
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      userId: req.user._id,
    });

    if (!booking) {
      return sendError(res, "Booking not found", null, 404);
    }

    if (booking.bookingStatus !== "awaiting_payment") {
      return sendError(
        res,
        `Payment cannot be created in ${booking.bookingStatus} state`,
        null,
        409,
      );
    }

    if (booking.paymentDeadline && booking.paymentDeadline < new Date()) {
      booking.bookingStatus = "expired";
      await booking.save();
      return sendError(res, "Payment session has expired", null, 410);
    }

    const authoritativeAmount = Number(booking.totalFare || booking.fare || 0);
    if (!Number.isFinite(authoritativeAmount) || authoritativeAmount <= 0) {
      return sendError(res, "Invalid booking fare", null, 400);
    }

    const order = await razorpay.orders.create({
      amount: Math.round(authoritativeAmount * 100), // paisa
      currency: "INR",
      receipt: booking._id.toString(),
    });

    booking.paymentStatusForOnline = "pending";
    booking.paymentMethod = "online";
    booking.razorpayOrderId = order.id;
    booking.totalFare = authoritativeAmount;
    await booking.save();

    return sendSuccess(res, "Order created", {
      orderId: order.id,
      amount: order.amount,
      key: process.env.RAZORPAY_KEY_ID,
      booking,
    });
  },
);

export const verifyPayment = tryCatch(async (req: AuthenticatedRequest, res) => {
  if (!req.user?._id) {
    return sendError(res, "Please Login First", null, 401);
  }

  const {
    bookingId,
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
  } = req.body;

  if (
    typeof bookingId !== "string" ||
    !mongoose.isValidObjectId(bookingId) ||
    typeof razorpay_order_id !== "string" ||
    typeof razorpay_payment_id !== "string" ||
    typeof razorpay_signature !== "string"
  ) {
    return sendError(res, "Invalid payment verification payload", null, 400);
  }

  const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
  if (!keySecret) {
    return sendError(res, "Payment configuration error", null, 500);
  }

  const generatedSignature = crypto
    .createHmac("sha256", keySecret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest("hex");

  if (!timingSafeMatch(generatedSignature, razorpay_signature)) {
    return sendError(res, "Payment verification failed", null, 400);
  }

  const existingBooking = await Booking.findOne({
    _id: bookingId,
    userId: req.user._id,
  });

  if (!existingBooking) {
    return sendError(res, "Booking not found", null, 404);
  }

  if (existingBooking.razorpayOrderId !== razorpay_order_id) {
    return sendError(res, "Order ID mismatch", null, 400);
  }

  const authoritativeFare = Number(
    existingBooking.totalFare || existingBooking.fare || 0,
  );
  const adminCommission = Math.round(authoritativeFare * 0.1);
  const partnerAmount = authoritativeFare - adminCommission;

  const booking = await Booking.findOneAndUpdate(
    {
      _id: bookingId,
      userId: req.user._id,
      razorpayOrderId: razorpay_order_id,
      bookingStatus: "awaiting_payment",
    },
    {
      $set: {
        paymentStatusForOnline: "paid",
        razorpayPaymentId: razorpay_payment_id,
        bookingStatus: "confirmed",
        totalFare: authoritativeFare,
        adminCommission,
        partnerAmount,
        paymentDeadline: null,
        expireAt: null,
      },
    },
    { new: true },
  );

  if (!booking) {
    return sendError(res, "Booking already processed or expired", null, 409);
  }

  try {
    await publishEvent("notify-partner", {
      event: "NOTIFY_PARTNER_IF_USER_SUCCESSFULLY_GET_PAYMNET",
      payload: {
        userId: booking.driverId.toString(),
        booking,
      },
    });
  } catch (error) {
    console.log("Queue failed but API success", error);
  }

  return sendSuccess(res, "Payment verified successfully", booking);
});

export const razorpayWebhook = tryCatch(async (req, res) => {
  const webhookSecret = (
    process.env.RAZORPAY_WEBHOOK_SECRET ||
    process.env.RAZORPAY_KEY_SECRET ||
    ""
  ).trim();
  const signatureHeader = req.headers["x-razorpay-signature"];
  const signature = typeof signatureHeader === "string" ? signatureHeader : "";
  const rawBodyBuf = (req as Request & { rawBody?: Buffer }).rawBody;

  if (!webhookSecret || !signature || !rawBodyBuf) {
    return res.status(400).json({ message: "Missing webhook signature or payload" });
  }

  const expectedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBodyBuf)
    .digest("hex");

  if (!timingSafeMatch(signature, expectedSignature)) {
    return res.status(400).json({ message: "Invalid webhook signature" });
  }

  const event = req.body?.event;

  if (event === "payment.captured") {
    const payment = req.body.payload?.payment?.entity;

    if (payment?.order_id) {
      const existing = await Booking.findOne({
        razorpayOrderId: payment.order_id,
        bookingStatus: "awaiting_payment",
      });

      if (existing) {
        const totalFare =
          existing.totalFare ||
          (payment.amount ? Number(payment.amount) / 100 : 0);
        const adminCommission = Math.round(totalFare * 0.1);
        const partnerAmount = totalFare - adminCommission;

        await Booking.findOneAndUpdate(
          {
            _id: existing._id,
            bookingStatus: "awaiting_payment",
          },
          {
            $set: {
              paymentStatusForOnline: "paid",
              razorpayPaymentId: payment.id,
              bookingStatus: "confirmed",
              paymentDeadline: null,
              expireAt: null,
              adminCommission,
              partnerAmount,
            },
          },
        );
      }
    }
  }

  res.status(200).json({
    received: true,
  });
});

export const createPaymentOrderForCOD = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.body;
    if (typeof bookingId !== "string" || !mongoose.isValidObjectId(bookingId)) {
      return sendError(res, "Valid bookingId is required", null, 400);
    }

    const existingBooking = await Booking.findOne({
      _id: bookingId,
      userId: req.user._id,
    });

    if (!existingBooking) {
      return sendError(res, "Booking not found", null, 404);
    }

    if (existingBooking.bookingStatus !== "awaiting_payment") {
      return sendError(
        res,
        `COD order cannot be created in ${existingBooking.bookingStatus} state`,
        null,
        409,
      );
    }

    if (
      existingBooking.paymentDeadline &&
      existingBooking.paymentDeadline < new Date()
    ) {
      existingBooking.bookingStatus = "expired";
      await existingBooking.save();
      return sendError(res, "Payment session has expired", null, 410);
    }

    const fareNumber = Number(
      existingBooking.totalFare || existingBooking.fare || 0,
    );
    const adminCommission = Math.round(fareNumber * 0.1);
    const partnerAmount = fareNumber - adminCommission;

    const booking = await Booking.findOneAndUpdate(
      {
        _id: bookingId,
        userId: req.user._id,
        bookingStatus: "awaiting_payment",
      },
      {
        $set: {
          paymentMethod: "cod",
          bookingStatus: "confirmed",
          totalFare: fareNumber,
          adminCommission,
          partnerAmount,
          paymentDeadline: null,
          expireAt: null,
        },
      },
      { new: true },
    );

    if (!booking) {
      return sendError(res, "Booking already processed or expired", null, 409);
    }

    try {
      await publishEvent("notify-partner", {
        event: "NOTIFY_PARTNER_IF_USER_SUCCESSFULLY_GET_PAYMNET",
        payload: {
          userId: booking.driverId.toString(),
          booking,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Order created Successfully", {
      booking,
    });
  },
);

export const getPartnerBookings = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const bookings = await Booking.find({
      driverId: req.user._id,
      bookingStatus: {
        $in: ["awaiting_payment", "confirmed"],
      },
    })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    return sendSuccess(res, "Partner bookings fetched successfully", bookings);
  },
);

export const getPartnerActiveRide = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const booking = await Booking.findOne({
      driverId: req.user._id,
      bookingStatus: {
        $in: ["confirmed", "started"],
      },
    }).sort({
      updatedAt: -1,
    });

    if (!booking) {
      return sendError(res, "No active ride found", null, 404);
    }

    return sendSuccess(res, "Active ride fetched successfully", booking);
  },
);

export const getRideDetailsAndBookingDetailsForUser = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;

    if (!bookingId) {
      return sendError(res, "Booking id are required", null, 401);
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      userId: req.user._id,
      bookingStatus: {
        $in: ["confirmed", "started"],
      },
    });

    if (!booking) {
      return sendError(res, "Booking not found", null, 404);
    }

    const partner = await serviceApi.get(
      `${process.env.AUTH_SERVICE_URL}/internal/user/${booking.driverId}`,
    );

    return sendSuccess(res, "Ride details fetched successfully", {
      booking,
      partner,
    });
  },
);

export const startRideByPartner = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;
    if (!bookingId) {
      return sendError(res, "Booking id required", null, 401);
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      driverId: req.user._id,
    });

    if (!booking) {
      return sendError(res, "Booking not found", null, 404);
    }

    if (booking.bookingStatus !== "confirmed") {
      return sendError(
        res,
        `Ride cannot be started. Current status is ${booking.bookingStatus}`,
      );
    }

    if (!booking.liveShareToken) {
      booking.liveShareToken = crypto.randomBytes(24).toString("hex");
    }
    booking.bookingStatus = "started";

    await booking.save();

    try {
      await triggerSafetyEmailForBooking(booking);
    } catch (error) {
      console.log("Safety email notification failed but ride started", error);
    }

    try {
      await publishEvent("notify-user-by-partner", {
        event: "NOTIFY_USER_RIDE_STARTED",
        payload: {
          userId: booking.userId,
          booking,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Ride started successfully", booking);
  },
);

export const shareRideWithFamily = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;
    const { familyEmail } = req.body;

    if (!bookingId) {
      return sendError(res, "Booking id is required", null, 400);
    }

    if (!isValidEmail(familyEmail)) {
      return sendError(
        res,
        "Please enter a valid family member email address",
        null,
        400,
      );
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      userId: req.user._id,
      bookingStatus: { $in: ["confirmed", "started"] },
    });

    if (!booking) {
      return sendError(res, "Active ride booking not found", null, 404);
    }

    const result = await triggerSafetyEmailForBooking(
      booking,
      familyEmail.trim().toLowerCase(),
    );

    if (!result) {
      return sendError(res, "Unable to send safety email", null, 400);
    }

    return sendSuccess(
      res,
      "Live location tracking link sent to family member",
      {
        familyEmail: result.familyEmail,
        liveShareToken: booking.liveShareToken,
        trackUrl: result.trackUrl,
        safetyEmailSentAt: booking.safetyEmailSentAt,
      },
    );
  },
);

export const getPublicLiveTrack = tryCatch(async (req, res) => {
  const { token } = req.params;

  if (!token || typeof token !== "string") {
    return sendError(res, "Tracking token is required", null, 400);
  }

  const booking = await Booking.findOne({ liveShareToken: token });

  if (!booking) {
    return sendError(res, "Tracking link is invalid or expired", null, 404);
  }

  const isActiveRide =
    booking.bookingStatus === "confirmed" ||
    booking.bookingStatus === "started";

  const [passenger, driver] = isActiveRide
    ? await Promise.all([
        serviceApi
          .get<InternalUserSummary>(
            `${process.env.AUTH_SERVICE_URL}/internal/user/${booking.userId}`,
          )
          .catch(() => null),
        serviceApi
          .get<InternalUserSummary>(
            `${process.env.AUTH_SERVICE_URL}/internal/user/${booking.driverId}`,
          )
          .catch(() => null),
      ])
    : [null, null];

  return sendSuccess(res, "Live tracking data fetched", {
    booking: {
      _id: booking._id,
      bookingStatus: booking.bookingStatus,
      ...(isActiveRide
        ? {
            pickupAddress: booking.pickupAddress,
            dropAddress: booking.dropAddress,
            pickupLocation: booking.pickupLocation,
            dropLocation: booking.dropLocation,
            driverMobileNumber: booking.driverMobileNumber,
          }
        : {}),
      createdAt: booking.createdAt,
      updatedAt: booking.updatedAt,
    },
    passenger: {
      name: passenger?.name || "NextRide Passenger",
      location: isActiveRide ? passenger?.location || null : null,
    },
    driver: {
      name: driver?.name || "NextRide Partner",
      image: isActiveRide ? driver?.image || null : null,
      location: isActiveRide ? driver?.location || null : null,
    },
  });
});

export const cancelRideByPartner = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;
    const { reason } = req.body;

    if (!bookingId) {
      return sendError(res, "Booking id required", null, 401);
    }

    if (!reason?.trim()) {
      return sendError(res, "Cancellation reason is required");
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      driverId: req.user._id,
    });

    if (!booking) {
      return sendError(res, "Booking not found", null, 404);
    }

    if (booking.bookingStatus === "completed") {
      return sendError(res, "Completed ride cannot be cancelled");
    }

    booking.bookingStatus = "cancelled";
    booking.cancelledBy = "partner";
    booking.cancleBookingReason = reason || "";

    await booking.save();
    bookingCache.invalidate("admin:dashboard");

    try {
      await publishEvent("notify-user-by-partner", {
        event: "NOTIFY_USER_RIDE_CANCELLED",
        payload: {
          userId: booking.userId,
          booking,
          reason,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Ride cancelled successfully", booking);
  },
);
//
export const generateDropOtp = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;

    if (!bookingId) {
      return sendError(res, "Booking id required", null, 401);
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      driverId: req.user._id,
    });

    if (!booking) {
      return sendError(res, "Booking not found", null, 404);
    }

    if (booking.bookingStatus !== "started") {
      return sendError(res, "Ride must be started first", null, 400);
    }

    const otp = crypto.randomInt(1000, 10000).toString();

    booking.dropOtp = otp;
    booking.dropOtpAttempts = 0;
    booking.dropOtpExpires = new Date(Date.now() + 10 * 60 * 1000);

    await booking.save();

    await publishEvent("notify-user-by-partner", {
      event: "NOTIFY_USER_FOR_OTP",
      payload: {
        userId: booking.userId,
        booking,
      },
    });

    return sendSuccess(res, "Drop OTP generated and sent to passenger", {
      sent: true,
    });
  },
);

export const verifyDropOtpAndCompleteRide = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;
    const rawOtp = req.body?.otp;

    if (typeof bookingId !== "string" || !mongoose.isValidObjectId(bookingId)) {
      return sendError(res, "Valid Booking id required", null, 400);
    }

    if (typeof rawOtp !== "string" || !/^\d{4}$/.test(rawOtp.trim())) {
      return sendError(res, "Valid 4-digit OTP is required", null, 400);
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      driverId: req.user._id,
    });

    if (!booking) {
      return sendError(res, "Booking not found", null, 404);
    }

    if (booking.bookingStatus !== "started") {
      return sendError(res, "Ride is not active", null, 400);
    }

    if (!booking.dropOtp) {
      return sendError(res, "Please generate drop OTP first", null, 400);
    }

    if (booking.dropOtpExpires && booking.dropOtpExpires < new Date()) {
      return sendError(res, "OTP expired", null, 400);
    }

    if ((booking.dropOtpAttempts || 0) >= 5) {
      booking.dropOtp = "";
      booking.dropOtpExpires = null;
      await booking.save();
      return sendError(
        res,
        "Too many invalid OTP attempts. Please generate a new OTP.",
        null,
        429,
      );
    }

    if (!timingSafeMatch(booking.dropOtp, rawOtp.trim())) {
      await Booking.updateOne(
        { _id: booking._id },
        { $inc: { dropOtpAttempts: 1 } },
      );
      return sendError(res, "Invalid OTP", null, 400);
    }

    const totalFare = booking.totalFare || booking.fare || 0;
    const adminCommission = Math.round(totalFare * 0.1);
    const partnerAmount = totalFare - adminCommission;

    const completedBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        driverId: req.user._id,
        bookingStatus: "started",
      },
      {
        $set: {
          bookingStatus: "completed",
          adminCommission,
          partnerAmount,
          dropOtp: "",
          dropOtpExpires: null,
          dropOtpAttempts: 0,
          ...(booking.paymentMethod === "cod"
            ? { paymentStatusForOnline: "paid" }
            : {}),
        },
      },
      { new: true },
    );

    if (!completedBooking) {
      return sendError(res, "Ride already completed", null, 409);
    }

    bookingCache.invalidate("admin:dashboard");

    await publishEvent("notify-user-by-partner", {
      event: "NOTIFY_USER_RIDE_COMPLETED",
      payload: {
        userId: completedBooking.userId,
        booking: completedBooking,
      },
    });

    return sendSuccess(res, "Ride completed successfully", completedBooking);
  },
);

export const completeRideByPartner = tryCatch(
  async (_req: AuthenticatedRequest, res) => {
    return sendError(
      res,
      "Drop OTP verification is required to complete this ride.",
      null,
      400,
    );
  },
);

export const cancelRideByUser = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return sendError(res, "Please Login First", null, 401);
    }

    const { bookingId } = req.params;
    const { reason } = req.body;

    if (!bookingId) {
      return sendError(res, "Booking id Required", null, 401);
    }

    if (!reason?.trim()) {
      return sendError(res, "Cancellation reason is required");
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      userId: req.user._id,
    });

    if (!booking) {
      return sendError(res, "Booking not found", null, 404);
    }

    if (booking.bookingStatus === "completed") {
      return sendError(res, "Completed ride cannot be cancelled");
    }

    if (booking.bookingStatus === "cancelled") {
      return sendError(res, "Ride already cancelled");
    }

    booking.bookingStatus = "cancelled";

    booking.cancelledBy = "user";

    booking.cancleBookingReason = reason.trim();

    await booking.save();
    bookingCache.invalidate("admin:dashboard");

    try {
      await publishEvent("notify-partner", {
        event: "NOTIFY_PARTNER_RIDE_CANCELLED_BY_USER",
        payload: {
          userId: booking.driverId,
          booking,
          reason,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return sendSuccess(res, "Ride cancelled successfully", booking);
  },
);

export const getUserRide = tryCatch(async (req: AuthenticatedRequest, res) => {
  const { userId } = req.params;

  if (!req.user?._id) {
    return sendError(res, "Please Login First", null, 401);
  }

  if (!userId) {
    return sendError(res, "User ID is required", null, 400);
  }

  if (req.user._id.toString() !== userId && req.user.role !== "admin") {
    return sendError(res, "Unauthorized access to ride details", null, 403);
  }

  const booking = await Booking.findOne({
    userId: userId,
    bookingStatus: {
      $in: ["started", "confirmed"],
    },
  }).sort({
    updatedAt: -1,
  });

  if (!booking) {
    return sendError(res, "Ride not found", null, 404);
  }

  return sendSuccess(res, "Ride fetched successfully", booking);
});

export const getAdminDashboard = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      return sendError(res, "Please Login First", null, 401);
    }

    if (req.user.role !== "admin") {
      return sendError(res, "You are not authorized", null, 403);
    }

    const cachedDashboard = bookingCache.get<Record<string, unknown>>("admin:dashboard");
    if (cachedDashboard) {
      return sendSuccess(res, "Revenue analytics fetched", cachedDashboard);
    }

    const today = new Date();

    const startOfToday = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    );

    const sevenDaysAgo = new Date();

    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    // =====================================================
    // REVENUE DATA (AGGREGATION - O(1) Memory, High Performance)
    // =====================================================

    const [overallStats, todayStats, last7DaysStats] = await Promise.all([
      Booking.aggregate([
        { $match: { bookingStatus: "completed" } },
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: "$adminCommission" },
            totalFareCollected: { $sum: "$totalFare" },
            totalPartnerPayout: { $sum: "$partnerAmount" },
            totalCompletedRides: { $sum: 1 },
          },
        },
      ]),
      Booking.aggregate([
        {
          $match: {
            bookingStatus: "completed",
            updatedAt: { $gte: startOfToday },
          },
        },
        {
          $group: {
            _id: null,
            todayRevenue: { $sum: "$adminCommission" },
          },
        },
      ]),
      Booking.aggregate([
        {
          $match: {
            bookingStatus: "completed",
            updatedAt: { $gte: sevenDaysAgo },
          },
        },
        {
          $group: {
            _id: null,
            last7DaysRevenue: { $sum: "$adminCommission" },
          },
        },
      ]),
    ]);

    const totalRevenue = overallStats[0]?.totalRevenue || 0;
    const totalFareCollected = overallStats[0]?.totalFareCollected || 0;
    const totalPartnerPayout = overallStats[0]?.totalPartnerPayout || 0;
    const totalCompletedRides = overallStats[0]?.totalCompletedRides || 0;

    const todayRevenue = todayStats[0]?.todayRevenue || 0;
    const last7DaysRevenue = last7DaysStats[0]?.last7DaysRevenue || 0;

    // =====================================================
    // CANCELLATION DATA
    // =====================================================

    const [totalCancelledRides, cancelledByUser, cancelledByPartner] =
      await Promise.all([
        Booking.countDocuments({ bookingStatus: "cancelled" }),
        Booking.countDocuments({ bookingStatus: "cancelled", cancelledBy: "user" }),
        Booking.countDocuments({ bookingStatus: "cancelled", cancelledBy: "partner" }),
      ]);

    // =====================================================
    // PARTNER ANALYTICS
    // =====================================================

    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

    const partnerStats = await Booking.aggregate([
      { $match: { updatedAt: { $gte: ninetyDaysAgo } } },
      {
        $group: {
          _id: "$driverId",

          totalBookings: {
            $sum: 1,
          },

          completedBookings: {
            $sum: {
              $cond: [
                {
                  $eq: ["$bookingStatus", "completed"],
                },
                1,
                0,
              ],
            },
          },

          cancelledBookings: {
            $sum: {
              $cond: [
                {
                  $eq: ["$bookingStatus", "cancelled"],
                },
                1,
                0,
              ],
            },
          },
        },
      },
      { $limit: 500 },
    ]);

    const partnersAnalytics = partnerStats.map((partner) => {
      const completionRate =
        partner.totalBookings > 0
          ? Number(
              (
                (partner.completedBookings / partner.totalBookings) *
                100
              ).toFixed(2),
            )
          : 0;

      const cancellationRate =
        partner.totalBookings > 0
          ? Number(
              (
                (partner.cancelledBookings / partner.totalBookings) *
                100
              ).toFixed(2),
            )
          : 0;

      return {
        partnerId: partner._id,

        totalBookings: partner.totalBookings,

        completedBookings: partner.completedBookings,

        cancelledBookings: partner.cancelledBookings,

        completionRate,

        cancellationRate,
      };
    });

    const eligiblePartners = partnersAnalytics.filter(
      (partner) => partner.totalBookings >= 5,
    );

    const bestPartner = [...eligiblePartners].sort(
      (a, b) => b.completionRate - a.completionRate,
    )[0];

    const worstPartner = [...eligiblePartners].sort(
      (a, b) => b.cancellationRate - a.cancellationRate,
    )[0];

    // =====================================================
    // FETCH PARTNER DETAILS
    // =====================================================

    let topCompletedPartner = null;
    let topCancelledPartner = null;

    if (bestPartner?.partnerId) {
      try {
        const partner = await serviceApi.get(
          `${process.env.AUTH_SERVICE_URL}/internal/user/${bestPartner.partnerId}`,
        );

        topCompletedPartner = {
          partner,

          totalBookings: bestPartner.totalBookings,

          completedBookings: bestPartner.completedBookings,

          cancelledBookings: bestPartner.cancelledBookings,

          completionRate: bestPartner.completionRate,

          cancellationRate: bestPartner.cancellationRate,
        };
      } catch (error) {
        console.log("TOP COMPLETED PARTNER ERROR", error);
      }
    }

    if (worstPartner?.partnerId) {
      try {
        const partner = await serviceApi.get(
          `${process.env.AUTH_SERVICE_URL}/internal/user/${worstPartner.partnerId}`,
        );

        topCancelledPartner = {
          partner,

          totalBookings: worstPartner.totalBookings,

          completedBookings: worstPartner.completedBookings,

          cancelledBookings: worstPartner.cancelledBookings,

          completionRate: worstPartner.completionRate,

          cancellationRate: worstPartner.cancellationRate,
        };
      } catch (error) {
        console.log("TOP CANCELLED PARTNER ERROR", error);
      }
    }

    // =====================================================
    // RECENT EARNINGS
    // =====================================================

    const recentEarnings = await Booking.find({
      bookingStatus: "completed",
    })
      .sort({
        updatedAt: -1,
      })
      .limit(20)
      .select(
        `
          _id
          userId
          driverId
          totalFare
          adminCommission
          partnerAmount
          paymentMethod
          updatedAt
        `,
      );

    // =====================================================
    // RESPONSE
    // =====================================================

    const dashboardPayload = {
      summary: {
        totalRevenue,
        todayRevenue,
        last7DaysRevenue,

        totalFareCollected,
        totalPartnerPayout,

        totalCompletedRides,
        totalCancelledRides,

        cancelledByUser,
        cancelledByPartner,
      },

      topCompletedPartner,

      topCancelledPartner,

      recentEarnings,
    };

    bookingCache.set("admin:dashboard", dashboardPayload, 60_000);

    return sendSuccess(res, "Revenue analytics fetched", dashboardPayload);
  },
);
