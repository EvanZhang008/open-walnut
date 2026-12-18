/**
 * A host-exec core in a process of its own, as a daemon runs it: a test kills it (SIGKILL, as a
 * crash or a forced end does) and starts the next one on the same state dir, to prove that a
 * detached run outlives the daemon that started it (src/providers/detached-run.ts).
 *
 * Usage: bun host-exec-core-proc.ts <stateDir> <taskDirRoot> <home>. One JSON request per stdin
 * line, `{id, op, req}` with op run | read | kill | list | script; one JSON answer per line,
 * `{id, ok, value}` or `{id, ok: false, error, code, data?}`. It prints `{ready: true, pid}` first.
 * HOST_EXEC_PROC_NO_PS=1: ps never answers here (a daemon that dies before it learned a run's start).
 * HOST_EXEC_PROC_PS=late: ps has no answer the first time it is asked of a pid, and answers after.
 * HOST_EXEC_PROC_OTHERS_GONE=1: this process takes every pid but its own for gone, as a process
 * manager in another pid namespace on the same folder would.
 * HOST_EXEC_PROC_DIE_AT=<point>[:<n>]: this process kills itself (SIGKILL, as a crash) the n-th
 * time (1 when not given) it reaches that point. A point inside a write is the moment that write
 * leaves the least on disk, whichever way the write is made (where the file stands: after its
 * truncate; through a temp file: before its rename). The points:
 *   meta-write        a write of a detached script's meta.json (n counts them as they come)
 *   meta-rewrite      a write of the meta.json of a run folder in its place that carries the
 *                     wrapper's start time (after the script was started)
 *   result-write      the write of a detached script's result.json
 *   start             a detached script's start, before the run's folder is in its place
 *   pid-written       a detached script's folder is in its place, naming its wrapper's pid, and
 *                     the wrapper is not told to go yet
 *   registry-write    the write of a detached run's registry entry (<stateDir>/detached/*.run)
 *   start-line-after  a host_exec run's start line is in the audit (nothing is spawned yet)
 *   spawned-before    a detached host_exec run's wrapper is spawned, and its `spawned` line (its
 *                     pid) is asked of the audit and not appended
 *   spawned-after     the run is on record (that line, or its registry entry) and the word is
 *                     asked of its wrapper's pipe, and not written: it is not told to go
 *   end-line-before   a host_exec run's end line is asked of the audit, and not appended
 *   end-line-after    a host_exec run's end line is in the audit
 *   end-line-answered a host_exec run's end line is asked of the audit and never appended: this
 *                     process says so (`{held: <jobId>}` on stdout) and goes on answering, so its
 *                     test reads what it says of that run while the line is not in the audit,
 *                     and kills it
 *   stop-line-before  a detached run's `stopping` line is asked of the audit, and not appended
 * HOST_EXEC_PROC_FAULT=<fault>:<scriptId>: a write this process does not die of, and goes on from:
 *   pid-write-fails   every write of that detached script's meta.json that carries its wrapper's
 *                     pid fails (ENOSPC)
 *   pid-write-hangs   every such write never comes back
 * and, with a host_exec job id in place of the script's:
 *   record-hangs      that detached run's `spawned` line fails (ENOSPC) and the write of its
 *                     registry entry never comes back: its wrapper waits at its gate while this
 *                     process lives (the audit goes on taking lines)
 * HOST_EXEC_PROC_RECORDS=line-first | entry-first: which of a detached host_exec run's two records
 * of its pid is made first (left to the machine when not given). `line-first`: the write of its
 * registry entry waits until its `spawned` line was asked of the audit, so at spawned-before
 * neither is on disk. `entry-first`: its `spawned` line waits until its entry is on disk and its
 * wrapper was told to go on that alone, so at spawned-before the run is going with no pid in the
 * audit.
 * HOST_EXEC_PROC_CLOCK_STEP=<ms>:<point>[:<n>]: the wall clock is stepped forward by <ms> when this
 * process reaches that point (one of the points above) the n-th time: its `now` jumps, and ps
 * names every process's start <ms> later from then on, as Linux does (a start is counted from a
 * boot time read off the wall clock). HOST_EXEC_PROC_CLOCK_OFFSET=<ms>: stepped so from its start
 * (the process manager that comes after the step).
 * HOST_EXEC_PROC_SPAWN_LOG=<file>: one JSON line per detached wrapper this process starts,
 * `{pid, exitFile}`, written as it is started: a test finds a run's wrapper by it after this
 * process is gone.
 * HOST_EXEC_PROC_WRITE_WAIT_MS=<ms>: how long an answer waits here for the write it waits for (a
 * run's end line, a detached script's record), in place of the 10 s a process manager waits.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { createHostExec } from '../../src/providers/host-exec-core.js'
import { processStart } from '../../src/providers/detached-registry.js'
import { ownGroups } from './own-process-group.js'

const [stateDir, taskDirRoot, home] = process.argv.slice(2)
// Every run this process starts or adopts names a file under one of these on its wrapper's command line.
const groups = ownGroups(path.dirname(stateDir!))

const [dieAt, dieNth] = (process.env.HOST_EXEC_PROC_DIE_AT ?? '').split(':')
const [fault, faultId] = (process.env.HOST_EXEC_PROC_FAULT ?? '').split(':')
const [stepMs, stepAt, stepNth] = (process.env.HOST_EXEC_PROC_CLOCK_STEP ?? '').split(':')
/** How far this process's wall clock is ahead of the machine's. */
let clockOffset = Number(process.env.HOST_EXEC_PROC_CLOCK_OFFSET) || 0
const records = process.env.HOST_EXEC_PROC_RECORDS
if (dieAt || fault || stepAt || records) {
  const die = (): Promise<never> => { process.kill(process.pid, 'SIGKILL'); return new Promise<never>(() => {}) }
  let left = Math.max(1, Number(dieNth) || 1)
  let stepLeft = Math.max(1, Number(stepNth) || 1)
  /**
   * Whether this is the time to die: the point asked for, reached for the n-th time. The clock's
   * step is taken here too, when this is its point.
   */
  const reached = (point: string, here: boolean): boolean => {
    if (!here) return false
    if (point === stepAt && --stepLeft === 0) clockOffset += Number(stepMs) || 0
    return point === dieAt && --left === 0
  }
  const scripts = path.join(stateDir!, 'host-script') + path.sep
  const RUN_FOLDER = /^hs-[A-Za-z0-9_-]+$/
  /** Whether a file holds a meta.json with its wrapper's pid. */
  const hasPid = (file: unknown): boolean => {
    try { return typeof (JSON.parse(fs.readFileSync(file as string, 'utf8')) as { pid?: unknown }).pid === 'number' } catch { return false }
  }
  /** Whether a rename puts a meta.json with a pid where the script the fault names reads it (its folder, in place or still under its temp name). */
  const faulted = (from: unknown, to: unknown): boolean => {
    if (!fault || fault === 'record-hangs' || typeof to !== 'string' || !to.startsWith(scripts) || path.basename(to) !== 'meta.json') return false
    const folder = path.basename(path.dirname(to))
    return (folder === faultId || folder.startsWith(`${faultId}.`)) && hasPid(from)
  }
  const registry = path.join(stateDir!, 'detached') + path.sep
  const audit = path.join(stateDir!, 'host-exec-audit.jsonl')
  const name = (p: unknown): string => (typeof p === 'string' && p.startsWith(scripts) ? path.basename(p) : '')
  /** A run's folder in its place: directly in the scripts folder, named as a run is. */
  const runFolder = (p: unknown): boolean => typeof p === 'string' && path.dirname(p) + path.sep === scripts && RUN_FOLDER.test(path.basename(p))
  /** A file of a run folder that is in its place. */
  const inPlace = (p: unknown): boolean => typeof p === 'string' && runFolder(path.dirname(p))
  const entry = (p: unknown): boolean => typeof p === 'string' && p.startsWith(registry) && p.endsWith('.run')
  const startTime = (text: unknown): boolean => String(text).includes('"lstart"')
  const eventOf = (file: unknown, text: unknown): string | null => {
    if (file !== audit) return null
    try { return String((JSON.parse(String(text)) as { event?: unknown }).event) } catch { return null }
  }
  /** A moment of one detached run others wait for (HOST_EXEC_PROC_RECORDS): settled once it came. */
  const moment = () => {
    const by = new Map<string, { came: Promise<void>; tell: () => void }>()
    const of = (id: string) => {
      let m = by.get(id)
      if (!m) { let tell: () => void = () => {}; const came = new Promise<void>((r) => { tell = r }); m = { came, tell }; by.set(id, m) }
      return m
    }
    return { came: (id: string) => of(id).came, tell: (id: string) => of(id).tell() }
  }
  const lineAsked = moment()
  const entryWritten = moment()
  const runOfEntry = (p: unknown): string | null => (typeof p === 'string' && p.startsWith(`${registry}host-exec-`) && p.endsWith('.run') ? path.basename(p).slice('host-exec-'.length, -'.run'.length) : null)
  // The word was written on a wrapper's pipe (any run's: a test that orders the records starts one).
  let tellWordSaid: () => void = () => {}
  const wordSaid = new Promise<void>((r) => { tellWordSaid = r })
  // The modules' own functions, replaced for this process: the core calls them through these objects.
  type Handle = { write: (...a: unknown[]) => Promise<unknown> }
  type Io = { writeFile: (...a: unknown[]) => Promise<void>; rename: (...a: unknown[]) => Promise<void>; appendFile: (...a: unknown[]) => Promise<void>; open: (...a: unknown[]) => Promise<Handle> }
  for (const io of new Set([fs.promises as unknown as Io, fsp as unknown as Io])) {
    const writeFile = io.writeFile.bind(io)
    const rename = io.rename.bind(io)
    const appendFile = io.appendFile.bind(io)
    const open = io.open.bind(io)
    io.open = async (file, flags, mode) => {
      const handle = await open(file, flags, mode)
      // The writing end of a detached run's gate (detached-run.ts openGate): the word goes on it.
      if (typeof file === 'string' && file.startsWith(registry) && path.basename(file).startsWith('gate.') && flags === fs.constants.O_RDWR) {
        const write = handle.write.bind(handle)
        handle.write = async (...a) => {
          // On record, and about to be told: the process dies with the word unsaid.
          if (reached('spawned-after', true)) await die()
          const written = await write(...a)
          tellWordSaid()
          return written
        }
      }
      return handle
    }
    io.writeFile = async (file, data, opts) => {
      // A file written where it stands: a writeFile truncates it first, and the process dies there.
      const meta = name(file) === 'meta.json'
      if (reached('meta-write', meta) || reached('meta-rewrite', meta && inPlace(file) && startTime(data)) || reached('result-write', name(file) === 'result.json')) { fs.writeFileSync(file as string, ''); await die() }
      // The run's folder is made and nothing is in it yet.
      if (reached('start', name(file) === 'script')) await die()
      return writeFile(file, data, opts)
    }
    io.rename = async (from, to) => {
      // A file written through a temp file: the temp is whole, and the process dies before its rename.
      const meta = name(to) === 'meta.json'
      if (reached('meta-write', meta) || reached('meta-rewrite', meta && inPlace(to) && startTime(fs.readFileSync(from as string, 'utf8'))) || reached('result-write', name(to) === 'result.json') || reached('registry-write', entry(to))) await die()
      // The run's folder is whole under its temp name, and the process dies before it is put in place.
      if (reached('start', runFolder(to))) await die()
      if (fault === 'record-hangs' && to === path.join(registry, `host-exec-${faultId}.run`)) return new Promise<void>(() => {})
      const run = runOfEntry(to)
      if (run !== null && records === 'line-first') await lineAsked.came(run)
      if (faulted(from, to)) {
        if (fault === 'pid-write-hangs') return new Promise<void>(() => {})
        throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' })
      }
      // Where the pid comes to be in a run folder in its place: the folder put there whole, or
      // (a process manager that makes the folder first) its meta.json written into it.
      const placed = runFolder(to) || (meta && inPlace(to) && hasPid(from))
      await rename(from, to)
      if (run !== null) entryWritten.tell(run)
      // The pid is in place; the process dies before the turn that tells the wrapper to go.
      if (reached('pid-written', placed)) await die()
    }
    io.appendFile = async (file, data, opts) => {
      const event = eventOf(file, data)
      if (reached('end-line-answered', event === 'end')) {
        write({ held: String((JSON.parse(String(data)) as { jobId?: unknown }).jobId) })
        return new Promise<void>(() => {})
      }
      if (event === 'spawned') {
        const run = String((JSON.parse(String(data)) as { jobId?: unknown }).jobId)
        lineAsked.tell(run)
        // Its entry is on disk and its wrapper told on that alone before this line is looked at again.
        if (records === 'entry-first') { await entryWritten.came(run); await wordSaid }
      }
      if (reached('end-line-before', event === 'end') || reached('stop-line-before', event === 'stopping') || reached('spawned-before', event === 'spawned')) await die()
      if (fault === 'record-hangs' && event === 'spawned' && (JSON.parse(String(data)) as { jobId?: unknown }).jobId === faultId) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
      await appendFile(file, data, opts)
      if (reached('end-line-after', event === 'end') || reached('start-line-after', event === 'start')) await die()
    }
  }
}

