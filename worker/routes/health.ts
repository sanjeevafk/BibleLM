/**
 * GET /api/health — lightweight liveness probe for Cloudflare Workers / orchestrators.
 */
export async function handleHealth(): Promise<Response> {
  return Response.json(
    { status: 'ok', timestamp: new Date().toISOString() },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
