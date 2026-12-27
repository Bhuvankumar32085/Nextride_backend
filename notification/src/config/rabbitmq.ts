import amqp, { Channel } from "amqplib";

let connection: any = null;
let channel: Channel | null = null;
let connectingPromise: Promise<Channel> | null = null;

export const connectRabbitMQ = async (): Promise<Channel> => {
  if (channel && connection) {
    return channel;
  }

  if (connectingPromise) {
    return connectingPromise;
  }

  connectingPromise = (async () => {
    try {
      const rabbitUrl = (process.env.RABBITMQ_URL || "").trim();
      if (!rabbitUrl) {
        throw new Error("RABBITMQ_URL is not defined in Notification service");
      }

      if (!connection) {
        connection = await amqp.connect(rabbitUrl);
        connection.on("error", (err: unknown) => {
          console.error("RabbitMQ connection error in Notification service:", err);
          connection = null;
          channel = null;
        });
        connection.on("close", () => {
          console.warn("RabbitMQ connection closed in Notification service");
          connection = null;
          channel = null;
        });
      }

      if (!channel && connection) {
        channel = await connection.createChannel();
        channel?.on("error", (err: unknown) => {
          console.error("RabbitMQ channel error in Notification service:", err);
          channel = null;
        });
        channel?.on("close", () => {
          channel = null;
        });
      }

      if (!channel) {
        throw new Error("Failed to create RabbitMQ channel in Notification service");
      }

      return channel;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
};
