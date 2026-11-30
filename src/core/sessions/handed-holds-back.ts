/**
 * Lines held for the end of a turn that a host still keeps for a session its leader took back
 * (host-handover.ts takeSessionBack: a start the host did not take, a host whose session side went
 * away, one that refused for a minute). The leader handed them to the host with their hold
 * (handed-holds.ts); once the session is the leader's again the host judges it no more, so nothing
 * on the host releases them, and the leader's queue does not have them. 2026-11-30: a host rolled
 * back to a plain host server and its leader took its sessions back.
 *
 * The leader takes them back, once each, by their row ids:
 *
 *   leader  asks its host for them (heldLinesForLeader): at a take-back, at each link of the host's
 *           channel, and again while an ask fails (30 s, 2 min, then every 10 min)
 *   host    answers the after-turn rows of the sessions it does not judge, reading only
 *   leader  queues each under its own id, held for the end of the turn, for a session no other host
 *           of it judges (a session that went to another host goes on there, handed-holds.ts); a row
 *           already in its queue, or one that went out from it as a line, is not queued again
 *   leader  tells the host the ids it holds now (dropLinesHandedBack)
 *   host    removes exactly those rows, never one of a session it judges again (it releases that one
 *           itself, and the leader's copy, handed to it, is the same id there), and forgets that it
 *           took them, so the same id handed to it later is queued again
 *
 * A row is in the host's queue until the leader holds it, so no answer that is lost loses it; an
 * ask repeated after a lost drop finds it queued or gone out on the leader, so it runs once.
 *
 * Both members answer for sessions the host does not own (host-calls.ts HOST_CALL_ANY_SESSION):
 * the call names no session (`sid` ''). A host before them answers no_such_member, and is not asked
 * again until it links again.
 */
import { log } from '../../logging/index.js'
import { AFTER_TURN_REASON } from '../relay-fates.js'
import type { QueuedLine } from '../session-channel/host-api.js'
import type { QueuedMessage } from '../session-queue-store.js'

/** One session's held lines a host hands back. */
export interface HandedBack { sid: string; lines: QueuedLine[] }

const isAfterTurnRow = (m: Pick<QueuedMessage, 'status' | 'parkedReason'>): boolean => m.status === 'parked' && m.parkedReason === AFTER_TURN_REASON

function lineOf(m: QueuedMessage): QueuedLine {
  return {
    id: m.id, message: m.message,
    ...(m.userUuid ? { userUuid: m.userUuid } : {}), ...(m.lineUuid ? { lineUuid: m.lineUuid } : {}),
    ...(m.closesPrompt ? { closesPrompt: true as const } : {}), ...(m.sentBy ? { sentBy: m.sentBy } : {}),
    held: { reason: AFTER_TURN_REASON },
  }
}

// ── host ──────────────────────────────────────────────────────────────────────────────────────

/** Host: the after-turn rows of the sessions this host does not judge (none while it stands down). */
export async function heldLinesForLeader(): Promise<HandedBack[]> {
  const [{ judgedHere, hostStandsDown }, { readQueueFileFresh }] = await Promise.all([import('./judge-of.js'), import('../session-queue-store.js')])
  if (hostStandsDown()) return []
  const store = await readQueueFileFresh()
  const out: HandedBack[] = []
  for (const [sid, rows] of Object.entries(store.queues)) {
    const held = rows.filter(isAfterTurnRow)
    if (held.length === 0 || judgedHere(sid)) continue
    out.push({ sid, lines: held.map(lineOf) })
  }
  return out
}

/**
 * Host: the leader holds these rows now. Each is removed if it is still held for the turn's end and
 * its session is not judged here, and its "taken once" mark goes with it (a later hand of the same
 * id is a new hold here, not a line that ran). Answers how many went.
 */
export async function dropLinesHandedBack(taken: Record<string, readonly string[]>): Promise<number> {
  const [{ judgedHere }, { mutateStore }] = await Promise.all([import('./judge-of.js'), import('../session-queue-store.js')])
  const sids = Object.keys(taken ?? {}).filter((sid) => Array.isArray(taken[sid]) && !judgedHere(sid))
  if (sids.length === 0) return 0
  const n = await mutateStore((s) => {
    let gone = 0
    for (const sid of sids) {
      const ids = new Set(taken[sid].map(String))
      const rows = s.queues[sid] ?? []
      const keep = rows.filter((m) => !(ids.has(m.id) && isAfterTurnRow(m)))
      for (const m of rows) if (!keep.includes(m) && s.relay) delete s.relay[m.id]
      gone += rows.length - keep.length
      if (keep.length > 0) s.queues[sid] = keep
      else delete s.queues[sid]
    }
    return gone
  }, true, true)
  if (n > 0) log.session.info('host queue: held lines its leader took back left this queue', { sessions: sids.length, rows: n })
  return n
}

// ── leader ────────────────────────────────────────────────────────────────────────────────────

/** Waits before each retry of a failed ask; the last one repeats. */
export const ASK_RETRY_MS = [30_000, 120_000, 600_000]
const retries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> | null }>()
const chains = new Map<string, Promise<void>>()

/** The leader's call to a host (leader-side.ts callHost); tests pass their own. */
export type CallHost = (host: string, member: 'heldLinesForLeader' | 'dropLinesHandedBack', args: unknown[]) => Promise<unknown>

