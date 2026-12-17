import React from 'react';
import { Icon } from '@/components/Icon';
import { SUPPORTED_TRANSLATION_CODES, type TranslationCode } from '@/components/TranslationSelect';
import { PericopeMap } from './PericopeMap';
import { ParallelVerseGrid } from './ParallelVerseGrid';
import {
  fetchStudyChapter,
  prefetchAdjacentChapters,
  type StudyChapter,
  type StudyPericope,
} from '@/lib/study-api';
import {
  chapterCount,
  findActivePericope,
  toDisplayRef,
  type StudyVerseRef,
} from '@/lib/study-utils';

export const STUDY_TRANSLATIONS = SUPPORTED_TRANSLATION_CODES;

type StudyChapterState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; chapter: StudyChapter };

type StudyPaneProps = {
  target: StudyVerseRef & { pericopeId?: string };
  primary: TranslationCode;
  secondary: TranslationCode;
  onPrimaryChange: (value: TranslationCode) => void;
  onSecondaryChange: (value: TranslationCode) => void;
  onClose: () => void;
  onNavigateChapter: (delta: -1 | 1) => void;
  onFocusPericope: (pericopeId: string | undefined, startVerse?: number, endVerse?: number) => void;
};

function scrollToVerseInContainer(container: HTMLElement | null, verse: number): void {
  if (!container) return;
  const targetEl = container.querySelector<HTMLElement>(`[data-verse="${verse}"]`);
  targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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
  const [chapterState, setChapterState] = React.useState<StudyChapterState>({ status: 'loading' });
  const [showSecondary, setShowSecondary] = React.useState(true);
  const [showInterlinear, setShowInterlinear] = React.useState(true);
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const pericopeTimerRef = React.useRef<number | null>(null);

  const { book, chapter: chapterNum, verse, endVerse, pericopeId } = target;
  const maxChapter = chapterCount(book);
  const loading = chapterState.status === 'loading';
  const chapter = chapterState.status === 'ready' ? chapterState.chapter : null;

  React.useEffect(() => {
    return () => {
      if (pericopeTimerRef.current !== null) window.clearTimeout(pericopeTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    setChapterState({ status: 'loading' });
    void fetchStudyChapter(book, chapterNum, primary, secondary).then((result) => {
      if (cancelled) return;
      if (!result) {
        setChapterState({
          status: 'error',
          message: `Could not load ${book} ${chapterNum}. Check your connection and try again.`,
        });
      } else {
        setChapterState({ status: 'ready', chapter: result });
        prefetchAdjacentChapters(book, chapterNum, primary, secondary, maxChapter || chapterNum + 1);
      }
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
    if (!chapter) return;
    const timer = window.setTimeout(() => scrollToVerseInContainer(scrollerRef.current, verse), 120);
    return () => window.clearTimeout(timer);
  }, [chapter, verse, chapterNum, book]);

  // Escape closes the pane; arrow keys move chapters when focus is in header.
  React.useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Native popovers handle Escape before it closes the whole pane.
      if (document.querySelector('[popover]:popover-open')) return;
      onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const handleSelectPericope = React.useCallback((p: StudyPericope | null) => {
    if (!p) {
      onFocusPericope(undefined);
      return;
    }
    onFocusPericope(p.id, p.startVerse, p.endVerse);
    if (pericopeTimerRef.current !== null) window.clearTimeout(pericopeTimerRef.current);
    pericopeTimerRef.current = window.setTimeout(() => {
      scrollToVerseInContainer(scrollerRef.current, p.startVerse);
    }, 60);
  }, [onFocusPericope]);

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
          <button
            type="button"
            className="button button--ghost button--icon study-icon-button"
            onClick={() => onNavigateChapter(-1)}
            disabled={!canPrev || loading}
            aria-label="Previous chapter"
            title="Previous chapter"
          >
            <Icon name="chevron-left" />
          </button>
          <div className="study-pane__title">
            <strong>
              {book} {chapterNum}
            </strong>
            <span>
              {toDisplayRef({ book, chapter: chapterNum, verse, endVerse })}
              {activePericope ? ` · ${activePericope.title}` : ''}
            </span>
          </div>
          <button
            type="button"
            className="button button--ghost button--icon study-icon-button"
            onClick={() => onNavigateChapter(1)}
            disabled={!canNext || loading}
            aria-label="Next chapter"
            title="Next chapter"
          >
            <Icon name="chevron-right" />
          </button>
          <button
            type="button"
            className="button button--ghost button--icon study-icon-button"
            onClick={onClose}
            aria-label="Close study pane"
            title="Close study pane"
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="study-pane__options">
          <label>
            <span>Primary</span>
            <select
              value={primary}
              onChange={(e) => onPrimaryChange(e.target.value as TranslationCode)}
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
              onChange={(e) => onSecondaryChange(e.target.value as TranslationCode)}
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
        {chapterState.status === 'loading' ? (
          <div className="study-loading" role="status">
            <Icon name="loader" className="icon-spin" />
            Loading {book} {chapterNum}…
          </div>
        ) : chapterState.status === 'error' ? (
          <div className="study-error">
            {chapterState.message}
          </div>
        ) : (
          <div className="study-pane__content">
            <PericopeMap
              pericopes={chapterState.chapter.pericopes}
              totalVerses={chapterState.chapter.verseCount}
              activePericopeId={activePericope?.id}
              focusVerse={verse}
              onSelectPericope={handleSelectPericope}
            />
            <ParallelVerseGrid
              verses={chapterState.chapter.verses}
              primaryLabel={chapterState.chapter.primary}
              secondaryLabel={chapterState.chapter.secondary}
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
