'use client';

import React from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { fetchStrongsDetail, type StudyToken } from '@/lib/study-api';
import { cn } from '@/lib/utils';

type InterlinearWordTooltipProps = {
  token: StudyToken;
  className?: string;
};

/**
 * InterlinearWordTooltip — interactive lexical tooltip over original-language
 * tokens. Shows Strong's code, script, transliteration, morphology, and the
 * dictionary definition (lazy-fetched, cached).
 */
export const InterlinearWordTooltip = React.memo(function InterlinearWordTooltip({
  token,
  className,
}: InterlinearWordTooltipProps) {
  const [detail, setDetail] = React.useState<{
    short_definition?: string;
    definition?: string;
    transliteration?: string;
    lexeme?: string;
  } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const isHebrew = token.strongs.toUpperCase().startsWith('H');

  const handleOpen = React.useCallback(() => {
    if (detail || loading) return;
    setLoading(true);
    void fetchStrongsDetail(token.strongs).then((result) => {
      setDetail(result);
      setLoading(false);
    });
  }, [detail, loading, token.strongs]);

  const definition = detail?.short_definition || detail?.definition || token.gloss;
  const transliteration = detail?.transliteration || token.transliteration;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          dir={isHebrew ? 'rtl' : 'ltr'}
          onClick={handleOpen}
          onMouseEnter={handleOpen}
          onFocus={handleOpen}
          aria-label={`${token.w}, ${token.strongs}${token.gloss ? `, meaning ${token.gloss}` : ''}`}
          className={cn(
            isHebrew ? 'hebrew-text' : 'greek-text',
            'interlinear-word',
            className
          )}
        >
          {token.w}
        </button>
      </PopoverTrigger>
      <PopoverContent className="original-word-panel">
        <div className="original-word-panel__header">
          <span
            dir={isHebrew ? 'rtl' : 'ltr'}
            className={cn(
              isHebrew ? 'hebrew-text' : 'greek-text',
              'original-word-panel__word'
            )}
          >
            {detail?.lexeme || token.w}
          </span>
          <a
            href={`https://bolls.life/dictionary/${isHebrew ? 'BDBT' : 'TGNT'}/${token.strongs.toUpperCase()}`}
            target="_blank"
            rel="noreferrer"
            className="original-word-panel__link"
          >
            {token.strongs.toUpperCase()}
          </a>
        </div>
        {transliteration && (
          <div className="original-word-panel__transliteration">{transliteration}</div>
        )}
        {token.morph && (
          <div className="original-word-panel__section">
            <div className="original-word-panel__label">Morphology</div>
            <div className="original-word-panel__code">{token.morph}</div>
          </div>
        )}
        <div className="original-word-panel__section">
          <div className="original-word-panel__label">Meaning</div>
          {loading ? (
            <div className="muted-text">Loading definition…</div>
          ) : definition ? (
            <div className="definition-text">{definition}</div>
          ) : (
            <div className="muted-text">No definition available.</div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
});
