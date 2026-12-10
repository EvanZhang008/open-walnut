/**
 * Reads of a session's transcript where its host runs and judges it (docs/plan/one-service-every-host.md,
 * phase 2, Done-when 2: "the Mac's main thread parses no line of a session on another host").
 * Host-local work runs on the host and only the small result crosses: the host's own service
 * reads its transcript, parses it with the same code (session-history.ts, history-parse.ts), and
 * answers the parsed result at the size its reader takes (rows, a plan's text, a search body).
 * The host's side is sessions/host-history-answer.ts.
 *
 * Each reader (session-history.ts and the others named in HOST_CALL_ALLOWLIST.history) starts with
 * viaJudgingHost. A read of a session on another host goes one of three ways:
 *
 *   host      the session's judge is that host and its service answers reads (its report names
 *             SESSION_HISTORY_CAP): one `history` call (POST /host-api/sessions/call), under the
 *             legacy remote read's deadline. The answer is kept here by its version, per reader and
 *             arguments, and the version is sent with the next read of the same: an unchanged
 *             transcript answers `same` with no body (a poll of an idle session moves a few bytes).
 *             Concurrent reads of the same share one call. A changed answer comes as a delta of the
 *             one kept (the rows the kept answer has are taken from it: a live session's poll moves
 *             its new rows, never its whole history again). A large answer comes in pages of rows
 *             (a host with its parking full answers `busy`: this read fails as its reader's failed read).
 *             A read slower than HOST_READ_SLOW_MS logs its steps ('host history read slow').
 *   stale     the session's judge is that host, the host has answered reads before (on disk, so a
 *             restart remembers it), but its service is not running now (a restart, a stand-down,
 *             no link) or did not answer in time: the session is NEVER parsed here. The read
 *             answers the last answer kept here; the whole history throws HistoryReadFailedError,
 *             so its callers serve that copy marked stale (getCachedSessionHistory finds it, then
 *             the disk copy); with none kept, the reader's own failed read. The next read once the
 *             host is back goes to the host again, so the console recovers by itself.
 *             Right after a leader restart, until the host's first report (a few seconds), a host
 *             known on disk reads this way too. In such a window (the leader's start before the
 *             host's first report, or a host that answered until moments ago: a link drop, a
 *             daemon swap) a read first waits up to STALE_WAIT_MS for the host to answer again,
 *             and goes to it when it does (2026-12-04: 444 of 522 stale reads of clouddev in a day
 *             came within 20 s of one of the Mac's 40 restarts, 78 more within seconds of a
 *             reconnect; a median window of 7.6 s answered every agent's task_history degraded).
 *   here      anything else (a legacy session, a host never seen answering reads: an older one, or
 *             one whose own host_runs_sessions switch is off, so its report has no SESSION_HISTORY_CAP;
 *             arguments JSON cannot carry): read here, as before, and its parsed lines count for
 *             the session (providers/line-parse-count.ts transcript lines), so `lineParsesOf(sid)
 *             === 0` covers these reads too.
 *
 * A host that refuses a read as not its own (it gave the session back) or does not know the
 * member is read here; the not-own refusal also tells the leader (session-channel/leader-boot.ts).
 *
 * A host that cannot answer is a state of the host, not of one read: it logs once per episode
 * (from its first degraded read until it answers again), never once per read (2026-11-24: every
 * poll of a clouddev session in the windows of a leader restart wrote a warn, 44 an hour on a
 * day of many deploys). The leader's own windows (stopping, and starting until the host's first
 * report, at most BOOT_GRACE_MS) are expected and log at info; only a real outage warns.
 */
import { inTranscriptReadOf } from '../../providers/line-parse-count.js'
import { BudgetLru } from '../budget-lru.js'
import type { HostHistoryRead } from '../session-channel/host-calls.js'
import { hostHoldsNoneErr } from '../session-channel/host-api.js'
import type { HistoryReadFailedError, SessionHistoryMessage } from '../session-history.js'
import type { HistoryAnswer, HistoryReadTag, HistoryWire } from './host-history-answer.js'
import { HOST_READ_SLOW_MS, ONE_OFF_READS, askHostRead, logSlowRead, newReadSteps, slowLineDue } from './host-history-delta.js'
import { _resetKeptAnswersForTesting, flushKeptAnswers, forgetKeptAnswer, keptAnswerDropped, keptOnDisk, loadKeptAnswer, saveKeptAnswer, touchKeptAnswer } from './host-history-kept-disk.js'
import { thisHostKey } from './session-row-owner.js'
import { linkFailureKind, markLinkFailure, type LinkFailureKind } from '../../providers/link-failure.js'
import { isHostAwayError } from '../hosts/remote-read-error.js'
import { requestNotSent } from '../session-channel/leader-links.js'
import { currentReadAsk } from '../hosts/read-progress.js'
import { slowJoinWaitMs } from '../hosts/polled-read-wait.js'
import { getConfig } from '../config-manager.js'
import { experimentalEnabled } from '../experimental.js'

