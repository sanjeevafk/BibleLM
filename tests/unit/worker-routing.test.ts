import { describe, it, expect } from 'vitest';
import worker from '@/worker/index';
import type { WorkerEnv } from '@/worker/types';

describe('Worker HTTP routing and method validation', () => {
  const mockEnv = {} as WorkerEnv;

  it('returns 405 Method Not Allowed when /api/chat is requested via GET', async () => {
    const req = new Request('http://localhost/api/chat', { method: 'GET' });
    const res = await worker.fetch(req, mockEnv);

    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST, OPTIONS');
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('Method Not Allowed');
    expect(body.message).toContain('POST is required for /api/chat');
  });

  it('returns 405 Method Not Allowed when /api/evaluate is requested via GET', async () => {
    const req = new Request('http://localhost/api/evaluate', { method: 'GET' });
    const res = await worker.fetch(req, mockEnv);

    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST, OPTIONS');
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('Method Not Allowed');
  });

  it('returns 404 Not Found for unknown /api/ endpoints', async () => {
    const req = new Request('http://localhost/api/unknown-endpoint', { method: 'GET' });
    const res = await worker.fetch(req, mockEnv);

    expect(res.status).toBe(404);
    const body = await res.json() as { error: string };
    expect(body.error).toBe('Not Found');
  });

  it('responds with 204 No Content for OPTIONS preflight', async () => {
    const req = new Request('http://localhost/api/chat', { method: 'OPTIONS' });
    const res = await worker.fetch(req, mockEnv);

    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});
