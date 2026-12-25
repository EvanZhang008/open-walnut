/**
 * The rehearsal's `ps` on a Mac, without a copy of a system program. Under `sandbox-exec` macOS refuses every exec of a setuid
 * program (`forbidden-exec-sugid`), and /bin/ps is setuid root; a plain copy of it is killed at its first start (run 31b55c,
 * exit 137), and re-signing that copy would get around the system's launch constraints, which we do not do (the VP, 2026-12-07).
 * So the sandboxed side asks a broker outside the sandbox:
 *
 *   <root>/psbin/ps          a /bin/sh script (psClientScript, the one source of its text: prepare.sh writes it with
 *                            `bun ps-client.ts --install <root>`): `exec <root>/bin/bun <ps-client.ts> <root>/run/ps.sock "$@"`
 *   real/mac/ps-client.ts    sends its argv and four locale variables over the socket, writes back ps's output, exits with its code
 *   real/mac/ps-broker.ts    a host_exec background job outside the sandbox (the sheet's S4b): listens on <root>/run/ps.sock (0600)
 *                            and runs the real /bin/ps with execFile (no shell), each argv checked by judgePsArgv first
 *
 * The broker runs nothing but ps, and only ps's read-only listing flags: a request it refuses is not run (stderr line, exit 2).
 * The client never runs /bin/ps itself: no broker is an error (exit 1). Both are our own code on the root's bun, which the sheet's
 * S4a checks before the broker starts (its signature is Bun's, re-signed ad hoc only when invalid); nothing native is new.
 *
 * What it does not limit: ps lists every process of the Mac, as /bin/ps does for any user, and `-E` (a process's environment) with
 * `-p` can name any pid of this account. That is the exposure the sandboxed side had before the broker (the profile does not deny
 * process-info, and the copy of ps ran in the sandbox); the broker only keeps `-E` away from the flags that select many processes.
 */
import fs from 'node:fs'
import net from 'node:net'
import { execFile } from 'node:child_process'
import { LSOF_RECORDER, lsofProgram } from './mac-proc.js'

/** The broker's socket under a run root. */
export const psSocketOf = (root: string): string => `${root.replace(/\/+$/, '')}/run/ps.sock`
/** The broker's pid file under a run root (run-pids.sh leaves that process out of the run's). */
export const psBrokerPidFile = (root: string): string => `${root.replace(/\/+$/, '')}/run/ps-broker.pid`

/** The only variables of the client's environment the broker passes on to ps (the rest of the caller's environment stays with it). */
export const PS_ENV_KEYS = ['LC_ALL', 'LANG', 'TZ', 'COLUMNS'] as const

/** ps's flags that take no value and only change what a listing shows or selects. `-M` is macOS's threads (no value). */
const BOOL_FLAGS = new Set('AaCcdEefjlMmrSTvwXx'.split(''))
/** ps's flags whose value is the next word (or the rest of the cluster): a format, pids, users, groups or terminals. */
const VALUE_FLAGS = new Set('oOpuUGt'.split(''))
/** Refused by name, with the reason: `-N` names a system file to read on BSD. */
const REFUSED_FLAGS: Record<string, string> = { N: 'it names a file for ps to read' }
/** A value: words of a format (`pid=`, `%cpu`, `pid,args`), pid lists, user and group ids or names, terminal names. */
const VALUE_RE = /^[A-Za-z0-9_,=%:. -]+$/

/**
 * The flags that select processes, but -p: `-E` (each process's environment) goes only with -p (the pids a caller names), never with
 * one of these (BSD ps: -A -a -d -e -G -g -T -t -U -u -X -x).
 */
const SELECTING = ['A', 'a', 'd', 'e', 'G', 'g', 'T', 't', 'U', 'u', 'X', 'x']
/** A -p value: pids and commas (a caller joins many: port-scan-core, daemon-core, home-processes), at most 64 KiB. */
const PID_LIST_RE = /^[0-9,]+$/
const PID_LIST_MAX = 64 * 1024

/**
 * Why `argv` is not a ps listing the broker runs, or null when it is. `-E` prints a process's environment: only for the pids a caller
 * names (`-p`, as src/providers/cli-owner-core.ts and port-scan-core.ts send it), never with a flag that lists every process.
 */
