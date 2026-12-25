/**
 * The receiving side of a standby target on another host (remote-transport.ts): what
 * `walnut standby receive <op> <dir>` runs on the standby machine, asked by the leader through
 * that machine's daemon (`exec.script`). Every op works on a target directory of this machine
 * with the same StandbyTarget a local target uses, so the rules do not change with the place:
 * every chunk and every file checked, one step to switch, a kill or a full disk leaves the batch
 * before whole.
 *
 *   init      make the target (owner-only), finish an apply a kill cut off, and, when asked,
 *             export its chunk list and current files into `.incoming/` for the leader to read
 *   apply     make a batch current from an upload the leader wrote into `.incoming/` (a
 *             BatchUpload: the files that differ from this target's current batch), then verify;
 *             run as a background job, it keeps its state in a status file (apply-status.ts),
 *             and while it runs the other ops say the target is busy
 *   verify    find, save and repair direct edits of the copy (verify.ts)
 *   reported  mark one drift report as handed to Walnut Health
 *   job       an apply job's status, and whether its process still lives here (remote-apply.ts)
 *
 * Each op prints one line, RECEIVE_MARK and its JSON answer, and nothing in the answer is the
 * copy's content. It reads and writes only `dir`: never this machine's own Walnut home. One
 * exception, outside every home: `init` keeps this machine's standby pointer beside its machine id
 * (providers/standby-watch-files.ts, `standby-watch.json`), from which the daemon starts the
 * takeover watch on a machine that never led (providers/daemon-standby-watch.ts).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { probeJob, refuseWhileApplying, withStatus } from './apply-status.js'
import { CHUNK_ID, sha256 } from './chunks.js'
import { reportPendingDrift, type DriftReport } from './drift.js'
import { StandbyTarget, type CommitHooks } from './target.js'
import { checkTargetPlace, currentFiles, isNestedTarget, manifestPath, readState, targetPaths, writeDurable, type TargetPaths } from './target-files.js'
import { compareBatchPaths, type BatchFile, type BatchManifest, type BatchUpload, type CommitResult, type StandbyState } from './types.js'
import { verifyStandby, type VerifyResult } from './verify.js'
import { parseStandbyWatchPointer, standbyPointerFresh, standbyWatchFiles, type StandbyWatchPointer } from '../../providers/standby-watch-files.js'
import { log } from '../../logging/index.js'
import { removeTree } from '../../utils/remove-tree.js'

const gzip = promisify(zlib.gzip)
const gunzip = promisify(zlib.gunzip)

export const RECEIVE_MARK = 'walnut-standby-receive: '
export const INCOMING = '.incoming'
/** An upload the leader left behind (its link went) is removed after this long. */
const INCOMING_STALE_MS = 60 * 60_000
/** An export is read right after the init that wrote it; older ones are removed by the next init. */
const EXPORT_STALE_MS = 2 * 60_000

/** The current manifest file's identity: the leader keeps its parsed files while this holds. */
export interface ManifestRef { n: number; size: number; mtimeMs: number; ino: number }

export interface InitAnswer {
  state: StandbyState
  manifest: ManifestRef | null
  exported?: { path: string; size: number }
  /** What of a batch this receiver reads beyond its files: 'dirs' (BatchManifest.dirs). An older one names none, and the leader leaves them out. */
  reads?: string[]
}

/** BatchManifest fields this receiver keeps beyond its files (InitAnswer.reads). */
export const RECEIVER_READS = ['dirs']
export interface ApplyAnswer { commit: CommitResult; manifest: ManifestRef | null; verify?: VerifyResult & { driftTotal: number }; pending?: PendingDrift[] }
export interface VerifyAnswer { verify: VerifyResult & { driftTotal: number }; pending: PendingDrift[] }
export interface TargetExport { chunks?: string[]; files?: BatchFile[] }

