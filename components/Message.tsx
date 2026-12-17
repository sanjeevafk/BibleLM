import React from 'react';
import { Icon } from './Icon';
import type { VerseContext } from '@/lib/bible-fetch';
import {
  normalizeOriginalLanguageEntries,
  type StructuredChatResponse,
  type StructuredVerseResponse,
} from '@/lib/verse-response';
import { MessageContent } from './MessageContent';
import { MessageCitations, type VerseBlock } from './MessageCitations';
import { messageText, type ChatMessage, type ChatMessageMetadata } from './chat-types';
import { normalizeBookCode } from '@/lib/canon';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const BOOK_TOKEN_RE = /^(?:[1-3]|[A-Za-z][A-Za-z.]*)$/;
const MAX_BOOK_WORDS = 4;
const QUOTE_START_RE = /^["'\u2018\u2019\u201C\u201D]/;
const REF_START_RE = /^(?:\d\s+)?[A-Za-z]{2,}\.?\s+\d+:\d+/;
const LINE_SPLIT_RE = /\r?\n/;
const LEADING_DASHES_RE = /^-+\s*/;
const NON_WS_START_RE = /^\S/;
const ORIG_XML_RE = /<orig word="([^"]*)" translit="([^"]*)" strongs="([^"]*)" gloss="([^"]*)"(?: morph="([^"]*)")? \/>/g;
const INDENT_RE = /^(\s*)/;
const ORIG_LINE_REF_RE = /([A-Z0-9]{3})\s+(\d+):(\d+)/i;
const ORIG_DETAILS_HEADER_RE = /\*\*Original (?:key words|language details):\*\*/i;
const WORD_PAREN_RE = /^(.+?)\s*\((.+)\)\s*$/;
const STRONGS_TAG_RE = /Strong's\s+([A-Z]?\d+)/i;
const STRONGS_ONLY_RE = /\b([HG]\d+)\b/i;
const MORPH_RE = /Morph:\s*([A-Za-z0-9/-]+)/i;
const GLOSS_DASH_RE = /-\s*(.+)$/;
const MORPH_SUFFIX_RE = /Morph:.*$/i;
const TRAILING_PUNCT_RE = /[,;]\s*$/g;
const TRANSLIT_TRIM_RE = /[\s,;]+$/g;

function getMessageText(message: ChatMessage): string {
  return messageText(message);
}

function cleanBookToken(token: string): string {
  return token.replace(/^[^A-Za-z0-9]+/, '').replace(/[^A-Za-z0-9.]+$/, '');
}
/**
 * Extracts the first valid Bible reference from a block, validating the book
 * portion against the canonical registry so leading prose ("See John 3:16",
 * "Read in John 3:16") is not swallowed into the reference.
 */
export function extractReference(lines: string[]): string | null {
  const joined = lines.join(' ');
  const candidateRe = /\b(\d+):(\d+)(?:[-\u2013]\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = candidateRe.exec(joined)) !== null) {
    const before = joined.slice(0, match.index).trimEnd();
    const tokens = before.split(/\s+/).filter(Boolean);
    const collected: string[] = [];
    for (let i = tokens.length - 1; i >= 0 && collected.length < MAX_BOOK_WORDS; i -= 1) {
      const token = cleanBookToken(tokens[i]);
      if (!token || !BOOK_TOKEN_RE.test(token)) break;
      collected.unshift(token);
    }
    for (let count = collected.length; count >= 1; count -= 1) {
      const bookParts = collected.slice(collected.length - count);
      if (normalizeBookCode(bookParts.join(' '))) {
        return `${bookParts.join(' ')} ${match[0].replace('\u2013', '-')}`;
      }
    }
  }
  return null;
}

function stripOuterQuotes(text: string): string {
  const trimmed = text.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\u201c') && trimmed.endsWith('\u201d'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function shortenQuote(text: string, max = 90): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}\u2026`;
}

