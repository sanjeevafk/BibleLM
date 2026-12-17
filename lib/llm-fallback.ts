import { createGroq } from '@ai-sdk/groq';
import { streamText } from 'ai';
import { callMetaResponses, DEFAULT_META_MODEL } from './meta-responses';

type FallbackOptions = {
  maxTokens?: number;
  temperature?: number;
  apiKey?: string;
  metaApiKey?: string;
  preferMeta?: boolean;
  fallbackContent?: string;
  /** Cloudflare Workers AI binding for zero-config native LLM fallback */
  aiBinding?: unknown;
  abortSignal?: AbortSignal;
  onChunk?: (chunk: string) => void | Promise<void>;
  onTiming?: (durationMs: number) => void;
};

export type FallbackResult =
  | { type: 'content'; content: string; modelUsed: `groq:${string}` | `meta:${string}` | 'cloudflare:@cf/meta/llama-3.1-8b-instruct'; finalFallback?: false; chunks: string[] }
  | { type: 'content'; content: string; modelUsed: 'context-only'; finalFallback: true; chunks?: undefined };

const DEFAULT_GROQ_PRIMARY_MODEL = 'openai/gpt-oss-20b';
const DEFAULT_GROQ_SECONDARY_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_MAX_TOKENS = 1200;
const DEFAULT_TEMPERATURE = 0.1;
const STREAM_TIMEOUT_MS = 25_000;

const EXTRACT_TRANSLATION_RE = /Requested translation:\s*([A-Z0-9-]+)/i;
const PROMPT_LINE_SPLIT_RE = /\r?\n/;
const PROMPT_REF_RE = /^Reference:\s*(.+)$/;
const PROMPT_TEXT_RE = /^Text\s*\(([^)]+)\):\s*(.+)$/;
const PROMPT_ORIG_HEADER_RE = /^Original language data/i;
const PROMPT_NO_ORIG_RE = /^No original-language tagging available/i;
const PROMPT_ORIG_BULLET_PREFIX_RE = /^- /;

function getGroqPrimaryModel(): string {
  return process.env.GROQ_PRIMARY_MODEL || DEFAULT_GROQ_PRIMARY_MODEL;
}

function getGroqSecondaryModel(): string {
  return process.env.GROQ_SECONDARY_MODEL || DEFAULT_GROQ_SECONDARY_MODEL;
}

let cachedGroqClient: ReturnType<typeof createGroq> | null = null;
let cachedGroqApiKey: string | null = null;

export function getGroqClient(apiKey: string): ReturnType<typeof createGroq> {
  if (!cachedGroqClient || cachedGroqApiKey !== apiKey) {
    cachedGroqClient = createGroq({ apiKey });
    cachedGroqApiKey = apiKey;
  }
  return cachedGroqClient;
}

function roundDurationMs(durationMs: number): number {
  return Number(durationMs.toFixed(2));
}

function isQuotaError(error: unknown): boolean {
  const message = String((error as { message?: string })?.message || error || '').toUpperCase();
  const status = (error as { status?: number })?.status;

  return (
    status === 429 ||
    message.includes('429') ||
    message.includes('RESOURCE_EXHAUSTED') ||
    message.includes('RATE LIMIT') ||
    message.includes('QUOTA')
  );
}

function isRetryableError(error: unknown): boolean {
  if (isQuotaError(error)) return true;
  const status = (error as { status?: number; statusCode?: number })?.status
    ?? (error as { statusCode?: number })?.statusCode;
  if (typeof status === 'number' && status >= 500 && status < 600) return true;
  const message = String((error as { message?: string })?.message || error || '').toUpperCase();
  return (
    message.includes('500') ||
    message.includes('502') ||
    message.includes('503') ||
    message.includes('504') ||
    message.includes('TIMEOUT') ||
    message.includes('TIMED OUT') ||
    message.includes('ECONNRESET') ||
    message.includes('ETIMEDOUT') ||
    message.includes('EAI_AGAIN') ||
    message.includes('OVERLOADED') ||
    message.includes('UNAVAILABLE') ||
    message.includes('FETCH FAILED') ||
    message.includes('NETWORK')
  );
}

function isAuthError(error: unknown): boolean {
  const status = (error as { status?: number; statusCode?: number })?.status
    ?? (error as { statusCode?: number })?.statusCode;
  if (status === 401 || status === 403) return true;
  const message = String((error as { message?: string })?.message || error || '').toUpperCase();
  return message.includes('401') || message.includes('INVALID API KEY') || message.includes('UNAUTHORIZED');
}

function extractTranslation(prompt: string): string | undefined {
  const match = prompt.match(EXTRACT_TRANSLATION_RE);
  return match?.[1]?.trim();
}

type ParsedVerse = {
  reference: string;
  translation: string;
  text: string;
  original: string[];
};

