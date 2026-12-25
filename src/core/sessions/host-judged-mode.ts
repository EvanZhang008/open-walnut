/**
 * The mode change of a session its host runs and judges (host-judged-controls.ts is the other
 * controls): asked of the host, which keeps the mode on its row and applies it to its live
 * session, while the task's plan and exec slots follow here, on the leader.
 *
 *   order     the changes of one session go to its host one at a time, in the order they were asked
 *   time      each has MODE_CHANGE_WAIT_MS from the moment it was asked, for its place in line, the
 *             wait for a hand-over that has not ended and its host's answer; one that runs out
 *             before it was sent is not sent
 *   back      a session taken back from its host while a change waited is this server's again: the
 *             change goes this server's own way, in the same order, by the row as it stands then
 *   saved     a mode saved before the session was its host's (untold-mode.ts) is told to the host
 *             once the host has the session (providers/host-saved-mode.ts), never over a mode
 *             picked since; a pick since that surely changed nothing gives it its claim back
 */
import { SESSION_MODE_IDS, type SessionMode, type SessionRecord } from '../types.js'
import { HAND_OVER_WAIT_MS, hostNotReady, waitOutHandOver } from './host-judged-controls.js'
import { clearModeUntold, markModeUntold, modeIsUntold } from './untold-mode.js'
import { _resetHostTookModeForTesting, forgetHostTookMode, hostTookModeOf, noteHostTookMode } from './host-took-mode.js'
import { log } from '../../logging/index.js'

/**
 * How long a mode change of a host-run session may take from the moment it is asked, all told: its
 * place in line behind the session's earlier changes (inModeOrder), the wait for a hand-over that
 * has not ended (host-judged-controls.ts waitOutHandOver) and its host's answer. Under the 15 s the page waits
 * (web/src/api/client.ts), so the page hears this server's word and never its own timeout. A
 * second change asked a second after the first once waited for the first to end and only then
 * began a wait of its own: the page gave up at 15 s, and the host took the change seconds later.
 * And with no deadline of its own, one call that hung held every later change of the session for
 * the link's whole minute.
 */
export const MODE_CHANGE_WAIT_MS = 12_000
/**
 * The least a host is given to answer a mode change (it answers from its row write, without waiting
 * for its CLI: session-lifecycle.ts changeSessionModeHere). A change whose turn comes with less left is
 * not sent: sent, it could be taken after its asker was told it failed.
 */
const MODE_ANSWER_MIN_MS = 2_000

/** A mode change that was not sent because its time ran out behind the session's earlier changes (inModeOrder). */
const MODE_NOT_IN_TIME = 'The host that runs this session was still busy with the change before this one, so this one was not sent and nothing was changed. Pick again in a moment.'
/** A mode change that never left this server: there is no link to the session's host right now. */
const MODE_HOST_AWAY = 'The host that runs this session cannot be reached right now, so nothing was changed. Pick again once it is back.'

/** A mode change that surely changed nothing on the host, in words a person reads (409 host_not_ready). */
async function modeNotChanged(words: string): Promise<Error> {
  const { SessionControlError } = await import('./session-controls.js')
  return new SessionControlError(words, 409, { code: 'host_not_ready' })
}

/** Did this failure of a mode change say that nothing was changed on the host (hostNotReady, modeNotChanged)? */
export function modeChangedNothing(err: unknown): boolean {
  return (err as { extra?: { code?: unknown } } | null)?.extra?.code === 'host_not_ready'
}

/** The mode changes of host-run sessions, one at a time a session (inModeOrder): the last one in line, or under way. */
const modeChains = new Map<string, Promise<void>>()

/**
 * Run `run` after every mode change of `sessionId` asked before it (a failure of one never stops
 * the next), unless its turn has not come by `until`: then it is given up there and then, `run`
 * never runs, and its asker hears that nothing was sent (MODE_NOT_IN_TIME). `givenUp` runs in that
 * same moment, before anything else can read what it sets. One whose turn came runs to its end,
 * whatever the clock says.
 */
