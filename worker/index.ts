import type { WorkerEnv } from './types';
import { handleChat } from './routes/chat';
import { handleHealth } from './routes/health';
import { handleEvaluate } from './routes/evaluate';
import { handleKeepAlive } from './routes/keep-alive';
import { ensureDbReady } from '../lib/db';

const CORS_ALLOWED_METHODS = 'GET,HEAD,PUT,POST,DELETE,PATCH,QUERY';

function createPreflightResponse(request: Request): Response {
  const headers = new Headers({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': CORS_ALLOWED_METHODS,
  });
  const requestedHeaders = request.headers.get('Access-Control-Request-Headers');
  if (requestedHeaders) {
    headers.set(
      'Access-Control-Allow-Headers',
      requestedHeaders.split(',').map((header) => header.trim()).join(',')
    );
    headers.append('Vary', 'Access-Control-Request-Headers');
  }
  return new Response(null, { status: 204, statusText: 'No Content', headers });
}

function addCorsHeaders(request: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function propagateEnvironment(env: WorkerEnv): void {
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && !process.env[key]) {
      process.env[key] = value;
    }
  }

  if (process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
    process.env.POSTGRES_URL = process.env.DATABASE_URL;
  }
  if (process.env.POSTGRES_URL && !process.env.DATABASE_URL) {
    process.env.DATABASE_URL = process.env.POSTGRES_URL;
  }
}

async function fetchFromAssets(request: Request, env: WorkerEnv, requestUrl: URL): Promise<Response> {
  if (!env.ASSETS) {
    return new Response('Not Found', { status: 404 });
  }

  const response = await env.ASSETS.fetch(request);
  if (response.status !== 404 || !request.headers.get('accept')?.includes('text/html')) {
    return response;
  }

  const indexUrl = new URL('/index.html', requestUrl);
  return env.ASSETS.fetch(new Request(indexUrl.toString(), request));
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    try {
      propagateEnvironment(env);

      if (request.method === 'OPTIONS') {
        return createPreflightResponse(request);
      }

      const requestUrl = new URL(request.url);
      const { pathname } = requestUrl;
      let response: Response;

      if (pathname === '/api/health' && (request.method === 'GET' || request.method === 'HEAD')) {
        response = await handleHealth();
      } else if (pathname === '/api/chat') {
        if (request.method === 'POST') {
          // Speculative pre-warm: overlaps Turso connection/TLS handshake with body parsing
          ensureDbReady().catch(() => {});
          response = await handleChat(request, env);
        } else {
          response = Response.json(
            {
              error: 'Method Not Allowed',
              message:
                'POST is required for /api/chat. Visit https://biblelm.worksforme.tech to use the chat interface.',
            },
            {
              status: 405,
              headers: { Allow: 'POST, OPTIONS' },
            }
          );
        }
      } else if (pathname === '/api/evaluate') {
        if (request.method === 'POST') {
          response = await handleEvaluate(request, env);
        } else {
          response = Response.json(
            {
              error: 'Method Not Allowed',
              message: 'POST is required for /api/evaluate.',
            },
            {
              status: 405,
              headers: { Allow: 'POST, OPTIONS' },
            }
          );
        }
      } else if (
        pathname === '/api/keep-alive' &&
        (request.method === 'GET' || request.method === 'HEAD')
      ) {
        response = await handleKeepAlive(request, env);
      } else if (pathname.startsWith('/api/')) {
        response = Response.json({ error: 'Not Found' }, { status: 404 });
      } else {
        response = await fetchFromAssets(request, env, requestUrl);
      }

      return addCorsHeaders(request, response);
    } catch (error) {
      console.error('[worker-fatal]', error);
      const errorResponse = Response.json(
        {
          error: 'An unexpected edge worker error occurred.',
          message: error instanceof Error ? error.message : String(error),
        },
        {
          status: 500,
          headers: { 'Cache-Control': 'no-store' },
        }
      );
      return addCorsHeaders(request, errorResponse);
    }
  },
};
