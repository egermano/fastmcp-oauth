import { beforeEach, describe, expect, it, vi } from 'vitest'
import { requireAuth } from '../../src/auth/guard'
import { resetOidcCaches } from '../../src/auth/oidc'
import { loadConfig } from '../../src/config'
import { baseEnv, type FakeIdp, installFakeIdp, ORIGIN, PRM_URL, quietConsole, RESOURCE, setEnv, signToken } from '../helpers'

let idp: FakeIdp
let logs: ReturnType<typeof quietConsole>

beforeEach(() => {
  resetOidcCaches()
  setEnv(baseEnv)
  idp = installFakeIdp()
  logs = quietConsole()
  return () => vi.unstubAllGlobals()
})

function configWith(values: Record<string, string> = {}) {
  setEnv({ ...baseEnv, ...values })
  return loadConfig()
}

function request(authorization?: string): Request {
  return new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: authorization ? { authorization } : {} })
}

async function rejected(authorization: string | undefined, values: Record<string, string> = {}) {
  const result = await requireAuth(request(authorization), configWith(values))
  if (result.ok) throw new Error('expected the request to be rejected')
  return result.response
}

describe('requireAuth: accepted', () => {
  it('returns the verified identity', async () => {
    const result = await requireAuth(request(`Bearer ${await signToken()}`), configWith())
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.auth.subject).toBe('user-123')
  })

  it('accepts the scheme in any case and extra spaces', async () => {
    const token = await signToken()
    expect((await requireAuth(request(`bearer ${token}`), configWith())).ok).toBe(true)
    expect((await requireAuth(request(`BEARER   ${token}  `), configWith())).ok).toBe(true)
  })

  it('expects aud = the resource URL derived from the request when nothing is configured', async () => {
    setEnv({ OIDC_ISSUER: baseEnv.OIDC_ISSUER })
    const result = await requireAuth(request(`Bearer ${await signToken({ aud: RESOURCE })}`), loadConfig())
    expect(result.ok).toBe(true)
  })
})

describe('requireAuth: 401 without credentials', () => {
  it('points the client at the protected resource metadata', async () => {
    const res = await rejected(undefined)
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${PRM_URL}"`)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('announces the required scopes', async () => {
    const res = await rejected(undefined, { OIDC_REQUIRED_SCOPES: 'mcp:tools mcp:read' })
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${PRM_URL}", scope="mcp:tools mcp:read"`,
    )
  })

  it('escapes quotes and backslashes inside header values', async () => {
    const res = await rejected(undefined, { OIDC_REQUIRED_SCOPES: 'a"b c\\d' })
    expect(res.headers.get('www-authenticate')).toContain('scope="a\\"b c\\\\d"')
  })
})

describe('requireAuth: 401 invalid_request', () => {
  it.each(['Basic dXNlcjpwYXNz', 'Bearer', 'Bearer ', 'Bearer two tokens', 'Bearer bad"char', 'Token abc'])(
    'rejects Authorization: %s',
    async (header) => {
      const res = await rejected(header)
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toMatch(/^Bearer error="invalid_request", error_description="/)
      expect((await res.json()) as object).toMatchObject({ error: 'invalid_request' })
    },
  )
})

describe('requireAuth: token rejected', () => {
  it('401 invalid_token, without leaking the reason to the client', async () => {
    const res = await rejected(`Bearer ${await signToken({ aud: 'https://other.example.com' })}`)
    expect(res.status).toBe(401)
    const header = res.headers.get('www-authenticate')!
    expect(header).toContain('error="invalid_token"')
    expect(header).toContain(`resource_metadata="${PRM_URL}"`)
    expect(header).not.toContain('aud')
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('"aud"'))
  })

  it('403 insufficient_scope with the scopes to request', async () => {
    const res = await rejected(`Bearer ${await signToken()}`, { OIDC_REQUIRED_SCOPES: 'mcp:admin' })
    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer error="insufficient_scope", error_description="The access token does not carry the required scopes", ' +
        `resource_metadata="${PRM_URL}", scope="mcp:admin"`,
    )
  })

  it('503 when the identity provider is unreachable, logged as an error', async () => {
    idp.down()
    const res = await rejected(`Bearer ${await signToken()}`)
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
    expect(res.headers.get('www-authenticate')).toBeNull()
    expect(await res.json()).toEqual({ error: 'temporarily_unavailable' })
    expect(logs.error).toHaveBeenCalledWith(expect.stringContaining('[auth] 503'))
  })
})