function inModeOrder<T>(sessionId: string, until: number, run: () => Promise<T>, givenUp?: () => void): Promise<T> {
  let state: 'in line' | 'running' | 'given up' = 'in line'
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (state !== 'in line') return
      state = 'given up'
      givenUp?.()
      void modeNotChanged(MODE_NOT_IN_TIME).then(reject, reject)
    }, Math.max(0, until - Date.now()))
    timer.unref?.()
    const turn = (modeChains.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (state !== 'in line') return
      state = 'running'
      clearTimeout(timer)
      await run().then(resolve, reject)
    })
    modeChains.set(sessionId, turn)
    void turn.finally(() => { if (modeChains.get(sessionId) === turn) modeChains.delete(sessionId) })
  })
}

/** Resolves once no mode change of `sessionId` is in line or under way; one asked meanwhile is waited for too. */
export async function modeChangesSettled(sessionId: string): Promise<void> {
  for (let turn = modeChains.get(sessionId); turn; turn = modeChains.get(sessionId)) await turn.catch(() => {})
}

/** The number of the last mode a person or an agent picked for each host-run session (changeModeOnHost), newest 2 000. */
const lastPick = new Map<string, number>()
const LAST_PICK_MAX = 2_000
let picks = 0
function notePick(sessionId: string): number {
  if (!lastPick.has(sessionId) && lastPick.size >= LAST_PICK_MAX) lastPick.delete(lastPick.keys().next().value!)
  lastPick.set(sessionId, ++picks)
  return picks
}

/**
 * Sessions whose saved mode (untold-mode.ts) had its mark taken by a mode picked since, while no
 * pick since is known to have reached the host. The last of those picks gives the mark back when
 * it surely changed nothing; one the host took, or may have, ends the saved mode's claim
 * (dropSavedMode). Held only while such a pick is on its way.
 */
const savedBehindPicks = new Set<string>()
/** Sessions whose saved mode got its mark back that way: it is told only where it does not loosen the session (tellSavedModeOnHost). */
const savedGivenBack = new Set<string>()

/** Was the mark of `sessionId`'s saved mode taken by a pick that has not ended? It stands again if that pick changes nothing. */
export function savedModeBehindPick(sessionId: string): boolean {
  return savedBehindPicks.has(sessionId)
}

/**
 * The saved mode of `sessionId` is not to be told any more: its host runs it, runs a mode picked
 * since or may run one (an answer that did not come), its start carried it, or telling it was given up.
 */
export function dropSavedMode(sessionId: string): void {
  savedBehindPicks.delete(sessionId)
  savedGivenBack.delete(sessionId)
  clearModeUntold(sessionId)
}

/**
 * Is `mode` looser than `than` (SESSION_MODE_IDS runs from the safest to the loosest)? Against a
 * mode not known, every mode but the safest one may be.
 */
function looserThan(mode: SessionMode, than: string | null | undefined): boolean {
  const at = SESSION_MODE_IDS.indexOf(than as SessionMode)
  return SESSION_MODE_IDS.indexOf(mode) > Math.max(at, 0)
}

/** What telling a saved mode came to: the host took it, a mode picked since stands instead, or no host runs the session any more. */
export type SavedModeTold = 'told' | 'superseded' | 'taken-back'

/**
 * Tell the host a mode saved on this server's row of a session before the session was its host's
 * (untold-mode.ts marks it; providers/host-saved-mode.ts tells it once the host has the session).
 * `existing.mode`: the mode the session started in. Only while the mark stands, judged again when
 * its turn comes: a mode picked since took the mark the moment it was asked (changeModeOnHost), so
 * the saved mode is never told over a later one. Unlike a pick it leaves the mark standing until
 * the host took it: a tell that failed is tried again by its caller, and telling the host the
 * same mode twice changes nothing. A throw: the host did not take it this time.
 *
 * A mark given back by a later pick that changed nothing is told only where the saved mode does not
 * loosen the session. The person asked for another mode after it: where the saved one is stricter
 * than the mode the session started in, it stands (a refused later pick must not leave the session
 * in the looser mode it started in); where it is looser, it is dropped, and the session stays as
 * it started (a mode picked before their last word never loosens it).
 */
