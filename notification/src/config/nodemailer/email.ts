import axios from "axios";
import {
  SafetyEmailPayload,
  sendSafetyTrackingEmailHtmlContent,
  sendVerificationEmailHtmlContent,
} from "./htmlEmail.js";
import { transporter } from "./nodeemail.js";

const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";

interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  senderName: string;
}

const sendEmail = async ({ to, subject, html, senderName }: SendEmailParams) => {
  const brevoApiKey = process.env.BREVO_API_KEY?.trim();
  const senderEmail = (
    process.env.BREVO_SENDER_EMAIL ||
    process.env.WEBSITE_EMAIL ||
    ""
  ).trim();

  if (brevoApiKey) {
    if (!senderEmail) {
      throw new Error(
        "BREVO_SENDER_EMAIL or WEBSITE_EMAIL must be configured when using BREVO_API_KEY",
      );
    }

    await axios.post(
      BREVO_API_URL,
      {
        sender: { name: senderName, email: senderEmail },
        to: [{ email: to }],
        subject,
        htmlContent: html,
      },
      {
        headers: {
          "api-key": brevoApiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        timeout: 10000,
      },
    );
    return;
  }

  const fromAddress = senderEmail
    ? `"${senderName}" <${senderEmail}>`
    : '"NextRide-App" <no-reply@pateleats.com>';

  await transporter.sendMail({
    from: fromAddress,
    to,
    subject,
    html,
  });
};

export const sendOtpOnEmail = async (otp: string, email: string) => {
  const html = sendVerificationEmailHtmlContent(otp);
  try {
    await sendEmail({
      to: email,
      subject: "Your OTP for Email Verification",
      html,
      senderName: "NextRide",
    });
  } catch (error) {
    console.error("Failed to send OTP email:", error);
    throw new Error("Failed to send OTP email");
  }
};

export const sendRideSafetyEmail = async (
  email: string,
  payload: SafetyEmailPayload,
) => {
  const html = sendSafetyTrackingEmailHtmlContent(payload);
  try {
    await sendEmail({
      to: email,
      subject: `🛡️ Live Ride Tracking: ${payload.passengerName} is on a NextRide trip`,
      html,
      senderName: "NextRide Safety",
    });
  } catch (error) {
    console.error("Failed to send ride safety email:", error);
    throw new Error("Failed to send ride safety email");
  }
};
