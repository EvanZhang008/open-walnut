/**
 * `host_copy`: a task's session copies ONE file between two hosts Walnut knows
 * (2026-11-03: tasks built the iOS app on a Mac with host_exec, but could not send
 * the sources there or bring the results back). The bytes go through this server in
 * chunks (relayFile in transfer/daemon-transfer-client.ts: fs.readRange on the
 * sender, fs.writePart on the receiver, resumed after a gap, size and sha256 checked
 * before the file is renamed into place). This file is the gate and the job; the
 * path rules and probes are host-copy-paths.ts.
 *
 *   - only a task's session asks; each side defaults to the host its session record
 *     names (this Mac when it names none), and the two sides differ;
 *   - every side but the one its record names needs this task's grant there, the one
 *     host_exec uses (exec-grants.ts: asked once by letter, kept until revoked): reading
 *     or writing a file there is as strong as a command. A record with no host has no
 *     grant-free side;
 *   - one regular file of at most 2 GiB, never credentials or Walnut's own data; a
 *     folder is refused (tar it first), a file over the cap before a byte moves;
 *   - never the user's Walnut data or a copy of it (a store, a data home's file, a
 *     transcript, an archive holding one) to any host but this machine (user-data-copy.ts);
 *   - on a Mac, a place macOS guards (Downloads, Documents, Mail, /Volumes, ...) is
 *     refused unless the caller passes allow_prompts: touching it puts a permission
 *     dialog on that Mac's screen, and the copy would wait in it (409 may_prompt);
 *   - one copy at a time onto one file of one host (409 target_busy);
 *   - the copy runs here as a job, at most 2 at once per task and 4 on this server (a call past
 *     that waits for a place in the time it has, place-line.ts, and is refused only then). A big
 *     one (BIG_COPY_BYTES) leaves those places once its size is read and waits its turn for one of
 *     the 3 big places, as a job that answers `running`, so it never holds up a small one. Any
 *     other that still runs after SLOW_COPY_MS gives its place back too and goes on. A copy is
 *     stopped at its 1-hour deadline (counted from its turn), after 10 minutes in which nothing of it went, or when a grant it uses is revoked or the user closes a
 *     host it uses, read right before every part it sends either way. The call waits
 *     up to a minute, or what the caller's own deadline leaves (src/lib/answer-by.ts: a
 *     session on another host, whose gateway gives up at 20 s), then answers `running`
 *     with its copyId for host_copy_result. The caller may name the id (`copy_id`, the
 *     walnut CLI picks one, host-exec-run-id.ts): the same id again, or the same copy
 *     while it runs, answers that copy and never starts a second one.
 *
 * A failure leaves the target as it was: the receiver renames only a whole, checked
 * file. The partial `<to>.walnut-part` is removed when the receiver allows it, and the
 * answer names it when it could not be.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { log } from '../../logging/index.js'
import { noteDiskWrite } from '../observability/disk-writes.js'
import { MAX_UPLOAD_FRAME_BYTES } from '../../providers/ssh-upload-budget.js'
import { HostExecError, hostAwayError, hostLostError, budgetLeft, callerOf, grantFor, hostName, type Caller } from './host-exec.js'
import { checkPath, macPlace, macSide, planTarget, probe, refuseMacPlace, refuseProtected, sourceSize, trimSlashes, withHostPrefixes, type MacSide } from './host-copy-paths.js'
import { noteFinalAnswer, noteRuleRefusal, RULE_WARNS_PER_HOUR } from './repeat-answers.js'
import { durationSaid, ownerSaid, placeOwner } from './host-exec-slots.js'
import { placeLine, waitedSaid } from './place-line.js'
import { clause } from '../../utils/format.js'
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js'

export const MAX_COPY_BYTES = 2 * 1024 ** 3
export const MAX_COPIES_PER_TASK = 2
export const MAX_COPIES_RUNNING = 4
/**
 * A copy over this size takes one of the places for big copies, never one a small copy needs.
 * 2026-12-30: four 156 MB copies to four hosts held all four places for 100 s each, and 26 copies of
 * a few hundred bytes, each done in 0.3 s, were refused after an 11 s wait (host.busy{cap=copies-all}).
 * About what crosses in those 11 s, the wait of a call from another host, at the 1.6 MB/s they ran at.
 */
const BIG_COPY_BYTES = 16 * 1024 ** 2
/** Three, for they share this machine's link: four at once ran at 1.6 MB/s each, two or three at 2.3. */
export const MAX_BIG_COPIES_RUNNING = 3
/**
 * A copy that still runs after this gives its place to the next one and goes on beside them, while
 * fewer than MAX_SLOW_COPIES do. 2026-12-31: with the uplink's pace at 8 KB/s, copies of a few KB took
 * 40 to 200 s, held every place, and about 180 calls were refused in ten minutes. A place counts the
 * copies that move, whatever makes one slow: the pace, a host coming back, a slow disk.
 */
