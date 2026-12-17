import { enforceRateLimit } from '../lib/rate-limit';
import { getRateLimitKey } from '../lib/ip-utils';
import type { WorkerEnv } from '../types';

const KEEP_ALIVE_WINDOW_SECONDS = 60;
const KEEP_ALIVE_MAX_REQUESTS = 120;

export async function handleKeepAlive(req: Request, env?: WorkerEnv): Promise<Response> {
  const { allowed } = await enforceRateLimit({
    binding: env?.KEEP_ALIVE_RATE_LIMIT,
    key: `keepalive:${getRateLimitKey(req)}`,
    maxRequests: KEEP_ALIVE_MAX_REQUESTS,
    windowMs: KEEP_ALIVE_WINDOW_SECONDS * 1000,
    label: 'keep-alive',
  });
  if (!allowed) {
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
