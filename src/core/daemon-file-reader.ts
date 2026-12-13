/**
 * DaemonFileReader — reads remote session files via the walnut-daemon WebSocket protocol.
 *
 * Replaces RemoteFileReader (SSH-based) with daemon-based file access.
 * Uses fs.read, fs.ls, and fs.find commands instead of spawning SSH processes.
 */

import path from 'node:path'
import { log } from '../logging/index.js'
import { registerBurstContext } from './observability/memory-ledger.js'
import { link, linkTarget } from './hosts/link.js'
import { ReadProgress, creditCurrentRead, currentReadProgress, runWithReadProgress } from './hosts/read-progress.js'
import { isSelfHost } from '../replica/self-host.js'
import { getConfig } from './config-manager.js'
import { byteCeilingError, isByteCeilingError } from './byte-ceiling.js'
import { rangeBytes } from './range-gz.js'
import { claudeProjectsSearchRoots, TRANSCRIPT_FIND_DEPTH } from './claude-config-dir.js'
import { encodeProjectPath, isSafeForProjectEncoding, sessionFolderPrefix, type SessionFileReader } from './session-file-reader.js'
import type { FileGitCommit } from './file-history-git.js'

// Shared with the test double of this reader (tests/helpers/mock-local-daemon-reader.ts),
// which re-exports the same values, so a mocked module carries every export.
import { DaemonNeedsUpgradeError, STREAM_EVIDENCE_MAX_BYTES, streamTextHeldConversation } from './daemon-file-reader-shared.js'
import { MANIFEST_SUFFIX as ARCHIVE_MANIFEST_SUFFIX } from '../providers/transcript-archive-names.js'
import { needCapability } from '../providers/daemon-capability-need.js'
export { DaemonNeedsUpgradeError, streamTextHeldConversation }

/** A file as one stat saw it: which file (epoch, when the daemon says), its size and mtime. */
export interface FileIdentity { mtimeMs: number; size: number; epoch?: string }
/** What a findSessionPath walked: the roots it asked a find of, and the folders those finds read (absent when no host counted them). */
export interface FindWalked { roots: number; dirs?: number }

export class DaemonFileReader implements SessionFileReader {
  private host: string
  private known = false

  constructor(host: string) {
    this.host = host
  }

  private async resolve(): Promise<void> {
    if (this.known) return
    // Only the check that the host is known (UnknownHostError otherwise): the link
    // (hosts/link.ts) dials it. The local daemon and a host replica's own host need
    // no config entry.
    if (this.host !== '__local__' && !isSelfHost(this.host)) linkTarget(this.host, await getConfig())
    this.known = true
  }

  /** Above this size, whole-file fs.read is unsafe as ONE WS frame — remote,
   *  corp SSH proxies kill giant frames mid-transfer (inc-1783532915925: 11.4MB
   *  JSONL never loaded, seen only as a pong gap + read timeout); local, the ws
   *  client's default maxPayload (100MB) hard-kills the connection outright
   *  (inc-1783842393500: 134MB JSONL → "Max payload size exceeded", daemon
   *  connection bounced on every open). Chunk instead — ALL hosts, local
   *  included. The real constraint is the WS frame size, not the proxy. */
  private static CHUNK_THRESHOLD = 2 * 1024 * 1024
  /** Per-chunk request size for fs.readRange (well under any proxy limit). */
  private static CHUNK_SIZE = 1024 * 1024

  /** Global gate on concurrent WHOLE-FILE chunked reads. A single whale JSONL
   *  (233MB observed) transiently allocates ~4× its size on the event loop
   *  (base64 chunks + Buffer.concat + utf-8 string); several in flight at once
   *  is exactly the V8 heap OOM crash loop of 2026-07-24 (7 SIGABRTs in 11min,
   *  FatalProcessOutOfMemory). Two at a time keeps the worst transient bounded
   *  while still letting a slow remote read overlap a local one. Range/tail
   *  reads are NOT gated — they're bounded by their window size. */
  private static readonly MAX_CONCURRENT_FULL_READS = 2
  private static fullReadsInFlight = 0
  private static fullReadWaiters: Array<() => void> = []

  /** Hard ceiling on the bytes ONE read may materialize as a single JS string.
   *
   *  The concurrency gate above bounds how many whales are in flight; it does NOT
   *  bound how big one may be. A single unbounded read is what drove ~3 GB RSS
   *  minutes after boot (533 reads / 9.56 GB in a day; largest file observed grew
   *  34.9 MB → 174.9 MB in two days, and these keep growing with session age).
   *
   *  Over the ceiling we REJECT rather than truncate: a silently truncated
   *  transcript parses fine and looks successful, which would corrupt history and
   *  session state in ways far harder to diagnose than a loud failure. Callers
   *  that legitimately need a big file must read a bounded window instead
   *  (readSessionHistoryTail / fetchStreamTailFold / readRangeBytes).
   *
   *  Deliberately well above the largest bounded window in the codebase (the 4 MB
   *  history tail) and well below whale territory. Override for a genuinely
   *  outsized deployment via WALNUT_MAX_FILE_READ_BYTES. */
  private static readonly DEFAULT_MAX_READ_BYTES = 32 * 1024 * 1024

