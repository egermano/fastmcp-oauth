/**
 * Shared fixtures: an RSA key pair, a fake OIDC provider behind a stubbed
 * global fetch, token minting and environment control.
 */
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK, type JWTPayload } from 'jose'
import { vi } from 'vitest'

export const ISSUER = 'https://idp.example.com/realms/poc'
export const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`
export const JWKS_URI = `${ISSUER}/protocol/openid-connect/certs`
export const ORIGIN = 'https://mcp.example.com'
export const RESOURCE = `${ORIGIN}/mcp`
export const PRM_URL = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`

async function createKeys() {
  const pair = await generateKeyPair('RS256')
  const publicJwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  const other = (await generateKeyPair('RS256')).privateKey
  return { signing: pair.privateKey, other, publicJwk }
}

export const keys = await createKeys()

// ---------------------------------------------------------------------------
// Environment

const ENV_KEYS = [
  'OIDC_ISSUER',
  'OIDC_DISCOVERY_URL',
  'OIDC_JWKS_URI',
  'OIDC_AUDIENCE',
  'OIDC_REQUIRED_SCOPES',
  'OIDC_SCOPES_SUPPORTED',
  'OIDC_ALGORITHMS',
  'OIDC_CLOCK_TOLERANCE',
  'OIDC_ALLOWED_CLIENT_IDS',
  'MCP_RESOURCE_URL',
  'MCP_PATH',
  'MCP_SERVER_NAME',
  'MCP_SERVER_VERSION',
  'CORS_ALLOWED_ORIGINS',
]

export const baseEnv = { OIDC_ISSUER: ISSUER, MCP_RESOURCE_URL: RESOURCE }

/** Replaces every variable this project reads with exactly `values`. */
export function setEnv(values: Record<string, string>): void {
  const env = globalThis.process!.env
  for (const key of ENV_KEYS) delete env[key]
  Object.assign(env, values)
}

// ---------------------------------------------------------------------------
// Fake identity provider

type Handler = () => Response | Promise<Response>

export class FakeIdp {
  calls: string[] = []
  private routes = new Map<string, Handler>()

  constructor() {
    this.route(DISCOVERY, () => Response.json({ issuer: ISSUER, jwks_uri: JWKS_URI }))
    this.route(JWKS_URI, () => Response.json({ keys: [keys.publicJwk] }))
  }

  /** Overrides what the IdP answers for one URL. */
  route(url: string, handler: Handler): this {
    this.routes.set(url, handler)
    return this
  }

  /** Every request fails at the network level, like an unreachable host. */
  down(): this {
    this.fetch = async (input) => {
      this.calls.push(urlOf(input))
      throw new TypeError('fetch failed')
    }
    return this
  }

  fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = urlOf(input)
    this.calls.push(url)
    const handler = this.routes.get(url)
    return handler ? handler() : new Response('not found', { status: 404 })
  }

  count(url: string): number {
    return this.calls.filter((call) => call === url).length
  }
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

/** Installs a fresh FakeIdp as the global fetch. */
export function installFakeIdp(): FakeIdp {
  const idp = new FakeIdp()
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => idp.fetch(input)))
  return idp
}

// ---------------------------------------------------------------------------
// Tokens

export interface TokenOptions {
  claims?: JWTPayload
  iss?: string
  aud?: string | string[]
  exp?: string | number
  key?: CryptoKey
  kid?: string
}

/** A valid RS256 access token for RESOURCE, unless overridden. */
export function signToken(options: TokenOptions = {}): Promise<string> {
  return new SignJWT({ scope: 'mcp:tools openid', azp: 'mcp-client', ...options.claims })
    .setProtectedHeader({ alg: 'RS256', kid: options.kid ?? 'test-key' })
    .setIssuer(options.iss ?? ISSUER)
    .setAudience(options.aud ?? RESOURCE)
    .setSubject('user-123')
    .setIssuedAt()
    .setExpirationTime(options.exp ?? '5m')
    .sign(options.key ?? keys.signing)
}

/** Silences the expected [auth]/[config] log lines, and returns the spies. */
export function quietConsole() {
  return {
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  }
}