export type { HostHistoryRead }
export { HOST_HISTORY_ANSWERED, answerHistoryRead } from './host-history-answer.js'
export { HOST_READ_SLOW_MS } from './host-history-delta.js'

/** How long a leader waits for one answer (or one page): the legacy remote read's budget (session-file-reader.ts READ_TIMEOUT). */
export const HOST_HISTORY_DEADLINE_MS = 120_000
/**
 * The kept answers share the budget of this server's parsed history cache (session-history.ts
 * shares it through shareHistoryBudget): a host-judged session's rows are held here instead of
 * there, so one budget bounds the parsed history this server holds, whichever end parsed it.
 */
let budgetNow: () => { budget: number; other: number } = () => ({ budget: 64 * 1024 * 1024, other: 0 })

type CallBody = { sid: string; target: 'history'; member: string; args: unknown[]; read?: HistoryReadTag }
type Caller = (host: string, body: CallBody, timeoutMs: number) => Promise<unknown>

let caller: Caller | null = null
/** Hosts whose service answers reads now (their report says running and names the capability). */
const answering = new Set<string>()
/** Hosts whose service has answered reads (kept on disk): their sessions are never parsed here. */
let known: Set<string> | null = null
let knownLoad: Promise<Set<string>> | null = null
let forceHere = false
let deadlineMs = HOST_HISTORY_DEADLINE_MS
/** After the leader side starts, how long a host known on disk may go without its first report before its stale reads warn. */
export const BOOT_GRACE_MS = 180_000
let bootGraceMs = BOOT_GRACE_MS
/** When the caller was installed (the leader side started; module load until then), and the hosts that reported since. */
let callerSince = Date.now()
/** The leader side stopped (its caller was removed): reads until this process exits are expected to degrade. */
let stopped = false
const reportedSince = new Set<string>()
/** Each host's current degraded episode: when it began, the reads it answered degraded, and whether it warned. */
const episodes = new Map<string, { since: number; reads: number; warned: boolean }>()
/**
 * How long a read in a window the host is expected back from waits for it (header: stale): under
 * the usage watch's slow read (SLOW_READ_MS) and the polled host-read wait, as every read route's
 * host wait is (tests/web/routes/read-waits-under-slow-read.test.ts). A host still out after it
 * answers stale as before.
 */
export const STALE_WAIT_MS = 4_000
let staleWaitMs = STALE_WAIT_MS
/**
 * After a wait for a host ran out, its reads answer stale at once for this long: a host that is
 * really down (off, asleep, reporting `down` in the leader's start window) costs one wait per
 * window, never one per read (a projection's or an index's reads of its sessions run in turn).
 */
export const GAVE_UP_MS = 15_000
/** When a wait for each host last ran out. */
const gaveUpAt = new Map<string, number>()
/** How long the waits for each host that ran out lasted, added up since it last answered or was given up on. */
const waitedOut = new Map<string, number>()
/** A host that stopped answering this recently (a link drop, a daemon swap, its service's restart) is expected back. */
export const BACK_SOON_MS = 120_000
/** When each host last stopped answering reads (it was answering, then a report said down or old). */
const leftAt = new Map<string, number>()
/** Reads waiting for a host to answer again: each is called with true when it does. */
const backWaiters = new Map<string, Set<(back: boolean) => void>>()

/**
 * `diskUsedAt`: a copy loaded back from disk that the host has not confirmed yet, last used then
 * (host-history-kept-disk.ts). `chars`: its size by the shared budget (set by keep).
 */
interface KeptAnswer { sid: string; member: HostHistoryRead; version: string; value: unknown; diskUsedAt?: number; chars?: number }

/**
 * How long a kept answer may sit unread. A poll that finds the version unchanged is answered `same`
 * with no body, so an answer read at all is read often, and one unread for half an hour is a session
 * nobody watches: its next read pulls the whole answer again over the link (a read the history
 * route's first paint covers from its disk copy). The readers below are asked once per exact
 * argument list (a byte range, a tool result, a subagent, an anchor, an indexing body): unless the
 * same page is asked again within minutes, its answer is never read again.
 */
