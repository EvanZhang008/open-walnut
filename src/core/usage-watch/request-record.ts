/**
 * A finished request into the real-use recorder (web/middleware/request-logger.ts), named by the
 * route template Express matched on the path its client called, never by its URL.
 */
import { publicTemplate } from './normalize.js'
import { recordHttp } from './record.js'

export function recordRequestUse(method: string, at: { originalUrl: unknown; baseUrl: unknown; routePath: unknown }, status: number, ms: number, how: { waits: boolean; hungUp?: boolean; hostUnreachable?: boolean; sleptMs?: number }): void {
  try {
    const template = publicTemplate(at.originalUrl, at.baseUrl, at.routePath)
    // A request no route took (a static file, an unknown path) is no route's to watch.
    if (template === 'unmatched') return
    // `ms` is the request's time awake (the logger took its sleep out); real use reads its wall time
    // and the sleep inside it, as recordHttp measures every call.
    const slept = Math.max(0, how.sleptMs ?? 0)
    recordHttp({ method, template, status, ms: ms + slept, sleptMs: slept, waits: how.waits, ...(how.hungUp ? { hungUp: true } : {}), ...(how.hostUnreachable ? { hostUnreachable: true } : {}) })
  } catch { /* recording never fails a request */ }
}
