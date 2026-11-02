import { inMemoryRateLimit } from '../../lib/rate-limit-memory';
import { getRateLimitKey } from '../lib/ip-utils';
import type { WorkerEnv } from '../types';

const KEEP_ALIVE_WINDOW_SECONDS = 60;
const KEEP_ALIVE_MAX_REQUESTS = 120;

async function checkKeepAliveLimit(req: Request, env?: WorkerEnv): Promise<boolean> {
  const key = `keepalive:${getRateLimitKey(req)}`;
  if (env?.KEEP_ALIVE_RATE_LIMIT) {
    try {
      return (await env.KEEP_ALIVE_RATE_LIMIT.limit({ key })).success;
    } catch (error) {
      console.warn('[keep-alive] Native rate-limit binding failed; falling back to memory.', error);
    }
  }

  return inMemoryRateLimit(
    key,
    KEEP_ALIVE_MAX_REQUESTS,
    KEEP_ALIVE_WINDOW_SECONDS * 1000
  ).allowed;
}

export async function handleKeepAlive(req: Request, env?: WorkerEnv): Promise<Response> {
  if (!(await checkKeepAliveLimit(req, env))) {
    return Response.json({ error: 'Rate limit exceeded' }, {
      status: 429,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const noCacheHeaders = {
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  };
  if (req.method === 'HEAD') {
    return new Response(null, { status: 200, headers: noCacheHeaders });
  }

  return Response.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
  }, {
    status: 200,
    headers: noCacheHeaders,
  });
}
