/**
 * A host named a session that is not its own (handed-sessions.ts): a born row of an id nobody
 * handed it, an id handed to another host, a rename into another session's row, a start's answer
 * naming another host's session, a record of a session another host runs, a row naming another task
 * than the one its session is for after its host took that one (sessions/host-task-told.ts). Nothing of it is applied;
 * this says so once per host and session (a host repeats its records at every link), and counts it
 * in one Walnut Health item per host (audience.ts: no needsYou, so never a popup), since a host that
 * does this is broken or not to be trusted, which is Walnut's to look into.
 */
import { log } from '../../logging/index.js'
import { healthConditions, hostLabel } from '../notifications/health-items.js'
import { saidOnce } from './said-once.js'

const conditions = healthConditions('host-session-ownership')
/** `host\nsid` already said; bounded, cleared when full. */
const said = saidOnce(5_000)

/** `task`: a row the leader holds whose host took its task and names another one later (the leader's was kept). */
export type RefusedWhat = 'row' | 'answer' | 'record' | 'task'

export function refusedSessionsKey(hostKey: string): string {
  return `host-session-ownership:${hostKey}`
}

/** `hostKey` named these sessions, which are not its: logged once each, counted in Walnut Health. */
export function noteRefusedSessions(hostKey: string, sids: readonly string[], what: RefusedWhat): void {
  const fresh = [...new Set(sids)].filter((sid) => said.take(`${hostKey}\n${sid}`))
  if (fresh.length === 0) return
  log.session.warn('host channel: a host named sessions that are not its own; refused, nothing applied', { hostId: hostKey, what, sessionIds: fresh.slice(0, 20), count: fresh.length })
  void conditions.raise(refusedSessionsKey(hostKey), async () => {
    const label = await hostLabel(hostKey)
    return {
      kind: 'operation-error',
      severity: 'warning',
      title: `${label} named sessions that are not its own`,
      body: `Walnut refused what ${label} sent about sessions it was never handed, or about tasks those sessions are not for. Nothing of it was applied; the sessions stay as they were.`,
      detail: `host ${hostKey} named ${fresh.length} session(s) it does not own (${what}): ${fresh.slice(0, 5).join(', ')}`,
      dedupKey: refusedSessionsKey(hostKey),
      recoveryKey: refusedSessionsKey(hostKey),
      category: 'Sessions',
      host: hostKey,
    }
  }).catch(() => { /* raiseHealthItem logs its own */ })
}

/**
 * How long a born row refused while its host's start awaited its answer is held before it counts
 * as a refusal (the answer names its session within the start's spawn wait, seconds as a rule).
 */
export const HELD_REFUSAL_MS = 5 * 60_000
/** `host\nsid` refused while a start of that host was in flight, and the clock that counts it. */
const held = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * `hostKey` sent born rows nobody handed it while its start for their task awaited its answer
 * (handed-sessions.ts startInFlightFor): most likely that start's own row, come before its echo
 * could (host-port.ts handFor). Nothing of it was applied, as for any refusal; the start's answer
 * names the session and the leader asks for its row (answered-rows.ts). Walnut Health hears of it
 * only when no answer names it within HELD_REFUSAL_MS (2026-12-16: a subagent lane's Codex session
 * on clouddev: its row came 8 s into the start and the answer about 90 ms after it).
 */
export function holdRefusedSessions(hostKey: string, sids: readonly string[]): void {
  const fresh = [...new Set(sids)].filter((sid) => !held.has(`${hostKey}\n${sid}`))
  if (fresh.length === 0) return
  log.session.info('host channel: a born row came before its start\'s answer; refused for now, counted only if no answer names it', { hostId: hostKey, sessionIds: fresh.slice(0, 20), count: fresh.length })
  for (const sid of fresh) {
    const key = `${hostKey}\n${sid}`
    const timer = setTimeout(() => {
      held.delete(key)
      void heldBoundPassed(hostKey, sid)
    }, HELD_REFUSAL_MS)
    timer.unref?.()
    held.set(key, timer)
  }
}

/**
 * The hold ran out with no cancel: counted, unless the session is this host's by now (an answer
 * that named it under another of the machine's names, its row let in since): never a false item.
 */
async function heldBoundPassed(hostKey: string, sid: string): Promise<void> {
  const { hostsSessionNow } = await import('./handed-sessions.js')
  const its = await hostsSessionNow(hostKey, sid).catch(() => null)
  if (its === true) {
    log.session.info('host channel: the born row refused before its start\'s answer is the host\'s by now; not counted', { hostId: hostKey, sessionId: sid })
    return
  }
  noteRefusedSessions(hostKey, [sid], 'row')
}

/** A start's answer from `hostKey` named `sid` as its own (handed-sessions.ts settleAnswer): a row of it held above was that start's. */
export function startAnswerNamed(hostKey: string, sid: string): void {
  const key = `${hostKey}\n${sid}`
  const timer = held.get(key)
  if (!timer) return
  clearTimeout(timer)
  held.delete(key)
  log.session.info('host channel: the born row refused before its start\'s answer was that start\'s; not counted', { hostId: hostKey, sessionId: sid })
}

/** Tests only: the hold's bound passes now for every refusal still held. */
export async function _endHeldRefusalsForTesting(): Promise<void> {
  for (const [key, timer] of [...held]) {
    clearTimeout(timer)
    held.delete(key)
    const [hostKey, sid] = key.split('\n') as [string, string]
    await heldBoundPassed(hostKey, sid)
  }
}

/** Tests only. */
export function _resetRefusedSessionsForTesting(): void {
  said.clear()
  conditions.reset()
  for (const t of held.values()) clearTimeout(t)
  held.clear()
}
