/**
 * Original language enrichment — Strong's dictionary, morphology codes,
 * OpenHebrew Bible layers, and OpenGNT layers.
 */

import { getMorphForVerse as getMorphhbWords } from '../datasets/morphhb';
import { getStrongsEntries } from '../datasets/strongs';
import type { OpenHebrewVerseLayers } from '../datasets/open-hebrew-bible';
import { getOpenGNTLayers, type OpenGntVerseLayers } from '../opengnt';
import { getTranslationVerse } from '../translations';
import { fetchExternalWithTimeoutBudget, type VerseContext } from '../bible-fetch';
import { OT_BOOKS, NT_BOOKS } from './types';
import { parseReferenceKey } from './verse-utils';

// ---------------------------------------------------------------------------
// Bolls.life tag parsing (used only on enrichment fallback path)
// ---------------------------------------------------------------------------

function bkbToBollsPath(bookCode: string, chapter: number): string {
  const map: Record<string, number> = {
    'GEN': 1, 'EXO': 2, 'LEV': 3, 'NUM': 4, 'DEU': 5,
    'JOS': 6, 'JDG': 7, 'RUT': 8, '1SA': 9, '2SA': 10,
    '1KI': 11, '2KI': 12, '1CH': 13, '2CH': 14, 'EZR': 15,
    'NEH': 16, 'EST': 17, 'JOB': 18, 'PSA': 19, 'PRO': 20,
    'ECC': 21, 'SNG': 22, 'ISA': 23, 'JER': 24, 'LAM': 25,
    'EZK': 26, 'DAN': 27, 'HOS': 28, 'JOL': 29, 'AMO': 30,
    'OBA': 31, 'JON': 32, 'MIC': 33, 'NAM': 34, 'HAB': 35,
    'ZEP': 36, 'HAG': 37, 'ZEC': 38, 'MAL': 39,
    'MAT': 40, 'MRK': 41, 'LUK': 42, 'JHN': 43, 'ACT': 44,
    'ROM': 45, '1CO': 46, '2CO': 47, 'GAL': 48, 'EPH': 49,
    'PHP': 50, 'COL': 51, '1TH': 52, '2TH': 53, '1TI': 54,
    '2TI': 55, 'TIT': 56, 'PHM': 57, 'HEB': 58, 'JAS': 59,
    '1PE': 60, '2PE': 61, '1JN': 62, '2JN': 63, '3JN': 64,
    'JUD': 65, 'REV': 66,
  };
  const bookNum = map[bookCode];
  if (bookNum === undefined) {
    throw new Error(`Unknown book code: ${bookCode}`);
  }
  return `${bookNum}/${chapter}`;
}

function parseOriginalTags(text: string): Array<{ word: string; strongs: string; gloss?: string }> {
  const words: Array<{ word: string; strongs: string; gloss?: string }> = [];
  const cleanLine = text.replace(/<span.*?>/g, '').replace(/<\/span>/g, '');
  const parts = cleanLine.split('<S>');

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i === 0) continue;

    const endStrongsIdx = part.indexOf('</S>');
    if (endStrongsIdx !== -1) {
      const strongs = part.substring(0, endStrongsIdx);
      const wordPart = parts[i - 1].replace(/<\/S>/g, '').trim();
      const lastSpace = wordPart.lastIndexOf(' ');
      const word = lastSpace === -1 ? wordPart : wordPart.substring(lastSpace + 1);
      const cleanWord = word.replace(/[,.;:!?]/g, '');
      if (cleanWord && strongs) {
        words.push({ word: cleanWord, strongs });
      }
    }
  }
  return words;
}

// ---------------------------------------------------------------------------
// Layer formatters
// ---------------------------------------------------------------------------

export function formatOpenHebrewLayers(layers: OpenHebrewVerseLayers): string {
  const parts: string[] = [];
  if (layers.clauses?.words?.length) {
    const clauseIds = Array.from(new Set(layers.clauses.words.map((w) => w.c).filter(Boolean)));
    if (clauseIds.length > 0) parts.push(`Clauses: ${clauseIds.join(', ')}`);
  }
  if (layers.poetic?.paragraph?.length) parts.push(`Paragraph break at word(s) ${layers.poetic.paragraph.join(', ')}`);
  if (layers.poetic?.poetic?.length) parts.push(`Poetic line break at word(s) ${layers.poetic.poetic.join(', ')}`);
  if (layers.alignments?.length) parts.push(`Alignments: ${layers.alignments.length} word pairs`);
  if (layers.gloss?.length) {
    const glossSamples = layers.gloss.filter((w) => w.g && w.g.length > 2).slice(0, 3).map((w) => `${w.w}=${w.g}`);
    if (glossSamples.length > 0) parts.push(`Glosses: ${glossSamples.join('; ')}`);
  }
  return parts.join(' | ');
}

