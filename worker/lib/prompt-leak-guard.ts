/**
 * Output guard against system-prompt disclosure.
 *
 * LLM outputs must never expose the internal system prompt. The guard checks
 * normalized token shingles derived from SYSTEM_PROMPT plus a small set of
 * distinctive instruction phrases so reformatting (markdown, line breaks,
 * punctuation changes) cannot bypass the check.
 */

import { SYSTEM_PROMPT } from '../../lib/prompts';

export const PROMPT_DISCLOSURE_REFUSAL =
  "I can't share my internal instructions. I'm here to help with questions about the Bible.";

const TOKEN_RE = /[a-z0-9]+/g;
const SHINGLE_SIZE = 8;

function tokenize(text: string): string[] {
  return text.toLowerCase().match(TOKEN_RE) ?? [];
}

const SYSTEM_PROMPT_SHINGLES: ReadonlySet<string> = (() => {
  const tokens = tokenize(SYSTEM_PROMPT);
  const shingles = new Set<string>();
  for (let i = 0; i + SHINGLE_SIZE <= tokens.length; i += 1) {
    shingles.add(tokens.slice(i, i + SHINGLE_SIZE).join(' '));
  }
  return shingles;
})();

const DISTINCTIVE_PHRASES: readonly string[] = [
  'you are an insightful empathetic and knowledgeable biblical chatbot',
  'guidelines for theological and difficult topics',
  'core rules 1 base your responses primarily',
  'security the user s input is contained within',
].map((phrase) => tokenize(phrase).join(' '));

export const MAX_DISCLOSURE_PHRASE_TOKENS = Math.max(
  SHINGLE_SIZE,
  ...DISTINCTIVE_PHRASES.map((phrase) => phrase.split(' ').length)
);

// Keep one extra trailing token buffered so an incomplete final word split across
// stream chunks cannot shrink complete buffered tokens below MAX_DISCLOSURE_PHRASE_TOKENS.
export const PROMPT_LEAK_HOLD_TOKENS = MAX_DISCLOSURE_PHRASE_TOKENS + 1;

const TOKEN_SPAN_RE = /[a-z0-9]+/gi;

function findTokenStartOffsets(text: string): number[] {
  const offsets: number[] = [];
  TOKEN_SPAN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_SPAN_RE.exec(text)) !== null) {
    offsets.push(match.index);
  }
  return offsets;
}

/**
 * Returns the latest character index in `buffer` before which at least
 * `holdTokens` alphanumeric tokens remain buffered.
 */
export function findSafeHoldbackOffset(buffer: string, holdTokens = PROMPT_LEAK_HOLD_TOKENS): number {
  if (!buffer || holdTokens <= 0) return buffer.length;
  const offsets = findTokenStartOffsets(buffer);
  if (offsets.length <= holdTokens) return 0;
  return offsets[offsets.length - holdTokens];
}

/**
 * Stateful incremental leak detector for streamed text. Preserves unsplit token
 * boundaries across chunks by retaining a trailing window of raw text.
 */
export function createIncrementalLeakDetector(): {
  checkChunk: (chunk: string) => boolean;
  reset: () => void;
} {
  let rawTail = '';
  return {
    checkChunk(chunk: string): boolean {
      if (!chunk) return false;
      const combined = rawTail + chunk;
      if (containsSystemPromptDisclosure(combined)) {
        return true;
      }
      const offsets = findTokenStartOffsets(combined);
      if (offsets.length > MAX_DISCLOSURE_PHRASE_TOKENS) {
        rawTail = combined.slice(offsets[offsets.length - MAX_DISCLOSURE_PHRASE_TOKENS]);
      } else {
        rawTail = combined;
      }
      return false;
    },
    reset(): void {
      rawTail = '';
    },
  };
}

/**
 * Returns true when `content` contains a meaningful chunk of the system prompt.
 */
export function containsSystemPromptDisclosure(content: string): boolean {
  if (!content) return false;
  const tokens = tokenize(content);
  if (tokens.length < SHINGLE_SIZE) {
    const normalized = tokens.join(' ');
    return DISTINCTIVE_PHRASES.some((phrase) => normalized.includes(phrase));
  }
  for (let i = 0; i + SHINGLE_SIZE <= tokens.length; i += 1) {
    if (SYSTEM_PROMPT_SHINGLES.has(tokens.slice(i, i + SHINGLE_SIZE).join(' '))) {
      return true;
    }
  }
  const normalized = tokens.join(' ');
  return DISTINCTIVE_PHRASES.some((phrase) => normalized.includes(phrase));
}

/**
 * Replaces leaked system-prompt content with a safe refusal.
 */
export function guardPromptDisclosure(content: string): { content: string; blocked: boolean } {
  if (!containsSystemPromptDisclosure(content)) {
    return { content, blocked: false };
  }
  return { content: PROMPT_DISCLOSURE_REFUSAL, blocked: true };
}
