/**
 * Local mock OIDC provider, for development without a real IdP.
 *
 *   pnpm mock-idp                 # listens on http://localhost:4400
 *   MOCK_IDP_PORT=4500 pnpm mock-idp
 *
 * Serves:
 *   GET /.well-known/openid-configuration   discovery document
 *   GET /jwks                               public signing key
 *   GET /token?aud=...&scope=...&exp=...    a signed RS256 access token (text)
 *
 * It does NOT implement /authorize: use it with curl or tests, and point
 * OIDC_ISSUER at http://localhost:4400 (plain http is accepted only for localhost).
 * Never use it outside your machine.
 */
import { createServer } from 'node:http'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const port = Number(process.env.MOCK_IDP_PORT ?? 4400)
const issuer = `http://localhost:${port}`
const kid = 'mock-idp-key'

const { privateKey, publicKey } = await generateKeyPair('RS256')
const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }

const discovery = {
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`,
  jwks_uri: `${issuer}/jwks`,
  response_types_supported: ['code'],
  subject_types_supported: ['public'],
  id_token_signing_alg_values_supported: ['RS256'],
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', issuer)
  const send = (status: number, body: unknown, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  }

  if (url.pathname === '/.well-known/openid-configuration') return send(200, discovery)
  if (url.pathname === '/jwks') return send(200, { keys: [jwk] })
  if (url.pathname === '/token') {
    const aud = url.searchParams.get('aud') ?? 'http://localhost:3333/mcp'
    const scope = url.searchParams.get('scope') ?? 'openid'
    const exp = url.searchParams.get('exp') ?? '1h'
    const token = await new SignJWT({ scope, azp: 'mock-client' })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuer(issuer)
      .setAudience(aud)
      .setSubject('mock-user')
      .setIssuedAt()
      .setExpirationTime(/^-?\d+$/.test(exp) ? Number(exp) : exp)
      .sign(privateKey)
    return send(200, token, 'text/plain')
  }
  send(404, { error: 'not_found' })
})

server.listen(port, () => {
  console.log(`mock OIDC provider on ${issuer}`)
  console.log(`token: curl '${issuer}/token?aud=http://localhost:3333/mcp&scope=openid'`)
})