export function judgePsArgv(argv: readonly unknown[]): string | null {
  if (argv.length > 64) return `${argv.length} arguments (at most 64)`
  const seen = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (typeof a !== 'string') return `argument ${i + 1} is not a string`
    if (a.includes('/')) return `argument ${JSON.stringify(a)} holds a '/' (no path is ever passed to ps)`
    if (!a.startsWith('-') || a === '-') return `argument ${JSON.stringify(a)} is not a flag (only flags and their values are passed)`
    if (a.startsWith('--')) return `argument ${JSON.stringify(a)} is a long option (only ps's one-letter listing flags are passed)`
    for (let c = 1; c < a.length; c++) {
      // The flag letters of one word (a value attached to its flag is checked by its own rule below: -p 64 KiB, others 512).
      if (c > 512) return `argument ${i + 1} has more than 512 flag letters`
      const ch = a[c]!
      if (REFUSED_FLAGS[ch]) return `-${ch} is refused: ${REFUSED_FLAGS[ch]}`
      seen.add(ch)
      if (BOOL_FLAGS.has(ch)) continue
      if (VALUE_FLAGS.has(ch)) {
        const attached = a.slice(c + 1)
        const value = attached || argv[++i]
        if (typeof value !== 'string' || !value) return `-${ch} has no value`
        if (value.includes('/')) return `the value ${JSON.stringify(value.slice(0, 80))} of -${ch} holds a '/'`
        if (ch === 'p') {
          if (!PID_LIST_RE.test(value)) return `the value ${JSON.stringify(value.slice(0, 80))} of -p is not pids and commas`
          if (value.length > PID_LIST_MAX) return `the value of -p is longer than ${PID_LIST_MAX} letters`
        } else {
          if (value.length > 512) return `the value of -${ch} is longer than 512 letters`
          if (!VALUE_RE.test(value)) return `the value ${JSON.stringify(value)} of -${ch} holds a letter outside [A-Za-z0-9_,=%:. -]`
        }
        break
      }
      return `-${ch} is not one of ps's listing flags the broker passes`
    }
  }
  if (seen.has('E')) {
    if (!seen.has('p')) return '-E (the processes\' environment) is passed only with -p (the pids it is for)'
    const sel = SELECTING.find((f) => seen.has(f))
    if (sel) return `-E (the processes' environment) is never passed with -${sel}, which selects processes (only -p may)`
  }
  return null
}

const ENV_VALUE_RE = /^[A-Za-z0-9_.+:/,-]{0,64}$/
/**
 * The variables passed on: PS_ENV_KEYS only, plain short values; a TZ that names a file (`/...`, `:...`) or goes up (`..`) is dropped.
 * A POSIX TZ rule (`EST5EDT,M3.2.0,M11.1.0`) keeps its commas; no other variable holds a '/' or a ','.
 */
export function psEnvOf(env: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!env || typeof env !== 'object') return out
  for (const k of PS_ENV_KEYS) {
    const v = (env as Record<string, unknown>)[k]
    if (typeof v !== 'string' || !ENV_VALUE_RE.test(v)) continue
    if (k === 'TZ' && (/^[:/]/.test(v) || v.includes('..'))) continue
    if (k !== 'TZ' && /[/,]/.test(v)) continue
    out[k] = v
  }
  return out
}

export interface PsAnswer { code: number; stdout: Buffer; stderr: Buffer }
const REQUEST_MAX = 128 * 1024
const OUTPUT_MAX = 64 << 20

/** One request (its JSON text): refused, or ps run with execFile. Never throws. `signal` kills ps (its client went away). */
export function answerPsRequest(text: string, ps: string, signal?: AbortSignal): Promise<PsAnswer> {
  const refuse = (why: string): Promise<PsAnswer> => Promise.resolve({ code: 2, stdout: Buffer.alloc(0), stderr: Buffer.from(`ps-broker: refused, not run: ${why}\n`) })
  let req: { argv?: unknown; env?: unknown }
  try { req = JSON.parse(text) as typeof req } catch { return refuse('the request is not JSON') }
  if (!req || typeof req !== 'object' || !Array.isArray(req.argv)) return refuse('the request has no argv list')
  const bad = judgePsArgv(req.argv)
  if (bad) return refuse(bad)
  const argv = req.argv as string[]
  return new Promise((resolve) => {
    execFile(ps, argv, { env: { PATH: '/usr/bin:/bin', ...psEnvOf(req.env) }, encoding: 'buffer', maxBuffer: OUTPUT_MAX, timeout: 60_000, windowsHide: true, ...(signal ? { signal, killSignal: 'SIGKILL' as const } : {}) }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; signal?: string | null }) | null
      const code = !e ? 0 : typeof e.code === 'number' ? e.code : e.signal ? 128 + (signalNumber(e.signal) ?? 0) : 1
      const extra = e && typeof e.code !== 'number' && !e.signal ? Buffer.from(`ps-broker: ${e.message}\n`) : Buffer.alloc(0)
      resolve({ code, stdout: Buffer.from(stdout ?? []), stderr: Buffer.concat([Buffer.from(stderr ?? []), extra]) })
    })
  })
}