export const KEPT_ANSWER_IDLE_MS = 30 * 60_000
export const KEPT_ONE_OFF_IDLE_MS = 5 * 60_000
const keptIdleMs = (e: KeptAnswer): number => (ONE_OFF_READS.has(e.member) ? KEPT_ONE_OFF_IDLE_MS : KEPT_ANSWER_IDLE_MS)

/** The answers kept here: key (sid, reader, arguments) -> the host's version and the decoded value. Least recently read first. */
const kept = new BudgetLru<KeptAnswer>({ onDrop: (key) => { staleLoad(key); keptAnswerDropped(key) } })
/** Disk loads in flight, by key: an answer kept or dropped meanwhile makes the load's copy out of date. */
const diskLoads = new Map<string, { stale: boolean; done: Promise<void> }>()
const staleLoad = (key: string): void => { const l = diskLoads.get(key); if (l) l.stale = true }
const inflight = new Map<string, Promise<unknown>>()
/** When each host read in flight began, by its promise (joinRead). */
const inflightAt = new Map<Promise<unknown>, number>()

/** Installed by the leader side (session-channel/leader-boot.ts); null when it stops. */
export function setHostHistoryCaller(fn: Caller | null): void {
  caller = fn
  if (fn) callerSince = Date.now()
  stopped = !fn
  reportedSince.clear()
  if (!fn) {
    answering.clear()
    for (const host of [...backWaiters.keys()]) wakeWaiters(host, false)
  }
}

/**
 * What a host's report says of its service: running and naming SESSION_HISTORY_CAP (`answers`),
 * running without it (`old`: an older service, read here as before), or not running (`down`).
 */
export function noteHostReadsHistory(host: string, state: 'answers' | 'old' | 'down'): void {
  const was = answering.has(host)
  if (state === 'answers') answering.add(host)
  else answering.delete(host)
  if (was && state !== 'answers') leftAt.set(host, Date.now())
  if (state === 'answers') { leftAt.delete(host); gaveUpAt.delete(host); waitedOut.delete(host); wakeWaiters(host, true) }
  else if (state === 'old') wakeWaiters(host, false)
  // A host's first report after the leader started ends its expected window, whatever it says.
  if (state !== 'down' || Date.now() - callerSince >= bootGraceMs) reportedSince.add(host)
  // Only a change ends an episode: a host whose calls fail keeps reporting `answers` (every view patch).
  if (state === 'old' || (state === 'answers' && !was)) void recovered(host)
  if (state === 'down') return
  void knownHosts().then((k) => {
    if ((state === 'answers') === k.has(host)) return
    if (state === 'answers') k.add(host)
    else k.delete(host)
    void writeKnown(k)
  })
}

export function hostReadsHistory(host: string): boolean {
  return answering.has(host)
}

async function knownFile(): Promise<string> {
  const [{ WALNUT_HOME }, path] = await Promise.all([import('../../constants.js'), import('node:path')])
  return path.join(WALNUT_HOME, 'host-history-readers.json')
}

function knownHosts(): Promise<Set<string>> {
  if (known) return Promise.resolve(known)
  knownLoad ??= (async () => {
    let hosts: unknown = []
    try { hosts = (JSON.parse(await (await import('node:fs/promises')).readFile(await knownFile(), 'utf8')) as { hosts?: unknown }).hosts } catch { /* none yet */ }
    known = new Set(Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === 'string' && h !== '') : [])
    return known
  })()
  return knownLoad
}

let writing: Promise<void> = Promise.resolve()
function writeKnown(k: Set<string>): Promise<void> {
  writing = writing.then(async () => {
    const fsp = await import('node:fs/promises')
    const file = await knownFile()
    const tmp = `${file}.${process.pid}.tmp`
    await fsp.writeFile(tmp, JSON.stringify({ hosts: [...k].sort() }) + '\n', { mode: 0o600 })
    await fsp.rename(tmp, file)
  }).catch(() => { /* kept in memory; the next change writes again */ })
  return writing
}

const isRemote = (host: string | null | undefined): host is string => !!host && host !== '__local__'

/** Values JSON carries as they are: a Set, a Map, a function or a class instance does not cross. */
function plain(v: unknown, depth = 0): boolean {
  if (v === null || v === undefined) return true
  const t = typeof v
  if (t === 'string' || t === 'number' || t === 'boolean') return true
  if (t !== 'object' || depth > 6) return false
  if (Array.isArray(v)) return v.every((x) => plain(x, depth + 1))
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return false
  return Object.values(v as Record<string, unknown>).every((x) => plain(x, depth + 1))
}

