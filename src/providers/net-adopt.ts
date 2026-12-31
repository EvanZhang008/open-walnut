/**
 * A walnut-net that outlives the server that started it (experiment `net_survives_restart`, capability
 * 'net-adopt-v1'), the supervisor's side (net-core.ts). Before it, every restart of the Walnut server
 * stopped walnut-net and the next one started a fresh one, which dropped every host link for about
 * 8 s (2026-12-11: 15 production restarts that day, walnut-net "stopping SIGTERM" 0.1 to 0.2 s after
 * each).
 *
 * With it on, the supervisor starts walnut-net (0.4.0, control protocol 5) detached, in a session of
 * its own, stdin closed, its log written by walnut-net into `walnut-net.log` itself, and with
 * `--lease-secs 45`: walnut-net ends by itself once no `hold` came for 45 s (awake time), so one that
 * no server takes over is never left behind. The supervisor sends `hold` every 5 s. The next server
 * finds it by its control socket and takes it over (judgeRunning) only when all of these hold:
 *
 *   - it answers `hello` on protocol 5 or later, with a lease and the SHA-256 of its binary;
 *   - `running.json` beside its config names the same pid, and that pid's start time can be read
 *     (every later signal to it is checked against that start, so a pid used again is never hit);
 *   - its binary is byte for byte the one this server would start (hashed by streaming the file).
 *
 * Anything else answering there is not taken over: one on a lease is asked to `stop` over its own
 * socket (a socket in this host's private net state dir, so it is this host's walnut-net and no
 * other process); an older one, or one with no lease (it ends with the server that started it), is
 * only waited for, never signalled. A signal goes only to the pid that answered, after its start time
 * is read again and found unchanged; never to a process group, never by name.
 *
 * Self-contained apart from net-control.ts, proc-start-time.ts and detached-registry.ts: bundled with net-core.ts into the
 * binary daemon and its net-core.cjs sidecar.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { controlInode, LEASE_PROTOCOL, netControlCall, unlinkControlSocket } from './net-control.js'
import { libprocStartTime } from './proc-start-time.js'
import { processStart } from './detached-registry.js'

/** How long walnut-net runs with no `hold` (it counts awake time only). */
export const NET_LEASE_SECS = 45
/** How often the server holds it, and looks at an adopted one. */
export const NET_HOLD_MS = 5_000
/** A hello this slow counts as no answer. */
const HELLO_MS = 3_000
/**
 * How long walnut-net must have answered nothing before it is ended as hung (after a wake its own look
 * is quicker, net-core-commands.ts: every link is dialled fresh then anyway). Ending it drops every host
 * link at once, while QUIC keeps a silent link for 30 s: before that, one that was only slow comes back
 * with its links up, and after it there is nothing left to save. 2026-12-31 20:43Z: on a Mac with no CPU
 * to give (load 370) walnut-net ran nothing for 14.5 s, two hellos went unanswered, and it was ended
 * 0.3 s after it ran again: 66 links dropped, and the next one, as starved, needed two minutes.
 */
export const NET_SILENT_END_MS = 30_000
/** The clock silence is measured by: setting the machine's time never moves it. */
export const awakeMs = (): number => performance.now()
/** How long a walnut-net that is not taken over is given to go away before a new one starts. */
const GONE_WAIT_MS = 10_000
/**
 * A walnut-net SIGKILLed this long ago that still has its pid is held in the kernel: it runs no code
 * again, so it never answers again, and a new one starts beside it (its control socket unlinked,
 * net-control.ts unlinkControlSocket). 2026-12-17 23:53Z: one SIGKILLed after a wake lived 49 s more
 * (its sockets, filtered by a content filter's flow divert, were closed only as it finally exited)
 * and every host link waited for it. A process that can exit does so within milliseconds of SIGKILL.
 */
export const STUCK_AFTER_KILL_MS = 2_000
/**
 * A walnut-net that said it restarts (a reload's `restart: true`, exit 75) and still has not exited
 * this long after is ended as any other (SIGKILL, then STUCK_AFTER_KILL_MS): its own exit closes the
 * same sockets the 2026-12-17 one was held on. Its normal exit takes up to about 3.2 s (main.rs: 100 ms,
 * then up to 3 s for its endpoint to close).
 */