export async function tellSavedModeOnHost(existing: SessionRecord, sessionId: string, mode: SessionMode): Promise<SavedModeTold> {
  if (!modeIsUntold(sessionId)) return 'superseded'
  const until = Date.now() + MODE_CHANGE_WAIT_MS
  return inModeOrder(sessionId, until, async () => {
    if (!modeIsUntold(sessionId)) return 'superseded'
    if (savedGivenBack.has(sessionId) && looserThan(mode, existing.mode)) {
      dropSavedMode(sessionId)
      log.session.info('host-run session: a mode saved before the hand-over is not told after a later pick that changed nothing; it is looser than the mode the session started in', { sessionId, mode, startedIn: existing.mode })
      return 'superseded'
    }
    if (!(await askHostForMode(existing, sessionId, mode, {}, until))) return 'taken-back'
    dropSavedMode(sessionId)
    // The host runs the saved mode now: a pick asked meanwhile that changes nothing leaves it so.
    notePick(sessionId)
    return 'told'
  })
}

/**
 * A mode change of a host-run session. The leader's own fields of the same patch (a title, a
 * note) are written here; the mode goes to the host, which keeps it on its row (its next row
 * record brings it back here) and applies it to its live session. Answers the leader's row with
 * the mode the host took. A host that does not hold the session yet changed nothing and is said so
 * (HOST_NOT_READY), with nothing written here.
 *
 * From the moment it is asked it is the session's last pick: a mode saved before the session was
 * its host's (untold-mode.ts) is not told to the host while this one is on its way, nor after the
 * host took it or may have (an answer that was lost). Told then, an older and looser saved mode
 * would be the mode the session runs in. Only when this change surely changed nothing (the host
 * was not ready, the change never left this server or ran out of time in line) and no other was
 * picked since does the saved mode stand again (savedBehindPicks), to be told once the host has
 * the session, where it does not loosen the session (tellSavedModeOnHost): a later pick the host
 * refused does not take an earlier one down with it (2026-12-25: started in Bypass, Auto saved,
 * then Plan picked during the hand-over and answered "nothing was changed"; the session ran on in
 * Bypass).
 *
 * The changes of one session go to its host one at a time, in the order they were asked, each
 * within MODE_CHANGE_WAIT_MS of its own asking (`waitMs`: a shorter wait its asker has).
 */
export async function changeModeOnHost(existing: SessionRecord, sessionId: string, mode: SessionMode, updates: Partial<SessionRecord>, o: { waitMs?: number } = {}): Promise<SessionRecord> {
  if (modeIsUntold(sessionId)) savedBehindPicks.add(sessionId)
  clearModeUntold(sessionId)
  const pick = notePick(sessionId)
  const until = Date.now() + (o.waitMs ?? MODE_CHANGE_WAIT_MS)
  // This pick surely changed nothing on the host. Judged where it ended, before the next in line
  // begins and before whoever waits for the line (modeChangesSettled) goes on: inside its turn
  // when it had one, in the timer that gave it up otherwise.
  const changedNothing = (): void => {
    if (lastPick.get(sessionId) !== pick || !savedBehindPicks.delete(sessionId)) return
    markModeUntold(sessionId)
    savedGivenBack.add(sessionId)
  }
  return inModeOrder(sessionId, until, async () => {
    let taken: SessionRecord | null
    try {
      taken = await askHostForMode(existing, sessionId, mode, updates, until)
    } catch (err) {
      if (modeChangedNothing(err)) changedNothing()
      else dropSavedMode(sessionId)
      throw err
    }
    if (taken) {
      dropSavedMode(sessionId)
      return taken
    }
    // This server's again: the pick is saved here, and its mark is this server's own (changeSessionModeHere).
    savedBehindPicks.delete(sessionId)
    return changeModeHere(existing, sessionId, mode, updates)
  }, changedNothing)
}

