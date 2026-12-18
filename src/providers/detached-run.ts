/**
 * A command that outlives the daemon that started it (host_exec `detach`, plugin scripts
 * `detach`): its output goes straight to files, never through a pipe to the daemon, and one
 * small `/bin/sh` wrapper that ends with it writes the command's exit status to a file. A daemon
 * that starts after a restart (an update, a crash) finds the run on disk and follows it to its end
 * as the first one would have (host-exec-core.ts adopt).
 *
 * The daemon starts the wrapper as a process group leader (spawn `detached`), so the run's group is
 * the wrapper's pid, as it was the shell's before. The wrapper runs the command in the foreground
 * with a TERM trap of its own: a stop that sends SIGTERM to the whole group ends the command (whose
 * TERM is the default again: a trap with a handler is not inherited), while the wrapper waits for it
 * and then writes its status (`$?`: the exit code, 128+N for signal N) to `<id>.exit`, whole (a temp
 * file renamed). Only SIGKILL ends the wrapper too: then no status is written, and the run's end is
 * that kill. No job control is used, so the command sees what a plain `sh -c` child sees (Debian's
 * dash has none without a terminal; 2026-11-21 check: `set -m` gave no group of its own there).
 *
 * The wrapper starts the command only once it is told to (GATE): the process manager that started
 * it says the word when the run is on record, so no command ever runs that the next process
 * manager could not find again.
 *
 * Bundled into host-exec-core (the binary daemon and the host-exec-core.cjs sidecar).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { tempBeside } from './detached-registry.js'

const WRAPPER = [
  'x=$1; shift',
  // Its own words (a shell's "Terminated" for a child a signal ended) go nowhere; the command's
  // stderr is the run's. The child puts it back itself, then becomes the command (exec): a
  // redirection on the wrapper's own line would still hold while it waits, and dash prints there.
  // fd 9, not 3: a plugin script's text comes on fd 3 (host-exec-script.ts).
  'exec 9>&2 2>/dev/null',
  'trap : TERM',
  '/bin/sh -c \'exec 2>&9 9>&-; exec "$@"\' walnut-detached "$@"',
  's=$?',
  'printf \'%s\\n\' "$s" > "$x.t" && mv -f "$x.t" "$x"',
].join('\n')

/**
 * The status a wrapper ends with when it was not told to go (GATE). It ran no command then, and it
 * is no status of its own after a run (0, or the one its last write gave), so the process manager
 * that started it reads it as "nothing ran" (detachedChild `refused`).
 */
export const GATE_REFUSED = 125

/**
 * In front of every wrapper: it waits for one line, `go`, on its stdin, a pipe the process manager
 * that started it holds, and starts the command only then. That process manager says the word once
 * the run is on record (its pid, where the next process manager finds it: host-script-detached.ts
 * release, host-exec-core.ts start). When it lets go of the pipe without the word (it could not
 * record the run), or is killed, the wrapper reads the pipe's end and ends there with GATE_REFUSED:
 * no command, no exit file, nothing ran. So does one started with no pipe at all (/dev/null reads
 * as its end): a start that forgets the gate runs nothing. Past the word its stdin is /dev/null,
 * as it always was, so the login profile and the command see what they always did, and the word's
 * variable (a name no command has) is gone. POSIX sh only: /bin/sh is dash on some hosts, bash
 * 3.2 on a Mac.
 *
 * A wrapper that ends there says so first, in a file beside its exit file (REFUSED_SUFFIX) that
 * holds its own pid: the process manager that started it may be gone, and the next one then reads
 * "never started" (refusedAt), not a run killed partway. In a subshell, its errors unheard and
 * its failure ignored: a script's folder may not be in its place yet, and the wrapper ends with
 * GATE_REFUSED whatever became of that write (also under an errexit an environment brought in).
 * Not its status in the exit file: a command can end with 125 too.
 */
