/**
 * One daemon update at a time per daemon, whichever of its host names starts it.
 *
 * Two host entries can reach one daemon (a machine on the host network and an SSH entry for
 * the same machine: `sameDaemonHosts`). Each entry's connection used to update that daemon on
 * its own after a deploy, the host network one by uploading this build over its link (35 to
 * 45 MB) and the SSH one by its own service update. 2026-11-22: the two raced on one machine
 * 99 + 195 times in a day; 4.66 GB went up for updates that then failed on the other's lock,
 * and each swap dropped both links.
 *
 * Every update path (daemon-update-paths.ts, a ratchet holds it) claims the update before its
 * first upload byte. A claim is kept under the name that took it; a name asking for one looks
 * for a claim under any name of its daemon (the pairing is symmetric: either side knows it). A
 * claim held by another name is "not now": that connection asks again later, and by then its
 * daemon runs the new build. A claim that ended well stays a short settle window, so a
 * connection whose hello still names the old build (its link not dialled again yet) does not
 * start the same update again.
 *
 * The names are asked for only while some other claim exists: reading them may read a profile
 * or resolve an SSH row, and the common case (nothing claimed) must cost no I/O on the update path.
 *
 * Turns (2026-11-24): a busy daemon refuses every plain swap, and the name whose try was refused
 * asks again in a minute or two. Its claim was kept for the settle window after each refusal and
 * the name took it again at its next try, so the other name of the same daemon read "updating it,
 * or just did" for hours (clouddev 68 times by 03:01Z while newdev's tries were all refused) and
 * its own overdue bound never counted for anything. Now only an update really under way (claimed,
 * not released, at most UPDATE_CLAIM_MAX_MS) holds the other names for sure. After a refusal the
 * settle window holds them only while they have deferred less than UPDATE_CLAIM_TURN_MS in a row,
 * and never a name whose update is overdue (daemon-update-behind.ts): then that name takes its turn.
 * So a name waits at most UPDATE_CLAIM_TURN_MS plus one try under way.
 *
 * Whose side said no (2026-11-24): a try that changed nothing ends 'held' only when the HOST refused
 * it (its daemon busy, a probation still watching, another runner there, launchd deferring): any
 * other name would meet the same refusal. A try that failed on this name's own way there (its SSH
 * login refused, its upload or staging failed, its artifact missing, its own cooldown) ends
 * 'own-path' and frees the claim at once, so another name of the daemon goes at its next try:
 * newdev's SSH login was refused at every try for hours, and each try held clouddev as "just refused".
 *
 * Busy (2026-12-10): a refusal for busy is noted on the busy clock of the Walnut server, which every
 * name of it reads (daemon-update-server.ts), so it ends 'busy' and frees the claim at once: the
 * other name waits on that one clock with the server's own reason, never on this name's claim.
 * clouddev and newdev took turns at one busy server for six hours, each name's refused try holding
 * the other for its settle window while each name's own busy clock grew on its own refusals only.
 *
 * Claims live in this process's memory: a leader restart (every deploy) forgets them, and both
 * names may try once right after it. The turn count does not: it is a hold clock on disk
 * (acp-upgrade-hold.ts, as the overdue clock of daemon-update-behind.ts), so restarts every few
 * minutes no longer start a name's turn over and the turn bound holds across them.
 */
import { upgradeHoldClock, dropHoldClocks } from './acp-upgrade-hold.js'

/** A claim no path released (a server stopped in the middle) lets go after this long. */
export const UPDATE_CLAIM_MAX_MS = 15 * 60_000
/** After an update that went through: the other names wait this long for their links to see it. */
export const UPDATE_CLAIM_SETTLE_MS = 3 * 60_000
/** A name that deferred this long in a row to tries that were refused takes its own turn. */
export const UPDATE_CLAIM_TURN_MS = 15 * 60_000

