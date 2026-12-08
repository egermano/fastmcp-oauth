import type { AppConfig } from '../config'

const ALLOW_METHODS = 'GET, POST, DELETE, OPTIONS'
const ALLOW_HEADERS = 'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID'
// Browser MCP clients (MCP Inspector, web apps) must read these to run OAuth discovery and sessions.
const EXPOSE_HEADERS = 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version'

function allowedOrigin(request: Request, allowed: string[]): string | undefined {
  if (allowed.includes('*')) return '*'
  const origin = request.headers.get('origin')
  return origin && allowed.includes(origin) ? origin : undefined
}

function corsHeaders(request: Request, allowed: string[]): Record<string, string> {
  const origin = allowedOrigin(request, allowed)
  if (!origin) return { vary: 'Origin' }
  return {
    'access-control-allow-origin': origin,
    'access-control-expose-headers': EXPOSE_HEADERS,
    vary: 'Origin',
  }
}

/** Answers a CORS preflight. It carries no data and never reaches the MCP server. */
export function preflightResponse(request: Request, config: Pick<AppConfig, 'corsAllowedOrigins'>): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request, config.corsAllowedOrigins),
      'access-control-allow-methods': ALLOW_METHODS,
      'access-control-allow-headers': ALLOW_HEADERS,
      'access-control-max-age': '86400',
    },
  })
}

/** Copies the response with CORS headers added (keeps streaming bodies intact). */
export function withCors(
  response: Response,
  request: Request,
  config: Pick<AppConfig, 'corsAllowedOrigins'>,
): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(corsHeaders(request, config.corsAllowedOrigins))) {
    headers.set(key, value)
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
