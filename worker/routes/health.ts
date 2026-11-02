import { validateDataIntegrity } from '../../lib/validate-data';

/**
 * GET /api/health — lightweight liveness probe for Cloudflare Workers / orchestrators.
 * Checks local data integrity with a short timeout.
 */
export async function handleHealth(): Promise<Response> {
  try {
    await Promise.race([
      validateDataIntegrity(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('health timeout')), 5000)),
    ]);
  } catch (error) {
    console.error('[health] data integrity check failed:', error);
    return Response.json(
      { status: 'degraded', timestamp: new Date().toISOString() },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return Response.json(
    { status: 'ok', timestamp: new Date().toISOString() },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
