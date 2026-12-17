/**
 * Request validation for POST /api/chat.
 *
 * Parses the raw request body, normalises messages, and extracts the query,
 * translation, and conversation history. All errors are returned as typed
 * results so the route handler can produce well-formed HTTP responses.
 */

import {
  normalizeTranslation,
  type ChatTurn,
  type SupportedTranslation,
  type TranslationCode,
} from '../../lib/canon';

export { normalizeTranslation, type ChatTurn as NormalizedMessage, type SupportedTranslation, type TranslationCode };

/** Input bounds to prevent cost-DoS via oversized payloads. */
export const MAX_QUERY_CHARS = 2000;
export const MAX_MESSAGE_CHARS = 4000;
export const MAX_HISTORY_MESSAGES = 10;
export const MAX_HISTORY_CHARS = 8000;

export type ParsedChatRequest = {
  query: string;
  requestedTranslation: SupportedTranslation;
  modelHistory: ChatTurn[];
  lastUserIndex: number;
};

export type ChatRequestValidationError =
  | { type: 'missing_query' }
  | { type: 'too_large'; detail: string }
  | { type: 'bad_body' };

export type ChatRequestValidationResult =
  | { ok: true; value: ParsedChatRequest }
  | { ok: false; error: ChatRequestValidationError };

/** Extracts a plain text string from a single raw message object. */
function extractMessageContent(
  message: { role?: string; content?: unknown; parts?: Array<{ type?: string; text?: string }> }
): { role: 'system' | 'assistant' | 'user'; content: string } | null {
  const role = message?.role;
  if (role !== 'system' && role !== 'assistant' && role !== 'user') return null;

  let rawContent: string | null = null;
  if (typeof message.content === 'string') {
    rawContent = message.content.trim() ? message.content : null;
  } else if (Array.isArray(message.content)) {
    const text = message.content
      .map((part: { type?: string; text?: string }) => (part?.type === 'text' ? part.text || '' : ''))
      .join('');
    rawContent = text.trim() ? text : null;
  } else if (Array.isArray(message.parts)) {
    const text = (message.parts as Array<{ type?: string; text?: string }>)
      .map((part) => (part?.type === 'text' ? part.text || '' : ''))
      .join('');
    rawContent = text.trim() ? text : null;
  }

  if (!rawContent) return null;
  // Bound single-message size to prevent context-overflow / cost-DoS.
  const content = rawContent.length > MAX_MESSAGE_CHARS ? rawContent.slice(0, MAX_MESSAGE_CHARS) : rawContent;
  return { role, content };
}

/**
 * Parses and validates a raw chat API request body.
 * Returns a typed result — no exceptions thrown.
 */
export function parseChatRequest(
  body: unknown,
  req: Request
): ChatRequestValidationResult {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, error: { type: 'bad_body' } };
  }

  const { messages, translation } = body as Record<string, unknown>;

  // Fast query-string translation parsing without full URL/origin derivation.
  let queryTranslation: string | null = null;
  const queryIdx = req.url.indexOf('?');
  if (queryIdx !== -1) {
    const searchParams = new URLSearchParams(req.url.slice(queryIdx + 1));
    queryTranslation = searchParams.get('translation') || searchParams.get('trans');
  }
  const headerTranslation = req.headers.get('x-translation') || req.headers.get('x-bible-translation');

  if (!Array.isArray(messages)) {
    return { ok: false, error: { type: 'bad_body' } };
  }
  const rawMessages = messages;
  const normalizedMessages = rawMessages
    .map(extractMessageContent)
    .filter((m): m is ChatTurn => m !== null);

  let lastUserIndex = -1;
  let lastUserMessage: ChatTurn | undefined;
  for (let i = normalizedMessages.length - 1; i >= 0; i -= 1) {
    if (normalizedMessages[i].role === 'user') {
      lastUserIndex = i;
      lastUserMessage = normalizedMessages[i];
      break;
    }
  }

  if (!lastUserMessage) return { ok: false, error: { type: 'missing_query' } };

  const rawQuery = lastUserMessage.content.trim();
  if (!rawQuery) return { ok: false, error: { type: 'missing_query' } };
  if (rawQuery.length > MAX_QUERY_CHARS) {
    return { ok: false, error: { type: 'too_large', detail: `query exceeds ${MAX_QUERY_CHARS} chars` } };
  }
  const query = rawQuery;

  const rawTranslation =
    typeof translation === 'string' && translation.trim()
      ? translation
      : queryTranslation || headerTranslation;

  const requestedTranslation = normalizeTranslation(rawTranslation);
  // Strip client-supplied `system` messages at the trust boundary so they never
  // enter history hashes, classifier inputs, or LLM playback messages.
  let modelHistory = lastUserIndex > 0
    ? normalizedMessages.slice(0, lastUserIndex).filter((m) => m.role !== 'system')
    : [];
  // Valid conversation history starts with a user turn. Drop leading
  // assistant turns from malformed client histories; assistant-leading
  // history primes the model to continue as the assistant and was used to
  // elicit system-prompt disclosure.
  const firstHistoryUserIndex = modelHistory.findIndex((m) => m.role === 'user');
  modelHistory = firstHistoryUserIndex === -1 ? [] : modelHistory.slice(firstHistoryUserIndex);

  // Bound history: keep most recent messages and enforce total char budget.
  if (modelHistory.length > MAX_HISTORY_MESSAGES) {
    modelHistory = modelHistory.slice(modelHistory.length - MAX_HISTORY_MESSAGES);
  }
  let totalHistoryChars = modelHistory.reduce((sum, m) => sum + m.content.length, 0);
  while (modelHistory.length > 0 && totalHistoryChars > MAX_HISTORY_CHARS) {
    const removed = modelHistory.shift();
    totalHistoryChars -= removed?.content.length ?? 0;
  }

  return {
    ok: true,
    value: { query, requestedTranslation, modelHistory, lastUserIndex },
  };
}