let callOverride: CallHost | null = null
export function _setHandBackCallForTesting(fn: CallHost | null): void { callOverride = fn }

async function callHost(host: string, member: 'heldLinesForLeader' | 'dropLinesHandedBack', args: unknown[]): Promise<unknown> {
  if (callOverride) return callOverride(host, member, args)
  const { activeLeaderSide } = await import('../session-channel/leader-boot.js')
  const side = activeLeaderSide()
  if (!side) throw new Error('this server has no link to its hosts')
  return side.callHost(host, { sid: '', target: 'lifecycle', member, args }, 20_000)
}

/** A host that does not know the members (an older one): asked again at its next link only. */
function unknownMember(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err)
  return /no_such_member|not_allowed/.test(m)
}

/** Leader: take back the held lines `host` still keeps for sessions it does not judge. One ask per host at a time. */
export function askHeldLinesBack(host: string): Promise<void> {
  if (!host || host === '__local__') return Promise.resolve()
  const next = (chains.get(host) ?? Promise.resolve()).catch(() => {}).then(() => askOnce(host))
  chains.set(host, next)
  void next.finally(() => { if (chains.get(host) === next) chains.delete(host) }).catch(() => {})
  return next
}

async function askOnce(host: string): Promise<void> {
  let answer: unknown
  try {
    answer = await callHost(host, 'heldLinesForLeader', [])
  } catch (err) {
    if (!unknownMember(err)) retryLater(host, err)
    return
  }
  const taken = await takeIn(host, Array.isArray(answer) ? answer as HandedBack[] : [])
  if (Object.keys(taken).length > 0) {
    try {
      await callHost(host, 'dropLinesHandedBack', [taken])
    } catch (err) {
      // They stay queued on the host, where nothing releases them; the next ask finds them held here.
      retryLater(host, err)
      return
    }
  }
  settleRetry(host)
}

/** Queue the lines a host handed back; answers, per session, the ids this leader holds (or delivered). */
async function takeIn(host: string, handed: HandedBack[]): Promise<Record<string, string[]>> {
  if (handed.length === 0) return {}
  const [{ judgingHostOf }, { handOverPending }, { getQueue, enqueueMessage }, { wentOutAsLine }, { getSessionByClaudeId }, { noteAfterTurnHold }, { handHeldRowsToHost }] = await Promise.all([
    import('./judge-of.js'), import('../../providers/host-handover.js'), import('../session-message-queue.js'), import('../session-queue-lines.js'),
    import('../session-tracker.js'), import('./queue-after-turn.js'), import('./handed-holds.js'),
  ])
  const taken: Record<string, string[]> = {}
  for (const h of handed) {
    if (!h || typeof h.sid !== 'string' || !h.sid || !Array.isArray(h.lines)) continue
    const sid = h.sid
    // The host judges it after all (its hand-over answered meanwhile), or one is on its way: its lines are its own.
    if (judgingHostOf(sid) === host || handOverPending(sid)) continue
    if (!(await getSessionByClaudeId(sid).catch(() => null))) continue
    const queued = new Set((await getQueue(sid)).map((m) => m.id))
    const ids: string[] = []
    let added = 0
    for (const l of h.lines) {
      if (!l || typeof l.id !== 'string' || !l.id || typeof l.message !== 'string') continue
      if (!queued.has(l.id) && !(await wentOutAsLine(l.id))) {
        await enqueueMessage(sid, l.message, {
          id: l.id, heldReason: AFTER_TURN_REASON,
          ...(l.userUuid ? { userUuid: l.userUuid } : {}), ...(l.lineUuid ? { lineUuid: l.lineUuid } : {}),
          ...(l.closesPrompt ? { closesPrompt: true } : {}), ...(l.sentBy ? { sentBy: l.sentBy } : {}),
        })
        added++
      }
      ids.push(l.id)
    }
    if (ids.length === 0) continue
    taken[sid] = ids
    if (added > 0) {
      log.session.info('host queue: held lines a host kept for a session taken back are this leader\'s again', { sessionId: sid, host, lines: added })
      // Judged here: released at its turn's end; judged by another host: handed there with its hold.
      noteAfterTurnHold(sid)
      handHeldRowsToHost(sid)
    }
  }
  return taken
}

function retryLater(host: string, err: unknown): void {
  const r = retries.get(host) ?? { attempt: 0, timer: null }
  retries.set(host, r)
  if (r.timer) return
  const wait = ASK_RETRY_MS[Math.min(r.attempt, ASK_RETRY_MS.length - 1)]
  r.attempt++
  log.session.info('host queue: asking a host for held lines it keeps failed; asked again', { host, attempt: r.attempt, waitMs: wait, error: err instanceof Error ? err.message : String(err) })
  r.timer = setTimeout(() => { r.timer = null; void askHeldLinesBack(host) }, wait)
  r.timer.unref?.()
}

function settleRetry(host: string): void {
  const r = retries.get(host)
  if (r?.timer) clearTimeout(r.timer)
  retries.delete(host)
}

export function _resetHandBackForTesting(): void {
  for (const r of retries.values()) if (r.timer) clearTimeout(r.timer)
  retries.clear()
  chains.clear()
  callOverride = null
}
