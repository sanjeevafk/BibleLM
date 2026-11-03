/**
 * Sets up and populates the SQLite FTS5 table in Turso.
 * Usage: npx ts-node --project tsconfig.scripts.json scripts/setup-turso-fts.ts
 */

import dotenv from 'dotenv';
dotenv.config({ path: '.dev.vars' });
dotenv.config();

import { getTursoClient } from '../lib/db';

async function main() {
  const client = getTursoClient();
  if (!client) {
    console.error('Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN in environment.');
    process.exit(1);
  }

  console.log('Ensuring verses_fts table exists in Turso...');
  await client.execute(`
    CREATE VIRTUAL TABLE IF NOT EXISTS verses_fts USING fts5(
      id,
      text,
      tokenize='porter unicode61'
    )
  `);

  console.log('Checking row count in verses_fts...');
  const countRes = await client.execute('SELECT COUNT(*) as count FROM verses_fts');
  const existingCount = Number(countRes.rows[0]?.count ?? 0);
  console.log(`Current verses_fts rows: ${existingCount}`);

  if (existingCount < 31086) {
    console.log('Syncing all verses into verses_fts...');
    const t0 = performance.now();
    await client.execute('DELETE FROM verses_fts');
    await client.execute('INSERT INTO verses_fts(id, text) SELECT id, text FROM verses');
    console.log(`Inserted in ${(performance.now() - t0).toFixed(2)} ms.`);
  } else {
    console.log('verses_fts already fully populated.');
  }

  console.log('Done!');
}

main().catch((err) => {
  console.error('Fatal error setting up Turso FTS:', err);
  process.exit(1);
});
