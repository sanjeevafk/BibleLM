/**
 * Response content normalization and structured payload building.
 *
 * Handles:
 *  - Post-processing raw LLM output (verse formatting, morph blocks, blank lines)
 *  - Building the structured JSON payload attached to responses
 *  - Streaming cached content through the AI SDK
 *  - Context utilization diagnostics
 */

import { streamText } from 'ai';
import type { VerseContext } from '../../lib/bible-fetch';
import {
  buildStructuredVerseResponse,
  compactStructuredChatResponse,
  normalizeOriginalLanguageEntries,
  type StructuredChatResponse,
} from '../../lib/verse-response';
import { expandCitationReference, buildCitationWhitelist } from '../../lib/prompts';
import { ENABLE_RETRIEVAL_DEBUG } from '../../lib/feature-flags';

const DEBUG_LLM = ENABLE_RETRIEVAL_DEBUG;

// ---------------------------------------------------------------------------
// Precompiled module-level regexes for response normalization & parsing
// ---------------------------------------------------------------------------

const KEYWORD_LINE_RE = /^(\s*[-*]\s+)(.+)$/;
const WORD_WITH_META_RE = /^(\[?[^\(\]]+\]?)(\s*\(.*\))$/;
const BRACKET_STRIP_RE = /^\[|\]$/g;
const COMPACT_MATCH_RE = /^([^\s,;:]+)(.*)$/;
const ARTIFACT_PREFIX_RE = /^[-*]\s*/;
const ARTIFACT_BACKTICK_START_RE = /^`{1,3}/;
const ARTIFACT_BACKTICK_END_RE = /`{1,3}$/;
const ORIG_PIPE_RE = /^orig\s*\|/i;
const STRONG_ID_RE = /^[HG]\d+$/i;
const LINE_SPLIT_RE = /\r?\n/;
const NON_WHITESPACE_START_RE = /^\S/;
const FALLBACK_MODEL_LINE_RE = /^Using fallback model:/i;
const ALL_QUOTES_LINE_RE = /^All quotes from/i;
const ORIG_DETAILS_TITLE_RE = /^\*\*Original (?:key words|language details):\*\*/i;
const LANG_LINE_RE = /^[-*]\s*(Hebrew|Greek):/i;
const MEANING_LINE_RE = /^\s*Meaning:/i;
const WHITESPACE_COLLAPSE_RE = /\s+/g;
const CRLF_RE = /\r\n/g;
const NORM_REF_1_RE = /^\s*[-*]?\s*Reference\s*:\s*(.+)$/gim;
const NORM_REF_2_RE = /^\s*[-*]?\s*Ref(?:erence)?\s*-\s*(.+)$/gim;
const NORM_ORIG_HEADER_RE = /^\s*([-*]\s*)?\*\*Original (?:key words|language details):?\*\*\s*$/gim;
const EXACT_ORIG_HEADER_RE = /^\*\*Original (?:key words|language details):\*\*$/i;
const VERSE_QUOTE_START_RE = /^[-*]\s*["\u201c]/;
const VERSE_BOLD_START_RE = /^[-*]\s*\*\*[A-Z0-9]{2,}\s+\d+:\d+/;
const TEXTUAL_CONCLUSION_RE = /^Textual conclusion/i;
const LIST_ITEM_RE = /^[-*]\s+/;
const MULTIPLE_NEWLINES_RE = /\n{3,}/g;
const BOLD_CITATION_RE = /\*\*[A-Z0-9]{2,}\s+\d+:\d+(?:[-–]\d+)?/;
const ORIG_DETAILS_CHECK_RE = /\*\*Original (?:key words|language details):\*\*/i;
const CITATION_EXTRACT_RE = /(?<![1-3]\s)\b(?:[1-3][A-Z]{2}|[A-Z]{2,3})\s+\d+:\d+(?:[-–]\d+)?\b/g;

// ---------------------------------------------------------------------------
// Fallback banner
// ---------------------------------------------------------------------------

export function ensureFallbackBanner(
  content: string,
  modelUsed: string,
  fallbackUsed: boolean,
  finalFallback: boolean
): string {
  if (!fallbackUsed || finalFallback) return content;
  const banner = `Using fallback model: ${modelUsed} due to rate limits / availability`;
  if (content.startsWith(banner)) return content;
  return `${banner}\n\n${content}`;
}

// ---------------------------------------------------------------------------
// Zero-LLM direct scripture response formatter
// ---------------------------------------------------------------------------

export function formatDirectScriptureResponse(
  verses: VerseContext[],
  translation: string
): string {
  const parts: string[] = [];

  for (const verse of verses) {
    const trans = verse.translation || translation;
    parts.push(`- **${verse.reference} (${trans})**: "${verse.text.trim()}"`);

    const origEntries = normalizeOriginalLanguageEntries(verse.original);
    if (origEntries.length > 0) {
      const origLines = origEntries.slice(0, 6).map((entry) => {
        const lang = entry.strongs.toUpperCase().startsWith('H') ? 'Hebrew' : 'Greek';
        const label = entry.transliteration
          ? `${lang}: \`${entry.word}\` (${entry.strongs}; ${entry.transliteration})`
          : `${lang}: \`${entry.word}\` (${entry.strongs})`;
        return `- ${label}\n  Meaning: ${entry.meaning}`;
      });
      parts.push(`**Original language details:**\n${origLines.join('\n')}`);
    }
  }

  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// Morph block line formatters (used inside normalizeResponseContent)
// ---------------------------------------------------------------------------

function normalizeOriginalKeywordLine(line: string): string {
  const match = line.match(KEYWORD_LINE_RE);
  if (!match) return line;

  const prefix = match[1];
  const body = match[2].trim();
  if (!body || body.startsWith('`') || body.startsWith('```')) return line;

  const wordWithMetaMatch = body.match(WORD_WITH_META_RE);
  if (wordWithMetaMatch) {
    const word = wordWithMetaMatch[1].replace(BRACKET_STRIP_RE, '').trim();
    const rest = wordWithMetaMatch[2].trim();
    return `${prefix}\`${word}\` ${rest}`;
  }

  const compactMatch = body.match(COMPACT_MATCH_RE);
  if (!compactMatch) return line;

  const word = compactMatch[1].replace(BRACKET_STRIP_RE, '').trim();
  const rest = compactMatch[2] || '';
  return `${prefix}\`${word}\`${rest}`;
}

function formatMorphArtifactLine(line: string): string[] | null {
  const trimmed = line.trim();
  const payload = trimmed
    .replace(ARTIFACT_PREFIX_RE, '')
    .replace(ARTIFACT_BACKTICK_START_RE, '')
    .replace(ARTIFACT_BACKTICK_END_RE, '')
    .trim();

  if (!ORIG_PIPE_RE.test(payload)) return null;

  const parts = payload.split('|').map((part) => part.trim());
  if (parts.length < 4) return [];

  const [, wordCandidate, third, fourth, fifth] = parts;
  const hasTransliteration = STRONG_ID_RE.test(fourth || '');
  const word = wordCandidate?.trim();
  const transliteration = hasTransliteration ? third?.trim() : '';
  const strongs = hasTransliteration ? fourth?.trim() : third?.trim();
  const meaning = hasTransliteration ? fifth?.trim() : fourth?.trim();

  if (!word || !strongs || !meaning || !STRONG_ID_RE.test(strongs)) return [];

  const language = strongs.toUpperCase().startsWith('H') ? 'Hebrew' : 'Greek';
  const label = transliteration
    ? `${language}: ${word} (${strongs}; ${transliteration})`
    : `${language}: ${word} (${strongs})`;

  return [`- ${label}`, `  Meaning: ${meaning}`];
}

// ---------------------------------------------------------------------------
// Section extraction
// ---------------------------------------------------------------------------

function extractResponseSections(content: string): { preamble: string; postamble: string } {
  const lines = content.split(LINE_SPLIT_RE);
  const preambleLines: string[] = [];
  const postambleLines: string[] = [];
  let i = 0;
  let inVerseSection = false;

  const isVerseStartLine = (value: string) => {
    const trimmed = value.trimStart();
    const lower = trimmed.toLowerCase();
    if (!trimmed.startsWith('- ')) return false;
    if (
      lower.startsWith('- reference') ||
      lower.startsWith('- **original key words') ||
      lower.startsWith('- **original language details') ||
      lower.startsWith('- hebrew:') ||
      lower.startsWith('- greek:') ||
      lower.startsWith('- meaning:') ||
      lower.startsWith('- original key words') ||
      lower.startsWith('- original language details')
    ) return false;
    return true;
  };

  while (i < lines.length) {
    const line = lines[i];
    const isVerseStart = isVerseStartLine(line);
    if (!isVerseStart) {
      if (!inVerseSection) preambleLines.push(line);
      else postambleLines.push(line);
      i += 1;
      continue;
    }
    inVerseSection = true;
    i += 1;

    while (i < lines.length) {
      const next = lines[i];
      if (isVerseStartLine(next)) break;
      if (!next.trim()) { i += 1; continue; }
      if (NON_WHITESPACE_START_RE.test(next) && !next.startsWith('- ') && !next.startsWith('* ')) {
        postambleLines.push(...lines.slice(i));
        i = lines.length;
        break;
      }
      i += 1;
    }
  }

  return {
    preamble: preambleLines.join('\n').trim(),
    postamble: postambleLines.join('\n').trim(),
  };
}

function extractAnalysisSummary(content: string): string | undefined {
  const { preamble, postamble } = extractResponseSections(content);
  const summary = [preamble, postamble]
    .flatMap((section) => section.split(LINE_SPLIT_RE))
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (FALLBACK_MODEL_LINE_RE.test(line)) return false;
      if (ALL_QUOTES_LINE_RE.test(line)) return false;
      if (ORIG_DETAILS_TITLE_RE.test(line)) return false;
      if (LANG_LINE_RE.test(line)) return false;
      if (MEANING_LINE_RE.test(line)) return false;
      return true;
    })
    .join(' ')
    .replace(WHITESPACE_COLLAPSE_RE, ' ')
    .trim();

  return summary || undefined;
}

