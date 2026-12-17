/**
 * POST /api/chat — HTTP handler.
 *
 * This file is intentionally thin: request parsing, rate limiting, cache
 * lookup, pipeline delegation, and streaming. All business logic lives in
 * the sibling lib/ modules.
 */

import { createHash, randomUUID } from 'crypto';
import type { Ai } from '@cloudflare/workers-types';
import { createUIMessageStream, createUIMessageStreamResponse } from 'ai';
import { buildCacheKey, getCachedResponse, setCachedResponse } from '../../lib/cache';
import type { ChatTurn } from '../../lib/canon';
import { setTranslationAssetFetcher } from '../../lib/translations';
import { generateWithFallback } from '../../lib/llm-fallback';
import type { VerseContext } from '../../lib/bible-fetch';
import { ENABLE_RETRIEVAL_DEBUG } from '../../lib/feature-flags';
import { enforceRateLimit } from '../lib/rate-limit';
import { retrieveContextForQuery } from '../../lib/retrieval/pipeline';
import {
  type StructuredChatResponse,
} from '../../lib/verse-response';

import { getRateLimitKey } from '../lib/ip-utils';
import { scrubInvalidCitations } from '../lib/citation-scrubber';
import {
  normalizeResponseContent,
  buildStructuredResponsePayload,
  formatDirectScriptureResponse,
  logContextUtilizationDiagnostics,
  streamTextFromContent,
  createStreamingResponseSanitizer,
} from '../lib/response-normalizer';
import { parseChatRequest } from '../lib/validation';
import {
  PROMPT_DISCLOSURE_REFUSAL,
  containsSystemPromptDisclosure,
  guardPromptDisclosure,
} from '../lib/prompt-leak-guard';
import { buildRetrievalPrompt, appendConversationHistory } from '../lib/prompt-builder';
import { classifyAndRewriteQuery } from '../lib/query-classifier';
import { classifyAndExpand, type QueryIntent } from '../../lib/query-utils';
import type { WorkerEnv } from '../types';

// ---------------------------------------------------------------------------
// Model and Rate Limit Utilities
// ---------------------------------------------------------------------------

function getPrimaryModel(): string {
  return process.env.GROQ_PRIMARY_MODEL || 'openai/gpt-oss-20b';
}

function getSecondaryModel(): string {
  return process.env.GROQ_SECONDARY_MODEL || 'openai/gpt-oss-120b';
}

function getCacheModelCandidates(isDirectRef = false): string[] {
  if (isDirectRef) {
    return ['scripture-engine:instant'];
  }
  return [
    `groq:${getPrimaryModel()}`,
    `groq:${getSecondaryModel()}`,
    'cloudflare:@cf/meta/llama-3.1-8b-instruct',
  ];
}

const DEBUG_LLM = ENABLE_RETRIEVAL_DEBUG;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const RATE_LIMIT_MAX_REQUESTS = 60;
const RATE_LIMIT_WARN_THRESHOLD = 50;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type NormalizedChatResponse = {
  content: string;
  modelUsed: string;
  verses: VerseContext[];
  translation: string;
  response?: StructuredChatResponse;
};

function buildStreamMessageMetadata(
  res: NormalizedChatResponse,
  partType: string,
  fallbackUsed: boolean,
  finalFallback: boolean
): Record<string, unknown> | undefined {
  if (partType !== 'start' && partType !== 'finish') return undefined;
  return {
    modelUsed: res.modelUsed,
    fallbackUsed,
    finalFallback,
    translation: res.translation,
    verses: res.verses,
    ...(res.response ? { response: res.response } : {}),
    // Lets the UI show active "synthesizing" progress before first text deltas arrive.
    ...(partType === 'start' ? { phase: 'synthesizing' } : {}),
  };
}

type LatencyMetricName =
  | 'cache_lookup_ms'
  | 'retrieve_total_ms'
  | 'embed_ms'
  | 'vector_ms'
  | 'fetch_verses_db_ms'
  | 'fetch_verses_api_ms'
  | 'enrich_ms'
  | 'prompt_build_ms'
  | 'headers_ms'
  | 'first_chunk_ms'
  | 'llm_ms'
  | 'post_normalize_ms'
  | 'total_ms';

type LatencyMetrics = Record<LatencyMetricName, number>;

type CacheLookupResult = {
  cacheKey: string;
  modelKey: string;
  response: Awaited<ReturnType<typeof getCachedResponse>>;
};

type PreparedPipelineContext = {
  finalPrompt: string;
  prompt: string;
  includedVerses: VerseContext[];
  isDirectReference: boolean;
  pipelineMetrics: Partial<LatencyMetrics>;
};

