import React from 'react';

export const TRANSLATION_OPTIONS = [
  { shortName: 'BSB', name: 'Berean Study Bible' },
  { shortName: 'KJV', name: 'King James Version' },
  { shortName: 'WEB', name: 'World English Bible' },
  { shortName: 'ASV', name: 'American Standard Version' },
  { shortName: 'NHEB', name: 'New Heart English Bible' },
] as const;

export type TranslationCode = (typeof TRANSLATION_OPTIONS)[number]['shortName'];

export const SUPPORTED_TRANSLATION_CODES: readonly TranslationCode[] = TRANSLATION_OPTIONS.map((t) => t.shortName);

export function TranslationSelect({
  value,
  onChange,
  disabled = false,
}: {
  value: TranslationCode;
  onChange: (val: TranslationCode) => void;
  disabled?: boolean;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as TranslationCode)}
      disabled={disabled}
      aria-label="Select Bible translation"
      className="form-select translation-select"
    >
      {TRANSLATION_OPTIONS.map((t) => <option key={t.shortName} value={t.shortName}>{t.shortName} - {t.name}</option>)}
    </select>
  );
}
