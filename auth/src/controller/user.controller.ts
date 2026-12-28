import tryCatch from "../middlewares/tryCatch.js";
import User from "../model/user.model.js";
import jwt, { JwtPayload } from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import bcrypt from "bcryptjs";
import { AuthenticatedRequest } from "../middlewares/isAuth.js";
import { otpCreate } from "../config/otpCreate.js";
import axios from "axios";
import mongoose from "mongoose";
import { publishEvent } from "../config/rabbitmq.js";

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_VEHICLE_TYPES = new Set([
  "car",
  "bike",
  "loading",
  "truck",
  "auto",
]);
const ALLOWED_ROLES = new Set(["user", "partner", "admin"]);

const sanitizeUser = (user: any) => {
  if (!user) return user;
  const obj = typeof user.toObject === "function" ? user.toObject() : { ...user };
  delete obj.password;
  return obj;
};

const sendVerificationOtpViaNotification = async (
  email: string,
  otp: string,
  internalToken: string,
) => {
  const notifUrl = (process.env.NOTIFICATION_SERVICE_URL || "").trim();
  if (!notifUrl) {
    throw new Error("NOTIFICATION_SERVICE_URL is not configured");
  }
  const headers = {
    Authorization: `Bearer ${internalToken}`,
  };

  await axios.post(
    `${notifUrl}/api/v1/notification/create-otp`,
    { otp },
    { headers, timeout: 10000 },
  );

  await axios.post(
    `${notifUrl}/api/v1/notification/send-message`,
    {
      email,
      data: { otp },
      notificationType: "OTP_VERIFICATION",
    },
    { headers, timeout: 10000 },
  );
};

export const register = tryCatch(async (req, res) => {
  const rawName = req.body?.name;
  const rawEmail = req.body?.email;
  const password = req.body?.password;

  if (
    typeof rawName !== "string" ||
    typeof rawEmail !== "string" ||
    typeof password !== "string" ||
    !rawName.trim() ||
    !rawEmail.trim() ||
    !password
  ) {
    res
      .status(400)
      .json({ message: "Please provide name, email and password" });
    return;
  }

  if (!EMAIL_REGEX.test(rawEmail.trim())) {
    res.status(400).json({ message: "Please provide a valid email address" });
    return;
  }

  //check password length
  if (password.length < 6) {
    res.status(400).json({ message: "Password must be at least 6 characters" });
    return;
  }

  const name = rawName.trim().toLowerCase();
  const email = rawEmail.trim().toLowerCase();

  //   Check if user already exists
  const existingUser = await User.findOne({ email });

  if (existingUser && existingUser.isVerifiedEmail) {
    res.status(400).json({ message: "User already exists with this email" });
    return;
  } else if (existingUser) {
    const hashedPassword = await bcrypt.hash(password, 10);
    existingUser.name = name;
    existingUser.password = hashedPassword;
    await existingUser.save();

    const shortInternalToken = jwt.sign(
      {
        user: {
          name: existingUser.name,
          email: existingUser.email,
          _id: existingUser._id,
          role: existingUser.role,
        },
      },
      process.env.JWT_SECRET as string,
      { expiresIn: "5m" },
    );

    const otp = otpCreate();
    await sendVerificationOtpViaNotification(
      existingUser.email,
      otp,
      shortInternalToken,
    );

    return res.status(201).json({
      message:
        "User registered successfully but email is not verified, please verify your email",
      user: sanitizeUser(existingUser),
    });
  }

  //  hased password
  const hashedPassword = await bcrypt.hash(password, 10);

  //   Create new user
  const newUser = new User({
    name,
    email,
    password: hashedPassword,
    isVerifiedEmail: false,
    role: "user",
  });
  await newUser.save();

  const shortInternalToken = jwt.sign(
    {
      user: {
        name: newUser.name,
        email: newUser.email,
        _id: newUser._id,
        role: newUser.role,
      },
    },
    process.env.JWT_SECRET as string,
    { expiresIn: "5m" },
  );

  const otp = otpCreate();
  await sendVerificationOtpViaNotification(
    newUser.email,
    otp,
    shortInternalToken,
  );

  res.status(201).json({
    message:
      "User registered successfully but email is not verified, please verify your email",
    user: sanitizeUser(newUser),
  });
});