function formatOpenGntLayers(layers: OpenGntVerseLayers): string {
  const parts: string[] = [];
  if (layers.morphology?.length) {
    const morphSamples = layers.morphology.slice(0, 4).map((w) => {
      const tags = [w.s, w.r].filter(Boolean).join(' ');
      return tags ? `${w.w} (${tags})` : w.w;
    });
    if (morphSamples.length > 0) parts.push(`Greek morphology: ${morphSamples.join('; ')}`);
  }
  if (layers.interlinear?.length) {
    const interlinearSamples = layers.interlinear.filter((w) => w.i).slice(0, 4).map((w) => `${w.w}=${w.i}`);
    if (interlinearSamples.length > 0) parts.push(`Interlinear: ${interlinearSamples.join('; ')}`);
  }
  if (layers.clauses?.ids?.length) {
    let clauseText = layers.clauses.ids.join(', ');
    if (layers.clauses.meta) {
      const previews = layers.clauses.ids
        .map((id) => layers.clauses?.meta?.[id]?.st)
        .filter(Boolean)
        .slice(0, 2);
      if (previews.length > 0) clauseText += ` (${previews.join(' | ')})`;
    }
    parts.push(`Clause: ${clauseText}`);
  }
  return parts.join(' | ');
}

// ---------------------------------------------------------------------------
// Main enrichment entry point
// ---------------------------------------------------------------------------

const HEBREW_CANTILLATION_RE = /[\u0591-\u05C7]/g;
const HEBREW_NON_CHARS_RE = /[^\u0590-\u05FF]/g;
const PUNCT_STRIP_RE = /^[,.;:!?]+|[,.;:!?]+$/g;

