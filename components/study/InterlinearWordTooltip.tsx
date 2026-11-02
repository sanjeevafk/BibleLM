'use client';

import React from 'react';
import { fetchStrongsDetail, type StudyToken } from '@/lib/study-api';
import { useNativePopover } from '../useNativePopover';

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
  const popoverId = React.useId();
  const { open, triggerRef, popoverRef, handleToggle } = useNativePopover();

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
    <>
      <button
        type="button"
        ref={triggerRef}
        popoverTarget={popoverId}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={popoverId}
        dir={isHebrew ? 'rtl' : 'ltr'}
        onClick={handleOpen}
        onMouseEnter={handleOpen}
        onFocus={handleOpen}
        aria-label={`${token.w}, ${token.strongs}${token.gloss ? `, meaning ${token.gloss}` : ''}`}
        className={`${isHebrew ? 'hebrew-text' : 'greek-text'} interlinear-word ${className ?? ''}`.trim()}
      >
        {token.w}
      </button>
      <div
        id={popoverId}
        ref={popoverRef}
        popover="auto"
        role="dialog"
        className="popover__content original-word-panel"
        onToggle={handleToggle}
      >
        <div className="original-word-panel__header">
          <span
            dir={isHebrew ? 'rtl' : 'ltr'}
            className={`${isHebrew ? 'hebrew-text' : 'greek-text'} original-word-panel__word`}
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
      </div>
    </>
  );
});