/** A file the leader names must lie in the target's `.incoming/`, and nowhere else. */
function incomingFile(t: TargetPaths, file: string): string {
  const dir = path.join(t.root, INCOMING)
  const abs = path.resolve(file)
  if (path.dirname(abs) !== dir || !/^[A-Za-z0-9._-]+$/.test(path.basename(abs))) throw new Error(`${file} is not a file of ${dir}`)
  return abs
}

async function manifestRef(t: TargetPaths, state: StandbyState): Promise<ManifestRef | null> {
  if (!state.current) return null
  const st = await fs.stat(manifestPath(t, state.current.manifest))
  return { n: state.current.manifest, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino }
}

async function sweepIncoming(dir: string, now: number): Promise<void> {
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const p = path.join(dir, name)
    const st = await fs.lstat(p).catch(() => null)
    const stale = name.startsWith('export-') ? EXPORT_STALE_MS : INCOMING_STALE_MS
    if (st && now - st.mtimeMs > stale) await removeTree(p).catch(() => {})
  }
}

async function chunkList(t: TargetPaths): Promise<string[]> {
  const out: string[] = []
  for (const sub of await fs.readdir(t.chunks).catch(() => [] as string[])) {
    if (!/^[0-9a-f]{2}$/.test(sub)) continue
    for (const name of await fs.readdir(path.join(t.chunks, sub)).catch(() => [] as string[])) if (CHUNK_ID.test(name)) out.push(name)
  }
  return out
}

/** Items of a drift report or a verify pass an answer carries (the rest stay in the report on that host). */
const ANSWER_ITEMS = 50
/** Reports an answer carries; the next pass carries the rest. */
const ANSWER_REPORTS = 20

/** A drift report as an answer carries it: its first items and how many it has. */
export type PendingDrift = DriftReport & { total: number }

/** The drift reports not yet handed to Walnut Health, oldest first, each cut to its first items. */
async function pendingDrift(t: TargetPaths): Promise<PendingDrift[]> {
  const out: PendingDrift[] = []
  await reportPendingDrift(t, async (r) => {
    if (out.length < ANSWER_REPORTS) out.push({ ...r, items: r.items.slice(0, ANSWER_ITEMS), total: r.items.length })
    return false
  })
  return out
}

/** A verify result as an answer carries it: its first items and how many it found. */
function answerVerify(v: VerifyResult): VerifyResult & { driftTotal: number } {
  return { ...v, drift: v.drift.slice(0, ANSWER_ITEMS), driftTotal: v.drift.length }
}

export const sameManifestRef = (a: ManifestRef | null | undefined, b: ManifestRef | null | undefined): boolean =>
  !!a && !!b && a.n === b.n && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino

/**
 * This machine's standby pointer names `dir` (the header's one exception) while the leader's config in its copy turns
 * the switchable_leader experiment on: written when it named another folder, did not read, or is an hour old; otherwise
 * left as it is. With the experiment off there, nothing of the watch is written on this machine, and a pointer to this
 * folder is removed (the daemon then ends the watch it ran): the takeover's watch runs only where the leader turned it on.
 * Looked at by `init` (the copy as it is) and after each `apply` (the copy that batch made current). Durable, owner-only.
 */
async function keepStandbyPointer(dir: string, env: NodeJS.ProcessEnv, now: number): Promise<void> {
  const standbyDir = path.resolve(dir)
  // A target inside the standby folder (the carry of the sessions' records) has its own init: the pointer stays on
  // the folder (else it would flip between the two at every batch).
  if (isNestedTarget(standbyDir)) return
  const file = standbyWatchFiles(env).pointer
  const held = parseStandbyWatchPointer(await fs.readFile(file, 'utf8').catch(() => ''))
  if (!(await leaderTurnsTakeoverOn(standbyDir))) {
    if (held && path.resolve(held.standbyDir) === standbyDir) await fs.rm(file, { force: true })
    return
  }
  if (standbyPointerFresh(held, standbyDir, now)) return
  const pointer: StandbyWatchPointer = { v: 1, standbyDir, at: new Date(now).toISOString() }
  await writeDurable(file, `${JSON.stringify(pointer, null, 2)}\n`, 0o600)
}

