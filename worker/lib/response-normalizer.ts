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
import { BOOK_CODE_TO_NAME, expandCitationReference, buildCitationWhitelist } from '../../lib/prompts';
import { ENABLE_RETRIEVAL_DEBUG } from '../../lib/feature-flags';
import { scrubInvalidCitations } from './citation-scrubber';
import {
  PROMPT_DISCLOSURE_REFUSAL,
  PROMPT_LEAK_HOLD_TOKENS,
  createIncrementalLeakDetector,
  findSafeHoldbackOffset,
  guardPromptDisclosure,
} from './prompt-leak-guard';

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
const BOOK_ALT_FOR_RE = Array.from(
  new Set([...Object.keys(BOOK_CODE_TO_NAME), ...Object.values(BOOK_CODE_TO_NAME), 'Song of Solomon'])
)
  .sort((a, b) => b.length - a.length)
  .map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\ /g, '\\s+'))
  .join('|');

const VERSE_BOLD_START_RE = new RegExp(`^[-*]\\s*\\*\\*(?:${BOOK_ALT_FOR_RE})\\s+\\d+:\\d+`, 'i');
const TEXTUAL_CONCLUSION_RE = /^Textual conclusion/i;
const LIST_ITEM_RE = /^[-*]\s+/;
const MULTIPLE_NEWLINES_RE = /\n{3,}/g;
const BOLD_CITATION_RE = new RegExp(`\\*\\*(?:${BOOK_ALT_FOR_RE})\\s+\\d+:\\d+(?:[-–]\\d+)?`, 'i');
const ORIG_DETAILS_CHECK_RE = /\*\*Original (?:key words|language details):\*\*/i;
const CITATION_EXTRACT_RE = new RegExp(
  `\\b(?:${BOOK_ALT_FOR_RE})\\s+\\d+:\\d+(?:[-–]\\d+)?\\b`,
  'gi'
);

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

  const state = { inOriginalBlock: false };
  const body = transformNormalizedLines(content.replace(CRLF_RE, '\n').trim(), state);
  let normalized = body.replace(MULTIPLE_NEWLINES_RE, '\n\n').trim();

  const trailers = buildMissingResponseTrailers(normalized, verses);
  if (trailers.length > 0) {
    normalized = `${normalized}\n\n${trailers.join('\n\n')}`.trim();
  }

  return normalized;
}

function normalizeHeaderAndRefLine(line: string): string {
  return line
    .replace(NORM_REF_1_RE, (_match, ref) => `- **${String(ref).trim()}**`)
    .replace(NORM_REF_2_RE, (_match, ref) => `- **${String(ref).trim()}**`)
    .replace(NORM_ORIG_HEADER_RE, '**Original language details:**');
}

function transformNormalizedLines(input: string, state: { inOriginalBlock: boolean }): string {
  const lines = input.split('\n');
  const output: string[] = [];

  for (const rawLine of lines) {
    const line = normalizeHeaderAndRefLine(rawLine);
    const trimmed = line.trim();
    const formattedArtifact = formatMorphArtifactLine(line);
    if (formattedArtifact) {
      if (formattedArtifact.length > 0) output.push(...formattedArtifact);
      continue;
    }

    if (EXACT_ORIG_HEADER_RE.test(trimmed)) {
      state.inOriginalBlock = true;
      output.push('**Original language details:**');
      continue;
    }

    const startsNewVerse =
      VERSE_QUOTE_START_RE.test(trimmed) ||
      VERSE_BOLD_START_RE.test(trimmed) ||
      TEXTUAL_CONCLUSION_RE.test(trimmed) ||
      ALL_QUOTES_LINE_RE.test(trimmed);

    if (state.inOriginalBlock && startsNewVerse) state.inOriginalBlock = false;

    if (state.inOriginalBlock && LIST_ITEM_RE.test(trimmed)) {
      output.push(normalizeOriginalKeywordLine(line));
      continue;
    }

    output.push(line);
  }

  return output.join('\n');
}

function buildMissingResponseTrailers(content: string, verses: VerseContext[]): string[] {
  const trailers: string[] = [];
  if (!BOLD_CITATION_RE.test(content) && verses.length > 0) {
    trailers.push(verses.map((verse) => `- **${verse.reference} (${verse.translation})**`).join('\n'));
  }

  if (!ORIG_DETAILS_CHECK_RE.test(content)) {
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

    if (originalSections) trailers.push(originalSections);
  }

  return trailers;
}

// ---------------------------------------------------------------------------
// Incremental streaming sanitizer (leak guard + normalization + citation scrub)
// ---------------------------------------------------------------------------

const SENTENCE_ABBR_RE =
  /\b(?:cf|v|vv|ch|vs|viz|eg|ie|e\.g|i\.e|dr|mr|mrs|ms|st|rev|gen|exo|lev|num|deu|jos|jdg|rut|sa|ki|ch|ezr|neh|est|ps|pro|ecc|isa|jer|lam|eze|dan|hos|joe|amo|oba|jon|mic|nah|hab|zep|hag|zec|mal|mat|mrk|luk|jhn|act|rom|cor|gal|eph|php|col|the|tim|tit|phm|heb|jas|pet|jud)$/i;
