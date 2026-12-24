/**
 * One budget per turn of the event loop for work that can wait a turn: the daemon runtime's output
 * tailers (session-tailer.ts) and its in-process client's frame hand-over (daemon-in-process-client.ts).
 * Inside a server's process (experiment in_process_daemon) ten busy sessions then share a few
 * milliseconds a turn between them, instead of each taking its own slice back to back, and the
 * server's timers and requests run between the turns.
 *
 * The turn starts with the first work that asks; the check phase of the same loop iteration ends it
 * (setImmediate). Work that yields waits two check phases, so the timers and reads due by then always
 * run before its next slice: one that began in a timer, resumed in the check phase of its own
 * iteration, ran two slices in one turn (2026-12-24, the longest turn of host-start-loop.test.ts was
 * twice the slice: 16 ms of 8, 10 ms of 5).
 */
export interface LoopBudget {
  /** This turn's budget is spent: yield before the next piece. */
  over(): boolean
  /** Resolves in a later turn of the loop. */
  yieldTurn(): Promise<void>
}

export const LOOP_BUDGET_MS = 4

export function createLoopBudget(budgetMs = LOOP_BUDGET_MS, now: () => number = () => performance.now()): LoopBudget {
  let inTurn = false
  let turnStartedAt = 0
  const endTurn = () => { inTurn = false }
  const startTurn = () => {
    inTurn = true
    turnStartedAt = now()
    setImmediate(endTurn)
  }
  return {
    over() {
      if (!inTurn) {
        startTurn()
        return false
      }
      return now() - turnStartedAt >= budgetMs
    },
    yieldTurn: () => new Promise<void>((resolve) => {
      const resume = () => {
        if (!inTurn) startTurn()
        resolve()
      }
      setImmediate(() => { setImmediate(resume) })
    }),
  }
}

/** The process's one budget (every runtime and client in it shares the one loop). */
export const sharedLoopBudget: LoopBudget = createLoopBudget()