// ---------------------------------------------------------------------------
// Structured response payload
// ---------------------------------------------------------------------------

export function buildStructuredResponsePayload(
  content: string,
  verses: VerseContext[],
  translation: string
): StructuredChatResponse | undefined {
  const analysisSummary = extractAnalysisSummary(content);
  const sections = verses
    .map((verse) => buildStructuredVerseResponse(verse, translation))
    .filter((section): section is NonNullable<ReturnType<typeof buildStructuredVerseResponse>> => Boolean(section));

  return compactStructuredChatResponse({
    ...(analysisSummary ? { analysis: { summary: analysisSummary } } : {}),
    sections,
  });
}

// ---------------------------------------------------------------------------
// Main response normalizer
// ---------------------------------------------------------------------------

export function normalizeResponseContent(content: string, verses: VerseContext[]): string {
  if (!content || !content.trim()) return content;

  let normalized = content.replace(CRLF_RE, '\n').trim();

  normalized = normalized
    .replace(NORM_REF_1_RE, (_match, ref) => `- **${String(ref).trim()}**`)
    .replace(NORM_REF_2_RE, (_match, ref) => `- **${String(ref).trim()}**`)
    .replace(NORM_ORIG_HEADER_RE, '**Original language details:**');

  const lines = normalized.split('\n');
  const output: string[] = [];
  let inOriginalBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const formattedArtifact = formatMorphArtifactLine(line);
    if (formattedArtifact) {
      if (formattedArtifact.length > 0) output.push(...formattedArtifact);
      continue;
    }

    if (EXACT_ORIG_HEADER_RE.test(trimmed)) {
      inOriginalBlock = true;
      output.push('**Original language details:**');
      continue;
    }

    const startsNewVerse =
      VERSE_QUOTE_START_RE.test(trimmed) ||
      VERSE_BOLD_START_RE.test(trimmed) ||
      TEXTUAL_CONCLUSION_RE.test(trimmed) ||
      ALL_QUOTES_LINE_RE.test(trimmed);

    if (inOriginalBlock && startsNewVerse) inOriginalBlock = false;

    if (inOriginalBlock && LIST_ITEM_RE.test(trimmed)) {
      output.push(normalizeOriginalKeywordLine(line));
      continue;
    }

    output.push(line);
  }

  normalized = output.join('\n').replace(MULTIPLE_NEWLINES_RE, '\n\n').trim();

  if (!BOLD_CITATION_RE.test(normalized) && verses.length > 0) {
    const refs = verses.map((verse) => `- **${verse.reference} (${verse.translation})**`).join('\n');
    normalized = `${normalized}\n\n${refs}`.trim();
  }

  if (!ORIG_DETAILS_CHECK_RE.test(normalized)) {
    const originalSections = verses
      .map((verse) => ({
        verse,
        entries: normalizeOriginalLanguageEntries(verse.original),
      }))
      .filter(({ entries }) => entries.length > 0)
      .slice(0, 4)
      .map(({ verse, entries }) => {
        const words = entries
          .slice(0, 6)
          .map((entry) => {
            const language = entry.strongs.toUpperCase().startsWith('H') ? 'Hebrew' : 'Greek';
            const label = entry.transliteration
              ? `${language}: ${entry.word} (${entry.strongs}; ${entry.transliteration})`
              : `${language}: ${entry.word} (${entry.strongs})`;
            return `- ${label}\n  Meaning: ${entry.meaning}`;
          })
          .join('\n');
        return `- **${verse.reference}**\n**Original language details:**\n${words}`;
      })
      .join('\n\n');

    if (originalSections) normalized = `${normalized}\n\n${originalSections}`.trim();
  }

  return normalized;
}

