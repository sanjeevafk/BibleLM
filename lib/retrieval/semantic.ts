import { getCachedEmbedding, setCachedEmbedding } from '../cache';
import { getDbPool } from '../db';
import { classifyAndExpand } from '../query-utils';
import type { RankedVerse } from './types';
import type { WorkersAiBinding } from './reranker';

const EMBEDDING_MODEL = '@cf/baai/bge-small-en-v1.5';
const EMBEDDING_DIMENSIONS = 384;
const VECTOR_INDEX = 'idx_verse_embeddings';
let warnedAboutVectorIndexFallback = false;

function parseEmbedding(raw: unknown): number[] | null {
  const isNumberArray = (value: unknown): value is number[] =>
    Array.isArray(value) &&
    value.length === EMBEDDING_DIMENSIONS &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item));

  if (isNumberArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return null;

  const data = (raw as { data?: unknown }).data;
  if (isNumberArray(data)) return data;
  if (!Array.isArray(data)) return null;

  const first = data[0];
  if (isNumberArray(first)) return first;
  if (first && typeof first === 'object') {
    const embedding = (first as { embedding?: unknown }).embedding;
    if (isNumberArray(embedding)) return embedding;
  }
  return null;
}

/** Embed a query with the same BGE model used to build the Turso index. */
export async function embedQuery(
  query: string,
  aiBinding?: WorkersAiBinding | null
): Promise<number[] | null> {
  if (!aiBinding || typeof aiBinding.run !== 'function') return null;

  const normalized = classifyAndExpand(query).normalizedQuery.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return null;

  const cacheKey = {
    normalizedQuery: normalized,
    embeddingModel: `${EMBEDDING_MODEL}:${EMBEDDING_DIMENSIONS}`,
  };
  const cachedEmbedding = await getCachedEmbedding(cacheKey);
  if (cachedEmbedding?.length === EMBEDDING_DIMENSIONS && cachedEmbedding.every(Number.isFinite)) {
    return cachedEmbedding;
  }

  try {
    const raw = await aiBinding.run(EMBEDDING_MODEL, { text: normalized });
    const embedding = parseEmbedding(raw);
    if (!embedding) {
      console.warn('[semantic] Workers AI returned an invalid BGE embedding; skipping vector search.');
      return null;
    }

    await setCachedEmbedding(cacheKey, embedding);
    return embedding;
  } catch (error) {
    console.warn('[semantic] Workers AI embedding failed; skipping vector search.', error);
    return null;
  }
}

/** Retrieve nearest verses from Turso, falling back to an exact distance scan. */
export async function searchSemanticCandidates(
  query: string,
  limit: number,
  aiBinding?: WorkersAiBinding | null
): Promise<RankedVerse[]> {
  const embedding = await embedQuery(query, aiBinding);
  if (!embedding) return [];

  const db = getDbPool();
  if (!db) return [];

  const queryVector = JSON.stringify(embedding);
  const candidateLimit = Math.max(1, Math.floor(limit));
  let rows: Array<{ verse_id: string }> = [];

  try {
    const result = await db.query<{ verse_id: string }>(
      `SELECT verses.verse_id AS verse_id
       FROM vector_top_k('${VECTOR_INDEX}', vector32($1), $2) AS nearest
       JOIN verse_embeddings AS verses ON verses.rowid = nearest.id`,
      [queryVector, candidateLimit]
    );
    rows = result.rows;
  } catch (error) {
    console.warn('[semantic] Turso vector index unavailable; using exact distance scan.', error);
  }

  if (rows.length === 0) {
    if (!warnedAboutVectorIndexFallback) {
      warnedAboutVectorIndexFallback = true;
      console.warn('[semantic] Turso vector index returned no candidates; using exact distance scan.');
    }
    try {
      const result = await db.query<{ verse_id: string }>(
        `SELECT verse_id
         FROM verse_embeddings
         ORDER BY vector_distance_cos(embedding, vector32($1)) ASC
         LIMIT $2`,
        [queryVector, candidateLimit]
      );
      rows = result.rows;
    } catch (error) {
      console.warn('[semantic] Turso vector distance scan failed; keeping lexical results.', error);
      return [];
    }
  }

  return rows
    .map((row) => String(row.verse_id || '').trim())
    .filter(Boolean)
    .map((verseId) => ({
      verseId,
      score: 0,
      rankLexical: Number.MAX_SAFE_INTEGER,
    }));
}

// ---------------------------------------------------------------------------
// Semantic topic matching & retrieval confidence gate
// ---------------------------------------------------------------------------

const TOPIC_EMBED_THRESHOLD = 0.35;
const TOPIC_TOKEN_SPLIT_RE = /[^a-z0-9]+/;

type TopicDatasetItem = {
  id: string;
  label: string;
  synonyms: string[];
};

const topicTokensCache = new Map<string, Set<string>>();
type TopicEmbeddingCacheEntry = {
  binding: WorkersAiBinding;
  topicsKey: string;
  promise: Promise<Map<string, number[]> | null>;
};
let topicEmbeddingCache: TopicEmbeddingCacheEntry | null = null;