const SLOW_COPY_MS = 5_000
/** What bounds the copies in flight; each holds one part of at most 1 MB in memory, and the uplink keeps its own pace. */
export const MAX_SLOW_COPIES = 16
/** Of those, one caller's: a batch to one stalled host leaves room for the others' slow copies. */
export const MAX_SLOW_PER_CALLER = 4
const COPY_MAX_MS = 60 * 60_000
/** A copy up to this goes up before the bulk uploads (a host's update of about 40 MB): someone waits for it. Most copies are. */
export const SMALL_COPY_BYTES = 8 * 1024 * 1024
/** A copy of which nothing went for this long (no slice of a part, link-upload-pace.ts) ends itself and says so. Awake time only. */
const COPY_STALL_MS = 10 * 60_000
/** A copy's answer stays readable this long after it ended. */
const KEEP_ENDED_MS = 30 * 60_000
/** The longest one call waits for its copy: under the 2-minute default of an agent's Bash tool. */
export const HOLD_MAX_MS = 60_000
/** What a call keeps back of its hold to write its answer. */
const REPLY_MARGIN_MS = 1_000
/** Under the 4 MB part limit, and one frame the paced bulk link carries before a daemon's keepalive runs out. */
const CHUNK_BYTES = MAX_UPLOAD_FRAME_BYTES
const CLEANUP_MS = 5_000
/**
 * How long a copy waits for a side whose link is on its way back (its Walnut server's own update takes
 * 2 to 20 s), before it starts and between any two parts. 2026-12-27 14:46Z: a copy that began 5 s into
 * a dev host's update answered 503 after 92 ms; the host was back 6 s later.
 */
const COPY_LINK_WAIT_MS = 90_000
/** The final part: the receiver hashes and syncs the whole file before it answers. */
const FINAL_PART_BASE_MS = 60_000
const FINAL_PART_BYTES_PER_S = 25 * 1024 * 1024
const COPY_ID_RE = /^hc-[A-Za-z0-9_-]{4,64}$/
const LOCAL = '__local__'

const DEFAULT_TUNING = { deadlineMs: COPY_MAX_MS, chunkBytes: CHUNK_BYTES, bigBytes: BIG_COPY_BYTES, slowMs: SLOW_COPY_MS, stallMs: COPY_STALL_MS }
let tuning = { ...DEFAULT_TUNING }

/** Tests: a short deadline, a frequent grant check, small chunks (null = back to the defaults). */
export function setHostCopyTuningForTest(t: Partial<typeof DEFAULT_TUNING> | null): void {
  tuning = { ...DEFAULT_TUNING, ...(t ?? {}) }
}

export interface CopyParams { from?: unknown; to?: unknown; from_host?: unknown; to_host?: unknown; copy_id?: unknown; allow_prompts?: unknown }

interface CopyJob {
  id: string
  key: string
  taskId: string
  /** Whose per-caller places it takes (placeOwner): its task's sessions, or one trigger's check. */
  owner: string
  fromHost: string
  toHost: string
  from: string
  /** The path asked for, then the final one once the target was read. */
  to: string
  total: number | null
  sent: number
  /** Over BIG_COPY_BYTES: it waits for a big copy's place, or copies in one. Unset: it holds a small copy's place. */
  big?: 'waiting' | 'copying'
  /** Ran past SLOW_COPY_MS: it holds no place. */
  slow?: boolean
  /** A part was sent toward the receiver (it may hold a partial file even with nothing acknowledged). */
  wroteAny?: boolean
  /** When it began; for a big copy, when its turn came. */
  startedAt: number
  /** How long a big copy waited for its turn. */
  waitedMs?: number
  endedAt?: number
  /** The file this copy holds while it writes it (targets). */
  lockKey?: string
  done: Promise<void>
  answer?: Record<string, unknown>
  failure?: HostExecError
  /** The sides that are Macs, and whether the caller let this copy touch places macOS guards there. */
  macs: { from: MacSide | null; to: MacSide | null }
  allowPrompts: boolean
  /** A side this copy touches in a guarded place (only with allowPrompts): a wait there is a dialog, not a lost host. */
  dialog?: { host: string; path: string }
}

/** Every copy by id; a copy joined under a second id is listed under both. */
const jobs = new Map<string, CopyJob>()
/** The file of a host each running copy writes, `${host}\0${path}`. */
const targets = new Map<string, CopyJob>()
/** The calls waiting for one of the places below. */
const places = placeLine()

function where(host: string, p: string): string {
  return `${host}:${p}`
}

function running(): CopyJob[] {
  return [...new Set(jobs.values())].filter((j) => !j.endedAt)
}

/** The copies that hold the places a new call takes: every one not known to be big or slow. */
function smallRunning(): CopyJob[] {
  return running().filter((j) => !j.big && !j.slow)
}

/** Every copy past SLOW_COPY_MS gives its place back, the oldest first, while there is room beside the places. */
function letSlowGo(): void {
  const late = running().filter((j) => !j.big && !j.slow && Date.now() - j.startedAt >= tuning.slowMs)
  for (const job of late) {
    const slow = running().filter((j) => j.slow && !j.big)
    if (slow.length >= MAX_SLOW_COPIES) break
    if (slow.filter((j) => j.owner === job.owner).length < MAX_SLOW_PER_CALLER) job.slow = true
  }
  places.freed()
}

/**
 * A copy found to be big gives its place back and waits its turn among the big ones, as long as a copy
 * may take. While another caller's big copy waits, a caller that has one copying takes no second place.
 */
