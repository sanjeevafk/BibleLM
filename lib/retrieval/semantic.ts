import { getCachedEmbedding, setCachedEmbedding } from '../cache';
import { getDbPool } from '../db';
import { classifyAndExpand } from '../query-utils';
import type { RankedVerse } from './types';
import type { WorkersAiBinding } from './reranker';

const EMBEDDING_MODEL = '@cf/baai/bge-large-en-v1.5';
const EMBEDDING_DIMENSIONS = 1024;
const VECTOR_INDEX = 'idx_verse_embeddings';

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

/** Retrieve nearest verses from the Turso BGE vector index. */
export async function searchSemanticCandidates(
  query: string,
  limit: number,
  aiBinding?: WorkersAiBinding | null
): Promise<RankedVerse[]> {
  const embedding = await embedQuery(query, aiBinding);
  if (!embedding) return [];

  const db = getDbPool();
  if (!db) return [];

  try {
    const result = await db.query<{ verse_id: string }>(
      `SELECT verses.verse_id AS verse_id
       FROM vector_top_k('${VECTOR_INDEX}', vector32($1), $2) AS nearest
       JOIN verse_embeddings AS verses ON verses.rowid = nearest.id`,
      [JSON.stringify(embedding), Math.max(1, Math.floor(limit))]
    );

    return result.rows
      .map((row) => String(row.verse_id || '').trim())
      .filter(Boolean)
      .map((verseId) => ({
        verseId,
        score: 0,
        rankLexical: Number.MAX_SAFE_INTEGER,
      }));
  } catch (error) {
    console.warn('[semantic] Turso vector search failed; keeping lexical results.', error);
    return [];
  }
}
