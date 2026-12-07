/**
 * The rehearsal's `ps` on a Mac, without a copy of a system program. Under `sandbox-exec` macOS refuses every exec of a setuid
 * program (`forbidden-exec-sugid`), and /bin/ps is setuid root; a plain copy of it is killed at its first start (run 31b55c,
 * exit 137), and re-signing that copy would get around the system's launch constraints, which we do not do (the VP, 2026-12-07).
 * So the sandboxed side asks a broker outside the sandbox:
 *
 *   <root>/psbin/ps          a /bin/sh script real/mac/prepare.sh writes: `exec <root>/bin/bun <ps-client.ts> <root>/run/ps.sock "$@"`
 *   real/mac/ps-client.ts    sends its argv and four locale variables over the socket, writes back ps's output, exits with its code
 *   real/mac/ps-broker.ts    a host_exec background job outside the sandbox (the sheet's S4b): listens on <root>/run/ps.sock (0600)
 *                            and runs the real /bin/ps with execFile (no shell), each argv checked by judgePsArgv first
 *
 * The broker runs nothing but ps, and only ps's read-only listing flags: a request it refuses is not run (stderr line, exit 2).
 * The client never runs /bin/ps itself: no broker is an error (exit 1). Both are our own code on the root's bun, which
 * prepare.sh already checks (its signature is Bun's, re-signed ad hoc only when invalid); nothing native is new.
 */
import fs from 'node:fs'
import net from 'node:net'
import { execFile } from 'node:child_process'

/** The broker's socket under a run root. */
export const psSocketOf = (root: string): string => `${root.replace(/\/+$/, '')}/run/ps.sock`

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

/** Why `argv` is not a ps listing the broker runs, or null when it is. */
export function judgePsArgv(argv: readonly unknown[]): string | null {
  if (argv.length > 64) return `${argv.length} arguments (at most 64)`
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (typeof a !== 'string') return `argument ${i + 1} is not a string`
    if (a.includes('/')) return `argument ${JSON.stringify(a)} holds a '/' (no path is ever passed to ps)`
    if (a.length > 512) return `argument ${i + 1} is longer than 512 letters`
    if (!a.startsWith('-') || a === '-') return `argument ${JSON.stringify(a)} is not a flag (only flags and their values are passed)`
    if (a.startsWith('--')) return `argument ${JSON.stringify(a)} is a long option (only ps's one-letter listing flags are passed)`
    for (let c = 1; c < a.length; c++) {
      const ch = a[c]!
      if (REFUSED_FLAGS[ch]) return `-${ch} is refused: ${REFUSED_FLAGS[ch]}`
      if (BOOL_FLAGS.has(ch)) continue
      if (VALUE_FLAGS.has(ch)) {
        const attached = a.slice(c + 1)
        const value = attached || argv[++i]
        if (typeof value !== 'string' || !value) return `-${ch} has no value`
        if (value.includes('/')) return `the value ${JSON.stringify(value)} of -${ch} holds a '/'`
        if (!VALUE_RE.test(value)) return `the value ${JSON.stringify(value)} of -${ch} holds a letter outside [A-Za-z0-9_,=%:. -]`
        break
      }
      return `-${ch} is not one of ps's listing flags the broker passes`
    }
  }
  return null
}

const ENV_VALUE_RE = /^[A-Za-z0-9_.+:/-]{0,64}$/
/** The variables passed on: PS_ENV_KEYS only, plain short values; a TZ that names a file (`/...`, `:...`) or goes up (`..`) is dropped. */
export function psEnvOf(env: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!env || typeof env !== 'object') return out
  for (const k of PS_ENV_KEYS) {
    const v = (env as Record<string, unknown>)[k]
    if (typeof v !== 'string' || !ENV_VALUE_RE.test(v)) continue
    if (k === 'TZ' && (/^[:/]/.test(v) || v.includes('..'))) continue
    if (k !== 'TZ' && v.includes('/')) continue
    out[k] = v
  }
  return out
}

