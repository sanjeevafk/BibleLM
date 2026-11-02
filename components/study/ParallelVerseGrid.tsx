'use client';

import React from 'react';
import { InterlinearWordTooltip } from './InterlinearWordTooltip';
import type { StudyPericope, StudyVerse } from '@/lib/study-api';
import { isVerseInFocus } from '@/lib/study-utils';

type ParallelVerseGridProps = {
  verses: StudyVerse[];
  primaryLabel: string;
  secondaryLabel: string;
  showSecondary: boolean;
  showInterlinear: boolean;
  focusVerse: number;
  focusEndVerse?: number;
  activePericope?: StudyPericope | null;
  isRtlPrimary?: boolean;
};

/**
 * ParallelVerseGrid — synchronized multi-column reader. Verse-by-verse rows
 * keep the primary translation, comparison translation, and original-language
 * interlinear aligned; the focused citation range stays highlighted.
 */
export const ParallelVerseGrid = React.memo(function ParallelVerseGrid({
  verses,
  primaryLabel,
  secondaryLabel,
  showSecondary,
  showInterlinear,
  focusVerse,
  focusEndVerse,
  activePericope,
  isRtlPrimary = false,
}: ParallelVerseGridProps) {
  const focus = React.useMemo(
    () => ({ verse: focusVerse, endVerse: focusEndVerse }),
    [focusVerse, focusEndVerse]
  );

  if (verses.length === 0) {
    return (
      <div className="study-empty">
        No verse text available for this chapter.
      </div>
    );
  }

  return (
    <ol aria-label="Parallel chapter reader" className="study-verse-list">
      {verses.map((row) => {
        const inCitationFocus = isVerseInFocus(row.verse, focus);
        const inPericopeFocus =
          activePericope !== null &&
          activePericope !== undefined &&
          row.verse >= activePericope.startVerse &&
          row.verse <= activePericope.endVerse;
        return (
          <li
            key={row.verse}
            data-verse={row.verse}
            aria-current={inCitationFocus ? 'true' : undefined}
            className={`study-verse-row${inCitationFocus ? ' is-citation-focus' : ''}${!inCitationFocus && inPericopeFocus ? ' is-pericope-focus' : ''}`}
          >
            <div>
              <span aria-hidden="true" className={`study-verse-number${inCitationFocus ? ' is-focused' : ''}`}>
                {row.verse}
              </span>
              {inCitationFocus && (
                <span className="sr-only">(cited passage)</span>
              )}
            </div>

            <div className={`study-verse-columns${showSecondary ? ' has-secondary' : ''}`}>
              <div>
                <div className="study-translation-label">
                  {primaryLabel}
                </div>
                <p
                  dir={isRtlPrimary ? 'rtl' : 'ltr'}
                  className="bible-verse study-verse-text"
                >
                  {row.primary ?? <span className="muted-text">—</span>}
                </p>
              </div>
              {showSecondary && (
                <div>
                  <div className="study-translation-label">
                    {secondaryLabel}
                  </div>
                  <p className="bible-verse study-verse-text">
                    {row.secondary ?? <span className="muted-text">—</span>}
                  </p>
                </div>
              )}
            </div>

            {showInterlinear && row.interlinear.length > 0 && (
              <div className="study-interlinear">
                <div className="study-translation-label">
                  Original language
                </div>
                <p className="study-interlinear__words">
                  {row.interlinear.map((token, idx) => (
                    <InterlinearWordTooltip
                      key={`${token.strongs}-${idx}`}
                      token={token}
                    />
                  ))}
                </p>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
});
