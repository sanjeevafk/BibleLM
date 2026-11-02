'use client';

import React from 'react';
import { cn } from '@/lib/utils';
import {
  buildPericopeSegments,
  type PericopeLike,
} from '@/lib/study-utils';

type PericopeMapProps<T extends PericopeLike = PericopeLike> = {
  pericopes: T[];
  totalVerses: number;
  activePericopeId?: string;
  focusVerse?: number;
  onSelectPericope?: (pericope: T | null) => void;
};

/**
 * PericopeMap — Sankey-style proportional chapter timeline. Segment widths
 * reflect `(endVerse - startVerse + 1) / totalChapterVerses`. Clicking a
 * segment scrolls the parallel grid to that passage.
 */
export function PericopeMap<T extends PericopeLike = PericopeLike>({
  pericopes,
  totalVerses,
  activePericopeId,
  focusVerse,
  onSelectPericope,
}: PericopeMapProps<T>) {
  const segments = React.useMemo(
    () => buildPericopeSegments(pericopes, totalVerses),
    [pericopes, totalVerses]
  );

  if (segments.length === 0) return null;

  const hasPericopes = segments.some((s) => s.pericope !== null);

  return (
    <div aria-label="Chapter pericope story map">
      <div
        role="list"
        aria-label="Story sections in this chapter"
        className="study-map"
      >
        {segments.map((segment) => {
          const isActive = segment.pericope
            ? segment.pericope.id === activePericopeId
            : false;
          const containsFocus =
            focusVerse !== undefined &&
            focusVerse >= segment.startVerse &&
            focusVerse <= segment.endVerse;
          const label =
            segment.pericope?.title ||
            (segment.startVerse === segment.endVerse
              ? `v${segment.startVerse}`
              : `v${segment.startVerse}–${segment.endVerse}`);
          return (
            <button
              key={segment.pericope ? segment.pericope.id : `gap-${segment.startVerse}-${segment.endVerse}`}
              type="button"
              role="listitem"
              title={
                segment.pericope
                  ? `${segment.pericope.title} (${segment.pericope.reference})`
                  : `Verses ${segment.startVerse}–${segment.endVerse}`
              }
              aria-label={
                segment.pericope
                  ? `${segment.pericope.title}, verses ${segment.startVerse} to ${segment.endVerse}${isActive ? ', selected' : ''}`
                  : `Verses ${segment.startVerse} to ${segment.endVerse}`
              }
              aria-pressed={segment.pericope ? isActive : undefined}
              data-kind={segment.pericope ? 'pericope' : 'gap'}
              onClick={() => onSelectPericope?.(segment.pericope)}
              style={{ flexGrow: Math.max(segment.widthPct, 4), flexBasis: 0, minWidth: 44 }}
              className={cn('study-map__segment', containsFocus && 'is-focus')}
            >
              <span>
                {label}
              </span>
              <span>
                v{segment.startVerse}–{segment.endVerse}
              </span>
            </button>
          );
        })}
      </div>
      {!hasPericopes && (
        <p className="study-map__empty-note">
          No story sections catalogued for this chapter yet.
        </p>
      )}
    </div>
  );
}
