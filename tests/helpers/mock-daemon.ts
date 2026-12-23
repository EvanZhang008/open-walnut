/**
 * MockDaemon — Local WebSocket server implementing the walnut-daemon protocol.
 *
 * Used by tests to exercise RemoteSessionManager without SSH.
 * Spawns mock-claude.mjs for Claude CLI simulation, polls JSONL output,
 * and streams events via WebSocket — same behavior as the real daemon.
 *
 * Usage:
 *   const daemon = await createMockDaemon()
 *   // pass `ws://localhost:${daemon.port}` as directWsUrl to RemoteSessionManager
 *   await daemon.stop()
 */

import { WebSocketServer, WebSocket } from 'ws'
import { spawn, execSync, execFile, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { createServer } from 'node:net'
import { writeFifoLine } from './mock-fifo-write.mjs'
import { createAcpDaemon, type AcpStartParams } from '../../src/providers/acp-daemon.js'
import { ADVERTISED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'
import { decodeWritePartFrame, isWritePartFrame, WRITE_PART_RAW_CAPABILITY } from '../../src/providers/write-part-frame.js'
import { FRAME_CHUNKS_CAPABILITY, FrameChunkAssembler, isChunkFrame } from '../../src/providers/frame-chunks.js'
import { unpackReplicaSyncLists } from '../../src/providers/replica-sync-gz.js'
import { ARG_REF_TOKEN, ARG_REF_MIN_CHARS, argRefHash } from '../../src/providers/start-arg-refs.js'
import { createCliArgvFiles } from '../../src/providers/cli-argv-files-core.js'
import { lineFate } from '../../src/providers/line-fate-core.js'
import { resolveAgentCommand } from '../../src/providers/agent-command-map.js'
import { createTurnSnapshots, type TurnSnapshotExecFile, type TurnSnapshotFs } from '../../src/providers/turn-snapshot-core.js'
import { createTurnGuard } from '../../src/providers/turn-guard-core.js'
import { computeHostLocalChanges } from '../../src/providers/session-changes-core.js'
import { scanSessionCost } from '../../src/providers/session-cost-core.js'
import { createWorkspaceCore, type WorkspaceCoreDeps } from '../../src/providers/workspace-core.js'
import * as freshBase from '../../src/providers/workspace-fresh-base.js'
import { createDaemonPorts } from '../../src/providers/port-scan-core.js'
import { createMockHostReads, type MockHostReads } from './mock-daemon-host-reads.js'
import { createCronMetadataTracker } from '../../src/providers/daemon-cron-metadata.js'

/**
 * Capabilities this mock never declares, though the real daemon does: what the server sends under them
 * by itself, on every connect, has no answer here and nothing in a test reads it.
 * - 'host-replica-v1': the host's read copy of the notes, memory and skills (replica.sync, put, drop).
 *   Declared, every connect ran a round the mock answered "unknown command" ("host replica: round
 *   failed" three times a connect in the browser fixture, 2026-12-15); no test reads that copy, and a
 *   test that sends replica.* itself answers it (answerWith).
 */
export const NOT_MODELLED_CAPABILITIES: ReadonlySet<string> = new Set(['host-replica-v1'])
import { applyTriggersDelta } from '../../src/providers/trigger-check-core.js'
import { applyHostSliceDelta, type SliceShape } from '../../src/providers/host-slice-delta-core.js'
import zlib from 'node:zlib'
import { expandHome } from '../../src/providers/daemon-module-deps.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

interface DaemonSession {
  sid: string
  proc: ChildProcess | null
  pid: number | null
  pipePath: string
  jsonlPath: string
  pollTimer: ReturnType<typeof setInterval> | null
  /** The connection the poll timer streams this session's lines to (start / attach). */
  subscriber?: WebSocket | null
  offset: number
  exitCode: number | null
  /** Resolves once the CLI has exited and its `exit` event went out. */
  exited?: Promise<void>
  /**
   * This process's death was already reported (a refused write reaped it, or
   * simulateDeath). daemon-core's reapSession runs once per process (`state ===
   * 'dead'` returns), so the process's own exit, which this mock reports 100 ms
   * late, reports nothing more.
   */
  reaped?: boolean
  /** Where this process's stderr begins in the `.err` file (a resume appends to it). */
  stderrStart?: number
  /** The permission request the CLI waits on, answered on attach as the daemon does (seedSession). */
  pendingCtrl?: { reqId: string; toolName: string; request: Record<string, unknown>; receivedAt: number }
  /** The process itself has exited (its `exit` event fired). */
  procExited?: boolean
  /**
   * Report this process's end to its client: its last lines, then its exit, once. Run by the exit
   * timer, and first by a status that finds the process gone (cmdStatus), as the real daemon's
   * status reaps a process its kill check finds gone before it answers.
   */
  reportExit?: () => void
  /** The start's own line still going in: a send waits for it, as the real daemon's start gate holds one. */
  firstLine?: Promise<void>
}

/** The CLI reads its user lines from stdin (`--input-format stream-json`), as every real start does. */
function streamJsonInput(args: string[]): boolean {
  const i = args.indexOf('--input-format')
  return i >= 0 && args[i + 1] === 'stream-json'
}

/** A non-blocking FIFO write takes at most the pipe's free space (8192 bytes on macOS), so a
 *  longer line (a turn-end self-report prompt is ~9 KB) is written in pieces, as daemon-core's
 *  writeFifoFullyAsync does; one writeSync dropped the tail and the CLI never saw it.
 *  Synchronous, unlike the daemon's: a CLI that stops reading holds the fixture's loop up to 5 s,
 *  then the write answers EAGAIN with the line half written, as a dead reader would leave it.
 *  EPIPE (the reader closed after the open) is the CLI's death, as ENXIO: mock-fifo-write.mjs. */
const FIFO_WAIT_MS = 5_000

/** The end of a stream file's last complete line (0 when there is no file yet). */
function completeLineEnd(file: string): number {
  try {
    const buf = fs.readFileSync(file)
    return buf.lastIndexOf(0x0a) + 1
  } catch { return 0 }
}
type FifoWriteOutcome = ReturnType<typeof writeFifoLine>

/** writeFifoLine off the loop, for a start's own line: the CLI may still be booting, so the
 *  rest of a line past the pipe's free space waits for it to read, as the real daemon's boot-wait
 *  write does, without holding the fixture's loop (and the server in it). */
async function writeFifoFullyAsync(fd: number, buf: Buffer, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let off = 0
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EAGAIN' || Date.now() > deadline) throw err
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
}

/** Types of send fault that can be injected per-session. */
export type SendFault = 'ENXIO' | 'EAGAIN' | 'session_dead' | 'not_found' | null

export interface MockDaemonOptions {
  /** Mirror CLI capture files into the server's local stream fallback directory. */
  streamsDir?: string
  /** Reuse a fixture's durable ACP journals across daemon attach/restart. */
  acpStreamsDir?: string
  /**
   * Per-turn snapshots (turn-snapshot-core.ts) for repositories under this
   * root ONLY. Unset (every other test): the real core runs switched off, so
   * no test session ever writes hidden refs into a real repository.
   */
  turnSnapshotRoot?: string
  /** `usage.sessionCost` reads transcripts here (the real session-cost-core). Unset: the command answers "unknown". */
  claudeProjectsDir?: string
  codexHome?: string
  /** How late a CLI's own exit is reported (default 100 ms, so its last lines are on disk). */
  exitReportDelayMs?: number
  /**
   * The host's HOME: a `~/` path of an fs.* command expands against it, as the real daemon's does
   * (daemon-module-deps.ts expandHome), so a remote host's `~/.claude/projects/...` read finds the
   * test's transcripts. Unset: paths are taken as they come.
   */
  home?: string
}

/**
 * MockDaemon — implements the daemon WebSocket protocol locally.
 */
/** The daemon's pure argument helpers (inlineArgs writes nothing). */
const MOCK_ARGV = createCliArgvFiles({ fs, path, crypto, dir: '/nonexistent/mock-daemon-argv' })

export class MockDaemon {
  private wss: WebSocketServer | null = null
  private sessions = new Map<string, DaemonSession>()
  /** What getState's quiet check answers: true makes every session read busy (a turn open on the host). */
  notQuiet = false
  /** cli.holder (cli-holder-v1): sessions another process holds on this host (a terminal's `claude -r`), by pid. */
  heldElsewhere = new Map<string, number>()
  /** cli.holder: the Walnut the spawn journal names for a session, by sid. */
  journaledHomes = new Map<string, string>()
  /** When set, an attach answers it as its `currentOffset` (the real daemon's watcher position). */
  attachCursor: number | null = null
  /** The servers a session started (ports-v1): the real host scan, rooted at this mock's CLIs. */
  private ports = createDaemonPorts({
    agentPids: () => {
      const pids = new Map<number, string>()
      for (const [sid, s] of this.sessions) if (s.pid && s.pid > 1 && s.exitCode === null) pids.set(s.pid, sid)
      return pids
    },
    resolveSid: (raw) => raw,
    daemonPid: process.pid,
    // Its specs' fixture servers are plain python scripts no dev server names: dial them all.
    probeAny: true,
  })
  /** host.vitals and host.facts (advertised): the real cores, on this machine (mock-daemon-host-reads.ts). */
  private _hostReads: MockHostReads | null = null
  private get hostReads(): MockHostReads {
    return this._hostReads ??= createMockHostReads({
      dir: this.tmpDir,
      linked: () => (this.wss?.clients.size ?? 0) > 0,
      running: () => { let n = 0; for (const s of this.sessions.values()) if (s.pid && s.exitCode === null) n++; return n },
    })
  }
  private tmpDir: string
  private _port = 0
  private _fault: string | null = null
  private _cliCommand = MOCK_CLI
  private readonly exitReportDelayMs: number
  private _attachHistory: Array<{ sid: string; fromOffset: number }> = []
  private _startHistory: Array<{ sid: string; args: string[]; resume: boolean }> = []
  /** Roles clients announced with client.role ('client-role-v1'). */
  readonly clientRoles: string[] = []
  /** Active WS client connections — for broadcasting session_state events. */
  private _wsClients = new Set<WebSocket>()
  /** Per-session injected faults for cmdSend (strict-ack envelope). */
  private _sendFaults = new Map<string, SendFault>()
  /** The exit code an injected ENXIO reaps with (injectSendFault opts.exitCode). */
  private _sendFaultExitCodes = new Map<string, number>()
  /** Faults only the next user line takes, never a control write (injectSendFault opts.sendOnly). */
  private _sendOnlyFaults = new Set<string>()
  /** Spawn fault returned by every cmdStart until cleared (see injectStartFault). */
  private _startFault: string | null = null
  private _startFaultData: Record<string, unknown> | undefined
  /** Command names to silently swallow (no reply) — one-shot each; forces a
   *  client-side command timeout (bulk-channel self-heal tests). */
  private _swallowNext = new Set<string>()
  /** Commands whose next frames are answered `ok: false` with this error, as many times as asked. */
  private _refuseNext = new Map<string, { error: string; times: number }>()
  /** `<cmd>\u0000<sid>` pairs swallowed every time until released (holdCommandsFor). */
  private _held = new Set<string>()
  /** Sessions flagged as dead via simulateDeath — exitCode returned in session_dead replies. */
  private _deadSessions = new Map<string, number>()
  /** Command log for test assertions. `connIndex` = arrival socket (0-based,
   *  connection order) so bulk-channel tests can assert routing. */
  private _commandHistory: Array<{ cmd: string; payload: Record<string, unknown>; timestamp: number; connIndex: number; wireBytes?: number; wireArgs?: unknown[] }> = []
  /** Copies of start arguments, by hash, as a real daemon keeps them (start-arg-refs-v1). */
  private _argRefs = new Map<string, string>()
  private _triggersPushHash: string | null = null
  private _triggersCount = 0
  /** The set as it came under _triggersPushHash (triggers-delta-v1 makes the next set from it). */
  private _triggersRaw: unknown[] = []
  /** The sets the daemon holds now, in the order they were taken. */
  readonly triggerSets: unknown[][] = []
  private _triggersOn = false
  /** Answer triggers.configure (and its probe) instead of "unknown command". */
  enableTriggers(): void { this._triggersOn = true }
  private _triggersDeltaFails = false
  /** Refuse every delta with an error, as a daemon that cannot read one would. */
  failTriggerDeltas(): void { this._triggersDeltaFails = true }
  /** Another link of this daemon pushed another set: the one this link pushed is no longer held. */
  replaceHeldTriggers(name: string, set: unknown[]): void { this._triggersPushHash = name; this._triggersRaw = set; this._triggersCount = set.length }
  /** Capabilities `hello` leaves out (a test models an older daemon). */
  private _omitCapabilities = new Set<string>()
  omitCapabilities(caps: string[]): void { this._omitCapabilities = new Set(caps) }
  private _helloUnknown = false
  /** `hello` answers "unknown command: hello" and the socket stays open, as a daemon from before hello does. */
  answerHelloAsUnknown(): void { this._helloUnknown = true }
  /** Every frame a client sent, as it came: binary (a write-part frame) or text, the command it named, its bytes (an fs.writePart text frame's own text). */
  private _frames: Array<{ kind: 'binary' | 'text'; cmd: string | null; bytes: number; text?: string; chunks?: number }> = []
  getFramesFor(cmd: string): Array<{ kind: 'binary' | 'text'; cmd: string | null; bytes: number; text?: string; chunks?: number }> {
    return this._frames.filter((f) => f.cmd === cmd)
  }
  /** User lines cmdSend actually wrote to a live FIFO. A `send` in the command
   *  log may have failed (ENXIO once the CLI exited) and been retried, so the
   *  log alone over-counts deliveries. Cleared with the command log. */
  private _fifoWrites: Array<{ sid: string; message: string; timestamp: number }> = []
  /** send-dedupe-v1: the daemon's write records (one JSON line per whole line
   *  written, as daemon-core keeps in `<stream>.lines`), per session. */
  private _lineRecords = new Map<string, string>()
  /** Connection-order index per live socket (never reused). */
  private _connIndices = new WeakMap<WebSocket, number>()
  private _connSeq = 0
  /** Stable instance id reported by `hello` (daemon-identity checks); newProcess() mints another. */
  private _instanceId = `mock-${crypto.randomBytes(4).toString('hex')}`
  get instanceId(): string { return this._instanceId }
  /** The real cron tracker (daemon-cron-metadata.ts), fed no CLI lines: it answers cron.metadata. */
  private cronMetadata = createCronMetadataTracker({ epoch: this._instanceId, changed: () => {} })
  /** The next `hello`, on every socket, answers as a new daemon process would (a restart or an update). */
  newProcess(): void { this._instanceId = `mock-${crypto.randomBytes(4).toString('hex')}` }
  /** When true, `hello` reports a DIFFERENT instanceId (bulk-channel identity-mismatch tests). */
  private _helloInstanceMismatch = false
  /** Bridge liveness reported by `bridge.configure` replies (Mac-side visibility tests). */
  private _bridgeConnected = false
  private readonly streamsDir: string
  private _argvFiles: ReturnType<typeof createCliArgvFiles> | null = null
  /** The real daemons' argv files, in this mock's streams dir. */
  private argvFiles(): ReturnType<typeof createCliArgvFiles> {
    return this._argvFiles ??= createCliArgvFiles({ fs, path, crypto, dir: path.join(this.streamsDir, 'argv') })
  }
  private readonly turnSnapshotRoot: string | null
  /** Real ACP supervision (same module the standalone daemon embeds) so tests
   *  can drive acp* sessions through MockDaemon with real workers + mock agent. */
  private _acp: ReturnType<typeof createAcpDaemon<WebSocket>>

  get port(): number { return this._port }
  private usageDirs: { projects?: string; codex?: string }
  private home: string | undefined

  constructor(options: MockDaemonOptions = {}) {
    this.exitReportDelayMs = options.exitReportDelayMs ?? 100
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-daemon-'))
    this.streamsDir = options.streamsDir ?? path.join(this.tmpDir, 'streams')
    this.turnSnapshotRoot = options.turnSnapshotRoot ?? null
    this.usageDirs = { projects: options.claudeProjectsDir, codex: options.codexHome }
    this.home = options.home
    fs.mkdirSync(this.streamsDir, { recursive: true })
    this._acp = createAcpDaemon<WebSocket>({
      streamsDir: options.acpStreamsDir ?? this.streamsDir,
      daemonDir: this.tmpDir,
      sendEvent: (ws, ev, data) => this.sendEvent(ws, ev, data),
      isWsOpen: (ws) => ws.readyState === WebSocket.OPEN,
      log: () => {},
      // In-process in vitest: the idle-sweep interval must not keep the
      // process alive after tests finish.
      setIntervalFn: ((fn: () => void, ms: number) => {
        const t = setInterval(fn, ms)
        t.unref()
        return t
      }) as typeof setInterval,
    })
  }

  /** Override the CLI command used for sessions (default: mock-claude.mjs) */
  setCliCommand(cmd: string): void {
    this._cliCommand = cmd
  }

  /** Control the bridge liveness reported by `bridge.configure` replies. */
  setBridgeConnected(connected: boolean): void {
    this._bridgeConnected = connected
  }

  /**
   * Answer `taskdir.ensure` (task-dir-v1) with a task's directory under `root`, made if missing, as a
   * host's daemon does; unset (the default) it stays an unknown command, so this machine's starts make
   * theirs in-process as before.
   */
  setTaskDirRoot(root: string | null): void {
    this._taskDirRoot = root
  }
  private _taskDirRoot: string | null = null

  async start(): Promise<void> {
    // Find a free port
    const port = await new Promise<number>((resolve, reject) => {
      const srv = createServer()
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        if (typeof addr === 'object' && addr) {
          const p = addr.port
          srv.close(() => resolve(p))
        } else {
          srv.close(() => reject(new Error('Failed to get port')))
        }
      })
    })

    this._port = port
    this.wss = new WebSocketServer({ port, host: '127.0.0.1' })

    // Wait for WS server to be listening before returning
    await new Promise<void>((resolve, reject) => {
      this.wss!.on('listening', resolve)
      this.wss!.on('error', reject)
    })

    this.wss.on('connection', (ws) => this.registerClient(ws))
  }

  private registerClient(ws: WebSocket): void {
    this._wsClients.add(ws)
    this._connIndices.set(ws, this._connSeq++)
    ws.on('close', () => this._wsClients.delete(ws))
    ws.on('error', () => this._wsClients.delete(ws))
    // A message that came in chunks (frame-chunks-v1), put back together as the real daemon's door does.
    const chunks = new FrameChunkAssembler()
    const counts = new Map<number, number>()
    ws.on('message', (data, isBinary) => {
      // Binary bytes, or null for a text frame (`text` then holds it).
      let bytes: Buffer | null = isBinary ? (Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)) : null
      let text: string | null = bytes ? null : typeof data === 'string' ? data : data.toString()
      let chunkCount: number | undefined
      if (bytes && isChunkFrame(bytes) && !this._omitCapabilities.has(FRAME_CHUNKS_CAPABILITY)) {
        const got = chunks.take(bytes)
        this._chunkFrames++
        if (got.kind === 'refused') { ws.send(JSON.stringify({ id: got.key, ok: false, error: got.error, code: 'bad_request' })); return }
        if (got.kind === 'dropped') { this._chunkAborts++; return }
        const key = bytes.readUInt32BE(4)
        counts.set(key, (counts.get(key) ?? 0) + 1)
        if (got.kind === 'partial') return
        chunkCount = counts.get(key)
        counts.delete(key)
        if (got.binary) bytes = got.bytes
        else { bytes = null; text = got.bytes.toString('utf8') }
      }
      const chunked = chunkCount ? { chunks: chunkCount } : {}
      // A binary write-part frame (fs-write-part-raw-v1), read as the real daemon reads it; a daemon
      // that does not advertise it (omitCapabilities) reads every frame as text, as an older one does.
      if (bytes && !this._omitCapabilities.has(WRITE_PART_RAW_CAPABILITY)) {
        if (isWritePartFrame(bytes)) {
          const got = decodeWritePartFrame(bytes)
          this._frames.push({ kind: 'binary', cmd: 'error' in got ? null : String(got.frame.cmd), bytes: bytes.length, ...chunked })
          if ('error' in got) { ws.send(JSON.stringify({ id: got.id, ok: false, error: got.error, code: 'bad_request' })); return }
          const part = got.frame.data as Buffer
          this.handleMessage(ws, JSON.stringify({ ...got.frame, data: part.toString('base64') }))
          return
        }
      }
      const raw = text ?? bytes!.toString()
      let named: string | null = null
      try { named = String((JSON.parse(raw) as { cmd?: unknown }).cmd ?? '') } catch { /* not JSON: handleMessage answers */ }
      this._frames.push({ kind: 'text', cmd: named, bytes: Buffer.byteLength(raw), ...(named === 'fs.writePart' ? { text: raw } : {}), ...chunked })
      this.handleMessage(ws, raw)
    })
  }

  /** Chunk frames (frame-chunks-v1) every client sent so far. */
  private _chunkFrames = 0
  get chunkFrames(): number { return this._chunkFrames }
  /** Aborts (and dropped chunks of refused messages) every client sent so far. */
  private _chunkAborts = 0
  get chunkAborts(): number { return this._chunkAborts }

  async stop(): Promise<void> {
    // Kill all session processes
    for (const [, session] of this.sessions) {
      if (session.pollTimer) clearInterval(session.pollTimer)
      // The process itself, not session.exitCode: simulateDeath() marks a session
      // dead while its CLI still runs, and that CLI must not outlive the test.
      if (session.proc && session.proc.exitCode === null && session.proc.signalCode === null) {
        try { session.proc.kill('SIGTERM') } catch { /* already dead */ }
      }
    }
    this.sessions.clear()

    // Kill ACP workers (ordinary children — SIGKILL is fine, tests don't need
    // graceful journal closure here).
    for (const [, entry] of this._acp.workers) {
      try { entry.proc.kill('SIGKILL') } catch { /* already dead */ }
    }

    // Close WebSocket server — terminate all client connections first
    if (this.wss) {
      for (const client of this.wss.clients) {
        try { client.terminate() } catch { /* ignore */ }
      }
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve())
      })
      this.wss = null
    }

    // Clean up temp files
    try { fs.rmSync(this.tmpDir, { recursive: true, force: true }) } catch { /* best effort */ }
  }

  /** Inject a fault for testing error paths */
  injectFault(fault: 'disconnect' | 'slow' | 'crash' | null): void {
    this._fault = fault
  }

  /** Return history of all attach commands for test assertions */
  getAttachHistory(): Array<{ sid: string; fromOffset: number }> {
    return [...this._attachHistory]
  }

  /** Every start command, in order (refused ones too): its sid, args and resume flag. */
  getStartHistory(): Array<{ sid: string; args: string[]; resume: boolean }> {
    return this._startHistory.map((s) => ({ ...s, args: [...s.args] }))
  }

  // ── Protocol Handler ──

  private handleMessage(ws: WebSocket, raw: string): void {
    let cmd: Record<string, unknown>
    try { cmd = JSON.parse(raw) } catch {
      ws.send(JSON.stringify({ id: 0, ok: false, error: 'invalid JSON' }))
      return
    }

    const id = cmd.id as number
    // A manifest's lists as the real daemon's cmdReplica reads them (replica-sync-gz-v1), so history holds them plain.
    if (cmd.cmd === 'replica.sync' && typeof cmd.listsGz === 'string') {
      try { cmd = unpackReplicaSyncLists(cmd) } catch (err) {
        ws.send(JSON.stringify({ id, ok: false, error: (err as Error).message }))
        return
      }
    }

    // A start's arguments as the real daemon's cmdStart reads them: refs put back from its copies
    // (start-arg-refs-v1) and hook texts back in the settings, so history holds the inline args.
    let wireBytes: number | undefined
    let wireArgs: unknown[] | undefined
    if (cmd.cmd === 'start' && Array.isArray(cmd.args)) { wireBytes = raw.length; wireArgs = [...(cmd.args as unknown[])] }
    // Only what this daemon advertises: an older one (omitCapabilities) takes the args as they came.
    if (cmd.cmd === 'start' && cmd.argRefs === true && Array.isArray(cmd.args) && !this._omitCapabilities.has('start-arg-refs-v1')) {
      const missing: string[] = []
      const resolved = (cmd.args as unknown[]).map(String).map((a) => {
        if (!a.startsWith(ARG_REF_TOKEN)) return a
        const text = this._argRefs.get(a.slice(ARG_REF_TOKEN.length))
        if (text === undefined) missing.push(a.slice(ARG_REF_TOKEN.length))
        return text ?? a
      })
      if (missing.length) {
        ws.send(JSON.stringify({ id, ok: false, code: 'ARG_REFS_MISSING', missingRefs: missing, error: 'start: this host has no copy of some of its arguments; send them in full' }))
        return
      }
      for (const a of resolved) if (a.length >= ARG_REF_MIN_CHARS) this._argRefs.set(argRefHash(a), a)
      cmd = { ...cmd, args: resolved }
    }
    if (cmd.cmd === 'start' && Array.isArray(cmd.args) && !this._omitCapabilities.has('hook-files-v1')) {
      cmd = { ...cmd, args: MOCK_ARGV.inlineArgs((cmd.args as unknown[]).map(String)) }
    }

    // Record command history for test assertions
    if (typeof cmd.cmd === 'string') {
      this._commandHistory.push({
        cmd: cmd.cmd,
        payload: { ...cmd },
        timestamp: Date.now(),
        connIndex: this._connIndices.get(ws) ?? -1,
        ...(wireBytes !== undefined ? { wireBytes, wireArgs } : {}),
      })
    }

    // Fault injection
    if (this._fault === 'disconnect') {
      ws.close()
      return
    }
    if (typeof cmd.cmd === 'string' && typeof cmd.sid === 'string' && this._held.has(`${cmd.cmd}\u0000${cmd.sid}`)) {
      return // held: no reply, nothing done, every time until released
    }
    if (typeof cmd.cmd === 'string' && this._swallowNext.has(cmd.cmd)) {
      this._swallowNext.delete(cmd.cmd)
      return // no reply — client's per-command timer fires
    }
    const refusal = typeof cmd.cmd === 'string' ? this._refuseNext.get(cmd.cmd) : undefined
    if (refusal) {
      if (--refusal.times <= 0) this._refuseNext.delete(cmd.cmd as string)
      return this.sendError(ws, id, refusal.error)
    }

    const canned = typeof cmd.cmd === 'string' ? this._answers.get(cmd.cmd) : undefined
    if (canned) {
      if (cmd.cmd === 'leader.configure') this._namedSockets.add(ws)
      return this.sendOk(ws, id, canned)
    }
    // As the real daemon: a command that throws answers an error and never takes the
    // process down. This daemon lives in the fixture server, so one throw (bun's spawn
    // throws E2BIG synchronously for a VP's long argv on Linux, 2026-11-12) ended every
    // browser test after it with ECONNREFUSED.
    if (this.home && typeof cmd.cmd === 'string' && cmd.cmd.startsWith('fs.') && typeof cmd.path === 'string') {
      cmd = { ...cmd, path: expandHome(cmd.path, this.home) }
    }
    try {
      this.dispatchCommand(ws, id, cmd)
    } catch (err) {
      this.sendError(ws, id, (err as Error)?.message ?? String(err))
    }
  }

  /** The host copies this daemon holds, by home: a probe, a whole copy and a delta (host-slice-delta-v1) read them as the real one does. */
  readonly heldSlices = new Map<string, SliceShape>()

  private cmdHostSlice(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    if (cmd.slice === undefined && cmd.sliceGz === undefined && cmd.delta === undefined && cmd.deltaGz === undefined) {
      const held = typeof cmd.home === 'string' ? this.heldSlices.get(cmd.home) : undefined
      if (held && held.hash === cmd.hash) this._namedSockets.add(ws)
      return this.sendOk(ws, id, held && held.hash === cmd.hash ? { have: true, changed: false, pendingHandover: false } : { have: false })
    }
    const gunzip = (b64: unknown) => JSON.parse(zlib.gunzipSync(Buffer.from(String(b64), 'base64')).toString('utf8')) as unknown
    if (cmd.delta !== undefined || cmd.deltaGz !== undefined) {
      const delta = cmd.deltaGz !== undefined ? gunzip(cmd.deltaGz) : cmd.delta
      const home = (delta as { home?: unknown } | null)?.home
      const made = applyHostSliceDelta(typeof home === 'string' ? this.heldSlices.get(home) : undefined, delta)
      if ('refused' in made) return this.sendOk(ws, id, { applied: false, why: made.refused })
      this.heldSlices.set(made.slice.home, made.slice)
      if (cmd.bind !== false) this._namedSockets.add(ws)
      return this.sendOk(ws, id, { applied: true, changed: true, pendingHandover: false })
    }
    const slice = (cmd.sliceGz !== undefined ? gunzip(cmd.sliceGz) : cmd.slice) as SliceShape | null
    if (slice && typeof slice.home === 'string') this.heldSlices.set(slice.home, slice)
    if (cmd.bind !== false) this._namedSockets.add(ws)
    return this.sendOk(ws, id, { changed: true, pendingHandover: false })
  }

  /** Sockets that named their Walnut (leader.configure, a host copy bound to them) or are a lane: the real daemon opens a stream for no other. */
  private readonly _namedSockets = new WeakSet<WebSocket>()

  /** stream.open is accepted and its data acked (a sink), instead of finding nobody there. */
  acceptStreams = false
  /** Stream bytes this sink took (acceptStreams). */
  streamBytesIn = 0

  private _answers = new Map<string, Record<string, unknown>>()
  /** Answer `cmd` with `reply` (ok), whatever the switch below does with it. */
  answerWith(cmd: string, reply: Record<string, unknown>): void { this._answers.set(cmd, reply) }

  /** The command switch, split out so the unified `agent.*` family can
   *  re-dispatch onto a routed command exactly like daemon-standalone does
   *  (history/fault injection stay in handleMessage: they belong to the frame
   *  that actually arrived on the wire, not to the internal re-dispatch). */
  private dispatchCommand(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    switch (cmd.cmd) {
      case 'start': return this.cmdStart(ws, id, cmd)
      case 'attach': return this.cmdAttach(ws, id, cmd)
      case 'send': return this.cmdSend(ws, id, cmd)
      case 'sendRaw': return this.cmdSendRaw(ws, id, cmd)
      case 'appendUserMarker': return this.cmdAppendUserMarker(ws, id, cmd)
      case 'stop': return this.cmdStop(ws, id, cmd)
      case 'status': return this.cmdStatus(ws, id, cmd)
      // cli-holder-v1: a session this daemon runs, or one a test says another process holds.
      case 'cli.holder': {
        const sid = cmd.sid as string
        const session = this.sessions.get(sid)
        const held = this.heldElsewhere.get(sid)
        const holder = session && session.exitCode === null ? { kind: 'live', pid: session.pid } : held ? { kind: 'live', pid: held, unrecorded: true } : null
        return this.sendOk(ws, id, { holder, journaledHome: this.journaledHomes.get(sid) ?? null })
      }
      // Only the memory-only read the prompt respawn's quiet check makes (remote-session-manager.ts
      // quietForRespawn); every other getState stays unknown here, as before.
      case 'getState': {
        if (cmd.memoryOnly !== true) return this.sendError(ws, id, `unknown command: ${cmd.cmd}`)
        const session = this.sessions.get(cmd.sid as string)
        const busy = this.notQuiet
        return this.sendOk(ws, id, session
          ? { exists: true, alive: session.exitCode === null, protection: { source: null }, quiet: { turnActive: busy, lineAwaitingAnswer: false, promptOpen: false } }
          : { snapshotAvailable: false })
      }
      case 'rename': return this.cmdRename(ws, id, cmd)
      case 'ping': return this.sendOk(ws, id, { pong: true })
      // Mirrors daemon-standalone's cmdBridgeConfigure reply shape; the
      // reported liveness is test-controlled via setBridgeConnected().
      case 'bridge.configure': return this.sendOk(ws, id, {
        applied: true,
        connected: this._bridgeConnected,
      })
      // Mirrors daemon-standalone's cmdHello reply shape (instanceId is what
      // the bulk-channel dial verifies before routing to a second socket).
      // ADVERTISED (not REQUIRED) is what a CURRENT daemon answers — the
      // difference is the optional capability set ('snapshot-v1' and friends),
      // and it is load-bearing now that connectDirect runs the handshake: with
      // REQUIRED only, every MockDaemon-backed connection had
      // capabilitiesKnown=true + supportsSnapshots=false, i.e. it modelled a
      // ROLLED-BACK daemon and the C2 snapshot flow was gated off.
      // triggers-probe-v1, as the real daemon answers it, once a test turns it on (enableTriggers):
      // the set pushed under a name is held for a probe of that name. Off, the command is unknown, as always.
      case 'triggers.configure': {
        // Off: a daemon that runs no triggers here. It holds none (a probe or a delta finds nothing
        // held), takes the empty set (what a Walnut that arms none, or leaves, sends), and refuses a set
        // with a trigger in it, so the server reverts its clock handover and keeps the clocks itself
        // (the trigger e2e tests count on that). Never "unknown command": it declares triggers-v1.
        if (!this._triggersOn) {
          if (cmd.probe === true || cmd.delta !== undefined) return this.sendOk(ws, id, { held: false })
          const set = (cmd.config as { triggers?: unknown } | undefined)?.triggers
          if (Array.isArray(set) && set.length === 0) return this.sendOk(ws, id, { applied: true, changed: false, count: 0, clocks: [], released: [] })
          return this.sendError(ws, id, 'triggers.configure: this mock daemon runs no triggers (enableTriggers turns them on)')
        }
        if (cmd.probe === true) {
          const held = typeof cmd.hash === 'string' && cmd.hash === this._triggersPushHash
          return this.sendOk(ws, id, held ? { held: true, applied: true, changed: false, count: this._triggersCount, clocks: [], released: [] } : { held: false })
        }
        // triggers-delta-v1, as the twins answer it: made from the held set, proved by its name.
        const delta = cmd.delta !== undefined
        if (delta && typeof cmd.pushHash === 'string' && cmd.pushHash === this._triggersPushHash) {
          return this.sendOk(ws, id, { held: true, applied: true, changed: false, count: this._triggersCount, clocks: [], released: [] })
        }
        if (delta && this._triggersDeltaFails) return this.sendError(ws, id, 'triggers.configure: invalid config')
        const triggers = delta
          ? (typeof cmd.pushHash === 'string' && this._triggersPushHash !== null && (cmd.delta as { base?: unknown }).base === this._triggersPushHash
            ? applyTriggersDelta(this._triggersRaw, cmd.delta, cmd.pushHash) : null)
          : (cmd.config as { triggers?: unknown[] } | undefined)?.triggers
        if (delta && !triggers) return this.sendOk(ws, id, { held: false })
        if (!Array.isArray(triggers)) return this.sendError(ws, id, 'triggers.configure: invalid config')
        this._triggersPushHash = typeof cmd.pushHash === 'string' ? cmd.pushHash : null
        this._triggersCount = triggers.length
        this._triggersRaw = triggers
        this.triggerSets.push(triggers)
        return this.sendOk(ws, id, { applied: true, changed: true, count: triggers.length, clocks: [], released: [], ...(delta ? { delta: true } : {}) })
      }
      case 'hello': if (this._helloUnknown) return this.sendError(ws, id, 'unknown command: hello')
        return this.sendOk(ws, id, {
        version: 'mock',
        capabilities: ADVERTISED_DAEMON_CAPABILITIES.filter((c) => !this._omitCapabilities.has(c) && !NOT_MODELLED_CAPABILITIES.has(c)),
        instanceId: this._helloInstanceMismatch ? `mock-other-${this._connSeq}` : this.instanceId,
        startedAt: Date.now(),
        uptimeSec: 0,
      })
      // 'stream-lane-v1': any socket may be a lane here; a stream it opens finds nobody.
      case 'stream.lane': this._namedSockets.add(ws); return this.sendOk(ws, id, {})
      // 'client-role-v1': record who announced itself as a probe.
      case 'client.role': this.clientRoles.push(String(cmd.role)); return this.sendOk(ws, id, {})
      case 'stream.open': {
        if (ws.readyState !== WebSocket.OPEN) return
        // As the real one (streamTarget): a socket that has not named its Walnut opens no stream.
        if (this.acceptStreams && !this._namedSockets.has(ws)) { ws.send(JSON.stringify({ ev: 'stream-close', sid: cmd.sid, error: 'this link opens no such stream' })); return }
        // acceptStreams: a sink that takes every stream and acks its bytes as they come.
        if (this.acceptStreams) { ws.send(JSON.stringify({ ev: 'stream-accept', sid: cmd.sid })); return }
        ws.send(JSON.stringify({ ev: 'stream-close', sid: cmd.sid, error: 'mock: nobody there' }))
        return
      }
      case 'stream.data': {
        if (!this.acceptStreams || typeof cmd.d !== 'string') return
        const n = Buffer.from(cmd.d, 'base64').length
        this.streamBytesIn += n
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ev: 'stream-ack', sid: cmd.sid, n }))
        return
      }
      case 'stream.ack': case 'stream.end': case 'stream.close':
        if (this.acceptStreams) return
        return this.sendError(ws, id, `unknown command: ${cmd.cmd}`)
      case 'fs.read': return this.cmdFsRead(ws, id, cmd)
      case 'usage.sessionCost': {
        const projectsDir = this.usageDirs.projects
        if (!projectsDir) return this.sendError(ws, id, 'unknown command: usage.sessionCost')
        void scanSessionCost({ engine: String(cmd.engine ?? 'claude'), sessionId: String(cmd.sid), cwd: cmd.cwd as string | undefined,
          thresholds: (cmd.thresholds as number[] | undefined) ?? [], projectsDir, codexHome: this.usageDirs.codex,
          ...(cmd.byDay ? { byDay: cmd.byDay as { timeZone: string } } : {}) })
          .then(result => this.sendOk(ws, id, { result }), err => this.sendError(ws, id, String(err)))
        return
      }
      case 'fs.readRange': return this.cmdFsReadRange(ws, id, cmd)
      case 'fs.readImage': return this.cmdFsReadImage(ws, id, cmd)
      case 'fs.mkdir': return this.cmdFsMkdir(ws, id, cmd)
      case 'taskdir.ensure': {
        const taskId = String(cmd.taskId ?? '')
        if (!this._taskDirRoot) return this.sendError(ws, id, `unknown command: ${cmd.cmd}`)
        if (!/^[A-Za-z0-9._-]+$/.test(taskId)) return this.sendError(ws, id, 'taskdir.ensure: bad taskId')
        const dir = path.join(this._taskDirRoot, taskId)
        fs.mkdirSync(dir, { recursive: true })
        return this.sendOk(ws, id, { path: dir })
      }
      case 'fs.ls': return this.cmdFsLs(ws, id, cmd)
      case 'list': return this.cmdList(ws, id)
      // 'turn-snapshot-v1': the REAL snapshot and guard cores, pinned to turnSnapshotRoot.
      case 'turns.list': case 'turns.diff': case 'turns.restore': case 'turns.guard':
      case 'turns.configure': return this.cmdTurns(ws, id, cmd)
      // 'workspace-v1': the REAL core (git worktrees and plugin providers run for real).
      case 'workspace.configure': case 'workspace.detect': case 'workspace.create': case 'workspace.job':
      case 'workspace.status': case 'workspace.repos': case 'workspace.remove':
      case 'workspace.scriptsFile': case 'workspace.runScript': return this.cmdWorkspace(ws, id, cmd)
      // ── ACP command family: forwarded to the REAL createAcpDaemon module
      //    (same code the standalone daemon embeds) — real workers, mock agent.
      case 'acpStart': {
        // Response shapes mirror daemon-standalone's cmdAcpStart exactly.
        void this._acp.acpStart(ws, cmd as unknown as AcpStartParams).then((resp) => {
          if (ws.readyState !== WebSocket.OPEN) return
          if (resp.ok) this.sendOk(ws, id, resp.result ?? {})
          else ws.send(JSON.stringify({ id, ok: false, error: resp.error, errorKind: resp.errorKind }))
        })
        return
      }
      // An engine CLI's sign-in and install ('engine-sign-in-v1'): the real module, as daemon-standalone answers it.
      case 'engine.signIn': {
        void this._acp.engineSignIn.handle(cmd).then(
          (result) => { if (ws.readyState === WebSocket.OPEN) this.sendOk(ws, id, { result }) },
          (error) => { if (ws.readyState === WebSocket.OPEN) this.sendError(ws, id, 'engine.signIn failed: ' + (error as Error).message) },
        )
        return
      }
      case 'acpSend': return this.cmdAcpOp(ws, id, cmd, 'prompt')
      case 'acpSteer': return this.cmdAcpOp(ws, id, cmd, 'steer')
      case 'acpCancel': return this.cmdAcpOp(ws, id, cmd, 'cancel')
      case 'acpRespond': return this.cmdAcpOp(ws, id, cmd, 'permissionResponse')
      case 'acpState': return this.cmdAcpOp(ws, id, cmd, 'getState')
      case 'acpNewSession': return this.cmdAcpOp(ws, id, cmd, 'newSession')
      case 'acpSetConfigOption': return this.cmdAcpOp(ws, id, cmd, 'setConfigOption')
      case 'acpStop': {
        void this._acp.acpStop(cmd.sid as string).then(() => this.sendOk(ws, id, { stopped: true }))
        return
      }
      case 'acpSubscribe': {
        const ok = this._acp.subscribe(ws, cmd.sid as string, (cmd.fromOffset as number) ?? 0)
        if (ok) return this.sendOk(ws, id, { subscribed: true })
        ws.send(JSON.stringify({ id, ok: false, error: 'no live ACP worker for ' + cmd.sid, errorKind: 'no_worker' }))
        return
      }
      // ── Unified agent.* family (agent-commands-v1) ──
      // Same routing table the real daemon uses (imported, not copied), so a
      // fixture-backed test covers the engine dispatch rather than a mock of it.
      case 'agent.start': case 'agent.send': case 'agent.steer': case 'agent.cancel':
      case 'agent.respond': case 'agent.setOption': case 'agent.state':
      case 'agent.newSession': case 'agent.stop': case 'agent.subscribe': {
        const route = resolveAgentCommand(cmd.engine, String(cmd.cmd).slice('agent.'.length))
        if (!route.ok) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ id, ok: false, error: route.error, errorKind: route.errorKind }))
          }
          return
        }
        return this.dispatchCommand(ws, id, { ...cmd, cmd: route.cmd })
      }
      // Offline host (offline-host-v1, advertised above): a mock host is never
      // left answering for an away server, so its journal is always empty.
      case 'ports.list': case 'ports.stop': {
        const run = cmd.cmd === 'ports.list' ? this.ports.list(cmd) : this.ports.stop(cmd)
        return void (run as Promise<object>).then(
          (r) => this.sendOk(ws, id, r as Record<string, unknown>),
          (err: Error) => this.sendError(ws, id, `${cmd.cmd} failed: ${err.message}`),
        )
      }
      case 'host.slice': return this.cmdHostSlice(ws, id, cmd)
      // 'leader-epoch-v1': this mock keeps no leader book, so it refuses the description the way a host
      // that cannot take it does (the server keeps the host unled and its copy bound: O9 in
      // daemon-connection-bulk-own-link.test.ts). A test that wants it led answers it (answerWith).
      case 'leader.configure': return this.sendError(ws, id, 'leader.configure: this mock daemon keeps no leader book (answerWith sets an answer)')
      // 'hooks-v1': this mock runs no daemon hooks. It takes an empty rule set (what a Walnut with none
      // sends on every connect) and refuses one with a hook in it, so the server keeps it untold, as
      // before; never "unknown command", which a daemon declaring hooks-v1 never says.
      case 'hooks.configure': {
        const hooks = (cmd.config as { hooks?: unknown } | undefined)?.hooks
        if (Array.isArray(hooks) && hooks.length === 0) return this.sendOk(ws, id, { applied: true, changed: false })
        return this.sendError(ws, id, 'hooks.configure: this mock daemon runs no daemon hooks')
      }
      // A host's readings ('host-vitals-v1', 'host-facts-v1', advertised above): the REAL cores,
      // measuring this machine, so the Hosts page reads the same machine whichever local daemon it asks.
      case 'host.vitals': case 'host.facts': return void this.hostReads.answer(cmd)!.then(
        (r) => this.sendOk(ws, id, r),
        (err: Error) => this.sendError(ws, id, `${cmd.cmd} failed: ${err.message}`),
      )
      // 'cron-metadata-v1': the server asks on every connect for each session's CLI crons. The REAL
      // tracker answers; it watches no CLI lines here (the mock's sessions schedule no cron), so its
      // list is what a host with none gives.
      case 'cron.metadata': return this.sendOk(ws, id, { values: this.cronMetadata.list() })
      case 'offline.drain': return this.sendOk(ws, id, { records: [], more: false })
      case 'offline.ack': return this.sendOk(ws, id, { remaining: 0 })
      default: return this.sendError(ws, id, `unknown command: ${cmd.cmd}`)
    }
  }

  // ── Commands ──

  private cmdStart(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const sid = cmd.sid as string
    const args = cmd.args as string[] | undefined
    const requestedCwd = cmd.cwd as string || this.tmpDir
    const message = cmd.message as string || ''
    const resume = cmd.resume as boolean ?? false
    this._startHistory.push({ sid, args: [...(args ?? [])], resume })
    // A folder of the virtual tree (the host fixture's remote dirs) runs the mock
    // CLI in the daemon's own dir; any other missing folder is the real daemon's error.
    const virtualCwd = !fs.existsSync(requestedCwd) && !!this._fsLsOverride?.(requestedCwd)
    if (!virtualCwd && !fs.existsSync(requestedCwd)) {
      return this.sendError(ws, id, `start: cwd does not exist on this host (mock): ${requestedCwd}`)
    }
    const cwd = virtualCwd ? this.tmpDir : requestedCwd

    // Injected spawn failure. Mirrors the real daemon's cmdStart error replies
    // (missing cwd / mkfifo failed / no pid) — envelope ok:false, no session
    // registered, so the client's transport.start() rejects. Sticky until cleared.
    if (this._startFault) {
      return this.sendError(ws, id, this._startFault, this._startFaultData)
    }

    // Live-adopt, as the real daemons (daemon-standalone.ts cmdStart): a resume with a message or a
    // deferred one against a CLI still running is the caller having lost track of it, so the
    // message goes down its FIFO and the process is kept. Respawning here left two CLIs on one sid.
    const live = this.sessions.get(sid)
    if (resume && (message || cmd.deferMessage === true) && live && live.exitCode === null && live.pid) {
      if (message) {
        let outcome: string
        try {
          outcome = writeFifoLine(live.pipePath, Buffer.from(JSON.stringify({ type: 'user', message: { role: 'user', content: message }, ...(typeof cmd.uuid === 'string' && cmd.uuid ? { uuid: cmd.uuid } : {}) }) + '\n'), { waitMs: FIFO_WAIT_MS })
        } catch (err) {
          outcome = (err as Error).message
        }
        if (outcome !== 'ok') return this.sendError(ws, id, `start: live-adopt delivery failed: ${outcome}`)
        this._fifoWrites.push({ sid, message, timestamp: Date.now() })
        this._turnActive.add(sid)
      }
      let offset = 0
      try { offset = fs.statSync(live.jsonlPath).size } catch { /* no output yet */ }
      return this.sendOk(ws, id, { pid: live.pid, outputFile: live.jsonlPath, offset, adopted: true })
    }

    const streamsDir = this.streamsDir
    const pipePath = path.join(streamsDir, `${sid}.pipe`)
    const jsonlPath = path.join(streamsDir, `${sid}.jsonl`)

    // Create FIFO (remove old one if exists — resume case)
    try { fs.unlinkSync(pipePath) } catch { /* didn't exist */ }
    try {
      execSync(`mkfifo ${JSON.stringify(pipePath)}`)
    } catch (err) {
      return this.sendError(ws, id, `mkfifo failed: ${(err as Error).message}`)
    }

    // Open files
    const pipeFd = fs.openSync(pipePath, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
    if (!resume) {
      fs.writeFileSync(jsonlPath, '')  // truncate
    }
    // Resume must stream ONLY new turn output. Mirror the real daemon
    // (daemon-standalone.ts: "Record offset before spawn"): capture the current
    // jsonl size so the poller starts past the previous turn's lines. Resetting
    // to 0 here would re-emit the whole history (e.g. a prior error `result`) as a
    // fresh event — a mock artifact the real `--resume` path never produces.
    let startOffset = 0
    if (resume) {
      try { startOffset = fs.statSync(jsonlPath).size } catch { startOffset = 0 }
    }
    const outputFd = fs.openSync(jsonlPath, 'a')
    // Like the real daemon's stderrStartOffset: a resume appends to the previous
    // process's `.err`, and only what THIS process wrote rides its exit.
    let stderrStart = 0
    if (resume) {
      try { stderrStart = fs.statSync(jsonlPath + '.err').size } catch { stderrStart = 0 }
    }
    const stderrFd = fs.openSync(jsonlPath + '.err', resume ? 'a' : 'w')

    // Build CLI args (mimic real daemon)
    const cliArgs = args ? args.slice(1) : ['-p', '--output-format', 'stream-json', '--verbose']
    if (resume && sid) {
      cliArgs.push('--resume', sid)
    }
    // The start's own line goes in as the real daemons write it (daemon-session-start.ts): the
    // first user line on the CLI's stdin, before any send can reach the session. As an argument
    // it was a mock of its own: the mock CLI took the first stdin line in its place, so a send
    // that came right after the start ran as the first turn and the start's message never ran.
    // A CLI that reads no stdin (no `--input-format stream-json`) still takes it as an argument.
    const firstLine = message && streamJsonInput(cliArgs)
      ? JSON.stringify({ type: 'user', message: { role: 'user', content: message }, ...(typeof cmd.uuid === 'string' && cmd.uuid ? { uuid: cmd.uuid } : {}) }) + '\n'
      : null
    if (message && !firstLine) {
      cliArgs.push(message)
    }

    // Spawn mock CLI (use process.execPath to avoid PATH issues in vitest). As the real daemons do
    // (cli-argv-files-core.ts), the content arguments (--settings with its hook scripts, the system
    // prompt) ride files: inline, the settings outgrew one argument's 128 KB on Linux, and the
    // spawn's E2BIG ended the whole fixture server (2026-11-12, CI's browser shards). Bun throws a
    // failed posix_spawn (E2BIG, a missing cwd) synchronously where Node emits 'error'.
    let proc: ChildProcess
    try {
      proc = spawn(process.execPath, [this._cliCommand, ...this.argvFiles().toFiles(cliArgs)], {
        stdio: [pipeFd, outputFd, stderrFd],
        cwd,
        // This daemon lives in the test worker, so a CLI that outlives the worker
        // is a leak: let the mock exit with its parent (see mock-claude.mjs).
        env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', MOCK_CLAUDE_EXIT_WITH_PARENT: '1' },
      })
    } catch (err) {
      // A spawn that throws (E2BIG, EMFILE) fails this start, never the process hosting the mock.
      for (const fd of [pipeFd, outputFd, stderrFd]) { try { fs.closeSync(fd) } catch { /* closed */ } }
      return this.sendError(ws, id, `spawn failed: ${(err as Error).message}`)
    }

    const pid = proc.pid ?? 0
    // As the real daemons: where this process's output begins (line-answer-v1).
    if (pid) { try { fs.writeSync(outputFd, JSON.stringify({ type: 'system', subtype: 'walnut_process', walnutPid: pid }) + '\n') } catch { /* the spawn failed */ } }
    let markExited!: () => void
    const exited = new Promise<void>((resolve) => { markExited = resolve })
    // Generation guard, as in daemon-standalone's proc 'exit' handler: once a
    // cold --resume replaced this sid, the old process's death belongs to no one
    // and must not end the replacement.
    const ownsSid = () => this.sessions.get(session.sid) === session
    // A spawn that fails (ENOENT) must end this session, never the whole test process.
    proc.on('error', (err) => {
      session.exitCode = 1
      if (session.pollTimer) clearInterval(session.pollTimer)
      session.pollTimer = null
      if (ownsSid() && !session.reaped) {
        session.reaped = true
        this.sendEvent(ws, 'exit', { sid: session.sid, code: 1, error: err.message })
      }
      markExited()
    })

    // Close file descriptors (process has them now); the pipe once the start's line went in.
    if (!firstLine) { try { fs.closeSync(pipeFd) } catch { /* ignore */ } }
    try { fs.closeSync(outputFd) } catch { /* ignore */ }
    try { fs.closeSync(stderrFd) } catch { /* ignore */ }

    const session: DaemonSession = {
      sid,
      proc,
      pid,
      pipePath,
      jsonlPath,
      pollTimer: null,
      subscriber: ws,
      offset: startOffset,
      exitCode: null,
      exited,
      stderrStart,
    }

    // Final flush of JSONL before sending exit event.
    // Without this, the poll timer (50ms) may not have caught the last lines
    // written by mock-claude before it exited, causing a race where the test
    // receives 'exit' before the JSONL events.
    session.reportExit = () => {
      if (session.pollTimer) clearInterval(session.pollTimer)
      session.pollTimer = null
      // Once per process, as daemon-core's reapSession: a death a refused write
      // already reported is not reported again. Reported late, it reached the
      // server mid-send, where it ended the turn that send had just opened with
      // the previous turn's text, or reached the process a resume had started
      // under the same sid and ended that one's turn empty (2026-11-07,
      // session-lifecycle e2e on a Linux dev host and in CI).
      if (ownsSid()) this.pollJsonl(ws, session.sid, session)
      if (ownsSid() && !session.reaped) {
        session.reaped = true
        // A failed CLI's stderr rides its exit, as the real daemon replays its `.err`.
        let stderr: string | undefined
        if (session.exitCode !== 0) {
          try { stderr = fs.readFileSync(jsonlPath + '.err').subarray(stderrStart).toString('utf8').slice(-2000) || undefined } catch { /* none */ }
        }
        this.sendEvent(ws, 'exit', { sid: session.sid, code: session.exitCode!, ...(stderr ? { stderr } : {}) })
      }
    }
    proc.on('exit', (code) => {
      session.exitCode = code ?? 1
      session.procExited = true
      setTimeout(() => {
        session.reportExit?.()
        markExited()
      }, this.exitReportDelayMs) // 100ms by default: the JSONL file is fully flushed to disk
    })

    this.sessions.set(sid, session)
    this.turnHooksOnStart(sid, cwd, !!message)
    // Like the real daemon's registry, a fresh spawn (a cold --resume) replaces the dead entry.
    this._deadSessions.delete(sid)

    // Start polling JSONL file for new lines
    session.pollTimer = setInterval(() => {
      this.pollJsonl(ws, session.sid, session)
    }, 50)  // 50ms poll (faster than real daemon's 100ms for test speed)

    if (!firstLine) return this.sendOk(ws, id, { pid, outputFile: jsonlPath, offset: 0 })
    // The start answers once its line went in, as the real daemon's does.
    const line = writeFifoFullyAsync(pipeFd, Buffer.from(firstLine)).finally(() => { try { fs.closeSync(pipeFd) } catch { /* closed */ } })
    session.firstLine = line
    line.then(
      () => { session.firstLine = undefined; this.sendOk(ws, id, { pid, outputFile: jsonlPath, offset: 0 }) },
      (err: Error) => {
        session.firstLine = undefined
        try { proc.kill('SIGKILL') } catch { /* gone */ }
        this.sendError(ws, id, `start: initial message not delivered (${err.message})`)
      },
    )
  }

  private cmdAttach(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const sid = cmd.sid as string
    const fromOffset = (cmd.fromOffset as number) ?? 0
    const session = this.sessions.get(sid)

    // Record for test inspection
    this._attachHistory.push({ sid, fromOffset })

    if (!session) {
      return this.sendError(ws, id, `session not found: ${sid}`)
    }

    // Resume polling from the requested offset. The future-only sentinel reads on from the file's
    // last complete line, as the real daemon's watcher does (daemon-session-commands.ts: a watcher
    // left at the sentinel would never read a line again).
    session.offset = fromOffset >= Number.MAX_SAFE_INTEGER ? completeLineEnd(session.jsonlPath) : fromOffset

    // Stop any existing poll timer for this session (e.g. from a previous WS connection)
    if (session.pollTimer) {
      clearInterval(session.pollTimer)
      session.pollTimer = null
    }

    // Start polling JSONL for the new WS connection
    session.subscriber = ws
    session.pollTimer = setInterval(() => {
      this.pollJsonl(ws, session.sid, session)
    }, 50)

    this.sendOk(ws, id, {
      pid: session.pid,
      alive: session.exitCode === null,
      ...(this.attachCursor !== null ? { currentOffset: this.attachCursor } : {}),
      ...(session.pendingCtrl ? { pendingCtrl: session.pendingCtrl } : {}),
    })
  }

  private cmdSend(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const sid = cmd.sid as string
    const message = cmd.message as string

    // 1. Dead session short-circuit (strict-ack envelope)
    if (this._deadSessions.has(sid)) {
      const exitCode = this._deadSessions.get(sid)!
      return this.sendOk(ws, id, { ok: false, reason: 'session_dead', exitCode })
    }

    // 2. Injected fault takes precedence (strict-ack envelope)
    const fault = this._sendFaults.get(sid)
    if (fault) {
      // One-shot by default — clear after delivering
      this._sendFaults.delete(sid)
      this._sendOnlyFaults.delete(sid)
      switch (fault) {
        case 'not_found':
          return this.sendOk(ws, id, { ok: false, reason: 'not_found' })
        case 'session_dead':
          return this.sendOk(ws, id, { ok: false, reason: 'session_dead', exitCode: -1 })
        case 'ENXIO':
          // Daemon-level semantics: ENXIO reaps the session. Mirror that so
          // follow-up sends hit session_dead.
          this.reap(sid, this._sendFaultExitCodes.get(sid) ?? -1, 'send-enxio')
          this._sendFaultExitCodes.delete(sid)
          return this.sendOk(ws, id, { ok: false, reason: 'ENXIO', exitCode: this._deadSessions.get(sid)! })
        case 'EAGAIN':
          return this.sendOk(ws, id, { ok: false, reason: 'EAGAIN', retriable: true })
      }
    }

    const session = this.sessions.get(sid)
    if (!session) {
      // Real daemon replies strict-ack, not envelope error, for unknown sid.
      return this.sendOk(ws, id, { ok: false, reason: 'not_found' })
    }
    // Behind the start's own line, as the real daemon's start gate keeps it.
    if (session.firstLine) {
      const again = () => this.cmdSend(ws, id, cmd)
      void session.firstLine.then(again, again)
      return
    }

    // send-dedupe-v1, same rule as daemon-core: a resend whose fate the CLI's
    // lifecycle frames or this daemon's write records prove is not written again.
    const uuid = typeof cmd.uuid === 'string' ? cmd.uuid : undefined
    const ids = Array.isArray(cmd.markers)
      ? (cmd.markers as Array<{ messageId?: unknown }>).map((m) => m?.messageId).filter((v): v is string => typeof v === 'string')
      : []
    // Only for a live process: the real daemon reaps on the process's exit, before
    // any send asks a fate, so a line it wrote into the dead process is never
    // answered "waiting" (the write below then finds no reader: ENXIO, reaped).
    if (cmd.dedupe === true && session.exitCode === null) {
      let stream = ''
      try { stream = fs.readFileSync(session.jsonlPath, 'utf8') } catch { /* no output yet */ }
      const known = lineFate(stream, this._lineRecords.get(sid) ?? '', { uuid: uuid ?? '', messageIds: ids, pid: session.pid, answers: cmd.answers === true })
      if (known) return this.sendOk(ws, id, { ok: true, duplicate: true, ...known })
    }

    // 3. Normal path — write to FIFO
    // Same envelope as daemon-core: the pre-assigned uuid rides the line when set.
    const payload = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: message },
      ...(uuid ? { uuid } : {}),
    })
    let outcome: FifoWriteOutcome
    try {
      outcome = writeFifoLine(session.pipePath, Buffer.from(payload + '\n'), { waitMs: FIFO_WAIT_MS })
    } catch (err) {
      return this.sendError(ws, id, `write failed: ${(err as Error).message}`)
    }
    if (outcome === 'ENXIO') return this.reapOnRefusedWrite(ws, id, sid, session, 'send-enxio')
    if (outcome === 'EAGAIN') return this.sendOk(ws, id, { ok: false, reason: 'EAGAIN', retriable: true })
    this._fifoWrites.push({ sid, message, timestamp: Date.now() })
    this._turnActive.add(sid)
    if (ids.length > 0 && session.pid) {
      this._lineRecords.set(sid, (this._lineRecords.get(sid) ?? '')
        + JSON.stringify({ pid: session.pid, ...(uuid ? { uuid } : {}), ids }) + '\n')
    }
    this.sendOk(ws, id, { ok: true })
  }

  /** A write that found the CLI gone (ENXIO, or EPIPE once its reader closed). The real daemon
   *  reaps here (handleSendCommand / handleSendRawCommand → reapSession), so the process's own
   *  exit reports nothing more and the next send is refused as session_dead. It answers with
   *  reapSession's normalized code: 0 when the stream ends in a completed turn (the mock CLI exits
   *  right after its result, so a control request sent at turn end races that exit), never a
   *  blanket -1. */
  private reapOnRefusedWrite(ws: WebSocket, id: number, sid: string, session: DaemonSession, why: string): void {
    const exitCode = reapExitCode(session)
    this.reap(sid, exitCode, why)
    session.exitCode = exitCode
    this.sendOk(ws, id, { ok: false, reason: 'ENXIO', exitCode })
  }

  /** SIMPLIFIED mirror of daemon-core.handleSendRawCommand — writes a
   *  pre-serialized JSON envelope (control_request / control_response) verbatim
   *  to the FIFO, with the same strict-ack error shape (ok:false + reason).
   *  Not mirrored: pid kill-0 precheck, pendingCtrl clearing, the async write
   *  chain (a long line is written in pieces, synchronously: writeFifoLine). */
  private cmdSendRaw(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const sid = cmd.sid as string
    const raw = cmd.raw as string
    if (!sid || !raw) return this.sendError(ws, id, 'sendRaw: missing sid or raw')
    if (this._deadSessions.has(sid)) {
      return this.sendOk(ws, id, { ok: false, reason: 'session_dead', exitCode: this._deadSessions.get(sid)! })
    }
    // The real daemon's send and sendRaw share one FIFO writer, so an injected
    // pipe fault must hit a control envelope exactly like a user message. Same
    // one-shot semantics as cmdSend; ENXIO reaps the session there too.
    // A fault injected for the next user line only (sendOnly) waits for cmdSend.
    const fault = this._sendOnlyFaults.has(sid) ? undefined : this._sendFaults.get(sid)
    if (fault) {
      this._sendFaults.delete(sid)
      switch (fault) {
        case 'not_found':
          return this.sendOk(ws, id, { ok: false, reason: 'not_found' })
        case 'session_dead':
          return this.sendOk(ws, id, { ok: false, reason: 'session_dead', exitCode: -1 })
        case 'ENXIO':
          this.reap(sid, this._sendFaultExitCodes.get(sid) ?? -1, 'sendraw-enxio')
          this._sendFaultExitCodes.delete(sid)
          return this.sendOk(ws, id, { ok: false, reason: 'ENXIO', exitCode: this._deadSessions.get(sid)! })
        case 'EAGAIN':
          return this.sendOk(ws, id, { ok: false, reason: 'EAGAIN', retriable: true })
      }
    }
    const session = this.sessions.get(sid)
    if (!session) return this.sendOk(ws, id, { ok: false, reason: 'not_found' })
    // Mirror daemon-core.handleSendRawCommand's strict-ack envelope: write
    // failures come back as {ok:false, reason} — NOT a protocol-level error —
    // so writeRaw() resolves false and callers take their no-FIFO fallback
    // exactly like production.
    let outcome: FifoWriteOutcome
    try {
      outcome = writeFifoLine(session.pipePath, Buffer.from(raw.endsWith('\n') ? raw : raw + '\n'), { waitMs: FIFO_WAIT_MS })
    } catch (err) {
      return this.sendError(ws, id, `sendRaw write failed: ${(err as Error).message}`)
    }
    if (outcome === 'ENXIO') return this.reapOnRefusedWrite(ws, id, sid, session, 'sendraw-enxio')
    if (outcome === 'EAGAIN') return this.sendOk(ws, id, { ok: false, reason: 'EAGAIN', retriable: true })
    this.sendOk(ws, id, { ok: true })
  }

  /** Mirrors daemon-core.handleAppendUserMarker — appends the walnut-injected
   *  turn-start marker line to the session's stream file. */
  private cmdAppendUserMarker(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const sid = cmd.sid as string
    const message = cmd.message as string
    const messageId = cmd.messageId as string
    if (!sid || !message || !messageId) return this.sendError(ws, id, 'appendUserMarker: missing sid, message, or messageId')
    const session = this.sessions.get(sid)
    if (!session) return this.sendOk(ws, id, { ok: false, reason: 'not_found' })
    try {
      const line = JSON.stringify({
        type: 'user',
        subtype: 'walnut-injected',
        message: { role: 'user', content: message },
        walnutMessageId: messageId,
        timestamp: new Date().toISOString(),
      }) + '\n'
      fs.appendFileSync(session.jsonlPath, line)
      const size = fs.statSync(session.jsonlPath).size
      this.sendOk(ws, id, { ok: true, size })
    } catch (err) {
      this.sendError(ws, id, `appendUserMarker failed: ${(err as Error).message}`)
    }
  }

  private cmdRename(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const oldSid = cmd.oldSid as string
    const newSid = cmd.newSid as string
    const session = this.sessions.get(oldSid)
    if (!session) return this.sendOk(ws, id, {})
    this.sessions.delete(oldSid)
    session.sid = newSid
    this.sessions.set(newSid, session)
    // Rename files
    const streamsDir = this.streamsDir
    try { fs.renameSync(session.pipePath, path.join(streamsDir, `${newSid}.pipe`)); session.pipePath = path.join(streamsDir, `${newSid}.pipe`) } catch {}
    try { fs.renameSync(session.jsonlPath, path.join(streamsDir, `${newSid}.jsonl`)); session.jsonlPath = path.join(streamsDir, `${newSid}.jsonl`) } catch {}
    this.sendOk(ws, id, {})
  }

  private cmdStop(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const sid = cmd.sid as string
    const session = this.sessions.get(sid)

    // Real daemon reply shape (daemon-standalone cmdStop): a stop is CONFIRMED
    // with `stopped:true`; a session already gone is a confirmed no-op, not a
    // bare `{}` — RemoteSessionManager.stop() treats anything without
    // `stopped:true` as "the daemon did not confirm", which then fails the
    // gracefulStop half of every cold --resume in a mock-daemon test.
    if (!session || !session.proc) {
      return this.sendOk(ws, id, { stopped: true, noop: true, reason: session ? 'already_exited' : 'not_in_registry' })
    }
    if (session.exitCode !== null) {
      return this.sendOk(ws, id, { stopped: true, noop: true, reason: 'already_exited' })
    }

    try { session.proc.kill('SIGINT') } catch { /* already dead */ }

    // Fallback SIGTERM after 2s
    const sigterm = setTimeout(() => {
      if (session.exitCode === null && session.proc) {
        try { session.proc.kill('SIGTERM') } catch { /* ignore */ }
      }
    }, 2000)

    // Confirm only once the process is gone, like the real daemon
    // (stopSessionProcess replies after the group exits). A stop confirmed while
    // the CLI still read its FIFO let the next send land in the dying process,
    // so a follow-up after a Stop was never answered.
    let replied = false
    const giveUp = setTimeout(() => {
      replied = true
      this.sendError(ws, id, 'stop: process did not exit after SIGTERM')
    }, 7000)
    void session.exited?.then(() => {
      clearTimeout(sigterm)
      clearTimeout(giveUp)
      if (!replied) this.sendOk(ws, id, { stopped: true })
    })
  }

  private cmdStatus(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const sid = cmd.sid as string
    const session = this.sessions.get(sid)

    if (!session) {
      return this.sendOk(ws, id, { alive: false })
    }

    // A process found gone is reported before the answer says so, as the real daemon's status
    // reaps it first (daemon-session-commands.ts cmdStatus: its kill check drains the CLI's last
    // lines and sends its exit, then answers). Answered "not alive" in the 100 ms before the exit
    // report, the server's liveness probe judged the death before the turn's result reached it: the
    // turn ended with no answer and its line went back to the queue (2026-12-12, a browser test
    // under load, tests/providers/mock-daemon-death-order.test.ts).
    if (session.procExited && !session.reaped) session.reportExit?.()

    this.sendOk(ws, id, {
      alive: session.exitCode === null,
      pid: session.pid,
      exitCode: session.exitCode,
    })
  }

  private cmdFsRead(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const filePath = cmd.path as string
    const encoding = cmd.encoding as string || 'utf-8'

    try {
      if (encoding === 'base64') {
        const data = fs.readFileSync(filePath)
        this.sendOk(ws, id, { data: data.toString('base64') })
      } else {
        const data = fs.readFileSync(filePath, 'utf-8')
        this.sendOk(ws, id, { data })
      }
    } catch (err) {
      this.sendError(ws, id, `fs.read failed: ${(err as Error).message}`)
    }
  }

  /** Mirrors daemon-standalone cmdFsReadRange: base64 window + eof/fileSize. */
  private cmdFsReadRange(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const filePath = cmd.path as string
    const start = typeof cmd.start === 'number' && cmd.start >= 0 ? cmd.start : 0
    const length = typeof cmd.length === 'number' && cmd.length > 0 ? (cmd.length as number) : 1024 * 1024
    if (!filePath) return this.sendError(ws, id, 'fs.readRange: missing path')
    try {
      const st = fs.statSync(filePath)
      if (start >= st.size) {
        return this.sendOk(ws, id, { data: '', bytesRead: 0, fileSize: st.size, eof: true })
      }
      const toRead = Math.min(length, st.size - start)
      const buf = Buffer.alloc(toRead)
      const fd = fs.openSync(filePath, 'r')
      const bytesRead = fs.readSync(fd, buf, 0, toRead, start)
      fs.closeSync(fd)
      this.sendOk(ws, id, {
        data: buf.subarray(0, bytesRead).toString('base64'),
        bytesRead,
        fileSize: st.size,
        eof: start + bytesRead >= st.size,
      })
    } catch (err) {
      this.sendError(ws, id, `fs.readRange failed: ${(err as Error).message}`)
    }
  }

  /** Simplified daemon-standalone cmdFsReadImage: base64 whole-file read
   *  (skips the extension/magic-byte checks — tests control the fixture). */
  private cmdFsReadImage(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const filePath = cmd.path as string
    if (!filePath) return this.sendError(ws, id, 'fs.readImage: missing path')
    try {
      const data = fs.readFileSync(filePath)
      this.sendOk(ws, id, { data: data.toString('base64'), encoding: 'base64' })
    } catch (err) {
      this.sendError(ws, id, `fs.readImage failed: ${(err as Error).message}`)
    }
  }

  private cmdFsMkdir(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const dirPath = cmd.path as string
    if (!dirPath) return this.sendError(ws, id, 'fs.mkdir: missing path')

    try {
      fs.mkdirSync(dirPath, { recursive: true })
      this.sendOk(ws, id, { created: true, resolvedPath: dirPath })
    } catch (err) {
      this.sendError(ws, id, `fs.mkdir failed: ${(err as Error).message}`)
    }
  }

  /**
   * A virtual folder tree answered before the real fs (the host-problems
   * fixture's remote hosts): null = not in the tree, fall through.
   */
  private _fsLsOverride: ((dirPath: string) => { entries: Array<{ name: string; type: string }>; resolvedPath: string } | { error: string } | null) | null = null

  setFsLsOverride(fn: typeof this._fsLsOverride): void {
    this._fsLsOverride = fn
  }

  private cmdFsLs(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const dirPath = cmd.path as string
    const virtual = this._fsLsOverride?.(dirPath) ?? null
    if (virtual) {
      if ('error' in virtual) this.sendError(ws, id, virtual.error)
      else this.sendOk(ws, id, virtual)
      return
    }

    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      this.sendOk(ws, id, {
        entries: entries.map(e => ({
          name: e.name,
          isDir: e.isDirectory(),
        })),
      })
    } catch (err) {
      this.sendError(ws, id, `fs.ls failed: ${(err as Error).message}`)
    }
  }

  /**
   * The real workspace core, built on first use (its state dir is this daemon's temp dir).
   * Its HOME and worktrees folder are set explicitly to temp dirs: the process HOME
   * when that is a temp dir (the browser fixture's), else one inside this daemon's
   * temp dir, so an exported HOME or WALNUT_WORKTREES_ROOT can never send test
   * worktrees into the user's real folders.
   */
  private _workspaceCore: ReturnType<typeof createWorkspaceCore> | null = null
  private workspaceHome(): string {
    const real = (p: string) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
    const temps = [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].map(real)
    const envHome = process.env.HOME ? real(process.env.HOME) : ''
    if (envHome && temps.some((t) => envHome.startsWith(t + path.sep))) return process.env.HOME!
    const own = path.join(this.tmpDir, 'workspace-home')
    fs.mkdirSync(own, { recursive: true })
    return own
  }
  private cmdWorkspace(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    if (!this._workspaceCore) {
      const home = this.workspaceHome()
      const worktrees = path.join(home, '.open-walnut-worktrees')
      this._workspaceCore = createWorkspaceCore({
        spawn: spawn as unknown as WorkspaceCoreDeps['spawn'],
        fs: fs as unknown as WorkspaceCoreDeps['fs'],
        path,
        homedir: () => home,
        env: { ...process.env, HOME: home, WALNUT_WORKTREES_ROOT: worktrees },
        worktreesRoot: worktrees,
        freshBase,
        stateDir: this.tmpDir,
        killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal as NodeJS.Signals) },
      })
    }
    void this._workspaceCore.handle(String(cmd.cmd), cmd).then((r) => {
      if (ws.readyState !== WebSocket.OPEN) return
      // The error reply carries the core's fields (code, probe), like the twins' sendError.
      if (r.ok) this.sendOk(ws, id, r as Record<string, unknown>)
      else ws.send(JSON.stringify({ ...r, id, ok: false, error: r.error }))
    })
  }

  private cmdList(ws: WebSocket, id: number): void {
    const list: Array<{ sid: string; alive: boolean; pid: number | null }> = []
    for (const [sid, session] of this.sessions) {
      list.push({ sid, alive: session.exitCode === null, pid: session.pid })
    }
    this.sendOk(ws, id, { sessions: list })
  }

  // ── Per-turn snapshots ('turn-snapshot-v1'), the real cores ──
  private _turnCwd = new Map<string, string>()
  private _turnActive = new Set<string>()
  private _turnsCore: ReturnType<typeof createTurnSnapshots> | null = null
  private _turnGuard: ReturnType<typeof createTurnGuard> | null = null
  private turns(): { core: ReturnType<typeof createTurnSnapshots>; guard: ReturnType<typeof createTurnGuard> } {
    if (!this._turnsCore) {
      const root = this.turnSnapshotRoot ? fs.realpathSync(this.turnSnapshotRoot) : null
      this._turnsCore = createTurnSnapshots({
        execFile: execFile as unknown as TurnSnapshotExecFile,
        fs: fs.promises as unknown as TurnSnapshotFs,
        path,
        env: process.env,
        tmpDir: this.tmpDir,
        settingsPath: path.join(this.tmpDir, 'turn-snapshots.json'),
        turnActive: (sid) => this._turnActive.has(sid),
        allowRepo: (repoRoot) => !!root && (repoRoot === root || repoRoot.startsWith(root + path.sep)),
        forceDisabled: !root,
      })
      const claudeHome = path.join(process.env.HOME || os.homedir(), '.claude')
      this._turnGuard = createTurnGuard({
        compare: (sid, cwd, files, budget) => this._turnsCore!.compareToLatest(sid, cwd, files, budget),
        repoRootOf: (cwd) => this._turnsCore!.repoRootOf(cwd),
        sessionOps: async (sid, cwd) => (await computeHostLocalChanges({ sessionId: sid, cwd, claudeHome }))?.fileMap ?? null,
        realpath: (p) => fs.promises.realpath(p),
      })
    }
    return { core: this._turnsCore, guard: this._turnGuard! }
  }

  private turnHooksOnStart(sid: string, cwd: string, withMessage: boolean): void {
    this._turnCwd.set(sid, cwd)
    if (withMessage) this._turnActive.add(sid)
    if (this.turnSnapshotRoot) this.turns().core.onTurnStart(sid, cwd)
  }

  private turnHooksOnResult(sid: string, v: number): void {
    this._turnActive.delete(sid)
    const cwd = this._turnCwd.get(sid)
    if (cwd && this.turnSnapshotRoot) this.turns().core.onTurnEnd(sid, cwd, v)
  }

  private cmdTurns(ws: WebSocket, id: number, cmd: Record<string, unknown>): void {
    const { core, guard } = this.turns()
    const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
    const cwd = typeof cmd.cwd === 'string' ? cmd.cwd : ''
    const run = async (): Promise<unknown> => {
      switch (cmd.cmd) {
        case 'turns.configure': return core.configure({ enabled: cmd.enabled, keep: cmd.keep })
        case 'turns.list': return core.list(sid, cwd)
        case 'turns.diff': return core.fileDiff(sid, cwd, Number(cmd.n), String(cmd.path ?? ''), cmd.against === 'worktree' ? 'worktree' : 'previous')
        case 'turns.restore': return core.restore({
          sid, cwd, n: Number(cmd.n), dryRun: cmd.dryRun === true,
          ...(Array.isArray(cmd.paths) ? { paths: (cmd.paths as unknown[]).map(String) } : {}),
        })
        default: return guard.guard({ sid, cwd, files: cmd.files, siblings: cmd.siblings })
      }
    }
    run().then(
      (r) => this.sendOk(ws, id, r as Record<string, unknown>),
      (err: Error & { code?: unknown }) => {
        if (ws.readyState !== WebSocket.OPEN) return
        ws.send(JSON.stringify({ id, ok: false, error: `${String(cmd.cmd)} failed: ${err.message}`, ...(typeof err.code === 'string' ? { code: err.code } : {}) }))
      },
    )
  }

  // ── JSONL Polling ──

  /**
   * Every death this daemon reports goes out after the lines the CLI wrote
   * before it, as daemon-core's reapSession drains the stream (C18,
   * drainSessionFold) before it answers ENXIO or broadcasts `dead`. Without it
   * a mock CLI that exits right after its answer, met by a control write in
   * the 50 ms between polls, was reported dead before its `result` reached the
   * server: the server took the answered line as unanswered and sent it again
   * (2026-11-04, CI run 41870554237: one peer message ran three turns, and the
   * extra turns ran into the next tests of task-wait-resume.test.ts).
   */
  /**
   * daemon-core's reapSession, once per process: the CLI's last lines first
   * (drainBeforeDeath), then the death to every client (session_state dead, with
   * the stderr tail of a process that exited with a failure code), and the next
   * send is refused as session_dead. The process's own exit, reported 100 ms late
   * by cmdStart, then reports nothing (`reaped`).
   */
  private reap(sid: string, exitCode: number, reason: string): void {
    this.drainBeforeDeath(sid)
    this._deadSessions.set(sid, exitCode)
    const session = this.sessions.get(sid)
    let stderr: string | undefined
    if (session) {
      session.reaped = true
      if (session.procExited && exitCode !== 0) {
        try { stderr = fs.readFileSync(session.jsonlPath + '.err').subarray(session.stderrStart ?? 0).toString('utf8').slice(-2000) || undefined } catch { /* none */ }
      }
    }
    this.broadcastSessionState(sid, 'dead', { exitCode, reason, ...(stderr ? { stderr } : {}) })
  }

  private drainBeforeDeath(sid: string): void {
    const session = this.sessions.get(sid)
    if (session?.subscriber) this.pollJsonl(session.subscriber, sid, session)
  }

  private pollJsonl(ws: WebSocket, sid: string, session: DaemonSession): void {
    if (ws.readyState !== WebSocket.OPEN) {
      if (session.pollTimer) clearInterval(session.pollTimer)
      return
    }

    try {
      const stat = fs.statSync(session.jsonlPath)
      if (stat.size <= session.offset) return

      const fd = fs.openSync(session.jsonlPath, 'r')
      const buf = Buffer.alloc(stat.size - session.offset)
      fs.readSync(fd, buf, 0, buf.length, session.offset)
      fs.closeSync(fd)
      const completeEnd = buf.lastIndexOf(0x0a) + 1
      for (const line of buf.subarray(0, completeEnd).toString('utf-8').split('\n').slice(0, -1)) {
        session.offset += Buffer.byteLength(line, 'utf-8') + 1
        if (line.trim()) {
          this.sendEvent(ws, 'jsonl', { sid, line, v: session.offset })
          if (line.includes('"type":"result"')) this.turnHooksOnResult(sid, session.offset)
        }
      }
    } catch { /* file not ready yet */ }
  }

  // ── Test Injection API ──

  /** Inject a one-shot fault that the next `cmdSend` for `sid` will return. */
  injectSendFault(sid: string, reason: SendFault, opts: { exitCode?: number; sendOnly?: boolean } = {}): void {
    this._sendFaultExitCodes.delete(sid)
    this._sendOnlyFaults.delete(sid)
    if (reason === null) this._sendFaults.delete(sid)
    else this._sendFaults.set(sid, reason)
    // A test that needs the user line itself to meet the fault: a control write
    // (a settings read-back, a status question) in between does not take it.
    if (reason !== null && opts.sendOnly) this._sendOnlyFaults.add(sid)
    // The code the reap reports for an injected ENXIO: -1 by default; 0 is what the
    // real daemon reports for a CLI whose stream ends in a completed turn.
    if (reason === 'ENXIO' && opts.exitCode !== undefined) this._sendFaultExitCodes.set(sid, opts.exitCode)
  }

  /**
   * Inject a SPAWN failure that every `cmdStart` returns until cleared.
   *
   * The DAEMON owns the spawn, so the CLI path passed to `new ClaudeCodeSession(...)`
   * can never cause one: an unreachable binary just makes the daemon spawn its own
   * default mock-claude. This is the only way for a test to exercise
   * `transport.start()` rejecting (envelope `ok:false`), which is what real
   * spawn failures look like on the wire — `daemon-standalone.ts` cmdStart
   * sendError()s on a missing cwd, a failed mkfifo, or `!proc.pid`.
   *
   * STICKY, unlike injectSendFault's one-shot: a genuinely broken host fails
   * EVERY spawn attempt, and the loop-regression tests need each retry to keep
   * failing so a resurrected retry loop still shows up as N batch-failures.
   * Call `injectStartFault(null)` to clear.
   */
  injectStartFault(reason: string | null, data?: Record<string, unknown>): void {
    this._startFault = reason
    // Extra envelope fields the real daemon sends beside the text (errorKind,
    // reason, code: e.g. the cli-owner refusal's session_live).
    this._startFaultData = reason ? data : undefined
  }

  /** Broadcast a `session_state` event to all connected ws clients. */
  emitSessionState(sid: string, state: 'spawning' | 'running' | 'dead', extra: Record<string, unknown> = {}): void {
    this.broadcastSessionState(sid, state, extra)
  }

  /** Broadcast an arbitrary event (wire-level: `{ev, ...payload}`) to all clients. */
  emitEvent(ev: string, payload: Record<string, unknown>): void {
    const msg = JSON.stringify({ ev, ...payload })
    for (const ws of this._wsClients) {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(msg) } catch { /* ignore */ }
      }
    }
  }

  /** Send an event to ONE client by connIndex — e.g. deliver stt-request on
   *  the bulk socket only (mirrors the daemon's first-client relay pick). */
  emitEventTo(connIndex: number, ev: string, payload: Record<string, unknown>): boolean {
    for (const ws of this._wsClients) {
      if (this._connIndices.get(ws) === connIndex && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ ev, ...payload })) } catch { return false }
        return true
      }
    }
    return false
  }

  /**
   * Mark a session as "dead" on the server — next cmdSend returns session_dead,
   * and a session_state=dead event is broadcast to all clients.
   */
  simulateDeath(sid: string, exitCode: number = 1): void {
    this.drainBeforeDeath(sid)
    this._deadSessions.set(sid, exitCode)
    const session = this.sessions.get(sid)
    if (session) {
      session.reaped = true
      session.exitCode = exitCode
      if (session.pollTimer) {
        clearInterval(session.pollTimer)
        session.pollTimer = null
      }
    }
    this.broadcastSessionState(sid, 'dead', { exitCode, reason: 'simulate-death' })
  }

  /** Seed a session entry without spawning a real CLI — for orphan/adoption tests. */
  seedSession(sid: string, opts: { pid?: number; alive?: boolean; jsonlContent?: string; pendingCtrl?: DaemonSession['pendingCtrl'] } = {}): void {
    const streamsDir = this.streamsDir
    const pipePath = path.join(streamsDir, `${sid}.pipe`)
    const jsonlPath = path.join(streamsDir, `${sid}.jsonl`)
    if (opts.jsonlContent) fs.writeFileSync(jsonlPath, opts.jsonlContent)
    const session: DaemonSession = {
      sid,
      proc: null,
      pid: opts.pid ?? 99999,
      pipePath,
      jsonlPath,
      pollTimer: null,
      offset: 0,
      exitCode: opts.alive === false ? 1 : null,
      ...(opts.pendingCtrl ? { pendingCtrl: opts.pendingCtrl } : {}),
    }
    this.sessions.set(sid, session)
  }

  /** Restart the MockDaemon (simulating daemon crash + recovery). */
  async restart(options: { preserveRegistry?: boolean } = {}): Promise<void> {
    const preservedSessions = options.preserveRegistry ? new Map(this.sessions) : null
    const savedPort = this._port
    // Close WS cleanly
    if (this.wss) {
      for (const client of this.wss.clients) {
        try { client.terminate() } catch { /* ignore */ }
      }
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()))
      this.wss = null
    }
    this._wsClients.clear()
    if (!preservedSessions) {
      this.sessions.clear()
    }
    // Reopen on same port
    this.wss = new WebSocketServer({ port: savedPort, host: '127.0.0.1' })
    await new Promise<void>((resolve, reject) => {
      this.wss!.on('listening', resolve)
      this.wss!.on('error', reject)
    })
    this.wss.on('connection', (ws) => this.registerClient(ws))
  }

  /** Full command history for test assertions. */
  getCommandHistory(): Array<{ cmd: string; payload: Record<string, unknown>; timestamp: number; connIndex: number }> {
    return [...this._commandHistory]
  }

  /** Absolute path of a session's stream file (for marker-line assertions). */
  streamFilePath(sid: string): string {
    return path.join(this.streamsDir, `${sid}.jsonl`)
  }

  /** Commands matching `cmd` name. */
  getCommandHistoryFor(cmd: string): Array<{ payload: Record<string, unknown>; timestamp: number; connIndex: number }> {
    return this._commandHistory
      .filter((e) => e.cmd === cmd)
      .map(({ payload, timestamp, connIndex }) => ({ payload, timestamp, connIndex }))
  }

  /** `send` messages that reached a live FIFO, oldest first. */
  getFifoWrites(): Array<{ sid: string; message: string; timestamp: number }> {
    return [...this._fifoWrites]
  }

  /** Clear recorded command history (useful between assertions in the same test). */
  clearCommandHistory(): void {
    this._commandHistory = []
    this._fifoWrites = []
    this.triggerSets.length = 0
  }

  /** Number of currently-open WS client connections. */
  get clientCount(): number {
    return this._wsClients.size
  }

  /** Server-side terminate the client at `connIndex` (connection order). */
  killClient(connIndex: number): boolean {
    for (const ws of this._wsClients) {
      if (this._connIndices.get(ws) === connIndex) {
        try { ws.terminate() } catch { /* ignore */ }
        return true
      }
    }
    return false
  }

  /** Make subsequent `hello` replies report a DIFFERENT instanceId —
   *  exercises the bulk channel's daemon-identity mismatch guard. */
  injectHelloInstanceMismatch(on: boolean): void {
    this._helloInstanceMismatch = on
  }

  /** Swallow (never reply to) the NEXT command named `cmd` — one-shot.
   *  Forces the client's per-command timeout to fire. */
  swallowNextCommand(cmd: string): void {
    this._swallowNext.add(cmd)
  }

  /** Answer the next `times` commands named `cmd` with `ok: false` and `error` (recorded in the history, nothing done). */
  refuseNextCommand(cmd: string, error: string, times = 1): void {
    this._refuseNext.set(cmd, { error, times })
  }

  /** Swallow EVERY command named `cmd` for session `sid` (no reply, nothing done) until
   *  `release` is called: a layer between the queue and the delivery that never answers. */
  holdCommandsFor(cmd: string, sid: string): { release: () => void } {
    const key = `${cmd}\u0000${sid}`
    this._held.add(key)
    return { release: () => { this._held.delete(key) } }
  }

  // ── Helpers ──

  /** Broadcast a session_state event to all connected ws clients. */
  private broadcastSessionState(sid: string, state: string, extra: Record<string, unknown> = {}): void {
    const payload = JSON.stringify({ ev: 'session_state', sid, state, ...extra })
    for (const ws of this._wsClients) {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(payload) } catch { /* ignore */ }
      }
    }
  }

  /** ACP op forwarding — mirrors daemon-standalone's cmdAcpOp response shapes. */
  private cmdAcpOp(ws: WebSocket, id: number, cmd: Record<string, unknown>, op: string): void {
    const { sid, ...params } = cmd as { sid?: string }
    if (!sid) return this.sendError(ws, id, op + ': missing sid')
    delete (params as Record<string, unknown>).cmd
    delete (params as Record<string, unknown>).id
    delete (params as Record<string, unknown>).traceId
    void this._acp.acpOp(sid, op, params as Record<string, unknown>).then((resp) => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (resp.ok) this.sendOk(ws, id, { result: resp.result })
      else ws.send(JSON.stringify({ id, ok: false, error: resp.error?.message ?? 'acp op failed', errorKind: resp.error?.kind }))
    })
  }

  private sendOk(ws: WebSocket, id: number, data: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ id, ok: true, ...data }))
    }
  }

  /** Each command this mock answered "unknown command", in order (the class the connect guard keeps empty). */
  private _unknownAnswered: string[] = []
  unknownCommandsAnswered(): string[] { return [...this._unknownAnswered] }

  private sendError(ws: WebSocket, id: number, error: string, data?: Record<string, unknown>): void {
    if (error.startsWith('unknown command')) this._unknownAnswered.push(error.replace(/^unknown command:?\s*/, ''))
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ ...data, id, ok: false, error }))
    }
  }

  private sendEvent(ws: WebSocket, ev: string, data: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ ev, ...data }))
    }
  }
}