/** Whether the leader's config in this folder's copy has the switchable_leader experiment on (its config read whole). */
async function leaderTurnsTakeoverOn(standbyDir: string): Promise<boolean> {
  const { readCopySwitchConfig } = await import('../leader/switch/settings.js')
  return (await readCopySwitchConfig(targetPaths(standbyDir).copy, 1_000)).flag
}

/**
 * `files` exports the current batch's files unless they are the ones the leader already holds
 * (`haveManifest`, the manifest file it read them from, unchanged since). `env`: where this machine's
 * standby pointer goes (default this process's: its HOME, WALNUT_MACHINE_ID_FILE).
 */
export async function receiveInit(dir: string, opts: { exportTo?: string; chunks?: boolean; files?: boolean; haveManifest?: ManifestRef | null; now?: number; env?: NodeJS.ProcessEnv } = {}): Promise<InitAnswer> {
  const target = new StandbyTarget(dir)
  await target.init()
  const t = target.t
  // The target exists: the pointer may name it. A pointer that cannot be written fails no batch (the watch then
  // keeps the folder it knew, or none).
  await keepStandbyPointer(t.root, opts.env ?? process.env, opts.now ?? Date.now()).catch((err: unknown) => {
    log.session.warn('standby receive: the takeover watch\'s pointer was not kept', { dir: t.root, error: err instanceof Error ? err.message : String(err) })
  })
  const incoming = path.join(t.root, INCOMING)
  await fs.mkdir(incoming, { recursive: true, mode: 0o700 })
  await sweepIncoming(incoming, opts.now ?? Date.now())
  // Under the target's lock: an apply finishing meanwhile removes chunks only its replaced versions used.
  return target.locked(async () => {
    const state = await readState(t)
    const answer: InitAnswer = { state, manifest: await manifestRef(t, state), reads: RECEIVER_READS }
    if (opts.exportTo) {
      const file = incomingFile(t, opts.exportTo)
      const out: TargetExport = {}
      if (opts.chunks) out.chunks = await chunkList(t)
      if (opts.files && !sameManifestRef(answer.manifest, opts.haveManifest)) out.files = await currentFiles(t, state)
      const gz = await gzip(Buffer.from(JSON.stringify(out)))
      await writeDurable(file, gz, 0o600)
      answer.exported = { path: file, size: gz.length }
    }
    return answer
  })
}

/** The whole manifest from an upload and this target's current batch, checked against the leader's hash. */
export async function composeManifest(t: TargetPaths, upload: BatchUpload): Promise<BatchManifest> {
  if (upload.format !== 'walnut-standby-upload' || upload.version !== 1) throw new Error('not a standby upload this version reads')
  const state = await readState(t)
  const at = state.current?.batch ?? null
  if (upload.base !== at) throw new Error(`the upload is against batch ${upload.base ?? 'none'}, the target holds ${at ?? 'none'}`)
  const files = new Map((upload.base === null ? [] : await currentFiles(t, state)).map((f) => [f.p, f]))
  for (const p of upload.dels) files.delete(p)
  for (const f of upload.puts) files.set(f.p, f)
  const { format, version, batch, takenAt, dirs } = upload.head
  const manifest: BatchManifest = { format, version, batch, takenAt, files: [...files.values()].sort(compareBatchPaths), ...(dirs ? { dirs } : {}) }
  if (sha256(Buffer.from(JSON.stringify(manifest))) !== upload.hash) throw new Error('the rebuilt manifest does not match the leader\'s')
  return manifest
}

/** `env`: where this machine's standby pointer goes, as for receiveInit (default this process's). */
export async function receiveApply(dir: string, uploadFile: string, opts: { verify?: boolean; hooks?: CommitHooks; status?: string; env?: NodeJS.ProcessEnv } = {}): Promise<ApplyAnswer> {
  const t = new StandbyTarget(dir).t
  if (!opts.status) return applyNow(dir, incomingFile(t, uploadFile), opts, () => {})
  return withStatus(incomingFile(t, opts.status), (setBatch) => applyNow(dir, incomingFile(t, uploadFile), opts, setBatch))
}