// ---------------------------------------------------------------------------
// Context utilization diagnostics
// ---------------------------------------------------------------------------

export function logContextUtilizationDiagnostics(
  content: string,
  verses: VerseContext[],
  options?: { requestId?: string; modelUsed?: string | null; cacheHit?: boolean }
): void {
  if (!DEBUG_LLM) return;

  // Build whitelist from retrieved verses
  const retrievedWhitelist = new Set<string>();
  for (const citation of buildCitationWhitelist(verses)) {
    const normalized = citation.trim().toLowerCase();
    if (normalized) retrievedWhitelist.add(normalized);
  }

  const citedWhitelist = new Set(
    (content.match(CITATION_EXTRACT_RE) || [])
      .map((c) => expandCitationReference(c.trim()).toLowerCase())
      .filter((c) => retrievedWhitelist.has(c))
  );

  const retrievedCount = retrievedWhitelist.size;
  const citedCount = citedWhitelist.size;
  const citationUtilization = retrievedCount > 0 ? Number((citedCount / retrievedCount).toFixed(2)) : 0;

  console.info(JSON.stringify({
    event: 'context_utilization',
    requestId: options?.requestId,
    modelUsed: options?.modelUsed,
    cacheHit: options?.cacheHit ?? false,
    retrieved_count: retrievedCount,
    cited_count: citedCount,
    citation_utilization: citationUtilization,
  }));
}