/** 'running': under way; 'settled': went through (or may still run there); 'held': refused by the host before it changed anything. */
type ClaimState = 'running' | 'settled' | 'held'
interface Claim { by: string; until: number; state: ClaimState }

const claims = new Map<string, Claim>()

/**
 * Since when each name has deferred to another name's claim, in a row (a row ends when it claims,
 * or after a quiet UPDATE_CLAIM_MAX_MS): a hold clock on disk, so it survives a leader restart.
 */
const TURN_PREFIX = 'update-turn:'
const turnKey = (host: string) => `${TURN_PREFIX}${host}`
/** Touch `host`'s row; true while it has deferred less than UPDATE_CLAIM_TURN_MS. */
const turnHolds = (host: string, now: number) => upgradeHoldClock(turnKey(host), true, UPDATE_CLAIM_TURN_MS, now, UPDATE_CLAIM_MAX_MS).holds
/** End `host`'s row (no write when it has none). */
const endTurn = (host: string, now: number) => { upgradeHoldClock(turnKey(host), false, UPDATE_CLAIM_TURN_MS, now) }

/**
 * A try that changed nothing on the host, and this name asks again later, by whose side said no
 * (module doc): 'held' the host refused it, so the claim holds the other names within their turn;
 * 'busy' the host refused it as busy, noted on the server's one busy clock, which holds every name,
 * so the claim is freed at once; 'own-path' this name's own way there failed, so the claim is freed at once.
 */
export type NothingChanged = 'held' | 'busy' | 'own-path'

/** How a claim ends: true went through (or may still run), a NothingChanged, or false failed (frees it, as 'own-path' and 'busy' do). */
export type ClaimEnd = boolean | NothingChanged

/**
 * Options of the ask; with either, a refused try of another name no longer holds this one (an update
 * under way still does). `overdue`: this name's update is past its bound. `overBusy`: someone asked
 * this name to go over the host's work (host_daemon_update over_busy), which the other name's plain
 * tries, refused as busy, would never do (2026-12-09: an over_busy ask on clouddev waited behind
 * newdev's refused tries of the same service).
 */
export interface ClaimAsk { overdue?: boolean; overBusy?: boolean }

export interface UpdateClaim {
  /**
   * true: the update went through; 'held': the host refused it before it changed anything and this
   * name asks again (2026-11-23: newdev's update refused for a busy daemon freed the claim, and
   * clouddev started a second upload of the same build); the settle window holds the others. A
   * failure, or a try that failed on this name's own way there ('own-path'), frees them at once.
   */
  release(end: ClaimEnd): void
}

/** Every host name of the daemon, asked only when some other claim exists. */
export type DaemonNames = () => Promise<readonly string[]>

function prune(now: number): void {
  for (const [name, c] of claims) if (c.until <= now) claims.delete(name)
}

function othersClaimed(host: string): boolean {
  for (const name of claims.keys()) if (name !== host) return true
  return false
}

/** The other name whose claim holds `host` now, or null; a refused try's holds only within the turn bound (module doc). */
function holder(host: string, names: readonly string[], ask: ClaimAsk, now: number): string | null {
  for (const name of names) {
    const c = name === host ? undefined : claims.get(name)
    if (!c) continue
    const within = turnHolds(host, now)
    if (c.state === 'held' && (ask.overdue || ask.overBusy || !within)) continue
    return c.by
  }
  return null
}

/** The other name holding the update of the daemon `host` reaches, or null. */
export async function daemonUpdateHeldBy(host: string, names: DaemonNames, now = Date.now(), ask: ClaimAsk = {}): Promise<string | null> {
  prune(now)
  if (!othersClaimed(host)) { endTurn(host, now); return null }
  // A name whose turn came keeps its count until it claims: the claim right after asks the same.
  return holder(host, await names().catch(() => [host]), ask, now)
}

