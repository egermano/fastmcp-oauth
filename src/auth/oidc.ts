import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose'
import type { AppConfig } from '../config'

/**
 * Raised when the identity provider cannot be reached or answers with something
 * unusable. The request is refused with 503; it is never let through.
 */
export class UpstreamError extends Error {
  override name = 'UpstreamError'
}

interface DiscoveryDocument {
  issuer: string
  jwks_uri: string
  [key: string]: unknown
}

const DISCOVERY_TTL_MS = 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 5_000

// Module-level caches survive between requests while the isolate is warm.
const discoveryCache = new Map<string, { doc: DiscoveryDocument; expiresAt: number }>()
const jwksCache = new Map<string, JWTVerifyGetKey>()

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new UpstreamError(`GET ${url} answered ${response.status}`)
    }
    return await response.json()
  } catch (error) {
    if (error instanceof UpstreamError) throw error
    throw new UpstreamError(`GET ${url} failed: ${(error as Error).message}`)
  } finally {
    clearTimeout(timer)
  }
}

export async function getDiscoveryDocument(config: AppConfig): Promise<DiscoveryDocument> {
  const cached = discoveryCache.get(config.discoveryUrl)
  if (cached && cached.expiresAt > Date.now()) return cached.doc

  const doc = (await fetchJson(config.discoveryUrl)) as Partial<DiscoveryDocument>
  if (typeof doc?.jwks_uri !== 'string' || typeof doc.issuer !== 'string') {
    throw new UpstreamError('discovery document has no issuer or jwks_uri')
  }
  // OpenID Connect Discovery 1.0, section 4.3: the issuer must match exactly.
  if (doc.issuer !== config.issuer) {
    throw new UpstreamError(`discovery issuer "${doc.issuer}" does not match OIDC_ISSUER "${config.issuer}"`)
  }

  const valid = doc as DiscoveryDocument
  discoveryCache.set(config.discoveryUrl, { doc: valid, expiresAt: Date.now() + DISCOVERY_TTL_MS })
  return valid
}

/** Key resolver for jwtVerify, from OIDC_JWKS_URI or the discovery document. */
export async function getKeyResolver(config: AppConfig): Promise<JWTVerifyGetKey> {
  const jwksUri = config.jwksUri ?? (await getDiscoveryDocument(config)).jwks_uri

  let resolver = jwksCache.get(jwksUri)
  if (!resolver) {
    resolver = createRemoteJWKSet(new URL(jwksUri), {
      timeoutDuration: FETCH_TIMEOUT_MS,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60 * 1000,
    })
    jwksCache.set(jwksUri, resolver)
  }
  return resolver
}

/** Test helper: forget cached discovery documents and key sets. */
export function resetOidcCaches(): void {
  discoveryCache.clear()
  jwksCache.clear()
}
