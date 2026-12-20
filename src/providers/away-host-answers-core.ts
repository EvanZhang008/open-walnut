/**
 * What a host answers itself, at once, for a few calls while no leader takes its calls (the Mac
 * away), so none of them is relayed to the cloud companion only to come back "taken by nothing".
 * Self-contained, no imports at runtime: the daemon (daemon-standalone.ts, follower-gateway-core.ts,
 * offline-host-core.ts) and this host's own Walnut server (replica/local-calls.ts) read the same rule.
 *
 *   a command or a copy on a host   HOST_ACTS_OPS: refused here with words that say what is true.
 *   (and the rest of that family)   The cloud companion never runs commands or copies files on a
 *                                   host: a host's bridge allowlist (daemon-standalone.ts
 *                                   BRIDGE_ALLOWED_COMMANDS) has no exec and no file write, on
 *                                   purpose (a compromised cloud box must not run anything on a
 *                                   host). So it runs only once the Mac answers; a command, a copy or
 *                                   an HTTP call whose target is the calling host itself is told to
 *                                   use the session's own shell. The `api` op calling one of their
 *                                   routes is the same call (hostActsOf: the one rule every side reads).
 *   a chat card's record            op_card_record: display data for the session's chat card
 *                                   (core/sessions/op-call-log.ts). While the companion leads (the
 *                                   Mac away past its takeover window, never a restart the host
 *                                   holds calls through: leader-restart-hold.ts), answered here with success and
 *                                   `kept: false` (nothing recorded, the card shows no words for that
 *                                   call), never relayed and never refused, so the CLI does not wait
 *                                   on it (wn-cli.ts recordCardedCall). As a trigger check's record
 *                                   already is (trigger-check-core.ts checkGatewayCall).
 *
 * While the Mac answers, all of these go to it as before.
 */

/** The ops that act on a host through the leader; the companion takes none of them (see the top). */
export const HOST_ACTS_OPS = [
  'host_exec', 'host_exec_read', 'host_exec_list', 'host_exec_stop', 'host_exec_pinned',
  'host_copy', 'host_copy_result',
  'host_mcp_call', 'host_mcp_list', 'host_mcp_tools', 'host_mcp_result',
  'host_http',
] as const

/** The `detail.why` of this host's refusal of one of them (local-calls.ts hostActsRefusal). */
export const HOST_ACTS_WHY = 'host_acts_wait_for_mac'

export function isHostActsOp(name: unknown): boolean {
  return typeof name === 'string' && (HOST_ACTS_OPS as readonly string[]).indexOf(name) !== -1
}

/**
 * The API route of each HOST_ACTS_OPS op (its `bind`, under /api/v1): the generic `api` op calling
 * one IS that op, refused and never relayed the same way (2026-12 review: `api {POST
 * /api/v1/hosts/x/exec}` was still relayed to the companion). tests/providers/away-host-answers-core.test.ts
 * holds this to every op's bind, so an op that moves its route or joins the list is caught.
 */
export const HOST_ACTS_ROUTES: ReadonlyArray<readonly [op: string, method: string, path: string]> = [
  ['host_exec', 'POST', '/hosts/:host/exec'],
  ['host_exec_list', 'GET', '/hosts/:host/exec'],
  ['host_exec_read', 'GET', '/hosts/:host/exec/:job_id'],
  ['host_exec_stop', 'POST', '/hosts/:host/exec/:job_id/stop'],
  ['host_exec_pinned', 'POST', '/host-exec/grants/:grant_id/exec'],
  ['host_copy', 'POST', '/host-copy'],
  ['host_copy_result', 'GET', '/host-copy/:copy_id'],
  ['host_mcp_list', 'GET', '/hosts/:host/mcp'],
  ['host_mcp_tools', 'GET', '/hosts/:host/mcp/:server/tools'],
  ['host_mcp_call', 'POST', '/hosts/:host/mcp/:server/call'],
  ['host_mcp_result', 'GET', '/hosts/:host/mcp-calls/:call_id'],
  ['host_http', 'POST', '/hosts/:host/http'],
]

function recordOf(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
}

/**
 * The one rule of what acts on a host: a `tools.call` payload of a HOST_ACTS_OPS op, or an `api`
 * call to one's route (its body, with the route's own parameters as arguments). Null: any other
 * call. Express matches paths case-blind, and a trailing slash or a query names the same route.
 */