/**
 * Names whose last try met an update runner still at work on the host (an earlier try's runner, of
 * this name or another, or its probation), until when. Such a try changed nothing itself and
 * released its claim as 'held' or never took one, but the runner it met swaps the daemon a moment
 * later. 2026-12-05 05:12Z: both names of clouddev's daemon had just been told "still running on
 * the host" when that runner switched builds, and each link's loss was counted as a fault.
 */
const runnersSeen = new Map<string, number>()

/**
 * `name`'s try met an update runner at work on the host (module doc of runnersSeen). The first
 * note bounds it: tries every minute meeting the same runner do not stretch it past
 * UPDATE_CLAIM_MAX_MS, so a daemon that keeps dying meanwhile is hidden for that long at most.
 */
export function noteUpdateRunnerAtWork(name: string, now = Date.now()): void {
  const until = runnersSeen.get(name)
  if (until === undefined || until <= now) runnersSeen.set(name, now + UPDATE_CLAIM_MAX_MS)
}

/**
 * The swap those names' runner was making was seen (a held loss came back on a new daemon
 * process): the note is spent, so a later restart of the new daemon (a build that keeps dying)
 * counts.
 */
export function endUpdateRunnerNotes(names: readonly string[]): void {
  for (const name of names) runnersSeen.delete(name)
}

/**
 * The name among `names` (every name of one daemon) whose update of it is under way or just went
 * through, or that just met an update runner at work there, or null; read with no I/O. A try the
 * host refused ('held') changed nothing there, so it is not one. A link lost meanwhile is held, and
 * judged when it is back: a new daemon process there was that update's swap (link-lost-metric.ts).
 */
export function daemonUpdateUnderWay(names: readonly string[], now = Date.now()): string | null {
  for (const name of names) {
    const c = claims.get(name)
    if (c && c.until > now && c.state !== 'held') return c.by
  }
  for (const name of names) {
    const until = runnersSeen.get(name)
    if (until === undefined) continue
    if (until > now) return name
    runnersSeen.delete(name)
  }
  return null
}

/** Claim the update of the daemon `host` reaches. Returns the claim, or the name holding it now. */
export async function claimDaemonUpdate(host: string, names: DaemonNames, now = Date.now(), ask: ClaimAsk = {}): Promise<UpdateClaim | { heldBy: string }> {
  prune(now)
  if (othersClaimed(host)) {
    const asked = Date.now()
    const all = await names().catch(() => [host])
    // Asked again after the await (on the caller's clock): another name may have claimed meanwhile.
    const at = now + (Date.now() - asked)
    prune(at)
    const heldBy = holder(host, all, ask, at)
    if (heldBy) return { heldBy }
  }
  endTurn(host, now)
  const claim: Claim = { by: host, until: now + UPDATE_CLAIM_MAX_MS, state: 'running' }
  claims.set(host, claim)
  let done = false
  return {
    release(end: ClaimEnd) {
      if (done) return
      done = true
      if (claims.get(host) !== claim) return
      if (!end || end === 'own-path' || end === 'busy') { claims.delete(host); return }
      claim.state = end === 'held' ? 'held' : 'settled'
      claim.until = Math.min(claim.until, Date.now() + UPDATE_CLAIM_SETTLE_MS)
    },
  }
}

/** The one wording for "not now" when another name of this daemon holds its update, by what that claim is now. */
export function peerUpdatingWhy(heldBy: string): string {
  const state = claims.get(heldBy)?.state
  if (state === 'running') return `${heldBy} reaches the same Walnut server and is updating it now`
  if (state === 'held') return `${heldBy} reaches the same Walnut server and its update there was just refused; this name takes its turn within ${Math.round(UPDATE_CLAIM_TURN_MS / 60_000)} min`
  return `${heldBy} reaches the same Walnut server and is updating it, or just did`
}

/** Tests only. `restart`: forget the claims as a leader restart does, and keep the turns on disk. */
export function resetDaemonUpdateClaims(opts: { restart?: boolean } = {}): void {
  claims.clear()
  runnersSeen.clear()
  if (!opts.restart) dropHoldClocks(TURN_PREFIX, '')
}
