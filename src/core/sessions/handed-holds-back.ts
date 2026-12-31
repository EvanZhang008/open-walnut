/**
 * Held lines (for the end of a turn, or a cold session's next wake: handed-holds.ts
 * HANDED_HOLD_REASONS) that a host still keeps for a session its leader took back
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
 *           of it judges (a session that went to another host goes on there, handed-holds.ts), then
 *           records the id as taken back from that host (QueueStore.handedBack, durable); an id it
 *           recorded, or one in its queue, is not queued again
 *   leader  tells the host the ids it holds now (dropLinesHandedBack)
 *   host    removes exactly those rows, never one of a session it judges again (it releases that one
 *           itself, and the leader's copy, handed to it, is the same id there), forgets that it
 *           took them, so the same id handed to it later is queued again, and names the sessions
 *           it skipped
 *   leader  the host confirmed: the record of those ids goes, but for a session it skipped (that
 *           session went back to it: once taken back again, its row is not queued here twice)
 *
 * A host before these members (no_such_member) never took a line back: it has no record here
 * that it could confirm, so its records go.
 *
 * A row is in the host's queue until the leader holds it, so no answer that is lost loses it; an
 * ask repeated after a lost answer finds its id recorded, so it runs once. While a session has ids
 * whose removal its host has not confirmed, it is never handed to that host again
 * (settleHandBackFor, asked by host-resume.ts before a resume): the host would release its old copy
 * of a line the leader may already have delivered.
 *
 * Both members answer for sessions the host does not own (host-calls.ts HOST_CALL_ANY_SESSION):
 * the call names no session (`sid` ''). A host before them answers no_such_member, and is not asked
 * again until it links again.
 */
import { globalClock, type SettleClock } from '../../lib/kept-work.js'
import { log } from '../../logging/index.js'
import { AFTER_TURN_REASON, COLD_HOLD_REASON, PERSON_STOP_REASON } from '../relay-fates.js'
import { noteQueueExit } from '../session-queue-exits.js'
import { heldEnqueueOptions, heldOf, isHandedHold } from './handed-holds.js'
import type { QueuedLine } from '../session-channel/host-api.js'
import type { QueuedMessage } from '../session-queue-store.js'
import { forgetHeldOnHost } from '../org/host-held-lines.js'

/** One session's held lines a host hands back. */
export interface HandedBack { sid: string; lines: QueuedLine[] }

/** The host's answer to a drop: how many rows went, and the sessions it judges again (left alone). */
export interface DropAnswer { removed: number; skipped: string[] }

function lineOf(m: QueuedMessage): QueuedLine {
  return {
    id: m.id, message: m.message,
    ...(m.userUuid ? { userUuid: m.userUuid } : {}), ...(m.lineUuid ? { lineUuid: m.lineUuid } : {}),
    ...(m.lineUuid && typeof m.lineAt === 'number' ? { lineAt: m.lineAt } : {}),
    ...(m.closesPrompt ? { closesPrompt: true as const } : {}), ...(m.sentBy ? { sentBy: m.sentBy } : {}),
    ...(m.standIn ? { standIn: m.standIn } : {}), ...(m.sentAs ? { sentAs: m.sentAs } : {}),
    ...(m.asSent !== undefined ? { asSent: m.asSent } : {}),
    held: heldOf(m)!,
  }
}

// ── host ──────────────────────────────────────────────────────────────────────────────────────

/** Host: the held rows (handed holds) of the sessions this host does not judge (none while it stands down). */
export async function heldLinesForLeader(): Promise<HandedBack[]> {
  const [{ judgedHere, hostStandsDown }, { readQueueFileFresh }] = await Promise.all([import('./judge-of.js'), import('../session-queue-store.js')])
  if (hostStandsDown()) return []
  const store = await readQueueFileFresh()
  const out: HandedBack[] = []
  for (const [sid, rows] of Object.entries(store.queues)) {
    const held = rows.filter(isHandedHold)
    if (held.length === 0 || judgedHere(sid)) continue
    out.push({ sid, lines: held.map(lineOf) })
  }
  return out
}

/**
 * Host: the leader holds these rows now. Each is removed if it is still held and its session is not
 * judged here, and its "taken once" mark goes with it (a later hand of the same id is a new hold
 * here, not a line that ran). Answers how many went, and the sessions it judges again and so left.
 */
