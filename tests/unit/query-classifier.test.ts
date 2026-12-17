import { describe, it, expect, vi, beforeEach } from 'vitest';
import { clearL1Cache } from '@/lib/cache';
import type { ChatTurn } from '@/lib/canon';

const mockGenerateText = vi.fn();

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: mockGenerateText,
  };
});

vi.mock('@ai-sdk/groq', () => ({
  createGroq: () => vi.fn(),
}));

const PRODIGAL_HISTORY: ChatTurn[] = [
  { role: 'user', content: 'Tell me about the Parable of the Prodigal Son.' },
  {
    role: 'assistant',
    content: 'In Luke 15:11-32, Jesus tells of a younger son who squanders his inheritance and returns to his father.',
  },
];

describe('Turn 2+ query classifier optimization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearL1Cache();
    process.env.GROQ_API_KEY = 'test-key';
    delete process.env.MODEL_API_KEY;
    delete process.env.PREFER_META_LLM;
  });

  it('fast-paths conversational pleasantries and bot meta questions without calling Groq', async () => {
    const { classifyAndRewriteQuery, tryFastClassifyQuery } = await import('@/worker/lib/query-classifier');

    expect(tryFastClassifyQuery('Thanks so much!')).toEqual({
      category: 'CONVERSATIONAL',
      searchQuery: '',
    });
    expect(tryFastClassifyQuery('Who are you?')).toEqual({
      category: 'CONVERSATIONAL',
      searchQuery: '',
    });

    const result = await classifyAndRewriteQuery('Thank you!', PRODIGAL_HISTORY);
    expect(result).toEqual({ category: 'CONVERSATIONAL', searchQuery: '' });
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('fast-paths explicit references, pericopes, and standalone biblical questions without calling Groq', async () => {
    const { classifyAndRewriteQuery } = await import('@/worker/lib/query-classifier');

    const refRes = await classifyAndRewriteQuery('Explain Romans 8:28', PRODIGAL_HISTORY);
    expect(refRes).toEqual({ category: 'BIBLICAL', searchQuery: 'Explain Romans 8:28' });

    const pericopeRes = await classifyAndRewriteQuery('Tell me about the Parable of the Good Samaritan', PRODIGAL_HISTORY);
    expect(pericopeRes.category).toBe('BIBLICAL');

    const topicRes = await classifyAndRewriteQuery('What does Jesus teach about forgiveness?', PRODIGAL_HISTORY);
    expect(topicRes.category).toBe('BIBLICAL');

    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('still invokes Groq for pronoun, definite-role anaphora, and off-topic follow-ups', async () => {
    const { classifyAndRewriteQuery, tryFastClassifyQuery } = await import('@/worker/lib/query-classifier');

    expect(tryFastClassifyQuery('Why did he run away right after that?')).toBeNull();
    expect(tryFastClassifyQuery('What did the older brother complain about?')).toBeNull();
    expect(tryFastClassifyQuery('Compare it with John 3:16')).toBeNull();
    expect(tryFastClassifyQuery('How do I bake a sourdough loaf?')).toBeNull();

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        category: 'BIBLICAL',
        searchQuery: 'older brother complaint parable prodigal son Luke 15:25-30',
      }),
    });

    const rewritten = await classifyAndRewriteQuery('What did the older brother complain about?', PRODIGAL_HISTORY);
    expect(rewritten.category).toBe('BIBLICAL');
    expect(rewritten.searchQuery).toContain('Luke 15');
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
  });

  it('compacts long conversation histories and caches classifier decisions across repeats', async () => {
    const { classifyAndRewriteQuery } = await import('@/worker/lib/query-classifier');

    const longHistory: ChatTurn[] = Array.from({ length: 8 }, (_, idx) => ({
      role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `Turn ${idx}: ` + 'Elijah at Mount Carmel '.repeat(35),
    }));

    mockGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        category: 'BIBLICAL',
        searchQuery: 'Elijah flees to wilderness Mount Horeb 1 Kings 19',
      }),
    });

    const first = await classifyAndRewriteQuery('Why did he flee to the wilderness?', longHistory);
    expect(first.searchQuery).toContain('Elijah flees');
    expect(mockGenerateText).toHaveBeenCalledTimes(1);

    const promptArg = (mockGenerateText.mock.calls[0]?.[0] as { prompt: string }).prompt;
    // Should include at most the last 4 turns, not early turns 0..3.
    expect(promptArg).not.toContain('Turn 0:');
    expect(promptArg).toContain('Turn 7:');
    expect(promptArg.length).toBeLessThan(2000);

    // Repeat identical follow-up + history hits cache without a second Groq call.
    const second = await classifyAndRewriteQuery('Why did he flee to the wilderness?', longHistory);
    expect(second).toEqual(first);
    expect(mockGenerateText).toHaveBeenCalledTimes(1);
  });

  it('uses Meta Responses API when preferMeta is true or when Groq fails and MODEL_API_KEY is set', async () => {
    const { classifyAndRewriteQuery } = await import('@/worker/lib/query-classifier');
    process.env.MODEL_API_KEY = 'LLM_test_key';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'completed',
          output: [
            { type: 'reasoning', summary: [] },
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({
                    category: 'BIBLICAL',
                    searchQuery: 'Elijah flees to wilderness Jezebel threat 1 Kings 19',
                  }),
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const directMeta = await classifyAndRewriteQuery('Why did he run away right after that?', PRODIGAL_HISTORY, {
      preferMeta: true,
    });
    expect(directMeta.searchQuery).toContain('1 Kings 19');
    expect(mockGenerateText).not.toHaveBeenCalled();

    // Now simulate Groq failing with 401 and verify fallback to Meta on an uncached query.
    mockGenerateText.mockRejectedValueOnce(new Error('Invalid API Key'));
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: '{"category":"BIBLICAL","searchQuery":"father response older brother Luke 15:31"}',
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const fallbackMeta = await classifyAndRewriteQuery("What was the father's exact response to him?", PRODIGAL_HISTORY);
    expect(fallbackMeta.searchQuery).toContain('Luke 15:31');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mockRestore();
  });
});