const signalNumber = (s: string): number | undefined => ({ SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGSEGV: 11, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15 } as Record<string, number>)[s]

export interface BrokerOptions {
  /** The run root: the broker ends once it is gone. */
  root: string
  /** The socket (psSocketOf(root)). */
  socket: string
  /** The ps the broker runs (/bin/ps; the tests inject a stand-in). */
  ps: string
  /** How often the root is looked for (ms). */
  everyMs?: number
  /** A connection with nothing to say or send for this long is destroyed (ms): a bit over ps's own 60 s. */
  idleMs?: number
  /** At most this many requests run at once; the next ones wait in a queue. */
  maxRunning?: number
  /** At most this many requests wait; another one is refused (exit 2). */
  maxQueued?: number
  log?: (s: string) => void
}

export const BROKER_IDLE_MS = 65_000
export const BROKER_MAX_RUNNING = 4
export const BROKER_MAX_QUEUED = 64

/** Whether a broker answers at `socket` now: true when one connects, false when nothing listens there (ECONNREFUSED, ENOENT). */
function socketAnswers(socket: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket)
    c.once('connect', () => { c.destroy(); resolve(true) })
    c.once('error', (e: NodeJS.ErrnoException) => (e.code === 'ECONNREFUSED' || e.code === 'ENOENT' ? resolve(false) : reject(e)))
  })
}

/**
 * Listens on `socket` (0600), answers each connection's one request, ends when the root is gone. Resolves once listening. A socket
 * left by a broker that ended (nothing answers on it) is removed first; a live one refuses the start. A client may half-close after
 * its request (allowHalfOpen: its text up to the end is the request, and the answer still goes back).
 */
