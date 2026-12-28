import express, { NextFunction, Request, Response } from "express";
import dotenv from "dotenv";
import cors from "cors";
import compression from "compression";
import mongoose from "mongoose";
import userRoutes from "./route/user.route.js";
import { connectDB } from "./config/db.js";
import {
  changeRejectedReason,
  finalApproable,
  locationUpdateRealTime,
  setRejectedReason,
  startAddNumber,
  startOnboardingConsumer,
  userStatusConsumer,
} from "./consumer/onboarding.consumer.js";
import cookieParser from "cookie-parser";

dotenv.config();

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required in Auth service");
}

const app = express();
const PORT = process.env.PORT || 5000;
const allowedOrigin = (process.env.FRONTEND_URL || "").trim();

app.use(
  cors({
    origin: allowedOrigin || false,
    credentials: true,
  }),
);
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

app.get("/health", (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    success: dbReady,
    service: "auth",
    dbReady,
  });
});

app.use("/api/v1/user", userRoutes);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled Auth service error:", err);
  res.status(500).json({
    success: false,
    message: "Internal server error",
  });
});

const initConsumers = async () => {
  try {
    await Promise.all([
      startOnboardingConsumer(),
      startAddNumber(),
      changeRejectedReason(),
      setRejectedReason(),
      locationUpdateRealTime(),
      userStatusConsumer(),
      finalApproable(),
    ]);
    console.log("🐇 All Auth consumers initialized successfully");
  } catch (error) {
    console.error("⚠️ Warning: RabbitMQ consumer initialization failed:", error);
  }
};

const startServer = async () => {
  try {
    await connectDB();
    await initConsumers();
    const server = app.listen(PORT, () => {
      console.log(`Auth service is running on port ${PORT}`);
    });

    const shutdown = async () => {
      server.close(async () => {
        await mongoose.connection.close();
        process.exit(0);
      });
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  } catch (error) {
    console.error("Failed to start Auth service:", error);
    process.exit(1);
  }
};

startServer();
