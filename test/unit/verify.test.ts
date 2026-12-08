import { generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetOidcCaches, UpstreamError } from '../../src/auth/oidc'
import { InsufficientScopeError, InvalidTokenError, verifyAccessToken } from '../../src/auth/verify'
import { loadConfig } from '../../src/config'
import { baseEnv, type FakeIdp, installFakeIdp, ISSUER, JWKS_URI, keys, RESOURCE, setEnv, signToken } from '../helpers'

let idp: FakeIdp

function configWith(values: Record<string, string> = {}) {
  setEnv({ ...baseEnv, ...values })
  return loadConfig()
}

const now = () => Math.floor(Date.now() / 1000)

beforeEach(() => {
  resetOidcCaches()
  idp = installFakeIdp()
})

afterEach(() => vi.unstubAllGlobals())

describe('verifyAccessToken: valid tokens', () => {
  it('returns subject, client, scopes and claims', async () => {
    const auth = await verifyAccessToken(await signToken(), configWith(), [RESOURCE])
    expect(auth.subject).toBe('user-123')
    expect(auth.clientId).toBe('mcp-client')
    expect(auth.scopes).toEqual(['mcp:tools', 'openid'])
    expect(auth.claims).toMatchObject({ iss: ISSUER, aud: RESOURCE, sub: 'user-123' })
  })

  it('accepts any of several expected audiences', async () => {
    const token = await signToken({ aud: 'api://second' })
    await expect(verifyAccessToken(token, configWith(), ['api://first', 'api://second'])).resolves.toBeDefined()
  })

  it('accepts a token whose aud array contains the resource', async () => {
    const token = await signToken({ aud: ['account', RESOURCE] })
    await expect(verifyAccessToken(token, configWith(), [RESOURCE])).resolves.toBeDefined()
  })

  it('tolerates clock skew up to OIDC_CLOCK_TOLERANCE', async () => {
    const token = await signToken({ exp: now() - 10 })
    await expect(verifyAccessToken(token, configWith(), [RESOURCE])).resolves.toBeDefined()
    await expect(verifyAccessToken(token, configWith({ OIDC_CLOCK_TOLERANCE: '0' }), [RESOURCE])).rejects.toThrow(
      InvalidTokenError,
    )
  })

  it('accepts ES256 tokens', async () => {
    const pair = await generateKeyPair('ES256')
    const { exportJWK } = await import('jose')
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'ec-key', alg: 'ES256' }
    idp.route(JWKS_URI, () => Response.json({ keys: [keys.publicJwk, jwk] }))
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: 'ec-key' })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setExpirationTime('5m')
      .sign(pair.privateKey)
    await expect(verifyAccessToken(token, configWith(), [RESOURCE])).resolves.toBeDefined()
  })
})

describe('verifyAccessToken: scopes and client', () => {
  it.each([
    ['scope string', { scope: 'a b' }, ['a', 'b']],
    ['scp string', { scope: undefined, scp: 'a b' }, ['a', 'b']],
    ['scp array', { scope: undefined, scp: ['a', 7, 'b'] }, ['a', 'b']],
    ['no scope claim', { scope: undefined }, []],
    ['scope of the wrong type', { scope: 42 }, []],
  ])('reads scopes from %s', async (_label, claims, expected) => {
    const auth = await verifyAccessToken(await signToken({ claims }), configWith(), [RESOURCE])
    expect(auth.scopes).toEqual(expected)
  })

  it('requires every scope in OIDC_REQUIRED_SCOPES', async () => {
    const config = configWith({ OIDC_REQUIRED_SCOPES: 'mcp:tools mcp:admin' })
    await expect(verifyAccessToken(await signToken(), config, [RESOURCE])).rejects.toThrow(InsufficientScopeError)
    await expect(verifyAccessToken(await signToken(), config, [RESOURCE])).rejects.toThrow('missing scopes: mcp:admin')
  })

  it.each([
    ['azp', { azp: 'c1' }],
    ['client_id', { azp: undefined, client_id: 'c1' }],
    ['appid', { azp: undefined, appid: 'c1' }],
  ])('reads the client from %s', async (_label, claims) => {
    const auth = await verifyAccessToken(await signToken({ claims }), configWith(), [RESOURCE])
    expect(auth.clientId).toBe('c1')
  })

  it('rejects a token without a client when OIDC_ALLOWED_CLIENT_IDS is set', async () => {
    const token = await signToken({ claims: { azp: undefined } })
    const config = configWith({ OIDC_ALLOWED_CLIENT_IDS: 'c1' })
    await expect(verifyAccessToken(token, config, [RESOURCE])).rejects.toThrow('client "(none)" is not allowed')
  })

  it('ignores a non-string client claim', async () => {
    const auth = await verifyAccessToken(await signToken({ claims: { azp: 123 } }), configWith(), [RESOURCE])
    expect(auth.clientId).toBeUndefined()
  })
})