export async function startPsBroker(o: BrokerOptions): Promise<{ close: () => Promise<void>; closed: Promise<void>; server: net.Server }> {
  if (fs.existsSync(o.socket)) {
    if (await socketAnswers(o.socket)) throw new Error(`a ps broker already answers at ${o.socket}: not started (stop that one first)`)
    fs.unlinkSync(o.socket)
    o.log?.(`ps-broker: removed ${o.socket}, left by a broker that ended (nothing answered on it)`)
  }
  const conns = new Set<net.Socket>()
  const max = o.maxRunning ?? BROKER_MAX_RUNNING
  const maxQueued = o.maxQueued ?? BROKER_MAX_QUEUED
  // Each request: queued, then run with its own AbortController; a client gone before its answer kills its ps and frees the slot at once.
  interface Job { text: string; conn: net.Socket; ac: AbortController; state: 'queued' | 'running' | 'done' }
  const queue: Job[] = []
  let running = 0
  const send = (conn: net.Socket, a: PsAnswer) => { if (!conn.destroyed) conn.end(`${JSON.stringify({ code: a.code, stdout: a.stdout.toString('base64'), stderr: a.stderr.toString('base64') })}\n`) }
  const pump = () => {
    while (running < max && queue.length) {
      const job = queue.shift()!
      job.state = 'running'
      running++
      void answerPsRequest(job.text, o.ps, job.ac.signal).then((a) => {
        if (job.state !== 'running') return
        job.state = 'done'
        running--
        send(job.conn, a)
        pump()
      })
    }
  }
  const gone = (job: Job) => {
    if (job.state === 'queued') { const i = queue.indexOf(job); if (i >= 0) queue.splice(i, 1); o.log?.(`ps-broker: a waiting request's client went away: it left the queue (${queue.length} waiting)`) }
    else if (job.state === 'running') { running--; job.ac.abort(); pump() }
    job.state = 'done'
  }
  const server = net.createServer({ allowHalfOpen: true }, (conn) => {
    conns.add(conn)
    let job: Job | null = null
    conn.on('close', () => { conns.delete(conn); if (job) gone(job) })
    let buf = ''
    conn.on('error', () => {})
    conn.setTimeout(o.idleMs ?? BROKER_IDLE_MS, () => conn.destroy())
    conn.setEncoding('utf8')
    const answer = (text: string) => {
      if (job) return
      // The request is read: the idle timer is done (a request may wait in the queue longer); ps's own 60 s bounds its run.
      conn.setTimeout(0)
      if (queue.length >= maxQueued) {
        job = { text, conn, ac: new AbortController(), state: 'done' }
        send(conn, { code: 2, stdout: Buffer.alloc(0), stderr: Buffer.from(`ps-broker: refused, not run: ${max} requests run and ${maxQueued} wait (at most ${maxQueued} wait)\n`) })
        return
      }
      job = { text, conn, ac: new AbortController(), state: 'queued' }
      queue.push(job)
      pump()
      if (job.state === 'queued') o.log?.(`ps-broker: a request waits (${queue.length} waiting, ${running} running, at most ${max})`)
    }
    // Whether the request ended at its newline (ps-client.ts sends one and keeps its side open until the answer).
    let byNewline = false
    conn.on('data', (d: string) => {
      if (job) return
      buf += d
      const nl = buf.indexOf('\n')
      if (nl >= 0) { byNewline = true; answer(buf.slice(0, nl)) }
      else if (buf.length > REQUEST_MAX) answer('')
    })
    // The client's end of the stream. Before a newline, the half-close ends the request: its text is the request, answered (such a
    // client and one that went away look the same here, so its ps runs to the end, bounded by ps's 60 s). After a request that ended
    // at its newline the client has nothing more to say: its end means it went away, so its ps is killed or it leaves the queue.
    conn.on('end', () => {
      if (!job) answer(buf)
      else if (byNewline && job.state !== 'done') { gone(job); conn.destroy() }
    })
  })
  const old = process.umask(0o177)
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(o.socket, () => { server.off('error', reject); resolve() }) })
  } finally { process.umask(old) }
  fs.chmodSync(o.socket, 0o600)
  // An error of the listening server after its start (the socket file removed under it, a descriptor limit): logged, and the broker ends.
  server.on('error', (e: Error) => { o.log?.(`ps-broker: the server failed: ${e.message}: ending`); void close() })
  let resolveClosed!: () => void
  const closed = new Promise<void>((r) => { resolveClosed = r })
  let closing: Promise<void> | null = null
  // Every open connection is destroyed (server.close alone waits on them), the socket removed.
  const close = (): Promise<void> => (closing ??= new Promise<void>((resolve) => {
    clearInterval(watch)
    server.close(() => resolve())
    for (const c of conns) c.destroy()
    removeSocket(o.socket)
  }).then(resolveClosed))
  const watch = setInterval(() => { if (!fs.existsSync(o.root)) { o.log?.(`ps-broker: ${o.root} is gone: ending`); void close() } }, o.everyMs ?? 2000)
  return { close, closed, server }
}

/** Removes the broker's socket when it is there (the root may already be gone). */
export function removeSocket(socket: string): void {
  try { if (fs.existsSync(socket)) fs.unlinkSync(socket) } catch { /* the root went with it */ }
}

/**
 * The client's line for a socket error. Nothing listens there (no socket file, ENOENT, or one nobody listens on, ECONNREFUSED): the
 * broker step did not run. Any other error (a reset after the connect, a permission) is no answer from the broker, never a reason
 * to start it.
 */
export function psClientErrorLine(socket: string, e: NodeJS.ErrnoException): string {
  if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') return `ps (the rehearsal's ps client): no ps broker answers at ${socket} (${e.code}); /bin/ps is never run here: start the broker step first\n`
  return `ps (the rehearsal's ps client): no answer from the ps broker at ${socket} (${e.code ?? e.message}); /bin/ps is never run here\n`
}

