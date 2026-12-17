import crypto from 'crypto';
import type { VerseContext } from './bible-fetch';
import { extractDirectReferences } from './retrieval/verse-fetch';

const DEFAULT_RESPONSE_CACHE_TTL_SECONDS = 259200; // 72 hours
const DEFAULT_RETRIEVAL_CACHE_TTL_SECONDS = 3600; // 1 hour
const DEFAULT_EMBEDDING_CACHE_TTL_SECONDS = 86400; // 24 hours
const DEFAULT_CLASSIFICATION_CACHE_TTL_SECONDS = 3600; // 1 hour
const CACHE_KEY_ORIGIN = 'https://biblelm-cache.invalid';

function parseCacheTtl(envValue: string | undefined, fallbackSeconds: number): number {
  const parsed = Number.parseInt(envValue || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackSeconds;
}

function getResponseCacheTtlSeconds(): number {
  return parseCacheTtl(process.env.RESPONSE_CACHE_TTL, DEFAULT_RESPONSE_CACHE_TTL_SECONDS);
}

function getRetrievalCacheTtlSeconds(): number {
  return parseCacheTtl(process.env.RETRIEVAL_CACHE_TTL, DEFAULT_RETRIEVAL_CACHE_TTL_SECONDS);
}

function getEmbeddingCacheTtlSeconds(): number {
  return parseCacheTtl(process.env.EMBEDDING_CACHE_TTL, DEFAULT_EMBEDDING_CACHE_TTL_SECONDS);
}

export const RESPONSE_CACHE_TTL_SECONDS = getResponseCacheTtlSeconds();
export const RETRIEVAL_CACHE_TTL_SECONDS = getRetrievalCacheTtlSeconds();
export const EMBEDDING_CACHE_TTL_SECONDS = getEmbeddingCacheTtlSeconds();

export type CachedChatResponse = {
  verses: VerseContext[];
  response: string;
  modelUsed?: string;
  context?: string;
  prompt?: string;
};

type EmbeddingCacheKeyInput = {
  normalizedQuery: string;
  embeddingModel: string;
};

type CacheKeyInput = {
  query: string;
  translation: string;
  model: string;
  historyHash?: string;
};

type RetrievalContextCacheKeyInput = {
  query: string;
  translation: string;
  version: string;
};

const MAX_CACHE_KEY_QUERY_CHARS = 200;

const NORMALIZE_WHITESPACE_RE = /\s+/g;
const REF_SPACING_COLON_RE = /\b([a-z]+)\s*(\d+)\s*:\s*(\d+)\b/gi;
const REF_SPACING_SPACE_RE = /\b([a-z]+)\s*(\d+)\s+(\d+)\b/gi;
const EXPLICIT_VERSE_REF_RE = /\d+\s*:\s*\d+|\b(?:[1-3]\s*)?[a-z]+\s+\d+\s+\d+\b/i;
const EXPLANATION_CUE_RE = /\b(?:mean|means|meaning|explain|explains|understand|context|why|how|interpret|significance)\b/i;
const PURE_REF_QUERY_RE =
  /^(?:(?:read|show me|look up|give me|tell me|verse)\s+)?(?:[1-3]\s*)?[a-z]+(?:\s+of\s+[a-z]+)?\s+\d+(?::\d+|\s+\d+)$/i;

function normalizeCacheQuery(query: string): { full: string; normalized: string; hash: string } {
  let cleaned = query.trim().replace(NORMALIZE_WHITESPACE_RE, ' ').toLowerCase();

  if (cleaned.length <= 80 && !EXPLANATION_CUE_RE.test(cleaned) && EXPLICIT_VERSE_REF_RE.test(cleaned)) {
    const formattedRefSpacing = cleaned
      .replace(REF_SPACING_COLON_RE, '$1 $2:$3')
      .replace(REF_SPACING_SPACE_RE, '$1 $2:$3');
    const directRefs = extractDirectReferences(formattedRefSpacing);
    if (directRefs.length === 1 && !directRefs[0].endVerse) {
      const isPureRefQuery =
        PURE_REF_QUERY_RE.test(cleaned) &&
        cleaned.length <= 50;
      if (isPureRefQuery) {
        cleaned = `canon:${directRefs[0].book.toUpperCase()} ${directRefs[0].chapter}:${directRefs[0].verse}`;
      }
    }
  }

  const normalized = cleaned.slice(0, MAX_CACHE_KEY_QUERY_CHARS);
  const hash = crypto.createHash('sha256').update(cleaned).digest('hex').slice(0, 16);
  return { full: cleaned, normalized, hash };
}

function buildCacheKey({ query, translation, model, historyHash }: CacheKeyInput): string {
  const { full } = normalizeCacheQuery(query);
  const normalizedTranslation = (translation || 'BSB').trim().toUpperCase();
  const normalizedModel = (model || '').trim().toLowerCase();
  const input = `${full}\u0000${normalizedTranslation}\u0000${normalizedModel}${historyHash ? `\u0000${historyHash}` : ''}`;
  return crypto.createHash('sha256').update(input).digest('hex');
}

function buildRetrievalContextCacheKey({
  query,
  translation,
  version,
}: RetrievalContextCacheKeyInput): string {
  const { normalized, hash } = normalizeCacheQuery(query);
  return `context:${version}:${translation}:${normalized}:${hash}`;
}

function buildEmbeddingCacheKey({ normalizedQuery, embeddingModel }: EmbeddingCacheKeyInput): string {
  const { normalized, hash } = normalizeCacheQuery(normalizedQuery);
  return `embed:${normalized}:${embeddingModel}:${hash}`;
}

export { buildCacheKey, buildRetrievalContextCacheKey, buildEmbeddingCacheKey };

function getWorkerCache(): Cache | null {
  if (typeof globalThis.caches === 'undefined') return null;
  const cacheStorage = globalThis.caches as CacheStorage & { default?: Cache };
  return cacheStorage.default ?? null;
}

const CACHE_URL_PREFIX = `${CACHE_KEY_ORIGIN}/__worker-cache?key=`;

type L1CacheEntry<T = unknown> = {
  value: T;
  expiresAt: number;
};

const L1_MAX_ENTRIES = 300;
const l1MemoryCache = new Map<string, L1CacheEntry>();

export function clearL1Cache(): void {
  l1MemoryCache.clear();
}

function getL1CacheValue<T>(key: string): T | null {
  const entry = l1MemoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    l1MemoryCache.delete(key);
    return null;
  }
  // Re-insert to refresh LRU order
  l1MemoryCache.delete(key);
  l1MemoryCache.set(key, entry);
  return entry.value as T;
}

