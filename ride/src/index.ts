import express, { NextFunction, Request, Response } from "express";
import dotenv from "dotenv";
import cors from "cors";
import compression from "compression";
import mongoose from "mongoose";
import { connectDB } from "./config/db.js";
import userRoutes from "./route/ride.router.js";
import { startPartnerApprovedConsumer } from "./consumer/onboarding.consumer.js";
dotenv.config();

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required in Ride service");
}

const app = express();
const PORT = process.env.PORT || 5002;
const allowedOrigin = (process.env.FRONTEND_URL || "").trim();

app.use(
  cors({
    origin: allowedOrigin || false,
    credentials: true,
  }),
);
app.use(compression());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

app.get("/health", (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    success: dbReady,
    service: "ride",
    dbReady,
  });
});

const initConsumers = async () => {
  try {
    await startPartnerApprovedConsumer();
    console.log("🐇 Ride consumers initialized successfully");
  } catch (error) {
    console.error("⚠️ Warning: Ride RabbitMQ consumers failed to initialize:", error);
  }
};

app.use("/api/v1/ride", userRoutes);

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err?.name === "MulterError" || err?.message?.includes("Only JPEG")) {
    res.status(400).json({ success: false, message: err.message });
    return;
  }
  console.error("Unhandled Ride service error:", err);
  res.status(500).json({ success: false, message: "Internal server error" });
});

const startServer = async () => {
  try {
    await connectDB();
    await initConsumers();
    const server = app.listen(PORT, () => {
      console.log(`Ride service is running on port ${PORT}`);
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
    console.error("Failed to start Ride service:", error);
    process.exit(1);
  }
};

startServer();
