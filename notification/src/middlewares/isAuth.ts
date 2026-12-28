import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";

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
    req.user = decodeToken.user;
    next();
  } catch {
    res.status(401).json({
      message: "Invalid or expired token",
    });
  }
};
