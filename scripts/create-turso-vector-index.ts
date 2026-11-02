import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createClient } from '@libsql/client';

dotenv.config({ path: '.env.local' });

const EMBEDDING_DIMENSIONS = 384;
const VECTOR_INDEX = 'idx_verse_embeddings';
const REFERENCE_TO_VERIFY = 'JHN 3:16';

async function main(): Promise<void> {
  if (process.env.ALLOW_TURSO_VECTOR_INDEX_CREATE !== '1') {
    throw new Error('Set ALLOW_TURSO_VECTOR_INDEX_CREATE=1 to create the Turso vector index.');
  }

  const url = process.env.TURSO_DATABASE_URL;
  if (!url) throw new Error('Missing TURSO_DATABASE_URL in .env.local');

  const root = process.cwd();
  const orderPath = path.join(root, 'data/embeddings/bge-small-en-v1.5-384-order.json');
  const vectorPath = path.join(root, 'data/embeddings/bge-small-en-v1.5-384.bin');
  const order = JSON.parse(fs.readFileSync(orderPath, 'utf8')) as string[];
  const bytes = fs.readFileSync(vectorPath);
  const vectors = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const referenceIndex = order.indexOf(REFERENCE_TO_VERIFY);

  if (referenceIndex < 0 || vectors.length !== order.length * EMBEDDING_DIMENSIONS) {
    throw new Error('The local BGE vector files are incomplete or out of sync.');
  }
  const expectedCount = order.length;

  const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  try {
    const tableCountResult = await client.execute('SELECT count(*) AS count FROM verse_embeddings');
    const storedCount = Number(tableCountResult.rows[0]?.count ?? 0);
    if (storedCount !== expectedCount) {
      throw new Error(`Expected ${expectedCount} stored vectors, found ${storedCount}; index creation stopped.`);
    }

    const storedVectorResult = await client.execute({
      sql: 'SELECT vector_extract(embedding) AS vector FROM verse_embeddings WHERE verse_id = ? LIMIT 1',
      args: [REFERENCE_TO_VERIFY],
    });
    const storedVector = storedVectorResult.rows[0]?.vector;
    const storedDimensions = storedVector ? JSON.parse(String(storedVector)).length : 0;
    if (storedDimensions !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Expected stored vectors with ${EMBEDDING_DIMENSIONS} dimensions, found ${storedDimensions}; index creation stopped.`
      );
    }

    const existingIndex = await client.execute({
      sql: "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?",
      args: [VECTOR_INDEX],
    });
    if (existingIndex.rows.length > 0) {
      await client.execute(`REINDEX ${VECTOR_INDEX}`);
    } else {
      await client.execute(
        `CREATE INDEX ${VECTOR_INDEX} ON verse_embeddings(libsql_vector_idx(embedding))`
      );
    }

    const start = referenceIndex * EMBEDDING_DIMENSIONS;
    const queryVector = JSON.stringify(Array.from(vectors.subarray(start, start + EMBEDDING_DIMENSIONS)));
    const verification = await client.execute({
      sql: `SELECT verses.verse_id
            FROM vector_top_k('${VECTOR_INDEX}', vector32(?), 5) AS nearest
            JOIN verse_embeddings AS verses ON verses.rowid = nearest.id`,
      args: [queryVector],
    });
    const nearestReferences = verification.rows.map((row) => String(row.verse_id));
    if (!nearestReferences.includes(REFERENCE_TO_VERIFY)) {
      throw new Error(`Index query did not return ${REFERENCE_TO_VERIFY}; received ${nearestReferences.join(', ') || 'no rows'}.`);
    }

    console.log(JSON.stringify({ indexVerified: true, storedCount, nearestReferences }));
  } finally {
    client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Turso vector index creation failed.');
  process.exitCode = 1;
});
