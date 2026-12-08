import type { EdgeFastMCP } from 'fastmcp/edge'
import { z } from 'zod'

export function registerTools(server: EdgeFastMCP): void {
  server.addTool({
    name: 'hello_world',
    description: 'Returns "Hello, World!"',
    parameters: z.object({}),
    execute: async () => 'Hello, World!',
  })

  server.addTool({
    name: 'hello_name',
    description: 'Greets someone by name: returns "Hello, {name}!"',
    parameters: z.object({
      name: z.string().trim().min(1).max(100).describe('Name of the person to greet'),
    }),
    execute: async ({ name }) => `Hello, ${name}!`,
  })
}
