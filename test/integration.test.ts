import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetOidcCaches } from '../src/auth/oidc'
import worker from '../src/index'
import {
  baseEnv,
  DISCOVERY,
  type FakeIdp,
  installFakeIdp,
  ISSUER,
  JWKS_URI,
  keys,
  ORIGIN,
  PRM_URL,
  quietConsole,
  RESOURCE,
  setEnv,
  signToken as token,
} from './helpers'

let idp: FakeIdp

function call(path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.token) headers.set('authorization', `Bearer ${init.token}`)
  return worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }))
}

let rpcId = 0
async function rpc(bearer: string, method: string, params: Record<string, unknown> = {}) {
  const res = await call('/mcp', {
    method: 'POST',
    token: bearer,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  return { res, body: res.status === 200 ? ((await res.json()) as any) : undefined }
}

beforeEach(() => {
  resetOidcCaches()
  setEnv(baseEnv)
  idp = installFakeIdp()
  quietConsole()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('public OAuth discovery surface', () => {
  it.each(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'])(
    'serves RFC 9728 metadata at %s',
    async (path) => {
      const res = await call(path)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: [],
        bearer_methods_supported: ['header'],
        resource_name: 'fastmcp-oauth',
      })
    },
  )

  it('advertises configured scopes', async () => {
    setEnv({ ...baseEnv, OIDC_SCOPES_SUPPORTED: 'mcp:tools mcp:resources' })
    const body = (await (await call('/.well-known/oauth-protected-resource')).json()) as any
    expect(body.scopes_supported).toEqual(['mcp:tools', 'mcp:resources'])
  })

  it('answers CORS preflight without reaching the MCP server', async () => {
    const res = await call('/mcp', { method: 'OPTIONS', headers: { origin: 'https://inspector.local' } })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization')
  })
})

describe('everything else requires a token', () => {
  it.each([
    ['POST', '/mcp'],
    ['GET', '/mcp'],
    ['DELETE', '/mcp'],
    ['GET', '/health'],
    ['GET', '/'],
    ['GET', '/random/path'],
    ['POST', '/.well-known/oauth-protected-resource'],
  ])('%s %s without a token → 401 with resource_metadata', async (method, path) => {
    const res = await call(path, { method })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${PRM_URL}"`)
    expect(res.headers.get('access-control-expose-headers')).toContain('WWW-Authenticate')
  })

  it('rejects a non-Bearer Authorization header', async () => {
    const res = await call('/mcp', { method: 'POST', headers: { authorization: 'Basic dXNlcjpwYXNz' } })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_request"')
  })

  it('includes the required scopes in the challenge', async () => {
    setEnv({ ...baseEnv, OIDC_REQUIRED_SCOPES: 'mcp:tools' })
    const res = await call('/mcp', { method: 'POST' })
    expect(res.headers.get('www-authenticate')).toContain('scope="mcp:tools"')
  })
})

describe('token validation', () => {
  const invalid: Array<[string, () => Promise<string>]> = [
    ['signed by an unknown key', () => token({ key: keys.other })],
    ['signed by an unknown kid', () => token({ key: keys.other, kid: 'nope' })],
    ['from another issuer', () => token({ iss: 'https://evil.example.com' })],
    ['for another audience', () => token({ aud: 'https://other.example.com/mcp' })],
    ['expired', () => token({ exp: Math.floor(Date.now() / 1000) - 3600 })],
    ['malformed', async () => 'not.a.jwt'],
  ]

  it.each(invalid)('token %s → 401 invalid_token', async (_label, make) => {
    const { res } = await rpc(await make(), 'tools/list')
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"')
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${PRM_URL}"`)
  })

  it('rejects an HS256 token even if it names a known kid', async () => {
    const hs = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', kid: 'test-key' })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a-shared-secret-that-is-long-enough!!'))
    const { res } = await rpc(hs, 'tools/list')
    expect(res.status).toBe(401)
  })

  it('missing required scope → 403 insufficient_scope', async () => {
    setEnv({ ...baseEnv, OIDC_REQUIRED_SCOPES: 'mcp:admin' })
    const { res } = await rpc(await token(), 'tools/list')
    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toContain('error="insufficient_scope"')
    expect(res.headers.get('www-authenticate')).toContain('scope="mcp:admin"')
  })

  it('accepts scopes from the "scp" array claim', async () => {
    setEnv({ ...baseEnv, OIDC_REQUIRED_SCOPES: 'mcp:tools' })
    const { res } = await rpc(await token({ claims: { scope: undefined, scp: ['mcp:tools'] } }), 'tools/list')
    expect(res.status).toBe(200)
  })

  it('enforces OIDC_ALLOWED_CLIENT_IDS', async () => {
    setEnv({ ...baseEnv, OIDC_ALLOWED_CLIENT_IDS: 'someone-else' })
    expect((await rpc(await token(), 'tools/list')).res.status).toBe(401)
    setEnv({ ...baseEnv, OIDC_ALLOWED_CLIENT_IDS: 'someone-else,mcp-client' })
    expect((await rpc(await token(), 'tools/list')).res.status).toBe(200)
  })

  it('uses OIDC_AUDIENCE instead of the resource URL when set', async () => {
    setEnv({ ...baseEnv, OIDC_AUDIENCE: 'api://fastmcp-poc' })
    expect((await rpc(await token(), 'tools/list')).res.status).toBe(401)
    expect((await rpc(await token({ aud: 'api://fastmcp-poc' }), 'tools/list')).res.status).toBe(200)
  })

  it('skips discovery when OIDC_JWKS_URI is set', async () => {
    setEnv({ ...baseEnv, OIDC_JWKS_URI: JWKS_URI })
    expect((await rpc(await token(), 'tools/list')).res.status).toBe(200)
    expect(idp.calls).not.toContain(DISCOVERY)
  })

  it('reads Azion.env before process.env', async () => {
    setEnv({ OIDC_ISSUER: 'https://not-this-one.example.com', MCP_RESOURCE_URL: RESOURCE })
    const values: Record<string, string> = { OIDC_ISSUER: ISSUER }
    vi.stubGlobal('Azion', { env: { get: (key: string) => values[key] } })
    expect((await rpc(await token(), 'tools/list')).res.status).toBe(200)
  })
})