export const REFUSED_SUFFIX = '.refused'
/**
 * Why a run whose wrapper said so never started, as its answer tells it (a host_exec run's end
 * line, a script's result): the process manager that started it was gone before the word.
 */
export const NEVER_TOLD = 'the process manager that started it ended before it told its wrapper to go'
const GATE = [
  `IFS= read -r walnut_detached_gate && [ "$walnut_detached_gate" = go ] || { (printf '%s\\n' "$$" > "$1${REFUSED_SUFFIX}") 2>/dev/null || :; exit ${GATE_REFUSED}; }`,
  'unset walnut_detached_gate',
  'exec </dev/null',
].join('\n')
const GATED_WRAPPER = `${GATE}\n${WRAPPER}`

/** The marker a wrapper's command line carries (ps shows it), after `-c <script>`. */
export const WRAPPER_NAME = 'walnut-detached'

/** Where a run's exit status is written: beside its log (`<log>.exit`). */
export function exitFileOf(logFile: string): string {
  return `${logFile.replace(/\.log$/, '')}.exit`
}

/**
 * The wrapper's command line: `/bin/sh -c <script> walnut-detached <exit file> <cmd> <args...>`.
 * Its stdin must be a pipe its starter holds (GATE): the command starts once `go` came on it.
 */
export function wrapperArgv(cmd: string, args: string[], exitFile: string): { cmd: string; args: string[] } {
  return { cmd: '/bin/sh', args: ['-c', GATED_WRAPPER, WRAPPER_NAME, exitFile, cmd, ...args] }
}

/**
 * The starter's end of a wrapper's gate when the wrapper is started on descriptors alone (a
 * host_exec run, started off the event loop: daemon-child-spawn.ts takes no pipe for that). A
 * named pipe made for this one wrapper and unlinked once both ends are open: `stdin` is its
 * reading end, the wrapper's stdin; this process holds the only writing end, so the wrapper reads
 * the pipe's end when this process lets go of it or is gone, as with a pipe spawn makes.
 */
export interface Gate {
  /** The wrapper's stdin (a descriptor of this process until `handedOver`). */
  readonly stdin: number
  /** The wrapper holds its own copy (or never started): this process closes its copy of the reading end. */
  handedOver(): void
  /** Says the word and lets go of the pipe. Rejects when the word could not be written: the pipe is let go of all the same. */
  tell(): Promise<void>
  /** Lets go of the pipe without the word: the wrapper reads its end and ends, having run nothing. */
  refuse(): void
}

/** Opens a gate on a pipe made at `file` by `makeFifo` (detached-registry.ts); the name is gone when this returns. */
export async function openGate(file: string, makeFifo: (file: string) => Promise<void>): Promise<Gate> {
  await makeFifo(file)
  let held: fs.promises.FileHandle | null = null
  let reader: fs.promises.FileHandle | null = null
  try {
    // Read-write: the open never waits for a reader, and the pipe has a writer for as long as this
    // process holds it. This side never reads from it.
    held = await fs.promises.open(file, fs.constants.O_RDWR)
    // The wrapper's end, read-only: once this process let go of `held`, the pipe has no writer.
    reader = await fs.promises.open(file, fs.constants.O_RDONLY)
  } catch (err) {
    await held?.close().catch(() => {})
    throw err
  } finally {
    await fs.promises.unlink(file).catch(() => {})
  }
  const writer = held
  const wrapperEnd = reader
  let released = false
  const letGo = (): Promise<void> => { if (released) return Promise.resolve(); released = true; return writer.close().catch(() => {}) }
  let handed = false
  return {
    stdin: wrapperEnd.fd,
    handedOver: () => { if (!handed) { handed = true; void wrapperEnd.close().catch(() => {}) } },
    tell: async () => {
      if (released) throw new Error('the gate was let go of before the word')
      // No position: a pipe takes a plain write only.
      try { await writer.write('go\n', null, 'utf8') } finally { await letGo() }
    },
    refuse: () => { void letGo() },
  }
}

