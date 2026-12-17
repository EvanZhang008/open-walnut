/**
 * The worker thread's read (src/lib/sqlite-read-worker.ts readOffThread) behind a gate, for a test
 * that decides when its answer reaches the loop: the read itself is the real one, on a real worker;
 * its answer is counted, held back once the rows were read, or failed.
 *
 * A test file mocks the module with it (the state is the file's own, made in vi.hoisted, since a
 * mock's factory runs before the file's imports):
 *
 *   const worker = vi.hoisted(() => ({ calls: [], fail: null, held: null }) as WorkerGate)
 *   vi.mock('<...>/src/lib/sqlite-read-worker.js', async (importOriginal) => {
 *     const actual = await importOriginal<typeof import('<...>/src/lib/sqlite-read-worker.js')>()
 *     const { gatedRead } = await import('<...>/tests/helpers/read-worker-gate.js')
 *     return { ...actual, readOffThread: gatedRead(actual.readOffThread, worker) }
 *   })
 */
export interface HeldRead {
  /** Resolves once the worker read the rows (they wait behind the gate). */
  snapshot: Promise<void>
  /** Lets the answer go to its caller. */
  release: () => void
  gate: Promise<void>
  taken: () => void
}

export interface WorkerGate {
  /** Each read asked for, with its bounds. */
  calls: Array<{ deadlineMs?: number; chunkRows?: number }>
  /** When set: each answer's row count per statement, in the order asked. */
  rows?: number[][]
  /** Thrown in place of an answer (after the hold, when one is set). */
  fail: Error | null
  held: HeldRead | null
}

/** Hold the next answer back until `release`. */
export function holdWorker(state: WorkerGate): HeldRead {
  let release!: () => void
  let taken!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const snapshot = new Promise<void>((r) => { taken = r })
  state.held = { gate, release, snapshot, taken }
  return state.held
}

/** Nothing counted, failed or held: an answer still held goes. */
export function resetWorker(state: WorkerGate): void {
  state.calls = []
  if (state.rows) state.rows = []
  state.fail = null
  state.held?.release()
  state.held = null
}

type ReadArgs = [db: unknown, queries: unknown, opts?: { deadlineMs?: number; chunkRows?: number }]

/** `read` behind `state`'s gate. */
export function gatedRead<A extends ReadArgs, R>(read: (...args: A) => Promise<R>, state: WorkerGate): (...args: A) => Promise<R> {
  return async (...args: A) => {
    state.calls.push({ deadlineMs: args[2]?.deadlineMs, chunkRows: args[2]?.chunkRows })
    const held = state.held
    if (!held && state.fail) throw state.fail
    const rows = await read(...args)
    if (Array.isArray(rows)) state.rows?.push(rows.map((r) => (Array.isArray(r) ? r.length : 0)))
    if (held) { held.taken(); await held.gate }
    if (state.fail) throw state.fail
    return rows
  }
}
