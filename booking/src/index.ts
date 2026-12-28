import express, { NextFunction, Request, Response } from "express";
import dotenv from "dotenv";
import cors from "cors";
import compression from "compression";
import mongoose from "mongoose";
import { connectDB } from "./config/db.js";
import bookingRoute from "./route/bookingRoute.js";

dotenv.config();

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required in Booking service");
}

const app = express();
const PORT = process.env.PORT || 5005;
const allowedOrigin = (process.env.FRONTEND_URL || "").trim();

app.use(
  cors({
    origin: allowedOrigin || false,
    credentials: true,
  }),
);
app.use(compression());
app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      (req as Request & { rawBody?: Buffer }).rawBody = buf;
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

app.get("/health", (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    success: dbReady,
    service: "booking",
    dbReady,
  });
});

app.use("/api/v1/booking", bookingRoute);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled Booking service error:", err);
  res.status(500).json({ success: false, message: "Internal server error" });
});

const startServer = async () => {
  try {
    await connectDB();
    console.log("Booking DB connected successfully");

    const server = app.listen(PORT, () => {
      console.log(`Booking service is running on port ${PORT}`);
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
    console.error("Booking DB connection failed:", error);
    process.exit(1);
  }
};

startServer();
