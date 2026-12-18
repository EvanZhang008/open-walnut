/**
 * The test's side of tests/helpers/host-exec-core-proc.ts: starts that process (a host-exec core as
 * a process manager runs it), asks it one op at a time, and kills it as a crash would.
 */
import fs from 'node:fs'
import readline from 'node:readline'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { commandLineOf } from './own-process-group.js'

const PROC = fileURLToPath(new URL('./host-exec-core-proc.ts', import.meta.url))

export interface CoreProc {
  pid: number
  /** The process itself: the test's cleanup kills what is still there (only this one, by its handle). */
  proc: ChildProcess
  /** Its answer, or the error it threw: with its `code`, and its `data` when it carried one. */
  ask<T = Record<string, unknown>>(op: string, req?: unknown): Promise<T>
  /** SIGKILL, and its exit. */
  kill(): Promise<void>
  /** Settled once the process is gone, whoever ended it (HOST_EXEC_PROC_DIE_AT: itself). */
  exited: Promise<void>
  /** HOST_EXEC_PROC_DIE_AT=end-line-answered: the run whose end line the process holds back, once it said so. */
  held: Promise<string>
}

/** Starts one on `stateDir`; resolves once it said it is ready. An ask it never answered rejects when it is gone. */
export async function startCoreProc(o: { stateDir: string; taskDirRoot: string; home: string; env: NodeJS.ProcessEnv }): Promise<CoreProc> {
  const p = spawn(process.execPath, [PROC, o.stateDir, o.taskDirRoot, o.home], { stdio: ['pipe', 'pipe', 'inherit'], env: o.env })
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let ready: () => void = () => {}
  const up = new Promise<void>((r) => { ready = r })
  const exited = new Promise<void>((r) => p.once('exit', () => r()))
  let holds: (jobId: string) => void = () => {}
  const held = new Promise<string>((r) => { holds = r })
  // A request written as the process dies (EPIPE): the ask is rejected by the exit below, not thrown from here.
  p.stdin!.on('error', () => {})
  void exited.then(() => {
    for (const w of waiting.values()) w.reject(new Error('the process manager process is gone'))
    waiting.clear()
    // One that died before it was ready: the caller's wait ends, and its first ask says why.
    ready()
  })
  readline.createInterface({ input: p.stdout! }).on('line', (line) => {
    const m = JSON.parse(line) as { id?: number; ready?: boolean; held?: string; ok: boolean; value?: unknown; error?: string; code?: string; data?: Record<string, unknown> }
    if (m.ready) return ready()
    if (typeof m.held === 'string') return holds(m.held)
    const w = waiting.get(m.id!)
    if (!w) return
    waiting.delete(m.id!)
    if (m.ok) w.resolve(m.value)
    else w.reject(Object.assign(new Error(m.error), m.code ? { code: m.code } : {}, m.data ? { data: m.data } : {}))
  })
  await up
  let n = 0
  return {
    pid: p.pid!,
    proc: p,
    exited,
    held,
    ask: <T = Record<string, unknown>>(op: string, req: unknown = {}): Promise<T> => new Promise<T>((resolve, reject) => {
      if (p.exitCode !== null || p.signalCode !== null) return reject(new Error('the process manager process is gone'))
      const id = ++n
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject })
      p.stdin!.write(JSON.stringify({ id, op, req }) + '\n')
    }),
    kill: async () => { p.kill('SIGKILL'); await exited },
  }
}

/** The detached wrappers a helper process started, as it wrote them down (HOST_EXEC_PROC_SPAWN_LOG): each one's pid and its run's exit file. */
export function wrappersIn(spawnLog: string): Array<{ pid: number; exitFile: string }> {
  try { return fs.readFileSync(spawnLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { pid: number; exitFile: string }) } catch { return [] }
}

/**
 * Whether a wrapper still runs: a process has its pid and its command line names the run's exit
 * file. Never the pid alone: a pid is used again, and a run's exit file is its own. One that ended
 * and was not reaped yet has no command line, and does not run.
 */
export function wrapperRuns(w: { pid: number; exitFile: string }): boolean {
  return commandLineOf(w.pid).includes(w.exitFile)
}

/** An ask that failed because the process manager process was gone. */
export const PROC_GONE = /the process manager process is gone/

/**
 * One `exec.*` command as a server's link to that host gets it answered, with `d` as the process
 * manager there: its answer in an ok frame, and an error it threw as the daemon frames it, its
 * code and its data beside the words (src/providers/daemon-host-transfer.ts transferAnswer,
 * daemon-standalone.ts errorFrame). A process manager that is gone is a link that dropped.
 */
export async function execFrame(d: CoreProc, cmd: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    return { ok: true, ...(await d.ask<Record<string, unknown>>(cmd.slice('exec.'.length), params)) }
  } catch (err) {
    const e = err as Error & { code?: unknown; data?: Record<string, unknown> }
    if (PROC_GONE.test(e.message)) throw new Error('socket closed')
    return { ...(e.data ?? {}), code: typeof e.code === 'string' ? e.code : 'failed', ok: false, error: `${cmd} failed: ${e.message}` }
  }
}
