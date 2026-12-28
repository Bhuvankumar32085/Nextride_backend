import mongoose from "mongoose";

export interface IBookingRef {
  _id: mongoose.Types.ObjectId;
  userId: string;
  driverId: string;
  bookingStatus: string;
  liveShareToken?: string;
}

const bookingRefSchema = new mongoose.Schema<IBookingRef>(
  {
    userId: { type: String },
    driverId: { type: String },
    bookingStatus: { type: String },
    liveShareToken: { type: String },
  },
  { collection: "bookings" },
);

const BookingRef =
  (mongoose.models.Booking as mongoose.Model<IBookingRef>) ||
  mongoose.model<IBookingRef>("Booking", bookingRefSchema);

export default BookingRef;
