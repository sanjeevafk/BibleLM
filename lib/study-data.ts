/**
 * study-data — unified client-side static-asset loader and chapter assembler for
 * the Side-by-Side Study Pane.
 *
 * Static assets served from `/data/` (`public/data/` in dev, ASSETS in production):
 *   /data/translations-index.json
 *   /data/translations/<book-file>.json   -> { "<chapter>": { "<verse>": text } }
 *   /data/interlinear/<BOOK>-<chapter>.json -> { verses: { "25": [{ w, s, m?, tr?, g? }] } }
 *   /data/strongs-dict.json               -> { "G4541": {...} } (lazy, one-time)
 */

import rawPericopes from '@/data/pericopes.json';
import {
  verseCount as canonVerseCount,
  type LexicalToken,
  type Pericope,
  type StrongsEntry,
} from './canon';

export type { LexicalToken, Pericope, StrongsEntry };

export type StudyVerse = {
  verse: number;
  primary: string | null;
  secondary: string | null;
  interlinear: LexicalToken[];
};

export type StudyChapter = {
  book: string;
  chapter: number;
  primary: string;
  secondary: string;
  verseCount: number;
  verses: StudyVerse[];
  pericopes: Pericope[];
};

export type FetchLike = (
  url: string
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

let fetchImpl: FetchLike = (url) =>
  fetch(url).then((res) => ({
    ok: res.ok,
    status: res.status,
    json: () => res.json() as Promise<unknown>,
  }));

/** Overrides the fetch implementation (unit tests). */
export function setStudyFetchImpl(impl: FetchLike | null): void {
  fetchImpl =
    impl ??
    ((url) =>
      fetch(url).then((res) => ({
        ok: res.ok,
        status: res.status,
        json: () => res.json() as Promise<unknown>,
      })));
}

type TranslationBook = Record<string, Record<string, string>>;
type CompactChapterFile = {
  verses?: Record<string, Array<{ w: string; s: string; m?: string; tr?: string; g?: string }>>;
};

const indexCache: { translations?: Record<string, Record<string, string>> } = {};
let indexInFlight: Promise<Record<string, Record<string, string>>> | null = null;
const bookCache = new Map<string, TranslationBook>();
const bookInFlight = new Map<string, Promise<TranslationBook | null>>();
const interlinearCache = new Map<string, Record<string, LexicalToken[]>>();
const interlinearInFlight = new Map<string, Promise<Record<string, LexicalToken[]>>>();
let strongsCache: Record<string, StrongsEntry> | null = null;
let strongsInFlight: Promise<unknown> | null = null;
const chapterCache = new Map<string, Promise<StudyChapter | null>>();
const strongsDetailCache = new Map<string, Promise<StrongsEntry | null>>();

export function clearStudyDataCache(): void {
  delete indexCache.translations;
  indexInFlight = null;
  bookCache.clear();
  bookInFlight.clear();
  interlinearCache.clear();
  interlinearInFlight.clear();
  strongsCache = null;
  strongsInFlight = null;
  chapterCache.clear();
  strongsDetailCache.clear();
}

export const clearStudyCache = clearStudyDataCache;

async function fetchJsonOrNull<T>(url: string): Promise<T | null> {
  try {
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function getTranslationsIndex(): Promise<Record<string, Record<string, string>>> {
  if (indexCache.translations) return indexCache.translations;
  if (!indexInFlight) {
    indexInFlight = fetchJsonOrNull<Record<string, Record<string, string>>>(
      '/data/translations-index.json'
    )
      .then((index) => {
        if (index) {
          indexCache.translations = index;
        }
        return index ?? {};
      })
      .finally(() => {
        indexInFlight = null;
      });
  }
  return indexInFlight;
}

async function getTranslationBook(translation: string, book: string): Promise<TranslationBook | null> {
  const normTranslation = translation.trim().toUpperCase();
  const upperBook = book.toUpperCase();
  const key = `${normTranslation}:${upperBook}`;
  const cached = bookCache.get(key);
  if (cached) return cached;
  const pending = bookInFlight.get(key);
  if (pending) return pending;

  const loader = (async () => {
    const index = await getTranslationsIndex();
    const file = index[normTranslation]?.[upperBook];
    if (!file || file.includes('..')) return null;
    const data = await fetchJsonOrNull<TranslationBook>(
      `/data/translations/${encodeURIComponent(file)}`
    );
    if (data) bookCache.set(key, data);
    return data;
  })().finally(() => {
    bookInFlight.delete(key);
  });

  bookInFlight.set(key, loader);
  return loader;
}

/** Chapter texts for one translation; null when unavailable. */
export async function getChapterTexts(
  translation: string,
  book: string,
  chapter: number
): Promise<{ texts: Record<string, string>; count: number } | null> {
  const data = await getTranslationBook(translation, book);
  const chapterData = data?.[String(chapter)];
  if (!chapterData || Object.keys(chapterData).length === 0) return null;
  const numbers = Object.keys(chapterData).map(Number).filter(Number.isFinite);
  return { texts: chapterData, count: numbers.length > 0 ? Math.max(...numbers) : 0 };
}

/** Interlinear tokens for a chapter, keyed by verse number. Empty when unavailable. */
export async function getInterlinearChapter(
  book: string,
  chapter: number
): Promise<Record<string, LexicalToken[]>> {
  const key = `${book.toUpperCase()}-${chapter}`;
  const cached = interlinearCache.get(key);
  if (cached) return cached;
  const pending = interlinearInFlight.get(key);
  if (pending) return pending;

  const loader = (async () => {
    const file = await fetchJsonOrNull<CompactChapterFile>(
      `/data/interlinear/${encodeURIComponent(key)}.json`
    );
    const result: Record<string, LexicalToken[]> = {};
    for (const [verse, tokens] of Object.entries(file?.verses ?? {})) {
      if (!Array.isArray(tokens)) continue;
      const mapped: LexicalToken[] = [];
      for (const token of tokens) {
        if (!token?.w || !token?.s) continue;
        const out: LexicalToken = { word: token.w, strongs: token.s };
        if (token.tr) out.transliteration = token.tr;
        if (token.g) out.gloss = token.g;
        if (token.m) out.morph = token.m;
        mapped.push(out);
      }
      if (mapped.length > 0) result[verse] = mapped;
    }
    if (file) interlinearCache.set(key, result);
    return result;
  })().finally(() => {
    interlinearInFlight.delete(key);
  });

  interlinearInFlight.set(key, loader);
  return loader;
}

/** Strong's dictionary entry; null when unknown. Dictionary loads once, lazily. */
export async function getStrongsEntry(id: string): Promise<StrongsEntry | null> {
  const normalized = id.trim().toUpperCase();
  if (!/^[HG]\d{1,5}$/.test(normalized)) return null;
  if (!strongsCache) {
    if (!strongsInFlight) {
      strongsInFlight = (async () => {
        const fetched = await fetchJsonOrNull<Record<string, StrongsEntry>>('/data/strongs-dict.json');
        if (fetched) strongsCache = fetched;
      })().finally(() => {
        strongsInFlight = null;
      });
    }
    await strongsInFlight;
  }
  return strongsCache?.[normalized] ?? null;
}

const allPericopes = ((Array.isArray(rawPericopes) ? rawPericopes : []) as Pericope[])
  .slice()
  .sort((a, b) => a.startVerse - b.startVerse);

const pericopesByBook = new Map<string, Pericope[]>();
const pericopesByChapter = new Map<string, Pericope[]>();
for (const p of allPericopes) {
  const bookKey = p.book.toUpperCase();
  const byBook = pericopesByBook.get(bookKey) ?? [];
  byBook.push(p);
  pericopesByBook.set(bookKey, byBook);

  const chKey = `${bookKey}:${p.chapter}`;
  const byChapter = pericopesByChapter.get(chKey) ?? [];
  byChapter.push(p);
  pericopesByChapter.set(chKey, byChapter);
}

/** Pericopes bundled with the client (16KB) — O(1) indexed by book/chapter. */
export function getPericopes(book?: string, chapter?: number): Pericope[] {
  if (book && chapter !== undefined) {
    return pericopesByChapter.get(`${book.toUpperCase()}:${chapter}`) ?? [];
  }
  if (book) {
    return pericopesByBook.get(book.toUpperCase()) ?? [];
  }
  if (chapter !== undefined) {
    return allPericopes.filter((p) => p.chapter === chapter);
  }
  return allPericopes;
}

async function assembleChapter(
  book: string,
  chapter: number,
  primary: string,
  secondary: string
): Promise<StudyChapter | null> {
  const upperBook = book.toUpperCase();
  const [primaryData, secondaryData, interlinear] = await Promise.all([
    getChapterTexts(primary, upperBook, chapter),
    secondary.toUpperCase() === primary.toUpperCase()
      ? Promise.resolve(null)
      : getChapterTexts(secondary, upperBook, chapter),
    getInterlinearChapter(upperBook, chapter),
  ]);

  const dataCount = Math.max(primaryData?.count ?? 0, secondaryData?.count ?? 0);
  if (dataCount === 0) return null;
  const canonical = canonVerseCount(upperBook, chapter);
  const total = canonical > 0 ? canonical : dataCount;

  const verses: StudyVerse[] = Array.from({ length: total }, (_, i) => {
    const verse = i + 1;
    const key = String(verse);
    return {
      verse,
      primary: primaryData?.texts[key] ?? null,
      secondary:
        secondary.toUpperCase() === primary.toUpperCase()
          ? (primaryData?.texts[key] ?? null)
          : (secondaryData?.texts[key] ?? null),
      interlinear: interlinear[key] ?? [],
    };
  });

  return {
    book: upperBook,
    chapter,
    primary: primary.toUpperCase(),
    secondary: secondary.toUpperCase(),
    verseCount: total,
    verses,
    pericopes: getPericopes(upperBook, chapter),
  };
}

/** Fetches a full chapter (primary + secondary + interlinear + pericopes). */
export function fetchStudyChapter(
  book: string,
  chapter: number,
  primary = 'BSB',
  secondary = 'KJV'
): Promise<StudyChapter | null> {
  const key = `${book.toUpperCase()}:${chapter}:${primary.toUpperCase()}:${secondary.toUpperCase()}`;
  const cached = chapterCache.get(key);
  if (cached) return cached;
  const loader = assembleChapter(book, chapter, primary, secondary).catch(() => null);
  chapterCache.set(key, loader);
  loader.then((result) => {
    if (!result) chapterCache.delete(key);
  });
  return loader;
}

/** Fetches the Strong's dictionary entry for a token tooltip. */
export function fetchStrongsDetail(id: string): Promise<StrongsEntry | null> {
  const normalized = id.trim().toUpperCase();
  if (!normalized) return Promise.resolve(null);
  const cached = strongsDetailCache.get(normalized);
  if (cached) return cached;
  const loader = getStrongsEntry(normalized)
    .then((entry) => (entry ? { id: normalized, ...entry } : null))
    .catch(() => null);
  strongsDetailCache.set(normalized, loader);
  loader.then((result) => {
    if (!result) strongsDetailCache.delete(normalized);
  });
  return loader;
}

/** Prefetches neighbouring chapters during idle time. */
export function prefetchAdjacentChapters(
  book: string,
  chapter: number,
  primary: string,
  secondary: string,
  maxChapter: number
): void {
  if (typeof window === 'undefined') return;
  const schedule = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 800));
  schedule(() => {
    if (chapter > 1) void fetchStudyChapter(book, chapter - 1, primary, secondary);
    if (chapter < maxChapter) void fetchStudyChapter(book, chapter + 1, primary, secondary);
  });
}
