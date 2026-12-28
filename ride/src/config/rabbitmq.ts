import amqp, { Channel } from "amqplib";

let connection: any = null;
let channel: Channel | null = null;
let connectingPromise: Promise<Channel> | null = null;

export const connectRabbitMQ = async (): Promise<Channel> => {
  if (channel && connection) return channel;
  if (connectingPromise) return connectingPromise;

  connectingPromise = (async () => {
    try {
      if (!connection) {
        const rabbitUrl = (process.env.RABBITMQ_URL || "").trim();
        if (!rabbitUrl) {
          throw new Error("RABBITMQ_URL is not defined in Ride service");
        }
        connection = await amqp.connect(rabbitUrl);
        connection.on("error", (err: any) => {
          console.error("RabbitMQ connection error in Ride service:", err);
          connection = null;
          channel = null;
        });
        connection.on("close", () => {
          console.warn("RabbitMQ connection closed in Ride service");
          connection = null;
          channel = null;
        });
      }

      if (!channel && connection) {
        channel = await connection.createChannel();
        channel?.on("error", (err: any) => {
          console.error("RabbitMQ channel error in Ride service:", err);
          channel = null;
        });
        channel?.on("close", () => {
          channel = null;
        });
      }

      if (!channel) {
        throw new Error("Failed to create RabbitMQ channel in Ride service");
      }

      console.log("🐇 Ride Service connected to RabbitMQ");
      return channel;
    } catch (error) {
      console.error("Failed to connect to RabbitMQ in Ride service:", error);
      throw error;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
};

const assertedQueues = new Set<string>();

export const publishEvent = async (queue: string, data: any) => {
  const ch = await connectRabbitMQ();
  if (!assertedQueues.has(queue)) {
    await ch.assertQueue(queue, { durable: true });
    assertedQueues.add(queue);
  }
  ch.sendToQueue(queue, Buffer.from(JSON.stringify(data)), {
    persistent: true,
  });
};