/** Which way a read of `sid` on `host` goes (see the header). */
async function wayOf(sid: string, host: string, extra: unknown[]): Promise<'host' | 'stale' | 'here'> {
  if (forceHere || !plain(extra)) return 'here'
  if (!answering.has(host) && !(await knownHosts()).has(host)) return 'here'
  const { judgingHostOf } = await import('./judge-of.js')
  if (judgingHostOf(sid) !== host) return 'here'
  return caller && answering.has(host) ? 'host' : 'stale'
}

/**
 * A host's refusal that means "read it where you are" (not a failure of the read): it does not hold
 * the session, or its session routes are not up (host-api.ts hostHoldsNone), or the read is not one it takes.
 */
const readHere = (err: unknown): boolean => hostHoldsNoneErr(err) || /: (not_allowed|no_such_member|no_row)$/.test(err instanceof Error ? err.message : String(err))

/**
 * One transcript read of `sid` on `host`: answered by the host that judges it, or `here()` (the
 * reader's own body). `extra`: the reader's arguments past the session's own (its path and host).
 */
export function viaJudgingHost<T>(sid: string, host: string | null | undefined, member: HostHistoryRead, extra: unknown[], here: () => Promise<T>): Promise<T> {
  // A local read (or this host's own) is the reader's own promise, untouched: its in-flight sharing holds.
  if (!isRemote(host) || !sid || thisHostKey()) return here()
  return viaHost(sid, host, member, extra, here)
}

async function viaHost<T>(sid: string, host: string, member: HostHistoryRead, extra: unknown[], here: () => Promise<T>): Promise<T> {
  const way = await wayOf(sid, host, extra)
  if (way === 'here') return inTranscriptReadOf(sid, here)
  const key = `${sid}\u0000${member}\u0000${JSON.stringify(extra)}`
  if (way === 'stale') {
    // The copy this server kept on disk first: it is what a page with a copy shows at once, and the
    // version to ask about when the host comes back in the wait below.
    if (!kept.has(key)) await heldFromDisk(host, sid, member, key)
    // Back in seconds (a restart's or a reconnect's window): read from it once it answers.
    const ms = staleWaitFor(host, key)
    if (ms > 0 && await waitBack(host, ms) && (await wayOf(sid, host, extra)) === 'host') return viaHost(sid, host, member, extra, here)
    return await unavailable(sid, host, key, member, `the host ${host} does not answer reads now`, true, { gateShut: true }) as T
  }
  const shared = inflight.get(key)
  if (shared) {
    const got = await joinRead(shared, host)
    return (got === READ_HERE_MARK ? await inTranscriptReadOf(sid, here) : got) as T
  }
  const run = readOnHost(sid, host, member, extra, key)
  inflight.set(key, run)
  inflightAt.set(run, Date.now())
  try {
    const got = await run
    return (got === READ_HERE_MARK ? await inTranscriptReadOf(sid, here) : got) as T
  } finally {
    inflightAt.delete(run)
    if (inflight.get(key) === run) inflight.delete(key)
  }
}

/**
 * A page's read (ReadAsk preferCopy, with a ceiling) that joins a host read already running longer
 * than a whole request ceiling answers "still loading" by the shorter join ceiling (polled-read-wait.ts
 * slowJoinWaitMs), and the read goes on for whoever asks next. This is the host-judged half of
 * remote-read-bound.ts joinCeiling: a page's delta poll is no shared bound read, but its host read is
 * the same one the full polls join. Any other read waits for the run as before.
 */
async function joinRead(run: Promise<unknown>, host: string): Promise<unknown> {
  const ask = currentReadAsk()
  const at = inflightAt.get(run)
  const waitMs = ask?.preferCopy && ask.answerByAt !== undefined && at !== undefined ? slowJoinWaitMs(at, ask.answerByAt) : null
  if (waitMs === null) return run
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), waitMs) })
  const got = await Promise.race([run, late]).finally(() => clearTimeout(timer))
  if (got !== LATE) return got
  const [{ HostStillLoadingError }, { hostDisplayNameFor }] = await Promise.all([import('../hosts/remote-read-bound.js'), import('../hosts/host-display-name.js')])
  throw new HostStillLoadingError(host, await hostDisplayNameFor(host))
}
const LATE = Symbol('late')

const READ_HERE_MARK = Symbol('read here')

/** Whether this server's chats draw hidden parts (experiment chat_hidden_parts); a config that cannot be read says no. */
async function drawsHiddenParts(): Promise<boolean> {
  try {
    return experimentalEnabled((await getConfig()).experimental, 'chat_hidden_parts')
  } catch {
    return false
  }
}

