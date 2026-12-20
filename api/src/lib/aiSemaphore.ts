import { redisHttp } from './redis';
import { logger } from './logger';
import { AppError } from '../middleware/errorHandler.middleware';

const ACQUIRE_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
if current > tonumber(ARGV[2]) then
  local nextVal = redis.call('DECR', KEYS[1])
  if nextVal <= 0 then
    redis.call('DEL', KEYS[1])
  end
  return 0
end
return 1
`;

const RELEASE_SCRIPT = `
local val = redis.call('DECR', KEYS[1])
if val <= 0 then
  redis.call('DEL', KEYS[1])
end
return val
`;

const TTL_SECONDS = 180;

/**
 * Per-user atomic Redis semaphore for long sync AI HTTP handlers.
 * Uses Lua scripts so INCR+EXPIRE and clamped DECR never leak keys or go negative.
 */
export async function withAiSlot<T>(
  scope: string,
  ownerId: string,
  maxConcurrent: number,
  fn: () => Promise<T>
): Promise<T> {
  const key = `ai:sem:${scope}:${ownerId}`;
  const limit = Math.max(1, maxConcurrent);
  let acquired = false;

  try {
    const res = await redisHttp.eval(ACQUIRE_SCRIPT, 1, key, String(TTL_SECONDS), String(limit));
    acquired = Number(res) === 1;
  } catch (err) {
    // Fail-open if Redis is temporarily down — quota checks in DB still protect spend.
    logger.warn({ err, scope, ownerId }, 'AI semaphore unavailable; proceeding without slot');
    return fn();
  }

  if (!acquired) {
    throw new AppError(
      'Too many AI requests in progress for this account. Please wait and try again.',
      429
    );
  }

  try {
    return await fn();
  } finally {
    await redisHttp.eval(RELEASE_SCRIPT, 1, key).catch(() => undefined);
  }
}