/** The client's side: one request, the answer written to `out` and `err`. Resolves to ps's exit code; 1 when there is no broker. */
export function runPsClient(socket: string, argv: string[], env: NodeJS.ProcessEnv, out: NodeJS.WritableStream, err: NodeJS.WritableStream): Promise<number> {
  return new Promise((resolve) => {
    let buf = ''
    let settled = false
    const finish = (code: number) => { if (!settled) { settled = true; resolve(code) } }
    const conn = net.createConnection(socket)
    conn.setEncoding('utf8')
    conn.on('connect', () => { conn.write(`${JSON.stringify({ argv, env: psEnvOf(env) })}\n`) })
    conn.on('data', (d: string) => { buf += d })
    conn.on('error', (e: NodeJS.ErrnoException) => { err.write(psClientErrorLine(socket, e)); finish(1) })
    conn.on('close', () => {
      if (settled) return
      const line = buf.split('\n')[0] ?? ''
      try {
        const a = JSON.parse(line) as { code: number; stdout: string; stderr: string }
        out.write(Buffer.from(a.stdout, 'base64'))
        err.write(Buffer.from(a.stderr, 'base64'))
        finish(Number.isInteger(a.code) ? a.code : 1)
      } catch {
        err.write(`ps (the rehearsal's ps client): the broker at ${socket} gave no answer\n`)
        finish(1)
      }
    })
  })
}

/**
 * The command of the broker's job (the sheet's S4b and the fake Mac's): in the root's run folder, with nothing of the account's
 * environment (the root's home and temp folder, a system PATH, no transpiler cache). One function for both, so the fake runs what the
 * Mac runs. The root must be a plain path (the command is pasted unquoted).
 */
export function psBrokerCommand(root: string): string {
  const R = root.replace(/\/+$/, '')
  if (!/^\/[A-Za-z0-9_./-]+$/.test(R) || R.split('/').includes('..')) throw new Error(`the ps broker's root must be a plain absolute path: ${JSON.stringify(root)}`)
  return `cd ${R}/run && exec /usr/bin/env -i HOME=${R}/machine TMPDIR=${R}/tmp PATH=/usr/bin:/bin:/usr/sbin LC_ALL=C BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 ${R}/bin/bun ${R}/code/scripts/leader-switch/real/mac/ps-broker.ts ${R}`
}

/** The script <root>/psbin/ps, the one source of its text: `ps-client.ts --install <root>` writes it (installPsClient), as both prepare.sh run it. */
export const psClientScript = (root: string, code = `${root}/code`): string =>
  `#!/bin/sh\nexec /usr/bin/env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 '${root}/bin/bun' '${code}/scripts/leader-switch/real/mac/ps-client.ts' '${psSocketOf(root)}' "$@"\n`

/**
 * <root>/psbin/lsof: the switch asks the system which processes work in the data home (src/lib/home-processes.ts). Under the sandbox the
 * system's lsof answers in full, and is denied only the metadata of other processes' files: a recorded pid's are counted apart.
 */
export const lsofScript = (root: string, program = lsofProgram()): string => `#!/bin/sh\nexec /bin/sh -c '${LSOF_RECORDER.replace(/'/g, `'\\''`)}' '${root}/run/check-pids' '${program}' "$@"\n`

/** Writes <root>/psbin/ps (psClientScript, 0755) and links <root>/bin/ps to it. The root must be a plain absolute path. */
export function installPsClient(root: string): string {
  const R = root.replace(/\/+$/, '')
  if (!/^\/[A-Za-z0-9_./-]+$/.test(R) || R.split('/').includes('..')) throw new Error(`the root must be a plain absolute path: ${JSON.stringify(root)}`)
  fs.mkdirSync(`${R}/psbin`, { recursive: true })
  fs.writeFileSync(`${R}/psbin/ps`, psClientScript(R), { mode: 0o755 })
  fs.chmodSync(`${R}/psbin/ps`, 0o755)
  fs.mkdirSync(`${R}/bin`, { recursive: true })
  fs.rmSync(`${R}/bin/ps`, { force: true })
  fs.symlinkSync('../psbin/ps', `${R}/bin/ps`)
  // The product's own lsof (WALNUT_LSOF_PROGRAM): the system's, its pid recorded first as the checks' own runs are (mac-proc.ts lsofCall).
  fs.writeFileSync(`${R}/psbin/lsof`, lsofScript(R), { mode: 0o755 })
  fs.chmodSync(`${R}/psbin/lsof`, 0o755)
  fs.rmSync(`${R}/bin/lsof`, { force: true })
  fs.symlinkSync('../psbin/lsof', `${R}/bin/lsof`)
  return `${R}/psbin/ps`
}