async function readOnHost(sid: string, host: string, member: HostHistoryRead, extra: unknown[], key: string): Promise<unknown> {
  const crypto = await import('node:crypto')
  const id = crypto.randomBytes(9).toString('hex')
  // Forgotten here (a restart, the budget, the idle drop) but kept on disk: its version is asked
  // about, so an unchanged answer is `same` again instead of the whole answer (host-history-kept-disk.ts).
  const held = kept.peek(key) ?? await heldFromDisk(host, sid, member, key)
  const call = (m: string, args: unknown[], read?: HistoryReadTag) =>
    withDeadline(caller!(host, { sid, target: 'history', member: m, args, ...(read ? { read } : {}) }, deadlineMs), deadlineMs) as Promise<HistoryAnswer>
  // Each row's asides cross only while this server draws hidden parts (host-history-answer.ts).
  const asides = (await drawsHiddenParts()) ? { asides: true as const } : {}
  const startedAt = Date.now()
  // The steps of this read, for the slow-read line: each call's time, what the host spent, what moved.
  const steps = newReadSteps()
  let answer: HistoryAnswer
  try {
    answer = await askHostRead({
      host, sid, member, extra, id, held, asides, call,
      stillKept: () => kept.has(key), dropKept: () => { kept.delete(key); staleLoad(key); forgetKeptAnswer(host, key) },
      keepHeld: () => {
        if (!held || held.chars === undefined || kept.has(key)) return kept.has(key)
        keep(key, held, held.chars)
        return true
      },
    }, steps)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const failedMs = Date.now() - startedAt
    if (failedMs >= HOST_READ_SLOW_MS) logSlowRead(host, sid, member, failedMs, steps, null, msg)
    if (readHere(err)) return READ_HERE_MARK
    // Gave up: the host drops what it still makes or holds of this read, and nothing late is parsed here.
    void caller?.(host, { sid, target: 'history', member: 'cancelRead', args: [id] }, 10_000).catch(() => {})
    // The host away (a link failure; a request that never left is one) is not this read failing for
    // itself (2026-12-09: every history read of clouddev's sessions answered 502 while its stream
    // opens timed out). A read never sent says so, so the log points at the link, not the host.
    const why = requestNotSent(err) ? `the read of ${sid} could not be sent to the host ${host}: ${msg}` : `the host ${host} did not answer the read of ${sid}: ${msg}`
    // The link failure's kind goes on with it, so the answer tells a link lost from a host slow to answer.
    return unavailable(sid, host, key, member, why, isHostAwayError(err), { link: linkFailureKind(err) })
  }
  if (answer.k === 'same' || answer.k === 'full') void recovered(host)
  const ms = Date.now() - startedAt
  if (ms >= HOST_READ_SLOW_MS) logSlowRead(host, sid, member, ms, steps, answer)
  if (answer.k === 'same') {
    const e = kept.get(key)!
    // The host's word that the copy is still its answer: a copy from disk is as good as one held here now.
    if (e.diskUsedAt !== undefined) delete e.diskUsedAt
    touchKeptAnswer(host, key)
    return e.value
  }
  if (answer.k !== 'full') return unavailable(sid, host, key, member, `the host ${host} answered ${answer.k}`)
  const value = await fromWire(answer.wire)
  keep(key, { sid, member, version: answer.version, value }, answer.chars)
  if (keptOnDisk(member)) saveKeptAnswer(host, key, { version: answer.version, chars: answer.chars, wire: answer.wire })
  // The last whole conversation the host answered: what a later failed read shows after a restart (history-disk-cache.ts).
  if (member === 'readSessionHistory' && answer.wire.k === 'rows' && !answer.wire.meta?.windowed && Array.isArray(value) && value.length > 0) {
    void import('../history-disk-cache.js').then(({ writeHistoryCache }) => writeHistoryCache(sid, value as SessionHistoryMessage[], undefined, answer.wire.k === 'rows' ? answer.wire.meta?.orphans : undefined)).catch(() => {})
  }
  return value
}

/**
 * How long a read waits for its copy on disk before it goes on without one (a few ms to 0.1 s for
 * MBs, measured), and never past what its request has left (ReadAsk) less the margin its answer needs.
 */
export const DISK_LOAD_MS = 1_000
const diskWaitMs = (): number => Math.max(0, Math.min(DISK_LOAD_MS, (currentReadAsk()?.answerByAt ?? Infinity) - Date.now() - STALE_ANSWER_MARGIN_MS))

/**
 * The copy of this read kept on disk, held here again, marked with when it was last used until the
 * host confirms it (undefined: none, not the version it says, or not loaded in time; one that comes
 * later is still held for the next read).
 */