function setL1CacheValue<T>(key: string, value: T, ttlSeconds: number): void {
  if (l1MemoryCache.has(key)) {
    l1MemoryCache.delete(key);
  } else if (l1MemoryCache.size >= L1_MAX_ENTRIES) {
    const oldestKey = l1MemoryCache.keys().next().value;
    if (oldestKey !== undefined) {
      l1MemoryCache.delete(oldestKey);
    }
  }
  l1MemoryCache.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

function createSyntheticCacheKey(key: string): Request {
  return new Request(CACHE_URL_PREFIX + encodeURIComponent(key));
}

async function readCacheValue<T>(key: string, label: string, fallbackTtlSeconds: number): Promise<T | null> {
  const l1Hit = getL1CacheValue<T>(key);
  if (l1Hit !== null) return l1Hit;

  const cache = getWorkerCache();
  if (!cache) return null;

  try {
    const response = await cache.match(createSyntheticCacheKey(key));
    if (!response) return null;
    const value = (await response.json()) as T;
    setL1CacheValue(key, value, fallbackTtlSeconds);
    return value;
  } catch (error) {
    console.warn(`[cache] ${label} read failed; continuing without cache.`, error);
    return null;
  }
}

async function writeCacheValue<T>(
  key: string,
  value: T,
  ttlSeconds: number,
  label: string
): Promise<void> {
  setL1CacheValue(key, value, ttlSeconds);

  const cache = getWorkerCache();
  if (!cache) return;

  try {
    const response = new Response(JSON.stringify(value), {
      headers: {
        'Cache-Control': `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}`,
        'Content-Type': 'application/json',
      },
    });
    await cache.put(createSyntheticCacheKey(key), response);
  } catch (error) {
    console.warn(`[cache] ${label} write failed; continuing without cache.`, error);
  }
}

export async function getCachedResponse(input: CacheKeyInput): Promise<CachedChatResponse | null> {
  return readCacheValue<CachedChatResponse>(buildCacheKey(input), 'response', getResponseCacheTtlSeconds());
}

export async function setCachedResponse(
  input: CacheKeyInput,
  value: CachedChatResponse
): Promise<void> {
  await writeCacheValue(buildCacheKey(input), value, getResponseCacheTtlSeconds(), 'response');
}

export async function getCachedRetrievalContext(
  input: RetrievalContextCacheKeyInput
): Promise<VerseContext[] | null> {
  return readCacheValue<VerseContext[]>(
    buildRetrievalContextCacheKey(input),
    'retrieval context',
    getRetrievalCacheTtlSeconds()
  );
}

export async function setCachedRetrievalContext(
  input: RetrievalContextCacheKeyInput,
  value: VerseContext[]
): Promise<void> {
  await writeCacheValue(
    buildRetrievalContextCacheKey(input),
    value,
    getRetrievalCacheTtlSeconds(),
    'retrieval context'
  );
}

export async function getCachedEmbedding(input: EmbeddingCacheKeyInput): Promise<number[] | null> {
  return readCacheValue<number[]>(
    buildEmbeddingCacheKey(input),
    'embedding',
    getEmbeddingCacheTtlSeconds()
  );
}

export async function setCachedEmbedding(
  input: EmbeddingCacheKeyInput,
  embedding: number[]
): Promise<void> {
  await writeCacheValue(
    buildEmbeddingCacheKey(input),
    embedding,
    getEmbeddingCacheTtlSeconds(),
    'embedding'
  );
}

export type CachedQueryClassification = {
  category: 'CONVERSATIONAL' | 'OFF_TOPIC' | 'BIBLICAL';
  searchQuery: string;
};

type ClassificationCacheKeyInput = {
  query: string;
  historyDigest: string;
};

function buildClassificationCacheKey({ query, historyDigest }: ClassificationCacheKeyInput): string {
  const normalizedQuery = query.trim().replace(NORMALIZE_WHITESPACE_RE, ' ').toLowerCase();
  const digest = crypto
    .createHash('sha256')
    .update(`${normalizedQuery}\u0000${historyDigest}`)
    .digest('hex')
    .slice(0, 24);
  return `classify:${digest}`;
}

export async function getCachedQueryClassification(
  input: ClassificationCacheKeyInput
): Promise<CachedQueryClassification | null> {
  return readCacheValue<CachedQueryClassification>(
    buildClassificationCacheKey(input),
    'query classification',
    DEFAULT_CLASSIFICATION_CACHE_TTL_SECONDS
  );
}

export async function setCachedQueryClassification(
  input: ClassificationCacheKeyInput,
  value: CachedQueryClassification
): Promise<void> {
  await writeCacheValue(
    buildClassificationCacheKey(input),
    value,
    DEFAULT_CLASSIFICATION_CACHE_TTL_SECONDS,
    'query classification'
  );
}
