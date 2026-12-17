export type MorphDecode = {
  code: string;
  description: string;
};

const STEM_MAP: Record<string, string> = {
  q: 'Qal',
  Q: 'Qal',
  p: 'Piel',
  P: 'Pual',
  h: 'Hiphil',
  H: 'Hophal',
  n: 'Niphal',
  N: 'Niphal',
  t: 'Hithpael',
  T: 'Hithpael',
  o: 'Hithpoel',
  O: 'Hithpoel'
};

const ASPECT_MAP: Record<string, string> = {
  p: 'Perfect',
  q: 'Sequential Perfect',
  i: 'Imperfect',
  w: 'Wayyiqtol',
  j: 'Jussive',
  v: 'Imperative',
  h: 'Cohortative',
  r: 'Participle',
  s: 'Passive Participle',
  a: 'Infinitive Absolute',
  c: 'Infinitive Construct'
};

const PERSON_MAP: Record<string, string> = {
  '1': '1st Person',
  '2': '2nd Person',
  '3': '3rd Person'
};

const GENDER_MAP: Record<string, string> = {
  m: 'Masculine',
  f: 'Feminine',
  c: 'Common'
};

const NUMBER_MAP: Record<string, string> = {
  s: 'Singular',
  p: 'Plural',
  d: 'Dual'
};

const STATE_MAP: Record<string, string> = {
  a: 'Absolute',
  c: 'Construct',
  d: 'Determined'
};

function decodeVerb(seg: string): string[] {
  const parts: string[] = ['Verb'];
  const stem = seg[1];
  const aspect = seg[2];
  if (stem && STEM_MAP[stem]) parts.push(STEM_MAP[stem]);
  if (aspect && ASPECT_MAP[aspect]) parts.push(ASPECT_MAP[aspect]);

  for (const ch of seg.slice(3)) {
    if (PERSON_MAP[ch]) {
      parts.push(PERSON_MAP[ch]);
    } else if (GENDER_MAP[ch]) {
      parts.push(GENDER_MAP[ch]);
    } else if (NUMBER_MAP[ch]) {
      parts.push(NUMBER_MAP[ch]);
    } else if (STATE_MAP[ch]) {
      parts.push(STATE_MAP[ch]);
    }
  }

  return parts;
}

function decodeNounLike(seg: string, label: string): string[] {
  const parts: string[] = [label];
  for (const ch of seg.slice(1)) {
    if (ch === 'c') parts.push('Common');
    else if (ch === 'p') parts.push('Proper');
    else if (GENDER_MAP[ch]) parts.push(GENDER_MAP[ch]);
    else if (NUMBER_MAP[ch]) parts.push(NUMBER_MAP[ch]);
    else if (STATE_MAP[ch]) parts.push(STATE_MAP[ch]);
  }
  return parts;
}

const GREEK_STANDALONE_POS: Record<string, string> = {
  PREP: 'Preposition',
  CONJ: 'Conjunction',
  ADV: 'Adverb',
  PRT: 'Particle',
  INJ: 'Interjection',
  HEB: 'Hebrew Transliterated Word',
  ARAM: 'Aramaic Transliterated Word',
};

const GREEK_CASE_MAP: Record<string, string> = {
  N: 'Nominative',
  G: 'Genitive',
  D: 'Dative',
  A: 'Accusative',
  V: 'Vocative',
};

const GREEK_TENSE_MAP: Record<string, string> = {
  P: 'Present',
  I: 'Imperfect',
  F: 'Future',
  A: 'Aorist',
  X: 'Perfect',
  Y: 'Pluperfect',
};

const GREEK_VOICE_MAP: Record<string, string> = {
  A: 'Active',
  M: 'Middle',
  P: 'Passive',
};

const GREEK_MOOD_MAP: Record<string, string> = {
  I: 'Indicative',
  S: 'Subjunctive',
  O: 'Optative',
  M: 'Imperative',
  N: 'Infinitive',
  P: 'Participle',
};

const GREEK_GENDER_MAP: Record<string, string> = {
  M: 'Masculine',
  F: 'Feminine',
  N: 'Neuter',
};

const GREEK_NUMBER_MAP: Record<string, string> = {
  S: 'Singular',
  P: 'Plural',
};

