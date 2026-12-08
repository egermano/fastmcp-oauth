/**
 * Smoke test with the official MCP client (Streamable HTTP) against a running
 * server, local or deployed. You bring the access token: get one from your IdP
 * (or from `pnpm mock-idp` locally).
 *
 *   MCP_URL=https://<domain>/mcp MCP_TOKEN=<jwt> pnpm smoke
 *
 * It checks that the server refuses a client without a token, then connects
 * with the token, lists tools and resources, calls both tools, opens the
 * standalone GET stream and reads the mock resource.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const url = process.env.MCP_URL
const token = process.env.MCP_TOKEN
if (!url || !token) {
  console.error('Set MCP_URL and MCP_TOKEN')
  process.exit(2)
}

function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
  if (!ok) process.exitCode = 1
}

// 1. Without a token the client must not get in.
try {
  const anon = new Client({ name: 'smoke-anon', version: '0.0.0' })
  await anon.connect(new StreamableHTTPClientTransport(new URL(url)))
  check('client without token is refused', false, 'connected without a token!')
  await anon.close()
} catch (error) {
  check('client without token is refused', true, String((error as Error).message).slice(0, 80))
}

// 2. With the token: full session.
const client = new Client({ name: 'smoke', version: '0.0.0' })
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { authorization: `Bearer ${token}` } },
})
await client.connect(transport)
check('initialize', true, JSON.stringify(client.getServerVersion()))

const tools = (await client.listTools()).tools.map((t) => t.name).sort()
check('tools/list', JSON.stringify(tools) === JSON.stringify(['hello_name', 'hello_world']), tools.join(', '))

const world = await client.callTool({ name: 'hello_world', arguments: {} })
const worldText = (world.content as Array<{ text?: string }>)[0]?.text
check('hello_world', worldText === 'Hello, World!', worldText)

const named = await client.callTool({ name: 'hello_name', arguments: { name: 'Azion' } })
const namedText = (named.content as Array<{ text?: string }>)[0]?.text
check('hello_name', namedText === 'Hello, Azion!', namedText)

const resources = (await client.listResources()).resources.map((r) => r.uri)
check('resources/list', resources.includes('mock://catalog/products'), resources.join(', '))

const read = await client.readResource({ uri: 'mock://catalog/products' })
const text = (read.contents[0] as { text?: string }).text ?? ''
check('resources/read', JSON.parse(text).products?.length === 3)

// 3. Standalone GET stream (SSE) through the auth gate.
const sse = await fetch(url, {
  headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream', 'mcp-protocol-version': '2025-06-18' },
  signal: AbortSignal.timeout(5_000),
})
check('GET stream with token', sse.status === 200 || sse.status === 405, `status ${sse.status} ${sse.headers.get('content-type') ?? ''}`)
await sse.body?.cancel()

await client.close()
