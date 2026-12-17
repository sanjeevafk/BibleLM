import { validateDataIntegrity } from '../../lib/validate-data';

const HEALTH_TIMEOUT_MS = 5000;

/**
 * GET /api/health — liveness/readiness probe for Cloudflare Workers / orchestrators.
 * Validates local data integrity (when local datasets are present) with a short timeout.
 */
export async function handleHealth(): Promise<Response> {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      validateDataIntegrity(),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error('health timeout')), HEALTH_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    console.error('[health] data integrity check failed:', error);
    return Response.json(
      { status: 'degraded', timestamp: new Date().toISOString() },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  }
  return Response.json(
    { status: 'ok', timestamp: new Date().toISOString() },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