/**
 * The gates of one process manager's starts, made in `dir` (pipes under temp names, each gone at
 * once: detached-registry.ts removeStaleTemps clears one a killed process left). One is made ahead
 * after the first start, so a start does not wait for the helper that makes the pipe.
 */
export function createGates(dir: string, makeFifo: (file: string) => Promise<void>) {
  let spare: Promise<Gate> | null = null
  let closed = false
  const make = async (): Promise<Gate> => {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
    return openGate(tempBeside(path.join(dir, 'gate')), makeFifo)
  }
  const drop = (g: Gate) => { g.handedOver(); g.refuse() }
  return {
    /** A gate for one wrapper. Rejects when none could be made. */
    async take(): Promise<Gate> {
      const ready = spare
      spare = null
      // One made ahead that failed is made again now.
      const gate = await (ready ? ready.catch(() => make()) : make())
      // None is made ahead once this was closed: nobody would let go of it.
      if (!spare && !closed) { spare = make(); spare.catch(() => {}) }
      return gate
    },
    /** Lets go of the one made ahead, and makes no other. */
    close(): void { closed = true; const s = spare; spare = null; void s?.then(drop, () => {}) },
  }
}

/**
 * Whether a command line (detached-registry.ts processCommandLine) is the wrapper's of the run
 * whose exit status goes to `exitFile`: the marker, then that file, as wrapperArgv puts them.
 * A pid whose start time differs from the one listed for a run is another program's, unless the
 * wall clock was stepped since it was listed: Linux counts a process's start from a boot time it
 * reads off the wall clock, so ps then names another start for the same process. The command line
 * does not move with the clock, and no other program carries a run's own exit file there.
 */
export function isWrapperLine(commandLine: string | null, exitFile: string): boolean {
  return !!commandLine && `${commandLine} `.includes(` ${WRAPPER_NAME} ${exitFile} `)
}

/** The status the wrapper wrote; null while it is not there (or not whole yet). */
const statusOf = (text: string): number | null => {
  const m = /^(\d+)\s*$/.exec(text)
  return m ? Number(m[1]) : null
}

/**
 * Whether the wrapper `pid` of the run whose exit status goes to `exitFile` said it ended at its
 * gate (GATE): it ran nothing. The pid is the one on record for the run; another wrapper's word
 * (two process managers started one id, and one of them was refused) is not this one's. With no
 * pid on record (`null`), any wrapper's word: a run is told to go only once its pid is on record.
 */
export async function refusedAt(exitFile: string, pid: number | null): Promise<boolean> {
  let said: string
  try { said = await fs.promises.readFile(`${exitFile}${REFUSED_SUFFIX}`, 'utf8') } catch { return false }
  const by = /^(\d+)\s*$/.exec(said)
  return by !== null && (pid === null || Number(by[1]) === pid)
}

/** The status the wrapper wrote, or null (none yet, or unreadable). */
export async function readExitFile(file: string): Promise<number | null> {
  try { return statusOf(await fs.promises.readFile(file, 'utf8')) } catch { return null }
}

const SIGNAL_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(os.constants.signals).map(([name, n]) => [n as number, name]),
)

/**
 * The wait status as an exit: 128+N reads as signal N only when the run was signalled (a stop, its
 * deadline, a dialog it sat at, the daemon going), as the shell that signal ended would have
 * answered; a command that itself exits 143 keeps its exit code.
 */
export function exitOf(status: number | null, signalled: boolean): { code: number | null; signal: string | null } {
  if (status === null) return { code: null, signal: null }
  if (signalled && status > 128 && SIGNAL_NAMES[status - 128]) return { code: null, signal: SIGNAL_NAMES[status - 128]! }
  return { code: status, signal: null }
}

