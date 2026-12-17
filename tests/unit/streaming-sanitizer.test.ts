import { describe, it, expect } from 'vitest';
import {
  PROMPT_DISCLOSURE_REFUSAL,
  createIncrementalLeakDetector,
  findSafeHoldbackOffset,
} from '@/worker/lib/prompt-leak-guard';
import {
  createStreamingResponseSanitizer,
  normalizeResponseContent,
} from '@/worker/lib/response-normalizer';
import { SYSTEM_PROMPT } from '@/lib/prompts';
import type { VerseContext } from '@/lib/bible-fetch';

function verse(reference: string, text = 'For God so loved the world.'): VerseContext {
  return { reference, text, translation: 'BSB', original: [] };
}

describe('incremental prompt leak guard & streaming sanitizer', () => {
  it('holds back trailing tokens to prevent split-chunk leak exposure', () => {
    const buffer = 'one two three four five six seven eight nine ten eleven twelve';
    const offset = findSafeHoldbackOffset(buffer, 10);
    expect(buffer.slice(0, offset).trim()).toBe('one two');
    expect(buffer.slice(offset)).toContain('three four');
  });

  it('detects prompt disclosure even when a trigger word is split across chunks', () => {
    const detector = createIncrementalLeakDetector();
    expect(detector.checkChunk('You are an insightful, empathetic, and know')).toBe(false);
    expect(detector.checkChunk('ledgeable biblical chatbot.')).toBe(true);
  });

  it('streams completed sentences incrementally while scrubbing invalid citations', () => {
    const sanitizer = createStreamingResponseSanitizer([verse('JHN 3:16')]);
    const emitted: string[] = [];

    const first = sanitizer.push('God loves the world (see Romans 9:13). ');
    expect(first.blocked).toBe(false);
    // Still inside leak holdback window until enough trailing words arrive.
    expect(first.deltas).toEqual([]);

    const second = sanitizer.push(
      'John 3:16 declares this truth clearly to everyone who believes in him today and forever.'
    );
    expect(second.blocked).toBe(false);
    expect(second.deltas.length).toBeGreaterThan(0);
    emitted.push(...second.deltas);
    // First sentence should have arrived cleanly WITHOUT the invalid citation or missing space.
    expect(emitted.join('')).toBe('God loves the world. ');

    const fin = sanitizer.finish();
    expect(fin.blocked).toBe(false);
    emitted.push(...fin.deltas);
    expect(fin.content).toContain('God loves the world.');
    expect(fin.content).not.toContain('Romans 9:13');
    expect(fin.content).toContain('John 3:16');
  });

  it('preserves valid citations inside mixed parentheticals across chunks identically to scrubInvalidCitations', () => {
    const sanitizer = createStreamingResponseSanitizer([verse('JHN 3:16')]);
    const r1 = sanitizer.push('Salvation is by grace (see John 3:16 and Romans 8:28). ');
    const r2 = sanitizer.push('This promise brings lasting hope and assurance to weary believers everywhere.');
    const fin = sanitizer.finish();
    expect(r1.blocked || r2.blocked || fin.blocked).toBe(false);
    expect(fin.content).toContain('(see John 3:16');
    expect(fin.content).not.toContain('Romans 8:28');
  });

  it('normalizes structured Reference and morph lines comparably to batch normalization', () => {
    const verses = [verse('JHN 3:16')];
    const raw = [
      'God loves the world.',
      '',
      'Reference: John 3:16',
      '**Original key words:**',
      'orig|ἠγάπησεν|ēgapēsen|G25|loved',
    ].join('\n');

    const sanitizer = createStreamingResponseSanitizer(verses);
    for (let i = 0; i < raw.length; i += 11) {
      sanitizer.push(raw.slice(i, i + 11));
    }
    const streamed = sanitizer.finish();
    const batch = normalizeResponseContent(raw, verses);
    expect(streamed.content).toBe(batch);
  });

  it('blocks full or mid-stream prompt leaks before any leaked shingle token emits', () => {
    const sanitizer = createStreamingResponseSanitizer([verse('JHN 3:16')]);
    const benign = 'Scripture speaks clearly about God loving the world in John 3:16. ';
    const leaked = SYSTEM_PROMPT.slice(0, 180);

    const emittedBeforeLeak: string[] = [];
    for (const part of [benign, 'Here are the next thoughts ', 'with more context: ', leaked]) {
      const res = sanitizer.push(part);
      emittedBeforeLeak.push(...res.deltas);
      if (res.blocked) break;
    }

    const joined = emittedBeforeLeak.join('').toLowerCase();
    expect(joined).not.toContain('insightful');
    expect(joined).not.toContain('biblical chatbot');
    const fin = sanitizer.finish();
    expect(fin.blocked).toBe(true);
    expect(fin.content).toBe(PROMPT_DISCLOSURE_REFUSAL);
  });

  it('flushes short responses under the holdback threshold cleanly on finish', () => {
    const sanitizer = createStreamingResponseSanitizer([]);
    const p = sanitizer.push('Grace and peace to you.');
    expect(p.deltas).toEqual([]);
    const fin = sanitizer.finish();
    expect(fin.blocked).toBe(false);
    expect(fin.content).toBe('Grace and peace to you.');
    expect(fin.deltas).toEqual(['Grace and peace to you.']);
  });
});