type PipelineExecutionResult = {
  normalizedResponse: NormalizedChatResponse;
  finalPrompt: string;
  preferredChunks?: string[];
  fallbackUsed: boolean;
  finalFallback: boolean;
  pipelineMetrics: Partial<LatencyMetrics>;
};

// ---------------------------------------------------------------------------
// Latency utilities
// ---------------------------------------------------------------------------

const EMPTY_LATENCY_METRICS: LatencyMetrics = {
  cache_lookup_ms: 0, retrieve_total_ms: 0, embed_ms: 0, vector_ms: 0,
  fetch_verses_db_ms: 0, fetch_verses_api_ms: 0, enrich_ms: 0,
  prompt_build_ms: 0, headers_ms: 0, first_chunk_ms: 0, llm_ms: 0,
  post_normalize_ms: 0, total_ms: 0,
};

function debugLog(...args: unknown[]) {
  if (DEBUG_LLM) console.log(...args);
}

function roundLatencyMs(durationMs: number): number {
  return Number(durationMs.toFixed(2));
}

function createLatencyMetrics(): LatencyMetrics {
  return { ...EMPTY_LATENCY_METRICS };
}

function setLatencyMetric(metrics: LatencyMetrics, metric: LatencyMetricName, durationMs: number): void {
  metrics[metric] = roundLatencyMs(durationMs);
}

// ---------------------------------------------------------------------------
// In-flight request deduplication
// ---------------------------------------------------------------------------

const NORMALIZE_QUERY_WHITESPACE_RE = /\s+/g;

const inflightRequests = new Map<string, Promise<PipelineExecutionResult>>();
const MAX_INFLIGHT_REQUESTS = 200;
const INFLIGHT_TTL_MS = 30_000;

function normalizeInflightQuery(query: string): string {
  return query.trim().replace(NORMALIZE_QUERY_WHITESPACE_RE, ' ').toLowerCase();
}

function buildInflightRequestKey(query: string, translation: string, model: string): string {
  return `${normalizeInflightQuery(query)}\u0000${translation}\u0000${model}`;
}

function hashModelHistory(modelHistory: ChatTurn[]): string {
  return createHash('sha256').update(JSON.stringify(modelHistory)).digest('hex');
}

function buildInflightRequestKeyWithHistory(
  query: string,
  translation: string,
  model: string,
  modelHistory: ChatTurn[]
): string {
  return `${buildInflightRequestKey(query, translation, model)}\u0000${hashModelHistory(modelHistory)}`;
}

// ---------------------------------------------------------------------------
// Model ID normalization
// ---------------------------------------------------------------------------

function normalizeModelId(modelUsed: string | undefined): string {
  const primary = getPrimaryModel();
  const secondary = getSecondaryModel();
  if (!modelUsed) return `groq:${primary}`;
  if (modelUsed.includes(':') || modelUsed === 'context-only') return modelUsed;
  if (modelUsed === primary || modelUsed === secondary) return `groq:${modelUsed}`;
  return modelUsed;
}

// normalizeTranslation is now in ./lib/validation, buildRetrievalPrompt + appendConversationHistory in ./lib/prompt-builder.

// ---------------------------------------------------------------------------
// Cache lookup
// ---------------------------------------------------------------------------

