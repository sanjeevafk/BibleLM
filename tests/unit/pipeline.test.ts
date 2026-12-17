/**
 * Unit tests for retrieval pipeline utilities.
 * Tests focus on the deterministic, pure logic — no I/O, no DB calls.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Semantic gate tests (pure logic, no external deps)
// ---------------------------------------------------------------------------

import {
  detectMatchedTopics,
  isLowRetrievalConfidence,
  clearTopicEmbeddingCache,
} from '@/lib/retrieval/semantic';
import { clearL1Cache } from '@/lib/cache';

const MOCK_TOPICS = [
  { id: 'salvation', label: 'Salvation', synonyms: ['saved', 'redemption', 'grace'] },
  { id: 'faith',    label: 'Faith',     synonyms: ['belief', 'trust', 'hope'] },
  { id: 'prayer',   label: 'Prayer',    synonyms: ['intercession', 'supplication'] },
];

describe('detectMatchedTopics', () => {
  beforeEach(() => {
    clearTopicEmbeddingCache();
    clearL1Cache();
  });

  it('returns empty set for empty query', async () => {
    const result = await detectMatchedTopics('', MOCK_TOPICS);
    expect(result.size).toBe(0);
  });

  it('returns empty set when topics list is empty', async () => {
    const result = await detectMatchedTopics('salvation', []);
    expect(result.size).toBe(0);
  });

  it('matches a topic by strong lexical overlap', async () => {
    const result = await detectMatchedTopics('what does the bible say about salvation grace', MOCK_TOPICS);
    expect(result.has('salvation')).toBe(true);
  });

  it('matches faith-related query', async () => {
    const result = await detectMatchedTopics('how should believers trust and hope in god', MOCK_TOPICS);
    expect(result.has('faith')).toBe(true);
  });

  it('returns at most 3 matched topics', async () => {
    const result = await detectMatchedTopics(
      'salvation redemption faith trust prayer supplication intercession',
      MOCK_TOPICS
    );
    expect(result.size).toBeLessThanOrEqual(3);
  });

  it('does not poison topicEmbeddingCachePromise when embedQuery fails, allowing retries', async () => {
    const unitVec = [1, ...new Array(383).fill(0)];
    const runMock = vi
      .fn()
      // First query embedding succeeds so Stage 2 attempts topic embedding, then topic embedding fails
      .mockResolvedValueOnce({ data: [unitVec] })
      .mockRejectedValue(new Error('API quota exceeded'));

    const first = await detectMatchedTopics('unknownword', MOCK_TOPICS, { run: runMock });
    expect(first.size).toBe(0);

    // Second attempt with healthy Workers AI binding retries topic embedding cleanly
    const healthyRun = vi.fn().mockResolvedValue({ data: [unitVec] });
    const second = await detectMatchedTopics('unknownword', MOCK_TOPICS, { run: healthyRun });
    expect(second).toBeInstanceOf(Set);
    expect(second.size).toBeGreaterThan(0);
    expect(healthyRun).toHaveBeenCalled();
  });

  it('does not reuse cached topic embeddings across different AI bindings', async () => {
    const unitVec = [1, ...new Array(383).fill(0)];
    const negVec = [-1, ...new Array(383).fill(0)];
    const binding1 = { run: vi.fn().mockResolvedValue({ data: [unitVec] }) };
    const first = await detectMatchedTopics('unknownword', MOCK_TOPICS, binding1);
    expect(first.size).toBeGreaterThan(0);

    // Clear the generic embedding cache so binding 2 actually computes its own embeddings.
    clearL1Cache();
    const binding2Run = vi.fn().mockImplementation(async (_model: string, input: { text: string }) => ({
      data: [input.text === 'unknownword' ? unitVec : negVec],
    }));
    const second = await detectMatchedTopics('unknownword', MOCK_TOPICS, { run: binding2Run });
    expect(second.size).toBe(0);
    expect(binding2Run).toHaveBeenCalledTimes(1 + MOCK_TOPICS.length);
  });

  it('invalidates cached topic embeddings when topic content changes for the same binding', async () => {
    const unitVec = [1, ...new Array(383).fill(0)];
    const negVec = [-1, ...new Array(383).fill(0)];
    const run = vi.fn().mockImplementation(async (_model: string, input: { text: string }) => ({
      data: [input.text === 'unknownword' ? unitVec : input.text.startsWith('alpha') ? unitVec : negVec],
    }));
    const binding = { run };
    const first = await detectMatchedTopics(
      'unknownword',
      [{ id: 'topic', label: 'Alpha', synonyms: ['first'] }],
      binding
    );
    expect(first.has('topic')).toBe(true);

    clearL1Cache();
    const second = await detectMatchedTopics(
      'unknownword',
      [{ id: 'topic', label: 'Beta', synonyms: ['second'] }],
      binding
    );
    expect(second.has('topic')).toBe(false);
    expect(run).toHaveBeenCalledTimes(4);
  });
});

// ---------------------------------------------------------------------------
// isLowRetrievalConfidence tests
// ---------------------------------------------------------------------------

describe('isLowRetrievalConfidence', () => {
  it('returns true for empty results', () => {
    expect(isLowRetrievalConfidence([], 5, 0.75)).toBe(true);
  });

  it('returns true when average score is below threshold', () => {
    const results = [{ score: 0.5 }, { score: 0.4 }, { score: 0.3 }];
    expect(isLowRetrievalConfidence(results, 5, 0.75)).toBe(true);
  });

  it('returns false when average score meets threshold', () => {
    const results = [{ score: 0.9 }, { score: 0.85 }, { score: 0.8 }];
    expect(isLowRetrievalConfidence(results, 5, 0.75)).toBe(false);
  });

  it('uses only the top-K entries (max 5)', () => {
    // First 5 entries are high-confidence, rest are low — should return false.
    const results = [
      { score: 0.9 }, { score: 0.9 }, { score: 0.9 }, { score: 0.9 }, { score: 0.9 },
      { score: 0.1 }, { score: 0.1 },
    ];
    expect(isLowRetrievalConfidence(results, 10, 0.75)).toBe(false);
  });

  it('treats missing score as 0', () => {
    const results = [{}, {}, {}] as Array<{ score?: number }>;
    expect(isLowRetrievalConfidence(results, 5, 0.75)).toBe(true);
  });
});
