/**
 * POST /api/chat — HTTP handler.
 *
 * This file is intentionally thin: request parsing, rate limiting, cache
 * lookup, pipeline delegation, and streaming. All business logic lives in
 * the sibling lib/ modules.
 */

import { createHash, randomUUID } from 'crypto';
import { buildCacheKey, getCachedResponse, setCachedResponse } from '../../lib/cache';
import { generateWithFallback } from '../../lib/llm-fallback';
import { validateDataIntegrity } from '../../lib/validate-data';
import type { VerseContext } from '../../lib/bible-fetch';
import { ENABLE_RETRIEVAL_DEBUG } from '../../lib/feature-flags';
import { inMemoryRateLimit } from '../../lib/rate-limit-memory';
import { retrieveContextForQuery } from '../../lib/retrieval';
import {
  type StructuredChatResponse,
} from '../../lib/verse-response';

import { getRateLimitKey } from '../lib/ip-utils';
import { rustScrubCitations as scrubInvalidCitations } from '../../lib/rust-bridge';
import {
  normalizeResponseContent,
  buildStructuredResponsePayload,
  ensureFallbackBanner,
  formatDirectScriptureResponse,
  logContextUtilizationDiagnostics,
  streamTextFromContent,
} from '../lib/response-normalizer';
import { parseChatRequest } from '../lib/validation';
import { buildRetrievalPrompt, appendConversationHistory } from '../lib/prompt-builder';
import { classifyAndRewriteQuery } from '../lib/query-classifier';
import { classifyAndExpand } from '../../lib/query-utils';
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
    'context-only',
  ];
}

const DEBUG_LLM = ENABLE_RETRIEVAL_DEBUG;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const RATE_LIMIT_MAX_REQUESTS = 60;
const RATE_LIMIT_WARN_THRESHOLD = 50;

const dataValidationPromise = validateDataIntegrity().catch((err) => {
  console.warn('[validate-data] Skipping data validation in edge environment:', err);
});

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type NormalizedChatResponse = {
  content: string;
  modelUsed: string;
  verses: VerseContext[];
  metadata: {
    translation: string;
    response?: StructuredChatResponse;
  };
};

type LatencyMetricName =
  | 'cache_lookup_ms'
  | 'retrieve_total_ms'
  | 'embed_ms'
  | 'vector_ms'
  | 'fetch_verses_db_ms'
  | 'fetch_verses_api_ms'
  | 'enrich_ms'
  | 'prompt_build_ms'
  | 'llm_ms'
  | 'post_normalize_ms'
  | 'total_ms';

type LatencyMetrics = Record<LatencyMetricName, number>;

type CacheLookupResult = {
  cacheKey: string;
  modelKey: string;
  response: Awaited<ReturnType<typeof getCachedResponse>>;
};

type PipelineExecutionResult = {
  normalizedResponse: NormalizedChatResponse;
  finalPrompt: string;
  preferredChunks?: string[];
  fallbackUsed: boolean;
  finalFallback: boolean;
  pipelineMetrics: Partial<LatencyMetrics>;
};

type ModelHistoryMessage = {
  role: 'system' | 'assistant' | 'user';
  content: string;
};

// ---------------------------------------------------------------------------
// Latency utilities
// ---------------------------------------------------------------------------

