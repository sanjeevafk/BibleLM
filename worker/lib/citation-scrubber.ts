/**
 * Citation whitelist enforcement.
 *
 * The LLM sometimes hallucinates verse references that were not in the
 * retrieved context. This module scrubs those invalid citations from the
 * model output so only verified references remain in the final response.
 *
 * All functions are pure string transforms — no I/O.
 */

import { BOOK_CODE_TO_NAME, buildCitationWhitelist, expandCitationReference } from '../../lib/prompts';
import type { VerseContext } from '../../lib/bible-fetch';

// ---------------------------------------------------------------------------
// Precompiled regexes & canonical book pattern
// ---------------------------------------------------------------------------

const TRAILING_PUNCT_RE = /[()[\],.;:!?]+$/;
const WHITESPACE_RE = /\s+/g;
const REGEXP_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const EMPTY_PARENS_RE = /\(\s*(?:(?:and|or|,|;|see|cf\.?)\s*)*\)|\[\s*(?:(?:and|or|,|;|see|cf\.?)\s*)*\]/gi;
const MULTI_SPACE_RE = /[ \t]+/g;
const MULTI_NEWLINE_RE = /\n{3,}/g;
const SPACE_BEFORE_PUNCT_RE = /[ \t]+([,.;:!?])/g;

function escapeRegExp(value: string): string {
  return value.replace(REGEXP_ESCAPE_RE, '\\$&');
}

const BOOK_NAME_VARIANTS = Array.from(
  new Set([
    ...Object.values(BOOK_CODE_TO_NAME),
    'Song of Solomon',
    'Psalm',
  ])
).sort((a, b) => b.length - a.length);

const BOOK_CODE_PATTERN = Object.keys(BOOK_CODE_TO_NAME)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');

const BOOK_NAME_PATTERN = BOOK_NAME_VARIANTS
  .map((name) => escapeRegExp(name).replace(/\\ /g, '\\s+'))
  .join('|');

const CITATION_EXTRACT_RE = new RegExp(
  `\\b(?:(?:${BOOK_NAME_PATTERN})|(?:${BOOK_CODE_PATTERN}))\\s+\\d+:\\d+(?:[-–]\\d+)?\\b`,
  'gi'
);

// ---------------------------------------------------------------------------
// String utilities
// ---------------------------------------------------------------------------

function normalizeCitationToken(citation: string): string {
  return citation.trim().replace(TRAILING_PUNCT_RE, '').replace(WHITESPACE_RE, ' ');
}

function removeAllOccurrences(value: string, target: string): string {
  if (!target) return value;
  const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(target)}(?![:\\d])`, 'gi');
  return value.replace(pattern, '');
}

function stripBracketedCitationSegments(
  content: string,
  citation: string,
  opening: string,
  closing: string,
  whitelist: Set<string>
): string {
  if (!citation) return content;
  let result = content;
  let searchStart = 0;

  while (searchStart < result.length) {
    const citationIndex = result.indexOf(citation, searchStart);
    if (citationIndex === -1) break;

    const openingIndex = result.lastIndexOf(opening, citationIndex);
    if (openingIndex !== -1) {
      const firstClosingAfterOpening = result.indexOf(closing, openingIndex);
      if (firstClosingAfterOpening !== -1 && firstClosingAfterOpening < citationIndex) {
        searchStart = citationIndex + citation.length;
        continue;
      }
    }

    const closingIndex = result.indexOf(closing, citationIndex + citation.length);
    if (openingIndex !== -1 && closingIndex !== -1) {
      const segment = result.slice(openingIndex + 1, closingIndex);
      const segmentCitations = extractCitations(segment);
      const hasValidCitation =
        whitelist.size > 0 && segmentCitations.some((c) => isAllowedCitation(c, whitelist));
      if (segment.includes(citation) && !hasValidCitation) {
        result = `${result.slice(0, openingIndex)}${result.slice(closingIndex + 1)}`;
        searchStart = openingIndex;
        continue;
      }
    }
    searchStart = citationIndex + citation.length;
  }
  return result;
}

function stripEmptyCitationDelimiters(content: string): string {
  let result = content;
  for (let i = 0; i < 4; i += 1) {
    const next = result.replace(EMPTY_PARENS_RE, '');
    if (next === result) break;
    result = next;
  }
  return result;
}

function cleanupPostScrubWhitespace(value: string): string {
  return value
    .replace(MULTI_SPACE_RE, ' ')
    .replace(MULTI_NEWLINE_RE, '\n\n')
    .replace(SPACE_BEFORE_PUNCT_RE, '$1')
    .trim();
}

// ---------------------------------------------------------------------------
// Citation validation
// ---------------------------------------------------------------------------

function buildCitationWhitelistSet(verses: VerseContext[]): Set<string> {
  const whitelist = new Set<string>();
  for (const citation of buildCitationWhitelist(verses)) {
    const normalized = normalizeCitationToken(citation);
    if (normalized) whitelist.add(normalized.toLowerCase());
  }
  return whitelist;
}

function extractCitations(content: string): string[] {
  const matches = content.match(CITATION_EXTRACT_RE);
  return matches ? matches.map((match) => normalizeCitationToken(match)) : [];
}

function isAllowedCitation(citation: string, whitelist: Set<string>): boolean {
  const normalized = normalizeCitationToken(citation);
  if (!normalized) return true;
  const expanded = expandCitationReference(normalized);
  return whitelist.has(normalized.toLowerCase()) || whitelist.has(expanded.toLowerCase());
}

/**
 * Removes any bible citations from `content` that are not in the retrieved verses whitelist.
 * Also cleans up empty brackets and structural whitespace left by removals.
 */
export function scrubInvalidCitations(content: string, verses: VerseContext[]): string {
  const whitelist = buildCitationWhitelistSet(verses);
  const citations = extractCitations(content);
  if (citations.length === 0) return content;

  const invalidCitations = whitelist.size === 0
    ? Array.from(new Set(citations))
    : Array.from(new Set(citations.filter((citation) => !isAllowedCitation(citation, whitelist))));

  if (invalidCitations.length === 0) return content;

  let sanitized = content;
  for (const citation of invalidCitations) {
    sanitized = stripBracketedCitationSegments(sanitized, citation, '(', ')', whitelist);
    sanitized = stripBracketedCitationSegments(sanitized, citation, '[', ']', whitelist);
    sanitized = removeAllOccurrences(sanitized, citation);
  }

  sanitized = stripEmptyCitationDelimiters(sanitized);
  sanitized = cleanupPostScrubWhitespace(sanitized);

  console.info(JSON.stringify({
    event: 'citation_whitelist_enforced',
    removedCitations: invalidCitations,
    allowedCitations: Array.from(whitelist),
  }));

  return sanitized;
}
