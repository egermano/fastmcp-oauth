import type { EdgeFastMCP } from 'fastmcp/edge'

/** Static mock data: this POC has no backend, the resource only proves the plumbing. */
export const MOCK_PRODUCTS = [
  { id: 'p-001', name: 'Edge Function Starter', price: 0, currency: 'USD', inStock: true },
  { id: 'p-002', name: 'Managed WAF', price: 49.9, currency: 'USD', inStock: true },
  { id: 'p-003', name: 'Object Storage 1 TB', price: 20, currency: 'USD', inStock: false },
] as const

export const MOCK_CATALOG_URI = 'mock://catalog/products'

export function registerResources(server: EdgeFastMCP): void {
  server.addResource({
    uri: MOCK_CATALOG_URI,
    name: 'Mock product catalog',
    description: 'Fixed list of fake products, for testing resource reads over an authenticated session',
    mimeType: 'application/json',
    load: async () => ({
      mimeType: 'application/json',
      text: JSON.stringify({ products: MOCK_PRODUCTS }, null, 2),
    }),
  })
}
