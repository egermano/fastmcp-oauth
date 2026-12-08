/**
 * Minimal ambient types for the globals the Azion Runtime exposes.
 *
 * In a deployed Azion Function, the `env` argument of `fetch(request, env, ctx)`
 * is an empty object: environment variables and secrets are read through
 * `Azion.env.get()` (or `process.env`, kept for Node.js compatibility).
 */
declare global {
  // eslint-disable-next-line no-var
  var Azion:
    | {
        env: {
          get(key: string): string | undefined
        }
      }
    | undefined

  // eslint-disable-next-line no-var
  var process:
    | {
        env: Record<string, string | undefined>
      }
    | undefined
}

export {}