export function hostActsOf(payload: unknown): { op: string; args: Record<string, unknown> } | null {
  const p = recordOf(payload)
  const args = recordOf(p.args)
  if (isHostActsOp(p.name)) return { op: p.name as string, args }
  if (p.name !== 'api' || typeof args.path !== 'string' || typeof args.method !== 'string') return null
  const method = args.method.toUpperCase()
  const path = args.path.split('?')[0]!.split('#')[0]!.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  if (path.toLowerCase().indexOf('/api/v1/') !== 0) return null
  const parts = path.slice('/api/v1'.length).split('/')
  for (const [op, m, pattern] of HOST_ACTS_ROUTES) {
    const want = pattern.split('/')
    if (m !== method || want.length !== parts.length) continue
    const params: Record<string, unknown> = {}
    let hit = true
    for (let i = 0; i < want.length && hit; i++) {
      const w = want[i]!
      const part = parts[i]!
      if (w.charAt(0) === ':') {
        if (!part) hit = false
        else try { params[w.slice(1)] = decodeURIComponent(part) } catch { params[w.slice(1)] = part }
      } else if (w !== part.toLowerCase()) hit = false
    }
    if (hit) return { op, args: { ...recordOf(args.body), ...params } }
  }
  return null
}

/** The ops a copy names hosts with; absent, a copy's end is the caller's own host. */
const COPY_OPS = ['host_copy']
/** The ops that do something the session's own shell does on its own host (a command, a copy, an HTTP call). */
const SHELL_OPS = ['host_exec', 'host_copy', 'host_http']

function named(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/**
 * Whether the call's target is the calling host: `true`, `false`, or `null` when this side cannot
 * tell (it does not know its own name, the call names no host, or it names a selector like "@ios").
 */
export function targetsSelf(op: string, args: Record<string, unknown>, selfHost: string | null): boolean | null {
  const self = selfHost ? selfHost.toLowerCase() : null
  if (COPY_OPS.indexOf(op) !== -1) {
    // A copy with no host named on an end copies on the caller's own host at that end.
    const ends = [named(args.from_host), named(args.to_host)]
    if (ends.every((h) => h === null)) return true
    if (ends.some((h) => h !== null && h.startsWith('@')) || !self) return null
    return ends.every((h) => h === null || h.toLowerCase() === self)
  }
  const host = named(args.host)
  if (!host || host.startsWith('@') || !self) return null
  return host.toLowerCase() === self
}

/**
 * What the caller reads for a HOST_ACTS_OPS call while no leader takes this host's calls. Nothing
 * ran, and nothing waits: the words promise no wait (the host's own Walnut server answers at once).
 * "your Mac" is the leader's name in Walnut's words; a host's server says it for a leader that is
 * not a Mac (replication/leader-words.ts). `companionLeads`: whether a cloud companion leads this
 * host now (the daemon knows: leaderBook.backupLead); null where the speaker cannot tell (this
 * host's own Walnut server, whose words the daemon says again with what it knows:
 * follower-gateway-core.ts settle). Only a companion that leads is named as one.
 */
export function hostActsWords(op: string, args: Record<string, unknown>, selfHost: string | null, companionLeads: boolean | null = null): string {
  const why = companionLeads === true
    ? 'which is away; the cloud companion that leads meanwhile never runs commands or copies files on hosts.'
    : companionLeads === false
      ? 'which is not answering this host now.'
      : 'which is not answering this host now (a cloud companion that leads meanwhile never runs commands or copies files on hosts).'
  const base = `Not run: ${op} runs only through your Mac, ${why} Nothing ran.`
  if (SHELL_OPS.indexOf(op) === -1) return `${base} Try again once your Mac answers.`
  const copy = COPY_OPS.indexOf(op) !== -1
  const self = targetsSelf(op, args, selfHost)
  const host = named(args.host)
  const shell = copy ? 'copy the file in your session\'s own shell (cp)' : 'run it in your session\'s own shell (Bash) instead'
  const hint = self === true
    ? ` ${copy ? 'Both ends are' : `${host ?? 'Its host'} is`} the host you run on: ${shell}.`
    : self === null && (copy || (host && !host.startsWith('@')))
      ? ` If ${copy ? 'both ends are' : `${host} is`} the host you run on, ${shell}.`
      : ''
  return `${base}${hint} ${hint ? 'Otherwise try' : 'Try'} again once your Mac answers.`
}

/** The op a session's `walnut` CLI records its carded calls with (ops/session-op-record.ts). */
export const CARD_RECORD_OP = 'op_card_record'

export function isCardRecordCall(capability: string, payload: Record<string, unknown>): boolean {
  return capability === 'tools.call' && payload.name === CARD_RECORD_OP
}

/** This host's answer to op_card_record while no leader takes its calls: success, nothing kept. */
export function awayCardRecordAnswer(): { ok: true; result: Record<string, unknown> } {
  return { ok: true, result: { kept: false, why: 'the cloud companion leads while your Mac is away and keeps no chat cards: this call shows no words on the session\'s chat card' } }
}
