/**
 * Who sent a request, for its request-log line (request-logger.ts): every line says `caller`.
 *
 * In order, the first that answers:
 *   1. the program's own word, `x-walnut-caller` (lib/caller-name.ts): the CLI, the MCP server, a
 *      hook, a check, a plugin, the extension, this server's own calls;
 *   2. the app's own word or agent string, as a person's send reads it (core/sessions/sent-from.ts
 *      sendClientOf): `web`, `mac`, `iphone`, `callerBy: "agent"` when only the agent string said;
 *   3. a browser's fetch metadata (`Sec-Fetch-Site`): `browser`, a page request that named nothing;
 *   4. else `unnamed`, with what can trace it: the agent string, the address, the names (never the
 *      values) of its `x-walnut-*` headers.
 * Beside it, when the request says them: `op` (the op a self-call runs for), `sid` (the calling
 * session, `x-walnut-caller-sid`), `task` and `via` (a host's Walnut server that forwarded it).
 *
 * A label for the log only: nothing here decides what a request may do (lib/caller-name.ts). Header
 * reads only, no lookup: it runs on every request's line.
 */
import type { IncomingHttpHeaders } from 'node:http'
import { BROWSER_CALLER, CALLER_HEADER, CALLER_OP_HEADER, CALLER_TASK_HEADER, OP_NAME, UNNAMED_CALLER, callerValue, parseCallerValue, taskIdOf } from '../../lib/caller-name.js'
import { SEND_CLIENT_HEADER } from '../../lib/send-client-wire.js'
import { sendClientOf } from '../../core/sessions/sent-from.js'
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

export function callerLogFields(req: CallerRequestLike): Record<string, unknown> {
  const h = req.headers
  const out: Record<string, unknown> = {}
  const said = parseCallerValue(h[CALLER_HEADER])
  if (said) {
    out.caller = said.detail ? `${said.kind}:${said.detail}` : said.kind
  } else {
    const app = sendClientOf(h as Record<string, string | string[] | undefined>, undefined, { loopback: ownLoopback(req) })
    if (app) {
      out.caller = app
      if (!one(h, SEND_CLIENT_HEADER)) out.callerBy = 'agent'
    } else if (PHONE_EXTENSION.test(one(h, 'user-agent') ?? '')) {
      out.caller = callerValue('iphone', PHONE_EXTENSION.exec(one(h, 'user-agent')!)![1])
      out.callerBy = 'agent'
    } else if (one(h, 'sec-fetch-site')) {
      out.caller = BROWSER_CALLER
    } else {
      out.caller = UNNAMED_CALLER
      // What can still trace it: never a header's value but these, which hold no secret.
      const ua = one(h, 'user-agent')
      out.ua = ua ? ua.slice(0, 120) : '(none)'
      out.from = String(req.socket?.remoteAddress ?? '(in process)').slice(0, 64)
      const walnut = Object.keys(h).filter((n) => n.startsWith('x-walnut-')).sort()
      if (walnut.length) out.walnutHeaders = walnut.join(',').slice(0, 200)
    }
  }
  const op = one(h, CALLER_OP_HEADER)
  if (op && OP_NAME.test(op)) out.op = op
  const sid = one(h, 'x-walnut-caller-sid')
  if (sid && SID.test(sid)) out.sid = sid
  const task = taskIdOf(h[CALLER_TASK_HEADER])
  if (task) out.task = task
  const via = one(h, 'x-walnut-via')
  if (via && VIA.test(via)) out.via = via
  return out
}
