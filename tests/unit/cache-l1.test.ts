import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildCacheKey,
  getCachedResponse,
  setCachedResponse,
  clearL1Cache,
  type CachedChatResponse,
} from '../../lib/cache';
import { getStrongsEntries, clearStrongsMemoryCache } from '../../lib/datasets/strongs';
import { getCrossReferencesBatch, clearTskBatchMemoryCache } from '../../lib/datasets/tsk';

describe('L1 In-Memory Cache (lib/cache.ts)', () => {
  beforeEach(() => {
    clearL1Cache();
  });

  it('stores and retrieves cached chat responses via in-memory L1', async () => {
    const input = {
      query: 'What is love?',
      translation: 'BSB',
      model: 'openai/gpt-oss-20b',
    };

    const mockResponse: CachedChatResponse = {
      verses: [
        {
          reference: '1 Corinthians 13:4',
          translation: 'BSB',
          text: 'Love is patient, love is kind...',
          original: [],
        },
      ],
      context: 'Context text',
      prompt: 'Prompt text',
      response: 'Love is patient and kind.',
      modelUsed: 'openai/gpt-oss-20b',
    };

    await setCachedResponse(input, mockResponse);

    const hit = await getCachedResponse(input);
    expect(hit).not.toBeNull();
    expect(hit?.response).toBe('Love is patient and kind.');
    expect(hit?.verses[0].reference).toBe('1 Corinthians 13:4');
  });

  it('returns null after clearL1Cache is called (when edge Cache API is absent)', async () => {
    const input = {
      query: 'peace and grace',
      translation: 'BSB',
      model: 'openai/gpt-oss-20b',
    };

    await setCachedResponse(input, {
      verses: [],
      context: '',
      prompt: '',
      response: 'Peace to you',
    });

    clearL1Cache();

    // Since in unit test environment globalThis.caches is not Cloudflare Worker caches,
    // clearL1Cache clears the L1 store and returns null.
    const hit = await getCachedResponse(input);
    expect(hit).toBeNull();
  });
});

describe('Strong’s In-Memory Cache (lib/datasets/strongs.ts)', () => {
  beforeEach(() => {
    clearStrongsMemoryCache();
  });

  it('retrieves entries and hits in-memory cache on subsequent lookups', async () => {
    const result1 = await getStrongsEntries(['H2617', 'G26']);
    expect(result1).toBeDefined();

    const result2 = await getStrongsEntries(['H2617']);
    expect(result2.has('H2617')).toBe(true);
  });
});

describe('TSK In-Memory Batch Cache (lib/datasets/tsk.ts)', () => {
  beforeEach(() => {
    clearTskBatchMemoryCache();
  });

  it('caches batch cross references for repeated lookups', async () => {
    const result1 = await getCrossReferencesBatch(['JHN 3:16']);
    expect(result1).toBeDefined();

    const result2 = await getCrossReferencesBatch(['JHN 3:16']);
    expect(result2.has('JHN 3:16')).toBe(true);
  });
});
