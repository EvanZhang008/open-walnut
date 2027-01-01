/**
 * Whether what was done while this server was away is known here. A stop decided before it came back is
 * sent only then: the person may have given the session new work from the phone, which the host's own
 * journal has, or the companion's (it keeps the messages a phone sent through it).
 *
 * One gate for every stop sent late: a person's (session-stop.ts flush), a completed task's
 * (task-complete-stop.ts) and the one at the end of a turn (self-complete-stop.ts). A stop that finds a
 * journal unread stays owed, and its host is looked at again when a journal was taken (journalDrained) and
 * every AWAY_LOOK_AGAIN_MS. A companion that does not answer while the host does holds nothing for longer
 * than COMPANION_SILENT_MAX_MS of this server's awake time: then the host's journal alone decides.
 */
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { log } from '../../logging/index.js'
import { awakeBetween, sleptBetween } from '../../lib/sleep-ledger.js'

/** How long one read of a journal is waited for. Nobody waits for a late stop. */
const AWAY_READ_MS = 60_000
/** A stop that waits for a journal is looked at again after this. */
const AWAY_LOOK_AGAIN_MS = 60_000
/** A companion may keep a stop from a host that answers for this long. */
export const COMPANION_SILENT_MAX_MS = 10 * 60_000

/** 'no_link': no live link to the host, so nothing can be sent to it either; its next connect asks again. */
export type AwayWork = 'known' | 'unread' | 'no_link'
interface HostLink { connected: boolean; linkUpSince?: number; journalTaken?(boundMs: number): Promise<boolean> }

const reading = new Map<string, Promise<AwayWork>>()
/** The next look at each host with a stop that waits. */
const looks = new Map<string, ReturnType<typeof setTimeout>>()
/** Hosts whose late stops are being sent now. */
const sending = new Set<string>()
/** What waits on the companion alone: since when, and when it was asked about last. */
const companionOpenSince = new Map<string, { since: number; asked: number }>()
/** Asked about less often than this, it was no wait: what waits is looked at every AWAY_LOOK_AGAIN_MS, after one read of each journal. */
const ONE_WAIT_MS = 5 * 60_000
/** Two looks at one host are this far apart: a look's own read of the companion is a journal taken, for the other hosts too. */
const LOOKS_APART_MS = 5_000
/** When each host's late stops were looked at last. */
const lookedAt = new Map<string, number>()

/** The companion's part of `key` is still open; whether that is so for too long. */
function companionTooLong(key: string): boolean {
  const now = Date.now()
  const open = companionOpenSince.get(key)
  // A wait that is over, its stop sent or dropped, says nothing of a stop that waits now.
  if (!open || awakeBetween(open.asked, now) > ONE_WAIT_MS) { companionOpenSince.set(key, { since: now, asked: now }); return false }
  open.asked = now
  return awakeBetween(open.since, now) >= COMPANION_SILENT_MAX_MS
}

/**
 * Whether this server was here for `host` all the time since `since`: its link never went, and this machine
 * never slept. Nobody led in its place then, so no journal holds work of that time.
 */
export async function neverAwaySince(host: string, since: number): Promise<boolean> {
  const conn: HostLink | null = await (await import('./owner-stop.js')).ownerConnection(host).catch(() => null)
  return !!conn?.connected && !!conn.linkUpSince && conn.linkUpSince < since && sleptBetween(since, Date.now()) === 0
}

/** Read both journals of the time away. `connection`: the link that just came up, before the pool names it. Never throws. */
export function readAwayWork(host: string, connection?: HostLink): Promise<AwayWork> {
  const running = reading.get(host)
  if (running) return running
  const job = read(host, connection).catch((): AwayWork => 'unread').then((known) => {
    if (known === 'unread') lookAgain(host)
    return known
  }).finally(() => { if (reading.get(host) === job) reading.delete(host) })
  reading.set(host, job)
  return job
}

async function read(host: string, connection?: HostLink): Promise<AwayWork> {
  const conn = connection ?? await (await import('./owner-stop.js')).ownerConnection(host).catch(() => null)
  if (!conn?.connected) return 'no_link'
  if (conn.journalTaken && !await conn.journalTaken(AWAY_READ_MS).catch(() => false)) {
    companionOpenSince.delete(host)
    return 'unread'
  }
  // A host's server judges its own rows by its leader's word and reads no companion.
  if ((await import('../server-role.js')).isFollower()) return 'known'
  const [{ companionConfigured, readCompanionNow }, { within }] = await Promise.all([
    import('../offline-merge/companion-read.js'), import('../session-channel/host-judged-lines.js')])
  if (!await companionConfigured() || await within(readCompanionNow(), AWAY_READ_MS)) { companionOpenSince.delete(host); return 'known' }
  if (!companionTooLong(host)) return 'unread'
  log.session.warn('late stop: the companion does not answer; the host\'s journal alone decides', { host })
  return 'known'
}