export async function dropLinesHandedBack(taken: Record<string, readonly string[]>): Promise<DropAnswer> {
  const [{ judgedHere }, { mutateStore }] = await Promise.all([import('./judge-of.js'), import('../session-queue-store.js')])
  const named = Object.keys(taken ?? {}).filter((sid) => Object.hasOwn(taken, sid) && Array.isArray(taken[sid]))
  const skipped = named.filter((sid) => judgedHere(sid))
  const sids = named.filter((sid) => !judgedHere(sid))
  if (sids.length === 0) return { removed: 0, skipped }
  const n = await mutateStore((s) => {
    let gone = 0
    for (const sid of sids) {
      if (!Object.hasOwn(s.queues, sid)) continue
      const ids = new Set(taken[sid].map(String))
      const rows = s.queues[sid] ?? []
      const keep = rows.filter((m) => !(ids.has(m.id) && isHandedHold(m)))
      for (const m of rows) {
        if (keep.includes(m)) continue
        if (s.relay) delete s.relay[m.id]
        // Its leader delivers it: never "left the queue unsent" in this host's ledger (session-queue-exits.ts).
        noteQueueExit(m.id, 'silent', { why: 'handed back to its leader' })
      }
      gone += rows.length - keep.length
      if (keep.length > 0) s.queues[sid] = keep
      else delete s.queues[sid]
    }
    return gone
  }, true, true)
  if (n > 0) log.session.info('host queue: held lines its leader took back left this queue', { sessions: sids.length, rows: n })
  return { removed: n, skipped }
}

// ── leader ────────────────────────────────────────────────────────────────────────────────────

/** Waits before each retry of a failed ask; the last one repeats. */
export const ASK_RETRY_MS = [30_000, 120_000, 600_000]
const retries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> | null }>()
const chains = new Map<string, Promise<void>>()
/** Every ask still running, for a test to wait on before its store goes (_settleHandBackForTesting). */
const asking = new Set<Promise<void>>()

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
  asking.add(next)
  void next.finally(() => { asking.delete(next); if (chains.get(host) === next) chains.delete(host) }).catch(() => {})
  return next
}

async function askOnce(host: string): Promise<void> {
  let answer: unknown
  try {
    answer = await callHost(host, 'heldLinesForLeader', [])
  } catch (err) {
    if (unknownMember(err)) await forgetHost(host)
    else retryLater(host, err)
    return
  }
  const { taken, again } = await takeIn(host, Array.isArray(answer) ? answer as HandedBack[] : [])
  // Back in this leader's queue: no longer the host's (org/host-held-lines.ts).
  for (const [sid, ids] of Object.entries(taken)) forgetHeldOnHost(sid, ids)
  // Also the ids an earlier ask recorded whose removal the host never confirmed.
  for (const [sid, ids] of Object.entries(await recordedFor(host))) taken[sid] = [...new Set([...(taken[sid] ?? []), ...ids])]
  if (Object.keys(taken).length > 0) {
    let dropped: unknown
    try {
      dropped = await callHost(host, 'dropLinesHandedBack', [taken])
    } catch (err) {
      // A host rolled back to one before these members: it has no copy to confirm, its records go.
      if (unknownMember(err)) { await forgetHost(host); return }
      // They stay queued on the host, where nothing releases them; the next ask finds their ids recorded here.
      retryLater(host, err)
      return
    }
    // A session the host judges again kept its copy there: its record stays, so the line is never
    // queued here a second time once the session is taken back again. (The first build of the drop
    // answered a bare count: it skipped none it could name.)
    const skipped = new Set(dropped && typeof dropped === 'object' && Array.isArray((dropped as DropAnswer).skipped) ? (dropped as DropAnswer).skipped : [])
    const confirmed = Object.fromEntries(Object.entries(taken).filter(([sid]) => !skipped.has(sid)))
    if (skipped.size > 0) log.session.info('host queue: a host judges again a session whose held lines were taken back; their record stays', { host, sessions: skipped.size })
    await forgetRecorded(host, confirmed)
  }
  if (again) retryLater(host, new Error(again))
  else settleRetry(host)
}

