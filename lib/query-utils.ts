import { BOOK_CODE_TO_NAME } from './prompts';

export type QueryDomain = 'messianic' | 'covenants' | 'eschatology' | 'typology' | 'general';
export type QueryIntent = 'DIRECT_REFERENCE' | 'VERSE_EXPLANATION' | 'TOPICAL_QUERY';

type DomainRule = {
  domain: QueryDomain;
  keywords: string[];
};

type ExpansionRule = {
  trigger: string;
  additions: string[];
};

export type NegationHint = 'not' | 'without' | 'except' | 'never';

const DOMAIN_RULES: DomainRule[] = [
  {
    domain: 'messianic',
    keywords: ['messiah', 'son of god', 'son of david', 'suffering servant']
  },
  {
    domain: 'covenants',
    keywords: ['covenant', 'law', 'new covenant', 'promise']
  },
  {
    domain: 'eschatology',
    keywords: ['end times', 'beast', 'tribulation', 'revelation', 'last days']
  },
  {
    domain: 'typology',
    keywords: ['typology', 'shadow', 'foreshadow', 'antitype', 'prefigure']
  }
];

const EXPANSION_RULES: Record<QueryDomain, ExpansionRule[]> = {
  messianic: [
    { trigger: 'messiah', additions: ['anointed one', 'christ'] },
    { trigger: 'son of david', additions: ['davidic king'] },
    { trigger: 'suffering servant', additions: ['pierced servant'] },
  ],
  covenants: [
    { trigger: 'covenant', additions: ['promise', 'testament'] },
    { trigger: 'law', additions: ['commandment', 'statute'] },
    { trigger: 'new covenant', additions: ['better covenant'] },
  ],
  eschatology: [
    { trigger: 'end times', additions: ['last days', 'day of the lord'] },
    { trigger: 'tribulation', additions: ['great tribulation'] },
    { trigger: 'resurrection', additions: ['raising of the dead'] },
  ],
  typology: [
    { trigger: 'typology', additions: ['shadow', 'fulfillment'] },
    { trigger: 'antitype', additions: ['fulfillment pattern'] },
    { trigger: 'foreshadow', additions: ['prophetic pattern'] },
  ],
  general: []
};

const LOW_VALUE_TOKENS = new Set([
  'what',
  'does',
  'the',
  'say',
  'says',
  'said',
  'about',
  'explain',
  'meaning',
  'bible',
  'scripture',
  'please',
  'show',
  'tell',
  'me',
  'how',
  'should',
  'can',
  'could',
  'would',
  'is',
  'are',
  'was',
  'were',
  'do',
  'did',
  'give',
  'given',
  'in',
  'on',
  'at',
  'to',
  'for',
  'of',
  'with',
  'by',
  'from',
  'a',
  'an',
  'and',
  'or',
  'according',
  'accordingly',
  'christian',
  'christians',
  'teaching',
  'teachings',
  'perspective',
  'view',
  'views',
]);

const PRESERVED_PHRASES = [
  'kingdom of heaven',
  'kingdom of god',
  'son of man',
  'son of god',
  'holy spirit',
  'day of the lord',
  'new covenant',
  'suffering servant',
  'ten commandments',
  'peace of mind',
  'love your enemies',
  'faith and works',
  'faith alone',
];

const NEGATION_HINTS: NegationHint[] = ['not', 'without', 'except', 'never'];
const FILLER_PREFIXES = [
  'what does the bible say about',
  'what does scripture say about',
  'what does jesus say about',
  'what does god say about',
  'what does the bible teach about',
  'what does scripture teach about',
  'how should a christian',
  'how should christians',
  'how does a christian',
  'how can a christian',
  'how to',
  'tell me about',
  'tell me what the bible says about',
  'explain to me',
  'explain',
  'can you explain',
  'help me understand',
  'where in the bible does it say',
  'where does the bible say',
  'what are the',
  'what is the',
  'what is',
  'what are',
  'list the',
  'show me',
];