// ---------------------------------------------------------------------------
// Cached-response streaming
// ---------------------------------------------------------------------------

const WORD_PAIRS_SPLIT_RE = /(\s+)/;

function wordDeltas(input: string): string[] {
  const words = input.split(WORD_PAIRS_SPLIT_RE).filter((part) => part.length > 0);
  const deltas: string[] = [];
  for (let i = 0; i < words.length; i += 2) {
    deltas.push(words.slice(i, i + 2).join(''));
  }
  return deltas.length > 0 ? deltas : [input];
}

function createAdaptivePlaybackStream(
  chunks: Array<Record<string, unknown>>,
  options: {
    hasLiveChunks?: boolean;
    burstRatio?: number;
    pacedDelayMs?: number;
  } = {}
): ReadableStream<Record<string, unknown>> {
  const {
    hasLiveChunks = false,
    burstRatio = 0.3,
    pacedDelayMs = process.env.BENCHMARK_NO_PACING === '1' ? 0 : 1,
  } = options;

  let index = 0;
  if (hasLiveChunks || process.env.BENCHMARK_NO_PACING === '1') {
    return new ReadableStream({
      pull(controller) {
        if (index < chunks.length) {
          controller.enqueue(chunks[index++]);
        } else {
          controller.close();
        }
      },
    });
  }

  const totalDeltas = chunks.filter((c) => c.type === 'text-delta').length;
  const burstCutoff = Math.floor(totalDeltas * burstRatio);
  let deltaCount = 0;

  return new ReadableStream({
    async pull(controller) {
      if (index < chunks.length) {
        const chunk = chunks[index++];
        if (chunk.type === 'text-delta') {
          deltaCount++;
          // First 30% of text deltas (title, verses, lead paragraph) burst immediately (0ms).
          // Remaining 70% stream smoothly at 1ms.
          if (deltaCount > burstCutoff && pacedDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, pacedDelayMs));
          }
        }
        controller.enqueue(chunk);
      } else {
        controller.close();
      }
    },
  });
}

export async function streamTextFromContent(
  text: string,
  messages: Array<{ role: string; content: string }>,
  preferredChunks?: string[]
) {
  const hasLiveChunks = Array.isArray(preferredChunks) && preferredChunks.length > 0;

  // Word-level deltas keep client renders small and progressive instead of
  // dumping 220-character blocks. Pacing is applied only to synthesized
  // playback (cache/fallback full text); live LLM chunks already arrive at
  // model pace, so re-chunking them adds no artificial delay.
  const chunks = hasLiveChunks
    ? (preferredChunks as string[]).flatMap(wordDeltas)
    : wordDeltas(text);
  const textDeltas = chunks.map((delta) => ({ type: 'text-delta', id: 'text-1', delta }));

  const cachedStreamModel = {
    specificationVersion: 'v3',
    provider: 'cache',
    modelId: 'cache',
    doStream: async () => ({
      stream: createAdaptivePlaybackStream([
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: 'text-1' },
        ...textDeltas,
        { type: 'text-end', id: 'text-1' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: text.length, text: text.length, reasoning: 0 },
          },
        },
      ], { hasLiveChunks }),
    }),
  };

  // Simulated cache-playback model: not a real provider model, so the
  // loose cast is intentional and isolated here.
  return streamText({
    model: cachedStreamModel,
    messages,
  } as unknown as Parameters<typeof streamText>[0]);
}