async function takeBigPlace(job: CopyJob): Promise<void> {
  job.big = 'waiting'
  places.freed()
  const copying = (): CopyJob[] => running().filter((j) => j.big === 'copying')
  const othersTurn = (): boolean => copying().some((j) => j.owner === job.owner) && running().some((j) => j.big === 'waiting' && j.owner !== job.owner)
  const got = await places.wait({
    full: () => copying().length >= MAX_BIG_COPIES_RUNNING || othersTurn() ? 'copies-big' as const : null,
    take: () => {
      job.big = 'copying'
      job.waitedMs = Date.now() - job.startedAt
      job.startedAt = Date.now()
    },
    maxMs: tuning.deadlineMs,
  })
  if ('full' in got) {
    throw new HostExecError(`Walnut already copies ${MAX_BIG_COPIES_RUNNING} big files between hosts (${copiesSaid(copying(), job.taskId)}), ${waitedSaid(got.waitedMs)}; nothing was copied. Copy it again later.`, 429, 'busy', { cap: got.full, copying: copiesOf(copying()) })
  }
}

/** The copies that hold a full cap, as its refusal names them (2026-12-09: a refusal named none). */
function copiesOf(list: CopyJob[]): Array<{ copyId: string; taskId: string; fromHost: string; toHost: string; ranMs: number }> {
  return list.map((j) => ({ copyId: j.id, taskId: j.taskId, fromHost: j.fromHost, toHost: j.toHost, ranMs: Math.max(0, Date.now() - j.startedAt) }))
}
function copiesSaid(list: CopyJob[], taskId: string): string {
  return list.map((j) => `${j.id}, ${j.taskId === taskId ? 'this task' : `task ${j.taskId}`}, ${durationSaid(Date.now() - j.startedAt)}`).join('; ')
}

/** A found ~/.ssh/config row of a machine that joined the host network is that machine (joined-twins.ts). */
async function joinedRow(host: string): Promise<string> {
  if (host === LOCAL) return host
  const [{ getConfig }, { foundTwinAliasOf }] = await Promise.all([import('../config-manager.js'), import('./joined-twins.js')])
  const config = await getConfig()
  return foundTwinAliasOf(config.hosts ?? {}, config.net)(host) || host
}

/** The host row `name` is (an alias, `local`, a found twin), or null when Walnut knows no such host. */
async function knownHost(name: string): Promise<string | null> {
  const host = await joinedRow(name === 'local' ? LOCAL : name)
  if (host === LOCAL) return host
  const { getConfig } = await import('../config-manager.js')
  return Object.hasOwn((await getConfig()).hosts ?? {}, host) ? host : null
}

/** One side's host: `def` when not named, else an alias or a `@tag` selector (a named found twin is its joined row). */
async function sideHost(raw: unknown, def: string, own: string | null, which: 'from_host' | 'to_host'): Promise<string> {
  const asked = typeof raw === 'string' ? raw.trim() : ''
  if (!asked) return def
  const { parseHostSelector, pickHost, HostSelectorError } = await import('./host-select.js')
  let host: string
  try {
    const tags = parseHostSelector(asked)
    host = tags ? (await pickHost(tags)).host : asked
  } catch (err) {
    if (err instanceof HostSelectorError) throw new HostExecError(`${which}: ${err.message}`, err.code === 'bad_selector' ? 400 : 409, err.code)
    throw err
  }
  host = await joinedRow(host === 'local' ? LOCAL : host)
  if (host === LOCAL || host === own) return host
  const { getConfig } = await import('../config-manager.js')
  if (!Object.hasOwn((await getConfig()).hosts ?? {}, host)) {
    throw new HostExecError(`Unknown host for ${which}: ${host} (host_list names them)`, 404, 'unknown_host')
  }
  return host
}

/** The caller, and the host its session record names as it is written (null: it names none). */
async function theCaller(sid: string | undefined): Promise<{ caller: Caller; own: string | null }> {
  let caller: Caller
  try {
    caller = await callerOf(sid)
  } catch (err) {
    if (err instanceof HostExecError && err.code === 'session_only') {
      throw new HostExecError('host_copy runs for a task\'s session; a person copies files with their own tools (scp)', 403, 'session_only')
    }
    throw err
  }
  const { resolveCaller } = await import('../sessions/session-send-core.js')
  const c = await resolveCaller(sid)
  // A trigger check's call (trigger-caller.ts) is on the host its check runs on.
  if (c.kind !== 'session') return { caller, own: caller.host }
  const raw = typeof c.record.host === 'string' ? c.record.host.trim() : ''
  return { caller, own: !raw ? null : raw === 'local' ? LOCAL : raw }
}

/**
 * The grant on each side but the grant-free one. Both are asked before a refusal is
 * thrown, so a copy between two other hosts sends both letters at once.
 */
async function grantsFor(caller: Caller, own: string | null, hosts: string[], preview: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  let waiting: HostExecError | null = null
  const letters: string[] = []
  for (const host of hosts) {
    if (own !== null && host === own) continue
    try {
      out.set(host, await grantFor(caller, host, preview))
    } catch (err) {
      if (!(err instanceof HostExecError) || err.code !== 'exec_grant_required') throw err
      waiting ??= err
      if (typeof err.data.letterId === 'string') letters.push(err.data.letterId)
    }
  }
  if (waiting) {
    if (letters.length > 1) waiting.data = { ...waiting.data, letterIds: letters }
    throw waiting
  }
  return out
}

