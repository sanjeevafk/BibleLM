import { getDbPool } from '../db';
import type { VerseResult } from './types';
import { BM25Engine } from './bm25';

export function sanitizeFts5Query(query: string): string {
  const rawTokens = query
    .replace(/[^\w\s']/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/['"]/g, '').trim())
    .filter((t) => t.length > 0);

  if (rawTokens.length === 0) return '';

  // Filter conversational query fluff (e.g. 'who', 'what', 'does')
  const contentTokens = rawTokens.filter(
    (t) => !BM25Engine.CONVERSATIONAL_STOP_WORDS.has(t.toLowerCase())
  );
  const tokens = contentTokens.length > 0 ? contentTokens : rawTokens;

  // Use OR to match any key content terms, quoting each to prevent FTS5 operator collisions
  return tokens.map((token) => `"${token}"`).join(' OR ');
}

/**
 * Executes a full-text search directly inside Turso using SQLite's native FTS5 engine.
 * Computes BM25 rankings remotely on the database, consuming ~0 ms of Cloudflare Worker CPU.
 */
export async function searchTursoFts(query: string, topK: number): Promise<VerseResult[] | null> {
  const pool = getDbPool();
  if (!pool) return null;

  const ftsQuery = sanitizeFts5Query(query);
  if (!ftsQuery) return null;

  try {
    // In SQLite FTS5, bm25() returns negative numbers where more negative = more relevant.
    // -bm25() converts to a positive relevance score.
    const res = await pool.query<{ id: string; score: number }>(
      `SELECT id, -bm25(verses_fts) as score
       FROM verses_fts
       WHERE verses_fts MATCH ?
       ORDER BY bm25(verses_fts) ASC
       LIMIT ?`,
      [ftsQuery, topK]
    );

    if (res.rows && res.rows.length > 0) {
      return res.rows.map((row) => ({
        verseId: row.id,
        score: Number(row.score),
      }));
    }
  } catch (err) {
    console.warn('[fts] Turso FTS5 search failed; falling back to local BM25:', err);
  }

  return null;
}
