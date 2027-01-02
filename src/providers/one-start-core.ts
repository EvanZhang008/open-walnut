/**
 * One first session of a task on this host, whoever starts it: its leader, or this host itself while that is
 * away. This process manager is the one place that sees both starts, so the one it takes first stands:
 *
 *   the leader's came first   a start made here waits for its end, then goes on with that session
 *                             (offline-host-core.ts taskStarted reads the spawn journal)
 *   this host's came first    the leader's is refused (`started_here`, with the session) for as long as the
 *                             leader has not taken that session's record: it takes the session over then, and
 *                             keeps its own start from ever coming up (offline-merge/own-start-cut.ts)
 *
 * A leader stopped in the middle of a start goes on with it when it wakes, before it has read what was done
 * here (2027-01-01: a plugin job's create the primary was cut in ran in two sessions, five times of five). Only
 * a leader that says it takes the refusal (`one-start` in its drains) is refused; for an older one this host
 * starts nothing that leader may yet start.
 *
 * Each check and its mark are one step with no await. One function, every helper inside it, types only imported.
 */
export interface OneStartDeps {
  /** One name for a Walnut's home, as the spawn journal reads it (walnutOfHome). */
  walnutOf(home: string): string
  /** The session of the task this host started and its leader has not taken yet, by the journal. */
  startedHere(home: string, taskId: string): string | undefined
  /** The leader of `home` takes the refusal. */
  takes(home: string): boolean
  /** A process of that session is or was here: no first start. */
  ran(sid: string): boolean
  /** An engine's worker of that id is held here now: at work, at rest or still coming back after a restart. */
  workerHere(sid: string): boolean
  sleep(ms: number): Promise<void>
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

/** A start made here waits this long for a leader's start of the same task that is coming up. */
const COMING_UP_MS = 20_000

export function createOneStart(deps: OneStartDeps) {
  interface Coming { sid: string; by: 'leader' | 'host'; over: Promise<unknown>; end(): void }
  /** Starts under way, by Walnut and task: no list names their session yet. */
  const coming = new Map<string, Coming>()
  /** The tasks an engine's worker was started for by the leader, in this process's life: no journal names those (acpRuntimeOwner). */
  const engineStarts = new Map<string, string>()
  const keyOf = (home: string, taskId: string): string => `${deps.walnutOf(home)}\n${taskId}`

  function begin(key: string, sid: string, by: Coming['by']): () => void {
    let end!: () => void
    const over = new Promise<void>((resolve) => { end = resolve })
    const mine: Coming = { sid, by, over, end }
    coming.set(key, mine)
    return () => {
      if (coming.get(key) === mine) coming.delete(key)
      end()
    }
  }

  /**
   * A start the leader sent: `refused` names the session this host started for that task; else it is under way
   * until `over` is called. A start of a session that was here before, or of no task, is none of this.
   */
  function leaderStarts(home: unknown, taskId: unknown, sid: unknown): { refused: string } | { over(up?: 'engine'): void } {
    const nothing = { over: () => {} }
    if (typeof home !== 'string' || !home || typeof taskId !== 'string' || !taskId || typeof sid !== 'string' || !sid || deps.ran(sid)) return nothing
    const key = keyOf(home, taskId)
    const now = coming.get(key)
    const here = now?.by === 'host' ? now.sid : deps.startedHere(deps.walnutOf(home), taskId)
    if (here && here !== sid && deps.takes(deps.walnutOf(home))) {
      deps.log('info', 'one start: the leader\'s start of a task this host started is refused', { taskId, sid, started: here })
      return { refused: here }
    }
    if (now) return nothing
    const end = begin(key, sid, 'leader')
    return {
      over: (up) => {
        if (up === 'engine') engineStarts.set(key, sid)
        end()
      },
    }
  }

  /** A start this host makes itself is under way until the returned call: its record names it from then on. */
  function hostStarts(home: string, taskId: string, sid: string): () => void {
    return begin(keyOf(home, taskId), sid, 'host')
  }

  /**
   * The leader's start of the task that is coming up here, waited for; its session when it still is at the end of
   * that. Null at once when none is: its caller then goes on in the same step.
   */
  function leaderComing(home: string, taskId: string): Promise<string | null> | null {
    const now = coming.get(keyOf(home, taskId))
    if (now?.by !== 'leader') return null
    deps.log('info', 'one start: a start made here waits for the leader\'s, which is coming up', { taskId, sid: now.sid })
    return Promise.race([now.over.then(() => null), deps.sleep(COMING_UP_MS).then(() => now.sid)])
  }

  /** The worker of another engine the leader started for the task here, and whether it is still here: no session this host could go on in. */
  function engineStarted(home: string, taskId: string): { sid: string; here: boolean } | undefined {
    const sid = engineStarts.get(keyOf(home, taskId))
    return sid === undefined ? undefined : { sid, here: deps.workerHere(sid) }
  }

  return { leaderStarts, hostStarts, leaderComing, engineStarted }
}

export type OneStart = ReturnType<typeof createOneStart>