function parseVersesFromPrompt(prompt: string): ParsedVerse[] {
  const lines = prompt.split(PROMPT_LINE_SPLIT_RE);
  const verses: ParsedVerse[] = [];
  let current: ParsedVerse | null = null;
  let inOriginal = false;

  for (const line of lines) {
    const refMatch = line.match(PROMPT_REF_RE);
    if (refMatch) {
      current = {
        reference: refMatch[1].trim(),
        translation: '',
        text: '',
        original: [],
      };
      verses.push(current);
      inOriginal = false;
      continue;
    }

    const textMatch = line.match(PROMPT_TEXT_RE);
    if (textMatch && current) {
      current.translation = textMatch[1].trim();
      current.text = textMatch[2].trim();
      continue;
    }

    if (PROMPT_ORIG_HEADER_RE.test(line)) {
      inOriginal = true;
      continue;
    }

    if (inOriginal && line.trim().startsWith('- ') && current) {
      current.original.push(line.trim().replace(PROMPT_ORIG_BULLET_PREFIX_RE, ''));
      continue;
    }

    if (PROMPT_NO_ORIG_RE.test(line) && current) {
      current.original.push('No original-language tagging available for this verse.');
      inOriginal = false;
      continue;
    }

    if (line.trim() === '') {
      inOriginal = false;
    }
  }

  return verses;
}

function buildContextOnlyContent(prompt: string): string {
  const translation = extractTranslation(prompt);
  const verses = parseVersesFromPrompt(prompt);
  const lines: string[] = [];

  lines.push('AI inference unavailable – showing Scripture context only.');
  lines.push('');

  if (verses.length === 0) {
    lines.push('No supporting passages found in the authoritative sources.');
    return lines.join('\n');
  }

  for (const verse of verses) {
    if (verse.text) {
      lines.push(`- "${verse.text}"`);
    } else {
      lines.push('- (Verse text unavailable)');
    }

    const translationLabel = verse.translation || translation || 'Translation';
    if (verse.reference) {
      lines.push(`  - ${verse.reference} (${translationLabel})`);
    }

    if (verse.original.length > 0) {
      lines.push('  - **Original key words:**');
      for (const word of verse.original) {
        lines.push(`    - ${word}`);
      }
    }

    lines.push('');
  }

  if (translation) {
    lines.push(`All quotes from ${translation}. Original languages from OSHB / SBLGNT. Read full chapters for context.`);
  } else {
    lines.push('All quotes from the requested translation. Original languages from OSHB / SBLGNT. Read full chapters for context.');
  }

  return lines.join('\n');
}

function createAttemptAbortSignal(callerSignal?: AbortSignal): {
  signal: AbortSignal | undefined;
  cleanup: () => void;
} {
  const timeoutSignal =
    typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(STREAM_TIMEOUT_MS) : undefined;
  if (!callerSignal) {
    return { signal: timeoutSignal, cleanup: () => {} };
  }
  if (!timeoutSignal) {
    return { signal: callerSignal, cleanup: () => {} };
  }
  if (typeof AbortSignal?.any === 'function') {
    return { signal: AbortSignal.any([callerSignal, timeoutSignal]), cleanup: () => {} };
  }
  const controller = new AbortController();
  const abortFrom = (source: AbortSignal) => () => controller.abort(source.reason);
  if (callerSignal.aborted) {
    controller.abort(callerSignal.reason);
    return { signal: controller.signal, cleanup: () => {} };
  }
  if (timeoutSignal.aborted) {
    controller.abort(timeoutSignal.reason);
    return { signal: controller.signal, cleanup: () => {} };
  }
  const onCallerAbort = abortFrom(callerSignal);
  const onTimeoutAbort = abortFrom(timeoutSignal);
  callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      callerSignal.removeEventListener('abort', onCallerAbort);
      timeoutSignal.removeEventListener('abort', onTimeoutAbort);
    },
  };
}

/**
 * Generates text using Groq with an optional fail-safe to context-only output.
 */
