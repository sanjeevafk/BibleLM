/**
 * Unified Worker rate-limit helper: uses Cloudflare's native RateLimitBinding
 * when present, falling back cleanly to the in-memory sliding window.
 */

import { inMemoryRateLimit } from '../../lib/rate-limit-memory';
import type { RateLimitBinding } from '../types';

export type RateLimitCheckResult = {
  allowed: boolean;
  source: 'binding' | 'memory';
  count?: number;
};

export async function enforceRateLimit(options: {
  binding?: RateLimitBinding;
  key: string;
  maxRequests: number;
  windowMs: number;
  label?: string;
}): Promise<RateLimitCheckResult> {
  const { binding, key, maxRequests, windowMs, label = 'rate-limit' } = options;

  if (binding) {
    try {
      const result = await binding.limit({ key });
      // Native bindings only report success/denied. Keep a best-effort local
      // sliding-window counter for advisory headers and debug logs; it is
      // never used to allow or deny requests when the binding is authoritative.
      const advisory = inMemoryRateLimit(key, maxRequests, windowMs);
      return { allowed: result.success, source: 'binding', count: advisory.count };
    } catch (error) {
      console.warn(`[${label}] Native rate-limit binding failed; falling back to memory:`, error);
    }
  }

  const local = inMemoryRateLimit(key, maxRequests, windowMs);
  return { allowed: local.allowed, source: 'memory', count: local.count };
}
