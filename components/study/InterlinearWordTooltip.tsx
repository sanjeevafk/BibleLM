import React from 'react';
import { decodeMorph } from '@/lib/morph-utils';
import {
  fetchStrongsDetail,
  type LexicalToken,
  type StrongsEntry,
} from '@/lib/study-data';
import { useNativePopover } from '../useNativePopover';

type InterlinearWordTooltipProps = {
  token: LexicalToken;
  className?: string;
};

type TooltipDetailState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'resolved'; detail: StrongsEntry | null };

/**
 * InterlinearWordTooltip — interactive lexical tooltip over original-language
 * tokens. Shows Strong's code, script, transliteration, morphology, and the
 * dictionary definition (lazy-fetched, cached).
 */
export const InterlinearWordTooltip = React.memo(function InterlinearWordTooltip({
  token,
  className,
}: InterlinearWordTooltipProps) {
  const [detailState, setDetailState] = React.useState<TooltipDetailState>({ status: 'idle' });
  const isMountedRef = React.useRef(true);
  const isHebrew = token.strongs.toUpperCase().startsWith('H');
  const popoverId = React.useId();
  const { open, triggerRef, popoverRef, handleToggle } = useNativePopover();

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  React.useEffect(() => {
    setDetailState({ status: 'idle' });
  }, [token.strongs]);

  const handleOpen = React.useCallback(() => {
    if (detailState.status !== 'idle') return;
    setDetailState({ status: 'loading' });
    void fetchStrongsDetail(token.strongs)
      .then((result) => {
        if (isMountedRef.current) setDetailState({ status: 'resolved', detail: result });
      })
      .catch(() => {
        if (isMountedRef.current) setDetailState({ status: 'resolved', detail: null });
      });
  }, [detailState.status, token.strongs]);

  const detail = detailState.status === 'resolved' ? detailState.detail : null;
  const loading = detailState.status === 'loading';
  const definition = detail?.short_definition || detail?.definition || token.gloss;
  const transliteration = detail?.transliteration || token.transliteration;
  const decodedMorph = React.useMemo(() => (token.morph ? decodeMorph(token.morph) : null), [token.morph]);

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
        onFocus={handleOpen}
        aria-label={`${token.word}, ${token.strongs}${token.gloss ? `, meaning ${token.gloss}` : ''}`}
        className={`${isHebrew ? 'hebrew-text' : 'greek-text'} interlinear-word ${className ?? ''}`.trim()}
      >
        {token.word}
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
            {detail?.lexeme || token.word}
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
            <div className="original-word-panel__label">Morph</div>
            <div className="original-word-panel__code">{token.morph}</div>
            {decodedMorph?.description && (
              <div className="original-word-panel__description">{decodedMorph.description}</div>
            )}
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