const STRUCTURED_LINE_START_RE = /^(?:[-*#`]|ref(?:erence)?\s*[:-]|orig\s*\||\*\*original)/i;
const SENTENCE_CLOSE_CHARS_RE = /["'\u201d\u2019)\]]/;
const LEADING_WS_RE = /^\s*/;
const TRAILING_WS_RE = /\s*$/;
const MAX_BUFFER_BEFORE_FORCED_SPLIT = 800;

function isStructuredLinePrefix(prefix: string, inOriginalBlock: boolean): boolean {
  if (inOriginalBlock) return true;
  const trimmed = prefix.trimStart();
  if (!trimmed) return false;
  return STRUCTURED_LINE_START_RE.test(trimmed);
}

function findSafeSemanticBoundary(
  buffer: string,
  maxOffset: number,
  inOriginalBlock: boolean
): number {
  if (maxOffset <= 0) return 0;
  const limit = Math.min(maxOffset, buffer.length);
  let parenDepth = 0;
  let bracketDepth = 0;
  let inCodeFence = false;
  let inInlineCode = false;
  let lineStart = 0;
  let bestBoundary = 0;
  let lastWhitespace = 0;

  for (let i = 0; i < limit; i += 1) {
    const ch = buffer[i];
    if (ch === '`') {
      if (buffer.startsWith('```', i)) {
        inCodeFence = !inCodeFence;
        i += 2;
        continue;
      }
      if (!inCodeFence) inInlineCode = !inInlineCode;
    } else if (!inCodeFence && !inInlineCode) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
      else if (ch === '[') bracketDepth += 1;
      else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    }

    if (ch === '\n') {
      lineStart = i + 1;
      if (parenDepth === 0 && bracketDepth === 0 && !inCodeFence && !inInlineCode) {
        bestBoundary = i + 1;
      }
      lastWhitespace = i + 1;
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      lastWhitespace = i + 1;
    }

    if (
      parenDepth === 0 &&
      bracketDepth === 0 &&
      !inCodeFence &&
      !inInlineCode &&
      (ch === '.' || ch === '!' || ch === '?') &&
      !isStructuredLinePrefix(buffer.slice(lineStart, i), inOriginalBlock)
    ) {
      if (ch === '.') {
        const beforeDot = buffer.slice(lineStart, i);
        if (/^\s*\d+$/.test(beforeDot) || SENTENCE_ABBR_RE.test(beforeDot)) {
          continue;
        }
      }
      let endIdx = i + 1;
      while (endIdx < limit && SENTENCE_CLOSE_CHARS_RE.test(buffer[endIdx])) {
        endIdx += 1;
      }
      if (endIdx < limit && /\s/.test(buffer[endIdx])) {
        while (endIdx < limit && /[ \t]/.test(buffer[endIdx])) {
          endIdx += 1;
        }
        bestBoundary = endIdx;
      }
    }
  }

  if (bestBoundary > 0) return bestBoundary;
  if (limit >= MAX_BUFFER_BEFORE_FORCED_SPLIT && lastWhitespace > 0) {
    return lastWhitespace;
  }
  return 0;
}

function scrubSegmentPreservingEdges(
  segment: string,
  verses: VerseContext[],
  isFirstEmit: boolean
): string {
  const leadingMatch = segment.match(LEADING_WS_RE);
  const trailingMatch = segment.match(TRAILING_WS_RE);
  const leadingWs = leadingMatch ? leadingMatch[0] : '';
  const trailingWs = trailingMatch ? trailingMatch[0] : '';
  const coreEnd = Math.max(leadingWs.length, segment.length - trailingWs.length);
  const core = segment.slice(leadingWs.length, coreEnd);

  if (!core) {
    return isFirstEmit ? '' : segment;
  }

  const scrubbedCore = scrubInvalidCitations(core, verses);
  if (!scrubbedCore) {
    // Only collapse dangling space separators if the entire core citation disappeared.
    return isFirstEmit || !trailingWs.includes('\n') ? '' : trailingWs;
  }

  const prefix = isFirstEmit ? '' : leadingWs;
  return `${prefix}${scrubbedCore}${trailingWs}`;
}

export type StreamingSanitizerFinishResult = {
  content: string;
  blocked: boolean;
};

export type StreamingResponseSanitizer = {
  push: (chunk: string) => { deltas: string[]; blocked: boolean };
  finish: () => StreamingSanitizerFinishResult & { deltas: string[] };
  hasEmitted: () => boolean;
};

/**
 * Incrementally applies prompt-leak detection, line normalization, and
 * citation-whitelist scrubbing on streamed LLM tokens while holding back
 * enough trailing tokens (`PROMPT_LEAK_HOLD_TOKENS`) so leaked system-prompt
 * shingles are blocked before any part of the shingle reaches the client.
 */
export function createStreamingResponseSanitizer(
  verses: VerseContext[]
): StreamingResponseSanitizer {
  const leakDetector = createIncrementalLeakDetector();
  const normState = { inOriginalBlock: false };
  let rawBuffer = '';
  let emittedText = '';
  let blocked = false;
  let trailingNewlines = 0;

  const normalizeBlankRun = (chunk: string): string => {
    if (!chunk) return '';
    let out = chunk.replace(MULTIPLE_NEWLINES_RE, '\n\n');
    if (trailingNewlines > 0 && out.startsWith('\n')) {
      const allowedNewlines = Math.max(0, 2 - trailingNewlines);
      let leadingNl = 0;
      while (leadingNl < out.length && out[leadingNl] === '\n') leadingNl += 1;
      if (leadingNl > allowedNewlines) {
        out = out.slice(leadingNl - allowedNewlines);
      }
    }
    return out;
  };

  const emitRawSegment = (rawSegment: string, isFinal: boolean): string | null => {
    const normalizedInput = rawSegment.replace(CRLF_RE, '\n');
    let formatted: string;
    if (isFinal) {
      formatted = transformNormalizedLines(normalizedInput, normState);
    } else {
      const lastNl = normalizedInput.lastIndexOf('\n');
      if (lastNl !== -1) {
        const completeLines = normalizedInput.slice(0, lastNl);
        const trailingProse = normalizedInput.slice(lastNl + 1);
        formatted = `${transformNormalizedLines(completeLines, normState)}\n${trailingProse}`;
      } else {
        formatted = normalizedInput;
      }
    }

    const isFirstEmit = emittedText.length === 0;
    let scrubbed = scrubSegmentPreservingEdges(formatted, verses, isFirstEmit);
    if (isFinal) {
      scrubbed = scrubbed.trimEnd();
    }
    const cleanChunk = normalizeBlankRun(scrubbed);
    if (!cleanChunk) return null;

    emittedText += cleanChunk;
    const match = cleanChunk.match(/\n+$/);
    trailingNewlines = match ? Math.min(2, match[0].length) : 0;
    return cleanChunk;
  };

  return {
    push(chunk: string): { deltas: string[]; blocked: boolean } {
      if (blocked) return { deltas: [], blocked: true };
      if (!chunk) return { deltas: [], blocked: false };

      if (leakDetector.checkChunk(chunk)) {
        blocked = true;
        rawBuffer = '';
        return { deltas: [], blocked: true };
      }

      rawBuffer += chunk;
      const deltas: string[] = [];
      const maxHoldOffset = findSafeHoldbackOffset(rawBuffer, PROMPT_LEAK_HOLD_TOKENS);
      const boundary = findSafeSemanticBoundary(rawBuffer, maxHoldOffset, normState.inOriginalBlock);
      if (boundary > 0) {
        const segment = rawBuffer.slice(0, boundary);
        rawBuffer = rawBuffer.slice(boundary);
        const out = emitRawSegment(segment, false);
        if (out) deltas.push(out);
      }

      return { deltas, blocked: false };
    },

    finish(): StreamingSanitizerFinishResult & { deltas: string[] } {
      if (blocked) {
        return { deltas: [], content: PROMPT_DISCLOSURE_REFUSAL, blocked: true };
      }

      const deltas: string[] = [];
      if (rawBuffer.length > 0) {
        const remainder = rawBuffer;
        rawBuffer = '';
        const out = emitRawSegment(remainder, true);
        if (out) deltas.push(out);
      } else if (emittedText) {
        const trimmedEnd = emittedText.trimEnd();
        if (trimmedEnd.length < emittedText.length) {
          emittedText = trimmedEnd;
        }
      }

      if (emittedText) {
        const trailers = buildMissingResponseTrailers(emittedText, verses);
        if (trailers.length > 0) {
          const rawTrailer = trailers.join('\n\n');
          if (!leakDetector.checkChunk(rawTrailer)) {
            const scrubbedTrailer = scrubInvalidCitations(rawTrailer, verses).trim();
            if (scrubbedTrailer) {
              const sep = emittedText.endsWith('\n\n')
                ? ''
                : emittedText.endsWith('\n')
                  ? '\n'
                  : '\n\n';
              const trailerDelta = `${sep}${scrubbedTrailer}`;
              emittedText += trailerDelta;
              deltas.push(trailerDelta);
            }
          }
        }
      }

      const finalGuard = guardPromptDisclosure(emittedText);
      if (finalGuard.blocked) {
        blocked = true;
        return { deltas: [], content: PROMPT_DISCLOSURE_REFUSAL, blocked: true };
      }

      return { deltas, content: emittedText, blocked: false };
    },

    hasEmitted(): boolean {
      return emittedText.length > 0;
    },
  };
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
  _options: {
    hasLiveChunks?: boolean;
  } = {}
): ReadableStream<Record<string, unknown>> {
  let index = 0;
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