export const RESTART_EXIT_MS = 5_000

/** What `hello` said (protocol 5). */
export interface NetHello {
  protocol: number
  version: string
  pid: number
  startedAt: number | null
  binarySha: string | null
  configSha: string | null
  leased: boolean
}

/** `running.json`, written by a walnut-net on a lease before its ready line, removed as it exits. */
export interface NetRunning {
  pid: number
  startedAt: number
  protocol: number
  binarySha: string | null
  control: string
}

/** A process's start time as this host reads it: `id` compared as text, `ms` when it converts. */
export interface ProcStart { id: string; ms: number | null }

/** What the supervisor reads the world through: real by default, stand-ins in tests. */
export interface AdoptIo {
  startOf: (pid: number) => Promise<ProcStart | null>
  alive: (pid: number) => boolean
  signal: (pid: number, sig: NodeJS.Signals) => void
  sha256: (file: string) => Promise<string | null>
}

export const defaultAdoptIo: AdoptIo = { startOf: processStartOf, alive: pidAlive, signal: (pid, sig) => process.kill(pid, sig), sha256: fileSha256 }

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

let bootSecs: Promise<number | null> | null = null

/**
 * The start time of `pid`. Linux: field 22 of /proc/<pid>/stat (clock ticks since boot, 100 a
 * second) with /proc/stat's btime, a file read with no child process. macOS: proc_pidinfo through
 * libproc (proc-start-time.ts), else `ps -o lstart=` (asynchronous). null: gone or unknown.
 */
export async function processStartOf(pid: number): Promise<ProcStart | null> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null
  if (process.platform === 'linux') {
    let stat: string
    try { stat = await fs.promises.readFile(`/proc/${pid}/stat`, 'utf8') } catch { return null }
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
    if (!Number.isFinite(ticks)) return null
    bootSecs ??= fs.promises.readFile('/proc/stat', 'utf8').then((s) => Number(/^btime (\d+)$/m.exec(s)?.[1]) || null, () => null)
    const boot = await bootSecs
    return { id: `ticks:${ticks}`, ms: boot ? (boot + ticks / 100) * 1000 : null }
  }
  const viaLibproc = libprocStartTime(pid)
  if (viaLibproc === null) return null
  if (typeof viaLibproc === 'string') return { id: viaLibproc, ms: lstartLocalMs(viaLibproc) }
  // ps under TZ=UTC (detached-registry.ts): the same text whatever this process's zone.
  const viaPs = await processStart(pid)
  return viaPs ? { id: viaPs, ms: lstartLocalMs(`${viaPs} UTC`) } : null
}

/** "Sat Dec 13 00:31:09 2026" (this process's zone, or with " UTC" after it) as ms. */
function lstartLocalMs(s: string): number | null {
  const ms = Date.parse(s.trim().replace(/\s+/g, ' '))
  return Number.isFinite(ms) ? ms : null
}

/** The SHA-256 of a file, streamed (never one synchronous read of a binary that may be 240 MB). Read once a daemon start. */
export async function fileSha256(file: string): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const h = crypto.createHash('sha256')
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', () => resolve(null)).on('end', () => resolve(h.digest('hex')))
  })
}

/** `hello` on the socket: its answer, 'old' (an older walnut-net: no such op), or null (no answer). */
export async function netHello(control: string, timeoutMs = HELLO_MS): Promise<NetHello | 'old' | null> {
  let res: Record<string, unknown>
  try { res = await netControlCall(control, { op: 'hello' }, timeoutMs) } catch { return null }
  if (res.ok !== true || typeof res.protocol !== 'number' || res.protocol < LEASE_PROTOCOL) return 'old'
  const bin = (res.binary ?? {}) as { sha256?: unknown }
  return {
    protocol: res.protocol,
    version: typeof res.version === 'string' ? res.version : '',
    pid: typeof res.pid === 'number' ? res.pid : 0,
    startedAt: typeof res.startedAt === 'number' ? res.startedAt : null,
    binarySha: typeof bin.sha256 === 'string' ? bin.sha256 : null,
    configSha: typeof res.configSha256 === 'string' ? res.configSha256 : null,
    leased: !!res.lease && typeof res.lease === 'object',
  }
}

