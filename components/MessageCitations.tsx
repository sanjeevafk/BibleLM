'use client';

import React from 'react';
import { Icon } from './Icon';
import { Button } from '@/components/ui/button';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { OriginalLangBlock } from './OriginalLangBlock';
import type { StructuredOriginalLanguageEntry } from '@/lib/verse-response';
import { MessageContent } from './MessageContent';

export type VerseBlock = {
  id: string;
  reference: string | null;
  shortQuote: string;
  markdown: string;
  verseText?: string;
  translation?: string;
  analysisSummary?: string;
  originalLanguage?: StructuredOriginalLanguageEntry[];
  peshitta?: string;
};

function splitOriginalLanguageSection(markdown: string): { main: string; original: string } {
  const lines = markdown.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => /\*\*Original (?:key words|language details):\*\*/i.test(line.trim()));
  if (startIndex === -1) {
    return { main: markdown.trim(), original: '' };
  }
  const main = lines.slice(0, startIndex).join('\n').trim();
  const original = lines.slice(startIndex).join('\n').trim();
  return { main, original };
}

function hasMeaningfulOriginalLanguageMarkdown(markdown: string): boolean {
  const normalized = markdown
    .replace(/\*\*Original (?:key words|language details):\*\*/gi, '')
    .replace(/[-*]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Boolean(normalized);
}

function hasStructuredOriginalLanguageEntries(entries: StructuredOriginalLanguageEntry[] | undefined): boolean {
  return Array.isArray(entries) && entries.length > 0 && entries.some((e) => Boolean(e?.word && e?.strongs));
}

function stripMarkdownForCopy(text: string): string {
  return text.replace(/\*\*|\*|__|_|`|~~|#|> /g, '');
}

function renderStructuredOriginalLanguage(entries: StructuredOriginalLanguageEntry[], verseRef?: string) {
  return (
    <div className="original-entry-grid">
      {entries.map((entry, index) => (
        <div key={`${entry.word}-${entry.strongs}-${index}`} className="original-entry-card">
          <div>
            <div className="original-entry-card__header">
              <OriginalLangBlock
                word={entry.word}
                translit={entry.transliteration}
                strongs={entry.strongs}
                gloss={entry.meaning}
                verseRef={verseRef}
              />
              <span className="original-entry-card__strongs">{entry.strongs}</span>
            </div>
            <div className="original-entry-card__meaning">{entry.meaning}</div>
            {entry.transliteration && (
              <div className="original-entry-card__transliteration">{entry.transliteration}</div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

interface MessageCitationsProps {
  blocks: VerseBlock[];
  preamble?: string;
  fallbackSummary?: string;
  onExplore?: (reference: string) => void;
}

export function MessageCitations({ blocks, preamble, fallbackSummary, onExplore }: MessageCitationsProps) {
  const [copiedVerseId, setCopiedVerseId] = React.useState<string | null>(null);
  const handleCopyVerse = React.useCallback(async (block: VerseBlock) => {
    if (!navigator?.clipboard?.writeText) return;
    const copyText = stripMarkdownForCopy(block.markdown);
    try {
      await navigator.clipboard.writeText(copyText);
      setCopiedVerseId(block.id);
      setTimeout(() => setCopiedVerseId((current) => (current === block.id ? null : current)), 1600);
    } catch (err) {
      // Silently fail on clipboard rejection or log if preferred
      console.warn('Failed to copy verse:', err);
    }
  }, []);

  if (blocks.length === 0) return null;

  return (
    <div className="citation-list">
      {blocks.map((block) => {
        const section = splitOriginalLanguageSection(block.markdown);
        const hasStructuredOriginal = hasStructuredOriginalLanguageEntries(block.originalLanguage);
        const hasMarkdownOriginal = hasMeaningfulOriginalLanguageMarkdown(section.original);
        const verseCopied = copiedVerseId === block.id;

        return (
          <Card key={block.id} className="citation-card">
            <CardHeader className="citation-header">
              <div className="citation-title-row">
                <div className="citation-reference">
                  {block.reference || 'Verse'}
                </div>
              <div className="citation-actions">
                {block.reference && onExplore && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="citation-study-button"
                    onClick={() => onExplore(block.reference as string)}
                    title={`Open ${block.reference} in study pane`}
                    aria-label={`Explore ${block.reference} in study mode`}
                  >
                    <Icon name="book-open-text" />
                    <span className="citation-study-label">Study</span>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="citation-copy-button"
                  onClick={() => handleCopyVerse(block)}
                  title="Copy reference and text"
                >
                  {verseCopied ? <Icon name="check" /> : <Icon name="copy" />}
                </Button>
              </div>
              </div>
              <p className="citation-quote bible-verse">
                &quot;{block.shortQuote}&quot;
              </p>
            </CardHeader>
            <CardContent className="citation-content">
              {section.main && (
                <div className="citation-summary">
                  <MessageContent content={section.main} />
                </div>
              )}

              {block.analysisSummary && block.analysisSummary !== (preamble || fallbackSummary) && (
                <p className="citation-analysis">{block.analysisSummary}</p>
              )}

              {hasStructuredOriginal || hasMarkdownOriginal ? (
                <Accordion type="single" className="citation-accordion">
                  <AccordionItem value={`${block.id}-orig`}>
                    <AccordionTrigger className="citation-accordion__trigger">
                      Original Words &amp; Meanings
                    </AccordionTrigger>
                    <AccordionContent className="citation-accordion__content">
                      {hasStructuredOriginal ? (
                        renderStructuredOriginalLanguage(block.originalLanguage || [], block.reference || undefined)
                      ) : (
                        <div className="citation-original">
                          <MessageContent content={section.original} />
                        </div>
                      )}
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              ) : null}

              {block.peshitta && (
                <div className="peshitta-card">
                  <div className="peshitta-label">
                    <span>Syriac Peshitta (Aramaic NT)</span>
                  </div>
                  <p className="peshitta-text" dir="rtl">
                    {block.peshitta}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