function decodeGreekRobinson(code: string): string | null {
  const upper = code.toUpperCase();
  if (GREEK_STANDALONE_POS[upper]) {
    return GREEK_STANDALONE_POS[upper];
  }

  if (!upper.includes('-')) return null;
  const segments = upper.split('-');
  const pos = segments[0];
  const detail = segments[1] || '';
  const tail = segments[2] || '';

  if (pos === 'V') {
    const parts = ['Verb'];
    if (detail[0] && GREEK_TENSE_MAP[detail[0]]) parts.push(GREEK_TENSE_MAP[detail[0]]);
    if (detail[1] && GREEK_VOICE_MAP[detail[1]]) parts.push(GREEK_VOICE_MAP[detail[1]]);
    if (detail[2] && GREEK_MOOD_MAP[detail[2]]) parts.push(GREEK_MOOD_MAP[detail[2]]);
    if (tail[0] && PERSON_MAP[tail[0]]) parts.push(PERSON_MAP[tail[0]]);
    if (tail[0] && GREEK_CASE_MAP[tail[0]]) parts.push(GREEK_CASE_MAP[tail[0]]);
    if (tail[1] && GREEK_NUMBER_MAP[tail[1]]) parts.push(GREEK_NUMBER_MAP[tail[1]]);
    if (tail[2] && GREEK_GENDER_MAP[tail[2]]) parts.push(GREEK_GENDER_MAP[tail[2]]);
    return parts.join(', ');
  }

  const posLabelMap: Record<string, string> = {
    N: 'Noun',
    A: 'Adjective',
    P: 'Pronoun',
    R: 'Pronoun',
    D: 'Demonstrative Pronoun',
    T: 'Definite Article',
    C: 'Reciprocal Pronoun',
    K: 'Correlative Pronoun',
    I: 'Interrogative Pronoun',
    X: 'Indefinite Pronoun',
  };
  const label = posLabelMap[pos];
  if (!label) return null;

  const parts = [label];
  if (detail[0] && GREEK_CASE_MAP[detail[0]]) parts.push(GREEK_CASE_MAP[detail[0]]);
  if (detail[1] && GREEK_NUMBER_MAP[detail[1]]) parts.push(GREEK_NUMBER_MAP[detail[1]]);
  if (detail[2] && GREEK_GENDER_MAP[detail[2]]) parts.push(GREEK_GENDER_MAP[detail[2]]);
  return parts.join(', ');
}

function decodeSegment(seg: string): string | null {
  if (!seg) return null;
  if (seg.startsWith('V')) return decodeVerb(seg).join(', ');
  if (seg.startsWith('N')) return decodeNounLike(seg, 'Noun').join(', ');
  if (seg.startsWith('A')) return decodeNounLike(seg, 'Adjective').join(', ');
  if (seg.startsWith('P')) return decodeNounLike(seg, 'Pronoun').join(', ');
  if (seg.startsWith('R')) return 'Preposition';
  if (seg.startsWith('C')) return 'Conjunction';
  if (seg.startsWith('D')) return 'Adverb';
  if (seg.startsWith('T')) {
    if (seg.includes('d')) return 'Definite Article';
    return 'Particle';
  }
  return null;
}

export function decodeMorph(code?: string): MorphDecode | null {
  if (!code) return null;
  const trimmed = code.trim();
  if (!trimmed) return null;

  const greek = decodeGreekRobinson(trimmed);
  if (greek) {
    return { code: trimmed, description: greek };
  }

  // Strip MorphHB language prefix ('H' / 'A') only when followed by a Hebrew POS tag (never Greek 'A-...').
  const withoutLang =
    trimmed.length > 1 &&
    (trimmed[0] === 'H' || trimmed[0] === 'A') &&
    trimmed[1] !== '-' &&
    trimmed[1] >= 'A' &&
    trimmed[1] <= 'Z'
      ? trimmed.slice(1)
      : trimmed;

  const segments = withoutLang.split('/');
  const decodedSegments = segments
    .map((seg) => decodeSegment(seg))
    .filter((seg): seg is string => Boolean(seg));

  if (decodedSegments.length === 0) return null;

  return {
    code: trimmed,
    description: decodedSegments.join(' / ')
  };
}
