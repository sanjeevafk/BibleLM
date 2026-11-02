'use client';

import React from 'react';
import { decodeMorph } from '@/lib/morph-utils';
import { useNativePopover } from './useNativePopover';

export interface OriginalLangProps {
  word: string;
  translit?: string;
  strongs: string;
  gloss?: string;
  morph?: string;
  verseRef?: string;
}

export const OriginalLangBlock = React.memo(function OriginalLangBlock({ word, translit, strongs, gloss, morph }: OriginalLangProps) {
  const normalizedWord = word?.trim() || '';
  const normalizedStrongs = strongs?.trim() || '';
  const normalizedGloss = gloss?.trim() || '';
  
  // Determine if hebrew based on strongs code starting with H
  const isHebrew = normalizedStrongs.startsWith('H');
  const langClass = isHebrew ? 'hebrew-text' : 'greek-text';
  const bollsLink = `https://bolls.life/dictionary/${isHebrew ? 'BDBT' : 'TGNT'}/${normalizedStrongs}`;
  const popoverId = React.useId();
  const { open, triggerRef, popoverRef, handleToggle } = useNativePopover();
  const morphValue = morph?.trim() || '';
  const decodedMorph = morphValue ? decodeMorph(morphValue) : null;

  if (!normalizedWord || !normalizedStrongs) {
    return null;
  }
  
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
        className={`original-word-button ${langClass}`}
      >
        {normalizedWord}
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
          <span dir={isHebrew ? 'rtl' : 'ltr'} className={`original-word-panel__word ${langClass}`}>{normalizedWord}</span>
          <a
            href={bollsLink}
            target="_blank"
            rel="noreferrer"
            className="original-word-panel__link"
          >
            {normalizedStrongs}
          </a>
        </div>
        {translit && (
          <div className="original-word-panel__transliteration">{translit}</div>
        )}
        {normalizedGloss && (
          <div className="original-word-panel__section">
            <div className="original-word-panel__label">Meaning</div>
            <div>{normalizedGloss}</div>
          </div>
        )}
        <div className="original-word-panel__section">
          <div className="original-word-panel__label">Strong&#39;s</div>
          <div className="original-word-panel__code">
            <a href={bollsLink} target="_blank" rel="noreferrer">
              {normalizedStrongs}
            </a>
          </div>
        </div>
        {morphValue && (
          <div className="original-word-panel__section">
            <div className="original-word-panel__label">Morph</div>
            <div className="original-word-panel__code">{morphValue}</div>
            {decodedMorph?.description && (
              <div className="original-word-panel__description">{decodedMorph.description}</div>
            )}
          </div>
        )}
      </div>
    </>
  );
});
