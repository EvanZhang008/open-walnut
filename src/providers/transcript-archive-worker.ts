/**
 * The heavy half of a session history archive pass (transcript-archive.ts): reading a file whole,
 * compressing it, and decompressing an archive to compare it. In a pass these run in a child
 * process at the lowest CPU priority, so a pass may run while someone works on the machine
 * and takes only the time nothing else wants; inside the process manager they would run at its
 * priority, beside every session it holds.
 *
 * The child decides nothing: it reads files, writes the one temp file it is told to, and answers
 * sizes and checksums. Locks, who has a session open, renames and removals stay with the caller.
 * It dies with its caller (its stdin ends), and its caller stops it when the bytes it reads stop
 * moving (SILENT_MAX_MS): a session's lock is held meanwhile, so silence must end.
 *
 * A caller given no way to start one, or whose child never says it is ready (an executable of an
 * older build after a rollback), does the same work in its own process. A child that dies during
 * a file fails that file with WorkerGoneError, never with an answer about its bytes.
 */
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { createInterface } from 'node:readline'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'

/** The lowest priority a process may ask for. */
const LOWEST = 19
/** A child that is not ready by then is given up for the pass (a loaded machine starts one in seconds). */
const READY_MAX_MS = 60_000
/** The child says so this often while bytes move. */
const BEAT_MS = 5_000
/** A child at work that said nothing for this long (a disk that stopped answering, a stopped process) is ended. */
const SILENT_MAX_MS = 5 * 60_000
/** A child still there this long after close() is ended. */
const CLOSE_GRACE_MS = 5_000
/** After this many children died in one pass, the rest of it runs in this process. */
const DEATHS_MAX = 3

export interface Hashed { sha256: string; size: number }

export interface ArchiveOps {
  /** Compress `src` to the new file `tmp`, on disk before this answers, and read `tmp` back: both sides' hash and size, and the bytes written. */
  compress(src: string, tmp: string): Promise<{ src: Hashed; back: Hashed; wrote: number }>
  /** The first `size` bytes of `p`. */
  hashPrefix(p: string, size: number): Promise<Hashed>
  /** What a gzip file decompresses to (gunzip also checks its CRC and length). */
  gunzipHash(p: string): Promise<Hashed>
}

/** Bytes read so far by this process: whether work moves. */
let moved = 0
function counting(): { stream: Transform; done: () => Hashed } {
  const h = createHash('sha256')
  let size = 0
  return {
    stream: new Transform({ transform(chunk, _enc, cb) { size += chunk.length; moved += chunk.length; h.update(chunk); cb(null, chunk) } }),
    done: () => ({ sha256: h.digest('hex'), size }),
  }
}
const sink = () => new Writable({ write(_c, _e, cb) { cb() } })

export async function fsyncPath(p: string): Promise<void> {
  const fh = await fsp.open(p, 'r+')
  try { await fh.sync() } finally { await fh.close() }
}

/** The disk-write ledger of the server this runs in, when it has one (src/core/observability/disk-writes.ts). */
export type NoteWrite = (file: string, bytes: number) => void

/** The work itself, in whichever process calls it. */
export const localOps = {
  async compress(src: string, tmp: string, noteWrite?: NoteWrite): Promise<{ src: Hashed; back: Hashed; wrote: number }> {
    const read = counting()
    await pipeline(fs.createReadStream(src), read.stream, createGzip({ level: 6 }), fs.createWriteStream(tmp, { mode: 0o600 }))
    const wrote = (await fsp.stat(tmp)).size
    noteWrite?.(tmp, wrote)
    await fsyncPath(tmp)
    return { src: read.done(), back: await localOps.gunzipHash(tmp), wrote }
  },
  async hashPrefix(p: string, size: number): Promise<Hashed> {
    const read = counting()
    if (size > 0) await pipeline(fs.createReadStream(p, { start: 0, end: size - 1 }), read.stream, sink())
    return read.done()
  },
  async gunzipHash(p: string): Promise<Hashed> {
    const read = counting()
    await pipeline(fs.createReadStream(p), createGunzip(), read.stream, sink())
    return read.done()
  },
} satisfies ArchiveOps

type Op = keyof ArchiveOps

/** The child's own side: one JSON request a line on stdin, answered in turn, until stdin ends. */
export function runArchiveWorker(): Promise<void> {
  try { os.setPriority(LOWEST) } catch { /* not allowed here: as it is */ }
  const say = (m: Record<string, unknown>) => { process.stdout.write(`${JSON.stringify(m)}\n`) }
  let turn = Promise.resolve()
  return new Promise((resolve) => {
    let told = 0
    setInterval(() => { if (moved !== told) { told = moved; say({ beat: true }) } }, BEAT_MS).unref()
    const lines = createInterface({ input: process.stdin })
    lines.on('line', (line) => {
      let m: { id?: number; op?: Op; args?: unknown[] }
      try { m = JSON.parse(line) } catch { return }
      turn = turn.then(async () => {
        try {
          const op = m.op && Object.hasOwn(localOps, m.op) ? localOps[m.op] as (...a: unknown[]) => Promise<unknown> : null
          if (!op) throw new Error(`no such work: ${String(m.op)}`)
          say({ id: m.id, ok: await op(...(m.args ?? [])) })
        } catch (e) { say({ id: m.id, error: e instanceof Error ? e.message : String(e) }) }
      })
    })
    lines.on('close', () => resolve())
    process.stdin.on('error', () => resolve())
    say({ ready: true, priority: os.getPriority() })
  })
}

/** The child went away before it answered: nothing is known about the file. */
export class WorkerGoneError extends Error {
  constructor(why: string) { super(`the archive's helper process ${why}`); this.name = 'WorkerGoneError' }
}
/** By name: the program and its sidecar bundle each hold a copy of the class. */
export const workerGone = (e: unknown): boolean => (e as Error | null)?.name === 'WorkerGoneError'