function sizeText(n: number): string {
  if (n < 1024) return `${n} bytes`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v.toFixed(1)} ${units[i]}`
}

function durationText(ms: number): string {
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000}-hour`
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}-minute`
  return `${Math.max(1, Math.round(ms / 1000))}-second`
}

class CopyStopped extends Error {
  constructor(public why: 'deadline' | 'stalled' | 'revoked' | 'missing' | 'closed', public host?: string) {
    super(why)
    this.name = 'CopyStopped'
  }
}

/** A failure that is the link: a dropped socket, a command that timed out. */
const LINK_TROUBLE = /not connected|timed? ?out|closed|ECONNRESET|EPIPE|socket|disconnect|lost/i

/** Every way a copy can fail, in one plain sentence, with the target left as it was. */
export async function copyFailure(err: unknown, job: Pick<CopyJob, 'fromHost' | 'toHost' | 'from' | 'to' | 'sent' | 'total' | 'dialog'>): Promise<HostExecError> {
  if (err instanceof HostExecError) return err
  const [{ DaemonNeedsUpgradeError }, { TransferCommandError, TransferHostOfflineError, TransferServerStoppingError }] = await Promise.all([
    import('../daemon-file-reader.js'), import('../transfer/daemon-transfer-client.js'),
  ])
  const untouched = `Nothing was written at ${where(job.toHost, job.to)}.`
  const progress = job.total !== null ? ` after ${sizeText(job.sent)} of ${sizeText(job.total)}` : ''
  if (err instanceof CopyStopped) {
    if (err.why === 'deadline') return new HostExecError(`The copy stopped at its ${durationText(tuning.deadlineMs)} deadline${progress}. ${untouched} Copy a smaller file (split it), or ask the user.`, 504, 'copy_deadline')
    if (err.why === 'stalled') return new HostExecError(`The copy stopped: nothing of it went for ${durationText(tuning.stallMs).replace('-', ' ')}s${progress}, the link to one of the hosts is most likely very slow (host_get shows its round trip). ${untouched} Try again later.`, 504, 'copy_stalled')
    if (err.why === 'closed') {
      const [grants, { hostClosedError }] = await Promise.all([import('./exec-grants.js'), import('./host-exec-grant.js')])
      const name = await hostName(err.host ?? '')
      return hostClosedError(grants, name, `The user closed ${name} to tasks on other hosts (Settings › Remote Hosts); the copy stopped${progress}. ${untouched}`)
    }
    if (err.why === 'missing') {
      const [grants, { missingGrant }] = await Promise.all([import('./exec-grants.js'), import('./host-exec-grant.js')])
      return missingGrant(grants, await hostName(err.host ?? ''), `the copy stopped${progress}. ${untouched}`)
    }
    return new HostExecError(`The user revoked this task's grant for ${await hostName(err.host ?? '')}; the copy stopped${progress}. ${untouched}`, 403, 'exec_grant_revoked')
  }
  // This server's own stop closed the links, not a host going away (server-stopping.ts).
  if (err instanceof TransferServerStoppingError) {
    return new HostExecError(`${err.message} The copy stopped with it${progress}. ${untouched} Copy it again once Walnut is back.`, 503, 'server_restarting')
  }
  if (err instanceof TransferHostOfflineError) {
    return hostAwayError(`Walnut is not connected to ${await hostName(err.host)} right now. ${untouched} Try again when host_list shows it connected.`)
  }
  if (err instanceof DaemonNeedsUpgradeError) {
    const what = err.host === job.toHost ? 'receive' : 'send'
    return new HostExecError(`The Walnut server on ${await hostName(err.host)} needs an update before it can ${what} files (it updates on its next connect). ${untouched}`, 409, 'daemon_upgrade')
  }
  if (err instanceof TransferCommandError) {
    const msg = err.message.replace(/^fs\.\w+ failed: /, '')
    switch (err.code) {
      case 'checksum_mismatch':
        return new HostExecError(`What ${await hostName(job.toHost)} received does not match what was read from ${where(job.fromHost, job.from)} (sha256). ${untouched} Copy it again.`, 502, 'checksum_mismatch')
      case 'size_mismatch':
        return new HostExecError(`${await hostName(job.toHost)} received a different number of bytes than were sent (${msg}). ${untouched} Copy it again.`, 502, 'size_mismatch')
      case 'source_changed':
        return new HostExecError(`${where(job.fromHost, job.from)} changed size while it was copied (${msg}). ${untouched} Copy it again once it stops changing.`, 409, 'source_changed')
      case 'read_failed':
        return new HostExecError(`${await hostName(job.fromHost)} could not read ${job.from}${progress} (${msg}). ${untouched}`, 502, 'read_failed')
      case 'too_large':
        return new HostExecError(`${await hostName(job.toHost)} refused a part as too large (${msg}). ${untouched}`, 413, 'too_large')
      case 'bad_request':
        return new HostExecError(`${await hostName(err.host)} refused the copy: ${clause(msg)}. ${untouched}`, 400, 'bad_request')
      default:
        if (err.command === 'fs.writePart') {
          return new HostExecError(`${await hostName(job.toHost)} could not write ${job.to}${progress} (${msg}). ${untouched}`, 502, 'write_failed')
        }
        return new HostExecError(`The copy failed${progress}: ${clause(msg)}. ${untouched}`, 502, 'copy_failed')
    }
  }
  // The relay already retried each chunk. A link that kept failing is the host away; anything else is the copy.
  const msg = err instanceof Error ? err.message : String(err)
  // Not a lost host: on a Mac, a read or write in a place macOS guards waits at its permission dialog.
  if (job.dialog && /timed? ?out/i.test(msg)) {
    const name = await hostName(job.dialog.host)
    return new HostExecError(`${name} did not answer about ${where(job.dialog.host, job.dialog.path)}${progress}: macOS is most likely showing a permission dialog for it on ${name}'s screen. ${untouched} Ask the user to answer it there, then copy again.`, 504, 'prompt_timeout', { prompt: where(job.dialog.host, job.dialog.path) })
  }
  if (LINK_TROUBLE.test(msg)) return hostLostError('a host', err, { during: `during the copy${progress}`, tail: `. ${untouched} Copy it again.` })
  return new HostExecError(`The copy failed${progress}: ${clause(msg)}. ${untouched} Copy it again.`, 502, 'copy_failed')
}