export const googleLogin = tryCatch(async (req, res) => {
  const { token } = req.body;

  if (typeof token !== "string" || !token.trim()) {
    return res.status(400).json({ message: "Google token is required" });
  }

  //  Verify Google Token
  const ticket = await client.verifyIdToken({
    idToken: token,
    audience: process.env.GOOGLE_CLIENT_ID!,
  });

  const payload = ticket.getPayload();

  if (!payload || !payload.email_verified) {
    return res.status(400).json({ message: "Invalid or unverified Google token" });
  }

  const { email, name, picture, sub } = payload;

  if (!email) {
    return res.status(400).json({ message: "Email not found" });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const userName = name || "User";

  let user = await User.findOne({ email: normalizedEmail });
  let message = "Login Successfully";

  if (!user) {
    user = await User.create({
      name: userName,
      email: normalizedEmail,
      googleId: sub,
      isVerifiedEmail: true,
      image: picture || "",
      role: "user",
    });
    message = "Account Created Successfully";
  } else if (!user.isVerifiedEmail || !user.googleId) {
    user.isVerifiedEmail = true;
    if (!user.googleId && sub) {
      user.googleId = sub;
    }
    await user.save();
  }

  //  Generate YOUR JWT
  const appToken = jwt.sign(
    {
      user: {
        name: user.name,
        email: user.email,
        _id: user._id,
        image: user.image,
        role: user.role,
      },
    },
    process.env.JWT_SECRET as string,
    { expiresIn: "7d" },
  );

  res.cookie("token", appToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({
    token: appToken,
    user: sanitizeUser(user),
    message,
  });
});

export const login = tryCatch(async (req, res) => {
  const rawEmail = req.body?.email;
  const password = req.body?.password;

  if (
    typeof rawEmail !== "string" ||
    typeof password !== "string" ||
    !rawEmail.trim() ||
    !password
  ) {
    res.status(400).json({ message: "Please provide email and password" });
    return;
  }

  const email = rawEmail.trim().toLowerCase();

  const user = await User.findOne({ email }).select("+password");
  if (!user || !user.password) {
    res.status(400).json({ message: "Invalid email or password" });
    return;
  }

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    res.status(400).json({ message: "Invalid email or password" });
    return;
  }

  if (!user.isVerifiedEmail) {
    res.status(400).json({ message: "Please verify your email before login" });
    return;
  }

  const token = jwt.sign(
    {
      user: {
        name: user.name,
        email: user.email,
        _id: user._id,
        role: user.role,
      },
    },
    process.env.JWT_SECRET as string,
    { expiresIn: "7d" },
  );

  res.cookie("token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({
    token,
    user: sanitizeUser(user),
    message: "Login Successfully",
  });
});

export const verifyEmailAfterOtpIsValid = tryCatch(async (req, res) => {
  const rawEmail = req.body?.email;
  if (typeof rawEmail !== "string" || !rawEmail.trim()) {
    return res.status(400).json({ message: "Email is required" });
  }
  const email = rawEmail.trim().toLowerCase();
  const user = await User.findOne({ email });
  if (!user) {
    return res.status(404).json({ message: "User not found" });
  }
  user.isVerifiedEmail = true;
  await user.save();
  return res.status(200).json({ message: "Email verified successfully" });
});

export const getCurrentUser = tryCatch(async (req, res) => {
  const token = req.headers.authorization?.split(" ")[1];

  if (!token || token === "null" || token === "undefined") {
    res.clearCookie("token", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    });
    return res.status(401).json({ message: "Unauthorized: No token" });
  }

  let decodedToken: JwtPayload;

  try {
    decodedToken = jwt.verify(token, process.env.JWT_SECRET as string, {
      algorithms: ["HS256"],
    }) as JwtPayload;
  } catch (error: any) {
    if (error.name === "TokenExpiredError") {
      return res.status(401).json({ message: "Token expired" });
    }

    return res.status(401).json({ message: "Invalid token" });
  }

  if (!decodedToken?.user?._id) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const user = await User.findById(decodedToken.user._id).select("-password");

  if (!user) {
    return res.status(404).json({ message: "User not found" });
  }

  return res.status(200).json({
    success: true,
    user,
  });
});

export const logout = tryCatch(async (req, res) => {
  res.clearCookie("token", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
  });

  return res.json({ message: "Logged out successfully" });
});

export const findTotalPartner = tryCatch(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const page = Math.max(Number(req.query.page) || 1, 1);

  const [
    totalPartners,
    approvedPartners,
    pendingPartners,
    rejectedPartners,
    reviewPartners,
  ] = await Promise.all([
    User.countDocuments({ role: "partner" }),
    User.countDocuments({ role: "partner", partnerStatus: "approved" }),
    User.countDocuments({ role: "partner", partnerStatus: "pending" }),
    User.countDocuments({ role: "partner", partnerStatus: "rejected" }),
    User.find({
      role: "partner",
      partnerOnboardingSteps: 3,
    })
      .select(
        "name email mobileNumber image partnerStatus partnerOnboardingSteps createdAt",
      )
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);

  return res.status(200).json({
    success: true,
    message: "Total partners fetched",
    data: {
      totalPartners,
      approvedPartners,
      pendingPartners,
      rejectedPartners,
      reviewPartners,
    },
  });
});

