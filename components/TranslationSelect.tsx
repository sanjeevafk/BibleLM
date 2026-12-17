import React from 'react';
import {
  SUPPORTED_TRANSLATION_CODES,
  TRANSLATION_OPTIONS,
  type TranslationCode,
} from '@/lib/canon';

export { SUPPORTED_TRANSLATION_CODES, TRANSLATION_OPTIONS, type TranslationCode };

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
