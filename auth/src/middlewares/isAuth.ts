import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import User from "../model/user.model.js";

export interface IUser {
  _id: string;
  name: string;
  email: string;
  role: "user" | "partner" | "admin";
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

    const dbUser = await User.findById(decodeToken.user._id)
      .select("_id name email role")
      .lean();

    if (!dbUser) {
      res.status(401).json({
        message: "User no longer exists",
      });
      return;
    }

    req.user = {
      _id: dbUser._id.toString(),
      name: dbUser.name,
      email: dbUser.email,
      role: dbUser.role,
    };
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
