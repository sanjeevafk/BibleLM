/**
 * In-memory sliding-window rate limiter.
 * Used only when a native Worker rate-limit binding is unavailable.
 *
 * Each key maps to an array of request timestamps.
 * On each check, stale timestamps (older than windowMs) are pruned.
 *
 * ⚠️  SERVERLESS DELUSION WARNING ⚠️
 * This module is UNSAFE for production serverless / Edge deployments:
 *
 *   1. STATELESS ISOLATES — Each Vercel / Cloudflare Worker isolate has its own
 *      independent heap. Memory written by isolate A is NEVER visible to isolate B.
 *      Concurrent requests will bypass the limit entirely when routed to different
 *      isolates.
 *
 *   2. COLD STARTS — The `store` Map is reset to empty on every cold start.
 *      A burst of requests that each land on a fresh isolate will all pass through,
 *      defeating the rate limit entirely.
 *
 * This module is safe ONLY for:
 *   - Local development / testing
 *   - Single-process Node.js servers (not serverless)
 *
 * For Cloudflare Workers, request enforcement belongs in a native rate-limit
 * binding. This map is only a local fallback and advisory counter.
 */

type WindowEntry = {
  timestamps: number[];
  windowMs: number;
};

const MAX_RATE_LIMIT_KEYS = 10_000;
const store = new Map<string, WindowEntry>();

// Emit a one-time warning when this module is loaded in a serverless context
// so the issue is visible in deployment logs, not just in source comments.
// Detect common serverless/edge platforms
const isServerless =
  process.env.VERCEL ||
  process.env.NEXT_RUNTIME === 'edge' ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.FUNCTION_NAME ||  // Google Cloud Functions
  process.env.FUNCTION_TARGET ||  // Google Cloud Functions (newer)
  (typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers') ||
  typeof (globalThis as { EdgeRuntime?: unknown }).EdgeRuntime !== 'undefined';

if (isServerless) {
  console.warn(
    '[rate-limit-memory] WARNING: In-memory rate limiting is active in a serverless ' +
    'environment. State is NOT shared across isolates. Configure the native ' +
    'Worker rate-limit bindings for request enforcement.'
  );
}

// Basic cleanup to prevent unbounded memory growth — runs on request if needed.
let lastCleanup = 0;
const CLEANUP_INTERVAL = 5 * 60 * 1000; // 5 minutes

function pruneExpiredTimestamps(timestamps: number[], windowMs: number, now: number): void {
  const cutoff = now - windowMs;
  let expiredCount = 0;
  while (expiredCount < timestamps.length && timestamps[expiredCount] <= cutoff) {
    expiredCount += 1;
  }
  if (expiredCount > 0) {
    timestamps.splice(0, expiredCount);
  }
}

function performCleanup(): void {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL) return;
  lastCleanup = now;

  for (const [key, entry] of store.entries()) {
    pruneExpiredTimestamps(entry.timestamps, entry.windowMs, now);
    if (entry.timestamps.length === 0) {
      store.delete(key);
    }
  }
}

export type InMemoryRateLimitResult = {
  count: number;
  allowed: boolean;
};

/**
 * Increments the request counter for the given key within the sliding window.
 * Returns the current count and whether the request is within the limit.
 */
export function inMemoryRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): InMemoryRateLimitResult {
  const now = Date.now();
  performCleanup();

  let entry = store.get(key);
  if (!entry) {
    if (store.size >= MAX_RATE_LIMIT_KEYS) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) {
        store.delete(oldestKey);
      }
    }
    entry = { timestamps: [], windowMs };
    store.set(key, entry);
  } else {
    // Refresh insertion order for bounded LRU eviction.
    store.delete(key);
    store.set(key, entry);
  }

  // Update window if it changed
  entry.windowMs = windowMs;

  // Prune timestamps outside the sliding window in-place (timestamps are monotonic)
  pruneExpiredTimestamps(entry.timestamps, windowMs, now);

  // Record this request
  entry.timestamps.push(now);

  const count = entry.timestamps.length;
  return { count, allowed: count <= maxRequests };
}
