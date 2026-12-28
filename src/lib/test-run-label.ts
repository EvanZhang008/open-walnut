/**
 * The label a test run puts on its calls (core/test-run.ts), read one way everywhere: the command that
 * sends it (providers/gateway-request.ts testRunArg), the process manager that routes the call
 * (providers/offline-host-core.ts) and the server that runs it.
 */

/** A header-safe label of at most 60 printable characters, or undefined for none. */
export function parseTestRunLabel(raw: unknown): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 60)
  if (!clean || clean === '0' || clean.toLowerCase() === 'false') return undefined
  return clean
}
