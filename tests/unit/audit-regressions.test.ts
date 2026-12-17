import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { classifyAndExpand, decomposeQuery } from '@/lib/query-utils';
import { extractDirectReferences } from '@/lib/retrieval/verse-fetch';
import { buildCacheKey, buildRetrievalContextCacheKey, clearL1Cache } from '@/lib/cache';
import { scrubInvalidCitations } from '@/worker/lib/citation-scrubber';
import { decodeMorph } from '@/lib/morph-utils';
import { applyTopicGuards } from '@/lib/retrieval/topic-guards';
import { MessageContent } from '@/components/MessageContent';
import { normalizeTranslation } from '@/worker/lib/validation';
import {
  initRustEngine,
  resetRustEngineForTesting,
  rustScrubCitations,
  rustFuseRrf,
  rustEnrichVerse,
} from '@/lib/rust-bridge';
import type { VerseContext } from '@/lib/bible-fetch';

describe('Audit Regression Suite', () => {
  beforeEach(() => {
    clearL1Cache();
  });

  describe('Query parsing and normalization', () => {
    it('detects DIRECT_REFERENCE across all canonical Bible books without breaking unrelated prose', () => {
      expect(classifyAndExpand('Matthew 5:3').intent).toBe('DIRECT_REFERENCE');
      expect(classifyAndExpand('Isaiah 53:5').intent).toBe('DIRECT_REFERENCE');
      expect(classifyAndExpand('Philemon 1:6').intent).toBe('DIRECT_REFERENCE');
      expect(classifyAndExpand('Song of Solomon 2:1').intent).toBe('DIRECT_REFERENCE');

      // "ex" must only expand when followed by a chapter/verse number
      const exWife = classifyAndExpand('forgiving an ex wife');
      expect(exWife.expandedQuery).not.toContain('exodus');
      expect(exWife.expandedQuery).toContain('ex');
    });

    it('only decomposes explicit comparison queries, not topical phrases', () => {
      expect(decomposeQuery('how to pray')).toEqual(['how to pray']);
      expect(decomposeQuery('grace and peace')).toEqual(['grace and peace']);
      expect(decomposeQuery('compare Matthew 5 and Luke 6')).toEqual([
        'Matthew 5',
        'Luke 6',
      ]);
    });

    it('extracts Philemon, Song of Solomon, and single-chapter Jude refs accurately', () => {
      const refs = (s: string) => extractDirectReferences(s).map((r) => `${r.book} ${r.chapter}:${r.verse}`);
      expect(refs('Philemon 1:6')).toEqual(['PHM 1:6']);
      expect(refs('Jude 5')).toEqual(['JUD 1:5']);
      expect(refs('Song of Solomon 2:1')).toEqual(['SNG 2:1']);
    });

    it('normalizes supported translations and defaults unknown ones to BSB', () => {
      expect(normalizeTranslation(' web ')).toBe('WEB');
      expect(normalizeTranslation('NIV')).toBe('BSB');
      expect(normalizeTranslation(null)).toBe('BSB');
    });
  });

  describe('Cache key separation', () => {
    it('separates verse lookups from explanation questions and chapter lookups', () => {
      const bareVerse = buildCacheKey({ query: 'John 3:16', translation: 'BSB', model: 'default' });
      const explainVerse = buildCacheKey({ query: 'What does John 3:16 mean', translation: 'BSB', model: 'default' });
      const chapterOnly = buildCacheKey({ query: 'John 3', translation: 'BSB', model: 'default' });
      const verseOne = buildCacheKey({ query: 'John 3:1', translation: 'BSB', model: 'default' });

      expect(bareVerse).not.toBe(explainVerse);
      expect(chapterOnly).not.toBe(verseOne);
    });

    it('avoids retrieval cache key collisions on queries sharing a >200-char prefix', () => {
      const prefix = 'what does scripture teach about faithfulness in trials '.repeat(5);
      const k1 = buildRetrievalContextCacheKey({
        query: `${prefix} part alpha`,
        translation: 'BSB',
        version: 'v1',
      });
      const k2 = buildRetrievalContextCacheKey({
        query: `${prefix} part omega`,
        translation: 'BSB',
        version: 'v1',
      });

      expect(k1).not.toBe(k2);
    });
  });

  describe('Citation scrubber boundary and bracket preservation', () => {
    const verse = (reference: string): VerseContext => ({
      reference,
      text: 'Sample verse text',
      translation: 'BSB',
      original: [],
    });

    it('does not corrupt GEN 1:10 when stripping GEN 1:1', () => {
      const out = scrubInvalidCitations('Compare GEN 1:10 with GEN 1:1.', [verse('GEN 1:10')]);
      expect(out).toContain('GEN 1:10');
      expect(out).not.toContain('GEN 1:1.');
    });

    it('keeps valid citation text when removing unwhitelisted sibling in parentheses', () => {
      const out = scrubInvalidCitations('(see John 3:16 and Romans 8:28)', [verse('JHN 3:16')]);
      expect(out).toContain('John 3:16');
      expect(out).not.toContain('Romans 8:28');
      expect(out.startsWith('(')).toBe(true);
      expect(out.endsWith(')')).toBe(true);
    });

    it('keeps "See John 3:16" valid and strips [jhn 3:16] when whitelist is empty', () => {
      expect(scrubInvalidCitations('See John 3:16.', [verse('JHN 3:16')])).toBe('See John 3:16.');
      expect(scrubInvalidCitations('Claim [jhn 3:16].', [])).not.toContain('jhn 3:16');
    });
  });

  describe('Greek Robinson morphology decoding', () => {
    it('decodes Robinson noun/adjective/verb/preposition tags without Hebrew prefix stripping', () => {
      expect(decodeMorph('A-NSM')?.description).toContain('Adjective');
      expect(decodeMorph('A-NSM')?.description).toContain('Nominative');
      expect(decodeMorph('PREP')?.description).toBe('Preposition');
      expect(decodeMorph('V-AAI-3S')?.description).toContain('Verb');
      expect(decodeMorph('T-DSM')?.description).toContain('Definite Article');
    });
  });

  describe('Topic guard word boundaries', () => {
    it('does not trigger murder guard on "skill"', () => {
      const out = applyTopicGuards('how to develop a skill', [
        { reference: 'PRO 22:29', text: 'Do you see a man skilled in his work?', translation: 'BSB', original: [] },
      ]);
      expect(out.map((v) => v.reference)).toEqual(['PRO 22:29']);
    });
  });

  describe('Markdown paragraph flushing around blocks', () => {
    it('preserves blockquotes and lists immediately following a paragraph', () => {
      const html = renderToStaticMarkup(
        React.createElement(MessageContent, {
          content: 'First paragraph line.\n> Quoted verse line\n\nSecond paragraph.\n- Bullet item one',
        }),
      );
      expect(html).toContain('<p>First paragraph line.</p>');
      expect(html).toContain('<blockquote>');
      expect(html).toContain('Quoted verse line');
      expect(html).toContain('<ul><li>Bullet item one</li></ul>');
    });
  });

  describe('Rust WASM bridge parity and fixes', () => {
    it('handles Song of Songs citations, boundary scrubbing, union RRF, and compound-book enrichment', async () => {
      resetRustEngineForTesting();
      await initRustEngine();

      expect(rustScrubCitations('Read Song of Songs 1:1.', ['SNG 1:1'])).toContain('Song of Songs 1:1');
      const boundary = rustScrubCitations('Compare GEN 1:10 with GEN 1:1.', ['GEN 1:10']);
      expect(boundary).toContain('GEN 1:10');
      expect(boundary).not.toContain('GEN 1:1.');

      const fused = rustFuseRrf(['GEN 1:1'], ['JHN 3:16'], 60);
      expect(fused.map((r) => r.verseId)).toEqual(expect.arrayContaining(['GEN 1:1', 'JHN 3:16']));

      const enriched = await rustEnrichVerse('1 John 3:16');
      expect(enriched).not.toBeNull();
    });
  });
});