export function runningFile(stateDir: string): string {
  return path.join(stateDir, 'running.json')
}

export async function readRunning(stateDir: string): Promise<NetRunning | null> {
  try {
    const r = JSON.parse(await fs.promises.readFile(runningFile(stateDir), 'utf8')) as Record<string, unknown>
    const bin = (r.binary ?? {}) as { sha256?: unknown }
    if (typeof r.pid !== 'number' || typeof r.startedAt !== 'number' || typeof r.control !== 'string') return null
    return { pid: r.pid, startedAt: r.startedAt, protocol: Number(r.protocol) || 0, binarySha: typeof bin.sha256 === 'string' ? bin.sha256 : null, control: r.control }
  } catch {
    return null
  }
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex')
}

/** What runs on this host's control socket now, and what to do with it. */
export type NetFound =
  | { kind: 'none' }
  /** `previous`: it runs the older download this server runs while its own version downloads. */
  | { kind: 'adopt'; hello: NetHello; start: ProcStart; previous: boolean }
  /** Not taken over; `stop`: it runs on a lease, so it is asked to end. `why` is logged. */
  | { kind: 'replace'; why: string; stop: boolean; pid: number | null; start: ProcStart | null }

/**
 * Look at what answers on `control`, against what this server would run: `bin`, or, while this
 * version downloads (`bin` null), the older download it would run meanwhile (`previousBin`): one
 * running that binary is kept (`previous: true`), and replaced once the download is in.
 */
export async function judgeRunning(opts: { control: string; stateDir: string; bin: string | null; previousBin?: string | null; io: AdoptIo }): Promise<NetFound> {
  const { control, io } = opts
  const hello = await netHello(control)
  if (hello === null) return { kind: 'none' }
  if (hello === 'old') return { kind: 'replace', why: 'an older walnut-net (no hello) still answers', stop: false, pid: null, start: null }
  if (!hello.leased) return { kind: 'replace', why: 'a walnut-net with no lease (it ends with the server that started it) still answers', stop: false, pid: null, start: null }
  // Held at once: a slow restart may have spent most of its lease, and what follows (its start
  // time, the hash of a binary that may be 240 MB, the key's id) takes time.
  await netControlCall(control, { op: 'hold' }, HELLO_MS).catch(() => {})
  const start = hello.pid > 1 ? await io.startOf(hello.pid) : null
  const replace = (why: string): NetFound => ({ kind: 'replace', why, stop: true, pid: hello.pid > 1 ? hello.pid : null, start })
  const running = await readRunning(opts.stateDir)
  if (!running || running.pid !== hello.pid || path.resolve(running.control) !== path.resolve(control)) return replace('running.json does not name the walnut-net that answers')
  // Its start time, read now, is what any later signal to this pid is checked against. (Not compared
  // with running.json's startedAt: on a Linux dev container the two were more than 15 s apart for a
  // walnut-net just started, 2026-12-13, so a wall-clock check refused the very one it should keep;
  // the answer from this pid on this host's private socket already says the pid is this walnut-net.)
  if (!start) return replace('the start time of the walnut-net that answers cannot be read')
  const compareWith = opts.bin ?? opts.previousBin ?? null
  const want = compareWith ? await io.sha256(compareWith) : null
  if (!want) return replace('this server has no walnut-net of its own to compare with')
  if (hello.binarySha !== want || (running.binarySha && running.binarySha !== want)) return replace('it runs another walnut-net binary')
  return { kind: 'adopt', hello, start, previous: !opts.bin }
}