export const getUserDetailsForAdmin = tryCatch(async (req, res) => {
  const userId = String(req.params.userId || "");

  if (!mongoose.isValidObjectId(userId)) {
    return res.status(400).json({
      success: false,
      message: "Invalid user ID",
    });
  }

  const user = await User.findById(userId).select("-password").lean();

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  return res.status(200).json({
    success: true,
    data: {
      user,
    },
  });
});

export const partnerReview = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    // admin check
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    const partnerId = String(req.params.partnerId || "");
    const { action, reason } = req.body;

    if (!mongoose.isValidObjectId(partnerId)) {
      return res.status(400).json({
        success: false,
        message: "Valid Partner ID required",
        data: null,
      });
    }

    if (!["approved", "rejected"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "Invalid action, must be 'approved' or 'rejected'",
        data: null,
      });
    }

    const partner = await User.findById(partnerId).select("-password");

    if (!partner || partner.role !== "partner") {
      return res.status(404).json({
        success: false,
        message: "Partner not found",
        data: null,
      });
    }

    partner.partnerStatus = action === "approved" ? "pending" : "rejected";
    partner.partnerOnboardingSteps = action === "approved" ? 4 : 3;

    if (action === "approved") {
      partner.videoKycStatus = "pending";
      try {
        await publishEvent("partner.approved", {
          event: "PARTNER_APPROVED",
          payload: {
            userId: partnerId,
          },
        });
      } catch (error) {
        console.log("Queue failed but API success", error);
      }
    } else {
      partner.rejectedReason =
        typeof reason === "string" && reason.trim()
          ? reason.trim()
          : "No reason provided";
    }

    await partner.save();

    return res.status(200).json({
      success: true,
      message: `Partner ${action}d successfully`,
      data: {
        partner: sanitizeUser(partner),
      },
    });
  },
);

export const getPendingVideoKycPartners = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    // admin check
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const page = Math.max(Number(req.query.page) || 1, 1);

    const partners = await User.find({
      role: "partner",
      partnerStatus: "pending",
      partnerOnboardingSteps: 4,
      videoKycStatus: { $in: ["pending", "in_progress"] },
    })
      .select("-password")
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    return res.status(200).json({
      success: true,
      message: "Pending video KYC partners fetched successfully",
      data: {
        partners,
      },
    });
  },
);