  static maxReadBytes(): number {
    const raw = process.env.WALNUT_MAX_FILE_READ_BYTES
    if (raw) {
      const parsed = Number(raw)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
    return DaemonFileReader.DEFAULT_MAX_READ_BYTES
  }

  /** Reads moving a file's bytes now, by what they read (shareRead), each with the bytes that reached it so far. */
  private static readsInFlight = new Map<string, { read: Promise<unknown>; bytes: () => number; path?: string }>()

  /** The reads in flight for the memory ledger's burst line: host, file, what part, bytes so far. */
  static readsInFlightNow(): Array<{ host: string; file: string; size: number; what: string; bytesSoFar: number }> {
    return [...DaemonFileReader.readsInFlight].map(([key, r]) => {
      const [host = '', file = '', size = '0', , what = ''] = key.split('\u0000')
      return { host, file: (r.path ?? file).slice(-80), size: Number(size), what, bytesSoFar: r.bytes() }
    })
  }

  /**
   * One transfer for every reader of the same bytes of the same file as it stands.
   *
   * Each caller family keeps its own in-flight dedup (readSessionHistory per option
   * set, the history route per request shape), so two families reading one file
   * never met: the minute transcript sweep and an open session's history read the
   * same 3 MB transcript side by side over a 64 KB/s link, each at half its speed,
   * and the history the person waited for took 261 s instead of 131 s (2026-11-02).
   * Here, where every family's read meets, a read of the same file at the same stat
   * (incarnation, size, mtime) and the same range joins the one in flight. The stat
   * is the caller's, taken before it asked, so a joiner gets the bytes a read of its
   * own would have got; a file that changed since is another key and a read of its own.
   *
   * A joiner's read is judged by the bytes reaching it (hosts/read-progress.ts), and the
   * shared transfer's commands were sent inside the reader that started it. So the transfer
   * counts in a progress of its own, and every joiner is credited with it: a history
   * request that joined the sweep's transfer saw no byte of it and was cut as a silent
   * host after 20 s while the bytes it waited for kept arriving (CI, 2026-11-20).
   */
  private shareRead<T>(what: string, remotePath: string, at: FileIdentity, run: () => Promise<T>): Promise<T> {
    const key = [this.host, at.epoch ?? remotePath, at.size, at.mtimeMs, what].join('\u0000')
    const inFlight = DaemonFileReader.readsInFlight
    const running = inFlight.get(key)
    if (running) {
      log.session.info('DaemonFileReader: joined a read in flight', {
        host: this.host, path: remotePath, what, fileSize: at.size,
      })
      creditCurrentRead(running.bytes)
      return running.read as Promise<T>
    }
    // Inside the starter's read (its parent), so the starter still counts every command.
    const progress = new ReadProgress(currentReadProgress())
    let settled: number | null = null
    const bytes = (): number => settled ?? Math.max(0, progress.bytes())
    const read = runWithReadProgress(progress, run)
    const entry = { read, bytes, path: remotePath }
    inFlight.set(key, entry)
    void read.finally(() => {
      // Frozen at settle, as a command's own count is; the closed progress takes no more commands.
      settled = bytes()
      progress.close()
      if (inFlight.get(key) === entry) inFlight.delete(key)
    }).catch(() => { /* the caller sees it */ })
    return read
  }

  private static async acquireFullReadSlot(): Promise<void> {
    if (DaemonFileReader.fullReadsInFlight < DaemonFileReader.MAX_CONCURRENT_FULL_READS) {
      DaemonFileReader.fullReadsInFlight++
      return
    }
    await new Promise<void>((resolve) => DaemonFileReader.fullReadWaiters.push(resolve))
    DaemonFileReader.fullReadsInFlight++
  }

  private static releaseFullReadSlot(): void {
    DaemonFileReader.fullReadsInFlight--
    const next = DaemonFileReader.fullReadWaiters.shift()
    if (next) next()
  }

  async readFile(remotePath: string): Promise<string | null> {
    await this.resolve()
    const conn = await link(this.host)

    // Handle glob patterns by using fs.find
    if (remotePath.includes('*')) {
      const dir = path.dirname(remotePath)
      const pattern = path.basename(remotePath).replace(/\*/g, '')
      const findResult = await conn.send('fs.find', { path: dir, name: pattern, maxDepth: 2 })
      if (!findResult.ok || !(findResult.files as string[])?.length) return null
      remotePath = (findResult.files as string[])[0]
    }

    // Big-file path (ALL hosts, __local__ included): stat first, chunk when
    // large. stat failures (old daemon without fs.stat / transient) fall
    // through to plain fs.read — no behavior regression for small files or
    // old daemons.
    let st: FileIdentity | null
    try {
      st = await this.stat(remotePath)
    } catch {
      return this.readFilePlain(conn, remotePath) // stat unavailable: plain read, unshared
    }
    if (st === null) return null // definitive ENOENT
    const at = st
    // A reader of the same file as it stands now joins a read already moving it
    // (shareRead): the transcript sweep and an open history once read one 3 MB
    // file side by side on a slow link, each at half its speed.
    return this.shareRead('file', remotePath, at, async () => {
      if (at.size <= DaemonFileReader.CHUNK_THRESHOLD) return this.readFilePlain(conn, remotePath)
      try {
        return await this.readFileChunked(remotePath, at.size)
      } catch (err) {
        // A byte-ceiling rejection MUST propagate: falling through to the plain
        // fs.read below would perform the very unbounded whole-file read the
        // ceiling exists to prevent (and blow the ws maxPayload besides).
        if (isByteCeilingError(err)) throw err
        return this.readFilePlain(conn, remotePath) // no fs.readRange (old daemon): plain read
      }
    })
  }

  private async readFilePlain(conn: Awaited<ReturnType<typeof link>>, remotePath: string): Promise<string | null> {
    const result = await conn.send('fs.read', { path: remotePath, encoding: 'utf-8' })
    if (result.ok) return result.data as string

    // Distinguish "file doesn't exist" (null) from RPC/transport failure (throw).
    // The daemon tags ENOENT in the error message (see cmdFsRead). ENOTFILE
    // (FIFO/dir/socket — the daemon refuses to open non-regular files) also
    // maps to null: there IS no text content, same caller semantics as absent.
    // Any other failure mode means the caller should NOT fall back to
    // glob/find, because the daemon itself is unhealthy.
    const errMsg = typeof result.error === 'string' ? result.error : ''
    if (/ENOENT|ENOTFILE|no such file/i.test(errMsg)) return null
    throw new Error('fs.read transport failure: ' + (errMsg || 'unknown'))
  }

  /**
   * A small file's exact bytes (null when absent), for callers that hash what
   * they read and hand the hash back as a write precondition: decoding to a
   * string first would make a file with one stray non-UTF-8 byte unwritable
   * forever, its hash never matching the daemon's. Throws with 'EFBIG' in the
   * message when the file is larger than `maxBytes`, after a stat and before
   * any byte crosses the tunnel.
   */
  async readFileBytes(remotePath: string, maxBytes: number): Promise<Buffer | null> {
    await this.resolve()
    const conn = await link(this.host)
    const st = await this.stat(remotePath)
    if (st === null) return null
    if (st.size > maxBytes) {
      throw new Error(`file is ${st.size} bytes, larger than the ${maxBytes}-byte limit for this read (EFBIG)`)
    }
    if (st.size > DaemonFileReader.CHUNK_THRESHOLD) {
      const chunks: Buffer[] = []
      let offset = 0
      for (;;) {
        const part = await this.readRangeBytes(remotePath, offset, DaemonFileReader.CHUNK_SIZE)
        if (part === null) return null
        chunks.push(part.buf)
        offset += part.buf.length
        if (part.eof) break
      }
      return Buffer.concat(chunks)
    }
    const result = await conn.send('fs.read', { path: remotePath, encoding: 'base64' })
    if (result.ok) return Buffer.from(result.data as string, 'base64')
    const errMsg = typeof result.error === 'string' ? result.error : ''
    if (/ENOENT|ENOTFILE|no such file/i.test(errMsg)) return null
    throw new Error('fs.read transport failure: ' + (errMsg || 'unknown'))
  }

  /**
   * Write a file's UTF-8 text via the daemon's `fs.write`.
   *
   * The daemon takes base64 so the payload survives the JSON frame byte-exact
   * (a raw utf-8 string in JSON is fine for text, but base64 keeps ONE encoding
   * path for every writer — see RemoteSessionManager's image/spill uploads).
   *
   * Callers are the FileViewer's save path, which caps content at 512 KB, so no
   * chunking is needed: one frame stays far under any proxy's limit. Throws on
   * both daemon-side rejection and transport failure — a save must never report
   * success for bytes that never landed (send() RESOLVES with {ok:false} on a
   * daemon error and only throws on transport death).
   */
  async writeFile(remotePath: string, content: string): Promise<void> {
    await this.resolve()
    const conn = await link(this.host)
    const result = await conn.send('fs.write', {
      path: remotePath,
      data: Buffer.from(content, 'utf-8').toString('base64'),
      encoding: 'base64',
    })
    if (!result.ok) {
      const errMsg = typeof result.error === 'string' ? result.error : 'unknown'
      throw new Error('fs.write failed: ' + errMsg)
    }
  }

  /**
   * Replace a file atomically, conditional on what the caller last read
   * ('fs-write-atomic-v1'): the daemon writes a temp sibling and renames it over
   * the target, after checking the target's sha256 still equals `expectSha256`
   * ('absent' for a file that must not exist yet). Used for files another
   * process also rewrites (an engine's own settings file, hot-reloaded by its
   * running CLIs): a torn write would be read as invalid JSON, an unconditional
   * one would clobber a concurrent edit. Rejects with a message containing
   * 'EMODIFIED' when the guard fails, so callers can re-read and retry.
   */
  async writeFileAtomic(remotePath: string, content: string, expectSha256: string): Promise<void> {
    await this.resolve()
    const conn = await link(this.host)
    // Stricter than mutateConnection(): UNKNOWN capabilities refuse too. A daemon
    // that predates the option ignores it, writes plainly and answers ok, and
    // since it also predates `~` expansion on fs.write, that plain write lands in
    // a literal './~' directory. Refusing is the only honest answer until the
    // handshake has said which daemon this is.
    if (!conn.capabilitiesKnown) {
      throw new Error(`The Walnut server on ${this.host} has not finished its handshake yet. Try again in a moment.`)
    }
    if (!needCapability(conn, 'fs-write-atomic-v1')) {
      throw new DaemonNeedsUpgradeError(this.host, 'fs-write-atomic-v1')
    }
    const result = await conn.send('fs.write', {
      path: remotePath,
      data: Buffer.from(content, 'utf-8').toString('base64'),
      encoding: 'base64',
      atomic: true,
      expectSha256,
    })
    if (!result.ok) {
      const errMsg = typeof result.error === 'string' ? result.error : 'unknown'
      throw new Error('fs.write failed: ' + errMsg)
    }
    // A current daemon always echoes the hash of what it wrote; its absence means
    // the option was silently ignored, which the gate above should make impossible.
    if (typeof result.sha256 !== 'string') {
      throw new DaemonNeedsUpgradeError(this.host, 'fs-write-atomic-v1')
    }
  }

  /**
   * Keep a file Walnut created inside a git checkout out of the repo, via the
   * daemon's `git.ensureExcluded` ('git-exclude-v1'): appends it to
   * .git/info/exclude unless git already ignores it. 'unavailable' on a daemon
   * that predates the command, so the caller can say so instead of assuming.
   */
  async ensureGitExcluded(cwd: string, filePath: string): Promise<'added' | 'already' | 'not-a-repo' | 'unavailable'> {
    await this.resolve()
    const conn = await link(this.host)
    if (!conn.capabilitiesKnown || !needCapability(conn, 'git-exclude-v1')) return 'unavailable'
    const result = await conn.send('git.ensureExcluded', { cwd, path: filePath })
    if (!result.ok) {
      throw new Error('git.ensureExcluded failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
    const outcome = result.outcome
    return outcome === 'added' || outcome === 'already' || outcome === 'not-a-repo' ? outcome : 'unavailable'
  }

  // ── Mutation family ('fs-mutate-v1') ──
  //
  // Every one of these is HOST work: the daemon owns the file descriptors and
  // runs the input floor (absolute, no '.'/'..' segment, not '/' or HOME, ≥2
  // segments) plus the never-clobber checks itself — only the small verdict
  // crosses the tunnel. A KNOWN missing capability is refused up front, because
  // "unknown command: fs.rename" in a UI toast tells the user nothing.

  /**
   * Resolve the connection for a mutating command, refusing a daemon we KNOW is
   * too old.
   *
   * Unknown capabilities (`hello` not answered yet, or it failed) is not the same
   * thing as a missing one, and treating it as one produced advice that could
   * never help: a 501 "upgrade the daemon and try again" for a connection that
   * simply hadn't finished handshaking. So assume capable and let the RPC decide
   * — the same posture daemon-connection.ts takes elsewhere (`if (this._capabilities
   * && !this.hasCapability(…))`). A genuinely old daemon answers "unknown
   * command", which the HTTP edge maps to daemon_needs_upgrade for real.
   */
  private async mutateConnection() {
    await this.resolve()
    const conn = await link(this.host)
    if (conn.capabilitiesKnown && !needCapability(conn, 'fs-mutate-v1')) {
      throw new DaemonNeedsUpgradeError(this.host)
    }
    return conn
  }

  async readCostState(sessionId: string, cwd?: string, timeoutMs = 30_000): Promise<{ totalCostUsd: number } | null> {
    await this.resolve()
    const conn = await link(this.host)
    if (!needCapability(conn, 'usage-scan-v1')) return null
    const reply = await conn.send('usage.costState', { sid: sessionId, cwd }, timeoutMs)
    if (!reply.ok) throw new Error(String(reply.error ?? 'Cost state read failed'))
    return reply.result as { totalCostUsd: number } | null
  }

  /**
   * One session's per-request usage, folded on its host (session-cost-v1). Null on a daemon without it.
   *
   * `byDay` asks for buckets split by local day; it is sent only to a daemon with
   * 'session-cost-day-v1' (an older one would ignore it and answer undivided). The
   * answer is day-split exactly when the scan carries `byDay: { timeZone }` (the zone
   * the host counted in, UTC when it did not know the asked one); without it, read
   * the buckets as undivided.
   */
  async readSessionCost(params: { sessionId: string; engine: string; cwd?: string; thresholds: number[]; byDay?: { timeZone: string } }, timeoutMs = 25_000): Promise<unknown | null> {
    await this.resolve()
    const conn = await link(this.host)
    await conn.connect()
    if (!conn.hasCapability('session-cost-v1')) return null
    const byDay = params.byDay && conn.hasCapability('session-cost-day-v1') ? { byDay: { timeZone: params.byDay.timeZone } } : {}
    const reply = await conn.send('usage.sessionCost', { sid: params.sessionId, engine: params.engine, cwd: params.cwd, thresholds: params.thresholds, ...byDay }, timeoutMs)
    if (!reply.ok) throw new Error(String(reply.error ?? 'Session usage read failed'))
    return reply.result ?? null
  }

  /**
   * One page of the Codex runs no Walnut session started, read on the host from Codex's own
   * rollout files (codex-outside-v1; null on a daemon without it). Newest first: ask again
   * with the answer's `next` as `cursor` until it has none.
   */
  async readCodexOutside(params: { thresholds: number[]; byDay: { timeZone: string }; known: string[]; since?: string; cursor?: string; budgetMs?: number }, timeoutMs = 40_000): Promise<unknown | null> {
    await this.resolve()
    const conn = await link(this.host)
    await conn.connect()
    if (!needCapability(conn, 'codex-outside-v1')) return null
    const reply = await conn.send('usage.codexOutside', params, timeoutMs)
    if (!reply.ok) throw new Error(String(reply.error ?? 'Codex usage read failed'))
    return reply.result ?? null
  }

  /** Rename/move a path. The daemon refuses an existing target (EEXIST). */
  async renamePath(from: string, to: string): Promise<void> {
    const conn = await this.mutateConnection()
    const result = await conn.send('fs.rename', { from, to })
    if (!result.ok) {
      throw new Error('fs.rename failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
  }

  /**
   * Delete a path. A directory needs `recursive` or the daemon says EISDIR.
   *
   * `timeoutMs` exists because a recursive delete of a big tree outruns
   * `conn.send`'s 30s default, and that rejection used to be reported to the user
   * as a failure WHILE the daemon went on to finish deleting. Callers that can
   * wait pass a long timeout and answer "still working" on their own clock.
   */
  async removePath(remotePath: string, recursive: boolean, timeoutMs?: number): Promise<void> {
    const conn = await this.mutateConnection()
    const result = await conn.send('fs.rm', { path: remotePath, recursive }, timeoutMs)
    if (!result.ok) {
      throw new Error('fs.rm failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
  }

  /** Copy a file or directory tree. The daemon refuses an existing target.
   *  `timeoutMs`: same unbounded-tree reasoning as removePath. */
  async copyPath(from: string, to: string, timeoutMs?: number): Promise<void> {
    const conn = await this.mutateConnection()
    const result = await conn.send('fs.copy', { from, to }, timeoutMs)
    if (!result.ok) {
      throw new Error('fs.copy failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
  }

  /** Make a directory and its parents; an existing one is fine. */
  async ensureDir(remotePath: string): Promise<void> {
    await this.resolve()
    const conn = await link(this.host)
    const result = await conn.send('fs.mkdir', { path: remotePath })
    if (!result.ok) {
      throw new Error('fs.mkdir failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
  }

  /** Create ONE directory; an existing one is an EEXIST, not a silent no-op. */
  async mkdirExclusive(remotePath: string): Promise<void> {
    const conn = await this.mutateConnection()
    const result = await conn.send('fs.mkdir', { path: remotePath, exclusive: true })
    if (!result.ok) {
      throw new Error('fs.mkdir failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
  }

  /** Create an EMPTY file, refusing to overwrite an existing one (flag 'wx'). */
  async createEmptyFile(remotePath: string): Promise<void> {
    const conn = await this.mutateConnection()
    const result = await conn.send('fs.write', {
      path: remotePath, data: '', encoding: 'utf-8', exclusive: true,
    })
    if (!result.ok) {
      throw new Error('fs.write failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
  }

  // ── Git file history ('git-file-history-v1') ──
  //
  // Both are HOST work: git and the file must be on the same machine, so the
  // daemon runs the invocation and only the commit list / one version's text
  // crosses the tunnel. Capability-checked FIRST for the same reason as the
  // mutation family: "unknown command: git.fileLog" tells the user nothing,
  // while DaemonNeedsUpgradeError lets the route answer "git history needs a
  // daemon upgrade on this host" and keep serving Walnut's own snapshots.

  private async gitHistoryConnection() {
    await this.resolve()
    const conn = await link(this.host)
    if (conn.capabilitiesKnown && !needCapability(conn, 'git-file-history-v1')) {
      throw new DaemonNeedsUpgradeError(this.host, 'git-file-history-v1')
    }
    return conn
  }

  /** Commits that touched one file, newest first. repoRoot null = not a git repo. */
  async gitFileLog(
    cwd: string,
    remotePath: string,
    limit?: number,
  ): Promise<{ repoRoot: string | null; commits: FileGitCommit[] }> {
    const conn = await this.gitHistoryConnection()
    const result = await conn.send('git.fileLog', {
      cwd, path: remotePath, ...(limit !== undefined ? { limit } : {}),
    })
    if (!result.ok) {
      throw new Error('git.fileLog failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
    return {
      repoRoot: typeof result.repoRoot === 'string' ? result.repoRoot : null,
      commits: Array.isArray(result.commits) ? result.commits as FileGitCommit[] : [],
    }
  }

  /** One file's content at one commit. Throws when git has no such object. */
  async gitFileShow(cwd: string, remotePath: string, sha: string): Promise<string> {
    const conn = await this.gitHistoryConnection()
    const result = await conn.send('git.fileShow', { cwd, path: remotePath, sha })
    if (!result.ok) {
      throw new Error('git.fileShow failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
    }
    return typeof result.content === 'string' ? result.content : ''
  }

  /**
   * Read [start, EOF) of a remote file in CHUNK_SIZE fs.readRange calls.
   * Byte-exact: chunks are reassembled as bytes THEN utf-8 decoded (a range
   * boundary can split a multi-byte char). Old daemons without fs.readRange
   * throw — callers see the same transport-failure contract as fs.read.
   * `start` > 0 is the incremental turn-delta path (read only appended bytes).
   */
  async readFileRange(remotePath: string, start: number, at?: FileIdentity): Promise<{ content: string; fileSize: number } | null> {
    const res = await this.readFileRangeBuffer(remotePath, start, at)
    return res === null ? null : { content: res.buf.toString('utf-8'), fileSize: res.fileSize }
  }

  /**
   * readFileRange's bytes, undecoded: a caller that keeps byte offsets (the tail
   * window, history-tail-window.ts) must never count a decoded string, which turns
   * a character cut at either end into a replacement of another length.
   *
   * `at`, the caller's stat of the file: a read of the same range of the file as it
   * stands then joins one already in flight (shareRead) instead of moving the bytes
   * again. The buffer is then shared: a caller never writes into it.
   */
  async readFileRangeBuffer(remotePath: string, start: number, at?: FileIdentity): Promise<{ buf: Buffer; fileSize: number } | null> {
    if (at) return this.shareRead(`range:${start}`, remotePath, at, () => this.readFileRangeBufferOnce(remotePath, start))
    return this.readFileRangeBufferOnce(remotePath, start)
  }

  /**
   * fs-read-range-gz-v1: on another host a range comes gzipped (a JSONL packs 2 to 4 times),
   * and what an older page or a whole read of a large transcript spends its time on is
   * moving those bytes over the tunnel. The local daemon gains nothing from it.
   */
  private rangeGz(conn: { hasCapability?: (cap: string) => boolean }): { gz?: true } {
    const remote = this.host !== '__local__' && !isSelfHost(this.host)
    return remote && conn.hasCapability?.('fs-read-range-gz-v1') === true ? { gz: true } : {}
  }

  /**
   * One fs.readRange on `conn`, the link this read took (link(), with every refusal it makes: a
   * host replica's `__local__` is the leader's machine, never this one). When that link is to the
   * process manager inside this process, its bytes come back as read (DaemonConnection
   * readRangeInProcess: no frame, no base64, the same gates and deadline); over any other link the
   * command's frame, as always.
   */
  private async rangeOnce(conn: Awaited<ReturnType<typeof link>>, remotePath: string, start: number, length: number): Promise<{ buf: Buffer; fileSize: number; eof: boolean } | null> {
    const own = typeof conn.readRangeInProcess === 'function' ? await conn.readRangeInProcess({ path: remotePath, start, length }) : null
    if (own) {
      if (!own.ok) {
        if (/ENOENT|ENOTFILE|no such file/i.test(own.error)) return null
        throw new Error('fs.readRange transport failure: ' + (own.error || 'unknown'))
      }
      return { buf: own.bytes, fileSize: own.fileSize, eof: own.eof || own.bytes.length === 0 }
    }
    const res = await conn.send('fs.readRange', { path: remotePath, start, length, ...this.rangeGz(conn) })
    if (!res.ok) {
      const errMsg = typeof res.error === 'string' ? res.error : ''
      if (/ENOENT|ENOTFILE|no such file/i.test(errMsg)) return null
      throw new Error('fs.readRange transport failure: ' + (errMsg || 'unknown'))
    }
    const bytesRead = (res.bytesRead as number) ?? 0
    return {
      buf: bytesRead > 0 ? await rangeBytes(res, bytesRead) : Buffer.alloc(0),
      fileSize: (res.fileSize as number) ?? 0,
      eof: Boolean(res.eof) || bytesRead === 0,
    }
  }

  private async readFileRangeBufferOnce(remotePath: string, start: number): Promise<{ buf: Buffer; fileSize: number } | null> {
    await this.resolve()
    const conn = await link(this.host)
    const chunks: Buffer[] = []
    let offset = start
    let fileSize = 0
    let totalBytes = 0
    // Ceiling is on bytes THIS call materializes, not on file size: a tail read of
    // a 200 MB file legitimately passes a large `start` and only pulls its window.
    const limit = DaemonFileReader.maxReadBytes()
    for (;;) {
      const res = await this.rangeOnce(conn, remotePath, offset, DaemonFileReader.CHUNK_SIZE)
      if (res === null) return null
      fileSize = res.fileSize || fileSize
      const bytesRead = res.buf.length
      if (bytesRead > 0) {
        chunks.push(res.buf)
        offset += bytesRead
        totalBytes += bytesRead
        if (totalBytes > limit) {
          // Free the partial buffers before throwing — the whole point is to not
          // hold this much at once.
          chunks.length = 0
          log.session.warn('DaemonFileReader: read exceeded the byte ceiling — refusing', {
            host: this.host, path: remotePath, start, fileSize, limit, readSoFar: totalBytes,
          })
          throw byteCeilingError(limit, remotePath, fileSize)
        }
      }
      if (res.eof || bytesRead === 0) break
    }
    // Drop the chunk refs first, so the peak is the joined buffer + the string
    // (decoded by readFileRange) rather than chunks + buffer + string.
    const joined = Buffer.concat(chunks)
    chunks.length = 0
    return { buf: joined, fileSize }
  }

  /**
   * Read one raw byte window [start, start+length) via fs.readRange.
   * Returns bytes UNDECODED (video/binary serving must never utf-8 decode).
   * Callers loop this primitive; length should stay ≤ CHUNK_SIZE so no single
   * WS frame can trip the corp-proxy kill described above.
   */
  async readRangeBytes(
    remotePath: string,
    start: number,
    length: number,
  ): Promise<{ buf: Buffer; fileSize: number; eof: boolean } | null> {
    await this.resolve()
    return this.rangeOnce(await link(this.host), remotePath, start, length)
  }

  private async readFileChunked(remotePath: string, size: number): Promise<string | null> {
    // Fail fast: size is already known here, so reject before spending a
    // concurrency slot and 32 MB of transfer on a read that cannot complete.
    const limit = DaemonFileReader.maxReadBytes()
    if (size > limit) {
      // Debug, not warn: a refusal known from the size alone is the designed
      // answer, not a fault. Every whole-file caller of a transcript degrades on
      // it (a bounded tail, a host-local probe) and logs that choice itself; as a
      // warn it ran 1,500 to 2,200 times a day for a few long sessions (2026-11-13).
      log.session.debug('DaemonFileReader: whole-file read exceeds the byte ceiling — refusing', {
        host: this.host, path: remotePath, fileSize: size, limit,
      })
      throw byteCeilingError(limit, remotePath, size)
    }
    await DaemonFileReader.acquireFullReadSlot()
    try {
      const result = await this.readFileRange(remotePath, 0)
      if (result === null) return null
      log.session.info('DaemonFileReader: chunked read complete', {
        host: this.host, path: remotePath, fileSize: result.fileSize, chars: result.content.length, statSize: size,
      })
      return result.content
    } finally {
      DaemonFileReader.releaseFullReadSlot()
    }
  }

  /**
   * Stat a remote file via the daemon. Returns mtime/size, null if missing.
   * Throws on transport/RPC failure (caller should fall back to non-cached path).
   * Requires the daemon to implement `fs.stat` — old daemons return "unknown
   * command" which we treat as a transport failure, forcing the caller to
   * skip the cache and do a full read.
   */
  async stat(remotePath: string): Promise<{ mtimeMs: number; size: number; epoch?: string } | null> {
    await this.resolve()
    const conn = await link(this.host)
    const result = await conn.send('fs.stat', { path: remotePath })
    if (result.ok) {
      if (!result.exists) return null
      // epoch (dev:ino:birthtimeMs) identifies the file INCARNATION — same
      // formula as the daemon's streamEpochOf. Absent on pre-epoch daemons.
      const epoch = typeof result.dev === 'number' && typeof result.ino === 'number'
        && typeof result.birthtimeMs === 'number'
        ? `${result.dev}:${result.ino}:${Math.floor(result.birthtimeMs)}`
        : undefined
      return {
        mtimeMs: result.mtimeMs as number, size: result.size as number,
        ...(epoch !== undefined ? { epoch } : {}),
      }
    }
    throw new Error('fs.stat failed: ' + (typeof result.error === 'string' ? result.error : 'unknown'))
  }

  async listDir(remotePath: string): Promise<string[]> {
    await this.resolve()
    const conn = await link(this.host)
    const result = await conn.send('fs.ls', { path: remotePath })
    return result.ok ? (result.entries as { name: string }[]).map(e => e.name) : []
  }

  /** listDir that throws when the folder cannot be read (listDir answers [] then). */
  async listDirStrict(remotePath: string): Promise<string[]> {
    await this.resolve()
    const conn = await link(this.host)
    const result = await conn.send('fs.ls', { path: remotePath })
    if (!result.ok) throw new Error(`could not list ${remotePath}: ${String((result as { error?: unknown }).error ?? 'fs.ls failed')}`)
    return (result.entries as { name: string }[]).map(e => e.name)
  }

  /**
   * listDir with per-file size/mtimeMs (fs.ls detail:true). Old daemons ignore
   * the flag and return entries without size — callers must treat a missing
   * size as "unknown, assume changed".
   */
  async listDirDetailed(remotePath: string): Promise<Array<{ name: string; type: string; size?: number; mtimeMs?: number }>> {
    await this.resolve()
    const conn = await link(this.host)
    const result = await conn.send('fs.ls', { path: remotePath, detail: true })
    if (!result.ok) return []
    return result.entries as Array<{ name: string; type: string; size?: number; mtimeMs?: number }>
  }

  /**
   * Locate a session JSONL's absolute path via fs.find WITHOUT reading it.
   * One RPC per search root (claude-config-dir.ts) — used by callers that want
   * to stat/range-read afterwards (e.g. the session-changes incremental cache
   * for hashed-cwd sessions, where a full read just to learn the path would
   * defeat the point). With the session's `cwd`, a long one's folder (its name
   * ends in a hash) is looked for first among the folders named like it
   * (`dirPrefix`); a Walnut server that predates it ignores it and walks all.
   */
  async findSessionPath(sessionId: string, timeoutMs?: number, walked?: FindWalked, cwd?: string): Promise<string | null> {
    await this.resolve()
    const conn = await link(this.host)
    const dirPrefix = cwd ? sessionFolderPrefix(cwd) : undefined
    // The resolved transcripts root first (the local CLAUDE_CONFIG_DIR), then the
    // default one, which a daemon walks together with its own CLAUDE_CONFIG_DIR.
    for (const root of claudeProjectsSearchRoots(this.host)) {
      const result = await conn.send('fs.find', {
        path: root,
        name: sessionId + '.jsonl',
        maxDepth: TRANSCRIPT_FIND_DEPTH,
        ...(dirPrefix ? { dirPrefix } : {}),
      }, timeoutMs)
      if (walked) {
        walked.roots++
        // An older Walnut server does not count the folders its find read.
        if (typeof result.dirs === 'number') walked.dirs = (walked.dirs ?? 0) + result.dirs
      }
      if (result.ok && (result.files as string[])?.length) return (result.files as string[])[0]
    }
    return null
  }

  /**
   * The transcript at its own path for `cwd` (where the CLI writes it, in every
   * transcripts root), with no search: its path, null when every root exists and
   * holds no file there, undefined when that cannot be told (a long cwd's hashed
   * folder, a missing root, a stat that fails). A few stats, never a walk.
   */
  async ownSessionPath(sessionId: string, cwd: string, timeoutMs?: number): Promise<string | null | undefined> {
    return this.transcriptLookup(sessionId, cwd, timeoutMs, false)
  }

  /**
   * Whether the CLI ever wrote this conversation on the host, for its `cwd`: its
   * path, null only when it is proven absent, undefined when that cannot be told.
   * Proven absent: every transcripts root exists, the transcript's own path (where
   * the CLI writes it for this cwd, through any symlink) is ENOENT, and a find over
   * the roots holds no copy. A root that is missing (a host reinstalled), a stat or
   * a find that fails or times out, proves nothing: a find skips symlinked folders
   * and unreadable ones and still answers ok (2026-11-05 review).
   */
  async probeSessionPath(sessionId: string, cwd: string, timeoutMs?: number): Promise<string | null | undefined> {
    return this.transcriptLookup(sessionId, cwd, timeoutMs, true)
  }

  /** Both lookups on one link: the own path in every root, then (with `find`) a walk of the roots. */
  private async transcriptLookup(sessionId: string, cwd: string, timeoutMs: number | undefined, find: boolean): Promise<string | null | undefined> {
    // A long cwd's folder carries a hash this side cannot compute: its own path is unknown.
    if (!isSafeForProjectEncoding(cwd)) return undefined
    try {
      await this.resolve()
      const conn = await link(this.host)
      const roots = claudeProjectsSearchRoots(this.host)
      for (const root of roots) {
        const rootStat = await conn.send('fs.stat', { path: root }, timeoutMs)
        if (!rootStat.ok || !rootStat.exists) return undefined
        const own = path.posix.join(root, encodeProjectPath(cwd), `${sessionId}.jsonl`)
        const ownStat = await conn.send('fs.stat', { path: own }, timeoutMs)
        if (!ownStat.ok) return undefined
        if (ownStat.exists) return own
        // An archive's manifest there proves the CLI wrote it, even while its files are only in
        // remote storage and could not be fetched: never absent (transcript-archive.ts).
        if (find) {
          const kept = await conn.send('fs.stat', { path: own.slice(0, -'.jsonl'.length) + ARCHIVE_MANIFEST_SUFFIX }, timeoutMs)
          if (!kept.ok || kept.exists) return undefined
        }
      }
      if (!find) return null
      for (const root of roots) {
        const result = await conn.send('fs.find', { path: root, name: sessionId + '.jsonl', maxDepth: TRANSCRIPT_FIND_DEPTH }, timeoutMs)
        if (!result.ok) return undefined
        if ((result.files as string[] | undefined)?.length) return (result.files as string[])[0]
      }
      return null
    } catch {
      return undefined
    }
  }

  /**
   * Whether a session's own stream file on the host shows its CLI held a
   * conversation: an assistant or result line of its own. `streamPaths` are the
   * daemon's candidates (daemonStreamPathCandidates). false only when every one is
   * absent or read whole with no such line; undefined when that cannot be told (a
   * failed stat or read, a file too large to read here). A transcript the probe
   * cannot find proves nothing about a session whose stream answered: a CLI with
   * another config dir, or a stand-in CLI that writes none (2026-11-06: a side
   * thread's follow-up started fresh and its first answer was wiped).
   */
  async streamHeldConversation(streamPaths: string[], timeoutMs?: number): Promise<boolean | undefined> {
    try {
      await this.resolve()
      const conn = await link(this.host)
      for (const p of streamPaths) {
        const st = await conn.send('fs.stat', { path: p }, timeoutMs)
        if (!st.ok) return undefined
        if (!st.exists) continue
        if (typeof st.size !== 'number' || st.size > STREAM_EVIDENCE_MAX_BYTES) return undefined
        if (st.size === 0) continue
        const read = await conn.send('fs.read', { path: p, encoding: 'utf-8' }, timeoutMs)
        if (!read.ok || typeof read.data !== 'string') return undefined
        if (streamTextHeldConversation(read.data)) return true
      }
      return false
    } catch {
      return undefined
    }
  }

  /**
   * Search for a session JSONL file under the Claude projects dir using fs.find.
   * Returns { content, path } if found, null otherwise. Path is the full
   * remote path where the file was located (useful for caching so we don't
   * have to search again next time).
   */
  async findSession(sessionId: string, cwd?: string): Promise<{ content: string; path: string } | null> {
    const filePath = await this.findSessionPath(sessionId, undefined, undefined, cwd)
    if (!filePath) return null
    // Read via readFile so whale files chunk through fs.readRange. This is the
    // HOT path for hashed-cwd sessions (encoded cwd >200 chars → no exactPath →
    // glob dir contains '*' → fs.find ENOENTs → findSession): the incident whale
    // (inc-1783532915925) reached its 11.4MB one-frame fs.read HERE, not in
    // readFile — chunking only there left this path un-fixed.
    const content = await this.readFile(filePath)
    return content !== null ? { content, path: filePath } : null
  }

  /**
   * Batch-read all subagent JSONL files from a remote directory.
   * Returns a Map<filename, content>.
   */
  async batchReadSubagents(remoteDirPath: string): Promise<Map<string, string>> {
    await this.resolve()
    const conn = await link(this.host)
    const result = new Map<string, string>()

    const lsResult = await conn.send('fs.ls', { path: remoteDirPath })
    if (!lsResult.ok) return result

    const files = (lsResult.entries as { name: string; type: string }[])
      .filter(e => e.type === 'file' && e.name.startsWith('agent-') && e.name.endsWith('.jsonl'))

    for (const f of files) {
      // Route through readFile so whale subagent JSONLs chunk too (observed
      // 9.9MB on inc-1783842393500's session — same one-frame fs.read class).
      try {
        const content = await this.readFile(remoteDirPath + '/' + f.name)
        if (content) result.set(f.name, content)
      } catch { /* skip unreadable file — matches old skip-on-error behavior */ }
    }

    return result
  }
}

// What the memory ledger's burst line names as in flight (observability/memory-ledger.ts).
registerBurstContext('daemonReads', () => DaemonFileReader.readsInFlightNow())
