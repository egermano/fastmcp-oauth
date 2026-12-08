import { describe, expect, it } from 'vitest'
import { preflightResponse, withCors } from '../../src/http/cors'

const anyOrigin = { corsAllowedOrigins: ['*'] }
const allowlist = { corsAllowedOrigins: ['https://app.example.com', 'http://localhost:6274'] }

function request(origin?: string): Request {
  return new Request('https://mcp.example.com/mcp', { headers: origin ? { origin } : {} })
}

describe('preflightResponse', () => {
  it('answers 204 with the methods and headers an MCP client needs', () => {
    const res = preflightResponse(request('https://anything.example'), anyOrigin)
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-methods')).toBe('GET, POST, DELETE, OPTIONS')
    for (const header of ['Authorization', 'Content-Type', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'Last-Event-ID']) {
      expect(res.headers.get('access-control-allow-headers')).toContain(header)
    }
    expect(res.headers.get('access-control-max-age')).toBe('86400')
  })

  it('echoes an origin that is on the allowlist', () => {
    const res = preflightResponse(request('http://localhost:6274'), allowlist)
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:6274')
    expect(res.headers.get('vary')).toBe('Origin')
  })

  it('grants nothing to an origin that is not on the allowlist', () => {
    const res = preflightResponse(request('https://evil.example.com'), allowlist)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.headers.get('access-control-expose-headers')).toBeNull()
    expect(res.headers.get('vary')).toBe('Origin')
  })

  it('grants nothing when the allowlist is set and the request has no Origin', () => {
    const res = preflightResponse(request(), allowlist)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('withCors', () => {
  it('exposes the headers browser clients read during OAuth discovery and sessions', () => {
    const res = withCors(new Response('x'), request('https://app.example.com'), allowlist)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example.com')
    expect(res.headers.get('access-control-expose-headers')).toBe(
      'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version',
    )
  })

  it('keeps status, status text, body and the original headers', async () => {
    const original = new Response('{"error":"unauthorized"}', {
      status: 401,
      statusText: 'Unauthorized',
      headers: { 'www-authenticate': 'Bearer realm="x"', 'content-type': 'application/json' },
    })
    const res = withCors(original, request('https://app.example.com'), anyOrigin)
    expect(res.status).toBe(401)
    expect(res.statusText).toBe('Unauthorized')
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="x"')
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.text()).toBe('{"error":"unauthorized"}')
  })

  it('passes a streaming body through without buffering it', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: 1\n\n'))
        controller.close()
      },
    })
    const res = withCors(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }), request(), anyOrigin)
    expect(res.body).toBe(stream)
    expect(await res.text()).toBe('data: 1\n\n')
  })

  it('does not add CORS grants for a disallowed origin', () => {
    const res = withCors(new Response('x'), request('https://evil.example.com'), allowlist)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})
