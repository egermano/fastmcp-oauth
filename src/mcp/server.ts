import { EdgeFastMCP } from 'fastmcp/edge'
import type { AppConfig } from '../config'
import { registerResources } from './resources'
import { registerTools } from './tools'

let cached: { key: string; server: EdgeFastMCP } | undefined

/**
 * Returns the MCP server, built once per isolate (and rebuilt if its settings
 * change). EdgeFastMCP is stateless, so sharing it across requests is safe.
 *
 * Authentication does not happen here: the entry point only calls this after
 * the request passed `requireAuth`.
 */
export function getMcpServer(config: AppConfig): EdgeFastMCP {
  const key = JSON.stringify([config.serverName, config.serverVersion, config.mcpPath])
  if (cached?.key === key) return cached.server

  const server = new EdgeFastMCP({
    name: config.serverName,
    version: config.serverVersion,
    description: 'POC: remote MCP server on Azion, protected by OAuth 2 / OIDC',
    mcpPath: config.mcpPath,
  })
  registerTools(server)
  registerResources(server)

  cached = { key, server }
  return server
}