export async function generateWithFallback(
  prompt: string,
  options: FallbackOptions
): Promise<FallbackResult> {
  const startedAt = performance.now();
  let hasEmittedAnyChunk = false;

  try {
    const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
    const temperature = options.temperature ?? DEFAULT_TEMPERATURE;
    const groqApiKey = options.apiKey || process.env.GROQ_API_KEY;
    const metaApiKey = (options.metaApiKey || process.env.MODEL_API_KEY || '').trim();
    const preferMeta = options.preferMeta === true || process.env.PREFER_META_LLM === '1';

    const tryMetaGeneration = async (): Promise<FallbackResult | null> => {
      if (!metaApiKey) return null;
      const { signal: attemptSignal, cleanup: cleanupSignal } = createAttemptAbortSignal(options.abortSignal);
      try {
        const metaModel = process.env.EVAL_MODEL || DEFAULT_META_MODEL;
        const result = await callMetaResponses({
          apiKey: metaApiKey,
          model: metaModel,
          input: prompt,
          temperature,
          maxOutputTokens: Math.max(maxTokens * 3, 2048),
          reasoningEffort: 'low',
          abortSignal: attemptSignal,
        });
        console.log(`[llm] Using Meta: ${result.model}`);
        if (options.onChunk) {
          hasEmittedAnyChunk = true;
          await options.onChunk(result.text);
        }
        return {
          type: 'content',
          content: result.text,
          modelUsed: `meta:${result.model}`,
          chunks: [result.text],
        };
      } catch (metaErr) {
        if (options.abortSignal?.aborted || hasEmittedAnyChunk) {
          throw metaErr;
        }
        console.warn('[llm] Meta Responses API error:', metaErr);
        return null;
      } finally {
        cleanupSignal();
      }
    };

    if (preferMeta && metaApiKey) {
      const metaResult = await tryMetaGeneration();
      if (metaResult) return metaResult;
    }

    if (groqApiKey) {
      const groq = getGroqClient(groqApiKey);
      const primary = getGroqPrimaryModel();
      const secondary = getGroqSecondaryModel();
      const groqModels = primary === secondary ? [primary] : [primary, secondary];

      for (const modelName of groqModels) {
        let hasEmittedChunk = false;
        const { signal: attemptSignal, cleanup: cleanupSignal } = createAttemptAbortSignal(options.abortSignal);
        try {
          if (options.abortSignal?.aborted) {
            throw options.abortSignal.reason instanceof Error
              ? options.abortSignal.reason
              : new Error('Generation aborted');
          }

          const groqStream = streamText({
            model: groq(modelName),
            prompt,
            temperature,
            maxOutputTokens: maxTokens,
            frequencyPenalty: 0.3,
            presencePenalty: 0.2,
            abortSignal: attemptSignal,
          });

          const chunks: string[] = [];
          for await (const chunk of (await groqStream).textStream) {
            if (!chunk) continue;
            chunks.push(chunk);
            if (options.onChunk) {
              hasEmittedChunk = true;
              hasEmittedAnyChunk = true;
              await options.onChunk(chunk);
            }
          }

          const text = chunks.join('');
          if (text) {
            console.log(`[llm] Using Groq: ${modelName}`);
            return { type: 'content', content: text, modelUsed: `groq:${modelName}`, chunks };
          }
          // Empty output: try next model before falling back to context-only.
          console.warn(`[llm] Groq returned empty text (${modelName}); trying next model.`);
          continue;
        } catch (error) {
          // Never stitch a second model or fallback onto chunks already sent
          // downstream, and propagate explicit caller aborts immediately.
          if (options.abortSignal?.aborted || (hasEmittedChunk && options.onChunk)) {
            throw error;
          }
          console.warn('[llm] Groq error (%s):', modelName, error);
          if (isAuthError(error)) {
            // Misconfiguration — retrying another model won't help.
            break;
          }
          if (isRetryableError(error)) {
            // Quota, 5xx, timeout, network: try the secondary model.
            continue;
          }
          // For other errors, break and hit the fail-safe.
          break;
        } finally {
          cleanupSignal();
        }
      }
    }

    // Workers AI native fallback if available on Cloudflare Workers
    if (options.aiBinding && typeof (options.aiBinding as { run?: unknown }).run === 'function') {
      try {
        console.log('[llm] Groq unavailable; attempting Workers AI fallback (@cf/meta/llama-3.1-8b-instruct)...');
        const aiBinding = options.aiBinding as { run: (model: string, input: unknown) => Promise<{ response?: string }> };
        const res = await aiBinding.run('@cf/meta/llama-3.1-8b-instruct', {
          prompt,
          max_tokens: maxTokens,
        });
        if (res?.response) {
          console.log('[llm] Workers AI generation succeeded');
          if (options.onChunk) {
            hasEmittedAnyChunk = true;
            await options.onChunk(res.response);
          }
          return {
            type: 'content',
            content: res.response,
            modelUsed: 'cloudflare:@cf/meta/llama-3.1-8b-instruct',
            chunks: [res.response],
          };
        }
      } catch (workersAiErr) {
        console.warn('[llm] Workers AI fallback failed:', workersAiErr);
      }
    }

    if (!preferMeta && metaApiKey) {
      const metaResult = await tryMetaGeneration();
      if (metaResult) return metaResult;
    }

    if (!groqApiKey && !options.aiBinding && !metaApiKey) {
      console.error('[llm] Unexpected error: GROQ_API_KEY missing');
    }

    // If we reach here, both Groq models failed or were unavailable.
    return {
      type: 'content',
      content: options.fallbackContent ?? buildContextOnlyContent(prompt),
      modelUsed: 'context-only',
      finalFallback: true,
    };
  } catch (error) {
    if (options.abortSignal?.aborted || hasEmittedAnyChunk) {
      throw error;
    }
    console.error('[llm] Unexpected error:', error);
    return {
      type: 'content',
      content: options.fallbackContent ?? buildContextOnlyContent(prompt),
      modelUsed: 'context-only',
      finalFallback: true,
    };
  } finally {
    options.onTiming?.(roundDurationMs(performance.now() - startedAt));
  }
}

