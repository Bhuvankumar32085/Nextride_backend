import express, { NextFunction, Request, Response } from "express";
import dotenv from "dotenv";
import cors from "cors";
import compression from "compression";
import mongoose from "mongoose";
import userRoutes from "./route/notification.route.js";
import { connectDB } from "./config/db.js";
import { startSafetyEmailConsumer } from "./consumer/safety.consumer.js";
dotenv.config();

if (!process.env.JWT_SECRET) {
  throw new Error(
    "JWT_SECRET environment variable is required in Notification service",
  );
}

const app = express();
const PORT = process.env.PORT || 5001;
const allowedOrigin = (process.env.FRONTEND_URL || "").trim();

app.use(
  cors({
    origin: allowedOrigin || false,
    credentials: true,
  }),
);
app.use(compression());
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

app.use("/api/v1/notification", userRoutes);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled Notification service error:", err);
  res.status(500).json({ success: false, message: "Internal server error" });
});

const startServer = async () => {
  try {
    await connectDB();
    startSafetyEmailConsumer().catch((error) => {
      console.error("⚠️ Warning: Notification RabbitMQ safety consumer failed:", error);
    });

    const server = app.listen(PORT, () => {
      console.log(`Notification service is running on port ${PORT}`);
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
    console.error("Failed to start Notification service:", error);
    process.exit(1);
  }
};

startServer();
