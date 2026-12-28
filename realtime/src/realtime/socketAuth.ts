import { Socket } from "socket.io";
import jwt, { JwtPayload } from "jsonwebtoken";
import { IUser } from "./types.js";
import dotenv from "dotenv";

dotenv.config();

export interface AuthenticatedSocket extends Socket {
  user?: IUser;
}

export const socketAuth = (
  socket: AuthenticatedSocket,
  next: (err?: Error) => void,
) => {
  try {
    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      return next(new Error("Server configuration error"));
    }

    const token = socket.handshake.auth.token;

    if (typeof token !== "string" || !token) {
      return next(new Error("Authentication token missing"));
    }

    const decoded = jwt.verify(token, jwtSecret, {
      algorithms: ["HS256"],
    }) as JwtPayload;

    if (!decoded || !decoded.user?._id) {
      return next(new Error("Invalid token"));
    }

    socket.user = decoded.user;

    next();
  } catch {
    next(new Error("Authentication failed"));
  }
};