/** Whether this copy may have staged bytes on the receiver: a write was answered, or one may have arrived. */
async function mayHaveStaged(err: unknown, job: CopyJob): Promise<boolean> {
  if (job.sent > 0) return true
  const [{ DaemonNeedsUpgradeError }, { TransferCommandError, TransferHostOfflineError }] = await Promise.all([
    import('../daemon-file-reader.js'), import('../transfer/daemon-transfer-client.js'),
  ])
  // Refused before the first write: a capability check, an offline host, the first read.
  if (err instanceof DaemonNeedsUpgradeError || err instanceof TransferHostOfflineError) return false
  return !(err instanceof TransferCommandError && err.command === 'fs.readRange')
}

/** Best effort: the receiver's partial file goes. 'left' when it may still be there. */
async function dropStaging(job: CopyJob): Promise<'removed' | 'left'> {
  const { hostCommand } = await import('../transfer/daemon-transfer-client.js')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const r = await Promise.race([
      hostCommand(job.toHost, 'fs-mutate-v1', 'fs.rm', { path: `${job.to}.walnut-part` }, CLEANUP_MS),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CLEANUP_MS) }),
    ])
    // ENOENT: nothing was staged after all.
    return r && (r.ok !== false || /\bENOENT\b/.test(String(r.error ?? ''))) ? 'removed' : 'left'
  } catch {
    return 'left' // an older daemon, the host away
  } finally {
    clearTimeout(timer)
  }
}

/** runCopy, waiting out a link that drops under it or is on its way back; a side away for good answers as ever. */
async function runCopyThroughDrops(job: CopyJob, mine: { from: boolean; to: boolean }, grantIds: Map<string, string>): Promise<void> {
  const { linkComesBack } = await import('./dial-wait.js')
  const { withLinkWait } = await import('../transfer/link-wait.js')
  const back = await Promise.all([job.fromHost, job.toHost].map((h) => h === LOCAL || linkComesBack(h).catch(() => false)))
  return back.every(Boolean) ? withLinkWait(COPY_LINK_WAIT_MS, () => runCopy(job, mine, grantIds)) : runCopy(job, mine, grantIds)
}

