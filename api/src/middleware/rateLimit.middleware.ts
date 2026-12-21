import rateLimit, { Options } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { redisHttp } from '../lib/redis';

/**
 * Builds a Redis-backed store so limits are shared across all API replicas
 * and survive restarts (the default in-memory store is per-process only).
 * Uses the fail-fast redisHttp client so a Redis blip never hangs HTTP.
 */
function redisStore(prefix: string) {
  return new RedisStore({
    sendCommand: (...args: string[]) => (redisHttp as any).call(...args),
    prefix,
  });
}

/** Prefer authenticated user ID over IP so NAT/VPN/office users don't block each other. */
function userOrIpKey(req: any): string {
  return req.user?.id ? `u:${req.user.id}` : `ip:${req.ip || 'anon'}`;
}

const common: Partial<Options> = {
  standardHeaders: true,
  legacyHeaders: false,
  // If Redis is down (e.g. connection error, or provider quota exceeded), let
  // requests through rather than 500ing all traffic on a rate-limiter outage.
  passOnStoreError: true,
};

// General API limiter: generous, keyed per authenticated user when available
// (falls back to IP for anonymous traffic).
export const rateLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 600,
  keyGenerator: userOrIpKey,
  store: redisStore('rl:general:'),
  message: {
    status: 'error',
    message: 'Too many requests, please try again in a few minutes.',
  },
});

// Strict limiter for auth endpoints — brute-force protection.
export const authRateLimiter = rateLimit({
  ...common,
  passOnStoreError: process.env.NODE_ENV === 'development' ? true : false,
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'development' ? 100 : 10,
  store: redisStore('rl:auth:'),
  skipSuccessfulRequests: true, // only count failed attempts against the limit
  message: {
    status: 'error',
    message: 'Too many authentication attempts. Please try again in 15 minutes.',
  },
});

/**
 * Razorpay / payment webhooks — public unauthenticated mount; keep tight.
 */
export const webhookRateLimiter = rateLimit({
  ...common,
  passOnStoreError: false,
  windowMs: 60 * 1000,
  max: 120,
  store: redisStore('rl:webhook:'),
  message: {
    status: 'error',
    message: 'Too many webhook requests.',
  },
});

/**
 * Limiter for the signature designer's autosave path.
 *
 * The general limiter (300 per 15 min) is sized for human-paced navigation and
 * would throttle a legitimate design session: the designer debounces saves but
 * still fires one per edit burst, and dragging a dozen fields across pages can
 * outpace 20 req/min. This is keyed per IP like the others and still bounded —
 * it's a wider window for a known-chatty endpoint, not an exemption.
 */
export const designerRateLimiter = rateLimit({
  ...common,
  windowMs: 60 * 1000,
  max: 120, // ~2 saves/s sustained
  keyGenerator: userOrIpKey,
  store: redisStore('rl:designer:'),
  message: {
    status: 'error',
    message: 'Too many edits too quickly. Your work is saved — please slow down.',
  },
});

/**
 * Limiter for the public, unauthenticated signing routes.
 *
 * These are the only endpoints reachable with no account at all, and the token
 * in the URL is a bearer credential to a legal document. The cap is sized for a
 * human signing a document (open, verify, submit) rather than for someone
 * walking the token space.
 */
export const signingRateLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  max: 100,
  store: redisStore('rl:sign:'),
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

/**
 * Deliberately tight limiter for OTP issue/verify.
 *
 * A 6-digit code is only a million possibilities. The per-recipient attempt
 * counter in otpService is the primary defence, but it is keyed on the
 * recipient — this one is keyed on IP, which also blunts someone spraying codes
 * across many links, and stops OTP issuance being used to spam a victim's inbox
 * (or burn the Gmail sending quota) on demand.
 */
export const otpRateLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  max: 15,
  store: redisStore('rl:otp:'),
  message: {
    status: 'error',
    message: 'Too many verification attempts. Please wait a few minutes.',
  },
});