const EMPTY_LATENCY_METRICS: LatencyMetrics = {
  cache_lookup_ms: 0, retrieve_total_ms: 0, embed_ms: 0, vector_ms: 0,
  fetch_verses_db_ms: 0, fetch_verses_api_ms: 0, enrich_ms: 0,
  prompt_build_ms: 0, llm_ms: 0, post_normalize_ms: 0, total_ms: 0,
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

function hashModelHistory(modelHistory: ModelHistoryMessage[]): string {
  return createHash('sha256').update(JSON.stringify(modelHistory)).digest('hex');
}

function buildInflightRequestKeyWithHistory(
  query: string,
  translation: string,
  model: string,
  modelHistory: ModelHistoryMessage[]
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

async function executeUncachedPipeline(options: {
  query: string;
  requestedTranslation: string;
  modelHistory: ModelHistoryMessage[];
  historyHash?: string;
  requestId: string;
  /** Cloudflare env.AI binding, forwarded for neural re-ranking. */
  aiBinding?: unknown;
}): Promise<PipelineExecutionResult> {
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
  const { finalPrompt, context } = buildRetrievalPrompt(options.query, verses, options.requestedTranslation, {
    allowGeneralKnowledge,
  });
  const prompt = appendConversationHistory(finalPrompt, options.modelHistory);
  pipelineMetrics.prompt_build_ms = roundLatencyMs(performance.now() - promptBuildStartedAt);

  const { intent } = classifyAndExpand(options.query);
  const isDirectReference = !hasHistory && intent === 'DIRECT_REFERENCE' && verses.length > 0;

  let rawContent: string;
  let modelUsed: string;
  let preferredChunks: string[] | undefined;
  let finalFallback = false;

  if (isDirectReference) {
    modelUsed = 'scripture-engine:instant';
    rawContent = formatDirectScriptureResponse(verses, options.requestedTranslation);
    preferredChunks = [rawContent];
    pipelineMetrics.llm_ms = 0;
  } else {
    const generation = await generateWithFallback(prompt, {
      maxTokens: 1200,
      temperature: 0.1,
      aiBinding: options.aiBinding,
      onTiming: (durationMs) => { pipelineMetrics.llm_ms = roundLatencyMs(durationMs); },
    });
    rawContent = generation.content;
    modelUsed = generation.modelUsed;
    preferredChunks = generation.chunks;
    finalFallback = generation.finalFallback === true;
  }

  const postNormalizeStartedAt = performance.now();
  const normalizedModelUsed = normalizeModelId(modelUsed);
  const fallbackUsed = normalizedModelUsed === 'context-only';
  finalFallback = finalFallback || fallbackUsed;
  const normalizedContent = scrubInvalidCitations(
    normalizeResponseContent(rawContent, verses),
    verses
  );
  const streamedContent = ensureFallbackBanner(normalizedContent, normalizedModelUsed, fallbackUsed, finalFallback);
  const normalizedResponse: NormalizedChatResponse = {
    content: streamedContent,
    modelUsed: normalizedModelUsed,
    verses,
    metadata: {
      translation: options.requestedTranslation,
      response: buildStructuredResponsePayload(streamedContent, verses, options.requestedTranslation),
    },
  };
  logContextUtilizationDiagnostics(normalizedResponse.content, normalizedResponse.verses, {
    requestId: options.requestId,
    modelUsed: normalizedResponse.modelUsed,
    cacheHit: false,
  });
  pipelineMetrics.post_normalize_ms = roundLatencyMs(performance.now() - postNormalizeStartedAt);

  if (verses.length > 0 && !/No supporting passages found/i.test(normalizedResponse.content)) {
    setCachedResponse(
      { query: options.query, translation: options.requestedTranslation, model: normalizedModelUsed, historyHash: options.historyHash },
      { verses, context, prompt: finalPrompt, response: normalizedResponse.content, modelUsed: normalizedResponse.modelUsed }
    ).catch((err) => console.warn('[cache] Background response caching failed:', err));
  }

  return {
    normalizedResponse,
    finalPrompt,
    preferredChunks,
    fallbackUsed,
    finalFallback,
    pipelineMetrics,
  };
}

// ---------------------------------------------------------------------------
// POST handler
// ---------------------------------------------------------------------------

export async function POST(req: Request, env?: WorkerEnv) {
  const requestId = randomUUID();
  const requestStartedAt = performance.now();
  const latencyMetrics = createLatencyMetrics();
  let statusCode = 200;
  let translationForLog = 'unknown';
  let cacheHit = false;
  let modelUsedForLog: string | null = null;

  try {
    await dataValidationPromise;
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

    let bindingEnforced = false;
    const rateLimitBinding = isUnknown ? env?.UNKNOWN_CHAT_RATE_LIMIT : env?.CHAT_RATE_LIMIT;
    if (rateLimitBinding) {
      try {
        const result = await rateLimitBinding.limit({ key: rateLimitKey });
        bindingEnforced = true;
        if (!result.success) {
          statusCode = 429;
          return new Response(JSON.stringify({
            error: `Rate limit exceeded (${maxForKey} req/min). Try again in 60s.`,
          }), { status: statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        }
      } catch (error) {
        console.warn('[rate-limit] Native binding failed; falling back to in-memory limit:', error);
      }
    }

    const localCount = inMemoryRateLimit(
      rateLimitKey,
      maxForKey,
      RATE_LIMIT_WINDOW_SECONDS * 1000
    );
    debugLog(`[${bindingEnforced ? 'advisory' : 'in-memory'} rate limit] count=${localCount.count} for key ${rateLimitKey}`);
    if (!bindingEnforced && !localCount.allowed) {
      statusCode = 429;
      return new Response(JSON.stringify({
          error: `Rate limit exceeded (${maxForKey} req/min). Try again in 60s.`,
      }), { status: statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
    if (localCount.count > RATE_LIMIT_WARN_THRESHOLD && localCount.count <= maxForKey) {
      rateLimitWarning = `Approaching rate limit (${localCount.count}/${maxForKey} req/min)`;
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
      const normalizedCachedContent = scrubInvalidCitations(
        normalizeResponseContent(cached.response, cached.verses || []),
        cached.verses || []
      );
      const cachedStreamedContent = ensureFallbackBanner(normalizedCachedContent, cachedModelUsed, fallbackUsed, finalFallback);
      setLatencyMetric(latencyMetrics, 'post_normalize_ms', performance.now() - postNormalizeStartedAt);
      const cachedResponse: NormalizedChatResponse = {
        content: cachedStreamedContent,
        modelUsed: cachedModelUsed,
        verses: cached.verses || [],
        metadata: {
          translation: requestedTranslation,
          response: buildStructuredResponsePayload(cachedStreamedContent, cached.verses || [], requestedTranslation),
        },
      };
      logContextUtilizationDiagnostics(cachedResponse.content, cachedResponse.verses, {
        requestId, modelUsed: cachedResponse.modelUsed, cacheHit: true,
      });
      modelUsedForLog = cachedResponse.modelUsed;

      const cachedResult = await streamTextFromContent(cachedResponse.content, [
        { role: 'system', content: cached.prompt },
        ...modelHistory,
        { role: 'user', content: query },
      ] as Array<{ role: string; content: string }>);

      const cachedHeaders: Record<string, string> = {};
      if (fallbackUsed) cachedHeaders['x-model-used'] = cachedModelUsed;
      if (rateLimitWarning) cachedHeaders['x-rate-limit-warning'] = rateLimitWarning;

      const response = cachedResult.toUIMessageStreamResponse({
        headers: Object.keys(cachedHeaders).length > 0 ? cachedHeaders : undefined,
        messageMetadata: ({ part }: { part: { type: string } }) => {
          if (part.type === 'start' || part.type === 'finish') {
            return {
              modelUsed: cachedResponse.modelUsed,
              fallbackUsed,
              finalFallback,
              verses: cachedResponse.verses,
              metadata: cachedResponse.metadata,
              // Lets the UI show active "synthesizing" progress as soon as
              // the stream opens, before the first text deltas arrive.
              ...(part.type === 'start' ? { phase: 'synthesizing' } : {}),
            } as unknown as Record<string, unknown>;
          }
          return undefined;
        },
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
    } else {
      debugLog('In-flight dedup MISS – starting pipeline', inflightKey);
      pipelinePromise = executeUncachedPipeline({
        query, requestedTranslation, modelHistory, historyHash, requestId, aiBinding: env?.AI,
      }).finally(() => {
        if (inflightRequests.get(inflightKey) === pipelinePromise) {
          inflightRequests.delete(inflightKey);
        }
      });
      // Bound memory: evict oldest entry when over capacity + TTL safety net
      // in case a pipeline promise never settles promptly.
      if (inflightRequests.size >= MAX_INFLIGHT_REQUESTS) {
        const oldestKey = inflightRequests.keys().next().value;
        if (oldestKey !== undefined) inflightRequests.delete(oldestKey);
      }
      inflightRequests.set(inflightKey, pipelinePromise);
      const inflightTimer = setTimeout(() => {
        if (inflightRequests.get(inflightKey) === pipelinePromise) {
          inflightRequests.delete(inflightKey);
        }
      }, INFLIGHT_TTL_MS);
      if (typeof inflightTimer.unref === 'function') inflightTimer.unref();
    }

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
      messageMetadata: ({ part }: { part: { type: string } }) => {
        if (part.type === 'start' || part.type === 'finish') {
          return {
            modelUsed: normalizedResponse.modelUsed,
            fallbackUsed,
            finalFallback,
            verses: normalizedResponse.verses,
            metadata: normalizedResponse.metadata,
            // Lets the UI show active "synthesizing" progress as soon as
            // the stream opens, before the first text deltas arrive.
            ...(part.type === 'start' ? { phase: 'synthesizing' } : {}),
          } as unknown as Record<string, unknown>;
        }
        return undefined;
      },
    };

    const fallbackResult = await streamTextFromContent(
      normalizedResponse.content,
      [
        { role: 'system', content: pipelineResult.finalPrompt },
        ...modelHistory,
        { role: 'user', content: query },
      ] as Array<{ role: string; content: string }>,
      pipelineResult.preferredChunks
    );

    const response = fallbackResult.toUIMessageStreamResponse(responseInit);
    statusCode = response.status;
    return response;
  } catch (e: unknown) {
    console.error('API Error:', e);
    const error = e as Error;
    const errorMsg = error?.message?.toLowerCase() || '';
    if (errorMsg.includes('429') || errorMsg.includes('rate limit')) {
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

export async function handleChat(request: Request, env?: WorkerEnv) {
  return POST(request, env);
}
