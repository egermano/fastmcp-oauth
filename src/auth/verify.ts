import { errors, jwtVerify, type JWTPayload } from 'jose'
import type { AppConfig } from '../config'
import { getKeyResolver, UpstreamError } from './oidc'

/** The token is missing, malformed, expired or not meant for this server: 401. */
export class InvalidTokenError extends Error {
  override name = 'InvalidTokenError'
}

/** The token is valid but lacks a required scope: 403. */
export class InsufficientScopeError extends Error {
  override name = 'InsufficientScopeError'
}

export interface AuthInfo {
  subject: string | undefined
  clientId: string | undefined
  scopes: string[]
  claims: JWTPayload
}

function scopesOf(payload: JWTPayload): string[] {
  // RFC 9068 uses "scope" (space separated); Entra ID and others use "scp".
  const raw = payload.scope ?? payload.scp
  if (typeof raw === 'string') return raw.split(' ').filter(Boolean)
  if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === 'string')
  return []
}

function clientIdOf(payload: JWTPayload): string | undefined {
  const value = payload.azp ?? payload.client_id ?? payload.appid
  return typeof value === 'string' ? value : undefined
}

/**
 * Verifies a JWT access token against the configured issuer: signature (JWKS),
 * algorithm, iss, aud, exp/nbf, then scopes and client.
 */
export async function verifyAccessToken(
  token: string,
  config: AppConfig,
  expectedAudiences: string[],
): Promise<AuthInfo> {
  const getKey = await getKeyResolver(config)

  let payload: JWTPayload
  try {
    ;({ payload } = await jwtVerify(token, getKey, {
      issuer: config.issuer,
      audience: expectedAudiences,
      algorithms: config.algorithms,
      clockTolerance: config.clockTolerance,
      requiredClaims: ['exp'],
    }))
  } catch (error) {
    // The IdP could not be reached: that is our failure, not the token's.
    // jose throws a bare JOSEError (ERR_JOSE_GENERIC) only for a bad JWKS HTTP response.
    if (
      error instanceof errors.JWKSTimeout ||
      error instanceof TypeError ||
      (error instanceof errors.JOSEError && error.code === 'ERR_JOSE_GENERIC')
    ) {
      throw new UpstreamError(`JWKS unavailable: ${(error as Error).message}`)
    }
    if (error instanceof errors.JOSEError) {
      throw new InvalidTokenError(`${error.code}: ${error.message}`)
    }
    throw error
  }

  const clientId = clientIdOf(payload)
  if (config.allowedClientIds.length > 0 && (!clientId || !config.allowedClientIds.includes(clientId))) {
    throw new InvalidTokenError(`client "${clientId ?? '(none)'}" is not allowed`)
  }

  const scopes = scopesOf(payload)
  const missing = config.requiredScopes.filter((scope) => !scopes.includes(scope))
  if (missing.length > 0) {
    throw new InsufficientScopeError(`missing scopes: ${missing.join(' ')}`)
  }

  return {
    subject: payload.sub,
    clientId,
    scopes,
    claims: payload,
  }
}
