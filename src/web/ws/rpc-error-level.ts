/**
 * How loud a failed WS RPC is logged.
 *
 * A handler that reaches another host (a terminal, its slots, a file there) fails with the host's
 * own answer when that host is away: a 503 whose code is one of HOST_AWAY_CODES, the same codes an
 * HTTP route's answer is recognised by (web/middleware/host-unreachable-answer.ts). That is the host
 * being away, not Walnut failing, so it is a warn, as the request logger writes such a route's 503;
 * work this server's own stop cut short is an info line (the stop is logged once). Every other
 * failure stays an error. 2026-12-03: a terminal:open on a quiet clouddev link was logged as
 * "RPC handler error" and rang the Background errors alarm (tests/web/ws/rpc-error-level.test.ts
 * runs every code of the set, so a new host-away code is covered here by itself).
 */
import { HOST_AWAY_CODES, SERVER_STOP_CODE } from '../middleware/host-unreachable-answer.js'

export type RpcErrorLevel = 'error' | 'warn' | 'info'

/** The fields of a host's answer an error carries: HostExecError (status, code, data) or SessionControlError (statusCode, extra). */
interface HostAnswerShape {
  status?: unknown
  statusCode?: unknown
  code?: unknown
  data?: unknown
  extra?: unknown
}

function field(bag: unknown, key: string): unknown {
  return bag && typeof bag === 'object' ? (bag as Record<string, unknown>)[key] : undefined
}

/** The code of a 503 the error carries (undefined for any other error). */
export function hostAnswerCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as HostAnswerShape
  const status = typeof e.status === 'number' ? e.status : e.statusCode
  if (status !== 503) return undefined
  const code = typeof e.code === 'string' ? e.code : field(e.extra, 'code')
  return typeof code === 'string' ? code : undefined
}

/** The host the error's answer names, when it names one. */
export function hostAnswerHost(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as HostAnswerShape
  const host = field(e.data, 'host') ?? field(e.extra, 'host')
  return typeof host === 'string' ? host : undefined
}

export function rpcErrorLevel(err: unknown): RpcErrorLevel {
  const code = hostAnswerCode(err)
  if (code === SERVER_STOP_CODE) return 'info'
  if (code && HOST_AWAY_CODES.has(code)) return 'warn'
  return 'error'
}
