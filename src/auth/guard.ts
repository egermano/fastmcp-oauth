import { resourceUrl, type AppConfig } from '../config'
import { protectedResourceMetadataUrl } from './metadata'
import { UpstreamError } from './oidc'
import { InsufficientScopeError, InvalidTokenError, verifyAccessToken, type AuthInfo } from './verify'

export type AuthResult = { ok: true; auth: AuthInfo } | { ok: false; response: Response }

function quote(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`
}

/**
 * Builds an RFC 6750 error response. `resource_metadata` (RFC 9728 section 5.1)
 * is what lets an MCP client find the authorization server on its own.
 */
function challenge(
  config: AppConfig,
  request: Request,
  status: 401 | 403,
  error?: { code: 'invalid_request' | 'invalid_token' | 'insufficient_scope'; description: string },
): Response {
  const params: string[] = [`resource_metadata=${quote(protectedResourceMetadataUrl(config, request))}`]
  if (config.requiredScopes.length > 0) {
    params.push(`scope=${quote(config.requiredScopes.join(' '))}`)
  }
  if (error) {
    params.unshift(`error=${quote(error.code)}`, `error_description=${quote(error.description)}`)
  }

  return new Response(
    JSON.stringify(error ? { error: error.code, error_description: error.description } : { error: 'unauthorized' }),
    {
      status,
      headers: {
        'content-type': 'application/json',
        'www-authenticate': `Bearer ${params.join(', ')}`,
        'cache-control': 'no-store',
      },
    },
  )
}

function bearerToken(request: Request): string | undefined | null {
  const header = request.headers.get('authorization')
  if (!header) return undefined
  const match = /^Bearer[ ]+([A-Za-z0-9\-._~+/]+=*)$/i.exec(header.trim())
  return match?.[1] ?? null
}

/**
 * Deny-by-default gate. Every request that reaches it needs a valid access token
 * issued by OIDC_ISSUER for this resource; there is no bypass.
 */
export async function requireAuth(request: Request, config: AppConfig): Promise<AuthResult> {
  const token = bearerToken(request)

  if (token === undefined) {
    return { ok: false, response: challenge(config, request, 401) }
  }
  if (token === null) {
    return {
      ok: false,
      response: challenge(config, request, 401, {
        code: 'invalid_request',
        description: 'The Authorization header must use the Bearer scheme',
      }),
    }
  }

  const audiences = config.audiences.length > 0 ? config.audiences : [resourceUrl(config, request)]

  try {
    const auth = await verifyAccessToken(token, config, audiences)
    return { ok: true, auth }
  } catch (error) {
    if (error instanceof InsufficientScopeError) {
      console.warn(`[auth] 403 ${error.message}`)
      return {
        ok: false,
        response: challenge(config, request, 403, {
          code: 'insufficient_scope',
          description: 'The access token does not carry the required scopes',
        }),
      }
    }
    if (error instanceof InvalidTokenError) {
      console.warn(`[auth] 401 ${error.message}`)
      return {
        ok: false,
        response: challenge(config, request, 401, {
          code: 'invalid_token',
          description: 'The access token is invalid, expired or not issued for this resource',
        }),
      }
    }
    if (error instanceof UpstreamError) {
      console.error(`[auth] 503 ${error.message}`)
      return {
        ok: false,
        response: new Response(JSON.stringify({ error: 'temporarily_unavailable' }), {
          status: 503,
          headers: { 'content-type': 'application/json', 'retry-after': '30', 'cache-control': 'no-store' },
        }),
      }
    }
    throw error
  }
}