/** A host that cannot confirm a removal (one before these members): every record of it goes. */
async function forgetHost(host: string): Promise<void> {
  const { getStore, mutateStore } = await import('../session-queue-store.js')
  if (!(await getStore()).handedBack?.[host]) return
  await mutateStore((s) => {
    if (!s.handedBack?.[host]) return
    delete s.handedBack[host]
    if (Object.keys(s.handedBack).length === 0) delete s.handedBack
  }).catch((err: unknown) => log.session.warn('host queue: the record of lines a host handed back was not cleared; the next ask clears it', { host, error: err instanceof Error ? err.message : String(err) }))
  log.session.info('host queue: a host without the hand-back members has no removal to confirm; its records went', { host })
}

/** The ids recorded as taken back from `host` whose removal there is not confirmed, by session. */
async function recordedFor(host: string, sid?: string): Promise<Record<string, string[]>> {
  const { getStore } = await import('../session-queue-store.js')
  const byHost = (await getStore()).handedBack?.[host] ?? {}
  const out: Record<string, string[]> = {}
  for (const [s, ids] of Object.entries(byHost)) {
    if (sid && s !== sid) continue
    const list = Object.keys(ids)
    if (list.length) out[s] = list
  }
  return out
}

async function record(host: string, sid: string, ids: readonly string[]): Promise<void> {
  const { mutateStore } = await import('../session-queue-store.js')
  const now = Date.now()
  await mutateStore((s) => {
    const rec = (((s.handedBack ??= {})[host] ??= {})[sid] ??= {})
    for (const id of ids) rec[id] ??= now
  }, true, true)
}

async function forgetRecorded(host: string, taken: Record<string, readonly string[]>): Promise<void> {
  const { mutateStore } = await import('../session-queue-store.js')
  await mutateStore((s) => {
    const byHost = s.handedBack?.[host]
    if (!byHost) return
    for (const [sid, ids] of Object.entries(taken)) {
      const rec = Object.hasOwn(byHost, sid) ? byHost[sid] : undefined
      if (!rec) continue
      for (const id of ids) delete rec[id]
      if (Object.keys(rec).length === 0) delete byHost[sid]
    }
    if (Object.keys(byHost).length === 0) delete s.handedBack![host]
    if (s.handedBack && Object.keys(s.handedBack).length === 0) delete s.handedBack
  }).catch((err: unknown) => log.session.warn('host queue: the record of lines a host handed back was not cleared; the next ask clears it', { host, error: err instanceof Error ? err.message : String(err) }))
}

/**
 * Before `sid` is handed to `host` again (host-resume.ts): the host must have removed every line of
 * it this leader took back from it, or it would release its old copy too. Asks now if any is
 * unconfirmed; true once none is (the session may go), false while one still is (it stays here).
 */
export async function settleHandBackFor(sid: string, host: string): Promise<boolean> {
  if (Object.keys(await recordedFor(host, sid)).length === 0) return true
  await askHeldLinesBack(host)
  return Object.keys(await recordedFor(host, sid)).length === 0
}

/**
 * Queue the lines a host handed back. Answers, per session, the ids this leader holds now (queued,
 * or recorded from an earlier ask), and why an ask must come again (a session skipped for a
 * hand-over in flight, a line that could not be queued).
 */
