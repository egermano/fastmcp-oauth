import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfigError, getEnv, loadConfig, publicOrigin, resourceUrl } from '../../src/config'
import { baseEnv, ISSUER, setEnv } from '../helpers'

beforeEach(() => setEnv(baseEnv))
afterEach(() => vi.unstubAllGlobals())

function withEnv(values: Record<string, string>) {
  setEnv({ ...baseEnv, ...values })
  return loadConfig()
}

function expectConfigError(values: Record<string, string>, message: RegExp) {
  setEnv(values)
  expect(() => loadConfig()).toThrow(ConfigError)
  expect(() => loadConfig()).toThrow(message)
}

describe('getEnv', () => {
  it('prefers Azion.env over process.env', () => {
    setEnv({ OIDC_ISSUER: 'from-process' })
    vi.stubGlobal('Azion', { env: { get: (key: string) => (key === 'OIDC_ISSUER' ? 'from-azion' : undefined) } })
    expect(getEnv('OIDC_ISSUER')).toBe('from-azion')
  })

  it('falls back to process.env when Azion.env has no such key', () => {
    setEnv({ OIDC_ISSUER: 'from-process' })
    vi.stubGlobal('Azion', { env: { get: () => undefined } })
    expect(getEnv('OIDC_ISSUER')).toBe('from-process')
  })

  it('falls back to process.env when Azion.env.get throws', () => {
    setEnv({ OIDC_ISSUER: 'from-process' })
    vi.stubGlobal('Azion', {
      env: {
        get: () => {
          throw new Error('runtime error')
        },
      },
    })
    expect(getEnv('OIDC_ISSUER')).toBe('from-process')
  })

  it('works when neither Azion nor process exists', () => {
    vi.stubGlobal('process', undefined)
    expect(getEnv('OIDC_ISSUER')).toBeUndefined()
  })

  it('trims values and treats blank ones as unset', () => {
    setEnv({ OIDC_ISSUER: '  https://idp.example.com  ', MCP_PATH: '   ' })
    expect(getEnv('OIDC_ISSUER')).toBe('https://idp.example.com')
    expect(getEnv('MCP_PATH')).toBeUndefined()
  })
})

describe('loadConfig: required and URL values', () => {
  it('fails without OIDC_ISSUER', () => {
    expectConfigError({}, /OIDC_ISSUER is not set/)
  })

  it.each([
    ['OIDC_ISSUER', 'not a url'],
    ['OIDC_DISCOVERY_URL', '/relative/path'],
    ['OIDC_JWKS_URI', 'jwks.json'],
    ['MCP_RESOURCE_URL', '::'],
  ])('rejects a non-absolute %s', (key, value) => {
    expectConfigError({ ...baseEnv, [key]: value }, new RegExp(`${key} must be an absolute URL`))
  })

  it.each([
    ['OIDC_ISSUER', 'http://idp.example.com'],
    ['OIDC_DISCOVERY_URL', 'http://idp.example.com/.well-known/openid-configuration'],
    ['OIDC_JWKS_URI', 'http://idp.example.com/jwks'],
    ['MCP_RESOURCE_URL', 'http://mcp.example.com/mcp'],
    ['OIDC_ISSUER', 'ftp://idp.example.com'],
  ])('rejects %s=%s (https required outside localhost)', (key, value) => {
    expectConfigError({ ...baseEnv, [key]: value }, new RegExp(`${key} must use https`))
  })

  it.each(['http://localhost:4400', 'http://127.0.0.1:4400', 'http://[::1]:4400'])(
    'accepts plain http for the local issuer %s',
    (issuer) => {
      expect(withEnv({ OIDC_ISSUER: issuer }).issuer).toBe(issuer)
    },
  )
})