const FILLER_PREFIX_PATTERNS = FILLER_PREFIXES.map(
  (prefix) => new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[\\s,:-]*`, 'i')
);

const NORM_NUMBERED_BOOK_RE = /\b([1-3])\s*([A-Za-z]+)/g;
const NORM_BOOK_CV_RE = /\b([A-Za-z]+)\s*(\d+):(\d+)\b/g;
const NORM_BOOK_C_RE = /\b([A-Za-z]+)\s*(\d+)\b/g;
const WHITESPACE_COLLAPSE_RE = /\s+/g;
const QUOTED_PHRASE_RE = /"([^"]+)"/g;
const DOUBLE_QUOTE_RE = /"/g;

const NON_ALNUM_CLEAN_RE = /[^a-z0-9_:\- ]/g;
const WHITESPACE_SPLIT_RE = /\s+/;
const WORD_CHAR_RE = /[a-z0-9_]/;

const BOOK_NORMALIZATION_RULES: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bjn(?=\s*\d)/gi, replacement: 'John ' },
  { pattern: /\bjhn(?=\s*\d)/gi, replacement: 'John ' },
  { pattern: /\bgen(?=\s*\d)/gi, replacement: 'Genesis ' },
  { pattern: /\bge(?=\s*\d)/gi, replacement: 'Genesis ' },
  { pattern: /\bex(?=\s*\d)/gi, replacement: 'Exodus ' },
  { pattern: /\bexo(?=\s*\d)/gi, replacement: 'Exodus ' },
  { pattern: /\brom(?=\s*\d)/gi, replacement: 'Romans ' },
  { pattern: /\bpsalm(?=\s*\d)/gi, replacement: 'Psalms ' },
  { pattern: /\bps(?=\s*\d)/gi, replacement: 'Psalms ' },
  { pattern: /\bpsa(?=\s*\d)/gi, replacement: 'Psalms ' },
  { pattern: /\b1\s*cor(?=\s*\d)/gi, replacement: '1 Corinthians ' },
  { pattern: /\b2\s*cor(?=\s*\d)/gi, replacement: '2 Corinthians ' },
  { pattern: /\b1\s*thess(?=\s*\d)/gi, replacement: '1 Thessalonians ' },
  { pattern: /\b2\s*thess(?=\s*\d)/gi, replacement: '2 Thessalonians ' },
];

const DIRECT_REFERENCE_BOOK_PATTERN = Array.from(
  new Set([
    ...Object.values(BOOK_CODE_TO_NAME),
    ...Object.keys(BOOK_CODE_TO_NAME),
    'Song of Solomon',
    'Psalm',
  ])
)
  .sort((a, b) => b.length - a.length)
  .map((book) => book.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\ /g, '\\s+'))
  .join('|');

const DIRECT_REFERENCE_REGEX = new RegExp(
  `\\b(?:${DIRECT_REFERENCE_BOOK_PATTERN})\\s+\\d+(?::\\d+(?:\\s*-\\s*\\d+)?)?\\b`,
  'i'
);
const EXPLANATION_CUE_REGEX = /\b(?:mean|means|meaning|explain|explains|understand|context)\b/i;

function isWordChar(char: string): boolean {
  return WORD_CHAR_RE.test(char);
}

function matchesKeyword(query: string, keyword: string): boolean {
  const normalized = query.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();
  if (lowerKeyword.includes(' ')) {
    return normalized.includes(lowerKeyword);
  }
  const index = normalized.indexOf(lowerKeyword);
  if (index === -1) return false;

  // Check word boundaries (equivalent to \b)
  const beforeChar = index > 0 ? normalized[index - 1] : ' ';
  const afterChar = index + lowerKeyword.length < normalized.length ? normalized[index + lowerKeyword.length] : ' ';

  return !isWordChar(beforeChar) && !isWordChar(afterChar);
}

function normalizeReferenceSpacing(query: string): string {
  let normalized = query;
  for (const rule of BOOK_NORMALIZATION_RULES) {
    normalized = normalized.replace(rule.pattern, rule.replacement);
  }

  return normalized
    .replace(NORM_NUMBERED_BOOK_RE, '$1 $2')
    .replace(NORM_BOOK_CV_RE, '$1 $2:$3')
    .replace(NORM_BOOK_C_RE, '$1 $2')
    .replace(WHITESPACE_COLLAPSE_RE, ' ')
    .trim();
}

function stripFillerPrefix(query: string): string {
  const normalized = query.trim();
  for (const pattern of FILLER_PREFIX_PATTERNS) {
    if (pattern.test(normalized)) {
      return normalized.replace(pattern, '').trim();
    }
  }
  return normalized;
}

function extractQuotedPhrases(query: string): string[] {
  const matches = query.match(QUOTED_PHRASE_RE) ?? [];
  return matches
    .map((match) => match.replace(DOUBLE_QUOTE_RE, '').trim().toLowerCase())
    .filter(Boolean);
}

function extractPreservedPhrases(query: string): string[] {
  const normalized = query.toLowerCase();
  return PRESERVED_PHRASES.filter((phrase) => normalized.includes(phrase));
}

function detectNegationHints(query: string): NegationHint[] {
  const normalized = query.toLowerCase();
  return NEGATION_HINTS.filter((hint) => matchesKeyword(normalized, hint));
}

function safeReplaceAllCaseInsensitive(str: string, search: string, replacement: string): string {
  if (!search) return str;
  let result = '';
  const strLower = str.toLowerCase();
  const searchLower = search.toLowerCase();
  let i = 0;
  while (true) {
    const nextIdx = strLower.indexOf(searchLower, i);
    if (nextIdx === -1) {
      result += str.slice(i);
      break;
    }
    result += str.slice(i, nextIdx) + replacement;
    i = nextIdx + search.length;
  }
  return result;
}

function cleanupLowValueTokens(query: string, preservedPhrases: string[]): string[] {
  const placeholderMap = new Map<string, string>();
  let protectedQuery = query;

  preservedPhrases.forEach((phrase, index) => {
    const placeholder = `phrasetag${index}`;
    placeholderMap.set(placeholder, phrase);
    protectedQuery = safeReplaceAllCaseInsensitive(protectedQuery, phrase, placeholder);
  });

  return protectedQuery
    .toLowerCase()
    .replace(NON_ALNUM_CLEAN_RE, ' ')
    .split(WHITESPACE_SPLIT_RE)
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => placeholderMap.get(token) || token)
    .filter((token) => !LOW_VALUE_TOKENS.has(token));
}

function dedupeParts(parts: string[]): string[] {
  const seen = new Set<string>();
  return parts.filter((part) => {
    const key = part.toLowerCase();
    if (!part || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function isLikelyDirectReference(query: string): boolean {
  return DIRECT_REFERENCE_REGEX.test(query);
}

function classifyIntent(normalizedQuery: string, originalQuery: string): QueryIntent {
  const hasReference = isLikelyDirectReference(normalizedQuery);
  // Filler stripping is for retrieval terms; intent cues must survive it.
  if (hasReference && EXPLANATION_CUE_REGEX.test(originalQuery)) {
    return 'VERSE_EXPLANATION';
  }
  if (hasReference) {
    return 'DIRECT_REFERENCE';
  }
  return 'TOPICAL_QUERY';
}

export function classifyAndExpand(query: string): {
  domain: QueryDomain;
  intent: QueryIntent;
  normalizedQuery: string;
  expandedQuery: string;
  negationHints: NegationHint[];
} {
  const strippedQuery = stripFillerPrefix(query);
  const normalizedQuery = normalizeReferenceSpacing(strippedQuery || query);
  const loweredQuery = normalizedQuery.toLowerCase();
  const intent = classifyIntent(normalizedQuery, query);
  let domain: QueryDomain = 'general';

  for (const rule of DOMAIN_RULES) {
    if (rule.keywords.some((keyword) => matchesKeyword(loweredQuery, keyword))) {
      domain = rule.domain;
      break;
    }
  }

  const preservedPhrases = dedupeParts([
    ...extractQuotedPhrases(normalizedQuery),
    ...extractPreservedPhrases(loweredQuery),
  ]);
  const negationHints = detectNegationHints(loweredQuery);
  const cleanedTokens = cleanupLowValueTokens(normalizedQuery, preservedPhrases);
  const shouldBypassExpansion = intent === 'DIRECT_REFERENCE';

  const matchedExpansionRules =
    shouldBypassExpansion
      ? []
      : (EXPANSION_RULES[domain] ?? []).filter((rule) => matchesKeyword(loweredQuery, rule.trigger));

  const expansions =
    shouldBypassExpansion
      ? []
      : intent === 'TOPICAL_QUERY'
        ? (matchedExpansionRules[0]?.additions ?? [])
            .slice(0, 2)
            .filter((term) => !loweredQuery.includes(term.toLowerCase()))
        : matchedExpansionRules
            .flatMap((rule) => rule.additions)
            .filter((term) => !loweredQuery.includes(term.toLowerCase()));

  if (shouldBypassExpansion) {
    return {
      domain,
      intent,
      normalizedQuery,
      expandedQuery: normalizedQuery,
      negationHints,
    };
  }

  const cleanedQuery = dedupeParts(
    cleanedTokens.filter((token) => !preservedPhrases.includes(token))
  ).join(' ');
  const quotedPhrases = preservedPhrases.map((phrase) => `"${phrase}"`);
  const baseQuery = cleanedQuery || quotedPhrases.join(' ') || normalizedQuery;

  const expandedParts = dedupeParts([
    baseQuery,
    ...quotedPhrases,
    ...expansions,
  ]);

  return {
    domain,
    intent,
    normalizedQuery,
    expandedQuery: expandedParts.join(' ').trim(),
    negationHints,
  };
}

/**
 * Detects whether a query is a comparative or compound question,
 * and decomposes it into distinct parallel sub-queries.
 */
function trimQuestionMarks(str: string): string {
  let end = str.length;
  while (end > 0 && str[end - 1] === '?') {
    end--;
  }
  return str.slice(0, end);
}

function trimLeadingThe(str: string): string {
  const trimmed = str.trim();
  if (trimmed.toLowerCase().startsWith('the ')) {
    return trimmed.slice(4).trim();
  }
  return trimmed;
}

export function decomposeQuery(query: string): string[] {
  const normalized = query.trim();
  const lower = normalized.toLowerCase();

  let target = normalized;
  let hasComparisonPrefix = false;
  if (lower.startsWith('compare ')) {
    target = normalized.slice(8).trim();
    hasComparisonPrefix = true;
  } else if (lower.startsWith('what is the difference between ')) {
    target = normalized.slice(31).trim();
    hasComparisonPrefix = true;
  } else if (lower.startsWith('difference between ')) {
    target = normalized.slice(19).trim();
    hasComparisonPrefix = true;
  }

  const targetLower = target.toLowerCase();
  const delimiters = hasComparisonPrefix
    ? [' versus ', ' vs ', ' and ', ' with ', ' to ']
    : [' versus ', ' vs '];

  for (const delim of delimiters) {
    const idx = targetLower.indexOf(delim);
    if (idx !== -1) {
      const part1 = trimLeadingThe(target.slice(0, idx));
      const part2 = trimQuestionMarks(trimLeadingThe(target.slice(idx + delim.length)));
      if (part1.length > 2 && part2.length > 2) {
        return [part1, part2];
      }
    }
  }

  return [normalized];
}

