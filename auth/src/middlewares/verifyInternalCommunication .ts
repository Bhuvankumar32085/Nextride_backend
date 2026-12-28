import crypto from "node:crypto";
import { Request, Response, NextFunction } from "express";

const timingSafeMatch = (a: string, b: string) => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

export const verifyInternalCommunication = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const provided =
    req.headers["x-service-secret"] ||
    req.headers["communication_secret"] ||
    req.headers["service_secret"];

  const providedStr = typeof provided === "string" ? provided : "";
  const validSecrets = [
    process.env.COMMUNICATION_SECRET,
    process.env.SERVICE_SECRET,
  ].filter((s): s is string => typeof s === "string" && s.length > 0);

  if (
    !providedStr ||
    validSecrets.length === 0 ||
    !validSecrets.some((expected) => timingSafeMatch(providedStr, expected))
  ) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized service communication",
      data: null,
    });
  }

  next();
};
