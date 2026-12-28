import { connectRabbitMQ } from "../config/rabbitmq.js";
import { sendRideSafetyEmail } from "../config/nodemailer/email.js";

export const startSafetyEmailConsumer = async () => {
  const channel = await connectRabbitMQ();
  const queue = "notification.safety";
  await channel.assertQueue(queue, { durable: true });
  await channel.prefetch(5);

  console.log("🛡️ Notification safety email consumer listening...");

  channel.consume(queue, async (msg) => {
    if (!msg) return;

    try {
      const data = JSON.parse(msg.content.toString());

      if (data.event === "SEND_RIDE_SAFETY_EMAIL") {
        const {
          familyEmail,
          passengerName,
          driverName,
          driverMobileNumber,
          pickupAddress,
          dropAddress,
          trackUrl,
        } = data.payload || {};

        if (familyEmail && trackUrl) {
          await sendRideSafetyEmail(familyEmail, {
            passengerName,
            driverName,
            driverMobileNumber,
            pickupAddress,
            dropAddress,
            trackUrl,
          });
          console.log(`📧 Safety live-tracking email sent to ${familyEmail}`);
        }
      }

      channel.ack(msg);
    } catch (error) {
      console.error("❌ Safety email consumer error:", error);
      channel.nack(msg, false, false);
    }
  });
};
