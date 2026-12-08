/**
 * Runtime configuration, read from environment variables on every request.
 *
 * Every OIDC setting is an environment variable (see .env.example). Nothing in
 * here can turn authentication off: a missing or malformed required value
 * raises a ConfigError, and the entry point answers 500 instead of serving.
 */

export class ConfigError extends Error {
  override name = 'ConfigError'
}

export interface AppConfig {
  /** Expected `iss` claim; also the authorization server advertised to clients. */
  issuer: string
  /** OpenID Connect discovery document URL. */
  discoveryUrl: string
  /** Explicit JWKS URL. When set, discovery is skipped. */
  jwksUri?: string
  /** Accepted `aud` values. Empty means "the resource URL of this server". */
  audiences: string[]
  /** Scopes every access token must carry. */
  requiredScopes: string[]
  /** Scopes advertised in the Protected Resource Metadata. */
  scopesSupported: string[]
  /** Accepted JWS algorithms. */
  algorithms: string[]
  /** Clock skew tolerance, in seconds, for exp/nbf/iat. */
  clockTolerance: number
  /** Accepted `azp` / `client_id` values. Empty means any client. */
  allowedClientIds: string[]
  /** Canonical resource identifier (RFC 8707 / RFC 9728) of this MCP server. */
  resourceUrl?: string
  /** Path of the MCP endpoint. */
  mcpPath: string
  serverName: string
  serverVersion: string
  /** Allowed CORS origins; ["*"] allows any origin. */
  corsAllowedOrigins: string[]
}

/** Reads one variable: Azion.env first (deployed function), then process.env (azion dev, tests). */
export function getEnv(key: string): string | undefined {
  let value: string | undefined
  try {
    value = globalThis.Azion?.env?.get(key)
  } catch {
    value = undefined
  }
  if (value === undefined || value === null) {
    value = globalThis.process?.env?.[key]
  }
  const trimmed = typeof value === 'string' ? value.trim() : undefined
  return trimmed ? trimmed : undefined
}

function list(key: string, fallback: string[] = []): string[] {
  const raw = getEnv(key)
  if (!raw) return fallback
  return raw
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function isLocalhost(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
}

/** Parses an absolute URL; https is required except for localhost (local development). */
function secureUrl(key: string, value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ConfigError(`${key} must be an absolute URL`)
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost(url))) {
    throw new ConfigError(`${key} must use https (http is accepted only for localhost)`)
  }
  return url
}

function normalizePath(value: string): string {
  const trimmed = value.replace(/\/+$/, '')
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

export function loadConfig(): AppConfig {
  const issuer = getEnv('OIDC_ISSUER')
  if (!issuer) {
    throw new ConfigError('OIDC_ISSUER is not set')
  }
  secureUrl('OIDC_ISSUER', issuer)

  const discoveryUrl =
    getEnv('OIDC_DISCOVERY_URL') ?? `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
  secureUrl('OIDC_DISCOVERY_URL', discoveryUrl)

  const jwksUri = getEnv('OIDC_JWKS_URI')
  if (jwksUri) secureUrl('OIDC_JWKS_URI', jwksUri)

  const resourceUrl = getEnv('MCP_RESOURCE_URL')
  if (resourceUrl) secureUrl('MCP_RESOURCE_URL', resourceUrl)

  const clockToleranceRaw = getEnv('OIDC_CLOCK_TOLERANCE') ?? '30'
  const clockTolerance = Number(clockToleranceRaw)
  if (!Number.isInteger(clockTolerance) || clockTolerance < 0 || clockTolerance > 300) {
    throw new ConfigError('OIDC_CLOCK_TOLERANCE must be an integer between 0 and 300 (seconds)')
  }

  const algorithms = list('OIDC_ALGORITHMS', ['RS256', 'ES256'])
  if (algorithms.some((alg) => alg.toLowerCase() === 'none' || alg.startsWith('HS'))) {
    throw new ConfigError('OIDC_ALGORITHMS accepts only asymmetric algorithms (no "none", no HS*)')
  }

  const requiredScopes = list('OIDC_REQUIRED_SCOPES')

  return {
    issuer,
    discoveryUrl,
    jwksUri,
    audiences: list('OIDC_AUDIENCE'),
    requiredScopes,
    scopesSupported: list('OIDC_SCOPES_SUPPORTED', requiredScopes),
    algorithms,
    clockTolerance,
    allowedClientIds: list('OIDC_ALLOWED_CLIENT_IDS'),
    resourceUrl,
    mcpPath: normalizePath(getEnv('MCP_PATH') ?? '/mcp'),
    serverName: getEnv('MCP_SERVER_NAME') ?? 'fastmcp-oauth',
    serverVersion: getEnv('MCP_SERVER_VERSION') ?? '0.1.0',
    corsAllowedOrigins: list('CORS_ALLOWED_ORIGINS', ['*']),
  }
}

/**
 * Public origin of this server. MCP_RESOURCE_URL wins over the request URL, so a
 * custom domain or a proxy that rewrites the scheme still produces correct URLs.
 */
export function publicOrigin(config: AppConfig, request: Request): string {
  return new URL(config.resourceUrl ?? request.url).origin
}

/** Canonical resource identifier of the MCP endpoint. */
export function resourceUrl(config: AppConfig, request: Request): string {
  return config.resourceUrl ?? `${new URL(request.url).origin}${config.mcpPath}`
}
