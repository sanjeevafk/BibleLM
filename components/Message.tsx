'use client';

import React from 'react';
import { Icon } from './Icon';
import { Button } from '@/components/ui/button';
import type { VerseContext } from '@/lib/bible-fetch';
import {
  normalizeOriginalLanguageEntries,
  type StructuredChatResponse,
  type StructuredVerseResponse,
} from '@/lib/verse-response';
import { MessageContent } from './MessageContent';
import { MessageCitations, type VerseBlock } from './MessageCitations';
import { messageText, type ChatMessage, type ChatMessageMetadata } from './chat-types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getMessageText(message: ChatMessage): string {
  return messageText(message);
}

function extractReference(lines: string[]): string | null {
  const joined = lines.join(' ');
  const match = joined.match(/([1-3]?[A-Z]{2,3}\s+\d+:\d+(?:[-\u2013]\d+)?)/);
  if (!match) return null;
  return match[1].replace('\u2013', '-');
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
  const startsWithQuote = /^["'\u2018\u2019\u201C\u201D]/.test(rest);
  // Optional leading digit (e.g. "1 ") for numbered books, then 2+ letter book name,
  // optional period, space, chapter digits, colon, verse digits.
  const startsWithReference = /^(?:\d\s+)?[A-Za-z]{2,}\.?\s+\d+:\d+/.test(rest);

  return startsWithQuote || startsWithReference;
}

function parseVerseBlocks(content: string): {
  preamble: string;
  blocks: VerseBlock[];
  postamble: string;
} {
  const lines = content.split(/\r?\n/);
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
      if (/^\S/.test(next) && !next.startsWith('- ') && !next.startsWith('* ')) break;
      blockLines.push(next);
      i += 1;
    }

    const quoteLine = blockLines[0].replace(/^-+\s*/, '').trim();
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
      /^\S/.test(lines[i]) &&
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
  const rx = /<orig word="([^"]*)" translit="([^"]*)" strongs="([^"]*)" gloss="([^"]*)"(?: morph="([^"]*)")? \/>/g;
  const xmlProcessed = text.replace(rx, (_, word, translit, strongs, gloss, morph) => {
    return '```orig|~|' + word + '|~|' + (translit || '') + '|~|' + strongs + '|~|' + (gloss || '') + '|~|' + (morph || '') + '|~|```';
  });

  const lines = xmlProcessed.split(/\r?\n/);
  let inOriginalBlock = false;
  let currentRef = '';

  const outLines = lines.map((line) => {
    const indentMatch = line.match(/^(\s*)/);
    const indent = indentMatch ? indentMatch[1] : '';
    const trimmedLine = line.trim();
    const refMatch = trimmedLine.match(/([A-Z0-9]{3})\s+(\d+):(\d+)/i);
    if (refMatch) {
      currentRef = `${refMatch[1].toUpperCase()} ${refMatch[2]}:${refMatch[3]}`;
    }

    if (/\*\*Original (?:key words|language details):\*\*/i.test(trimmedLine)) {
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
    const match = content.match(/^(.+?)\s*\((.+)\)\s*$/);
    if (!match) return line;

    let word = match[1].trim();
    if (word.startsWith('[') && word.endsWith(']')) word = word.slice(1, -1);

    const details = match[2];
    const strongsMatch = details.match(/Strong's\s+([A-Z]?\d+)/i);
    if (!strongsMatch) return line;

    const strongs = strongsMatch[1];
    const morphMatch = details.match(/Morph:\s*([A-Za-z0-9/]+)/i);
    const glossMatch = details.match(/-\s*(.+)$/);
    let gloss = glossMatch ? glossMatch[1].trim() : '';
    if (gloss.startsWith('[') && gloss.endsWith(']')) gloss = gloss.slice(1, -1);
    if (morphMatch) gloss = gloss.replace(/Morph:.*$/i, '').trim();
    gloss = gloss.replace(/[,;]\s*$/g, '').trim();

    const beforeStrongs = details.split(/Strong's\s+[A-Z]?\d+/i)[0] || '';
    const translit = beforeStrongs.replace(/[\s,]+$/g, '').trim();
    const morph = morphMatch ? morphMatch[1] : '';
    return indent + '- ```orig|~|' + word + '|~|' + translit + '|~|' + strongs + '|~|' + gloss + '|~|' + morph + '|~|' + (morph ? '' : currentRef) + '```';
  });

  return outLines.join('\n');
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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
  const messageText = getMessageText(message);
  const metadata = message.metadata as ChatMessageMetadata | undefined;
  const verses = metadata?.verses;
  const structuredResponse = metadata?.response ?? metadata?.metadata?.response;

  const structuredSections = React.useMemo(() => {
    if (!Array.isArray(structuredResponse?.sections)) return [];
    return structuredResponse.sections.filter(
      (section: StructuredVerseResponse) => Boolean(section?.verse?.reference && section?.verse?.text)
    );
  }, [structuredResponse]);

  const metadataVerses = React.useMemo(() => {
    if (!Array.isArray(verses)) return [];
    return verses.filter((verse): verse is VerseContext => Boolean(verse?.reference && verse?.text));
  }, [verses]);

  const handleCopy = () => {
    navigator.clipboard.writeText(messageText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const processedContent = React.useMemo(() => preprocessContent(messageText), [messageText]);

  const { preamble, blocks, postamble } = React.useMemo(
    () => parseVerseBlocks(processedContent),
    [processedContent]
  );

  const fallbackSummary = structuredResponse?.analysis?.summary?.trim() || '';

  const verseBlocks = React.useMemo(() => {
    if (structuredSections.length > 0) return buildBlocksFromStructuredResponse(structuredSections);
    if (blocks.length > 0) return blocks;
    if (metadataVerses.length > 0) return buildBlocksFromMetadata(metadataVerses);
    return [];
  }, [blocks, metadataVerses, structuredSections]);

  // Mid-stream, only fully terminated raw-markdown blocks become cards.
  // Structured/metadata blocks arrive complete, so they render immediately.
  const hasCompleteBlocks = structuredSections.length > 0 || metadataVerses.length > 0;
  const { terminated: streamedBlocks, pending: pendingBlocks } = React.useMemo(
    () => partitionStreamingBlocks(blocks),
    [blocks]
  );
  const cardBlocks = isStreaming && !hasCompleteBlocks ? streamedBlocks : verseBlocks;
  const pendingMarkdown = React.useMemo(() => {
    if (!isStreaming || hasCompleteBlocks || pendingBlocks.length === 0) return '';
    return pendingBlocks.map((block) => block.markdown).join('\n\n');
  }, [isStreaming, hasCompleteBlocks, pendingBlocks]);

  return (
    <div className={`message-row${isUser ? ' message-row--user' : ''}`}>
      <div className={`message-bubble ${isUser ? 'message-bubble--user' : 'message-bubble--assistant'}`}>
        <div className="message-text">
          {/* Preamble / analysis summary */}
          {(preamble || fallbackSummary) && (
            <MessageContent content={preamble || fallbackSummary} />
          )}

          {/* Citation cards (terminated blocks only while streaming) */}
          <MessageCitations
            blocks={cardBlocks}
            preamble={preamble}
            fallbackSummary={fallbackSummary}
            onExplore={onExploreVerse}
          />

          {/* In-flight partial verse text renders as standard text */}
          {pendingMarkdown && (
            <MessageContent content={pendingMarkdown} />
          )}

          {/* Postamble */}
          {postamble && (
            <div className="message-postamble">
              <MessageContent content={postamble} />
            </div>
          )}
        </div>

        {!isUser && (
          <div className="message-actions">
            <Button
              variant="ghost"
              size="sm"
              className="message-copy"
              onClick={handleCopy}
              title="Copy whole response"
              aria-label="Copy whole response"
            >
              {copied ? <Icon name="check" /> : <Icon name="copy" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
});
