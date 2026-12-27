import {
  SafetyEmailPayload,
  sendSafetyTrackingEmailHtmlContent,
  sendVerificationEmailHtmlContent,
} from "./htmlEmail.js";
import { transporter } from "./nodeemail.js";

const FROM_EMAIL = process.env.WEBSITE_EMAIL
  ? `"NextRide Safety" <${process.env.WEBSITE_EMAIL}>`
  : '"NextRide-App" <no-reply@pateleats.com>';

export const sendOtpOnEmail = async (otp: string, email: string) => {
  const html = sendVerificationEmailHtmlContent(otp);
  try {
    await transporter.sendMail({
      from: FROM_EMAIL,
      to: email,
      subject: "Your OTP for Email Verification",
      html,
    });
  } catch (error) {
    console.error(error);
    throw new Error("Failed to send OTP email");
  }
};

export const sendRideSafetyEmail = async (
  email: string,
  payload: SafetyEmailPayload,
) => {
  const html = sendSafetyTrackingEmailHtmlContent(payload);
  try {
    await transporter.sendMail({
      from: FROM_EMAIL,
      to: email,
      subject: `🛡️ Live Ride Tracking: ${payload.passengerName} is on a NextRide trip`,
      html,
    });
  } catch (error) {
    console.error("Failed to send ride safety email:", error);
    throw new Error("Failed to send ride safety email");
  }
};
