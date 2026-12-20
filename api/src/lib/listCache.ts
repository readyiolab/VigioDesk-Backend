import { redisHttp } from './redis';

/** Short-TTL Redis cache for read-heavy list endpoints (fail-open on Redis blips). */
export async function cacheGetJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await redisHttp.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  try {
    await redisHttp.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    // fail-open
  }
}

export async function cacheDel(...keys: string[]): Promise<void> {
  if (!keys.length) return;
  try {
    await redisHttp.del(...keys);
  } catch {
    // fail-open
  }
}

export function listCacheKey(scope: string, id: string, suffix = ''): string {
  return `list:${scope}:${id}${suffix ? `:${suffix}` : ''}`;
}
