/**
 * Azion Function entry point: remote MCP server (fastmcp/edge) protected by
 * OAuth 2 / OIDC.
 *
 * The auth gate runs here, before anything reaches EdgeFastMCP, because Hono
 * middleware registered through getApp() does not cover EdgeFastMCP's /health
 * route. Order of checks:
 *
 *   1. OPTIONS                                 → CORS preflight (no data)
 *   2. GET|HEAD /.well-known/oauth-protected-resource[/mcp]
 *                                              → RFC 9728 metadata, public by spec
 *   3. anything else                           → valid Bearer token required,
 *                                                then EdgeFastMCP
 *
 * Any configuration or identity-provider failure answers 5xx. Nothing falls
 * back to "unauthenticated".
 */
import { requireAuth } from './auth/guard'
import { isProtectedResourceMetadataPath, protectedResourceMetadataResponse } from './auth/metadata'
import { ConfigError, loadConfig, type AppConfig } from './config'
import { preflightResponse, withCors } from './http/cors'
import { getMcpServer } from './mcp/server'

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

async function handle(request: Request, env: unknown, ctx: unknown): Promise<Response> {
  let config: AppConfig
  try {
    config = loadConfig()
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`[config] ${error.message}`)
      return jsonError(500, 'server_misconfigured')
    }
    throw error
  }

  if (request.method === 'OPTIONS') {
    return preflightResponse(request, config)
  }

  const { pathname } = new URL(request.url)
  if ((request.method === 'GET' || request.method === 'HEAD') && isProtectedResourceMetadataPath(pathname, config)) {
    return withCors(protectedResourceMetadataResponse(config, request), request, config)
  }

  const result = await requireAuth(request, config)
  if (!result.ok) {
    return withCors(result.response, request, config)
  }

  const response = await getMcpServer(config).fetch(request, env, ctx)
  return withCors(response, request, config)
}

export default {
  async fetch(request: Request, env?: unknown, ctx?: unknown): Promise<Response> {
    try {
      return await handle(request, env, ctx)
    } catch (error) {
      console.error('[server] unhandled error', error)
      return jsonError(500, 'internal_error')
    }
  },
}
