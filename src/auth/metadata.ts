import { publicOrigin, resourceUrl, type AppConfig } from '../config'

const PRM_PREFIX = '/.well-known/oauth-protected-resource'

/**
 * Where this server publishes its Protected Resource Metadata (RFC 9728).
 * MCP clients probe the path-suffixed URL first, then the root one.
 */
export function isProtectedResourceMetadataPath(pathname: string, config: AppConfig): boolean {
  return pathname === PRM_PREFIX || pathname === `${PRM_PREFIX}${config.mcpPath}`
}

/** URL sent in `WWW-Authenticate: Bearer resource_metadata="..."`. */
export function protectedResourceMetadataUrl(config: AppConfig, request: Request): string {
  return `${publicOrigin(config, request)}${PRM_PREFIX}${config.mcpPath}`
}

/**
 * RFC 9728 document. It must be public: the MCP client reads it before it has a
 * token, to learn which authorization server issues tokens for this resource.
 * It carries no data and runs no tool.
 */
export function protectedResourceMetadataResponse(config: AppConfig, request: Request): Response {
  const body = {
    resource: resourceUrl(config, request),
    authorization_servers: [config.issuer],
    scopes_supported: config.scopesSupported,
    bearer_methods_supported: ['header'],
    resource_name: config.serverName,
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=300',
    },
  })
}