/** The same process start: the same text, or (read another way, libproc or ps) the same second. */
export function sameStart(a: ProcStart, b: ProcStart): boolean {
  return a.id === b.id || (a.ms !== null && b.ms !== null && Math.abs(a.ms - b.ms) < 1_500)
}

/** `pid` is still the process that started at `start`. */
export async function stillThere(io: AdoptIo, pid: number, start: ProcStart): Promise<boolean> {
  if (!io.alive(pid)) return false
  const now = await io.startOf(pid)
  return !!now && sameStart(now, start)
}

/** Signal `pid` only while it is still the process that started at `start`. */
export async function signalIfSame(io: AdoptIo, pid: number, start: ProcStart | null, sig: NodeJS.Signals): Promise<boolean> {
  if (!start || pid <= 1) return false
  const now = await io.startOf(pid)
  if (!now || !sameStart(now, start)) return false
  try { io.signal(pid, sig); return true } catch { return false }
}

/**
 * A walnut-net that is not taken over goes before a new one starts: one on a lease is asked to
 * `stop` (SIGKILL by pid after the start check if it still answers after GONE_WAIT_MS); any other
 * is only waited for. True once nothing answers; false when one still did at the end of the wait,
 * or `quit()` said to stop waiting (the daemon is stopping). One SIGKILLed that keeps its pid
 * STUCK_AFTER_KILL_MS on with nothing answering is held in the kernel: its control socket is unlinked
 * (a new walnut-net refuses to bind where its listener still takes connections), `onBeside` is told
 * its pid, and true lets the new one start beside it.
 */
export async function clearRunning(found: Extract<NetFound, { kind: 'replace' }>, control: string, io: AdoptIo, quit: () => boolean = () => false, onBeside?: (pid: number, start: ProcStart) => void): Promise<boolean> {
  if (found.stop) await netControlCall(control, { op: 'stop' }, HELLO_MS).catch(() => {})
  const until = Date.now() + GONE_WAIT_MS
  // The listener it answered on: only that socket is unlinked, never a successor's.
  const ino = controlInode(control)
  let killedAt = 0
  for (;;) {
    // Gone: nothing answers, and, when its pid is known, that pid has ended (walnut-net closes its
    // endpoint for up to about 3 s after its socket stops answering).
    const answered = (await netHello(control, 1_000)) !== null
    if (!answered && !(found.pid && found.start && (await stillThere(io, found.pid, found.start)))) return true
    if (quit()) return false
    if (Date.now() > until) {
      if (!killedAt) {
        if (!found.stop || !found.pid || !(await signalIfSame(io, found.pid, found.start, 'SIGKILL'))) return false
        killedAt = Date.now()
      } else if (Date.now() - killedAt >= STUCK_AFTER_KILL_MS) {
        // An answer after its SIGKILL is not from that process: left alone, the backoff tries again.
        if (answered || !found.pid || !found.start) return false
        unlinkControlSocket(control, ino)
        onBeside?.(found.pid, found.start)
        return true
      }
    }
    await new Promise((r) => setTimeout(r, 200))
  }
}

/**
 * The log walnut-net writes itself (opened for append, so it writes at the end after a cut):
 * past `max`, copied to `.1` and cut to empty. Never throws.
 */
export async function rotateNetLog(file: string, max: number): Promise<void> {
  try {
    if ((await fs.promises.stat(file)).size <= max) return
    await fs.promises.copyFile(file, file + '.1')
    await fs.promises.truncate(file, 0)
  } catch { /* absent, or another rotation got there first */ }
}

/** The last lines of the log, for an exit's error. */
export async function netLogTail(file: string, bytes = 2_000): Promise<string> {
  try {
    const fh = await fs.promises.open(file, 'r')
    try {
      const { size } = await fh.stat()
      const buf = Buffer.alloc(Math.min(bytes, size))
      await fh.read(buf, 0, buf.length, size - buf.length)
      return buf.toString('utf8')
    } finally { await fh.close() }
  } catch {
    return ''
  }
}

