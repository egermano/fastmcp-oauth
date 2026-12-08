import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDiscoveryDocument, getKeyResolver, resetOidcCaches, UpstreamError } from '../../src/auth/oidc'
import { loadConfig, type AppConfig } from '../../src/config'
import { baseEnv, DISCOVERY, type FakeIdp, installFakeIdp, ISSUER, JWKS_URI, setEnv } from '../helpers'

let idp: FakeIdp
let config: AppConfig

beforeEach(() => {
  resetOidcCaches()
  setEnv(baseEnv)
  config = loadConfig()
  idp = installFakeIdp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('getDiscoveryDocument', () => {
  it('returns the discovery document', async () => {
    const doc = await getDiscoveryDocument(config)
    expect(doc.issuer).toBe(ISSUER)
    expect(doc.jwks_uri).toBe(JWKS_URI)
  })

  it('caches the document for an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await getDiscoveryDocument(config)
    vi.advanceTimersByTime(59 * 60 * 1000)
    await getDiscoveryDocument(config)
    expect(idp.count(DISCOVERY)).toBe(1)

    vi.advanceTimersByTime(2 * 60 * 1000)
    await getDiscoveryDocument(config)
    expect(idp.count(DISCOVERY)).toBe(2)
  })

  it('does not cache a failure', async () => {
    idp.route(DISCOVERY, () => new Response('oops', { status: 500 }))
    await expect(getDiscoveryDocument(config)).rejects.toThrow(UpstreamError)
    idp.route(DISCOVERY, () => Response.json({ issuer: ISSUER, jwks_uri: JWKS_URI }))
    await expect(getDiscoveryDocument(config)).resolves.toMatchObject({ issuer: ISSUER })
  })

  it.each([
    ['a non-200 answer', () => new Response('oops', { status: 503 }), /answered 503/],
    ['invalid JSON', () => new Response('<html>', { status: 200 }), /failed/],
    ['no jwks_uri', () => Response.json({ issuer: ISSUER }), /no issuer or jwks_uri/],
    ['no issuer', () => Response.json({ jwks_uri: JWKS_URI }), /no issuer or jwks_uri/],
    ['a JSON null', () => Response.json(null), /no issuer or jwks_uri/],
    ['another issuer', () => Response.json({ issuer: `${ISSUER}/`, jwks_uri: JWKS_URI }), /does not match/],
  ])('rejects %s with UpstreamError', async (_label, handler, message) => {
    idp.route(DISCOVERY, handler)
    const result = getDiscoveryDocument(config)
    await expect(result).rejects.toThrow(UpstreamError)
    await expect(getDiscoveryDocument(config)).rejects.toThrow(message)
  })

  it('wraps a network failure in UpstreamError', async () => {
    idp.down()
    await expect(getDiscoveryDocument(config)).rejects.toThrow(/fetch failed/)
  })

  it('gives up after 5 seconds', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
          ),
      ),
    )
    const result = getDiscoveryDocument(config)
    const assertion = expect(result).rejects.toThrow(UpstreamError)
    await vi.advanceTimersByTimeAsync(5_000)
    await assertion
  })
})

describe('getKeyResolver', () => {
  it('finds the JWKS through discovery', async () => {
    await getKeyResolver(config)
    expect(idp.calls).toEqual([DISCOVERY])
  })

  it('skips discovery when OIDC_JWKS_URI is set', async () => {
    setEnv({ ...baseEnv, OIDC_JWKS_URI: JWKS_URI })
    await getKeyResolver(loadConfig())
    expect(idp.calls).toEqual([])
  })

  it('reuses one key resolver per JWKS URL', async () => {
    const first = await getKeyResolver(config)
    const second = await getKeyResolver(config)
    expect(second).toBe(first)

    resetOidcCaches()
    expect(await getKeyResolver(config)).not.toBe(first)
  })
})
