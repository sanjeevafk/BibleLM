import { retrieveContextForQuery } from '../../lib/retrieval';
import { generateWithFallback } from '../../lib/llm-fallback';
import { rustScrubCitations as scrubInvalidCitations } from '../../lib/rust-bridge';
import { normalizeResponseContent, formatDirectScriptureResponse } from '../lib/response-normalizer';
import { buildRetrievalPrompt, appendConversationHistory } from '../lib/prompt-builder';
import { parseChatRequest } from '../lib/validation';
import { classifyAndRewriteQuery } from '../lib/query-classifier';
import { classifyAndExpand } from '../../lib/query-utils';
import { createHash, timingSafeEqual } from 'crypto';
import { inMemoryRateLimit } from '../../lib/rate-limit-memory';
import { getRateLimitKey } from '../lib/ip-utils';
import type { RateLimitBinding, WorkerEnv } from '../types';

const EVAL_RATE_LIMIT_WINDOW_SECONDS = 60;
const EVAL_RATE_LIMIT_MAX_REQUESTS = 30;

function secretsMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    const dummy = createHash('sha256').update(provided).digest();
    const expectedHash = createHash('sha256').update(expected).digest();
    return timingSafeEqual(dummy, expectedHash) && false;
  }
  return timingSafeEqual(a, b);
}

async function checkEvalRateLimit(
  req: Request,
  binding?: RateLimitBinding
): Promise<boolean> {
  const key = `eval:${getRateLimitKey(req)}`;
  if (binding) {
    try {
      return (await binding.limit({ key })).success;
    } catch (error) {
      console.warn('[evaluate] Native rate-limit binding failed; falling back to memory.', error);
    }
  }
  const result = inMemoryRateLimit(key, EVAL_RATE_LIMIT_MAX_REQUESTS, EVAL_RATE_LIMIT_WINDOW_SECONDS * 1000);
  return result.allowed;
}

export async function handleEvaluate(req: Request, env?: WorkerEnv) {
  const evalSecret = env?.EVAL_SECRET || process.env.EVAL_SECRET;
  const isProd = process.env.NODE_ENV === 'production';

  if (!evalSecret) {
    if (isProd) {
      return Response.json({ error: 'Evaluation endpoint disabled' }, {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    console.warn('[evaluate] EVAL_SECRET empty — open endpoint (dev only)');
  } else {
    const provided = req.headers.get('x-eval-secret') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!provided || !secretsMatch(provided, evalSecret)) {
      return Response.json({ error: 'Unauthorized' }, {
        status: 401,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
  }

  if (!(await checkEvalRateLimit(req, env?.EVALUATE_RATE_LIMIT))) {
    return Response.json({ error: 'Rate limit exceeded (30 req/min). Try again in 60s.' }, {
      status: 429,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const parsed = parseChatRequest(body, req);
    if (!parsed.ok) {
      if (parsed.error.type === 'too_large') {
        return Response.json({ error: 'Request too large', detail: parsed.error.detail }, {
          status: 413,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
      return Response.json({ error: 'Invalid request body' }, { status: 400 });
    }

    const { query, requestedTranslation, modelHistory } = parsed.value;

    let verses: Awaited<ReturnType<typeof retrieveContextForQuery>> = [];
    let allowGeneralKnowledge = false;
    const hasHistory = modelHistory && modelHistory.length > 0;

    if (!hasHistory) {
      verses = await retrieveContextForQuery(query, requestedTranslation, undefined, {
        requestId: crypto.randomUUID(),
      }, { aiBinding: env?.AI });
    } else {
      const classification = await classifyAndRewriteQuery(query, modelHistory).catch(() => ({
        category: 'BIBLICAL' as const,
        searchQuery: query,
      }));

      if (classification.category === 'CONVERSATIONAL' || classification.category === 'OFF_TOPIC') {
        verses = [];
        allowGeneralKnowledge = true;
      } else {
        const targetQuery = classification.searchQuery?.trim() || query;
        verses = await retrieveContextForQuery(targetQuery, requestedTranslation, undefined, {
          requestId: crypto.randomUUID(),
        }, { aiBinding: env?.AI });
      }
    }

    const { intent } = classifyAndExpand(query);
    const { finalPrompt, includedVerses } = buildRetrievalPrompt(query, verses, requestedTranslation, {
      allowGeneralKnowledge,
    });
    const isDirectReference = !hasHistory && intent === 'DIRECT_REFERENCE' && includedVerses.length > 0;

    let answer: string;
    let modelUsed: string;

    if (isDirectReference) {
      modelUsed = 'scripture-engine:instant';
      const rawContent = formatDirectScriptureResponse(includedVerses, requestedTranslation);
      answer = scrubInvalidCitations(
        normalizeResponseContent(rawContent, includedVerses),
        includedVerses
      );
    } else {
      const prompt = appendConversationHistory(finalPrompt, modelHistory);

      const generation = await generateWithFallback(prompt, {
        maxTokens: 900,
        temperature: 0.1,
        aiBinding: env?.AI,
      });

      answer = scrubInvalidCitations(
        normalizeResponseContent(generation.content, includedVerses),
        includedVerses
      );
      modelUsed = generation.modelUsed ?? 'unknown';
    }

    const contexts: string[] = includedVerses.map((v) => {
      const lines = [`Reference: ${v.reference}`, `Text (${v.translation || requestedTranslation}): ${v.text}`];
      return lines.join('\n');
    });

    return Response.json({
      answer,
      contexts,
      verses: includedVerses.map((v) => ({
        reference: v.reference,
        text: v.text,
        translation: v.translation || requestedTranslation,
        isCrossReference: v.isCrossReference ?? false,
      })),
      model: modelUsed,
      translation: requestedTranslation,
    }, { status: 200 });
  } catch (e: unknown) {
    console.error('[/api/evaluate] Error:', e);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