async function heldFromDisk(host: string, sid: string, member: HostHistoryRead, key: string): Promise<KeptAnswer | undefined> {
  if (!keptOnDisk(member)) return undefined
  const withinMs = diskWaitMs()
  if (withinMs <= 0) return undefined
  let loaded = diskLoads.get(key)?.done
  if (!loaded) {
    const load = { stale: false, done: Promise.resolve() }
    load.done = loadKeptAnswer(host, key)
      .then(async (copy) => (copy ? { copy, value: await fromWire(copy.wire) } : null), () => null)
      .then((got) => {
        // An answer kept or dropped meanwhile (a read that landed, its eviction, a reset) is newer than the disk.
        if (got && !load.stale && !kept.has(key)) keep(key, { sid, member, version: got.copy.version, value: got.value, diskUsedAt: got.copy.usedAt }, got.copy.chars)
      })
      .finally(() => { if (diskLoads.get(key) === load) diskLoads.delete(key) })
    diskLoads.set(key, load)
    loaded = load.done
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let landed = false
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, withinMs) })
  await Promise.race([loaded.then(() => { landed = true }), late]).finally(() => clearTimeout(timer))
  // Asked without its version, so the host answers whole: said (throttled), as a cause of whole answers.
  if (!landed) {
    const n = slowLineDue(`diskLate\u0000${sid}\u0000${member}`)
    if (n) (await import('../../logging/index.js')).log.session.info('host history read asked without its copy on disk: the load was not done in time', { host, sessionId: sid, member, waitedMs: withinMs, ...(n > 1 ? { lines: n } : {}) })
  }
  return kept.peek(key)
}

/**
 * Whether a kept answer may stand in for a host that does not answer: one held here, or one from
 * disk used as lately as a copy in memory would still be held (KEPT_ANSWER_IDLE_MS), never one days old.
 */
function servesWhileAway(e: KeptAnswer | undefined): e is KeptAnswer {
  if (!e) return false
  return e.diskUsedAt === undefined || Date.now() - e.diskUsedAt <= (ONE_OFF_READS.has(e.member) ? KEPT_ONE_OFF_IDLE_MS : KEPT_ANSWER_IDLE_MS)
}

function keep(key: string, entry: KeptAnswer, chars: number): void {
  staleLoad(key)
  entry.chars = chars
  kept.set(key, entry, chars)
  evict('budget', key)
}

/**
 * Drop the least recently read kept answers (never `spare`) until this and the parse cache fit their
 * one budget, the one-off reads first (ONE_OFF_READS: a byte range, a tool result, an anchor: asked
 * once per argument list). 2026-12-10 on the Mac: a thread read paging back through a lead's chat
 * filled the budget with range answers and pushed out the tails the transcript sweep polls, 293
 * drops in 11 minutes, each dropped tail pulled whole from its host again (176 MB of tail answers).
 */
function evict(why: 'budget' | 'shed', spare?: string): void {
  const { budget, other } = budgetNow()
  kept.fit(budget, other, why, spare, isOneOff)
}
const isOneOff = (e: KeptAnswer): boolean => ONE_OFF_READS.has(e.member)

/** session-history.ts: the budget its parse cache and these answers share, and what its cache holds. */
export function shareHistoryBudget(read: () => { budget: number; other: number }): void {
  budgetNow = read
}

/** The host's answer, or a rejection once the deadline passed (the call's own timer may be longer). */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  // No answer in time is the host's link failing this read (link-failure.ts 'no-answer'), never the read's own error.
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(markLinkFailure(new Error(`no answer in ${ms} ms`), 'no-answer')), ms) })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/**
 * Why a degraded read of `host` is expected now: the leader side is stopping (no caller), or it
 * started moments ago and the host has not reported yet. Null: the host itself is out.
 */
/**
 * Whether `host`, not answering reads now, is expected to answer within seconds: this leader side
 * is starting and the host has not reported yet, or the host answered until BACK_SOON_MS ago. Never
 * while the leader side stops.
 */
function backSoon(host: string): boolean {
  if (staleWaitMs <= 0 || stopped) return false
  const gave = gaveUpAt.get(host)
  if (gave !== undefined && Date.now() - gave < GAVE_UP_MS) return false
  if (!reportedSince.has(host) && Date.now() - callerSince < bootGraceMs) return true
  const left = leftAt.get(host)
  return left !== undefined && Date.now() - left < BACK_SOON_MS
}

/** Time to leave a request after the wait, for the degraded answer to reach it. */
export const STALE_ANSWER_MARGIN_MS = 500