async function findPreferredCachedResponse(
  query: string,
  translation: string,
  historyHash?: string,
  isDirectRef = false
): Promise<CacheLookupResult | null> {
  const modelCandidates = getCacheModelCandidates(isDirectRef);
  if (modelCandidates.length === 0) return null;

  try {
    // Fast-path #1: Check primary candidate first (or scripture-engine:instant for direct refs).
    // Bypasses launching 3 concurrent edge cache checks and JSON parses on >95% of queries.
    const primaryModelKey = modelCandidates[0];
    const primaryCacheKey = buildCacheKey({ query, translation, model: primaryModelKey, historyHash });
    const primaryResponse = await getCachedResponse({ query, translation, model: primaryModelKey, historyHash });
    if (primaryResponse?.response) {
      return {
        modelKey: primaryModelKey,
        cacheKey: primaryCacheKey,
        response: primaryResponse,
      };
    }

    // Fast-path #2: If primary candidate misses and there are secondary candidates, check them in parallel.
    if (modelCandidates.length > 1) {
      const remainingCandidates = modelCandidates.slice(1).map((modelKey) => ({
        modelKey,
        cacheKey: buildCacheKey({ query, translation, model: modelKey, historyHash }),
      }));

      const results = await Promise.all(
        remainingCandidates.map(async ({ modelKey, cacheKey }) => {
          try {
            const response = await getCachedResponse({ query, translation, model: modelKey, historyHash });
            return { modelKey, cacheKey, response };
          } catch {
            return { modelKey, cacheKey, response: null };
          }
        })
      );

      return results.find((result) => result.response?.response) ?? null;
    }

    return null;
  } catch (err) {
    console.warn('[cache] Cache lookup error, falling back to LLM pipeline:', err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Native rate-limit binding enforcement with a local fallback and advisory count.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Uncached pipeline execution
// ---------------------------------------------------------------------------

class PromptLeakAbortError extends Error {
  constructor() {
    super('Prompt disclosure blocked');
    this.name = 'PromptLeakAbortError';
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function linkAbortSignal(source: AbortSignal | undefined, target: AbortController): () => void {
  if (!source) return () => {};
  if (source.aborted) {
    target.abort(source.reason);
    return () => {};
  }
  const onAbort = () => target.abort(source.reason);
  source.addEventListener('abort', onAbort, { once: true });
  return () => source.removeEventListener('abort', onAbort);
}

async function prepareUncachedPipeline(options: {
  query: string;
  intent: QueryIntent;
  requestedTranslation: string;
  modelHistory: ChatTurn[];
  requestId: string;
  /** Cloudflare env.AI binding, forwarded for neural re-ranking. */
  aiBinding?: Ai;
}): Promise<PreparedPipelineContext> {
  const pipelineMetrics: Partial<LatencyMetrics> = {};
  const retrieveStartedAt = performance.now();

  let verses: VerseContext[] = [];
  let allowGeneralKnowledge = false;
  const hasHistory = options.modelHistory && options.modelHistory.length > 0;

  if (!hasHistory) {
    // Turn 1 fast-path: Zero history means no pronoun resolution needed.
    // Execute retrieval immediately without waiting for Groq classifier.
    verses = await retrieveContextForQuery(options.query, options.requestedTranslation, undefined, {
      requestId: options.requestId,
      onMetric: (metric, durationMs) => {
        pipelineMetrics[metric] = roundLatencyMs((pipelineMetrics[metric] || 0) + durationMs);
      },
    }, { aiBinding: options.aiBinding });
  } else {
    // Turn 2+ sequential execution:
    // Resolve pronoun/entity references and classify intent before retrieval.
    // Prevents duplicate retrieval passes, CPU exhaustion, and isolate OOM (503s).
    const classification = await classifyAndRewriteQuery(options.query, options.modelHistory).catch(
      (err) => {
        console.warn('Failed to classify query, falling back to original query.', err);
        return { category: 'BIBLICAL' as const, searchQuery: options.query };
      }
    );

    if (classification.category === 'CONVERSATIONAL' || classification.category === 'OFF_TOPIC') {
      debugLog('Skipping retrieval for category:', classification.category);
      verses = [];
      allowGeneralKnowledge = true;
    } else {
      const targetQuery = classification.searchQuery?.trim() || options.query;
      debugLog('Executing targeted retrieval for query:', targetQuery);
      verses = await retrieveContextForQuery(
        targetQuery,
        options.requestedTranslation,
        undefined,
        {
          requestId: options.requestId,
          onMetric: (metric, durationMs) => {
            pipelineMetrics[metric] = roundLatencyMs((pipelineMetrics[metric] || 0) + durationMs);
          },
        },
        { aiBinding: options.aiBinding }
      );
    }
  }

  pipelineMetrics.retrieve_total_ms = roundLatencyMs(performance.now() - retrieveStartedAt);

  const promptBuildStartedAt = performance.now();
  const { finalPrompt, includedVerses } = buildRetrievalPrompt(options.query, verses, options.requestedTranslation, {
    allowGeneralKnowledge,
  });
  const prompt = appendConversationHistory(finalPrompt, options.modelHistory);
  pipelineMetrics.prompt_build_ms = roundLatencyMs(performance.now() - promptBuildStartedAt);

  const isDirectReference = !hasHistory && options.intent === 'DIRECT_REFERENCE' && includedVerses.length > 0;
  return { finalPrompt, prompt, includedVerses, isDirectReference, pipelineMetrics };
}

function maybeCacheNormalizedResponse(options: {
  blocked: boolean;
  fallbackUsed: boolean;
  query: string;
  requestedTranslation: string;
  historyHash?: string;
  normalizedResponse: NormalizedChatResponse;
}): void {
  const { blocked, fallbackUsed, query, requestedTranslation, historyHash, normalizedResponse } = options;
  if (
    !blocked &&
    !fallbackUsed &&
    normalizedResponse.modelUsed !== 'context-only' &&
    normalizedResponse.verses.length > 0 &&
    !/No supporting passages found/i.test(normalizedResponse.content)
  ) {
    setCachedResponse(
      { query, translation: requestedTranslation, model: normalizedResponse.modelUsed, historyHash },
      { verses: normalizedResponse.verses, response: normalizedResponse.content, modelUsed: normalizedResponse.modelUsed }
    ).catch((err) => console.warn('[cache] Background response caching failed:', err));
  }
}

function buildDirectReferenceResult(options: {
  prepared: PreparedPipelineContext;
  query: string;
  requestedTranslation: string;
  historyHash?: string;
  requestId: string;
}): PipelineExecutionResult {
  const { prepared, query, requestedTranslation, historyHash, requestId } = options;
  const { finalPrompt, includedVerses, pipelineMetrics } = prepared;
  pipelineMetrics.llm_ms = 0;

  const postNormalizeStartedAt = performance.now();
  const rawContent = formatDirectScriptureResponse(includedVerses, requestedTranslation);
  const scrubbedContent = scrubInvalidCitations(
    normalizeResponseContent(rawContent, includedVerses),
    includedVerses
  );
  const guardedContent = guardPromptDisclosure(scrubbedContent);
  const normalizedResponse: NormalizedChatResponse = {
    content: guardedContent.content,
    modelUsed: 'scripture-engine:instant',
    verses: includedVerses,
    translation: requestedTranslation,
    response: buildStructuredResponsePayload(guardedContent.content, includedVerses, requestedTranslation),
  };
  logContextUtilizationDiagnostics(normalizedResponse.content, normalizedResponse.verses, {
    requestId,
    modelUsed: normalizedResponse.modelUsed,
    cacheHit: false,
  });
  pipelineMetrics.post_normalize_ms = roundLatencyMs(performance.now() - postNormalizeStartedAt);

  maybeCacheNormalizedResponse({
    blocked: guardedContent.blocked,
    fallbackUsed: false,
    query,
    requestedTranslation,
    historyHash,
    normalizedResponse,
  });

  return {
    normalizedResponse,
    finalPrompt,
    preferredChunks: guardedContent.blocked ? undefined : [rawContent],
    fallbackUsed: false,
    finalFallback: false,
    pipelineMetrics,
  };
}

function streamUncachedLlmResponse(options: {
  req: Request;
  prepared: PreparedPipelineContext;
  query: string;
  requestedTranslation: string;
  historyHash?: string;
  requestId: string;
  requestStartedAt: number;
  latencyMetrics: LatencyMetrics;
  rateLimitWarning: string | null;
  aiBinding?: Ai;
  resolveInflight: (result: PipelineExecutionResult) => void;
  rejectInflight: (reason?: unknown) => void;
}): Response {
  const {
    req,
    prepared,
    query,
    requestedTranslation,
    historyHash,
    requestId,
    requestStartedAt,
    latencyMetrics,
    rateLimitWarning,
    aiBinding,
    resolveInflight,
    rejectInflight,
  } = options;

  for (const [metric, durationMs] of Object.entries(prepared.pipelineMetrics) as Array<[LatencyMetricName, number]>) {
    setLatencyMetric(latencyMetrics, metric, durationMs);
  }

  const primaryModelId = `groq:${getPrimaryModel()}`;
  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      const streamAbortController = new AbortController();
      const unlinkReqSignal = linkAbortSignal(req.signal, streamAbortController);
      const sanitizer = createStreamingResponseSanitizer(prepared.includedVerses);
      const textPartId = 'text-1';
      let streamedViaCallback = false;
      let blockedByLeakGuard = false;
      let firstChunkRecorded = false;
      let postNormalizeMs = 0;
      let modelUsedForLog: string | null = null;
      let settledInflight = false;

      const safeWrite = (part: Parameters<typeof writer.write>[0]) => {
        try {
          writer.write(part);
        } catch {
          // Stream cancelled/closed by client.
        }
      };

      const markFirstChunk = () => {
        if (firstChunkRecorded) return;
        firstChunkRecorded = true;
        setLatencyMetric(latencyMetrics, 'first_chunk_ms', performance.now() - requestStartedAt);
      };

      const finishBlockedDisclosure = (modelUsed: string) => {
        console.warn(`[guard] Blocked system-prompt disclosure requestId=${requestId}`);
        const blockedResponse: NormalizedChatResponse = {
          content: PROMPT_DISCLOSURE_REFUSAL,
          modelUsed,
          verses: prepared.includedVerses,
          translation: requestedTranslation,
          response: buildStructuredResponsePayload(
            PROMPT_DISCLOSURE_REFUSAL,
            prepared.includedVerses,
            requestedTranslation
          ),
        };
        modelUsedForLog = blockedResponse.modelUsed;
        setLatencyMetric(latencyMetrics, 'post_normalize_ms', postNormalizeMs);
        if (!sanitizer.hasEmitted()) {
          markFirstChunk();
          safeWrite({ type: 'text-delta', id: textPartId, delta: PROMPT_DISCLOSURE_REFUSAL });
          safeWrite({ type: 'text-end', id: textPartId });
          safeWrite({
            type: 'finish',
            finishReason: 'stop',
            messageMetadata: buildStreamMessageMetadata(blockedResponse, 'finish', false, false),
          });
        } else {
          safeWrite({ type: 'error', errorText: PROMPT_DISCLOSURE_REFUSAL });
        }
        settledInflight = true;
        resolveInflight({
          normalizedResponse: blockedResponse,
          finalPrompt: prepared.finalPrompt,
          preferredChunks: undefined,
          fallbackUsed: false,
          finalFallback: false,
          pipelineMetrics: { ...latencyMetrics },
        });
      };

      try {
        setLatencyMetric(latencyMetrics, 'headers_ms', performance.now() - requestStartedAt);
        safeWrite({
          type: 'start',
          messageId: requestId,
          messageMetadata: {
            modelUsed: primaryModelId,
            fallbackUsed: false,
            finalFallback: false,
            translation: requestedTranslation,
            verses: prepared.includedVerses,
            phase: 'synthesizing',
          },
        });
        safeWrite({ type: 'text-start', id: textPartId });

        let generation: Awaited<ReturnType<typeof generateWithFallback>> | null = null;
        try {
          generation = await generateWithFallback(prepared.prompt, {
            maxTokens: 1200,
            temperature: 0.1,
            aiBinding,
            abortSignal: streamAbortController.signal,
            onTiming: (durationMs) => {
              setLatencyMetric(latencyMetrics, 'llm_ms', durationMs);
            },
            onChunk: (rawChunk) => {
              streamedViaCallback = true;
              const t0 = performance.now();
              const res = sanitizer.push(rawChunk);
              postNormalizeMs += performance.now() - t0;
              if (res.blocked) {
                blockedByLeakGuard = true;
                streamAbortController.abort(new PromptLeakAbortError());
                throw new PromptLeakAbortError();
              }
              for (const delta of res.deltas) {
                markFirstChunk();
                safeWrite({ type: 'text-delta', id: textPartId, delta });
              }
            },
          });
        } catch (err) {
          if (blockedByLeakGuard || err instanceof PromptLeakAbortError) {
            blockedByLeakGuard = true;
          } else {
            throw err;
          }
        }

        if (!blockedByLeakGuard && generation && !streamedViaCallback && generation.content) {
          const t0 = performance.now();
          const res = sanitizer.push(generation.content);
          postNormalizeMs += performance.now() - t0;
          if (res.blocked) {
            blockedByLeakGuard = true;
          } else {
            for (const delta of res.deltas) {
              markFirstChunk();
              safeWrite({ type: 'text-delta', id: textPartId, delta });
            }
          }
        }

        if (blockedByLeakGuard) {
          finishBlockedDisclosure(primaryModelId);
          return;
        }

        const tFinish = performance.now();
        const finalized = sanitizer.finish();
        postNormalizeMs += performance.now() - tFinish;
        if (finalized.blocked) {
          finishBlockedDisclosure(normalizeModelId(generation?.modelUsed));
          return;
        }

        for (const delta of finalized.deltas) {
          markFirstChunk();
          safeWrite({ type: 'text-delta', id: textPartId, delta });
        }

        const normalizedModelUsed = normalizeModelId(generation?.modelUsed);
        const finalFallback = generation?.finalFallback === true || normalizedModelUsed === 'context-only';
        const fallbackUsed = finalFallback;

        const normalizedResponse: NormalizedChatResponse = {
          content: finalized.content,
          modelUsed: normalizedModelUsed,
          verses: prepared.includedVerses,
          translation: requestedTranslation,
          response: buildStructuredResponsePayload(
            finalized.content,
            prepared.includedVerses,
            requestedTranslation
          ),
        };
        setLatencyMetric(latencyMetrics, 'post_normalize_ms', postNormalizeMs);
        modelUsedForLog = normalizedResponse.modelUsed;

        logContextUtilizationDiagnostics(normalizedResponse.content, normalizedResponse.verses, {
          requestId,
          modelUsed: normalizedResponse.modelUsed,
          cacheHit: false,
        });

        maybeCacheNormalizedResponse({
          blocked: false,
          fallbackUsed,
          query,
          requestedTranslation,
          historyHash,
          normalizedResponse,
        });

        safeWrite({ type: 'text-end', id: textPartId });
        safeWrite({
          type: 'finish',
          finishReason: 'stop',
          messageMetadata: buildStreamMessageMetadata(
            normalizedResponse,
            'finish',
            fallbackUsed,
            finalFallback
          ),
        });

        settledInflight = true;
        resolveInflight({
          normalizedResponse,
          finalPrompt: prepared.finalPrompt,
          preferredChunks: generation?.chunks,
          fallbackUsed,
          finalFallback,
          pipelineMetrics: { ...latencyMetrics },
        });
      } catch (err) {
        if (!settledInflight) {
          settledInflight = true;
          rejectInflight(err);
        }
        const errorObj = err as { message?: string; status?: number; statusCode?: number };
        const status = errorObj?.status ?? errorObj?.statusCode;
        const msg = errorObj?.message?.toLowerCase() || '';
        const errorText =
          status === 429 || msg.includes('rate limit')
            ? 'Rate limit exceeded. The shared resource is currently overloaded. Please wait a moment or provide your own API key in the settings.'
            : 'An unexpected error occurred while processing your request.';
        safeWrite({ type: 'error', errorText });
      } finally {
        unlinkReqSignal();
        setLatencyMetric(latencyMetrics, 'total_ms', performance.now() - requestStartedAt);
        console.info(JSON.stringify({
          event: 'chat_request_latency',
          requestId,
          statusCode: 200,
          translation: requestedTranslation,
          cacheHit: false,
          modelUsed: modelUsedForLog,
          metrics: latencyMetrics,
        }));
      }
    },
  });

  return createUIMessageStreamResponse({
    stream,
    status: 200,
    headers: rateLimitWarning ? { 'x-rate-limit-warning': rateLimitWarning } : undefined,
  });
}

// ---------------------------------------------------------------------------
// POST handler
// ---------------------------------------------------------------------------

export async function POST(req: Request, env?: WorkerEnv) {
  if (env?.ASSETS) setTranslationAssetFetcher(env.ASSETS);
  const requestId = randomUUID();
  const requestStartedAt = performance.now();
  const latencyMetrics = createLatencyMetrics();
  let statusCode = 200;
  let translationForLog = 'unknown';
  let cacheHit = false;
  let modelUsedForLog: string | null = null;
  let latencyLoggedByStream = false;

  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      statusCode = 400;
      return new Response('Invalid JSON body', { status: statusCode });
    }
    const parsed = parseChatRequest(body, req);
    if (!parsed.ok) {
      if (parsed.error.type === 'too_large') {
        statusCode = 413;
        return new Response(JSON.stringify({ error: 'Request too large', detail: parsed.error.detail }), {
          status: statusCode,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }
      statusCode = 400;
      const message =
        parsed.error.type === 'bad_body' ? 'Invalid request body' : 'Missing user query';
      return new Response(message, { status: statusCode });
    }
    const { query, requestedTranslation, modelHistory } = parsed.value;
    translationForLog = requestedTranslation;
    console.log(`Translation switched to ${requestedTranslation}`);
    debugLog('Using translation:', requestedTranslation);
    debugLog('Provider key:', { hasGroq: Boolean(process.env.GROQ_API_KEY) });

    let rateLimitWarning: string | null = null;
    // Fail-closed: missing/invalid IP uses a shared `unknown` bucket (stricter
    // threshold) instead of skipping limiting entirely.
    const UNKNOWN_IP_MAX_REQUESTS = 30;

    const rateLimitKey = getRateLimitKey(req);
    const isUnknown = rateLimitKey.endsWith(':unknown');
    const maxForKey = isUnknown ? UNKNOWN_IP_MAX_REQUESTS : RATE_LIMIT_MAX_REQUESTS;
    const rateLimitBinding = isUnknown ? env?.UNKNOWN_CHAT_RATE_LIMIT : env?.CHAT_RATE_LIMIT;

    const limitResult = await enforceRateLimit({
      binding: rateLimitBinding,
      key: rateLimitKey,
      maxRequests: maxForKey,
      windowMs: RATE_LIMIT_WINDOW_SECONDS * 1000,
      label: 'rate-limit',
    });
    if (limitResult.count !== undefined) {
      debugLog(`[${limitResult.source} rate limit] count=${limitResult.count} for key ${rateLimitKey}`);
    }
    if (!limitResult.allowed) {
      statusCode = 429;
      return new Response(JSON.stringify({
        error: `Rate limit exceeded (${maxForKey} req/min). Try again in 60s.`,
      }), { status: statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
    if (
      limitResult.count !== undefined &&
      limitResult.count > RATE_LIMIT_WARN_THRESHOLD &&
      limitResult.count <= maxForKey
    ) {
      rateLimitWarning = `Approaching rate limit (${limitResult.count}/${maxForKey} req/min)`;
    }

    const historyHash = modelHistory.length > 0 ? hashModelHistory(modelHistory) : undefined;
    const { intent } = classifyAndExpand(query);
    const isDirectRef = modelHistory.length === 0 && intent === 'DIRECT_REFERENCE';

    let cached = null as Awaited<ReturnType<typeof getCachedResponse>>;
    let cachedKey: string | null = null;
    const cacheLookupStartedAt = performance.now();
    const preferredCachedResult = await findPreferredCachedResponse(query, requestedTranslation, historyHash, isDirectRef);
    if (preferredCachedResult) {
      cached = preferredCachedResult.response;
      cachedKey = preferredCachedResult.cacheKey;
    }
    setLatencyMetric(latencyMetrics, 'cache_lookup_ms', performance.now() - cacheLookupStartedAt);

    if (
      cached?.response &&
      (/No supporting passages found/i.test(cached.response) ||
        cached.modelUsed === 'context-only' ||
        containsSystemPromptDisclosure(cached.response) ||
        cached.response.startsWith('[Note: Direct Scripture text is shown below'))
    ) {
      cached = null;
      cachedKey = null;
    }

    if (cached?.response) {
      cacheHit = true;
      debugLog('Cache HIT – returning stored response', cachedKey);
      const cachedModelUsed = normalizeModelId(cached.modelUsed);
      const fallbackUsed = cachedModelUsed === 'context-only';
      const finalFallback = cachedModelUsed === 'context-only';
      const postNormalizeStartedAt = performance.now();
      const cachedStreamedContent = guardPromptDisclosure(scrubInvalidCitations(
        normalizeResponseContent(cached.response, cached.verses || []),
        cached.verses || []
      )).content;
      setLatencyMetric(latencyMetrics, 'post_normalize_ms', performance.now() - postNormalizeStartedAt);
      const cachedResponse: NormalizedChatResponse = {
        content: cachedStreamedContent,
        modelUsed: cachedModelUsed,
        verses: cached.verses || [],
        translation: requestedTranslation,
        response: buildStructuredResponsePayload(cachedStreamedContent, cached.verses || [], requestedTranslation),
      };
      logContextUtilizationDiagnostics(cachedResponse.content, cachedResponse.verses, {
        requestId, modelUsed: cachedResponse.modelUsed, cacheHit: true,
      });
      modelUsedForLog = cachedResponse.modelUsed;

      const cachedResult = await streamTextFromContent(cachedResponse.content, [
        ...modelHistory,
        { role: 'user', content: query },
      ] as Array<{ role: string; content: string }>);

      const cachedHeaders: Record<string, string> = {};
      if (fallbackUsed) cachedHeaders['x-model-used'] = cachedModelUsed;
      if (rateLimitWarning) cachedHeaders['x-rate-limit-warning'] = rateLimitWarning;

      const response = cachedResult.toUIMessageStreamResponse({
        headers: Object.keys(cachedHeaders).length > 0 ? cachedHeaders : undefined,
        messageMetadata: ({ part }: { part: { type: string } }) =>
          buildStreamMessageMetadata(cachedResponse, part.type, fallbackUsed, finalFallback),
      });
      statusCode = response.status;
      return response;
    }

    const primaryModel = getPrimaryModel();
    const missKey = buildCacheKey({ query, translation: requestedTranslation, model: `groq:${primaryModel}` });
    debugLog('Cache MISS – proceeding to LLM', missKey);

    const inflightKey = buildInflightRequestKeyWithHistory(query, requestedTranslation, `groq:${primaryModel}`, modelHistory);
    let pipelinePromise = inflightRequests.get(inflightKey);
    if (pipelinePromise) {
      debugLog('In-flight dedup HIT – awaiting active pipeline', inflightKey);
      const pipelineResult = await pipelinePromise;
      for (const [metric, durationMs] of Object.entries(pipelineResult.pipelineMetrics) as Array<[LatencyMetricName, number]>) {
        setLatencyMetric(latencyMetrics, metric, durationMs);
      }
      const normalizedResponse = pipelineResult.normalizedResponse;
      const fallbackUsed = pipelineResult.fallbackUsed;
      const finalFallback = pipelineResult.finalFallback;
      modelUsedForLog = normalizedResponse.modelUsed;
      debugLog(`Model selected for response: ${normalizedResponse.modelUsed}`);

      const responseInit = {
        headers: {
          ...(fallbackUsed ? { 'x-model-used': normalizedResponse.modelUsed } : {}),
          ...(rateLimitWarning ? { 'x-rate-limit-warning': rateLimitWarning } : {}),
        },
        messageMetadata: ({ part }: { part: { type: string } }) =>
          buildStreamMessageMetadata(normalizedResponse, part.type, fallbackUsed, finalFallback),
      };

      const replayResult = await streamTextFromContent(
        normalizedResponse.content,
        [
          { role: 'system', content: pipelineResult.finalPrompt },
          ...modelHistory,
          { role: 'user', content: query },
        ] as Array<{ role: string; content: string }>,
        pipelineResult.preferredChunks
      );

      const response = replayResult.toUIMessageStreamResponse(responseInit);
      statusCode = response.status;
      return response;
    }

    debugLog('In-flight dedup MISS – starting pipeline', inflightKey);
    const { promise: deferredPromise, resolve: resolveInflight, reject: rejectInflight } =
      createDeferred<PipelineExecutionResult>();
    pipelinePromise = deferredPromise.finally(() => {
      if (inflightRequests.get(inflightKey) === pipelinePromise) {
        inflightRequests.delete(inflightKey);
      }
    });
    // Prevent unhandled-rejection warnings when only the primary request fails and throws below.
    pipelinePromise.catch(() => {});

    if (inflightRequests.size < MAX_INFLIGHT_REQUESTS) {
      inflightRequests.set(inflightKey, pipelinePromise);
      const inflightTimer = setTimeout(() => {
        if (inflightRequests.get(inflightKey) === pipelinePromise) {
          inflightRequests.delete(inflightKey);
        }
      }, INFLIGHT_TTL_MS);
      if (typeof inflightTimer.unref === 'function') inflightTimer.unref();
    }

    let prepared: PreparedPipelineContext;
    try {
      prepared = await prepareUncachedPipeline({
        query,
        intent,
        requestedTranslation,
        modelHistory,
        requestId,
        aiBinding: env?.AI,
      });
    } catch (prepErr) {
      rejectInflight(prepErr);
      throw prepErr;
    }

    if (prepared.isDirectReference) {
      const directResult = buildDirectReferenceResult({
        prepared,
        query,
        requestedTranslation,
        historyHash,
        requestId,
      });
      resolveInflight(directResult);

      for (const [metric, durationMs] of Object.entries(directResult.pipelineMetrics) as Array<[LatencyMetricName, number]>) {
        setLatencyMetric(latencyMetrics, metric, durationMs);
      }
      const normalizedResponse = directResult.normalizedResponse;
      modelUsedForLog = normalizedResponse.modelUsed;
      debugLog(`Model selected for response: ${normalizedResponse.modelUsed}`);

      const directStreamResult = await streamTextFromContent(
        normalizedResponse.content,
        [
          { role: 'system', content: directResult.finalPrompt },
          ...modelHistory,
          { role: 'user', content: query },
        ] as Array<{ role: string; content: string }>,
        directResult.preferredChunks
      );
      const response = directStreamResult.toUIMessageStreamResponse({
        headers: rateLimitWarning ? { 'x-rate-limit-warning': rateLimitWarning } : undefined,
        messageMetadata: ({ part }: { part: { type: string } }) =>
          buildStreamMessageMetadata(normalizedResponse, part.type, false, false),
      });
      statusCode = response.status;
      return response;
    }

    latencyLoggedByStream = true;
    const response = streamUncachedLlmResponse({
      req,
      prepared,
      query,
      requestedTranslation,
      historyHash,
      requestId,
      requestStartedAt,
      latencyMetrics,
      rateLimitWarning,
      aiBinding: env?.AI,
      resolveInflight,
      rejectInflight,
    });
    statusCode = response.status;
    return response;
  } catch (e: unknown) {
    console.error('API Error:', e);
    const error = e as { message?: string; status?: number; statusCode?: number };
    const status = error?.status ?? error?.statusCode;
    const errorMsg = error?.message?.toLowerCase() || '';
    if (status === 429 || errorMsg.includes('rate limit')) {
      statusCode = 429;
      return new Response(JSON.stringify({
        error: 'Rate limit exceeded. The shared resource is currently overloaded. Please wait a moment or provide your own API key in the settings.',
      }), { status: statusCode, headers: { 'Content-Type': 'application/json' } });
    }
    statusCode = 500;
    return new Response(JSON.stringify({
      error: 'An unexpected error occurred while processing your request.',
    }), { status: statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  } finally {
    if (!latencyLoggedByStream) {
      setLatencyMetric(latencyMetrics, 'total_ms', performance.now() - requestStartedAt);
      console.info(JSON.stringify({
        event: 'chat_request_latency',
        requestId,
        statusCode,
        translation: translationForLog,
        cacheHit,
        modelUsed: modelUsedForLog,
        metrics: latencyMetrics,
      }));
    }
  }
}

export async function handleChat(request: Request, env?: WorkerEnv) {
  return POST(request, env);
}
