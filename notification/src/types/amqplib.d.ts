declare module "amqplib" {
  export interface ConsumeMessage {
    content: Buffer;
  }

  export interface Channel {
    assertQueue(queue: string, options?: { durable?: boolean }): Promise<unknown>;
    prefetch(count: number): Promise<unknown>;
    consume(
      queue: string,
      onMessage: (msg: ConsumeMessage | null) => void | Promise<void>,
    ): Promise<unknown>;
    ack(message: ConsumeMessage): void;
    nack(message: ConsumeMessage, allUpTo?: boolean, requeue?: boolean): void;
    on(event: string, listener: (...args: unknown[]) => void): void;
  }

  export interface Connection {
    createChannel(): Promise<Channel>;
    on(event: string, listener: (...args: unknown[]) => void): void;
  }

  export function connect(url: string): Promise<Connection>;
}
