import express, { NextFunction, Request, Response } from "express";
import {
  getAiSuggestions,
  getChatMessages,
} from "../controller/chat.controller.js";
import { isAuth } from "../middlewares/isAuth.js";

const router = express.Router();

const aiBuckets = new Map<string, { count: number; resetAt: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of aiBuckets.entries()) {
    if (v.resetAt <= now) aiBuckets.delete(k);
  }
}, 60_000).unref();

const aiRateLimit = (req: Request, res: Response, next: NextFunction) => {
  const ip =
    (typeof req.headers["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",")[0]?.trim()
      : undefined) ||
    req.ip ||
    "unknown";
  const now = Date.now();
  const bucket = aiBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    aiBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    return next();
  }
  if (bucket.count >= 20) {
    return res
      .status(429)
      .json({ success: false, message: "Too many AI suggestion requests" });
  }
  bucket.count += 1;
  next();
};

router.get("/messages/:bookingId", isAuth, getChatMessages);
router.post("/chat/ai-suggestions", isAuth, aiRateLimit, getAiSuggestions);

export default router;
