import fs from 'fs';
import path from 'path';
import type { VerseContext } from './bible-fetch';

let bibleIndexCache: Record<string, VerseContext> | null = null;

/**
 * Loads `data/bible-full-index.json` once per process and shares it across
 * verse-fetch, translations, and the Rust WASM bridge.
 */
export function getSharedBibleIndex(): Record<string, VerseContext> {
  if (bibleIndexCache) return bibleIndexCache;
  try {
    const indexPath = path.join(/* turbopackIgnore: true */ process.cwd(), 'data', 'bible-full-index.json');
    if (typeof fs.existsSync === 'function' && fs.existsSync(indexPath)) {
      const raw = fs.readFileSync(indexPath, 'utf8');
      bibleIndexCache = JSON.parse(raw) as Record<string, VerseContext>;
      return bibleIndexCache;
    }
  } catch {
    // Edge environment or file missing
  }
  bibleIndexCache = {};
  return bibleIndexCache;
}
