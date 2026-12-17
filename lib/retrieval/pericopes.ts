import rawPericopes from '../../data/pericopes.json';

export interface PericopeItem {
  id: string;
  title: string;
  book: string;
  chapter: number;
  startVerse: number;
  endVerse: number;
  reference: string;
  aliases: string[];
  category: 'parable' | 'discourse' | 'narrative' | 'prophecy' | 'hymn' | 'law' | 'epistle';
}

const pericopesList: PericopeItem[] = Array.isArray(rawPericopes)
  ? (rawPericopes as PericopeItem[])
  : ((rawPericopes as any)?.default ?? []);

const NON_ALNUM_SPACE_RE = /[^a-z0-9\s]/g;
const WS_COLLAPSE_RE = /\s+/g;

/**
 * Normalizes query string for matching against pericope titles and aliases.
 */
function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(NON_ALNUM_SPACE_RE, ' ')
    .replace(WS_COLLAPSE_RE, ' ')
    .trim();
}

type PreparedPericope = {
  item: PericopeItem;
  candidates: Array<{ norm: string; words: string[] }>;
};

const preparedPericopes: PreparedPericope[] = pericopesList.map((item) => ({
  item,
  candidates: [item.title, ...item.aliases]
    .map((cand) => normalizeQuery(cand))
    .filter(Boolean)
    .map((norm) => ({
      norm,
      words: norm.split(' ').filter((w) => w.length > 2),
    })),
}));

const pericopesByChapter = new Map<string, PericopeItem[]>();
for (const item of pericopesList) {
  const key = `${item.book.toUpperCase()}:${item.chapter}`;
  const list = pericopesByChapter.get(key) ?? [];
  list.push(item);
  pericopesByChapter.set(key, list);
}

const VERSE_REF_PARSE_RE = /^([1-3]?[A-Z]{2,3})\s+(\d+):(\d+)/i;

/**
 * O(1)-chapter lookup for finding the pericope containing a canonical verse reference.
 */
export function findPericopeForReference(reference: string): PericopeItem | null {
  const match = reference.trim().match(VERSE_REF_PARSE_RE);
  if (!match) return null;
  const book = match[1].toUpperCase();
  const chapter = Number.parseInt(match[2], 10);
  const verse = Number.parseInt(match[3], 10);
  const candidates = pericopesByChapter.get(`${book}:${chapter}`);
  if (!candidates) return null;
  return candidates.find((p) => verse >= p.startVerse && verse <= p.endVerse) ?? null;
}

/**
 * Searches in-memory pericope catalog for matching biblical narratives, parables, and discourses.
 */
export function matchPericopes(query: string): PericopeItem[] {
  if (preparedPericopes.length === 0) return [];

  const normQuery = normalizeQuery(query);
  if (!normQuery) return [];

  const queryWords = new Set(normQuery.split(' '));
  const matches: Array<{ item: PericopeItem; score: number }> = [];

  for (const { item, candidates } of preparedPericopes) {
    let highestScore = 0;

    for (const { norm: normCand, words: candWords } of candidates) {
      if (normQuery.includes(normCand)) {
        // Query contains entire pericope phrase (e.g. "parable of the good samaritan")
        highestScore = Math.max(highestScore, normCand.length * 2);
      } else if (normCand.includes(normQuery) && normQuery.length > 5) {
        // Query is substring of candidate
        highestScore = Math.max(highestScore, normQuery.length);
      } else if (candWords.length >= 2) {
        let matchedCount = 0;
        for (const w of candWords) {
          if (queryWords.has(w)) matchedCount += 1;
        }
        if (matchedCount === candWords.length) {
          highestScore = Math.max(highestScore, matchedCount * 3);
        }
      }
    }

    if (highestScore > 0) {
      matches.push({ item, score: highestScore });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score)
    .map(m => m.item);
}

/**
 * Expands a pericope range into individual verse IDs (e.g. "LUK 10:25", "LUK 10:26", ...).
 */
export function expandPericopeVerseIds(pericope: PericopeItem, maxVerses = 15): string[] {
  const verseIds: string[] = [];
  const start = pericope.startVerse;
  const end = Math.min(pericope.endVerse, start + maxVerses - 1);

  for (let v = start; v <= end; v++) {
    verseIds.push(`${pericope.book} ${pericope.chapter}:${v}`);
  }
  return verseIds;
}
