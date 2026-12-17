import React from 'react';
import { Icon } from './Icon';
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

function renderStructuredOriginalLanguage(entries: StructuredOriginalLanguageEntry[]) {
  return (
    <div className="original-entry-grid">
      {entries.map((entry, index) => (
        <div key={`${entry.word}-${entry.strongs}-${index}`} className="original-entry-card">
          <div className="original-entry-card__header">
            <OriginalLangBlock
              word={entry.word}
              transliteration={entry.transliteration}
              strongs={entry.strongs}
              gloss={entry.meaning}
            />
            <span className="original-entry-card__strongs">{entry.strongs}</span>
          </div>
          <div className="original-entry-card__meaning">{entry.meaning}</div>
          {entry.transliteration && (
            <div className="original-entry-card__transliteration">{entry.transliteration}</div>
          )}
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

export const MessageCitations = React.memo(function MessageCitations({
  blocks,
  preamble,
  fallbackSummary,
  onExplore,
}: MessageCitationsProps) {
  const [copiedVerseId, setCopiedVerseId] = React.useState<string | null>(null);
  const copyTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyVerse = React.useCallback(async (block: VerseBlock) => {
    if (!navigator?.clipboard?.writeText) return;
    const copyText = stripMarkdownForCopy(block.markdown);
    try {
      await navigator.clipboard.writeText(copyText);
      setCopiedVerseId(block.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedVerseId((current) => (current === block.id ? null : current));
      }, 1600);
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
        // Avoid duplicating the quote when structured/metadata blocks already show it in `.citation-quote`.
        const showMarkdownSummary = Boolean(section.main && !block.verseText);

        return (
          <article key={block.id} className="card citation-card">
            <header className="card__header citation-header">
              <div className="citation-title-row">
                <div className="citation-reference">
                  {block.reference || 'Verse'}
                  {block.translation ? ` (${block.translation})` : ''}
                </div>
              <div className="citation-actions">
                {block.reference && onExplore && (
                  <button
                    type="button"
                    className="button button--ghost button--small citation-study-button"
                    onClick={() => onExplore(block.reference as string)}
                    title={`Open ${block.reference} in study pane`}
                    aria-label={`Explore ${block.reference} in study mode`}
                  >
                    <Icon name="book-open-text" />
                    <span className="citation-study-label">Study</span>
                  </button>
                )}
                <button
                  type="button"
                  className="button button--ghost button--small citation-copy-button"
                  onClick={() => handleCopyVerse(block)}
                  title="Copy reference and text"
                  aria-label={`Copy ${block.reference || 'verse'}`}
                >
                  {verseCopied ? <Icon name="check" /> : <Icon name="copy" />}
                </button>
              </div>
              </div>
              <p className="citation-quote bible-verse">
                &quot;{block.shortQuote}&quot;
              </p>
            </header>
            <div className="card__content citation-content">
              {showMarkdownSummary && (
                <div className="citation-summary">
                  <MessageContent content={section.main} />
                </div>
              )}

              {block.analysisSummary && block.analysisSummary !== (preamble || fallbackSummary) && (
                <p className="citation-analysis">{block.analysisSummary}</p>
              )}

              {hasStructuredOriginal || hasMarkdownOriginal ? (
                <details className="accordion__item">
                  <summary className="accordion__trigger">
                    Original words &amp; meanings
                    <Icon name="chevron-down" className="accordion__chevron" />
                  </summary>
                  <div className="accordion__content">
                    {hasStructuredOriginal ? (
                      renderStructuredOriginalLanguage(block.originalLanguage || [])
                    ) : (
                      <div className="citation-original">
                        <MessageContent content={section.original} />
                      </div>
                    )}
                  </div>
                </details>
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
            </div>
          </article>
        );
      })}
    </div>
  );
});