export interface PsAnswer { code: number; stdout: Buffer; stderr: Buffer }
const REQUEST_MAX = 64 * 1024
const OUTPUT_MAX = 64 << 20

/** One request (its JSON text): refused, or ps run with execFile. Never throws. */
export function answerPsRequest(text: string, ps: string): Promise<PsAnswer> {
  const refuse = (why: string): Promise<PsAnswer> => Promise.resolve({ code: 2, stdout: Buffer.alloc(0), stderr: Buffer.from(`ps-broker: refused, not run: ${why}\n`) })
  let req: { argv?: unknown; env?: unknown }
  try { req = JSON.parse(text) as typeof req } catch { return refuse('the request is not JSON') }
  if (!req || typeof req !== 'object' || !Array.isArray(req.argv)) return refuse('the request has no argv list')
  const bad = judgePsArgv(req.argv)
  if (bad) return refuse(bad)
  const argv = req.argv as string[]
  return new Promise((resolve) => {
    execFile(ps, argv, { env: { PATH: '/usr/bin:/bin', ...psEnvOf(req.env) }, encoding: 'buffer', maxBuffer: OUTPUT_MAX, timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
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
  log?: (s: string) => void
}

/** Listens on `socket` (0600), answers each connection's one request, ends when the root is gone. Resolves once listening. */
export async function startPsBroker(o: BrokerOptions): Promise<{ close: () => Promise<void>; closed: Promise<void> }> {
  if (fs.existsSync(o.socket)) throw new Error(`${o.socket} is already there (another broker of this run?): not started`)
  const server = net.createServer((conn) => {
    let buf = ''
    let done = false
    conn.on('error', () => {})
    conn.setEncoding('utf8')
    const answer = (text: string) => {
      done = true
      void answerPsRequest(text, o.ps).then((a) => {
        conn.end(`${JSON.stringify({ code: a.code, stdout: a.stdout.toString('base64'), stderr: a.stderr.toString('base64') })}\n`)
      })
    }
    conn.on('data', (d: string) => {
      if (done) return
      buf += d
      const nl = buf.indexOf('\n')
      if (nl >= 0) answer(buf.slice(0, nl))
      else if (buf.length > REQUEST_MAX) answer('')
    })
    // A client that ended without a newline: its text is the request.
    conn.on('end', () => { if (!done) answer(buf) })
  })
  const old = process.umask(0o177)
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(o.socket, () => { server.off('error', reject); resolve() }) })
  } finally { process.umask(old) }
  fs.chmodSync(o.socket, 0o600)
  let resolveClosed!: () => void
  const closed = new Promise<void>((r) => { resolveClosed = r })
  let closing: Promise<void> | null = null
  const close = (): Promise<void> => (closing ??= new Promise<void>((resolve) => {
    clearInterval(watch)
    server.close(() => resolve())
    try { if (fs.existsSync(o.socket)) fs.unlinkSync(o.socket) } catch { /* the root went with it */ }
  }).then(resolveClosed))
  const watch = setInterval(() => { if (!fs.existsSync(o.root)) { o.log?.(`ps-broker: ${o.root} is gone: ending`); void close() } }, o.everyMs ?? 2000)
  return { close, closed }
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
    conn.on('error', (e: NodeJS.ErrnoException) => {
      err.write(`ps (the rehearsal's ps client): no ps broker answers at ${socket} (${e.code ?? e.message}); /bin/ps is never run here: start the broker step first\n`)
      finish(1)
    })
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

/** The script prepare.sh writes as <root>/psbin/ps (its text: both prepare.sh print the same; tests/scripts/mac-ps-broker.test.ts holds them equal). */
export const psClientScript = (root: string, code = `${root}/code`): string =>
  `#!/bin/sh\nexec /usr/bin/env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 '${root}/bin/bun' '${code}/scripts/leader-switch/real/mac/ps-client.ts' '${psSocketOf(root)}' "$@"\n`
