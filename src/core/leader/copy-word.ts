/**
 * What this Mac's heartbeat says of the companion's copy (replication/copy-behind.ts), and when: with every
 * beat, and at once when a task falls behind that the last beat did not name. The companion may start such a
 * task a minute after it last heard this Mac, so a start written between two beats, with the link cut right
 * after it, must have been said by then.
 *
 * The beat never waits for the stores: the companion takes over from a Mac it has not heard for a minute, so a
 * store that threw or hung made a living Mac read as away (2026-12-31 review). Past WORD_MS, or on an error, the
 * word is `many`: that copy starts nothing, and the beat goes out.
 *
 * Only while the companion may start sessions (`companion_starts_sessions`); off, a beat carries nothing of
 * it and none is sent between two.
 */
import { log } from '../../logging/index.js'
import type { TasksBehind } from '../replication/copy-behind.js'

/** Between two looks at the stores: a burst of writes is one. */
const LOOK_EVERY_MS = 1_000

/** The longest a beat waits for its word: below what a restart notice has in all (primary-leader.ts announceLeaderRestart). */
export const WORD_MS = 1_000

async function behindNow(): Promise<TasksBehind> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      import('../replication/copy-behind.js').then((m) => m.tasksBehind()),
      new Promise<TasksBehind>((resolve) => { timer = setTimeout(() => resolve('many'), WORD_MS) }),
    ])
  } catch (err) {
    log.leader.warn('leader: what the companion\'s copy is behind on could not be read; the beat says all of it is', { error: err instanceof Error ? err.message : String(err) })
    return 'many'
  } finally {
    clearTimeout(timer)
  }
}

/** The last word that went into a beat, and which look it came from: beats run beside each other, and an older look never speaks after a newer one. */
let said: TasksBehind | null = null
let looks = 0, saidLook = 0

async function startsAwayOn(): Promise<boolean> {
  const [{ leaderExperimentOn }, { STARTS_SESSIONS_EXPERIMENT }] = await Promise.all([import('../replica-takeover.js'), import('./own-started.js')])
  return leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT)
}

export async function copyWord(): Promise<{ tasksBehind?: TasksBehind }> {
  if (!(await startsAwayOn())) return {}
  const look = ++looks
  const word = await behindNow()
  if (look > saidLook) { said = word; saidLook = look }
  return { tasksBehind: said ?? word }
}

/** Whether `now` names a task the last word did not. */
function isNew(now: TasksBehind): boolean {
  if (said === null || said === 'many') return false
  const known = new Set(said)
  return now === 'many' || now.some((id) => !known.has(id))
}

/** Say it at once when a write puts a task behind. Returns the stop. */
export function watchCopyWord(send: () => Promise<boolean>): () => void {
  let stopped = false, asked = false, looking = false, last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const stops: Array<() => void> = []
  const look = async (): Promise<void> => {
    looking = true
    asked = false
    last = Date.now()
    try {
      if (await startsAwayOn() && isNew(await behindNow())) await send()
    } catch (err) {
      log.leader.warn('leader: the companion was not told at once that its copy fell behind; the next beat says it', { error: err instanceof Error ? err.message : String(err) })
    } finally {
      looking = false
      if (asked) wrote()
    }
  }
  const wrote = (): void => {
    asked = true
    if (stopped || looking || timer) return
    timer = setTimeout(() => { timer = null; void look() }, Math.max(0, last + LOOK_EVERY_MS - Date.now()))
    timer.unref?.()
  }
  void Promise.all([import('../task-manager.js'), import('../session-tracker.js'), import('../sessions/starting-now.js')]).then(([tm, st, now]) => {
    if (stopped) return
    stops.push(tm.onTaskStoreWrite(wrote), st.onSessionStoreWrite(wrote), now.onStarting(wrote))
  })
  return () => {
    stopped = true
    for (const stop of stops) stop()
    if (timer) clearTimeout(timer)
  }
}

/** Tests only. */
export function _resetCopyWordForTesting(): void { said = null; saidLook = looks }