/**
 * How long a read of `host`, which does not answer reads now, waits for it (0: answer degraded now):
 * up to staleWaitMs while it is back soon, never past what the request has left (ReadAsk), and not at
 * all for a page's read with a copy kept here, which shows that copy and reads again. 2026-12-05: a
 * delta with a 4.5 s ceiling waited 4 s here, and a request that came in late answered 503.
 */
function staleWaitFor(host: string, key: string): number {
  if (!backSoon(host)) return 0
  const ask = currentReadAsk()
  if (ask?.preferCopy && servesWhileAway(kept.peek(key))) return 0
  const left = (ask?.answerByAt ?? Infinity) - Date.now() - STALE_ANSWER_MARGIN_MS
  return Math.max(0, Math.min(staleWaitMs, left))
}

/** Wait up to `ms` (at most staleWaitMs) for `host` to answer reads again: true once it does, false at the deadline. */
function waitBack(host: string, ms = staleWaitMs): Promise<boolean> {
  if (caller && answering.has(host)) return Promise.resolve(true)
  return new Promise((resolve) => {
    let set = backWaiters.get(host)
    if (!set) backWaiters.set(host, set = new Set())
    const done = (back: boolean) => {
      clearTimeout(timer)
      set!.delete(done)
      if (set!.size === 0 && backWaiters.get(host) === set) backWaiters.delete(host)
      resolve(back)
    }
    // The host is not back soon after all (GAVE_UP_MS) once this window's waits for it add up to
    // about a whole one: a page's wait, cut by its 4.5 s ceiling to just under STALE_WAIT_MS, counts
    // as whole; a wait cut short, by a request that came in late, adds what it waited.
    const timer = setTimeout(() => {
      const total = (waitedOut.get(host) ?? 0) + ms
      if (total >= Math.max(staleWaitMs / 2, staleWaitMs - STALE_ANSWER_MARGIN_MS)) {
        gaveUpAt.set(host, Date.now())
        waitedOut.delete(host)
      } else waitedOut.set(host, total)
      done(false)
    }, ms)
    timer.unref?.()
    set.add(done)
  })
}

function wakeWaiters(host: string, back: boolean): void {
  const set = backWaiters.get(host)
  if (!set) return
  for (const done of [...set]) done(back)
}

function expectedWindow(host: string): 'leader stopping' | 'leader starting' | null {
  if (!caller && stopped) return 'leader stopping'
  if (!reportedSince.has(host) && Date.now() - callerSince < bootGraceMs) return 'leader starting'
  return null
}

/** Count a degraded read in its host's episode; log only its first read (and the first one past an expected window). */
async function noteDegraded(host: string, member: HostHistoryRead, why: string, hadKept: boolean): Promise<void> {
  const expected = expectedWindow(host)
  let ep = episodes.get(host)
  const first = !ep
  if (!ep) episodes.set(host, ep = { since: Date.now(), reads: 0, warned: false })
  ep.reads++
  const warn = !expected && !ep.warned
  if (!first && !warn) return
  if (warn) ep.warned = true
  const { log } = await import('../../logging/index.js')
  const data = { host, member, why, kept: hadKept, ...(expected ? { expected } : {}), reads: ep.reads }
  if (warn) log.session.warn('host history read degraded', data)
  else log.session.info('host history read degraded', data)
}

/** The host answers again: its episode ends, with one line saying how many reads it answered degraded. */
async function recovered(host: string): Promise<void> {
  const ep = episodes.get(host)
  if (!ep) return
  episodes.delete(host)
  const { log } = await import('../../logging/index.js')
  log.session.info('host history reads answered again', { host, degradedReads: ep.reads, ms: Date.now() - ep.since })
}

/**
 * The host cannot answer now: the last answer kept here, else the reader's failed read. The whole
 * history always throws, so its callers say "stale" over the copy they find (getCachedSessionHistory).
 */
async function unavailable(sid: string, host: string, key: string, member: HostHistoryRead, why: string, unreachable = false, o: { gateShut?: boolean; link?: LinkFailureKind | null } = {}): Promise<unknown> {
  // A restart while the host is away still has the answer it kept on disk (servesWhileAway says how old).
  if (member !== 'readSessionHistory' && !kept.has(key)) await heldFromDisk(host, sid, member, key)
  const held = kept.peek(key)
  const serves = servesWhileAway(held)
  await noteDegraded(host, member, why, serves)
  if (member !== 'readSessionHistory' && serves) return held.value
  switch (member) {
    case 'readSessionHistoryTailWindow': case 'extractPlanContent': case 'reconstructWorkflowProgress': case 'readHistoryReachingAnchor':
      return null
    case 'readSessionRowToolResult':
      return undefined
    case 'readSessionBody':
      return { body: null }
    case 'readPlanFromSession':
      return { error: 'The plan could not be read: its host did not answer.' }
    default: {
      const { HistoryReadFailedError: Failed } = await import('../session-history.js')
      const failed = new Failed(why, unreachable, o.gateShut === true) as HistoryReadFailedError
      throw o.link ? markLinkFailure(failed, o.link) : failed
    }
  }
}

