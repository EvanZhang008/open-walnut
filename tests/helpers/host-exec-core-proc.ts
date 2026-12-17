/**
 * A host-exec core in a process of its own, as a daemon runs it: a test kills it (SIGKILL, as a
 * crash or a forced end does) and starts the next one on the same state dir, to prove that a
 * detached run outlives the daemon that started it (src/providers/detached-run.ts).
 *
 * Usage: bun host-exec-core-proc.ts <stateDir> <taskDirRoot> <home>. One JSON request per stdin
 * line, `{id, op, req}` with op run | read | kill | list | script; one JSON answer per line,
 * `{id, ok, value}` or `{id, ok: false, error, code}`. It prints `{ready: true, pid}` first.
 * HOST_EXEC_PROC_NO_PS=1: ps never answers here (a daemon that dies before it learned a run's start).
 * HOST_EXEC_PROC_DIE_AT=<point>[:<n>]: this process kills itself (SIGKILL, as a crash) the n-th
 * time (1 when not given) it reaches that point. A point inside a write is the moment that write
 * leaves the least on disk, whichever way the write is made (where the file stands: after its
 * truncate; through a temp file: before its rename). The points:
 *   meta-write        a write of a detached script's meta.json (its first, with the wrapper's pid,
 *                     with the child's start time: n counts them as they come)
 *   meta-rewrite      the write of meta.json that carries the child's start time (after the spawn)
 *   result-write      the write of a detached script's result.json
 *   start             a detached script's start, before the run's folder holds its script and meta.json
 *   registry-write    the write of a detached run's registry entry (<stateDir>/detached/*.run)
 *   start-line-after  a host_exec run's start line is in the audit (nothing is spawned yet)
 *   end-line-before   a host_exec run's end line is asked of the audit, and not appended
 *   end-line-after    a host_exec run's end line is in the audit
 *   end-line-answered a host_exec run's end line is asked of the audit and never appended: this
 *                     process says so (`{held: <jobId>}` on stdout) and goes on answering, so its
 *                     test reads what it says of that run while the line is not in the audit,
 *                     and kills it
 *   stop-line-before  a detached run's `stopping` line is asked of the audit, and not appended
 *   pid-written       a detached script's meta.json with its wrapper's pid is in place, and the
 *                     wrapper is not told to go yet
 * HOST_EXEC_PROC_FAULT=<fault>:<scriptId>: a write this process does not die of, and goes on from:
 *   pid-write-fails   every write of that detached script's meta.json that carries its wrapper's
 *                     pid fails (ENOSPC)
 *   pid-write-hangs   every such write never comes back
 * HOST_EXEC_PROC_SPAWN_LOG=<file>: one JSON line per detached wrapper this process starts,
 * `{pid, exitFile}`, written as it is started: a test finds a run's wrapper by it after this
 * process is gone.
 * HOST_EXEC_PROC_WRITE_WAIT_MS=<ms>: how long an answer waits here for the write it waits for (a
 * run's end line, a detached script's pid), in place of the 10 s a process manager waits.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { createHostExec } from '../../src/providers/host-exec-core.js'

const [stateDir, taskDirRoot, home] = process.argv.slice(2)

const [dieAt, dieNth] = (process.env.HOST_EXEC_PROC_DIE_AT ?? '').split(':')
const [fault, faultId] = (process.env.HOST_EXEC_PROC_FAULT ?? '').split(':')
if (dieAt || fault) {
  const die = (): Promise<never> => { process.kill(process.pid, 'SIGKILL'); return new Promise<never>(() => {}) }
  let left = Math.max(1, Number(dieNth) || 1)
  /** Whether this is the time to die: the point asked for, reached for the n-th time. */
  const reached = (point: string, here: boolean): boolean => point === dieAt && here && --left === 0
  const scripts = path.join(stateDir!, 'host-script') + path.sep
  /** Whether a file holds a meta.json with its wrapper's pid; `first`: and no start time yet (the write the wrapper waits for). */
  const hasPid = (file: unknown, first = false): boolean => {
    try {
      const m = JSON.parse(fs.readFileSync(file as string, 'utf8')) as { pid?: unknown; lstart?: unknown }
      return typeof m.pid === 'number' && (!first || m.lstart === undefined)
    } catch { return false }
  }
  /** Whether a rename puts a meta.json with a pid in place for the script the fault names. */
  const faulted = (from: unknown, to: unknown): boolean => !!fault && to === path.join(scripts, faultId ?? '', 'meta.json') && hasPid(from)
  const registry = path.join(stateDir!, 'detached') + path.sep
  const audit = path.join(stateDir!, 'host-exec-audit.jsonl')
  const name = (p: unknown): string => (typeof p === 'string' && p.startsWith(scripts) ? path.basename(p) : '')
  const entry = (p: unknown): boolean => typeof p === 'string' && p.startsWith(registry) && p.endsWith('.run')
  const startTime = (text: unknown): boolean => String(text).includes('"lstart"')
  const eventOf = (file: unknown, text: unknown): string | null => {
    if (file !== audit) return null
    try { return String((JSON.parse(String(text)) as { event?: unknown }).event) } catch { return null }
  }
  // The modules' own functions, replaced for this process: the core calls them through these objects.
  type Io = { writeFile: (...a: unknown[]) => Promise<void>; rename: (...a: unknown[]) => Promise<void>; appendFile: (...a: unknown[]) => Promise<void> }
  for (const io of new Set([fs.promises as unknown as Io, fsp as unknown as Io])) {
    const writeFile = io.writeFile.bind(io)
    const rename = io.rename.bind(io)
    const appendFile = io.appendFile.bind(io)
    io.writeFile = async (file, data, opts) => {
      // A file written where it stands: a writeFile truncates it first, and the process dies there.
      const meta = name(file) === 'meta.json'
      if (reached('meta-write', meta) || reached('meta-rewrite', meta && startTime(data)) || reached('result-write', name(file) === 'result.json')) { fs.writeFileSync(file as string, ''); await die() }
      // The run's folder is made and nothing is in it yet.
      if (reached('start', name(file) === 'script')) await die()
      return writeFile(file, data, opts)
    }
    io.rename = async (from, to) => {
      // A file written through a temp file: the temp is whole, and the process dies before its rename.
      const meta = name(to) === 'meta.json'
      if (reached('meta-write', meta) || reached('meta-rewrite', dieAt === 'meta-rewrite' && meta && startTime(fs.readFileSync(from as string, 'utf8'))) || reached('result-write', name(to) === 'result.json') || reached('registry-write', entry(to))) await die()
      // The run's folder is whole under its temp name, and the process dies before it is put in place.
      if (reached('start', /^hs-[A-Za-z0-9_-]+$/.test(name(to)))) await die()
      if (faulted(from, to)) {
        if (fault === 'pid-write-hangs') return new Promise<void>(() => {})
        throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' })
      }
      const pidWrite = dieAt === 'pid-written' && meta && hasPid(from, true)
      await rename(from, to)
      // The pid is in place; the process dies before the turn that tells the wrapper to go.
      if (reached('pid-written', pidWrite)) await die()
    }
    io.appendFile = async (file, data, opts) => {
      const event = eventOf(file, data)
      if (reached('end-line-answered', event === 'end')) {
        write({ held: String((JSON.parse(String(data)) as { jobId?: unknown }).jobId) })
        return new Promise<void>(() => {})
      }
      if (reached('end-line-before', event === 'end') || reached('stop-line-before', event === 'stopping')) await die()
      await appendFile(file, data, opts)
      if (reached('end-line-after', event === 'end') || reached('start-line-after', event === 'start')) await die()
    }
  }
}

