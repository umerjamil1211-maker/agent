import { Redis } from 'ioredis';
// BullMQ ships its own copy of the ioredis option types, and they are not
// structurally compatible with ioredis v6's. Use BullMQ's type for connections
// that BullMQ owns, so the queue and worker constructors accept it.
import type { ConnectionOptions } from 'bullmq';
import { env } from '../config/env.js';

export function redisConnection(): ConnectionOptions {
  const url = new URL(env.REDIS_URL);

  const options: ConnectionOptions = {
    host: url.hostname,
    port: Number(url.port || '6379'),
    // BullMQ requires this on every connection it owns.
    maxRetriesPerRequest: null,
  };

  if (url.password) {
    options.password = url.password;
  }

  if (url.protocol === 'rediss:') {
    options.tls = {};
  }

  return options;
}

export function createRedisClient(): Redis {
  return new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
}

export async function checkRedis(): Promise<boolean> {
  const client = createRedisClient();
  try {
    const pong = await client.ping();
    return pong === 'PONG';
  } catch {
    return false;
  } finally {
    client.disconnect();
  }
}