// Exported for unit tests.
export function isVerseStartLine(value: string): boolean {
  const trimmed = value.trimStart();
  const lower = trimmed.toLowerCase();

  // Must be a list item.
  if (!trimmed.startsWith('- ')) return false;

  // Exclusions checked first.
  if (
    lower.startsWith('- reference') ||
    lower.startsWith('- **original key words') ||
    lower.startsWith('- **original language details') ||
    lower.startsWith('- hebrew:') ||
    lower.startsWith('- greek:') ||
    lower.startsWith('- meaning:') ||
    lower.startsWith('- original key words') ||
    lower.startsWith('- original language details')
  ) {
    return false;
  }

  // Stricter positive check: the content after '- ' must either
  //   (a) open with a quotation mark  — e.g. - "In the beginning…"
  //   (b) begin with a recognisable verse reference — e.g. - JHN 3:16 or - 1 Cor 13:4
  const rest = trimmed.slice(2); // drop '- '
  const startsWithQuote = QUOTE_START_RE.test(rest);
  // Optional leading digit (e.g. "1 ") for numbered books, then 2+ letter book name,
  // optional period, space, chapter digits, colon, verse digits.
  const startsWithReference = REF_START_RE.test(rest);

  return startsWithQuote || startsWithReference;
}

function parseVerseBlocks(content: string): {
  preamble: string;
  blocks: VerseBlock[];
  postamble: string;
} {
  const lines = content.split(LINE_SPLIT_RE);
  const preambleLines: string[] = [];
  const postambleLines: string[] = [];
  const blocks: VerseBlock[] = [];
  let i = 0;
  let inVerseSection = false;

  while (i < lines.length) {
    const line = lines[i];
    const isVerseStart = isVerseStartLine(line);
    if (!isVerseStart) {
      if (!inVerseSection) {
        preambleLines.push(line);
      } else {
        postambleLines.push(line);
      }
      i += 1;
      continue;
    }

    inVerseSection = true;
    const blockLines: string[] = [line];
    i += 1;

    while (i < lines.length) {
      const next = lines[i];
      if (isVerseStartLine(next)) break;
      if (!next.trim()) {
        blockLines.push(next);
        i += 1;
        continue;
      }
      if (NON_WS_START_RE.test(next) && !next.startsWith('- ') && !next.startsWith('* ')) break;
      blockLines.push(next);
      i += 1;
    }

    const quoteLine = blockLines[0].replace(LEADING_DASHES_RE, '').trim();
    const cleanedQuote = stripOuterQuotes(quoteLine);
    const blockReference = extractReference(blockLines);
    const markdownLines = [...blockLines];
    markdownLines[0] = quoteLine;

    blocks.push({
      id: `${blockReference || 'verse'}-${blocks.length + 1}`,
      reference: blockReference,
      shortQuote: shortenQuote(cleanedQuote),
      markdown: markdownLines.join('\n').trim(),
    });

    if (
      i < lines.length &&
      lines[i] &&
      NON_WS_START_RE.test(lines[i]) &&
      !lines[i].startsWith('- ') &&
      !lines[i].startsWith('* ')
    ) {
      postambleLines.push(...lines.slice(i));
      break;
    }
  }

  return {
    preamble: preambleLines.join('\n').trim(),
    blocks,
    postamble: postambleLines.join('\n').trim(),
  };
}

/**
 * Splits raw-parsed verse blocks for mid-stream rendering. A block counts
 * as terminated only once its reference line (quote + reference) has fully
 * arrived; anything still streaming stays as plain text so citation cards
 * never pop in, reshape, or reorder mid-stream. Exported for unit tests.
 */
export function partitionStreamingBlocks<T extends { reference: string | null; shortQuote: string }>(
  blocks: T[]
): { terminated: T[]; pending: T[] } {
  const terminated: T[] = [];
  const pending: T[] = [];
  for (const block of blocks) {
    if (block.reference && block.shortQuote.trim().length > 0) {
      terminated.push(block);
    } else {
      pending.push(block);
    }
  }
  return { terminated, pending };
}