const spawnLog = process.env.HOST_EXEC_PROC_SPAWN_LOG
const core = createHostExec({
  spawn: (cmd, args, opts) => {
    const child = spawn(cmd, args, opts)
    // A detached wrapper: `/bin/sh -c <text> walnut-detached <exit file> ...` (detached-run.ts wrapperArgv).
    if (spawnLog && args[2] === 'walnut-detached' && typeof child.pid === 'number') fs.appendFileSync(spawnLog, JSON.stringify({ pid: child.pid, exitFile: args[3] }) + '\n')
    return child
  },
  killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
  shell: '/bin/sh', home: home!, taskDirRoot: taskDirRoot!, stateDir: stateDir!,
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home! }, promptProbe: null,
  ...(process.env.HOST_EXEC_PROC_NO_PS === '1' ? { processStart: async () => null } : {}),
  // A held end line is never the run's end here, however long the test takes to read the run.
  ...(dieAt === 'end-line-answered' ? { endLineWaitMs: 10 * 60_000 } : process.env.HOST_EXEC_PROC_WRITE_WAIT_MS ? { endLineWaitMs: Number(process.env.HOST_EXEC_PROC_WRITE_WAIT_MS) } : {}),
})
function write(o: unknown): void { process.stdout.write(JSON.stringify(o) + '\n') }
const ops: Record<string, (req: never) => Promise<unknown>> = {
  run: core.run as never, read: core.read as never, kill: core.kill as never, list: core.list as never, script: core.script as never,
  counts: (async () => ({ running: core.running(), holding: core.holding(), detached: core.detachedRunning(), scripts: core.scripts(), detachedScripts: core.detachedScripts() })) as never,
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg: { id: number; op: string; req: unknown }
  try { msg = JSON.parse(line) } catch { return }
  const op = ops[msg.op]
  if (!op) return write({ id: msg.id, ok: false, error: `unknown op ${msg.op}` })
  op(msg.req as never).then(
    (value) => write({ id: msg.id, ok: true, value }),
    (err: Error & { code?: string }) => write({ id: msg.id, ok: false, error: err.message, code: err.code }),
  )
})
write({ ready: true, pid: process.pid })