/**
 * A walnut-net this server did not start, handled as its child: pid, kill, 'exit'; or, instead of
 * 'exit', 'stuck' (no arguments) once it keeps its pid STUCK_AFTER_KILL_MS after a SIGKILL that was
 * sent (it never runs again): it is no longer watched then, and the supervisor watches its pid
 * (`startedAs`) until it is gone (net-end.ts).
 */
export interface AdoptedNet extends ChildProcess {
  /**
   * A restart it asked for (a reload's `restart: true`): watched closely, its exit reads as 75; still
   * there RESTART_EXIT_MS on, it is SIGKILLed after the start check.
   */
  expectRestart(): void
  /** Stop watching and holding it, leaving it running (this server's shutdown). */
  release(): void
  /**
   * Is its process still there, asked now (a request found its socket gone): a gone one's exit is told
   * at once. Only the pid: no hello, no miss counted, never an end of a slow one (the hold's looks,
   * holdMs apart, alone judge it hung).
   */
  lookNow(): void
  /**
   * End it now as hung: a look right after this machine woke or its network changed got no answer
   * on its socket (net-core-commands.ts networkChange). SIGTERM to its pid after the start check,
   * SIGKILL 3 s on, its exit told once its pid is gone ('stuck' when it keeps it after the SIGKILL).
   * No `stop` over its socket first: that socket just did not answer, and asking it would only add its 3 s.
   */
  endHung(reason: string): void
  /** Why it ended, once it did (its exit code is not this process's to read). */
  endedWhy: string | null
  /** The start time every signal to its pid is checked against. */
  startedAs: ProcStart
}

/** `p` is a walnut-net taken over (it tells its own 'stuck'), not a child this server started. */
export function isAdoptedNet(p: ChildProcess): p is AdoptedNet {
  return typeof (p as Partial<AdoptedNet>).endHung === 'function'
}

/**
 * Takes over the walnut-net that `found` names. Every `holdMs`: `hello` (the same pid must answer)
 * and `hold`. Its pid gone (or another process under it) is its exit ('exit' with code null, or 75
 * after expectRestart, and `endedWhy`). Two missed hellos in a row and no answer for
 * `silentEndMs` (NET_SILENT_END_MS): it is hung, so it is ended
 * (`stop` on its socket, SIGTERM to its pid after the start check, SIGKILL 3 s later) and its exit
 * is told only once its pid is gone; one that keeps its pid STUCK_AFTER_KILL_MS after the SIGKILL is
 * told 'stuck' (it runs no code again, so the supervisor starts the next one beside it).
 * `kill('SIGTERM')` asks it to `stop` over its socket (by pid after the start check when that gets no answer); `kill('SIGKILL')`
 * signals the pid after the start check. While it is asked to end it is looked at every 200 ms.
 * `lookNow()` asks only whether its pid is still there, so a gone one's exit is told at once.
 */