async function applyNow(dir: string, file: string, opts: { verify?: boolean; hooks?: CommitHooks; env?: NodeJS.ProcessEnv }, setBatch: (n: number) => void): Promise<ApplyAnswer> {
  const target = new StandbyTarget(dir)
  const t = target.t
  try {
    // Owner-only again before anything is built (a target removed since the batch's init was made by fs.writePart).
    await target.init()
    const upload = JSON.parse((await gunzip(await fs.readFile(file))).toString('utf8')) as BatchUpload
    setBatch(upload.head.batch)
    const manifest = await composeManifest(t, upload)
    const commit = await target.commit(manifest, opts.hooks)
    // The pointer follows the copy this batch made current (init read the one before it): the leader's last batch
    // with the experiment off removes it at once, so the daemon ends its watch, never a batch later.
    await keepStandbyPointer(t.root, opts.env ?? process.env, Date.now()).catch((err: unknown) => {
      log.session.warn('standby receive: the takeover watch\'s pointer was not kept', { dir: t.root, error: err instanceof Error ? err.message : String(err) })
    })
    const answer: ApplyAnswer = { commit, manifest: await manifestRef(t, await readState(t)) }
    if (opts.verify) {
      answer.verify = answerVerify(await verifyStandby(dir))
      answer.pending = await pendingDrift(t)
    }
    return answer
  } finally {
    await fs.rm(file, { force: true }).catch(() => {})
  }
}

export async function receiveVerify(dir: string, opts: { deep?: boolean } = {}): Promise<VerifyAnswer> {
  const verify = answerVerify(await verifyStandby(dir, { deep: opts.deep }))
  return { verify, pending: await pendingDrift(new StandbyTarget(dir).t) }
}

/** Mark the report taken at `at` as handed to Walnut Health; answers how many were marked. */
export async function receiveReported(dir: string, at: string): Promise<{ marked: number }> {
  return { marked: await reportPendingDrift(new StandbyTarget(dir).t, async (r) => r.at === at) }
}

export interface ReceiveOptions {
  export?: string
  chunks?: boolean
  files?: boolean
  /** JSON of a ManifestRef. */
  haveManifest?: string
  upload?: string
  /** apply: the status file (in `.incoming/`) a background run keeps its state in. */
  status?: string
  verify?: boolean
  deep?: boolean
  at?: string
}

/**
 * One op of `walnut standby receive <op> <dir>`: its answer (the CLI prints it after RECEIVE_MARK).
 * `home` is this machine's own Walnut home: a target inside it, or holding it, is refused (it
 * would copy itself, or write into the home), as a local target is.
 */
export async function runReceiveOp(op: string, dir: string, o: ReceiveOptions, home?: string): Promise<unknown> {
  await checkTargetPlace(home ?? (await import('../../constants.js')).WALNUT_HOME, dir)
  // An apply running there holds the target's lock for as long as it runs: say so at once.
  if (op === 'job') {
    if (!o.status) throw new Error('--status <file> is required')
    return probeJob(incomingFile(new StandbyTarget(dir).t, o.status))
  }
  if (op !== 'apply') await refuseWhileApplying(path.join(path.resolve(dir), INCOMING))
  if (op === 'init') {
    return receiveInit(dir, { exportTo: o.export, chunks: o.chunks, files: o.files, haveManifest: o.haveManifest ? JSON.parse(o.haveManifest) as ManifestRef : null })
  }
  if (op === 'apply') {
    if (!o.upload) throw new Error('--upload <file> is required')
    return receiveApply(dir, o.upload, { verify: o.verify, status: o.status })
  }
  if (op === 'verify') return receiveVerify(dir, { deep: o.deep })
  if (op === 'reported') {
    if (!o.at) throw new Error('--at <time> is required')
    return receiveReported(dir, o.at)
  }
  throw new Error(`unknown receive op ${op} (init, apply, verify, reported, job)`)
}