export interface ArchiveWorkerStart { command: string; args: string[]; env: Record<string, string> }
export interface ArchiveWorker extends ArchiveOps { close(): void; readonly pid: number | null }
/** `offLoop`: started off the server's loop where the runtime can (daemon-child-spawn.ts); its pid then comes later. */
type Spawn = (command: string, args: string[], opts: SpawnOptions & { offLoop?: true }) => ChildProcess
export interface ArchiveWorkerOptions {
  /** Says once why the rest of the pass runs in this process. */
  onFallback?: (why: string) => void
  silentMaxMs?: number
  noteWrite?: NoteWrite
}
interface Child { proc: ChildProcess; ready: Promise<boolean>; pending: Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>; gone: string | null; heard: (max?: number) => void }

/**
 * The caller's side, one child for a pass: started at the first file, started again after one that
 * died, ended by close(). One that never gets ready leaves the rest of the pass to this process
 * (`onFallback`).
 */
export function createArchiveWorker(start: () => ArchiveWorkerStart, spawn: Spawn, opts: ArchiveWorkerOptions = {}): ArchiveWorker {
  const { onFallback = () => {}, silentMaxMs = SILENT_MAX_MS, noteWrite } = opts
  let child: Child | null = null
  let local = false
  let seq = 0
  let deaths = 0

  function launch(): Child {
    const how = start()
    const proc = spawn(how.command, how.args, { stdio: ['pipe', 'pipe', 'ignore'], env: how.env, offLoop: true })
    const c: Child = { proc, ready: Promise.resolve(false), pending: new Map(), gone: null, heard: () => {} }
    let quiet: ReturnType<typeof setTimeout> | null = null
    let ready: (v: boolean) => void = () => {}
    c.ready = new Promise((resolve) => { ready = resolve })
    const end = (why: string) => {
      if (c.gone) return
      c.gone = why
      if (quiet) clearTimeout(quiet)
      try { proc.kill('SIGKILL') } catch { /* gone, or never there */ }
      for (const p of c.pending.values()) p.reject(new WorkerGoneError(why))
      c.pending.clear()
      ready(false)
    }
    /** Something was heard, or asked: the silence counts from here while an answer is due. */
    c.heard = (max = silentMaxMs) => {
      if (quiet) clearTimeout(quiet)
      quiet = c.gone ? null : setTimeout(() => end(`said nothing for ${Math.round(max / 1000)} s`), max)
    }
    proc.on('error', (e) => end(`could not run (${e.message})`))
    proc.on('close', (code, signal) => end(`ended (${signal ?? `exit ${code}`})`))
    // Out of descriptors, a runtime may hand back a child with no pipes: that is a failed start.
    if (typeof proc.stdin?.write !== 'function' || typeof proc.stdout?.on !== 'function') { end('started without its pipes'); return c }
    proc.stdin.on('error', () => { /* its close says it */ })
    proc.stdout.on('error', () => { /* its close says it */ })
    c.heard(READY_MAX_MS)
    const lines = createInterface({ input: proc.stdout })
    lines.on('error', () => { /* its close says it */ })
    lines.on('line', (line) => {
      let m: { ready?: boolean; id?: number; ok?: unknown; error?: string } | null
      try { m = JSON.parse(line) } catch { return }
      if (!m || typeof m !== 'object') return
      if (m.ready) ready(true)
      const p = c.pending.get(m.id!)
      if (p) {
        c.pending.delete(m.id!)
        if (m.error !== undefined) p.reject(new Error(m.error))
        else p.resolve(m.ok as never)
      }
      if (c.pending.size) c.heard()
      else if (m.ready || p) { if (quiet) clearTimeout(quiet); quiet = null }
    })
    return c
  }

  /** The answer of the child, `heard` with it; or this process's own work. */
  async function call<T>(op: Op, args: unknown[], heard?: (answer: T) => void): Promise<T> {
    if (!local) {
      if (child?.gone && ++deaths >= DEATHS_MAX) { local = true; onFallback(`${child.gone}, ${deaths} times`) }
      else if (!child || child.gone) {
        try { child = launch() } catch (e) { local = true; onFallback(`could not start (${(e as Error).message})`) }
      }
      const c = child
      if (!local && c) {
        if (await c.ready) {
          return new Promise<T>((resolve, reject) => {
            if (c.gone) { reject(new WorkerGoneError(c.gone)); return }
            const id = ++seq
            c.pending.set(id, { resolve: (v: T) => { heard?.(v); resolve(v) }, reject })
            c.heard()
            c.proc.stdin!.write(`${JSON.stringify({ id, op, args })}\n`)
          })
        }
        if (!local) { local = true; onFallback(c.gone ?? 'did not get ready') }
      }
    }
    return (localOps[op] as (...a: unknown[]) => Promise<T>)(...args, noteWrite)
  }

  return {
    // What the child wrote is this server's writing: named in its ledger here, where the ledger is.
    compress: (src, tmp) => call('compress', [src, tmp], ({ wrote }) => noteWrite?.(tmp, wrote)),
    hashPrefix: (p, size) => call('hashPrefix', [p, size]),
    gunzipHash: (p) => call('gunzipHash', [p]),
    close() {
      const c = child
      if (!c || c.gone) return
      c.proc.stdin?.end()
      setTimeout(() => { if (!c.gone) { try { c.proc.kill('SIGKILL') } catch { /* gone */ } } }, CLOSE_GRACE_MS).unref()
    },
    get pid() { return child && !child.gone ? child.proc.pid ?? null : null },
  }
}