/** The copy itself, as a job: read both ends, refuse what it cannot copy, hold the target, relay, record the answer. */
async function runCopy(job: CopyJob, mine: { from: boolean; to: boolean }, grantIds: Map<string, string>): Promise<void> {
  const grants = await import('./exec-grants.js')
  const abort = new AbortController()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let stall: AwakeTimer | undefined
  /** The copy moved: its stall clock starts again. */
  const moved = (): void => {
    stall?.clear()
    stall = setAwakeTimeout(() => abort.abort(new CopyStopped('stalled')), tuning.stallMs)
    stall.unref()
  }
  const startClock = (): void => {
    clearTimeout(deadline)
    deadline = setTimeout(() => abort.abort(new CopyStopped('deadline')), tuning.deadlineMs)
    deadline.unref?.()
    moved()
  }
  // Right before every read or write leaves for either host (the probes that size the source and
  // plan the target too): a revoke or the user closing a host since the grant sends nothing more.
  // The reads are synchronous, so nothing waits between this look and the send.
  const gate = (_host?: string, command?: string) => {
    for (const h of grantIds.keys()) {
      if (grants.isHostClosed(h)) throw new CopyStopped('closed', h)
      if (!grants.findGrant(job.taskId, h)) throw new CopyStopped(grants.wasRevoked(job.taskId, h) && !grants.grantVanished(job.taskId, h) ? 'revoked' : 'missing', h)
    }
    // Asked again right before each slice of a part goes: the copy moves.
    if (command === 'fs.writePart') { job.wroteAny = true; moved() }
  }
  const name = path.posix.basename(trimSlashes(job.from))
  const askedTo = job.to
  /** Both ends as they are now: refuses what it cannot copy, else holds the target for this copy. */
  const readEnds = async (): Promise<{ size: number; replaced: boolean }> => {
    const [size, plan] = await Promise.all([
      sourceSize(job.fromHost, job.from, mine.from, gate),
      planTarget(job.toHost, askedTo, name, async (p) => {
        // Every place the target side reads, the one inside a folder `to` names included.
        if (!job.allowPrompts) await refuseMacPlace(job.toHost, p, job.macs.to, 'write')
        return (await probe(job.toHost, p, gate)).at
      }),
    ])
    if (size > MAX_COPY_BYTES) {
      throw new HostExecError(`${where(job.fromHost, job.from)} is ${sizeText(size)} (${size} bytes); host_copy copies at most ${MAX_COPY_BYTES} bytes (2 GB). Nothing was copied. Compress it, or split it (split -b 1000m) and copy the parts.`, 413, 'too_large')
    }
    refuseProtected(job.toHost, plan.path, job.taskId)
    if (!job.allowPrompts) await refuseMacPlace(job.toHost, plan.path, job.macs.to, 'write')
    else if (!job.dialog && job.macs.to && macPlace(plan.path, job.macs.to)) job.dialog = { host: job.toHost, path: plan.path }
    const lockKey = `${job.toHost}\u0000${path.posix.normalize(plan.path)}`
    const holder = targets.get(lockKey)
    if (holder && holder !== job && !holder.endedAt) {
      const theirs = holder.taskId === job.taskId ? ` (copy ${holder.id}: host_copy_result waits for it)` : ''
      throw new HostExecError(`Another copy writes ${where(job.toHost, plan.path)} right now${theirs}; wait for it, or copy to another path.`, 409, 'target_busy', { path: plan.path })
    }
    if (job.lockKey && job.lockKey !== lockKey) targets.delete(job.lockKey)
    targets.set(lockKey, job)
    job.lockKey = lockKey
    job.to = plan.path
    job.total = size
    return { size, replaced: plan.replaced }
  }
  startClock()
  // Once; a copy that found no room beside the places then is looked at again as each copy ends.
  const slowLook = setTimeout(letSlowGo, tuning.slowMs)
  slowLook.unref?.()
  try {
    let ends = await readEnds()
    if (ends.size > tuning.bigBytes) {
      // The wait has its own limit; a clock left running would stop the copy the moment its turn came.
      clearTimeout(deadline)
      stall?.clear()
      await takeBigPlace(job)
      startClock()
      // Its turn may come long after its ends were read: what goes, and where, is read again.
      ends = await readEnds()
    }
    const { size, replaced } = ends
    const { relayFile } = await import('../transfer/daemon-transfer-client.js')
    // The call may have waited for its place since it judged the file: what goes is judged as it is now.
    await (await import('./user-data-copy.js')).refuseUserDataCopy(job.fromHost, job.from, job.toHost)
    // Once more now (the target lock and the imports took time), then before every part.
    gate()
    const r = await relayFile(job.fromHost, job.from, job.toHost, job.to, {
      size, smallFirst: size <= SMALL_COPY_BYTES, chunkBytes: tuning.chunkBytes, signal: abort.signal, gate,
      finalPartTimeoutMs: FINAL_PART_BASE_MS + Math.ceil(size / FINAL_PART_BYTES_PER_S) * 1000,
      onProgress: (p) => { job.sent = p.sent; moved() },
    })
    job.answer = {
      copyId: job.id, running: false, from_host: job.fromHost, to_host: job.toHost, from: job.from, to: job.to,
      bytes: r.bytes, sha256: r.sha256, ms: Date.now() - job.startedAt, chunks: r.chunks, retries: r.retries, replaced,
    }
    // This process writes what it receives (2026-12-23: 5 GB in ten hours that no line named).
    if (job.toHost === LOCAL) noteDiskWrite('host-copy/received', r.bytes)
    log.session.info('host copy', {
      copyId: job.id, taskId: job.taskId, fromHost: job.fromHost, toHost: job.toHost, from: job.from, to: job.to,
      bytes: r.bytes, ms: job.answer.ms, chunks: r.chunks, retries: r.retries, replaced, ...(job.waitedMs ? { waitedMs: job.waitedMs } : {}),
    })
  } catch (err) {
    const failure = await copyFailure(err, job)
      .catch(() => new HostExecError(`The copy failed: ${err instanceof Error ? err.message : String(err)}`, 502, 'copy_failed'))
    failure.data = { ...failure.data, copyId: job.id }
    if (job.lockKey) {
      // A receiver whose grant is revoked now, or that the user closed, is not touched again, whatever
      // stopped the copy: what a part already sent there may have left is named, not removed. Every
      // write passes the gate first, so a copy that never wrote staged nothing.
      const refused = grantIds.has(job.toHost) && (grants.isHostClosed(job.toHost) || !grants.findGrant(job.taskId, job.toHost))
      const left = !job.wroteAny ? 'removed' as const
        : refused ? 'left' as const
        : await mayHaveStaged(err, job).then((m) => (m ? dropStaging(job) : 'removed' as const), () => 'left' as const)
      if (left === 'left') {
        const partial = `${job.to}.walnut-part`
        const how = mine.to ? 'with your own Bash' : `with host_exec on ${job.toHost}`
        failure.message += ` The partial file ${partial} may still be there; delete it ${how}.`
        failure.data = { ...failure.data, partialLeft: partial }
      }
    }
    // A 4xx (no file at `from`, a folder, a guarded place, a grant, a busy target) is the same answer
    // for the same copy asked again: the first is the signal, its repeats within the hour log this
    // line at info. 2026-12-15: a session polled host_copy for a `.done` marker on clouddev every
    // 15 s; each source_missing logged a warn here (51 in an hour) until the log-spike alarm rang.
    // The route's own line and the answer's `repeats` are counted there, per caller
    // (handled-failure.ts markHostRefusalRepeat). A fault of the copy itself (a deadline, a checksum, a
    // failed read or write) stays a warn each.
    // A new file name each round is bounded per rule (noteRuleRefusal), as the route's line is.
    // A host away or lost, or this server's own stop, is one signal for each task, pair of hosts, host
    // away (when the error names it) and clock hour: a retry loop meets the same outage with every file,
    // and a copy that gets through in between does not make the next drop a new one.
    let repeats = 0
    if (failure.code === 'host_offline' || failure.code === 'server_restarting') {
      const away = (err as { host?: unknown } | null)?.host
      repeats = noteRuleRefusal(['copyaway', job.taskId, failure.code, job.fromHost, job.toHost, typeof away === 'string' ? away : ''].join('\u0000'))
    } else if (failure.status < 500) {
      repeats = noteFinalAnswer(`copyfail\u0000${job.taskId}\u0000${failure.code}\u0000${job.fromHost}\u0000${job.from}\u0000${job.toHost}\u0000${job.to}`)
      if (repeats === 0) {
        const others = noteRuleRefusal(`copyfail\u0000${job.taskId}\u0000${failure.code}\u0000${job.fromHost}\u0000${job.toHost}`)
        if (others >= RULE_WARNS_PER_HOUR) repeats = others
      }
    }
    job.failure = failure
    log.session[repeats > 0 ? 'info' : 'warn']('host copy failed', {
      copyId: job.id, taskId: job.taskId, fromHost: job.fromHost, toHost: job.toHost, from: job.from, to: job.to,
      sent: job.sent, code: failure.code, error: failure.message, ...(repeats > 0 ? { repeats } : {}),
    })
  } finally {
    clearTimeout(deadline)
    stall?.clear()
    clearTimeout(slowLook)
    if (job.lockKey && targets.get(job.lockKey) === job) targets.delete(job.lockKey)
    job.endedAt = Date.now()
    letSlowGo()
  }
}