/**
 * The exit code daemon-core's reapSession reports for a dead CLI: its own code
 * (-1 while the death is only seen as a readerless FIFO), normalized to 0 when
 * the stream file's last line is a completed turn's `result` (a simplified form of
 * the daemon's fold verdict, daemon-fold.ts settledTurnEnd).
 */
function reapExitCode(session: DaemonSession): number {
  const code = session.exitCode ?? -1
  if (code === 0) return 0
  try {
    const stat = fs.statSync(session.jsonlPath)
    const len = Math.min(stat.size, 8192)
    const buf = Buffer.alloc(len)
    const fd = fs.openSync(session.jsonlPath, 'r')
    try { fs.readSync(fd, buf, 0, len, stat.size - len) } finally { fs.closeSync(fd) }
    const lines = buf.toString('utf-8').split('\n').map((l) => l.trim()).filter(Boolean)
    const last = JSON.parse(lines[lines.length - 1] ?? '') as { type?: string; subtype?: string }
    const failed = last.subtype === 'error_max_turns' || last.subtype === 'error_during_execution'
    return last.type === 'result' && !failed ? 0 : code
  } catch {
    return code
  }
}

/**
 * Create and start a MockDaemon. Caller must call stop() when done.
 */
export async function createMockDaemon(options: MockDaemonOptions = {}): Promise<MockDaemon> {
  const daemon = new MockDaemon(options)
  await daemon.start()
  return daemon
}
