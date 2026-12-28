import { connectRabbitMQ } from "./rabbitmq.js";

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
