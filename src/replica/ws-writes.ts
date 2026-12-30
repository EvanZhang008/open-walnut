/**
 * WebSocket RPC writes of a host replica while the Mac is away
 * (docs/plan/walnut-replica-servers-impl.md, section 3 "WebSocket RPC writes"
 * and WP10). While the Mac answers, /ws is spliced to it; a socket on this
 * replica is an away one, and its write RPCs follow the RPC table
 * (ws-rpc-table.ts). A row whose away journals (`host-write`) is answered here
 * through the same write port as the HTTP routes, with the frame's client op id
 * (web/src/api/ws.ts sends one per request; minted here when absent):
 *
 *   session:send {sessionId, message, messageId?}   a session that runs on this
 *       host gets the message through `follower.send`; a session on the Mac is
 *       refused `needs_leader: session_on_mac` (its composer stays blocked, WP7)
 *
 * A write has no HTTP request to forward when the daemon says the Mac answers
 * again: it is refused `leader_unsure` (nothing was sent), and the socket is
 * moved to the Mac by the 4002 close that follows.
 */

import { wasNotSent } from '../host-server/daemon-link.js'
import { mintOpId, type ReplicaWrite, type ReplicaWriteResult } from './dispatch.js'
import { rpcAway } from './ws-rpc-table.js'
import type { PortAnswer, WritePort } from './write-port.js'
import { leaderWords } from '../core/replication/needs-leader.js'
import { followUpThreadOf } from '../core/org/thread-follow-up-intent.js'
import { socketIsPerson } from '../core/sessions/send-sent-by.js'
import { holdWire, threadBoxOf } from '../core/org/box-ref.js'
import { ambientTestRun } from '../core/test-run.js'

const TRIES = 3
const TIMEOUT_MS = 5_000
const RELINK_POLL_MS = 50
/** Refusals after which nobody here knows whether the host took a send. */
const UNSURE = new Set(['leader_unsure', 'journal_unwritable'])
const OP_ID_RE = /^[A-Za-z0-9_-]{6,80}$/

