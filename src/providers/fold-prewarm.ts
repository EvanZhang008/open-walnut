/**
 * Fold prewarm: prepare the next daemon's fold checkpoints while the running
 * daemon still serves.
 *
 * Why: replacing the local daemon (a deploy that changes daemon code) makes the
 * new daemon adopt every live CLI by folding its stream file before it listens.
 * Checkpoints keep that short, but a checkpoint FORMAT change rejects all of
 * them. On 2026-10-26 the new daemon folded 8.8 GB that way (one 3.2 GB stream
 * took 354s): 7 minutes with no local sessions, every message failing with
 * "port file not created within 10s".
 *
 * So before stopping a daemon of another version, the server runs the NEW
 * binary with `--prewarm-folds`. It folds each registered session's stream and
 * writes `<stream>.jsonl.fold.next`, which the old daemon never writes, and the
 * new daemon's adopt then folds only what came after. The prewarm is best
 * effort: a failure or the deadline just lets the upgrade go ahead as before,
 * and a run cut short still saves how far it got (every 256 MB, and at its own
 * deadline), so the adopt has that much less to fold.
 *
 * One prewarm per daemon dir: a lock file names the running one, and a second
 * server (a deploy restarts the server every few minutes) waits for it instead
 * of folding the same gigabytes again. It runs in its own process group so a
 * server restart does not end it halfway through a whale stream.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { singleFile } from '../lib/single-file.js'
import { FOLD_CHECKPOINT_FORMAT } from './fold-checkpoint-core.js'
import { sameStreamEpoch, streamEpochOf } from './stream-epoch-core.js'
import { FOLD_PREWARM_REGISTRY_ENV } from './session-registry-path.js'

/** A stream smaller than this folds fast enough at boot (fold-checkpoint-core MIN_BYTES). */
export const FOLD_PREWARM_MIN_BYTES = 8 * 1024 * 1024
/** Upper bound on one prewarm; past it the upgrade goes ahead without it. */
export const FOLD_PREWARM_MAX_MS = 10 * 60_000
/** The child stops this long before the deadline, saving its progress, so the
 *  backstop kill never has to cut a fold in the middle. */
const CHILD_DEADLINE_MARGIN_MS = 20_000
const LOCK_FILE = 'fold-prewarm.json'
const POLL_MS = 1000

export interface FoldPrewarmResult {
  /** 'ran': this call ran it; 'waited': another server's prewarm ran it. */
  outcome: 'ran' | 'waited'
  sessions?: number
  written?: number
  /** Streams the child's deadline stopped part way (their progress is saved). */
  cut?: number
  /** The registry the child read (its own report), to compare with the one the server named. */
  registryFileRead?: string
  /** The child found that registry missing or torn, and prepared nothing. */
  childRegistry?: 'missing' | 'unreadable'
  ms: number
}

/** Why a prewarm had nothing to do. */
export type FoldPrewarmSkip = 'no-registry' | 'unreadable-registry' | 'no-large-stream' | 'checkpoints-fresh'

/** Whether the registry at `registryFile` (session-registry-path.ts) has a stream worth preparing, and how many sessions it holds. */
export type FoldPrewarmNeed = { need: true; sessions: number } | { need: false; why: FoldPrewarmSkip }

/** What one prewarm did, for the log (foldPrewarmLogLine): the registry the server resolved, then skipped or run. */
export type FoldPrewarmReport = { registryFile: string } & ({ skipped: FoldPrewarmSkip } | ({ registered: number } & FoldPrewarmResult))

/**
 * Less than this left to fold behind the checkpoints: a start folds it itself in a moment (about 10 ms
 * per MB) sooner than a child process can. 2026-12-27: the child took 0.8 to 2.3 s of each update of a
 * dev host, in which the host answers nobody, right after its old Walnut server had saved every fold.
 */
export const FOLD_PREWARM_LEFT_BYTES = 32 * 1024 * 1024

/** How far the checkpoint at `file` reaches in this build's format, of the stream file `epoch` names, from its first bytes (fold-checkpoint-core.ts write), else 0. */
async function checkpointReach(file: string, epoch: string): Promise<number> {
  const fh = await fs.promises.open(file, 'r').catch(() => null)
  if (!fh) return 0
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(256), 0, 256, 0)
    const m = /^\{"v":(\d+),"epoch":"([^"]*)","boundary":(\d+),/.exec(buffer.toString('utf-8', 0, bytesRead))
    return m && Number(m[1]) === FOLD_CHECKPOINT_FORMAT && sameStreamEpoch(m[2]!, epoch) ? Number(m[3]) : 0
  } catch { return 0 } finally { await fh.close().catch(() => {}) }
}

