/**
 * Unit tests for isVerseStartLine.
 * Verifies that generic bullets no longer misfire as verse starts.
 */

import { describe, it, expect } from 'vitest';
import { extractReference, isVerseStartLine, partitionStreamingBlocks } from '@/components/Message';
import { parseStudyRef } from '@/lib/study-utils';

// ---------------------------------------------------------------------------
// True verse lines — should return true
// ---------------------------------------------------------------------------

describe('isVerseStartLine → true for genuine verse lines', () => {
  it('standard double-quote opening', () => {
    expect(isVerseStartLine('- "In the beginning was the Word..."')).toBe(true);
  });

  it('curly open-quote (U+201C)', () => {
    expect(isVerseStartLine('- \u201CFor God so loved the world\u201D')).toBe(true);
  });

  it('single curly-quote opening', () => {
    expect(isVerseStartLine("- \u2018He is risen\u2019")).toBe(true);
  });

  it('bare verse reference — 3-letter code', () => {
    expect(isVerseStartLine('- JHN 3:16 — the classic')).toBe(true);
  });

  it('bare verse reference — full book name', () => {
    expect(isVerseStartLine('- Genesis 1:1')).toBe(true);
  });

  it('numbered book reference — 1 Cor 13:4', () => {
    expect(isVerseStartLine('- 1 Cor 13:4')).toBe(true);
  });

  it('numbered book reference — 2 Timothy 3:16', () => {
    expect(isVerseStartLine('- 2 Timothy 3:16')).toBe(true);
  });

  it('indented verse line (leading whitespace)', () => {
    expect(isVerseStartLine('  - "Love is patient, love is kind."')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Generic bullets — should return false
// ---------------------------------------------------------------------------

describe('isVerseStartLine → false for generic bullets', () => {
  it('plain prose bullet', () => {
    expect(isVerseStartLine('- Pray without ceasing.')).toBe(false);
  });

  it('explanation bullet', () => {
    expect(isVerseStartLine('- This verse emphasizes the importance of faith.')).toBe(false);
  });

  it('bullet starting with a number (not a reference)', () => {
    expect(isVerseStartLine('- 42 reasons to believe.')).toBe(false);
  });

  it('non-list line (no dash prefix)', () => {
    expect(isVerseStartLine('Just a sentence.')).toBe(false);
  });

  it('empty line', () => {
    expect(isVerseStartLine('')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Exclusion patterns — should return false
// ---------------------------------------------------------------------------

describe('isVerseStartLine → false for excluded patterns', () => {
  it('- reference …', () => {
    expect(isVerseStartLine('- Reference: John 3:16')).toBe(false);
  });

  it('- **Original key words …', () => {
    expect(isVerseStartLine('- **Original key words:**')).toBe(false);
  });

  it('- **Original language details …', () => {
    expect(isVerseStartLine('- **Original language details:**')).toBe(false);
  });

  it('- Hebrew: …', () => {
    expect(isVerseStartLine('- Hebrew: some word')).toBe(false);
  });

  it('- Greek: …', () => {
    expect(isVerseStartLine('- Greek: logos')).toBe(false);
  });

  it('- Meaning: …', () => {
    expect(isVerseStartLine('- Meaning: love')).toBe(false);
  });

  it('- original key words (no bold)', () => {
    expect(isVerseStartLine('- original key words:')).toBe(false);
  });

  it('- original language details (no bold)', () => {
    expect(isVerseStartLine('- original language details:')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// partitionStreamingBlocks — only terminated (quote + reference) blocks
// become cards mid-stream; partial tails stay as plain text.
// ---------------------------------------------------------------------------

describe('partitionStreamingBlocks', () => {
  it('passes everything through when all blocks are terminated', () => {
    const blocks = [
      { reference: 'JHN 3:16', shortQuote: 'For God so loved…' },
      { reference: 'ROM 8:28', shortQuote: 'And we know…' },
    ];
    const { terminated, pending } = partitionStreamingBlocks(blocks);
    expect(terminated).toHaveLength(2);
    expect(pending).toHaveLength(0);
  });

  it('holds back the unterminated tail (no reference yet)', () => {
    const blocks = [
      { reference: 'JHN 3:16', shortQuote: 'For God so loved…' },
      { reference: null, shortQuote: '“And we know that in all thin' },
    ];
    const { terminated, pending } = partitionStreamingBlocks(blocks);
    expect(terminated.map((b) => b.reference)).toEqual(['JHN 3:16']);
    expect(pending).toHaveLength(1);
  });

  it('treats reference-less cards and empty quotes as pending', () => {
    const blocks = [
      { reference: null, shortQuote: 'Some text without a ref' },
      { reference: 'GEN 1:1', shortQuote: '   ' },
    ];
    const { terminated, pending } = partitionStreamingBlocks(blocks);
    expect(terminated).toHaveLength(0);
    expect(pending).toHaveLength(2);
  });

  it('handles empty input', () => {
    expect(partitionStreamingBlocks([])).toEqual({ terminated: [], pending: [] });
  });
});
// ---------------------------------------------------------------------------
// extractReference — must not swallow prose before a real reference.
// ---------------------------------------------------------------------------
describe('extractReference', () => {
  const block = (referenceLine: string) => [
    '- "For God so loved the world..."',
    referenceLine,
  ];
  it('extracts canonical codes, full names, and numbered books', () => {
    expect(extractReference(block('- **JHN 3:16 (BSB)**'))).toBe('JHN 3:16');
    expect(extractReference(block('- **Genesis 1:1**'))).toBe('Genesis 1:1');
    expect(extractReference(block('- **1 Cor 13:4 (BSB)**'))).toBe('1 Cor 13:4');
    expect(extractReference(block('- **Song of Solomon 1:1**'))).toBe('Song of Solomon 1:1');
  });
  it('does not capture leading prose such as "See" or "Read in"', () => {
    expect(extractReference(block('See John 3:16'))).toBe('John 3:16');
    expect(extractReference(block('Read in John 3:16'))).toBe('John 3:16');
    expect(extractReference(block('Read in 1 John 3:16'))).toBe('1 John 3:16');
    expect(extractReference(block('Read Song of Songs 1:1'))).toBe('Song of Songs 1:1');
  });
  it('normalizes en-dash ranges and produces references the study pane can parse', () => {
    const ref = extractReference(block('- **JHN 3:16\u201318**'));
    expect(ref).toBe('JHN 3:16-18');
    expect(parseStudyRef(ref as string)).toEqual({ book: 'JHN', chapter: 3, verse: 16, endVerse: 18 });
    for (const sample of ['John 3:16', '1 John 3:16', 'Song of Solomon 1:1']) {
      expect(parseStudyRef(extractReference(block(sample)) as string)).not.toBeNull();
    }
  });
  it('returns null when no valid reference is present', () => {
    expect(extractReference(block('Read grace 3:16'))).toBeNull();
    expect(extractReference(block('No reference here'))).toBeNull();
  });
});