async function takeIn(host: string, handed: HandedBack[]): Promise<{ taken: Record<string, string[]>; again?: string }> {
  if (handed.length === 0) return { taken: {} }
  const [{ judgingHostOf }, { handOverPending }, { getQueue, enqueueMessage }, { wentOutAsLine }, { getSessionByClaudeId }, { noteAfterTurnHold }, { noteColdHold }, { handHeldRowsToHost }, { frameQueuedRow }] = await Promise.all([
    import('./judge-of.js'), import('../../providers/host-handover.js'), import('../session-message-queue.js'), import('../session-queue-lines.js'),
    import('../session-tracker.js'), import('./queue-after-turn.js'), import('./cold-hold.js'), import('./handed-holds.js'), import('./send-frame.js'),
  ])
  const taken: Record<string, string[]> = {}
  let again: string | undefined
  for (const h of handed) {
    if (!h || typeof h.sid !== 'string' || !h.sid || !Array.isArray(h.lines)) continue
    const sid = h.sid
    // The host judges it after all: its lines are its own.
    if (judgingHostOf(sid) === host) continue
    // A hand-over of it is on its way: asked again once it is answered (taken back again, or the host's).
    if (handOverPending(sid)) { again = 'a hand-over of one of its sessions was on its way'; continue }
    let known: unknown
    try { known = await getSessionByClaudeId(sid) } catch (err) { again = `its session could not be read: ${err instanceof Error ? err.message : String(err)}`; continue }
    if (!known) {
      log.session.warn('host queue: a host keeps held lines for a session this leader does not know; left there', { sessionId: sid, host, lines: h.lines.length })
      continue
    }
    try {
      const recorded = new Set((await recordedFor(host, sid))[sid] ?? [])
      const queued = new Set((await getQueue(sid)).map((m) => m.id))
      const ids: string[] = []
      const added: string[] = []
      const reasons = new Set<string>()
      for (const l of h.lines) {
        if (!l || typeof l.id !== 'string' || !l.id || typeof l.message !== 'string') continue
        // Only a hold that crosses (handed-holds.ts): any other row stays where it is.
        const held = heldEnqueueOptions(l)
        if (!held.heldReason) continue
        if (!recorded.has(l.id)) {
          if (!queued.has(l.id) && !(await wentOutAsLine(l.id))) {
            // The host's row as it held it: a person's words as typed, a row with no sender as stored
            // there, an agent's framed there already (frameQueuedRow leaves its envelopes byte for
            // byte), as the host queued it (handed-holds.ts).
            const text = l.sentBy === 'agent' ? frameQueuedRow(l.message, 'api-agent') : l.message
            await enqueueMessage(sid, text, {
              id: l.id, ...held,
              ...(l.userUuid ? { userUuid: l.userUuid } : {}), ...(l.lineUuid ? { lineUuid: l.lineUuid } : {}),
              ...(l.lineUuid && typeof l.lineAt === 'number' ? { lineAt: l.lineAt } : {}),
              ...(l.closesPrompt ? { closesPrompt: true } : {}), ...(l.sentBy ? { sentBy: l.sentBy } : {}),
              ...(l.standIn ? { standIn: l.standIn } : {}), ...(l.sentAs ? { sentAs: l.sentAs } : {}),
              ...(typeof l.asSent === 'string' ? { asSent: l.asSent } : {}),
            })
            added.push(l.id)
            reasons.add(held.heldReason)
          }
          // Queued first, recorded right after, line by line: a crash or a failure between leaves it
          // queued here, which the next ask reads as held here.
          await record(host, sid, [l.id])
        }
        ids.push(l.id)
      }
      if (ids.length === 0) continue
      taken[sid] = ids
      if (added.length > 0) {
        log.session.info('host queue: held lines a host kept for a session taken back are this leader\'s again', { sessionId: sid, host, lines: added.length })
        // Judged here: released at its turn's end or its next wake; judged by another host: handed there with its hold.
        if (reasons.has(AFTER_TURN_REASON)) noteAfterTurnHold(sid)
        if (reasons.has(COLD_HOLD_REASON) || reasons.has(PERSON_STOP_REASON)) noteColdHold(sid)
        handHeldRowsToHost(sid)
      }
    } catch (err) {
      // This session's lines not recorded here stay on the host: the other sessions go on.
      again = `a line could not be queued here: ${err instanceof Error ? err.message : String(err)}`
      log.session.warn('host queue: held lines a host handed back could not be queued here; asked again', { sessionId: sid, host, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return { taken, ...(again ? { again } : {}) }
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

/** A test's teardown: every ask started (a take-back's, a link's) finishes before the store goes. */
export async function _settleHandBackForTesting(timeoutMs = 5_000, clock: SettleClock = globalClock()): Promise<boolean> {
  const until = clock.now() + timeoutMs
  let had = false
  while (asking.size > 0) {
    had = true
    if (clock.now() > until) throw new Error(`handed-holds-back: ${asking.size} ask still running after ${timeoutMs} ms`)
    await Promise.race([Promise.allSettled([...asking]), clock.sleep(50)])
  }
  return had
}

/** A test's reset: no retry of an ask outlives its test (each would read the next test's store). */
export function _stopHandBackRetriesForTesting(): void {
  for (const r of retries.values()) if (r.timer) clearTimeout(r.timer)
  retries.clear()
}

export function _resetHandBackForTesting(): void {
  _stopHandBackRetriesForTesting()
  chains.clear()
  asking.clear()
  callOverride = null
}
