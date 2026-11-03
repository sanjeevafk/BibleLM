import { describe, it, expect } from 'vitest';
import { sanitizeFts5Query } from '@/lib/retrieval/turso-fts';

describe('sanitizeFts5Query', () => {
  it('returns empty string for empty or whitespace query', () => {
    expect(sanitizeFts5Query('')).toBe('');
    expect(sanitizeFts5Query('   ')).toBe('');
  });

  it('filters out conversational stop words and formats terms with OR and quotes', () => {
    const result = sanitizeFts5Query('Who was Elijah?');
    expect(result).toBe('"was" OR "Elijah"');
  });

  it('preserves alphanumeric words while stripping punctuation', () => {
    const result = sanitizeFts5Query('faith, hope & love!');
    expect(result).toBe('"faith" OR "hope" OR "love"');
  });

  it('quotes single terms to prevent FTS5 operator collisions', () => {
    const result = sanitizeFts5Query('Elijah');
    expect(result).toBe('"Elijah"');
  });

  it('falls back to raw tokens when only stop words are present', () => {
    const result = sanitizeFts5Query('who what why');
    expect(result).toBe('"who" OR "what" OR "why"');
  });
});