async function fromWire(wire: HistoryWire): Promise<unknown> {
  if (!wire || typeof wire !== 'object') return null
  if (wire.k === 'v') return wire.value
  const { markHistoryRows } = await import('../session-history.js')
  const rows = Array.isArray(wire.rows) ? wire.rows : []
  markHistoryRows(rows, wire.meta)
  return wire.k === 'rows' ? rows : { ...wire.value, messages: rows }
}

/** The newest whole history the host answered for `sid` (a stale copy for a failed read's caller), if kept. */
export function keptHostHistoryOf(sid: string): SessionHistoryMessage[] | undefined {
  let found: SessionHistoryMessage[] | undefined
  for (const k of kept.keys()) {
    const e = kept.peek(k)!
    if (e.sid === sid && e.member === 'readSessionHistory' && Array.isArray(e.value) && servesWhileAway(e)) found = e.value as SessionHistoryMessage[]
  }
  return found
}

/** Memory pressure (session-history.ts setHistoryCacheShedding lowered the shared budget): fit it, the newest kept. */
export function shedKeptHostHistory(): void {
  evict('shed', kept.newestKey())
  // The copies still waiting for their write hold their rows too: written now, they let them go.
  void flushKeptAnswers()
}

/** Drop the answers nobody read for their idle age (KEPT_ANSWER_IDLE_MS, KEPT_ONE_OFF_IDLE_MS); the newest stays. */
export function dropIdleKeptHostHistory(now = Date.now()): number {
  return kept.dropIdle(keptIdleMs, now)
}

/** What is kept now (the memory ledger reads it). */
export function keptHostHistoryState(): { entries: number; chars: number } {
  // A copy waiting for its write holds the same rows as its kept answer (until a shed writes it): not counted twice.
  return { entries: kept.size, chars: kept.chars }
}

/** What is kept, by reader, and how the cache has been used (the memory sample's note, history-cache-idle.ts). */
export function keptHostHistoryUse(): { byMember: Map<string, { entries: number; chars: number }>; stats: typeof kept.stats } {
  return { byMember: kept.tally((e) => e.member), stats: kept.stats }
}

/** Tests: every read runs here (true) or is routed again (false). */
export function _readHistoryHereForTesting(on: boolean): void {
  forceHere = on
}

/** Tests: a shorter deadline (null: the default). */
export function _setHostHistoryDeadlineForTesting(ms: number | null): void {
  deadlineMs = ms ?? HOST_HISTORY_DEADLINE_MS
}

/** Tests: how long a read in an expected window waits for its host (null: the default; 0: no wait). */
export function _setStaleWaitForTesting(ms: number | null): void {
  staleWaitMs = ms ?? STALE_WAIT_MS
}

/** Tests: a shorter window after the leader side starts (null: the default). */
export function _setBootGraceForTesting(ms: number | null): void {
  bootGraceMs = ms ?? BOOT_GRACE_MS
}

/** Tests: the host reads under way started `ms` earlier than they did. */
export function _ageHostReadsForTesting(ms: number): void {
  for (const [run, at] of inflightAt) inflightAt.set(run, at - ms)
}

/** Tests: forget the kept answers, the hosts known to answer, and the switches above. */
export async function _resetHostHistoryReadsForTesting(o: { restartOnly?: boolean } = {}): Promise<void> {
  await writing
  // A restart keeps the copies on disk; a fresh test starts with none.
  for (const key of diskLoads.keys()) staleLoad(key)
  await Promise.all([...diskLoads.values()].map((l) => l.done))
  await _resetKeptAnswersForTesting({ files: o.restartOnly !== true })
  kept.clear()
  inflight.clear()
  inflightAt.clear()
  answering.clear()
  reportedSince.clear()
  episodes.clear()
  callerSince = Date.now()
  stopped = false
  bootGraceMs = BOOT_GRACE_MS
  // No wait unless a test asks for it (host-history-reads-back-soon.test.ts): the others pin the stale answer itself.
  staleWaitMs = 0
  leftAt.clear()
  gaveUpAt.clear()
  waitedOut.clear()
  for (const host of [...backWaiters.keys()]) wakeWaiters(host, false)
  known = null
  knownLoad = null
  forceHere = false
  deadlineMs = HOST_HISTORY_DEADLINE_MS
}