describe('verifyAccessToken: invalid tokens', () => {
  it.each([
    ['another issuer', { iss: 'https://evil.example.com' }, /ERR_JWT_CLAIM_VALIDATION_FAILED.*"iss"/],
    ['the issuer with an extra trailing slash', { iss: `${ISSUER}/` }, /"iss"/],
    ['another audience', { aud: 'https://other.example.com/mcp' }, /"aud"/],
    ['an unknown signing key', { key: keys.other }, /ERR_JWS_SIGNATURE_VERIFICATION_FAILED/],
    ['an unknown kid', { kid: 'rotated-away' }, /ERR_JWKS_NO_MATCHING_KEY/],
  ])('rejects a token from %s', async (_label, options, message) => {
    const token = await signToken(options)
    const result = verifyAccessToken(token, configWith(), [RESOURCE])
    await expect(result).rejects.toThrow(InvalidTokenError)
    await expect(verifyAccessToken(token, configWith(), [RESOURCE])).rejects.toThrow(message)
  })

  it('requires an exp claim', async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .sign(keys.signing)
    await expect(verifyAccessToken(token, configWith(), [RESOURCE])).rejects.toThrow(/ERR_JWT_CLAIM_VALIDATION_FAILED/)
  })

  it('rejects a token that is not valid yet', async () => {
    const token = await signToken({ claims: { nbf: now() + 3600 } })
    await expect(verifyAccessToken(token, configWith(), [RESOURCE])).rejects.toThrow(InvalidTokenError)
  })

  it('rejects an algorithm that is not in OIDC_ALGORITHMS', async () => {
    const token = await signToken()
    await expect(verifyAccessToken(token, configWith({ OIDC_ALGORITHMS: 'ES256' }), [RESOURCE])).rejects.toThrow(
      /ERR_JOSE_ALG_NOT_ALLOWED/,
    )
  })

  it('rejects an unsigned token', async () => {
    const header = btoa(JSON.stringify({ alg: 'none' })).replace(/=+$/, '')
    const payload = btoa(JSON.stringify({ iss: ISSUER, aud: RESOURCE, exp: now() + 60 })).replace(/=+$/, '')
    await expect(verifyAccessToken(`${header}.${payload}.`, configWith(), [RESOURCE])).rejects.toThrow(
      InvalidTokenError,
    )
  })
})

describe('verifyAccessToken: identity provider failures are not token failures', () => {
  it.each([
    ['answers 500', () => new Response('oops', { status: 500 })],
    ['answers invalid JSON', () => new Response('<html>', { status: 200 })],
  ])('JWKS endpoint %s → UpstreamError', async (_label, handler) => {
    idp.route(JWKS_URI, handler)
    await expect(verifyAccessToken(await signToken(), configWith(), [RESOURCE])).rejects.toThrow(UpstreamError)
  })

  it('JWKS endpoint unreachable → UpstreamError', async () => {
    setEnv({ ...baseEnv, OIDC_JWKS_URI: JWKS_URI })
    const config = loadConfig()
    idp.down()
    await expect(verifyAccessToken(await signToken(), config, [RESOURCE])).rejects.toThrow(UpstreamError)
  })
})