/** ps's start of a process (`Thu Dec 17 10:00:00 2026`, UTC), `ms` later: what ps names once the wall clock was stepped by that. */
function stepped(lstart: string | null, ms: number): string | null {
  if (lstart === null || !ms) return lstart
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const m = /^\w{3} (\w{3}) +(\d+) (\d+):(\d+):(\d+) (\d{4})$/.exec(lstart.trim())
  const month = m ? MONTHS.indexOf(m[1]!) : -1
  if (!m || month < 0) return `${lstart} (+${ms} ms)`
  const d = new Date(Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) + ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, ' ')} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${d.getUTCFullYear()}`
}
const psAsked = new Set<number>()

const spawnLog = process.env.HOST_EXEC_PROC_SPAWN_LOG
const core = createHostExec({
  spawn: (cmd, args, opts) => {
    const child = groups.spawn(cmd, args, opts)
    // A detached wrapper: `/bin/sh -c <text> walnut-detached <exit file> ...` (detached-run.ts wrapperArgv).
    if (spawnLog && args[2] === 'walnut-detached' && typeof child.pid === 'number') fs.appendFileSync(spawnLog, JSON.stringify({ pid: child.pid, exitFile: args[3] }) + '\n')
    return child
  },
  // The pid is the code under test's own choice, in a state dir that is the test's own.
  killGroup: (pid, signal) => groups.killGroup(pid, signal),
  shell: '/bin/sh', home: home!, taskDirRoot: taskDirRoot!, stateDir: stateDir!,
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home! }, promptProbe: null,
  now: () => Date.now() + clockOffset,
  processStart: async (pid) => {
    if (process.env.HOST_EXEC_PROC_NO_PS === '1') return null
    if (process.env.HOST_EXEC_PROC_PS === 'late' && !psAsked.has(pid)) { psAsked.add(pid); return null }
    return stepped(await processStart(pid), clockOffset)
  },
  ...(process.env.HOST_EXEC_PROC_OTHERS_GONE === '1' ? { pidAlive: (pid: number) => pid === process.pid } : {}),
  // A held end line is never the run's end here, however long the test takes to read the run.
  ...(dieAt === 'end-line-answered' ? { endLineWaitMs: 10 * 60_000 } : process.env.HOST_EXEC_PROC_WRITE_WAIT_MS ? { endLineWaitMs: Number(process.env.HOST_EXEC_PROC_WRITE_WAIT_MS), recordWaitMs: Number(process.env.HOST_EXEC_PROC_WRITE_WAIT_MS) } : {}),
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
    // With its `data`, as a process manager's answer carries it beside the code (daemon-host-transfer.ts transferAnswer).
    (err: Error & { code?: string; data?: Record<string, unknown> }) => write({ id: msg.id, ok: false, error: err.message, code: err.code, ...(err.data ? { data: err.data } : {}) }),
  )
})
write({ ready: true, pid: process.pid })