describe('fails closed', () => {
  it('missing OIDC_ISSUER → 500, never served', async () => {
    setEnv({ MCP_RESOURCE_URL: RESOURCE })
    const { res } = await rpc(await token(), 'tools/list')
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'server_misconfigured' })
  })

  it('plain-http issuer outside localhost → 500', async () => {
    setEnv({ ...baseEnv, OIDC_ISSUER: 'http://idp.example.com' })
    expect((await call('/.well-known/oauth-protected-resource')).status).toBe(500)
  })

  it('symmetric algorithm in OIDC_ALGORITHMS → 500', async () => {
    setEnv({ ...baseEnv, OIDC_ALGORITHMS: 'RS256,HS256' })
    expect((await rpc(await token(), 'tools/list')).res.status).toBe(500)
  })

  it('identity provider unreachable → 503', async () => {
    idp.down()
    const { res } = await rpc(await token(), 'tools/list')
    expect(res.status).toBe(503)
  })

  it('discovery issuer mismatch → 503', async () => {
    idp.route(DISCOVERY, () => Response.json({ issuer: 'https://evil.example.com', jwks_uri: JWKS_URI }))
    const { res } = await rpc(await token(), 'tools/list')
    expect(res.status).toBe(503)
  })
})

describe('authenticated MCP session', () => {
  it('initializes and lists the tools and the resource', async () => {
    const bearer = await token()

    const init = await rpc(bearer, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'vitest', version: '0' },
    })
    expect(init.res.status).toBe(200)
    expect(init.body.result.serverInfo.name).toBe('fastmcp-oauth')

    const tools = await rpc(bearer, 'tools/list')
    expect(tools.body.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(['hello_name', 'hello_world'])

    const resources = await rpc(bearer, 'resources/list')
    expect(resources.body.result.resources[0].uri).toBe('mock://catalog/products')
  })

  it('calls hello_world', async () => {
    const { body } = await rpc(await token(), 'tools/call', { name: 'hello_world', arguments: {} })
    expect(body.result.content[0].text).toBe('Hello, World!')
  })

  it('calls hello_name', async () => {
    const { body } = await rpc(await token(), 'tools/call', { name: 'hello_name', arguments: { name: 'Bruno' } })
    expect(body.result.content[0].text).toBe('Hello, Bruno!')
  })

  it('rejects hello_name without a name', async () => {
    const { body } = await rpc(await token(), 'tools/call', { name: 'hello_name', arguments: {} })
    expect(body.error ?? body.result?.isError).toBeTruthy()
  })

  it('reads the mock resource', async () => {
    const { body } = await rpc(await token(), 'resources/read', { uri: 'mock://catalog/products' })
    const content = body.result.contents[0]
    expect(content.mimeType).toBe('application/json')
    expect(JSON.parse(content.text).products).toHaveLength(3)
  })

  it('serves /health only with a token', async () => {
    const res = await call('/health', { token: await token() })
    expect(res.status).toBe(200)
  })

  it('caches discovery and JWKS between requests', async () => {
    const bearer = await token()
    await rpc(bearer, 'tools/list')
    await rpc(bearer, 'tools/list')
    expect(idp.count(DISCOVERY)).toBe(1)
    expect(idp.count(JWKS_URI)).toBe(1)
  })
})
