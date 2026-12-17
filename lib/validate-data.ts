import fs from 'fs/promises';
import path from 'path';
import { getSharedBibleIndex } from './bible-index';

const DEFAULT_DATA_DIR = path.join(/* turbopackIgnore: true */ process.cwd(), 'data');
const MAJOR_OPENHEBREW_BOOKS = ['Gen', 'Exo', 'Lev', 'Num', 'Deu', 'Psa', 'Isa'];
const REQUIRED_TRANSLATIONS = ['KJV', 'NHEB', 'ASV'];

let defaultValidationPromise: Promise<void> | null = null;

async function hasDataDir(dataDir: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dataDir);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function readJson<T>(filePath: string, label: string): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Data integrity check failed: missing or invalid ${label}.`);
  }
}

async function validateDataDir(dataDir: string): Promise<void> {
  // Edge runtimes may not expose the local data directory (for example when
  // datasets are served from Turso or an external API). In that case there is
  // nothing local to validate and the probe stays healthy.
  if (!(await hasDataDir(dataDir))) return;

  const [morphhbIndex, openHebrewIndex, translationsIndex] = await Promise.all([
    readJson<Record<string, unknown>>(path.join(dataDir, 'morphhb-index.json'), 'morphhb-index.json'),
    readJson<Record<string, Record<string, unknown>>>(
      path.join(dataDir, 'openhebrewbible-index.json'),
      'openhebrewbible-index.json'
    ),
    readJson<Record<string, unknown>>(path.join(dataDir, 'translations-index.json'), 'translations-index.json'),
  ]);

  const morphhbBooks = Object.keys(morphhbIndex || {});
  if (morphhbBooks.length !== 39) {
    throw new Error(
      `Data integrity check failed: morphhb-index.json expected 39 books, found ${morphhbBooks.length}.`
    );
  }

  for (const book of MAJOR_OPENHEBREW_BOOKS) {
    const layers = openHebrewIndex?.[book];
    if (!layers) {
      throw new Error(`Data integrity check failed: openhebrewbible-index.json missing ${book} layers.`);
    }
    if (Object.keys(layers).length === 0) {
      throw new Error(`Data integrity check failed: openhebrewbible-index.json has no layers for ${book}.`);
    }
  }

  for (const required of REQUIRED_TRANSLATIONS) {
    if (!translationsIndex?.[required]) {
      throw new Error(
        `Data integrity check failed: translations-index.json missing ${required} translation.`
      );
    }
  }

  const bibleIndex =
    dataDir === DEFAULT_DATA_DIR
      ? getSharedBibleIndex()
      : await readJson<Record<string, { text?: string }>>(
          path.join(dataDir, 'bible-full-index.json'),
          'bible-full-index.json'
        );
  const sample = Object.entries(bibleIndex).slice(0, 10);
  if (sample.length === 0) {
    throw new Error('Data integrity check failed: bible-full-index.json is empty.');
  }
  for (const [reference, verse] of sample) {
    if (!verse?.text || !verse.text.trim()) {
      throw new Error(`Data integrity check failed: bible-full-index.json has empty text for ${reference}.`);
    }
  }
}

export function validateDataIntegrity(dataDir = DEFAULT_DATA_DIR): Promise<void> {
  if (dataDir !== DEFAULT_DATA_DIR) {
    return validateDataDir(dataDir);
  }
  if (!defaultValidationPromise) {
    defaultValidationPromise = validateDataDir(dataDir).catch((error: unknown) => {
      // Do not cache failures so a transient read error can recover.
      defaultValidationPromise = null;
      throw error;
    });
  }
  return defaultValidationPromise;
}