/**
 * `sameBuild`: the runtime about to start is this very build, so its checkpoint format is known here and
 * a registry whose folds are nearly all saved needs no child (an upgrade's next build may read another).
 */
export async function foldPrewarmNeed(registryFile: string, o: { sameBuild?: boolean } = {}): Promise<FoldPrewarmNeed> {
  let sessions: Record<string, { jsonlPath?: unknown }>
  try {
    const raw = await fs.promises.readFile(registryFile, 'utf-8')
    const data = JSON.parse(raw) as { sessions?: unknown }
    if (!data || typeof data.sessions !== 'object' || !data.sessions || Array.isArray(data.sessions)) return { need: false, why: 'unreadable-registry' }
    sessions = data.sessions as Record<string, { jsonlPath?: unknown }>
  } catch (err) {
    return { need: false, why: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no-registry' : 'unreadable-registry' }
  }
  // Counted as the child counts them (daemon-session-fold.ts prewarmFoldCheckpoints): sessions with a stream.
  const streams = Object.values(sessions).map((entry) => entry && entry.jsonlPath).filter((p): p is string => typeof p === 'string' && !!p)
  let large = 0
  let left = 0
  for (const jsonlPath of streams) {
    let st: fs.Stats
    try { st = await fs.promises.stat(jsonlPath) } catch { continue /* gone: nothing to prepare */ }
    const size = st.size
    if (size < FOLD_PREWARM_MIN_BYTES) continue
    large++
    if (!o.sameBuild) break
    // One that reaches past the file is of another file: nothing of this one is saved.
    const reach = Math.max(...(await Promise.all([checkpointReach(`${jsonlPath}.fold`, streamEpochOf(st)), checkpointReach(`${jsonlPath}.fold.next`, streamEpochOf(st))])).map((r) => (r <= size ? r : 0)))
    left += size - reach
    if (left > FOLD_PREWARM_LEFT_BYTES) break
  }
  if (large === 0) return { need: false, why: 'no-large-stream' }
  return o.sameBuild && left <= FOLD_PREWARM_LEFT_BYTES ? { need: false, why: 'checkpoints-fresh' } : { need: true, sessions: streams.length }
}

const SKIP_LINES: Record<FoldPrewarmSkip, { level: 'info' | 'warn'; msg: string }> = {
  // A host that never ran a session has none: said plainly, never "done".
  'no-registry': { level: 'info', msg: 'fold prewarm skipped: no session registry' },
  'unreadable-registry': { level: 'warn', msg: 'fold prewarm skipped: the session registry does not read' },
  'no-large-stream': { level: 'info', msg: 'fold prewarm skipped: no stream needs it' },
  'checkpoints-fresh': { level: 'info', msg: 'fold prewarm skipped: every fold is saved' },
}

/**
 * The log line of a prewarm: what it did, with the registry it was for. "done" only for a run
 * that read the registry the server named; a child that read another file, found none, or (an
 * older build that does not say which file) found no session where the server counted some is a
 * warning: the 2026-12-15 class of bug showing again. The same file read with no session left
 * (they ended in between) is no warning.
 */
export function foldPrewarmLogLine(report: FoldPrewarmReport): { level: 'info' | 'warn'; msg: string; data: Record<string, unknown> } {
  if ('skipped' in report) return { ...SKIP_LINES[report.skipped], data: { registryFile: report.registryFile } }
  const { registryFile, registered, outcome, sessions, written, cut, registryFileRead, childRegistry, ms } = report
  const data = { registryFile, registered, sessions, written, cut, prewarmMs: ms }
  if (outcome === 'waited') return { level: 'info', msg: 'fold prewarm done by another server', data }
  if (childRegistry) return { level: 'warn', msg: 'fold prewarm: the child found no session registry', data: { ...data, registryFileRead, childRegistry } }
  if (registryFileRead !== undefined && registryFileRead !== registryFile) {
    return { level: 'warn', msg: 'fold prewarm read another registry', data: { ...data, registryFileRead } }
  }
  if (registryFileRead === undefined && registered > 0 && sessions === 0) {
    return { level: 'warn', msg: 'fold prewarm: the child did not say which registry it read, and found no session', data }
  }
  return { level: 'info', msg: 'fold prewarm done', data }
}

function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

interface PrewarmLock { pid: number; version: string; startedAt: number }

function readLock(file: string): PrewarmLock | null {
  try {
    const lock = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<PrewarmLock>
    if (typeof lock.pid !== 'number' || typeof lock.version !== 'string' || typeof lock.startedAt !== 'number') return null
    return lock as PrewarmLock
  } catch {
    return null
  }
}

/**
 * The command that runs `binaryPath`'s prewarm, by the rule that starts the
 * daemon (LocalDaemon.spawnDaemonWithEnv): the compiled Walnut file is its own
 * daemon (`walnut __daemon`, src/binary/main.ts), whose bare first word would
 * go to the CLI; a source daemon runs on this runtime; a daemon binary as itself.
 */
export function prewarmCommand(
  binaryPath: string,
  execPath: string = process.execPath,
  compiled: boolean = singleFile() !== null,
): [string, string[]] {
  if (compiled && binaryPath === execPath) return [execPath, ['__daemon', '--prewarm-folds']]
  // A script runs on this runtime: the daemon bundle (.js), or its source (.ts) under bun.
  if (/\.(js|ts)$/.test(binaryPath)) return [execPath, [binaryPath, '--prewarm-folds']]
  return [binaryPath, ['--prewarm-folds']]
}

/**
 * Run (or wait for) the prewarm of `binaryPath` against the daemon dir (its lock) and the
 * registry the server resolved for the runtime it is for (`registryFile`, handed to the child:
 * it runs in no mode that could say). Resolves when it is over; rejects when it failed. Never
 * stops or touches a daemon.
 */
export async function runFoldPrewarm(opts: {
  binaryPath: string
  version: string
  daemonDir: string
  registryFile: string
  env: NodeJS.ProcessEnv
  stderrFd?: number | null
  maxMs?: number
}): Promise<FoldPrewarmResult> {
  const startedAt = Date.now()
  const maxMs = opts.maxMs ?? FOLD_PREWARM_MAX_MS
  const lockFile = path.join(opts.daemonDir, LOCK_FILE)
  const held = readLock(lockFile)
  if (held && held.version === opts.version && held.pid !== process.pid && pidAlive(held.pid)
    && startedAt - held.startedAt < maxMs) {
    const deadline = held.startedAt + maxMs
    while (pidAlive(held.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, POLL_MS))
    return { outcome: 'waited', ms: Date.now() - startedAt }
  }

  const [cmd, args] = prewarmCommand(opts.binaryPath)
  const child = spawn(cmd, args, {
    detached: true,
    cwd: opts.daemonDir,
    stdio: ['ignore', 'pipe', opts.stderrFd ?? 'ignore'],
    // The child's own clock: it outlives this server (detached), so a restart
    // mid-run must not leave it folding past the deadline.
    env: {
      ...opts.env,
      WALNUT_FOLD_PREWARM_DEADLINE: String(startedAt + Math.max(maxMs / 2, maxMs - CHILD_DEADLINE_MARGIN_MS)),
      [FOLD_PREWARM_REGISTRY_ENV]: opts.registryFile,
    },
  })
  const pid = child.pid ?? 0
  if (pid > 1) {
    try {
      fs.writeFileSync(lockFile, JSON.stringify({ pid, version: opts.version, startedAt }), { mode: 0o600 })
    } catch { /* a missing lock only costs a second server a duplicate prewarm */ }
  }
  let out = ''
  child.stdout?.on('data', (chunk: Buffer) => { if (out.length < 4096) out += chunk.toString() })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Only the child we spawned, never a group or a pid we did not start.
        child.kill('SIGTERM')
        reject(new Error(`fold prewarm exceeded ${Math.round(maxMs / 1000)}s`))
      }, maxMs)
      timer.unref?.()
      child.once('error', (err) => { clearTimeout(timer); reject(err) })
      child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode) })
    })
    if (code !== 0) throw new Error(`fold prewarm exited with code ${code}`)
    let summary: { sessions?: number; written?: number; cut?: number; registryFile?: string; registry?: string } = {}
    try { summary = JSON.parse(out.trim().split('\n').pop() || '{}') } catch { /* counts are informational */ }
    return {
      outcome: 'ran', sessions: summary.sessions, written: summary.written, cut: summary.cut,
      ...(typeof summary.registryFile === 'string' ? { registryFileRead: summary.registryFile } : {}),
      ...(summary.registry === 'missing' || summary.registry === 'unreadable' ? { childRegistry: summary.registry } : {}),
      ms: Date.now() - startedAt,
    }
  } finally {
    const lock = readLock(lockFile)
    if (lock && lock.pid === pid) { try { fs.unlinkSync(lockFile) } catch { /* already gone */ } }
  }
}
