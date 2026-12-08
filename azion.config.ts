import { defineConfig } from '@aziontech/config'

/**
 * Azion IaC for the fastmcp-oauth POC.
 *
 * Resource names are kept as "fastmcp-oauth" on purpose: azion/azion.json maps
 * them to the IDs created by the first deploy, so `azion deploy` updates those
 * resources instead of creating new ones.
 *
 * All OIDC settings come from Azion environment variables (see .env.example),
 * never from this file.
 */
export default defineConfig({
  version: 4,
  build: {
    preset: 'typescript',
    entry: 'src/index.ts',
    polyfills: true,
  },
  functions: [
    {
      name: 'fastmcp-oauth',
      path: './functions/index.js',
    },
  ],
  applications: [
    {
      name: 'fastmcp-oauth',
      rules: {
        request: [
          {
            name: 'Execute Function',
            description: 'Execute function for all requests',
            active: true,
            criteria: [
              [
                {
                  variable: '${uri}',
                  conditional: 'if',
                  operator: 'matches',
                  argument: '^/',
                },
              ],
            ],
            behaviors: [
              {
                type: 'run_function',
                attributes: {
                  value: 'fastmcp-oauth',
                },
              },
            ],
          },
        ],
      },
      functionsInstances: [
        {
          name: 'fastmcp-oauth',
          ref: 'fastmcp-oauth',
        },
      ],
    },
  ],
  workloads: [
    {
      name: 'fastmcp-oauth',
      active: true,
      infrastructure: 1,
      deployments: [
        {
          name: 'fastmcp-oauth',
          current: true,
          active: true,
          strategy: {
            type: 'default',
            attributes: {
              application: 'fastmcp-oauth',
            },
          },
        },
      ],
    },
  ],
})
