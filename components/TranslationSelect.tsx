'use client';

import React from 'react';

const TRANSLATION_OPTIONS = [
  { shortName: 'BSB', name: 'Berean Study Bible' },
  { shortName: 'KJV', name: 'King James Version' },
  { shortName: 'WEB', name: 'World English Bible' },
  { shortName: 'ASV', name: 'American Standard Version' },
  { shortName: 'NHEB', name: 'New Heart English Bible' },
];

export function TranslationSelect({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (val: string) => void;
  disabled?: boolean;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      aria-label="Select Bible translation"
      className="form-select translation-select"
    >
      {TRANSLATION_OPTIONS.map((t) => <option key={t.shortName} value={t.shortName}>{t.shortName} - {t.name}</option>)}
    </select>
  );
}
