import mongoose from "mongoose";
import dns from "node:dns";

if (process.platform === "win32" || process.env.FORCE_PUBLIC_DNS === "true") {
  try {
    dns.setServers(["8.8.8.8", "1.1.1.1", "8.8.4.4"]);
  } catch {
    // Ignore if custom DNS cannot be set
  }
}

export const connectDB = async () => {
  const mongoUrl = (process.env.MONGO_URL || "").trim();
  if (!mongoUrl) {
    throw new Error("MONGO_URL environment variable is not defined");
  }
  try {
    await mongoose.connect(mongoUrl);
    console.log("Auth DB Connected successfully");
  } catch (err: any) {
    console.error("Auth DB connection error:", err.message || err);
    throw err;
  }
};
