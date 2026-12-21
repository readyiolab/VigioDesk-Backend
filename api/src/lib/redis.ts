import Redis from 'ioredis';
import { env } from '../config/env';
import { logger } from './logger';

/**
 * BullMQ client — MUST keep maxRetriesPerRequest: null so blocking queue
 * workers never abort commands. Do NOT use this client from HTTP hot paths.
 */
export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null, // Required by BullMQ
});

/**
 * Fail-fast Redis client for HTTP request handlers, auth checks, caches,
 * presence, and rate limiting. Prevents a Redis blip from hanging HTTP sockets.
 */
export const redisHttp = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  commandTimeout: 2000,
  connectTimeout: 3000,
  // Keep offline queue enabled so boot-time commands (e.g. rate-limit-redis SCRIPT LOAD)
  // don't crash before TCP connect finishes; commandTimeout still bounds outage waits to 2s.
  enableOfflineQueue: true,
  retryStrategy: (times) => Math.min(times * 200, 3000),
});

redis.on('connect', () => {
  logger.info('Connected to Redis (queue)');
});

redis.on('error', (err) => {
  logger.error({ err }, 'Redis (queue) connection error');
});

redisHttp.on('connect', () => {
  logger.info('Connected to Redis (http)');
});

redisHttp.on('error', (err) => {
  logger.warn({ err }, 'Redis (http) connection error');
});