export function adoptNet(opts: { control: string; pid: number; start: ProcStart; holdMs: number; silentEndMs?: number; io: AdoptIo; onTick?: () => void }): AdoptedNet {
  const silentEndMs = opts.silentEndMs ?? NET_SILENT_END_MS
  const { control, pid, start, io } = opts
  const proc = new EventEmitter() as AdoptedNet
  proc.endedWhy = null
  proc.startedAs = start
  let misses = 0
  // Its last answer (the takeover's own hold at first), by awakeMs: a clock set anew ends nothing.
  let answeredAt = awakeMs()
  let done = false
  let restartAsked = false
  let fast = false
  // When it is SIGKILLed if still there: 3 s after this side began ending it (a hung one, or a kill),
  // RESTART_EXIT_MS after it said it restarts.
  let killAfter = 0
  let killed = false
  // When a SIGKILL was sent (after the start check).
  let killSentAt = 0
  let why = 'it ended'
  let timer: ReturnType<typeof setTimeout> | null = null
  const exitWith = () => {
    if (done) return
    done = true
    if (timer) clearTimeout(timer)
    proc.endedWhy = why
    proc.emit('exit', restartAsked ? 75 : null, null)
  }
  const schedule = () => {
    if (done) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { void tick() }, fast ? 200 : opts.holdMs)
    timer.unref?.()
  }
  const askToEnd = (sig: 'SIGTERM' | 'SIGKILL') => {
    killAfter ||= Date.now() + 3_000
    if (sig === 'SIGKILL') {
      killed = true
      // Not sent (its start could not be read just then): the next tick tries again, or finds it gone.
      return signalIfSame(io, pid, start, 'SIGKILL').then((sent) => { if (sent) killSentAt ||= Date.now(); else killed = false; return sent })
    }
    return netControlCall(control, { op: 'stop' }, HELLO_MS)
      .then((r) => (r.ok === true ? true : signalIfSame(io, pid, start, 'SIGTERM')), () => signalIfSame(io, pid, start, 'SIGTERM'))
  }
  const tick = async () => {
    timer = null
    if (done) return
    if (!(await stillThere(io, pid, start))) {
      if (!fast) why = 'its process is gone'
      exitWith()
      return
    }
    if (done) return
    if (fast) {
      if (killAfter && !killed && Date.now() > killAfter) await askToEnd('SIGKILL').catch(() => false)
      else if (killSentAt && Date.now() - killSentAt >= STUCK_AFTER_KILL_MS) {
        // It never runs again: told once, then no longer watched here.
        done = true
        proc.endedWhy = why
        proc.emit('stuck')
        return
      }
    } else {
      const h = await netHello(control)
      if (done) return
      if (h && h !== 'old' && h.pid === pid) {
        misses = 0
        answeredAt = awakeMs()
        await netControlCall(control, { op: 'hold' }, HELLO_MS).catch(() => {})
        opts.onTick?.()
      } else if (++misses >= 2 && awakeMs() - answeredAt >= silentEndMs) {
        // Hung (or another process holds its socket): ended here, its exit told once its pid is gone.
        why = 'it stopped answering on its control socket, so it was ended'
        fast = true
        await askToEnd('SIGTERM').catch(() => false)
      }
    }
    if (done) return
    // closer() may have armed one while this tick waited: one timer at a time.
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { void tick() }, fast ? 200 : opts.holdMs)
    timer.unref?.()
  }
  const closer = () => { fast = true; if (timer) { clearTimeout(timer); timer = null } schedule() }
  Object.assign(proc, {
    pid,
    stdin: null, stdout: null, stderr: null,
    kill(sig?: NodeJS.Signals | number): boolean {
      if (done) return false
      why = 'this Walnut server ended it'
      void askToEnd(sig === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM').catch(() => false).finally(closer)
      return true
    },
    unref() { /* holds nothing open but its timer, which is unref'd */ },
    expectRestart() { restartAsked = true; why = 'it restarted for a new config'; killAfter ||= Date.now() + RESTART_EXIT_MS; closer() },
    release() { done = true; if (timer) { clearTimeout(timer); timer = null } },
    endHung(reason: string) {
      if (done || killAfter) return
      why = reason
      // Fast at once: a tick that finds its pid gone meanwhile keeps this reason.
      fast = true
      killAfter = Date.now() + 3_000
      void signalIfSame(io, pid, start, 'SIGTERM').catch(() => false).finally(closer)
    },
    lookNow() {
      if (done) return
      void stillThere(io, pid, start).then((there) => {
        if (there || done) return
        if (!fast) why = 'its process is gone'
        exitWith()
      }, () => { /* the next hold looks again */ })
    },
  })
  schedule()
  return proc
}

/**
 * The `hold` a walnut-net this server started on a lease gets every `holdMs` (its own 'exit' event
 * says when it ends). `onTick` runs after each (the log's rotation). Returns its stop.
 */
export function holdNet(control: string, holdMs: number, onTick?: () => void): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const tick = async () => {
    await netControlCall(control, { op: 'hold' }, HELLO_MS).catch(() => {})
    onTick?.()
    if (!stopped) { timer = setTimeout(() => { void tick() }, holdMs); timer.unref?.() }
  }
  timer = setTimeout(() => { void tick() }, holdMs)
  timer.unref?.()
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}