export async function enrichOriginalLanguages(verses: VerseContext[]): Promise<VerseContext[]> {
  const allowExternalFallback = process.env.BIBLELM_DISABLE_EXTERNAL_FALLBACK !== '1';
  let externalFallbackCount = 0;
  const MAX_EXTERNAL_FALLBACKS_PER_BATCH = 2;
  const normalizeHebrew = (input: string) =>
    input.replace(HEBREW_CANTILLATION_RE, '').replace(HEBREW_NON_CHARS_RE, '');

  const fillMorphCodes = async (verse: VerseContext): Promise<void> => {
    const parsed = parseReferenceKey(verse.reference);
    if (!parsed || !OT_BOOKS.has(parsed.book) || !Array.isArray(verse.original) || verse.original.length === 0) return;

    const morphWords = await getMorphhbWords(parsed.book, parsed.chapter, parsed.verse);
    if (!morphWords || morphWords.length === 0) return;

    const morphByExact = new Map<string, string>();
    const morphByStrongs = new Map<string, string>();
    const morphByWord = new Map<string, string>();

    for (const w of morphWords) {
      if (w.m) {
        const normT = normalizeHebrew(w.t);
        if (w.s) {
          morphByStrongs.set(w.s, w.m);
          morphByExact.set(`${w.s}:${normT}`, w.m);
        }
        morphByWord.set(normT, w.m);
      }
    }

    for (const original of verse.original) {
      if (original.morph) continue;
      const normalizedWord = normalizeHebrew(original.word || '');
      const match = (original.strongs ? morphByExact.get(`${original.strongs}:${normalizedWord}`) : undefined)
        || (original.strongs ? morphByStrongs.get(original.strongs) : undefined)
        || morphByWord.get(normalizedWord);
      if (match) original.morph = match;
    }
  };

  const buildInterlinearOccurrenceQueues = (interlinearWords: Array<{ w?: string; i?: string }>) => {
    const queues = new Map<string, string[]>();
    for (const iw of interlinearWords) {
      if (iw.w && iw.i && iw.i.trim() !== '-') {
        const cleaned = iw.i.trim().replace(PUNCT_STRIP_RE, '').trim();
        if (!cleaned) continue;
        const list = queues.get(iw.w) ?? [];
        list.push(cleaned);
        queues.set(iw.w, list);
      }
    }
    return queues;
  };

  // Phase 1: Collect originals + fill morphology across all verses concurrently
  await Promise.all(
    verses.map(async (verse) => {
      const parsed = parseReferenceKey(verse.reference);
      const bookRaw = parsed?.book;
      const chapterNum = parsed?.chapter ?? Number.NaN;
      const verseNum = parsed?.verse ?? Number.NaN;

      let hasOriginals = Array.isArray(verse.original) && verse.original.length > 0;
      let cachedGntLayers: OpenGntVerseLayers | null = null;
      if (hasOriginals && bookRaw && NT_BOOKS.has(bookRaw)) {
        // For NT verses that already have original[] from the DB, backfill
        // contextual interlinear glosses first so we don't blindly show
        // root-form Strong's tags (e.g. "her" for αὐτῷ which means "to him").
        cachedGntLayers = await getOpenGNTLayers(verse.reference);
        if (cachedGntLayers?.morphology && cachedGntLayers.interlinear && cachedGntLayers.interlinear.length > 0) {
          const interlinearWords = cachedGntLayers.interlinear;
          const queues = buildInterlinearOccurrenceQueues(interlinearWords);
          verse.original = verse.original.map((orig, idx) => {
            const directMatch =
              interlinearWords[idx]?.w === orig.word && interlinearWords[idx]?.i && interlinearWords[idx]?.i?.trim() !== '-'
                ? interlinearWords[idx]!.i!.trim().replace(PUNCT_STRIP_RE, '').trim()
                : undefined;
            const queued = queues.get(orig.word);
            const cleanInterlinear = directMatch ?? (queued && queued.length > 0 ? queued.shift() : undefined);
            return {
              ...orig,
              gloss: cleanInterlinear || orig.gloss,
            };
          });
        }
      } else if (!hasOriginals && parsed && OT_BOOKS.has(parsed.book)) {
        const morphWords = await getMorphhbWords(parsed.book, chapterNum, verseNum);
        if (morphWords && morphWords.length > 0) {
          verse.original = morphWords.map((w) => ({ word: w.t, strongs: w.s, morph: w.m }));
          hasOriginals = true;
        }
      } else if (!hasOriginals && bookRaw && NT_BOOKS.has(bookRaw)) {
        cachedGntLayers = await getOpenGNTLayers(verse.reference);
        if (cachedGntLayers?.morphology && cachedGntLayers.morphology.length > 0) {
          const interlinearWords = cachedGntLayers.interlinear || [];
          const queues = buildInterlinearOccurrenceQueues(interlinearWords);
          verse.original = cachedGntLayers.morphology.map((w, idx) => {
            const matchingInterlinear = interlinearWords[idx]?.w === w.w
              ? interlinearWords[idx]?.i
              : queues.get(w.w)?.shift();
            const cleanInterlinear = matchingInterlinear && matchingInterlinear.trim() !== '-'
              ? matchingInterlinear.trim().replace(PUNCT_STRIP_RE, '').trim()
              : undefined;

            return {
              word: w.w,
              strongs: w.s ? (w.s.startsWith('G') ? w.s : `G${w.s}`) : '',
              morph: w.r,
              gloss: cleanInterlinear,
              transliteration: w.l,
            };
          });
          hasOriginals = true;
        }
      }

      if (!hasOriginals && parsed && allowExternalFallback && externalFallbackCount < MAX_EXTERNAL_FALLBACKS_PER_BATCH) {
        externalFallbackCount += 1;
        try {
          const isOT = OT_BOOKS.has(parsed.book);
          const trans = isOT ? 'WLC' : 'TR';
          const bollsRef = bkbToBollsPath(parsed.book, parsed.chapter);
          const bollsUrl = new URL(`/get-chapter/${encodeURIComponent(trans)}/${bollsRef}/`, 'https://bolls.life');
          const res = await fetchExternalWithTimeoutBudget(bollsUrl, { source: 'bolls' });

          if (res?.ok) {
            const chapterData = await res.json();
            const matchV = chapterData.find((v: { verse: number; text: string }) => v.verse === parsed.verse);
            if (matchV) {
              verse.original = parseOriginalTags(matchV.text);
            }
          }
        } catch (err) {
          console.warn('Failed to fetch tagged fallback for', verse.reference, err);
        }
      }

      const layerTasks: Array<Promise<void>> = [fillMorphCodes(verse)];
      if (parsed && NT_BOOKS.has(parsed.book)) {
        layerTasks.push((async () => {
          const layers = cachedGntLayers ?? (await getOpenGNTLayers(verse.reference));
          if (layers) verse.openGnt = formatOpenGntLayers(layers);
        })());
        layerTasks.push((async () => {
          const peshittaText = await getTranslationVerse(verse.reference, 'PESHITTA');
          if (peshittaText) verse.peshitta = peshittaText;
        })());
      }
      await Promise.all(layerTasks);
    })
  );

  // Phase 2: Single batched Strong's lookup across all verses (eliminates N+1 Strong's round-trips)
  const allStrongsIds = verses.flatMap((v) => v.original.map((orig) => orig.strongs));
  if (allStrongsIds.length > 0) {
    const dict = await getStrongsEntries(allStrongsIds);
    for (const verse of verses) {
      for (const orig of verse.original) {
        const dictEntry = dict.get(orig.strongs.trim().toUpperCase());
        if (dictEntry) {
          if (!orig.gloss || orig.gloss.trim() === '') {
            orig.gloss = dictEntry.short_definition || dictEntry.definition;
          }
          if (dictEntry.transliteration) {
            orig.transliteration = dictEntry.transliteration;
          }
        }
      }
    }
  }

  return verses;
}