function buildBlocksFromMetadata(verses: VerseContext[]): VerseBlock[] {
  return verses
    .filter((verse) => Boolean(verse?.text && verse?.reference))
    .map((verse, index) => {
      const originalLanguage = normalizeOriginalLanguageEntries(verse.original).slice(0, 8);
      const originalLines = originalLanguage.map((entry) => {
        const language = entry.strongs.toUpperCase().startsWith('H') ? 'Hebrew' : 'Greek';
        const label = entry.transliteration
          ? `${language}: ${entry.word} (${entry.strongs}; ${entry.transliteration})`
          : `${language}: ${entry.word} (${entry.strongs})`;
        return `- ${label}\n  Meaning: ${entry.meaning}`;
      });

      const markdownParts = [
        `"${verse.text}"`,
        `- **${verse.reference}${verse.translation ? ` (${verse.translation})` : ''}**`,
      ];

      if (originalLines.length > 0) {
        markdownParts.push('**Original language details:**');
        markdownParts.push(...originalLines);
      }

      return {
        id: `${verse.reference}-${index + 1}`,
        reference: verse.reference,
        shortQuote: shortenQuote(stripOuterQuotes(verse.text)),
        markdown: markdownParts.join('\n'),
        verseText: verse.text,
        translation: verse.translation,
        originalLanguage,
        peshitta: verse.peshitta,
      };
    });
}

function buildBlocksFromStructuredResponse(sections: StructuredVerseResponse[]): VerseBlock[] {
  return sections
    .filter((section) => Boolean(section?.verse?.reference && section?.verse?.text))
    .map((section, index) => ({
      id: `${section.verse.reference}-${index + 1}`,
      reference: section.verse.reference,
      shortQuote: shortenQuote(stripOuterQuotes(section.verse.text)),
      markdown: `"${section.verse.text}"\n- **${section.verse.reference}${section.verse.translation ? ` (${section.verse.translation})` : ''}**`,
      verseText: section.verse.text,
      translation: section.verse.translation,
      analysisSummary: section.analysis?.summary,
      originalLanguage: section.original_language,
      peshitta: section.peshitta,
    }));
}

/** Preprocesses message text: converts XML `<orig />` blocks and inline original-language
 *  list items into markdown `orig|…` code tokens that MessageContent can render. */
