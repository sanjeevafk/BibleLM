/**
 * study-utils — pure, environment-agnostic helpers for the Side-by-Side
 * Study Pane. No I/O here so these functions stay unit-testable under node.
 */

import {
  chapterCount,
  isKnownBook,
  isOldTestament,
  normalizeBookCode as normalizeBookToken,
  verseCount,
  type Pericope,
} from './canon';

export { chapterCount, isKnownBook, isOldTestament, verseCount };

export type StudyVerseRef = {
  book: string;
  chapter: number;
  verse: number;
  endVerse?: number;
};

/**
 * Parses flexible study references:
 *  - "LUK.10.25", "LUK 10:25", "Luke 10:25", "LUK 10:25-37"
 * Returns null when the reference cannot be understood.
 */
export function parseStudyRef(input: string): StudyVerseRef | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Dotted form: BOOK.CHAPTER.VERSE[-END]
  const dotted = trimmed.match(/^([A-Za-z0-9]+)\.(\d+)\.(\d+)(?:\s*[-–]\s*(\d+))?$/);
  if (dotted) {
    const book = normalizeBookToken(dotted[1]);
    if (!book) return null;
    const chapter = Number.parseInt(dotted[2], 10);
    const verse = Number.parseInt(dotted[3], 10);
    const endVerse = dotted[4] ? Number.parseInt(dotted[4], 10) : undefined;
    if (!Number.isFinite(chapter) || !Number.isFinite(verse) || chapter < 1 || verse < 1) return null;
    if (endVerse !== undefined && (!Number.isFinite(endVerse) || endVerse < verse)) return null;
    return { book, chapter, verse, endVerse };
  }

  // Spaced form: BOOK CHAPTER:VERSE[-END]
  const spaced = trimmed.match(/^(.+?)\s+(\d+)\s*:\s*(\d+)(?:\s*[-–]\s*(\d+))?$/);
  if (spaced) {
    const book = normalizeBookToken(spaced[1]);
    if (!book) return null;
    const chapter = Number.parseInt(spaced[2], 10);
    const verse = Number.parseInt(spaced[3], 10);
    const endVerse = spaced[4] ? Number.parseInt(spaced[4], 10) : undefined;
    if (!Number.isFinite(chapter) || !Number.isFinite(verse) || chapter < 1 || verse < 1) return null;
    if (endVerse !== undefined && (!Number.isFinite(endVerse) || endVerse < verse)) return null;
    return { book, chapter, verse, endVerse };
  }

  return null;
}

/** Parses a "BOOK chapter" pair such as "LUK 10" or "LUK.10". */
export function parseChapterRef(input: string): { book: string; chapter: number } | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const dotted = trimmed.match(/^([A-Za-z0-9]+)\.(\d+)$/);
  const spaced = trimmed.match(/^(.+?)\s+(\d+)$/);
  const match = dotted || spaced;
  if (!match) return null;
  const book = normalizeBookToken(match[1]);
  if (!book) return null;
  const chapter = Number.parseInt(match[2], 10);
  if (!Number.isFinite(chapter) || chapter < 1) return null;
  return { book, chapter };
}

/** Canonical deep-link form: "LUK.10.25". */
export function toStudyParam(ref: StudyVerseRef): string {
  return `${ref.book}.${ref.chapter}.${ref.verse}`;
}

/** Canonical display form: "LUK 10:25-37". */
export function toDisplayRef(ref: StudyVerseRef): string {
  const base = `${ref.book} ${ref.chapter}:${ref.verse}`;
  return ref.endVerse && ref.endVerse !== ref.verse ? `${base}-${ref.endVerse}` : base;
}

/** All pericopes belonging to a chapter, ordered by start verse. */
export function pericopesForChapter<T extends Pericope>(
  pericopes: T[],
  book: string,
  chapter: number
): T[] {
  const upper = book.toUpperCase();
  return pericopes
    .filter((p) => p.book.toUpperCase() === upper && p.chapter === chapter)
    .sort((a, b) => a.startVerse - b.startVerse);
}

/** Finds the pericope containing a verse, or null. */
export function findActivePericope<T extends Pericope>(
  pericopes: T[],
  verse: number
): T | null {
  for (const p of pericopes) {
    if (verse >= p.startVerse && verse <= p.endVerse) return p;
  }
  return null;
}

export type PericopeSegment<T extends Pericope = Pericope> = {
  pericope: T | null;
  title: string;
  startVerse: number;
  endVerse: number;
  /** Proportional width in percent of the whole chapter. */
  widthPct: number;
};

/**
 * Builds proportional story-map segments for a chapter. Gaps between
 * pericopes become unlabeled segments so widths always sum to ~100%.
 */
export function buildPericopeSegments<T extends Pericope>(
  pericopes: T[],
  totalVerses: number
): PericopeSegment<T>[] {
  if (!Number.isFinite(totalVerses) || totalVerses <= 0) return [];
  const ordered = [...pericopes].sort((a, b) => a.startVerse - b.startVerse);
  const segments: PericopeSegment<T>[] = [];
  let cursor = 1;

  const pushGap = (start: number, end: number) => {
    if (end < start) return;
    segments.push({
      pericope: null,
      title: `v${start}–${end}`,
      startVerse: start,
      endVerse: end,
      widthPct: ((end - start + 1) / totalVerses) * 100,
    });
  };

  for (const p of ordered) {
    const rawStart = Math.max(1, Math.min(p.startVerse, totalVerses));
    const end = Math.max(rawStart, Math.min(p.endVerse, totalVerses));
    if (end < cursor) continue; // Fully contained inside an earlier pericope
    const start = Math.max(rawStart, cursor);
    if (start > cursor) pushGap(cursor, Math.min(start - 1, totalVerses));
    segments.push({
      pericope: p,
      title: p.title,
      startVerse: start,
      endVerse: end,
      widthPct: ((end - start + 1) / totalVerses) * 100,
    });
    cursor = Math.max(cursor, end + 1);
  }
  if (cursor <= totalVerses) pushGap(cursor, totalVerses);
  if (segments.length === 0) pushGap(1, totalVerses);
  return segments;
}

/** True when a verse falls inside the focused range (citation or pericope). */
export function isVerseInFocus(
  verse: number,
  focus: { verse: number; endVerse?: number } | null | undefined
): boolean {
  if (!focus) return false;
  const end = focus.endVerse ?? focus.verse;
  return verse >= focus.verse && verse <= end;
}