/** Whether a record of the time away that may be of `taskId` is still to be read: one its drain left where it was. */
export async function awayWorkLeft(host: string, taskId: string): Promise<boolean> {
  const [{ journalLeft }, { COMPANION_HANDOVER_HOST }, { handoverOver }] = await Promise.all([
    import('../offline-merge/journals-read.js'), import('../companion-journal-drain.js'), import('../offline-handover.js')])
  // A drain that runs just now says what it leaves when it is over.
  await Promise.all([handoverOver(host, AWAY_READ_MS), companionOpenSince.has(host) ? undefined : handoverOver(COMPANION_HANDOVER_HOST, AWAY_READ_MS)])
  const ofTask = `${host} ${taskId}`
  const onHost = await journalLeft(host, taskId)
  const onCompanion = await journalLeft(COMPANION_HANDOVER_HOST, taskId)
  if (!onCompanion) companionOpenSince.delete(ofTask)
  const left = onHost || (onCompanion && !companionOpenTooLong(host, ofTask))
  if (left) lookAgain(host)
  return left
}

/** The companion did not answer for too long (its failed read says that anything may be left there), or it answers and keeps a record of the task that long. */
function companionOpenTooLong(host: string, ofTask: string): boolean {
  return (companionOpenSince.has(host) && companionTooLong(host)) || companionTooLong(ofTask)
}

/**
 * A journal of the time away says that `sid` was given work at `at` (this server's clock): a start its host made,
 * a person's message. A stop that waits is judged against it (stop-press.ts). `clock`: the machine whose clock told the time.
 */
export async function noteWorkGiven(sid: string, at: number, clock: string | undefined): Promise<void> {
  const [{ sessionStops }, { hostClockSlack }] = await Promise.all([import('./session-stop.js'), import('../offline-merge/host-clock.js')])
  await sessionStops.noteWork(sid, at, clock === undefined ? undefined : hostClockSlack(clock))
}

/** Look at the late stops of `host` again after a while, if nothing does so before. */
export function lookAgain(host: string): void {
  if (looks.has(host)) return
  lookIn(host, AWAY_LOOK_AGAIN_MS)
}

function lookIn(host: string, ms: number): void {
  const timer = setTimeout(() => { looks.delete(host); void sendLateStops(host) }, ms)
  timer.unref?.()
  looks.set(host, timer)
}

/** A journal was taken (offline-handover.ts), known by `names`: what waited for it is looked at now. The companion's may have work of any host. */
export function journalDrained(names: readonly string[], companion: boolean): void {
  for (const [host, timer] of [...looks]) {
    if (sending.has(host) || reading.has(host) || !(companion || names.includes(host))) continue
    clearTimeout(timer)
    looks.delete(host)
    const wait = (lookedAt.get(host) ?? 0) + LOOKS_APART_MS - Date.now()
    if (wait > 0) lookIn(host, wait)
    else void sendLateStops(host)
  }
}

async function sendLateStops(host: string): Promise<void> {
  // A server that stops for a leader switch writes no more: the next leader's links look.
  if (homeWritesStopped()) return
  if (sending.has(host)) { lookAgain(host); return }
  sending.add(host)
  lookedAt.set(host, Date.now())
  try {
    const [{ sessionStops }, { flushTaskCompleteStops }] = await Promise.all([import('./session-stop.js'), import('./task-complete-stop.js')])
    await sessionStops.flush(host)
    await flushTaskCompleteStops(host)
  } catch (err) {
    log.session.warn('late stop: the stops that wait for a host could not be looked at', { host, error: err instanceof Error ? err.message : String(err) })
    lookAgain(host)
  } finally {
    sending.delete(host)
  }
}

/** Tests only. */
export function _resetAwayWorkForTesting(): void {
  for (const timer of looks.values()) clearTimeout(timer)
  looks.clear()
  reading.clear()
  sending.clear()
  companionOpenSince.clear()
  lookedAt.clear()
}
