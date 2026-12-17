import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { handleHealth } from '@/worker/routes/health';
import { validateDataIntegrity } from '@/lib/validate-data';

describe('health readiness', () => {
  it('returns 200 ok when local datasets are valid', async () => {
    const response = await handleHealth();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(typeof body.timestamp).toBe('string');
  });

  it('rejects when a local data directory is present but incomplete', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'biblelm-health-'));
    try {
      await expect(validateDataIntegrity(dataDir)).rejects.toThrow(/Data integrity check failed/);
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});