describe('loadConfig: defaults', () => {
  it('applies the documented defaults', () => {
    setEnv({ OIDC_ISSUER: ISSUER })
    expect(loadConfig()).toEqual({
      issuer: ISSUER,
      discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
      jwksUri: undefined,
      audiences: [],
      requiredScopes: [],
      scopesSupported: [],
      algorithms: ['RS256', 'ES256'],
      clockTolerance: 30,
      allowedClientIds: [],
      resourceUrl: undefined,
      mcpPath: '/mcp',
      serverName: 'fastmcp-oauth',
      serverVersion: '0.1.0',
      corsAllowedOrigins: ['*'],
    })
  })

  it('keeps a trailing slash in the issuer but not in the derived discovery URL', () => {
    const config = withEnv({ OIDC_ISSUER: 'https://tenant.auth0.com/' })
    expect(config.issuer).toBe('https://tenant.auth0.com/')
    expect(config.discoveryUrl).toBe('https://tenant.auth0.com/.well-known/openid-configuration')
  })

  it('advertises the required scopes when OIDC_SCOPES_SUPPORTED is unset', () => {
    expect(withEnv({ OIDC_REQUIRED_SCOPES: 'mcp:tools' }).scopesSupported).toEqual(['mcp:tools'])
    expect(
      withEnv({ OIDC_REQUIRED_SCOPES: 'mcp:tools', OIDC_SCOPES_SUPPORTED: 'openid mcp:tools' }).scopesSupported,
    ).toEqual(['openid', 'mcp:tools'])
  })
})

describe('loadConfig: lists and numbers', () => {
  it('splits lists on commas and whitespace', () => {
    const config = withEnv({
      OIDC_AUDIENCE: 'api://a, api://b  api://c',
      OIDC_ALLOWED_CLIENT_IDS: 'one,two',
      CORS_ALLOWED_ORIGINS: 'https://a.example ,https://b.example',
    })
    expect(config.audiences).toEqual(['api://a', 'api://b', 'api://c'])
    expect(config.allowedClientIds).toEqual(['one', 'two'])
    expect(config.corsAllowedOrigins).toEqual(['https://a.example', 'https://b.example'])
  })

  it.each(['0', '300'])('accepts OIDC_CLOCK_TOLERANCE=%s', (value) => {
    expect(withEnv({ OIDC_CLOCK_TOLERANCE: value }).clockTolerance).toBe(Number(value))
  })

  it.each(['-1', '301', '1.5', 'abc'])('rejects OIDC_CLOCK_TOLERANCE=%s', (value) => {
    expectConfigError({ ...baseEnv, OIDC_CLOCK_TOLERANCE: value }, /OIDC_CLOCK_TOLERANCE/)
  })

  it('accepts asymmetric algorithms', () => {
    expect(withEnv({ OIDC_ALGORITHMS: 'PS256 EdDSA' }).algorithms).toEqual(['PS256', 'EdDSA'])
  })

  it.each(['none', 'NONE', 'HS256', 'RS256,HS512'])('rejects OIDC_ALGORITHMS=%s', (value) => {
    expectConfigError({ ...baseEnv, OIDC_ALGORITHMS: value }, /only asymmetric algorithms/)
  })
})

describe('loadConfig: MCP_PATH', () => {
  it.each([
    ['mcp', '/mcp'],
    ['/mcp/', '/mcp'],
    ['/api/mcp//', '/api/mcp'],
    ['/', '/'],
    ['//', '/'],
  ])('normalizes %s to %s', (value, expected) => {
    expect(withEnv({ MCP_PATH: value }).mcpPath).toBe(expected)
  })
})

describe('publicOrigin and resourceUrl', () => {
  const request = new Request('http://internal-host:8080/mcp')

  it('derive from the request when MCP_RESOURCE_URL is unset', () => {
    setEnv({ OIDC_ISSUER: ISSUER, MCP_PATH: '/api/mcp' })
    const config = loadConfig()
    expect(publicOrigin(config, request)).toBe('http://internal-host:8080')
    expect(resourceUrl(config, request)).toBe('http://internal-host:8080/api/mcp')
  })

  it('use MCP_RESOURCE_URL when set, whatever the request host or scheme', () => {
    const config = withEnv({ MCP_RESOURCE_URL: 'https://mcp.example.com/mcp' })
    expect(publicOrigin(config, request)).toBe('https://mcp.example.com')
    expect(resourceUrl(config, request)).toBe('https://mcp.example.com/mcp')
  })
})
