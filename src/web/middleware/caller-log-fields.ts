/**
 * Who sent a request, for its request-log line (request-logger.ts): every line says `caller`.
 *
 * In order, the first that answers:
 *   1. the program's own word, `x-walnut-caller` (lib/caller-name.ts): the CLI, the MCP server, a
 *      hook, a check, a plugin, the extension, this server's own calls;
 *   2. the app's own word or agent string, as a person's send reads it (core/sessions/sent-from.ts
 *      sendClientOf): `web`, `mac`, `iphone`, `callerBy: "agent"` when only the agent string said;
 *   3. a browser's fetch metadata (`Sec-Fetch-Site`): `browser`, a page request that named nothing;
 *   4. the task a script says it works for (caller-name.ts scriptTaskOf): `task-script`, with its agent string
 *      (2026-12-27: 24,300 reads a day of one task's script, its task on each line, read as `unnamed`);
 *   5. else `unnamed`, with what can trace it: the agent string, the address, the names (never the
 *      values) of its `x-walnut-*` headers.
 * Beside it, when the request says them: `op` (the op a self-call runs for), `sid` (the calling
 * session, `x-walnut-caller-sid`), `task` and `via` (a host's Walnut server that forwarded it).
 *
 * A label for the log only: nothing here decides what a request may do (lib/caller-name.ts). Header
 * reads only, no lookup: it runs on every request's line.
 */
import type { IncomingHttpHeaders } from 'node:http'
import { type CallerKind, CALLER_HEADER, CALLER_OP_HEADER, CALLER_TASK_HEADER, OP_NAME, UNNAMED_CALLER, callerValue, parseCallerValue, scriptTaskOf, taskIdOf } from '../../lib/caller-name.js'
import { SEND_CLIENT_HEADER } from '../../lib/send-client-wire.js'
import { sendClientOf } from '../../core/sessions/sent-from.js'
import { MCP_TOOL_HEADER } from '../../core/sessions/loaded-tools.js'
import { ownLoopback } from './send-client.js'

interface CallerRequestLike {
  headers: IncomingHttpHeaders
  socket?: { remoteAddress?: string; localPort?: number }
}

const SID = /^[A-Za-z0-9._:-]{1,80}$/
/** The phone app's own extensions (its share sheet, widgets, password fill): `Walnut<Name>/<build> CFNetwork/...`. */
const PHONE_EXTENSION = /^Walnut([A-Z][A-Za-z]{1,30})\/\S+ .*CFNetwork\//
const VIA = /^[A-Za-z0-9._-]{1,40}$/

function one(headers: IncomingHttpHeaders, name: string): string | undefined {
  const raw = headers[name]
  const v = Array.isArray(raw) ? raw[0] : raw
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

const agentOf = (h: IncomingHttpHeaders): string => one(h, 'user-agent')?.slice(0, 120) ?? '(none)'

/**
 * The name a request's headers give, and what gave it; undefined when nothing does. The one reading the
 * log and the companion's forward share (v1-forward/policy.ts): the forward drops the agent string and
 * the browser's metadata, so it sends the name they gave. An older MCP server or plugin call, from
 * before callers named themselves, is told by the header it already sends.
 */
export function callerNameOf(h: IncomingHttpHeaders, loopback: boolean): { caller: string; by?: 'agent' | 'header'; task?: string } | undefined {
  const said = parseCallerValue(h[CALLER_HEADER])
  if (said) return { caller: said.detail ? `${said.kind}:${said.detail}` : said.kind }
  const plugin = one(h, 'x-walnut-plugin-id')
  if (plugin) return { caller: callerValue('plugin', plugin), by: 'header' }
  if (one(h, MCP_TOOL_HEADER)) return { caller: 'mcp', by: 'header' }
  const app = sendClientOf(h as Record<string, string | string[] | undefined>, undefined, { loopback })
  if (app) return { caller: app, ...(one(h, SEND_CLIENT_HEADER) ? {} : { by: 'agent' as const }) }
  const extension = PHONE_EXTENSION.exec(one(h, 'user-agent') ?? '')?.[1]
  if (extension) return { caller: callerValue('iphone', extension), by: 'agent' }
  if (one(h, 'sec-fetch-site')) return { caller: 'browser' }
  // A program whose name this version does not know (a newer Walnut on another machine) is no script of a task.
  const task = one(h, CALLER_HEADER) ? undefined : scriptTaskOf(h[CALLER_TASK_HEADER], one(h, 'user-agent'))
  return task ? { caller: 'task-script' satisfies CallerKind, task } : undefined
}

/** Read when the request arrives: once its client hung up, the socket no longer says its address. */
export function callerLogFields(req: CallerRequestLike): Record<string, unknown> {
  const h = req.headers
  const out: Record<string, unknown> = {}
  const named = callerNameOf(h, ownLoopback(req))
  if (named) {
    out.caller = named.caller
    if (named.by) out.callerBy = named.by
    // A task has many scripts: its agent string says which.
    if (named.task) out.ua = agentOf(h)
  } else {
    out.caller = UNNAMED_CALLER
    // What can still trace it: never a header's value but these, which hold no secret.
    out.ua = agentOf(h)
    out.from = String(req.socket?.remoteAddress ?? '(in process)').slice(0, 64)
    const walnut = Object.keys(h).filter((n) => n.startsWith('x-walnut-')).sort()
    if (walnut.length) out.walnutHeaders = walnut.join(',').slice(0, 200)
  }
  const op = one(h, CALLER_OP_HEADER) ?? one(h, MCP_TOOL_HEADER)
  if (op && OP_NAME.test(op)) out.op = op
  const sid = one(h, 'x-walnut-caller-sid')
  if (sid && SID.test(sid)) out.sid = sid
  const task = named?.task ?? taskIdOf(h[CALLER_TASK_HEADER])
  if (task) out.task = task
  const via = one(h, 'x-walnut-via')
  if (via && VIA.test(via)) out.via = via
  return out
}