export const startVideoKyc = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    // admin check
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    const { partnerId } = req.body;

    if (typeof partnerId !== "string" || !mongoose.isValidObjectId(partnerId)) {
      return res.status(400).json({
        success: false,
        message: "Valid Partner ID required",
        data: null,
      });
    }

    const partner = await User.findById(partnerId).select("-password");

    if (!partner || partner.role !== "partner") {
      return res.status(404).json({
        success: false,
        message: "Partner not found",
        data: null,
      });
    }

    // generate unique room id for video kyc
    const roomId = `kyc_${partnerId}_${Date.now()}`; // example: kyc_1234567890_1616161616161
    partner.videoKycRoomId = roomId;
    partner.videoKycStatus = "in_progress";
    await partner.save();

    try {
      await publishEvent("video-kyc-started", {
        event: "VIDEO_KYC_STARTED",
        payload: {
          userId: partnerId,
          partner,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    // same emit for admin
    try {
      await publishEvent("video-kyc-started", {
        event: "VIDEO_KYC_STARTED",
        payload: {
          userId: req.user?._id,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return res.status(200).json({
      success: true,
      message: "Video KYC started successfully",
      data: {
        roomId,
      },
    });
  },
);

export const handleVideoKycResult = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    // admin check
    if (req.user?.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    const { roomId, status, rejectionReason } = req.body;

    if (typeof roomId !== "string" || !roomId.trim()) {
      return res.status(400).json({
        success: false,
        message: "Valid Room ID is required",
        data: null,
      });
    }

    // check status must be either approved or rejected
    if (!["approved", "rejected"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid status, must be 'approved' or 'rejected'",
        data: null,
      });
    }

    // check if status is rejected then rejection reason must be provided
    if (
      status === "rejected" &&
      (typeof rejectionReason !== "string" || !rejectionReason.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Rejection reason is required when status is rejected",
        data: null,
      });
    }

    const partner = await User.findOne({ videoKycRoomId: roomId.trim() }).select(
      "-password",
    );

    if (!partner || partner.role !== "partner") {
      return res.status(404).json({
        success: false,
        message: "Partner not found for the given room ID",
        data: null,
      });
    }

    if (
      partner.videoKycStatus !== "in_progress" &&
      partner.videoKycStatus !== "pending"
    ) {
      return res.status(409).json({
        success: false,
        message: `Video KYC is already ${partner.videoKycStatus}`,
        data: null,
      });
    }

    if (status === "approved") {
      partner.videoKycStatus = "approved";
      partner.partnerOnboardingSteps = 5; // onboarding complete
      partner.videoKycRejectedReason = "";
    } else {
      partner.videoKycStatus = "rejected";
      partner.partnerOnboardingSteps = 4;
      partner.videoKycRejectedReason =
        rejectionReason.trim() || "No reason provided";
    }

    await partner.save();

    // publish event to queue
    try {
      await publishEvent("video-kyc-result", {
        event: "VIDEO_KYC_RESULT",
        payload: {
          userId: partner._id,
          partner,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }
    // for admin dashboard
    try {
      await publishEvent("video-kyc-result-admin", {
        event: "VIDEO_KYC_RESULT_ADMIN",
        payload: {
          userId: req.user?._id,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return res.status(200).json({
      success: true,
      message: `Video KYC ${status} successfully`,
      status,
      data: {
        partner,
      },
    });
  },
);

export const handlePartnerVideoKysReApply = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (req.user?.role !== "partner") {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    const partnerId = req.user._id;

    const partner = await User.findById(partnerId);

    if (!partner || partner.role !== "partner") {
      return res.status(404).json({
        success: false,
        message: "Partner not found",
        data: null,
      });
    }
    if (partner.videoKycStatus !== "rejected") {
      return res.status(400).json({
        success: false,
        message: "Video KYC is not in rejected state",
        data: null,
      });
    }

    partner.videoKycStatus = "pending";
    partner.videoKycRejectedReason = "";
    await partner.save();

    // // publish event to queue for admin deshboard
    try {
      const admin = await User.findOne({ role: "admin" });

      await publishEvent("video-kyc-reapply", {
        event: "VIDEO_KYC_REAPPLY",
        payload: {
          userId: admin?._id,
        },
      });
    } catch (error) {
      console.log("Queue failed but API success", error);
    }

    return res.status(200).json({
      success: true,
      message: "Re-applied for video KYC successfully",
      data: {
        partner,
      },
    });
  },
);

export const checkPartnerOnboardingStatusIS6 = tryCatch(async (_req, res) => {
  const partnerIds = await User.find({
    role: "partner",
    partnerOnboardingSteps: 6,
  })
    .select("_id")
    .limit(200)
    .lean();

  return res.status(200).json({
    success: true,
    message: "Partner onboarding step 6 status fetched successfully",
    data: {
      partnerIds,
    },
  });
});

export const getPartnerWithIn5_Km = tryCatch(async (req, res) => {
  const { pickupLat, pickupLon, vehicleType, maxDistance } = req.body;

  const latNum = Number(pickupLat);
  const lonNum = Number(pickupLon);

  if (
    pickupLat === undefined ||
    pickupLon === undefined ||
    !Number.isFinite(latNum) ||
    !Number.isFinite(lonNum) ||
    (latNum === 0 && lonNum === 0)
  ) {
    return res.status(400).json({
      success: false,
      message: "Valid pickupLat and pickupLon coordinates are required",
      data: [],
    });
  }

  if (
    typeof vehicleType !== "string" ||
    !ALLOWED_VEHICLE_TYPES.has(vehicleType)
  ) {
    return res.status(400).json({
      success: false,
      message: "Valid Vehicle Type is required",
      data: [],
    });
  }

  let ownerIds: string[] = [];
  let vehicles: any[] = [];

  try {
    const { data } = await axios.post(
      `${process.env.RIDER_SERVICE}/get-vehicle-by-vehicle-type`,
      {
        vehicleType,
      },
      {
        headers: {
          "x-service-secret": process.env.COMMUNICATION_SECRET || "",
          communication_secret: process.env.COMMUNICATION_SECRET || "",
        },
        timeout: 8000,
      },
    );

    ownerIds = data.ownerIds || [];
    vehicles = data.data || [];
  } catch (error) {
    console.log("Error fetching vehicles from Ride service:", error);

    return res.status(502).json({
      success: false,
      message: "Unable to fetch vehicles from Ride service",
      data: [],
    });
  }

  if (ownerIds.length === 0) {
    return res.status(200).json({
      success: true,
      message: "No approved partners found with the requested vehicle type",
      totalPartners: 0,
      data: [],
    });
  }

  const parsedDistance = Number(maxDistance);
  const radiusInMeters = Number.isFinite(parsedDistance)
    ? Math.min(Math.max(parsedDistance, 1000), 50000)
    : 15000;

  const validOwnerObjectIds = ownerIds
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (validOwnerObjectIds.length === 0) {
    return res.status(200).json({
      success: true,
      message: "No approved partners found",
      totalPartners: 0,
      data: [],
    });
  }

  const nearbyPartners = await User.aggregate([
    {
      $geoNear: {
        near: {
          type: "Point",
          coordinates: [lonNum, latNum],
        },
        distanceField: "distance",
        maxDistance: radiusInMeters,
        spherical: true,
      },
    },
    {
      $match: {
        role: "partner",
        _id: {
          $in: validOwnerObjectIds,
        },
      },
    },
    { $limit: 50 },
    {
      $project: {
        _id: 1,
        name: 1,
        image: 1,
        isOnline: 1,
        location: 1,
        distance: 1,
      },
    },
  ]);

  const vehicleByOwner = new Map<string, any>();
  for (const v of vehicles) {
    if (v?.owner) {
      vehicleByOwner.set(v.owner.toString(), v);
    }
  }

  const finalResult = nearbyPartners
    .map((partner) => {
      const vehicle = vehicleByOwner.get(partner._id.toString());
      if (!vehicle) return null;

      return {
        ...partner,
        vehicle,
      };
    })
    .filter(Boolean);

  return res.status(200).json({
    success: true,
    message: "Nearby partners fetched successfully",
    totalPartners: finalResult.length,
    data: finalResult,
  });
});

export const getFinderById = tryCatch(async (req, res) => {
  const finderId = String(req.params.finderId || "");
  const finderRole = String(req.params.finderRole || "");

  if (
    !mongoose.isValidObjectId(finderId) ||
    !ALLOWED_ROLES.has(finderRole)
  ) {
    return res.status(400).json({
      success: false,
      message: "Valid finderId and finderRole are required",
      data: null,
    });
  }

  const finder = await User.findOne({
    _id: finderId,
    role: finderRole as "user" | "partner" | "admin",
  })
    .select("-password")
    .lean();

  if (!finder) {
    return res.status(404).json({
      success: false,
      message: `${finderRole} not found`,
      data: null,
    });
  }

  return res.status(200).json({
    success: true,
    message: `${finderRole} fetched successfully`,
    data: finder,
  });
});

export const addmobileNumber = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return res.status(401).json({
        success: false,
        message: "Please Login First",
        data: null,
      });
    }

    const { mobileNumber } = req.body;

    if (typeof mobileNumber !== "string" || !mobileNumber.trim()) {
      return res.status(400).json({
        success: false,
        message: "Mobile Number is required",
        data: null,
      });
    }

    if (!/^[6-9]\d{9}$/.test(mobileNumber.trim())) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid mobile number",
        data: null,
      });
    }

    const user = await User.findByIdAndUpdate(
      req.user._id,
      {
        mobileNumber: mobileNumber.trim(),
      },
      {
        new: true,
      },
    ).select("-password");

    return res.status(200).json({
      success: true,
      message: "Mobile Number Added Successfully",
      data: user,
    });
  },
);

export const addFamilyEmail = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user?._id) {
      return res.status(401).json({
        success: false,
        message: "Please Login First",
        data: null,
      });
    }

    const { familyEmail } = req.body;
    const trimmedEmail = typeof familyEmail === "string" ? familyEmail.trim().toLowerCase() : "";

    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid family email address",
        data: null,
      });
    }

    const user = await User.findByIdAndUpdate(
      req.user._id,
      { familyEmail: trimmedEmail },
      { new: true },
    ).select("-password");

    return res.status(200).json({
      success: true,
      message: "Family safety email saved successfully",
      data: user,
    });
  },
);

export const getUserByIdInternal = tryCatch(async (req, res) => {
  const userId = String(req.params.userId || "");

  if (!mongoose.isValidObjectId(userId)) {
    return res.status(400).json({
      success: false,
      message: "Valid userId is required",
    });
  }

  const user = await User.findById(userId).select("-password").lean();

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  return res.status(200).json({
    success: true,
    message: "User fetched successfully",
    data: user,
  });
});
