import mongoose from "mongoose";
import { Server } from "socket.io";
import { AuthenticatedSocket } from "./socketAuth.js";
import { publishEvent } from "../queues/publisher.js";
import { emitToUser } from "./emitters/emitToUser.js";
import ChatMessage from "../model/chat.model.js";
import BookingRef from "../model/booking.model.js";

export const socketHandler = (io: Server) => {
  const trackNsp = io.of("/track");
  trackNsp.on("connection", (trackSocket) => {
    trackSocket.on(
      "JOIN_TRACK_ROOM",
      async ({
        bookingId,
        token,
      }: {
        bookingId?: string;
        token?: string;
      }) => {
        try {
          if (
            typeof bookingId !== "string" ||
            typeof token !== "string" ||
            !mongoose.isValidObjectId(bookingId.trim()) ||
            !token.trim()
          ) {
            return;
          }

          const booking = await BookingRef.findOne({
            _id: bookingId.trim(),
            liveShareToken: token.trim(),
          })
            .select("_id")
            .lean();

          if (booking) {
            trackSocket.join(bookingId.trim());
          }
        } catch (err) {
          console.error("JOIN_TRACK_ROOM error:", err);
        }
      },
    );
  });

  io.on("connection", async (socket: AuthenticatedSocket) => {
    // personal room
    socket.join(socket.user!._id);

    console.log("Join user", socket.user!._id);

    await publishEvent("user.status", {
      event: "USER_ONLINE",
      payload: {
        userId: socket.user!._id.toString(),
      },
    });

    // event for lat lon update
    socket.on("user:location:update", async ({ lat, lon, timestamp }) => {
      try {
        if (
          typeof lat !== "number" ||
          typeof lon !== "number" ||
          !Number.isFinite(lat) ||
          !Number.isFinite(lon)
        ) {
          return;
        }
        await publishEvent("user.location", {
          event: "USER_LOCATION_UPDATED",
          payload: {
            userId: socket.user!._id.toString(),
            lat,
            lon,
            timestamp,
          },
        });
      } catch (error) {
        console.log("Queue failed but socket success", error);
      }
    });

    socket.on("SEND_MESSAGE", async ({ message, bookingId }) => {
      try {
        if (
          typeof bookingId !== "string" ||
          !mongoose.isValidObjectId(bookingId) ||
          typeof message?.text !== "string" ||
          !message.text.trim()
        ) {
          return;
        }

        const booking = await BookingRef.findById(bookingId)
          .select("userId driverId")
          .lean();

        if (!booking) return;

        const senderId = socket.user!._id.toString();
        const isPassenger = booking.userId === senderId;
        const isDriver = booking.driverId === senderId;
        if (!isPassenger && !isDriver) return;

        const authoritativeReceiverId = isPassenger
          ? booking.driverId
          : booking.userId;
        const authoritativeRole = isDriver ? "partner" : "user";

        const saved = await ChatMessage.create({
          bookingId,
          senderId,
          receiverId: authoritativeReceiverId,
          role: authoritativeRole,
          text: message.text.trim().slice(0, 1000),
        });

        io.to(authoritativeReceiverId).emit("RECEIVE_MESSAGE", saved);
      } catch (error) {
        console.log(error);
      }
    });

    socket.on(
      "PARTNER_LOCATION_UPDATE",
      async ({ bookingId, latitude, longitude }) => {
        try {
          if (
            socket.user?.role !== "partner" ||
            typeof bookingId !== "string" ||
            !mongoose.isValidObjectId(bookingId) ||
            typeof latitude !== "number" ||
            typeof longitude !== "number" ||
            !Number.isFinite(latitude) ||
            !Number.isFinite(longitude)
          ) {
            return;
          }

          const booking = await BookingRef.findById(bookingId)
            .select("userId driverId bookingStatus")
            .lean();

          if (
            !booking ||
            booking.driverId !== socket.user._id.toString() ||
            (booking.bookingStatus !== "confirmed" &&
              booking.bookingStatus !== "started")
          ) {
            return;
          }

          emitToUser(booking.userId, "USER_TRACK_PARTNER_LOCATION", {
            bookingId,
            latitude,
            longitude,
          });
          trackNsp.to(String(bookingId)).emit("TRACK_PARTNER_LOCATION", {
            bookingId,
            latitude,
            longitude,
          });
        } catch (error) {
          console.log("PARTNER_LOCATION_UPDATE ERROR", error);
        }
      },
    );

    socket.on(
      "USER_RIDE_LOCATION_UPDATE",
      async ({
        bookingId,
        latitude,
        longitude,
      }: {
        bookingId?: string;
        latitude?: number;
        longitude?: number;
      }) => {
        try {
          if (
            typeof bookingId !== "string" ||
            !mongoose.isValidObjectId(bookingId) ||
            typeof latitude !== "number" ||
            typeof longitude !== "number" ||
            !Number.isFinite(latitude) ||
            !Number.isFinite(longitude)
          ) {
            return;
          }

          const booking = await BookingRef.findById(bookingId)
            .select("userId bookingStatus")
            .lean();

          if (
            !booking ||
            booking.userId !== socket.user!._id.toString() ||
            (booking.bookingStatus !== "confirmed" &&
              booking.bookingStatus !== "started")
          ) {
            return;
          }

          trackNsp.to(String(bookingId)).emit("TRACK_USER_LOCATION", {
            bookingId,
            latitude,
            longitude,
          });
        } catch (error) {
          console.log("USER_RIDE_LOCATION_UPDATE ERROR", error);
        }
      },
    );

    // disconnect
    socket.on("disconnect", async () => {
      console.log("Disconnected:", socket.user?._id);
      if (socket.user?._id) {
        const remainingSockets =
          io.sockets.adapter.rooms.get(socket.user._id)?.size || 0;
        if (remainingSockets === 0) {
          try {
            await publishEvent("user.status", {
              event: "USER_OFFLINE",
              payload: {
                userId: socket.user._id.toString(),
              },
            });
          } catch (error) {
            console.log("Queue failed on disconnect", error);
          }
        }
      }
    });
  });
};
