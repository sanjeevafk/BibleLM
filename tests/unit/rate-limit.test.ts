/**
 * Rate-limit keys must never skip limiting when IP headers are missing.
 * LIKE escaping must neutralize %/_ wildcards.
 * Cache keys must stay bounded for oversized queries.
 */
import { describe, it, expect, vi } from 'vitest';
import { getRateLimitKey } from '@/worker/lib/ip-utils';
import { enforceRateLimit } from '@/worker/lib/rate-limit';
import { escapeLikePattern } from '@/lib/retrieval/verse-utils';
import { buildRetrievalContextCacheKey, buildEmbeddingCacheKey } from '@/lib/cache';
import { inMemoryRateLimit } from '@/lib/rate-limit-memory';

describe('getRateLimitKey', () => {
  it('uses unknown bucket when no IP headers present', () => {
    const req = new Request('http://localhost/api/chat', { method: 'POST' });
    expect(getRateLimitKey(req)).toBe('ratelimit:unknown');
  });

  it('uses client IP when x-forwarded-for is valid', () => {
    const req = new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': '1.2.3.4' },
    });
    expect(getRateLimitKey(req)).toBe('ratelimit:1.2.3.4');
  });
});

describe('inMemoryRateLimit', () => {
  it('blocks after max requests within window', () => {
    const key = `test:${Math.random()}`;
    for (let i = 0; i < 3; i += 1) {
      expect(inMemoryRateLimit(key, 3, 60_000).allowed).toBe(true);
    }
    expect(inMemoryRateLimit(key, 3, 60_000).allowed).toBe(false);
  });
});

describe('enforceRateLimit', () => {
  it('keeps the binding decision but still tracks an advisory count', async () => {
    const key = `binding:${Math.random()}`;
    const limit = vi.fn().mockResolvedValue({ success: true });
    const first = await enforceRateLimit({
      binding: { limit },
      key,
      maxRequests: 60,
      windowMs: 60_000,
    });
    expect(first).toEqual({ allowed: true, source: 'binding', count: 1 });
    const second = await enforceRateLimit({
      binding: { limit },
      key,
      maxRequests: 60,
      windowMs: 60_000,
    });
    expect(second).toEqual({ allowed: true, source: 'binding', count: 2 });
    expect(limit).toHaveBeenCalledTimes(2);
  });

  it('follows binding denial and falls back to memory when the binding throws', async () => {
    const denied = await enforceRateLimit({
      binding: { limit: vi.fn().mockResolvedValue({ success: false }) },
      key: `denied:${Math.random()}`,
      maxRequests: 60,
      windowMs: 60_000,
    });
    expect(denied.allowed).toBe(false);
    expect(denied.source).toBe('binding');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fallback = await enforceRateLimit({
        binding: { limit: vi.fn().mockRejectedValue(new Error('binding unavailable')) },
        key: `fallback:${Math.random()}`,
        maxRequests: 1,
        windowMs: 60_000,
      });
      expect(fallback).toEqual({ allowed: true, source: 'memory', count: 1 });
    } finally {
      warn.mockRestore();
    }
  });
});
describe('escapeLikePattern', () => {
  it('escapes %, _, and backslash', () => {
    expect(escapeLikePattern('100%_\\')).toBe('100\\%\\_\\\\');
  });

  it('leaves normal text untouched', () => {
    expect(escapeLikePattern('faith hope')).toBe('faith hope');
  });
});

describe('bounded cache keys', () => {
  it('retrieval context keys stay bounded for huge queries', () => {
    const key = buildRetrievalContextCacheKey({
      query: 'a'.repeat(10_000),
      translation: 'BSB',
      version: 'v11',
    });
    expect(key.length).toBeLessThan(400);
    expect(key.startsWith('context:v11:BSB:')).toBe(true);
  });

  it('whitespace variants map to the same key prefix', () => {
    const a = buildEmbeddingCacheKey({ normalizedQuery: 'faith  hope', embeddingModel: 'm' });
    const b = buildEmbeddingCacheKey({ normalizedQuery: '  faith hope ', embeddingModel: 'm' });
    expect(a).toBe(b);
  });
});