function preprocessContent(text: string): string {
  const xmlProcessed = text.replace(ORIG_XML_RE, (_, word, translit, strongs, gloss, morph) => {
    return '```orig|~|' + word + '|~|' + (translit || '') + '|~|' + strongs + '|~|' + (gloss || '') + '|~|' + (morph || '') + '|~|```';
  });

  const lines = xmlProcessed.split(LINE_SPLIT_RE);
  let inOriginalBlock = false;
  let currentRef = '';

  const outLines = lines.map((line) => {
    const indentMatch = line.match(INDENT_RE);
    const indent = indentMatch ? indentMatch[1] : '';
    const trimmedLine = line.trim();
    const refMatch = trimmedLine.match(ORIG_LINE_REF_RE);
    if (refMatch) {
      currentRef = `${refMatch[1].toUpperCase()} ${refMatch[2]}:${refMatch[3]}`;
    }

    if (ORIG_DETAILS_HEADER_RE.test(trimmedLine)) {
      inOriginalBlock = true;
      return line;
    }

    if (inOriginalBlock && (trimmedLine === '' || trimmedLine.startsWith('- "'))) {
      inOriginalBlock = false;
      return line;
    }

    if (!inOriginalBlock) return line;
    if (!trimmedLine.startsWith('- ')) return line;

    const content = trimmedLine.slice(2).trim();
    const match = content.match(WORD_PAREN_RE);
    if (!match) return line;

    let word = match[1].trim();
    if (word.startsWith('[') && word.endsWith(']')) word = word.slice(1, -1);

    const details = match[2];
    const strongsMatch = details.match(STRONGS_TAG_RE) ?? details.match(STRONGS_ONLY_RE);
    if (!strongsMatch) return line;

    const strongs = strongsMatch[1];
    const morphMatch = details.match(MORPH_RE);
    const glossMatch = details.match(GLOSS_DASH_RE);
    let gloss = glossMatch ? glossMatch[1].trim() : '';
    if (gloss.startsWith('[') && gloss.endsWith(']')) gloss = gloss.slice(1, -1);
    if (morphMatch) gloss = gloss.replace(MORPH_SUFFIX_RE, '').trim();
    gloss = gloss.replace(TRAILING_PUNCT_RE, '').trim();

    const beforeStrongs = details.split(strongsMatch[0])[0] || '';
    const translit = beforeStrongs.replace(TRANSLIT_TRIM_RE, '').trim();
    const morph = morphMatch ? morphMatch[1] : '';
    return indent + '- ```orig|~|' + word + '|~|' + translit + '|~|' + strongs + '|~|' + gloss + '|~|' + morph + '|~|' + (morph ? '' : currentRef) + '```';
  });

  return outLines.join('\n');
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const Message = React.memo(function Message({
  message,
  onExploreVerse,
  isStreaming = false,
}: {
  message: ChatMessage;
  onExploreVerse?: (reference: string) => void;
  /** True while this assistant message is still streaming in. */
  isStreaming?: boolean;
}) {
  const isUser = message.role === 'user';
  const [copied, setCopied] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  const messageText = getMessageText(message);
  const metadata = message.metadata as ChatMessageMetadata | undefined;
  const verses = metadata?.verses;
  const structuredResponse = metadata?.response;

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const structuredSections = React.useMemo(() => {
    if (isUser || !Array.isArray(structuredResponse?.sections)) return [];
    return structuredResponse.sections.filter(
      (section: StructuredVerseResponse) => Boolean(section?.verse?.reference && section?.verse?.text)
    );
  }, [isUser, structuredResponse]);

  const metadataVerses = React.useMemo(() => {
    if (isUser || !Array.isArray(verses)) return [];
    return verses.filter((verse): verse is VerseContext => Boolean(verse?.reference && verse?.text));
  }, [isUser, verses]);

  const handleCopy = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(messageText).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };

  const processedContent = React.useMemo(
    () => (isUser ? messageText : preprocessContent(messageText)),
    [isUser, messageText]
  );

  const hasCompleteBlocks = structuredSections.length > 0 || metadataVerses.length > 0;

  const { preamble, blocks, postamble } = React.useMemo(
    () => (isUser ? { preamble: messageText, blocks: [], postamble: '' } : parseVerseBlocks(processedContent)),
    [isUser, messageText, processedContent]
  );

  const fallbackSummary = isUser ? '' : (structuredResponse?.analysis?.summary?.trim() || '');

  const verseBlocks = React.useMemo(() => {
    if (structuredSections.length > 0) return buildBlocksFromStructuredResponse(structuredSections);
    if (blocks.length > 0) return blocks;
    if (metadataVerses.length > 0) return buildBlocksFromMetadata(metadataVerses);
    return [];
  }, [blocks, metadataVerses, structuredSections]);

  // Mid-stream, only fully terminated raw-markdown blocks become cards.
  // Structured/metadata blocks arrive complete, so they render immediately.
  const { terminated: streamedBlocks, pending: pendingBlocks } = React.useMemo(
    () => (hasCompleteBlocks ? { terminated: [], pending: [] } : partitionStreamingBlocks(blocks)),
    [blocks, hasCompleteBlocks]
  );
  const cardBlocks = isStreaming && !hasCompleteBlocks ? streamedBlocks : verseBlocks;
  const pendingMarkdown = React.useMemo(() => {
    if (!isStreaming || hasCompleteBlocks || pendingBlocks.length === 0) return '';
    return pendingBlocks.map((block) => block.markdown).join('\n\n');
  }, [isStreaming, hasCompleteBlocks, pendingBlocks]);

  const topSummary = preamble || fallbackSummary;
  const showPostamble = Boolean(postamble && (preamble || postamble !== fallbackSummary));

  return (
    <div className={`message-row${isUser ? ' message-row--user' : ''}`}>
      <div className={`message-bubble ${isUser ? 'message-bubble--user' : 'message-bubble--assistant'}`}>
        <div className="message-text">
          {topSummary && (
            <MessageContent content={topSummary} />
          )}

          {!isUser && (
            <MessageCitations
              blocks={cardBlocks}
              preamble={preamble}
              fallbackSummary={fallbackSummary}
              onExplore={onExploreVerse}
            />
          )}

          {pendingMarkdown && (
            <MessageContent content={pendingMarkdown} />
          )}

          {showPostamble && (
            <div className="message-postamble">
              <MessageContent content={postamble} />
            </div>
          )}
        </div>

        {!isUser && (
          <div className="message-actions">
            <button
              type="button"
              className="button button--ghost button--small message-copy"
              onClick={handleCopy}
              title="Copy whole response"
              aria-label="Copy whole response"
            >
              {copied ? <Icon name="check" /> : <Icon name="copy" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