export interface DetachedWatch {
  exitFile: string
  /** The wrapper as this daemon started it: its exit is the run's end. */
  wrapper?: ChildProcess
  /** For a run adopted after a restart: whether its wrapper still runs (its pid and start time). */
  wrapperAlive?: () => boolean
  /** For such a run: its wrapper's pid as recorded. Gone with no status, it is asked whether it ended at its gate (refusedAt). */
  wrapperPid?: number
  /** Whether the run was signalled (exitOf). */
  signalled: () => boolean
  /** The end of a wrapper gone with no status, when this daemon did not see it go (default SIGKILL); null: no signal (it was let go). */
  killedBy?: () => string | null
  /** How often an adopted run's files are looked at. */
  pollMs?: number
}

export type DetachedChild = ChildProcess & {
  stopWatching(): void
  /** Its wrapper ended at its gate (started here: GATE_REFUSED; adopted: it said so, refusedAt): set before 'exit' is told. Nothing ran. */
  refused?: true
}

/**
 * A stand-in for the command's ChildProcess, as host-exec-group.ts watchShellEnd reads one: it
 * emits 'exit' (code, signal) once the wrapper ended, then 'close' (there are no pipes to drain:
 * the output is already in its file).
 */
export function detachedChild(w: DetachedWatch): DetachedChild {
  const ee = new EventEmitter() as unknown as DetachedChild
  let done = false
  let timer: ReturnType<typeof setInterval> | null = null
  const finish = (fallback: { code: number | null; signal: string | null }, known?: number) => {
    if (done) return
    done = true
    if (timer) clearInterval(timer)
    void (known !== undefined ? Promise.resolve(known) : readExitFile(w.exitFile)).then((status) => {
      const end = status !== null ? exitOf(status, w.signalled()) : fallback
      ee.emit('exit', end.code, end.signal)
      ee.emit('close', end.code, end.signal)
    })
  }
  ee.stopWatching = () => { done = true; if (timer) clearInterval(timer) }
  if (w.wrapper) {
    const wr = w.wrapper
    wr.on('error', (err) => { if (!done) { done = true; ee.emit('error', err) } })
    wr.on('exit', (code, signal) => { if (code === GATE_REFUSED) ee.refused = true; finish({ code: null, signal: signal ?? null }) })
    // It may have ended already (a quick command): its exit was emitted before this listened.
    if (wr.exitCode !== null || wr.signalCode !== null) setImmediate(() => { if (wr.exitCode === GATE_REFUSED) ee.refused = true; finish({ code: null, signal: wr.signalCode ?? null }) })
    return ee
  }
  // One look at a time, off the event loop (an async read of a tiny file, then one kill(0)).
  let looking = false
  const look = async () => {
    if (done || looking) return
    looking = true
    try {
      const status = await readExitFile(w.exitFile)
      if (done) return
      if (status !== null) return finish({ code: null, signal: null }, status)
      if (w.wrapperAlive && !w.wrapperAlive()) {
        // Gone with no status: it ended at its gate and said so (nothing ran), or it was killed
        // (SIGKILL), unless it wrote its status between the two looks (finish reads it again).
        if (w.wrapperPid !== undefined && await refusedAt(w.exitFile, w.wrapperPid) && !done) ee.refused = true
        return finish({ code: null, signal: w.killedBy ? w.killedBy() : 'SIGKILL' })
      }
    } finally { looking = false }
  }
  timer = setInterval(() => { void look() }, w.pollMs ?? 250)
  timer.unref?.()
  setImmediate(() => { void look() })
  return ee
}

/** Removes a run's exit file (its temp file, and what a wrapper that ended at its gate left beside it) once its end is recorded elsewhere. */
export async function removeExitFile(exitFile: string): Promise<void> {
  for (const f of [exitFile, `${exitFile}.t`, `${exitFile}${REFUSED_SUFFIX}`]) {
    try { await fs.promises.unlink(f) } catch { /* gone */ }
  }
}
