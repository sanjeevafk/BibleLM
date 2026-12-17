import fs from 'fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  clearTranslationCache,
  getTranslationVerse,
  setTranslationAssetFetcher,
} from '@/lib/translations';
import { clearVerseContextCache, resolveVerseText } from '@/lib/retrieval/verse-fetch';
import { clearL1Cache } from '@/lib/cache';

const KJV_JOHN = {
  '3': {
    '16': 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.',
  },
};

const WEB_JOHN = {
  '3': {
    '16': 'For God so loved the world, that he gave his one and only Son, that whoever believes in him should not perish, but have eternal life.',
  },
};

describe('Worker ASSETS translation fallback', () => {
  beforeEach(() => {
    clearTranslationCache();
    clearVerseContextCache();
    clearL1Cache();
    setTranslationAssetFetcher(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setTranslationAssetFetcher(null);
    clearTranslationCache();
    clearVerseContextCache();
    clearL1Cache();
    delete process.env.BIBLELM_DISABLE_DB;
    delete process.env.BIBLELM_DISABLE_EXTERNAL_FALLBACK;
  });

  it('loads KJV and WEB verses from ASSETS when local translation files are absent', async () => {
    const realExistsSync = fs.existsSync.bind(fs);
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
      if (String(p).includes('translations')) return false;
      return realExistsSync(p);
    });

    const requestedUrls: string[] = [];
    setTranslationAssetFetcher({
      fetch: async (req) => {
        const url = typeof req === 'string' ? req : req.url;
        requestedUrls.push(url);
        if (url.endsWith('/data/translations/kjv-JHN.json')) {
          return new Response(JSON.stringify(KJV_JOHN), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/data/translations/web-JHN.json')) {
          return new Response(JSON.stringify(WEB_JOHN), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    });

    const kjvText = await getTranslationVerse('JHN 3:16', 'KJV');
    const webText = await getTranslationVerse('JHN 3:16', 'WEB');

    expect(kjvText).toContain('only begotten Son');
    expect(webText).toContain('one and only Son');
    expect(requestedUrls).toEqual([
      'https://assets.invalid/data/translations/kjv-JHN.json',
      'https://assets.invalid/data/translations/web-JHN.json',
    ]);
  });

  it('ignores HTML SPA fallbacks and does not permanently cache transient ASSETS errors', async () => {
    const realExistsSync = fs.existsSync.bind(fs);
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
      if (String(p).includes('translations')) return false;
      return realExistsSync(p);
    });

    let attempt = 0;
    setTranslationAssetFetcher({
      fetch: async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response('<!doctype html><html></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (attempt === 2) {
          return new Response('Unavailable', { status: 503 });
        }
        return new Response(JSON.stringify(KJV_JOHN), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    expect(await getTranslationVerse('JHN 3:16', 'KJV')).toBeNull();
    expect(await getTranslationVerse('JHN 3:16', 'KJV')).toBeNull();
    expect(await getTranslationVerse('JHN 3:16', 'KJV')).toContain('only begotten Son');
  });

  it('routes KJV direct references through scripture-engine:instant in Worker POST without external API or LLM', async () => {
    process.env.BIBLELM_DISABLE_DB = '1';
    process.env.BIBLELM_DISABLE_EXTERNAL_FALLBACK = '1';
    const realExistsSync = fs.existsSync.bind(fs);
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
      if (String(p).includes('data')) return false;
      return realExistsSync(p);
    });

    const mockAssets = {
      fetch: async (req: Request) => {
        if (req.url.endsWith('/data/translations/kjv-JHN.json')) {
          return new Response(JSON.stringify(KJV_JOHN), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    };

    // Verify resolveVerseText picks up ASSETS once wired via Worker POST.
    setTranslationAssetFetcher(mockAssets);
    const resolved = await resolveVerseText('JHN 3:16', 'KJV');
    expect(resolved?.translation).toBe('KJV');
    expect(resolved?.text).toContain('only begotten Son');

    clearTranslationCache();
    clearVerseContextCache();
    setTranslationAssetFetcher(null);

    const { POST } = await import('@/worker/routes/chat');
    const req = new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        translation: 'KJV',
        messages: [{ role: 'user', content: 'John 3:16' }],
      }),
    });

    const res = await POST(req, { ASSETS: mockAssets });
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain('"modelUsed":"scripture-engine:instant"');
    expect(sse).toContain('only begotten Son');
  });
});