function sweep(): void {
  const t = Date.now()
  for (const [id, j] of jobs) if (j.endedAt && j.endedAt < t - KEEP_ENDED_MS) jobs.delete(id)
}

/** How long this call may still wait: a minute from its start, or what the caller's own deadline leaves. */
function holdFor(caller: Caller, since: number): number {
  return Math.max(0, Math.min(HOLD_MAX_MS - (Date.now() - since), budgetLeft(caller, since) - REPLY_MARGIN_MS))
}

/** The hold the last call gave its copy (ms): tests read which deadline it took, not how long it took. */
let lastHoldMs: number | undefined

/** Tests: the hold the last host_copy or host_copy_result call waited at most for its copy. */
export function lastCopyHoldForTest(): number | undefined {
  return lastHoldMs
}

async function waitFor(job: CopyJob, ms: number): Promise<void> {
  lastHoldMs = ms
  if (job.endedAt || ms <= 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([job.done, new Promise<void>((r) => { timer = setTimeout(r, ms) })])
  clearTimeout(timer)
}

/** The copy's answer: its result, its refusal (thrown), or where it stands. */
function answerOf(job: CopyJob, same = false): Record<string, unknown> {
  if (job.failure) throw job.failure
  const mark = same ? { sameCopy: true } : {}
  if (job.answer) return { ...job.answer, ...mark }
  return {
    copyId: job.id, running: true, from_host: job.fromHost, to_host: job.toHost, from: job.from, to: job.to,
    bytes: job.total, sent: job.sent, ms: Date.now() - job.startedAt,
    ...(job.big === 'waiting' ? { waiting: `its turn: ${MAX_BIG_COPIES_RUNNING} big files are copied at a time, and it starts by itself` } : {}), ...mark,
  }
}

/**
 * `from` and `to` as a daemon takes them. A refusal names the path the caller most likely meant,
 * with its own task's directory in it when the caller is a task's session (checkPath).
 */
async function checkedPaths(params: CopyParams, callerSid: string | undefined): Promise<{ from: string; to: string }> {
  try {
    return { from: checkPath(params.from, 'from'), to: checkPath(params.to, 'to') }
  } catch (err) {
    if (!(err instanceof HostExecError) || err.code !== 'bad_request') throw err
    const taskId = await callerOf(callerSid).then((c) => c.taskId, () => undefined)
    if (taskId) {
      checkPath(params.from, 'from', taskId)
      checkPath(params.to, 'to', taskId)
    }
    throw err
  }
}

/** Copy one file between two hosts for the caller's task (see the file comment). */
export async function copyBetweenHosts(input: CopyParams, callerSid: string | undefined, gone?: AbortSignal): Promise<Record<string, unknown>> {
  const t0 = Date.now()
  const params = await withHostPrefixes(input, knownHost)
  const { from, to } = await checkedPaths(params, callerSid)
  const asked = typeof params.copy_id === 'string' && params.copy_id !== '' ? params.copy_id : null
  if (asked !== null && !COPY_ID_RE.test(asked)) throw new HostExecError('copy_id must be hc- and 4 to 64 letters, digits, - or _ (the walnut CLI picks one)', 400, 'bad_request')
  const { caller, own } = await theCaller(callerSid)
  const def = own ?? LOCAL
  const fromHost = await sideHost(params.from_host, def, own, 'from_host')
  const toHost = await sideHost(params.to_host, def, own, 'to_host')
  if (fromHost === toHost) {
    throw new HostExecError(fromHost === def
      ? `Both sides are your own host (${def}): copy it with cp in your own Bash. Name another host in from_host or to_host.`
      : `Both sides are ${fromHost}: copy it there with cp through host_exec.`, 400, 'same_host')
  }
  // Before the grant: a copy it would refuse asks nothing of the user.
  refuseProtected(fromHost, from, caller.taskId)
  refuseProtected(toHost, to, caller.taskId)
  const allowPrompts = params.allow_prompts === true
  const macs = { from: await macSide(fromHost), to: await macSide(toHost) }
  if (!allowPrompts) {
    await refuseMacPlace(fromHost, from, macs.from, 'read')
    await refuseMacPlace(toHost, to, macs.to, 'write')
  }
  // The user's data never leaves their machine through a copy (user-data-copy.ts). After the
  // may_prompt refusal: a place macOS guards is read only once the person agreed to its dialog.
  await (await import('./user-data-copy.js')).refuseUserDataCopy(fromHost, from, toHost)
  const preview = `host_copy ${where(fromHost, from)} -> ${where(toHost, to)}`
  const grantIds = await grantsFor(caller, own, [fromHost, toHost], preview)
  sweep()
  const key = [caller.taskId, fromHost, from, toHost, to].join('\u0000')
  /** The same copy again (an answer lost on the way back): that copy, never a second one. */
  const twin = (): CopyJob | undefined => {
    const named = asked !== null ? jobs.get(asked) : undefined
    if (named && named.taskId !== caller.taskId) throw new HostExecError(`Copy ${asked} is another copy's; leave copy_id out and Walnut picks a new one.`, 409, 'copy_id_taken')
    const same = named ?? running().find((j) => j.key === key)
    if (same && asked !== null) jobs.set(asked, same)
    return same
  }
  const owner = placeOwner(caller)
  const mine = (): CopyJob[] => smallRunning().filter((j) => j.owner === owner)
  const begin = (): CopyJob => {
    const job: CopyJob = {
      id: asked ?? `hc-${randomUUID()}`, key, taskId: caller.taskId, owner, fromHost, toHost, from, to,
      total: null, sent: 0, startedAt: Date.now(), done: Promise.resolve(), macs, allowPrompts,
    }
    if (allowPrompts) {
      if (macs.from && macPlace(from, macs.from)) job.dialog = { host: fromHost, path: from }
      else if (macs.to && macPlace(to, macs.to)) job.dialog = { host: toHost, path: to }
    }
    jobs.set(job.id, job)
    // `mine` only words the hints (your own Bash or host_exec); the grants are grantIds, read again
    // before anything is sent, so one revoked while this call waited for its place copies nothing.
    job.done = runCopyThroughDrops(job, { from: fromHost === def, to: toHost === def }, grantIds)
    void import('./exec-grants.js').then((g) => { for (const id of grantIds.values()) void g.noteRun(id, preview) }).catch(() => {})
    return job
  }
  const got = await places.wait({
    full: () => twin() ? null : mine().length >= MAX_COPIES_PER_TASK ? 'copies-task' as const : smallRunning().length >= MAX_COPIES_RUNNING ? 'copies-all' as const : null,
    take: () => { const same = twin(); return { job: same ?? begin(), same: same !== undefined } },
    maxMs: holdFor(caller, t0), ...(gone ? { gone } : {}),
  })
  if ('left' in got) throw new HostExecError('The call was gone before a place came free; nothing was copied.', 499, 'caller_gone')
  if ('full' in got) {
    const held = mine()
    const late = `${waitedSaid(got.waitedMs)}; nothing was copied`
    if (got.full === 'copies-task') {
      throw new HostExecError(`${ownerSaid(caller)} already copies ${MAX_COPIES_PER_TASK} files between hosts (${copiesSaid(held, caller.taskId)}), ${late}. Wait for one (host_copy_result), then copy again.`, 429, 'busy', { cap: got.full, copying: copiesOf(held) })
    }
    const live = smallRunning()
    const wait = held.length ? 'Wait for one of this task\'s (host_copy_result), or try again in a minute' : 'Try again in a minute'
    throw new HostExecError(`Walnut already copies ${MAX_COPIES_RUNNING} files between hosts (${copiesSaid(live, caller.taskId)}), ${late}. ${wait}.`, 429, 'busy', { cap: got.full, copying: copiesOf(live) })
  }
  const { job, same } = got.taken
  await waitFor(job, holdFor(caller, t0))
  return answerOf(job, same)
}

/** Wait up to `wait_ms` (default: as long as a call may) for a copy of the caller's task. */
export async function copyResult(params: { copy_id?: unknown; wait_ms?: unknown }, callerSid: string | undefined): Promise<Record<string, unknown>> {
  const t0 = Date.now()
  const { caller } = await theCaller(callerSid)
  sweep()
  const id = typeof params.copy_id === 'string' ? params.copy_id : ''
  const job = jobs.get(id)
  if (!job || job.taskId !== caller.taskId) {
    // Final: no later read finds it, so a repeat is counted and logs at info (repeat-answers.ts).
    const repeats = noteFinalAnswer(`copy\u0000${caller.taskId}\u0000${id}`)
    throw new HostExecError(`No copy ${id || '(no copy_id)'} for this task: it never reached Walnut, or it ended over ${KEEP_ENDED_MS / 60_000} minutes ago, or Walnut restarted since. No later read finds it: stop reading it. Look at the target, or copy again.`, 404, 'unknown_copy', { final: true, ...(repeats ? { repeats } : {}) })
  }
  const wanted = typeof params.wait_ms === 'number' && Number.isFinite(params.wait_ms) && params.wait_ms >= 0 ? params.wait_ms : HOLD_MAX_MS
  await waitFor(job, Math.min(wanted, holdFor(caller, t0)))
  return answerOf(job)
}

/** Tests: forget every copy (the ones running finish on their own). */
export function resetHostCopyForTest(): void {
  jobs.clear()
  targets.clear()
  lastHoldMs = undefined
}
