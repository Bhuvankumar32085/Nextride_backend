import crypto from "node:crypto";
import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";

export interface IUser {
  _id: string;
  name: string;
  email: string;
  role: "user" | "partner" | "admin";
  image?: string;
  mobileNumber?: string;
  partnerStatus?: "pending" | "approved" | "rejected";
  partnerOnboardingSteps?: number;
  createdAt?: Date;
}

export interface AuthenticatedRequest extends Request {
  user?: IUser | null;
}

export const isAuth = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      res.status(500).json({ message: "Server configuration error" });
      return;
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({
        message: "Please Login - Header missing",
      });
      return;
    }
    const token = authHeader.split(" ")[1];
    if (!token) {
      res.status(401).json({
        message: "Please Login - Token missing",
      });
      return;
    }
    const decodeToken = jwt.verify(token, secret, {
      algorithms: ["HS256"],
    }) as JwtPayload;

    if (!decodeToken?.user?._id) {
      res.status(401).json({
        message: "Invalid Token",
      });
      return;
    }
    req.user = decodeToken.user;
    next();
  } catch {
    res.status(401).json({
      message: "Invalid or expired token",
    });
  }
};

export const requireRole = (...roles: Array<IUser["role"]>) => {
  return (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: "Forbidden: insufficient permissions",
        data: null,
      });
      return;
    }
    next();
  };
};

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
): void => {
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
    res.status(401).json({
      success: false,
      message: "Unauthorized service communication",
      data: null,
    });
    return;
  }

  next();
};