/**
 * A mode change whose session is this server's again when its turn came: its hand-over was taken
 * back while the change waited (for it, or behind the change before it), and its row is this
 * server's by now (host-handover.ts takeStartBack wakes the wait at its end). It goes this server's
 * own way: saved on that row, and told to the CLI of its next start. Inside the session's order, so
 * two such changes keep theirs; and by the row as it stands now, never the caller's copy from
 * before the wait: judged by that copy, a second change back to the first mode read as no change
 * and left the task in the first one's slot.
 */
async function changeModeHere(existing: SessionRecord, sessionId: string, mode: SessionMode, updates: Partial<SessionRecord>): Promise<SessionRecord> {
  forgetHostTookMode(sessionId)
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const row = (await getSessionByClaudeId(sessionId)) ?? existing
  return (await import('./session-lifecycle.js')).changeSessionModeHere(row, sessionId, mode, updates)
}

/**
 * One mode change, asked of the session's host once its turn came, with what is left of its time
 * (`until`). Null: no host runs the session by then, so it is this server's to make (changeModeHere).
 */
async function askHostForMode(existing: SessionRecord, sessionId: string, mode: SessionMode, updates: Partial<SessionRecord>, until: number): Promise<SessionRecord | null> {
  // Its turn came with too little left for its host to answer in: not sent.
  if (until - Date.now() < MODE_ANSWER_MIN_MS) throw await modeNotChanged(MODE_NOT_IN_TIME)
  const { hosts } = await waitOutHandOver(sessionId, 'changeSessionModeOf', Math.min(HAND_OVER_WAIT_MS, until - Date.now() - MODE_ANSWER_MIN_MS))
  const p = hosts ? (await import('../../providers/host-judged-runner.js')).hostJudgedSession(sessionId) : undefined
  if (!p) return null
  let taken: Partial<SessionRecord> | null
  try {
    taken = await p.call('changeSessionModeOf', [mode], 'lifecycle', Math.max(MODE_ANSWER_MIN_MS, until - Date.now())) as Partial<SessionRecord> | null
  } catch (err) {
    // The host held no session of it (hostNotReady), or the change never left this server: nothing was changed.
    const notSent = (await import('../session-channel/leader-side.js')).requestNotSent(err)
    throw (await hostNotReady(err)) ?? (notSent ? await modeNotChanged(MODE_HOST_AWAY) : err)
  }
  const now = (taken?.mode as SessionMode | undefined) ?? mode
  // The slots move from the mode the host took last from this server when that is another one,
  // else from the caller's read of this server's row. Either can be behind: the host's row record
  // of a change comes later over the channel (a second change right after the first read the mode
  // before both, and left the task in the first one's slot), and a session can change its mode by
  // itself. reconcileModeSlots moves by what the task's slots hold, so a move judged from an older
  // mode is still right; only "no change" would leave the slots where they are.
  const last = hostTookModeOf(sessionId)
  const from = last !== undefined && last !== now ? last : existing.mode
  noteHostTookMode(sessionId, now)
  // After the start's own link of the session to its task (session-channel/leader-tasks.ts): a
  // mode that waited for the hand-over is answered while that link is still being written, and a
  // link written after this move put the session back in the slot of the mode it started in.
  await (await import('../session-channel/leader-tasks.js')).hostSessionLinking(sessionId)
  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js')
  const row = Object.keys(updates).length > 0 ? await updateSessionRecord(sessionId, updates) : (await getSessionByClaudeId(sessionId)) ?? existing
  const { reconcileModeSlots } = await import('./session-lifecycle.js')
  await reconcileModeSlots(row, sessionId, from, now)
  return { ...row, mode: now }
}

/** Tests: no mode change is in line, and no pick nor any mode a host took is remembered. */
export function _resetHostJudgedModeForTesting(): void {
  modeChains.clear()
  lastPick.clear()
  savedBehindPicks.clear()
  savedGivenBack.clear()
  _resetHostTookModeForTesting()
}
