'use client';

import React from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/Icon';
import { PericopeMap } from './PericopeMap';
import { ParallelVerseGrid } from './ParallelVerseGrid';
import {
  fetchStudyChapter,
  prefetchAdjacentChapters,
  type StudyChapter,
} from '@/lib/study-api';
import {
  chapterCount,
  findActivePericope,
  toDisplayRef,
  type StudyVerseRef,
} from '@/lib/study-utils';

export const STUDY_TRANSLATIONS = ['BSB', 'KJV', 'WEB', 'ASV', 'NHEB'] as const;

type StudyPaneProps = {
  target: StudyVerseRef & { pericopeId?: string };
  primary: string;
  secondary: string;
  onPrimaryChange: (value: string) => void;
  onSecondaryChange: (value: string) => void;
  onClose: () => void;
  onNavigateChapter: (delta: -1 | 1) => void;
  onFocusPericope: (pericopeId: string | undefined, startVerse?: number, endVerse?: number) => void;
};

function scrollToVerse(verse: number): void {
  if (typeof document === 'undefined') return;
  // Both the desktop split view and the mobile drawer can be mounted at
  // once (one CSS-hidden), so pick the visible row.
  const candidates = Array.from(document.querySelectorAll(`[data-verse="${verse}"]`));
  const visible = candidates.find((el) => (el as HTMLElement).offsetParent !== null) ?? candidates[0];
  visible?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/**
 * StudyPane — split-pane / drawer container for parallel study. Owns chapter
 * fetching (cached), pericope selection, translation toggles, and scroll
 * synchronization between the story map and the verse grid.
 */
export function StudyPane({
  target,
  primary,
  secondary,
  onPrimaryChange,
  onSecondaryChange,
  onClose,
  onNavigateChapter,
  onFocusPericope,
}: StudyPaneProps) {
  const [chapter, setChapter] = React.useState<StudyChapter | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [showSecondary, setShowSecondary] = React.useState(true);
  const [showInterlinear, setShowInterlinear] = React.useState(true);
  const scrollerRef = React.useRef<HTMLDivElement>(null);

  const { book, chapter: chapterNum, verse, endVerse, pericopeId } = target;
  const maxChapter = chapterCount(book);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void fetchStudyChapter(book, chapterNum, primary, secondary).then((result) => {
      if (cancelled) return;
      if (!result) {
        setChapter(null);
        setLoadError(`Could not load ${book} ${chapterNum}. Check your connection and try again.`);
      } else {
        setChapter(result);
        prefetchAdjacentChapters(book, chapterNum, primary, secondary, maxChapter || chapterNum + 1);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [book, chapterNum, primary, secondary, maxChapter]);

  const activePericope = React.useMemo(() => {
    if (!chapter) return null;
    if (pericopeId) {
      const byId = chapter.pericopes.find((p) => p.id === pericopeId) ?? null;
      if (byId) return byId;
    }
    return findActivePericope(chapter.pericopes, verse);
  }, [chapter, pericopeId, verse]);

  // Scroll the focused citation into view once chapter text arrives.
  React.useEffect(() => {
    if (!chapter || loading) return;
    const timer = window.setTimeout(() => scrollToVerse(verse), 120);
    return () => window.clearTimeout(timer);
  }, [chapter, loading, verse, chapterNum, book]);

  // Escape closes the pane; arrow keys move chapters when focus is in header.
  React.useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Yield to open lexical tooltips/popovers so Escape dismisses them
      // first instead of tearing down the whole pane.
      if (document.querySelector('[role="dialog"]')) return;
      onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const canPrev = chapterNum > 1;
  const canNext = maxChapter === 0 || chapterNum < maxChapter;

  return (
    <section
      aria-label={`Study pane, ${book} chapter ${chapterNum}`}
      className="study-pane"
    >
      {/* Header controls */}
      <header className="study-pane__header">
        <div className="study-pane__topline">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => onNavigateChapter(-1)}
            disabled={!canPrev || loading}
            aria-label="Previous chapter"
            title="Previous chapter"
            className="study-icon-button"
          >
            <Icon name="chevron-left" />
          </Button>
          <div className="study-pane__title">
            <strong>
              {book} {chapterNum}
            </strong>
            <span>
              {toDisplayRef({ book, chapter: chapterNum, verse, endVerse })}
              {activePericope ? ` · ${activePericope.title}` : ''}
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => onNavigateChapter(1)}
            disabled={!canNext || loading}
            aria-label="Next chapter"
            title="Next chapter"
            className="study-icon-button"
          >
            <Icon name="chevron-right" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Close study pane"
            title="Close study pane"
            className="study-icon-button"
          >
            <Icon name="close" />
          </Button>
        </div>

        <div className="study-pane__options">
          <label>
            <span>Primary</span>
            <select
              value={primary}
              onChange={(e) => onPrimaryChange(e.target.value)}
              aria-label="Primary translation"
              className="study-translation-select"
            >
              {STUDY_TRANSLATIONS.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Compare</span>
            <select
              value={secondary}
              onChange={(e) => onSecondaryChange(e.target.value)}
              aria-label="Comparison translation"
              className="study-translation-select"
            >
              {STUDY_TRANSLATIONS.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
          <div className="study-pane__toggles">
            <button
              type="button"
              role="switch"
              aria-checked={showSecondary}
              onClick={() => setShowSecondary((v) => !v)}
              className="study-toggle"
            >
              2nd
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={showInterlinear}
              onClick={() => setShowInterlinear((v) => !v)}
              className="study-toggle"
            >
              <span>
                <Icon name="book-open" />
                Interlinear
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Body */}
      <div ref={scrollerRef} className="study-pane__body">
        {loading ? (
          <div className="study-loading" role="status">
            <Icon name="loader" className="icon-spin" />
            Loading {book} {chapterNum}…
          </div>
        ) : loadError || !chapter ? (
          <div className="study-error">
            {loadError ?? 'Chapter unavailable.'}
          </div>
        ) : (
          <div className="study-pane__content">
            <PericopeMap
              pericopes={chapter.pericopes}
              totalVerses={chapter.verseCount}
              activePericopeId={activePericope?.id}
              focusVerse={verse}
              onSelectPericope={(p) => {
                if (!p) {
                  onFocusPericope(undefined);
                  return;
                }
                onFocusPericope(p.id, p.startVerse, p.endVerse);
                window.setTimeout(() => scrollToVerse(p.startVerse), 60);
              }}
            />
            <ParallelVerseGrid
              verses={chapter.verses}
              primaryLabel={chapter.primary}
              secondaryLabel={chapter.secondary}
              showSecondary={showSecondary}
              showInterlinear={showInterlinear}
              focusVerse={verse}
              focusEndVerse={endVerse}
              activePericope={activePericope}
            />
          </div>
        )}
      </div>
    </section>
  );
}
