const escapeHtml = (str: string) =>
  str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const sendVerificationEmailHtmlContent = (otp: string) => {
  const safeOtp = escapeHtml(String(otp));
  return `
  <div style="font-family: Arial, sans-serif; background-color: #f4f6f8; padding: 20px;">
    
    <div style="max-width: 500px; margin: auto; background: #ffffff; border-radius: 10px; padding: 30px; text-align: center;">
      
      <h2 style="color: #333;">🔐 Email Verification</h2>
      
      <p style="color: #555; font-size: 16px;">
        Use the OTP below to verify your email address
      </p>

      <div style="margin: 30px 0;">
        <span style="
          display: inline-block;
          font-size: 28px;
          letter-spacing: 8px;
          font-weight: bold;
          color: #ffffff;
          background: #4CAF50;
          padding: 15px 25px;
          border-radius: 8px;
        ">
          ${safeOtp}
        </span>
      </div>

      <p style="color: #777; font-size: 14px;">
        This OTP is valid for <b>5 minutes</b>. Do not share it with anyone.
      </p>

      <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;" />

      <p style="color: #999; font-size: 12px;">
        If you didn’t request this, you can safely ignore this email.
      </p>

      <p style="margin-top: 20px; font-size: 14px; color: #555;">
        Thanks,<br/>
        <b>NextRide Team 🚀</b>
      </p>

    </div>

  </div>
  `;
};

export interface SafetyEmailPayload {
  passengerName: string;
  driverName: string;
  driverMobileNumber: string;
  pickupAddress: string;
  dropAddress: string;
  trackUrl: string;
}

export const sendSafetyTrackingEmailHtmlContent = (
  payload: SafetyEmailPayload,
) => {
  const passenger = escapeHtml(payload.passengerName || "Your family member");
  const driver = escapeHtml(payload.driverName || "NextRide Partner");
  const driverPhone = escapeHtml(payload.driverMobileNumber || "N/A");
  const pickup = escapeHtml(payload.pickupAddress || "Pickup Point");
  const drop = escapeHtml(payload.dropAddress || "Destination");
  const trackUrl = escapeHtml(payload.trackUrl);

  return `
  <div style="font-family: Arial, sans-serif; background-color: #0f172a; padding: 24px;">
    <div style="max-width: 560px; margin: auto; background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px; color: #f8fafc;">
      <div style="display: inline-block; background: #0284c7; color: #ffffff; font-size: 11px; font-weight: bold; letter-spacing: 1px; padding: 6px 12px; border-radius: 999px; text-transform: uppercase;">
        NextRide Live Safety Alert
      </div>

      <h2 style="color: #ffffff; margin: 16px 0 8px;">📍 ${passenger} started a ride</h2>
      <p style="color: #cbd5e1; font-size: 14px; line-height: 1.6; margin: 0 0 20px;">
        ${passenger} has shared their real-time ride tracking link with you so you can monitor their live location until they reach safely.
      </p>

      <div style="background: #0f172a; border: 1px solid #334155; border-radius: 12px; padding: 16px; margin-bottom: 20px;">
        <p style="margin: 0 0 10px; font-size: 13px; color: #94a3b8;">
          <strong style="color: #38bdf8;">Driver:</strong> ${driver} (${driverPhone})
        </p>
        <p style="margin: 0 0 10px; font-size: 13px; color: #94a3b8;">
          <strong style="color: #4ade80;">Pickup:</strong> ${pickup}
        </p>
        <p style="margin: 0; font-size: 13px; color: #94a3b8;">
          <strong style="color: #f87171;">Dropoff:</strong> ${drop}
        </p>
      </div>

      <div style="text-align: center; margin: 26px 0;">
        <a href="${trackUrl}" target="_blank" rel="noopener noreferrer" style="
          display: inline-block;
          background: linear-gradient(90deg, #2563eb, #06b6d4);
          color: #ffffff;
          text-decoration: none;
          font-size: 15px;
          font-weight: bold;
          padding: 14px 28px;
          border-radius: 10px;
        ">
          🗺️ View Live Location Map
        </a>
      </div>

      <p style="color: #94a3b8; font-size: 12px; word-break: break-all;">
        If the button doesn't work, open this link:<br/>
        <a href="${trackUrl}" style="color: #38bdf8;">${trackUrl}</a>
      </p>

      <hr style="margin: 24px 0; border: none; border-top: 1px solid #334155;" />
      <p style="color: #64748b; font-size: 12px; margin: 0;">
        Sent automatically by <b>NextRide Safety System</b>. Live tracking ends automatically when the ride completes.
      </p>
    </div>
  </div>
  `;
};