export interface LinkWriteDeps {
  request(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  linked(): boolean
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

/** A ReplicaWrite with no HTTP request behind it: lost answers asked again under the same op id. */
export function linkWrite(deps: LinkWriteDeps, given?: string): ReplicaWrite {
  const opId = given && OP_ID_RE.test(given) ? given : mintOpId()
  const run = async (cmd: string, params: Record<string, unknown>): Promise<ReplicaWriteResult> => {
    // A test run's write is never journaled here: the record has no label (core/test-run.ts).
    if (ambientTestRun() !== undefined) return { kind: 'refused', code: 'needs_leader', message: 'A test run writes nothing on this host while your Mac is away.', detail: { why: 'test_run' } }
    let lost = false
    const by = Date.now() + TIMEOUT_MS
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      if (attempt > 1) while (!deps.linked() && Date.now() < by) await new Promise((r) => setTimeout(r, RELINK_POLL_MS))
      let r: Record<string, unknown>
      try {
        r = await deps.request(cmd, params, TIMEOUT_MS)
      } catch (err) {
        if (!wasNotSent(err)) lost = true
        deps.log('warn', 'replica: a follower write over /ws got no answer, asking again', { cmd, opId, attempt, error: err instanceof Error ? err.message : String(err) })
        continue
      }
      if (r.ok === false && r.error === 'closed') { lost = true; continue }
      if (r.ok === true) return { kind: 'applied', reply: r }
      if (r.errorKind === 'leader_answers') {
        return lost
          ? { kind: 'refused', code: 'leader_unsure', message: 'Your Mac just came back, and this host may have kept the change; check it before you try again.', detail: { why: 'lost_answer' } }
          : { kind: 'refused', code: 'leader_unsure', message: 'Your Mac just came back; try again in a few seconds.' }
      }
      return {
        kind: 'refused', code: typeof r.errorKind === 'string' ? r.errorKind : 'refused', message: String(r.error ?? 'this host refused the write'),
        ...(r.detail !== undefined ? { detail: r.detail } : {}), ...(typeof r.retryAfterMs === 'number' ? { retryAfterMs: r.retryAfterMs } : {}),
      }
    }
    return lost
      ? { kind: 'refused', code: 'journal_unwritable', message: 'This host did not answer, and it may have kept the change; check it before you try again.', detail: { why: 'no_answer' } }
      : { kind: 'refused', code: 'needs_leader', message: 'This host\'s Walnut server did not answer.', detail: { why: 'daemon_unreachable' } }
  }
  return {
    opId, away: 'host-write', raw: Buffer.alloc(0),
    submit: (op, args, base, actor) => run('follower.op', { op, args, opId, ...(base === undefined ? {} : { base }), ...(actor ? { actor } : {}) }),
    call: (cmd, params) => run(cmd, { ...params, opId }),
  }
}

/** A port answer as an RPC result, or an Error whose text the console reads (`needs_leader: <why>`, or the message). */
export function rpcResult(a: PortAnswer): unknown {
  if (a.answered) throw new Error('needs_leader: needs_mac')
  if (a.status < 300) return a.body
  const e = (a.body.error ?? {}) as { code?: unknown; why?: unknown; message?: unknown }
  if (e.code === 'needs_leader') throw new Error(`needs_leader: ${typeof e.why === 'string' ? e.why : 'needs_mac'}`)
  // In the words for this replica's leader (replication/leader-words.ts), as its HTTP answers.
  throw new Error(typeof e.message === 'string' ? leaderWords(e.message) : String(e.code ?? 'refused'))
}

export interface WsWritesDeps extends LinkWriteDeps {
  port: WritePort
  sessionHere(sid: string): Promise<boolean>
}

/** The replica's `setRpcAnswer` (src/web/ws/handler.ts): the journaling rows of the RPC table. */
export function wsWrites(deps: WsWritesDeps): (method: string, payload: unknown, opId: string | undefined) => Promise<unknown> | null {
  /** The answers of the thread sends this replica took, by session and message id: a page whose answer was lost asks again. */
  const taken = new Map<string, unknown>()
  return (method, payload, opId) => {
    if (rpcAway(method).away !== 'host-write') return null
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    if (method === 'session:send') {
      return (async () => {
        const sid = typeof p.sessionId === 'string' ? p.sessionId : ''
        if (!sid || !(await deps.sessionHere(sid))) throw new Error('needs_leader: session_on_mac')
        // The daemon delivers text: a picture rides only through the Mac.
        if (Array.isArray(p.images) && p.images.length) throw new Error('needs_leader: images_need_mac')
        const text = typeof p.message === 'string' ? p.message : typeof p.text === 'string' ? p.text : ''
        const w = linkWrite(deps, opId)
        const threadId = followUpThreadOf(p.threadId)
        const messageId = typeof p.messageId === 'string' ? p.messageId : undefined
        const key = threadId && messageId ? `${sid}\n${messageId}` : ''
        // Words his page kept (core/org/held-press.ts): taken here already, its answer lost; else only the leader knows the card he answers.
        if (threadId && p.pressed_ago !== undefined) {
          if (key && taken.has(key)) return taken.get(key)
          throw new Error('needs_leader: needs_mac')
        }
        // The person's own socket, no browser under automation (send-sent-by.ts): only then kept as his words.
        const person = socketIsPerson()
        const sent = await deps.port.send(w, sid, text, messageId, { ...(threadId ? { threadId, ...threadBoxOf(p) } : threadBoxOf(holdWire(p))), ...(person ? { person } : {}) })
        // It may have gone in, or the leader is back this second: the page asks the leader again, which knows the same send.
        if (key && !sent.answered && UNSURE.has(String((sent.body.error as { code?: unknown } | undefined)?.code))) throw new Error('needs_leader: needs_mac')
        const answer = rpcResult(sent)
        if (key) {
          taken.set(key, answer)
          if (taken.size > 200) taken.delete(taken.keys().next().value!)
        }
        return answer
      })()
    }
    return null
  }
}
