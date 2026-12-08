import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetOidcCaches } from '../../src/auth/oidc'
import worker from '../../src/index'
import { baseEnv, installFakeIdp, ISSUER, ORIGIN, quietConsole, setEnv, signToken } from '../helpers'

// Lets a test make jwtVerify fail in a way the auth code does not know about.
const jose = vi.hoisted(() => ({ unexpected: undefined as Error | undefined }))
vi.mock('jose', async (importOriginal) => {
  const actual = await importOriginal<typeof import('jose')>()
  return {
    ...actual,
    jwtVerify: (...args: Parameters<typeof actual.jwtVerify>) => {
      if (jose.unexpected) throw jose.unexpected
      return actual.jwtVerify(...args)
    },
  }
})

let logs: ReturnType<typeof quietConsole>

beforeEach(() => {
  jose.unexpected = undefined
  resetOidcCaches()
  setEnv(baseEnv)
  installFakeIdp()
  logs = quietConsole()
  return () => vi.unstubAllGlobals()
})

const mcpHeaders = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': '2025-06-18',
}

async function post(path: string, token: string) {
  return worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { ...mcpHeaders, authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
  )
}

describe('unexpected errors fail closed', () => {
  it('an unknown error during verification answers 500 and never reaches the MCP server', async () => {
    jose.unexpected = new RangeError('something nobody planned for')
    const res = await post('/mcp', await signToken())
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'internal_error' })
    expect(logs.error).toHaveBeenCalledWith('[server] unhandled error', jose.unexpected)
  })

  it('does not leak the error message to the client', async () => {
    jose.unexpected = new Error('secret internal detail')
    const res = await post('/mcp', await signToken())
    expect(await res.text()).not.toContain('secret internal detail')
  })
})

describe('routing', () => {
  it('serves the PRM to HEAD without a body', async () => {
    const res = await worker.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`, { method: 'HEAD' }))
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
  })

  it('moves the MCP endpoint and its metadata with MCP_PATH', async () => {
    setEnv({ OIDC_ISSUER: ISSUER, MCP_PATH: '/api/mcp', MCP_RESOURCE_URL: `${ORIGIN}/api/mcp` })
    const token = await signToken({ aud: `${ORIGIN}/api/mcp` })

    const moved = await post('/api/mcp', token)
    expect(moved.status).toBe(200)
    expect(((await moved.json()) as any).result.tools).toHaveLength(2)

    const old = await post('/mcp', token)
    expect(old.status).toBe(404)

    const prm = await worker.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/api/mcp`))
    expect(((await prm.json()) as any).resource).toBe(`${ORIGIN}/api/mcp`)

    const anonymous = await worker.fetch(new Request(`${ORIGIN}/api/mcp`, { method: 'POST' }))
    expect(anonymous.headers.get('www-authenticate')).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`,
    )
  })

  it('picks up a new MCP_SERVER_NAME without a cold start', async () => {
    const name = async () => {
      const res = await worker.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: 'POST',
          headers: { ...mcpHeaders, authorization: `Bearer ${await signToken()}` },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
          }),
        }),
      )
      return ((await res.json()) as any).result.serverInfo.name
    }
    expect(await name()).toBe('fastmcp-oauth')
    setEnv({ ...baseEnv, MCP_SERVER_NAME: 'renamed' })
    expect(await name()).toBe('renamed')
  })
})