function tokenizeTopicText(text: string): string[] {
  return text.toLowerCase().split(TOPIC_TOKEN_SPLIT_RE).filter((t) => t.length >= 3);
}

function getTopicTokens(topic: TopicDatasetItem): Set<string> {
  const cacheKey = `${topic.id}\u0000${topic.label}\u0000${topic.synonyms.join('\u0000')}`;
  let cached = topicTokensCache.get(cacheKey);
  if (!cached) {
    cached = new Set(tokenizeTopicText(`${topic.label} ${topic.synonyms.join(' ')}`));
    topicTokensCache.set(cacheKey, cached);
  }
  return cached;
}

function tokenOverlapScore(queryTokens: Set<string>, candidateTokens: Set<string>): number {
  if (queryTokens.size === 0 || candidateTokens.size === 0) return 0;
  let hits = 0;
  for (const token of candidateTokens) {
    if (queryTokens.has(token)) hits += 1;
  }
  return hits / candidateTokens.size;
}

export function clearTopicEmbeddingCache(): void {
  topicEmbeddingCache = null;
  topicTokensCache.clear();
}

/**
 * Detects which topics match the normalised query via lexical overlap first,
 * falling back to Workers AI embedding similarity when lexical overlap is weak.
 */
export async function detectMatchedTopics(
  normalizedQuery: string,
  topics: TopicDatasetItem[],
  aiBinding?: WorkersAiBinding | null
): Promise<Set<string>> {
  if (!topics || topics.length === 0) return new Set();

  const queryTokens = new Set(tokenizeTopicText(normalizedQuery));
  const lexicalMatches: Array<{ id: string; score: number }> = [];
  for (const topic of topics) {
    const score = tokenOverlapScore(queryTokens, getTopicTokens(topic));
    if (score > 0) lexicalMatches.push({ id: topic.id, score });
  }
  lexicalMatches.sort((a, b) => b.score - a.score);

  const strongLexical = lexicalMatches.filter((m) => m.score >= 0.4).slice(0, 3);
  if (strongLexical.length > 0) return new Set(strongLexical.map((m) => m.id));

  const weakLexical = lexicalMatches.slice(0, 3);
  if (weakLexical.length > 0 && weakLexical[0].score >= 0.2) {
    return new Set(weakLexical.map((m) => m.id));
  }

  const queryEmbedding = await embedQuery(normalizedQuery, aiBinding);
  if (!queryEmbedding || !aiBinding) return new Set();

  const topicsKey = topics
    .map((topic) => `${topic.id}\u0000${topic.label}\u0000${topic.synonyms.join('\u0001')}`)
    .join('\u0002');
  if (
    !topicEmbeddingCache ||
    topicEmbeddingCache.binding !== aiBinding ||
    topicEmbeddingCache.topicsKey !== topicsKey
  ) {
    const entry = {
      binding: aiBinding,
      topicsKey,
      promise: Promise.resolve(null),
    } as TopicEmbeddingCacheEntry;
    entry.promise = (async () => {
      try {
        const cache = new Map<string, number[]>();
        const results = await Promise.all(
          topics.map(async (topic) => ({
            id: topic.id,
            embedding: await embedQuery(`${topic.label}. ${topic.synonyms.slice(0, 4).join(', ')}`, aiBinding),
          }))
        );
        for (const { id, embedding } of results) {
          if (embedding && embedding.length > 0) cache.set(id, embedding);
        }
        if (cache.size === 0 && topicEmbeddingCache === entry) topicEmbeddingCache = null;
        return cache;
      } catch (err) {
        if (topicEmbeddingCache === entry) topicEmbeddingCache = null;
        throw err;
      }
    })();
    topicEmbeddingCache = entry;
  }

  const topicEmbeddings = await topicEmbeddingCache.promise;
  if (!topicEmbeddings || topicEmbeddings.size === 0) return new Set();

  const scored: Array<{ id: string; score: number }> = [];
  for (const topic of topics) {
    const embedding = topicEmbeddings.get(topic.id);
    if (!embedding || embedding.length !== queryEmbedding.length) continue;
    let dot = 0;
    for (let i = 0; i < embedding.length; i += 1) dot += queryEmbedding[i] * embedding[i];
    scored.push({ id: topic.id, score: dot });
  }

  return new Set(
    scored
      .filter((entry) => entry.score >= TOPIC_EMBED_THRESHOLD)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((entry) => entry.id)
  );
}

/**
 * Returns true if the average score of the top-K hybrid results
 * falls below the minimum retrieval confidence threshold.
 */
export function isLowRetrievalConfidence(
  hybridResults: Array<{ score?: number }>,
  topK: number,
  minConfidence: number
): boolean {
  if (hybridResults.length === 0) return true;
  const top = hybridResults.slice(0, Math.min(topK, 5));
  if (top.length === 0) return true;
  const avg = top.reduce((sum, row) => sum + (typeof row.score === 'number' ? row.score : 0), 0) / top.length;
  return avg < minConfidence;
}
