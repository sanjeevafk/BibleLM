import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { VerseContext } from '@/lib/bible-fetch';
import { SYSTEM_PROMPT } from '@/lib/prompts';
import { PROMPT_DISCLOSURE_REFUSAL } from '@/worker/lib/prompt-leak-guard';

const mockStreamText = vi.fn();
const mockRetrieveContextForQuery = vi.fn();

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    streamText: mockStreamText,
  };
});

vi.mock('@ai-sdk/groq', () => ({
  createGroq: () => vi.fn(),
}));

vi.mock('@/lib/retrieval/pipeline', () => ({
  retrieveContextForQuery: mockRetrieveContextForQuery,
}));

const SAMPLE_VERSES: VerseContext[] = [
  {
    reference: 'JHN 3:16',
    translation: 'BSB',
    text: 'For God so loved the world that He gave His one and only Son.',
    original: [],
  },
];

function makeChatRequest(query: string): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      translation: 'BSB',
      messages: [{ role: 'user', content: query }],
    }),
  });
}

describe('POST /api/chat true token streaming', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env.GROQ_API_KEY = 'test-key';
    mockRetrieveContextForQuery.mockResolvedValue(SAMPLE_VERSES);
  });

  it('opens SSE response and emits start + first text-delta before Groq stream ends', async () => {
    let releaseTail!: () => void;
    const tailGate = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });

    mockStreamText.mockResolvedValueOnce({
      textStream: (async function* () {
        yield 'God loves humanity deeply in John 3:16. ';
        yield 'Here are ten extra trailing words so Sentence One flushes immediately now. ';
        await tailGate;
        yield 'His Son gives eternal life to all who believe.';
      })(),
    });

    const { clearL1Cache } = await import('@/lib/cache');
    clearL1Cache();
    const { POST } = await import('@/worker/routes/chat');

    const response = await POST(makeChatRequest('How does Scripture describe God loving the world?'));
    expect(response.status).toBe(200);
    expect(response.body).toBeTruthy();

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let sseLog = '';

    // Verify we receive start + the first scrubbed text-delta BEFORE releasing tailGate!
    while (!sseLog.includes('God loves humanity deeply in John 3:16.')) {
      const { value, done } = await reader.read();
      if (done) break;
      sseLog += decoder.decode(value, { stream: true });
    }

    expect(sseLog).toContain('"type":"start"');
    expect(sseLog).toContain('"phase":"synthesizing"');
    expect(sseLog).toContain('"type":"text-delta"');
    expect(sseLog).toContain('God loves humanity deeply in John 3:16.');
    expect(sseLog).not.toContain('His Son gives eternal life');

    releaseTail();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseLog += decoder.decode(value, { stream: true });
    }

    expect(sseLog).toContain('His Son gives eternal life');
    expect(sseLog).toContain('"type":"finish"');
  });

  it('aborts upstream stream and refuses without leaking when prompt disclosure occurs', async () => {
    let observedAbort = false;

    mockStreamText.mockImplementationOnce((opts: { abortSignal?: AbortSignal }) => {
      opts.abortSignal?.addEventListener('abort', () => {
        observedAbort = true;
      });
      return {
        textStream: (async function* () {
          yield SYSTEM_PROMPT.slice(0, 160);
          if (opts.abortSignal?.aborted) observedAbort = true;
          yield ' more system prompt rules';
        })(),
      };
    });

    const { clearL1Cache } = await import('@/lib/cache');
    clearL1Cache();
    const { POST } = await import('@/worker/routes/chat');

    const response = await POST(makeChatRequest('What does Scripture say about grace and truth?'));
    expect(response.status).toBe(200);
    const bodyText = await response.text();

    expect(observedAbort).toBe(true);
    expect(bodyText).toContain(PROMPT_DISCLOSURE_REFUSAL);
    expect(bodyText).not.toContain('knowledgeable biblical chatbot');
  });
});