/**
 * Limiter for the AI endpoints.
 *
 * AI calls are slow (a model round trip) and each one costs money, so this is
 * tighter than the general limiter — it caps burst abuse on top of the monthly
 * credit quota, which is the real spend guardrail. Keyed per IP.
 */
export const aiRateLimiter = rateLimit({
  ...common,
  windowMs: 60 * 1000,
  max: 15,
  keyGenerator: userOrIpKey,
  store: redisStore('rl:ai:'),
  message: {
    status: 'error',
    message: 'Too many AI requests. Please wait a moment and try again.',
  },
});

/** Public share-link autosave / edits — unauthenticated write surface. */
export const sharedDiagramWriteLimiter = rateLimit({
  ...common,
  windowMs: 60 * 1000,
  max: 45,
  store: redisStore('rl:diagram-share-write:'),
  message: {
    status: 'error',
    message: 'Too many shared diagram updates. Please wait a moment.',
  },
});

/** Lightweight limiter for cursor presence heartbeats (keyed by IP + clientId). */
export const sharedDiagramPresenceLimiter = rateLimit({
  ...common,
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => {
    const clientId =
      typeof (req as any).body?.clientId === 'string'
        ? (req as any).body.clientId
        : typeof (req as any).query?.clientId === 'string'
          ? (req as any).query.clientId
          : 'anon';
    return `${req.ip || 'anon'}:${clientId}`;
  },
  store: redisStore('rl:diagram-presence:'),
  message: {
    status: 'error',
    message: 'Too many presence updates.',
  },
});

// Polling-friendly limiter for job status reads (called frequently by clients).
export const pollRateLimiter = rateLimit({
  ...common,
  windowMs: 60 * 1000,
  max: 180,
  keyGenerator: userOrIpKey,
  store: redisStore('rl:poll:'),
  message: {
    status: 'error',
    message: 'Too many status checks, slowing down.',
  },
});

/** BYOC storage test/save — outbound network + probe writes; generous enough for setup retries. */
export const enterpriseStorageLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 30,
  store: redisStore('rl:enterprise-storage:'),
  keyGenerator: (req) => (req as any).user?.id || req.ip || 'anon',
  message: {
    status: 'error',
    message: 'Too many storage test attempts. Please wait a bit before trying again.',
  },
});

export const enterpriseSaveLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60 * 1000,
  max: 20,
  store: redisStore('rl:enterprise-save:'),
  keyGenerator: (req) => (req as any).user?.id || req.ip || 'anon',
  message: {
    status: 'error',
    message: 'Too many storage save attempts. Please wait a bit before trying again.',
  },
});

/** Public one-time IT-admin BYOC setup link endpoints. */
export const publicByocSetupLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  max: 30,
  store: redisStore('rl:byoc-public-setup:'),
  message: {
    status: 'error',
    message: 'Too many requests for this setup link. Please wait a few minutes.',
  },
});

/** New website audits. Keyed by user so one account cannot fan out scans. */
export const webreportsCreateLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60 * 1000,
  max: 20,
  store: redisStore('rl:webreports-create:'),
  keyGenerator: (req) => (req as { user?: { id?: string } }).user?.id || req.ip || 'anon',
  message: {
    status: 'error',
    message: 'Too many scans. Please try again later.',
  },
});

/** Report polling. Short requests, higher ceiling than scan creation. */
export const webreportsPollLimiter = rateLimit({
  ...common,
  windowMs: 60 * 1000,
  max: 120,
  store: redisStore('rl:webreports-poll:'),
  message: {
    status: 'error',
    message: 'Too many status checks, slowing down.',
  },
});

export const webreportsPublicLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  max: 120,
  store: redisStore('rl:webreports-public:'),
  message: {
    status: 'error',
    message: 'Too many requests. Please try again in a few minutes.',
  },
});
