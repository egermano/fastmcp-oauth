import { beforeEach, describe, expect, it } from 'vitest'
import {
  isProtectedResourceMetadataPath,
  protectedResourceMetadataResponse,
  protectedResourceMetadataUrl,
} from '../../src/auth/metadata'
import { loadConfig } from '../../src/config'
import { baseEnv, ISSUER, setEnv } from '../helpers'

beforeEach(() => setEnv(baseEnv))

function configWith(values: Record<string, string>) {
  setEnv(values)
  return loadConfig()
}

describe('isProtectedResourceMetadataPath', () => {
  it.each([
    ['/.well-known/oauth-protected-resource', true],
    ['/.well-known/oauth-protected-resource/api/mcp', true],
    ['/.well-known/oauth-protected-resource/mcp', false],
    ['/.well-known/oauth-protected-resource/', false],
    ['/.well-known/oauth-authorization-server', false],
    ['/.well-known/openid-configuration', false],
    ['/api/mcp', false],
  ])('%s → %s (MCP_PATH=/api/mcp)', (path, expected) => {
    const config = configWith({ OIDC_ISSUER: ISSUER, MCP_PATH: '/api/mcp' })
    expect(isProtectedResourceMetadataPath(path, config)).toBe(expected)
  })
})

describe('protectedResourceMetadataUrl', () => {
  it('uses the request origin when MCP_RESOURCE_URL is unset', () => {
    const config = configWith({ OIDC_ISSUER: ISSUER })
    expect(protectedResourceMetadataUrl(config, new Request('https://x.azionedge.net/mcp'))).toBe(
      'https://x.azionedge.net/.well-known/oauth-protected-resource/mcp',
    )
  })

  it('uses the origin of MCP_RESOURCE_URL when set', () => {
    const config = configWith({ OIDC_ISSUER: ISSUER, MCP_RESOURCE_URL: 'https://mcp.example.com/mcp' })
    expect(protectedResourceMetadataUrl(config, new Request('http://10.0.0.1/mcp'))).toBe(
      'https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
    )
  })
})

describe('protectedResourceMetadataResponse', () => {
  const config = () =>
    configWith({
      OIDC_ISSUER: ISSUER,
      MCP_RESOURCE_URL: 'https://mcp.example.com/mcp',
      OIDC_SCOPES_SUPPORTED: 'openid mcp:tools',
      MCP_SERVER_NAME: 'my-mcp',
    })

  it('describes the resource per RFC 9728', async () => {
    const res = protectedResourceMetadataResponse(config(), new Request('https://mcp.example.com/x'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    expect(await res.json()).toEqual({
      resource: 'https://mcp.example.com/mcp',
      authorization_servers: [ISSUER],
      scopes_supported: ['openid', 'mcp:tools'],
      bearer_methods_supported: ['header'],
      resource_name: 'my-mcp',
    })
  })

  it('answers HEAD without a body', async () => {
    const res = protectedResourceMetadataResponse(config(), new Request('https://mcp.example.com/x', { method: 'HEAD' }))
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
  })
})
