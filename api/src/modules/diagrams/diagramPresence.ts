import { redisHttp } from '../../lib/redis';

/**
 * Shared-diagram cursor presence backed by Redis hashes (cluster-safe across
 * PM2 API instances), with automatic in-memory fallback when Redis is down.
 */

export type PresencePeer = {
  clientId: string;
  name: string;
  color: string;
  x: number;
  y: number;
  selectionIds: string[];
  updatedAt: number;
};

const TTL_MS = 12_000;
const KEY_TTL_SECONDS = 30;
const KEY_PREFIX = 'diagram:presence:';
const fallbackStore = new Map<string, Map<string, PresencePeer>>();

const COLORS = ['#2563eb', '#dc2626', '#16a34a', '#ca8a04', '#9333ea', '#0891b2', '#ea580c'];

function colorFor(clientId: string): string {
  let h = 0;
  for (let i = 0; i < clientId.length; i++) h = (h * 31 + clientId.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

function redisKey(token: string): string {
  return `${KEY_PREFIX}${token}`;
}

function pruneFallback(token: string) {
  const room = fallbackStore.get(token);
  if (!room) return;
  const now = Date.now();
  for (const [id, peer] of room) {
    if (now - peer.updatedAt > TTL_MS) room.delete(id);
  }
  if (!room.size) fallbackStore.delete(token);
}

export async function upsertPresence(
  token: string,
  body: {
    clientId: string;
    name?: string;
    x: number;
    y: number;
    selectionIds?: string[];
  }
): Promise<PresencePeer[]> {
  const peer: PresencePeer = {
    clientId: body.clientId,
    name: (body.name || 'Guest').slice(0, 40),
    color: colorFor(body.clientId),
    x: body.x,
    y: body.y,
    selectionIds: body.selectionIds ?? [],
    updatedAt: Date.now(),
  };

  try {
    const key = redisKey(token);
    await redisHttp
      .multi()
      .hset(key, body.clientId, JSON.stringify(peer))
      .expire(key, KEY_TTL_SECONDS)
      .exec();
    return await listPresence(token, body.clientId);
  } catch {
    pruneFallback(token);
    let room = fallbackStore.get(token);
    if (!room) {
      room = new Map();
      fallbackStore.set(token, room);
    }
    room.set(body.clientId, peer);
    return [...room.values()].filter((p) => p.clientId !== body.clientId);
  }
}

export async function listPresence(
  token: string,
  excludeClientId?: string
): Promise<PresencePeer[]> {
  try {
    const key = redisKey(token);
    const all = await redisHttp.hgetall(key);
    const now = Date.now();
    const peers: PresencePeer[] = [];
    const expired: string[] = [];

    for (const [id, raw] of Object.entries(all)) {
      try {
        const peer = JSON.parse(raw) as PresencePeer;
        if (now - peer.updatedAt > TTL_MS) {
          expired.push(id);
        } else if (id !== excludeClientId) {
          peers.push(peer);
        }
      } catch {
        expired.push(id);
      }
    }

    if (expired.length) {
      void redisHttp.hdel(key, ...expired).catch(() => undefined);
    }
    return peers;
  } catch {
    pruneFallback(token);
    const room = fallbackStore.get(token);
    if (!room) return [];
    return [...room.values()].filter((p) => p.clientId !== excludeClientId);
  }
}

export async function leavePresence(token: string, clientId: string): Promise<void> {
  try {
    await redisHttp.hdel(redisKey(token), clientId);
  } catch {
    // ignore
  }
  const room = fallbackStore.get(token);
  if (!room) return;
  room.delete(clientId);
  if (!room.size) fallbackStore.delete(token);
}
