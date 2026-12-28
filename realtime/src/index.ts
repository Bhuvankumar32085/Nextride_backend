import express, { NextFunction, Request, Response } from "express";
import dotenv from "dotenv";
import cors from "cors";
import compression from "compression";
import http from "http";
import mongoose from "mongoose";
import { initSocket } from "./realtime/socket.js";
import { socketHandler } from "./realtime/socketHandler.js";
import {
  finalReviewRejectionOrApproval,
  videoKycResult,
  videoKycResultForAdmin,
  videoKycStarted,
  videoKysReApply,
} from "./consumers/videoKycConsumer.js";
import {
  notifyPartnerForBooking,
  notifyUserForBookingByPartner,
} from "./consumers/bookingConsumer.js";
import chartRoute from "./route/chat.route.js";
import { connectDB } from "./configs/db.js";
dotenv.config();

if (!process.env.JWT_SECRET) {
  throw new Error(
    "JWT_SECRET environment variable is required in Realtime service",
  );
}

const allowedOrigin = (process.env.FRONTEND_URL || "").trim();

const app = express();
app.use(
  cors({
    origin: allowedOrigin || false,
    credentials: true,
  }),
);
app.use(compression());
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

const PORT = process.env.PORT || 5004;
const server = http.createServer(app);
const io = initSocket(server);

app.get("/", (_req, res) => {
  res.send("Realtime Service Running");
});

app.get("/health", (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    success: dbReady,
    service: "realtime",
    dbReady,
  });
});

socketHandler(io);

const initConsumers = async () => {
  try {
    await Promise.all([
      videoKycStarted(),
      videoKycResult(),
      videoKysReApply(),
      videoKycResultForAdmin(),
      finalReviewRejectionOrApproval(),
      notifyPartnerForBooking(),
      notifyUserForBookingByPartner(),
    ]);
    console.log("🐇 All Realtime consumers initialized successfully");
  } catch (error) {
    console.error("⚠️ Warning: Realtime RabbitMQ consumers failed to initialize:", error);
  }
};

app.use(chartRoute);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled Realtime service error:", err);
  res.status(500).json({ success: false, message: "Internal server error" });
});

const startServer = async () => {
  try {
    await connectDB();
    await initConsumers();
    server.listen(PORT, () => {
      console.log(`Real Time service is running on port ${PORT}`);
    });

    const shutdown = async () => {
      io.close();
      server.close(async () => {
        await mongoose.connection.close();
        process.exit(0);
      });
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  } catch (error) {
    console.error("Failed to start Realtime service:", error);
    process.exit(1);
  }
};

startServer();
