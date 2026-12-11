/**
 * Whether a host's one Walnut service runs this leader's walnut file, server code included.
 *
 * A host that runs as THIS Walnut's one service (one-service-mode.ts servesThisWalnut) runs the whole
 * walnut file: the follower server and the daemon runtime in one process. The update decision compared
 * only the daemon version, the hash of the daemon's own files (daemon-version-check.ts), so a commit
 * that changed only server code left it as it was: both update paths said "current", the host-server
 * manager leaves a one-service host to the daemon update (manager.ts serviceHolds), and the host kept
 * its old server for good (2026-12-09: a service a day old while the leader deployed a server-only fix).
 *
 * For such a host the decision also compares the build of the file it runs (its hello's `fileBuild`)
 * with the build this leader sends (host-file.ts buildId): one rule here, read by both paths (SSH:
 * daemon-connection.ts shouldUpgradeDaemon; the host network: daemon-net-update-decide.ts). An older
 * service says no `fileBuild` and is compared as before, by its daemon version; it says one after its
 * next update. Only a leader that runs a build of a commit asks (no source run, no uncommitted tree).
 *
 * Unlike a switch of the mode alone (modeDue), another file build is a NEW build: the 2 h gap between
 * replacements applies to it (daemon-update-gap.ts), as do the busy holds, the claim, the cooldown,
 * the failure caps and a host's `autofix: false`; a request (host_daemon_update) goes past the gap as
 * for any build. Its records (the gap's clock, the cooldown, the failures, the wait, a build's day
 * off) go by its own key (updateKeyOf), so a try of one file build is never read as a try of the
 * daemon version that runs, nor of the next file build.
 *
 * No loop: an update that ran with a file build due and left the host on another file build is not
 * tried again by itself with that leader build (noteFileBuildSent, for every name of the daemon); a
 * newer build, or a request, is. Nor is a file build alone ever overdue: the 3 h bound
 * (daemon-update-behind.ts) forces only another daemon version, so a busy host is never swapped
 * over its work every 3 h just because each deploy is a new file build. Its clock still runs while a
 * file build is due, so a daemon version that follows is overdue 3 h after the host first fell behind.
 *
 * Every comparison of what a host runs with what the update brings, in the decision and in its
 * records, goes through this module: updateDue (is an update due), updateStillDue (does a record of
 * one still stand), onDaemonVersion (can the walnut file alone differ). The guard is
 * tests/providers/one-service-file-build-guard.test.ts.
 */
import { reportNamesBuild } from '../core/companion-build/wire.js'
import { servesThisWalnut, type ServesAs } from './one-service-mode.js'

/** A dirty tree's mark after the commit of a build id (wire.ts buildIdOf). */
const DIRTY = /(-(?:[0-9a-f]{4,40}|src))-d[0-9a-f]{6}$/

/** A build id of a commit: no dirty mark, not a source run (`-src`). */
export function cleanBuildId(id: string): boolean {
  return !DIRTY.test(id) && !id.endsWith('-src')
}

export interface FileBuildFacts {
  /** The hello's `serves` and `serviceHome`, in this Walnut's terms (one-service-mode.ts servesAsHere). */
  serves: { serves: ServesAs; serviceHome: string | null }
  home: string
  /** The hello's `fileBuild` (fileBuildFromHello); null from a daemon or an older service. */
  host: string | null
  /** The build this leader sends a host (leaderFileBuild); null when it names none. */
  leader: string | null
}

/** The host runs another file build than this leader sends, and which. */
export interface FileBuildGap { host: string; leader: string }

/**
 * The host is this Walnut's one service and runs another file build than this leader's; null when it
 * is not such a host, either build is not known, or they are the same (a dirty mark is no other build,
 * as in reportNamesBuild). Pure.
 */
export function fileBuildDiffers(f: FileBuildFacts): FileBuildGap | null {
  if (!servesThisWalnut(f.serves, f.home) || !f.host || !f.leader || !cleanBuildId(f.leader)) return null
  if (sameFileBuild(f.host, f.leader)) return null
  return { host: f.host, leader: f.leader }
}

const SHA = /^[0-9a-f]{7,40}$/
/**
 * One build: the same id (reportNamesBuild, a dirty mark no other build), or the same version with
 * one commit abbreviation a prefix of the other (git lengthens `--short=9` where it would be
 * ambiguous, so a clone may stamp more digits of the same commit).
 */
function sameFileBuild(host: string, leader: string): boolean {
  const h = host.replace(DIRTY, '$1')
  if (reportNamesBuild(h, leader)) return true
  const split = (id: string) => { const at = id.lastIndexOf('-'); return at > 0 ? { version: id.slice(0, at), commit: id.slice(at + 1) } : null }
  const a = split(h), b = split(leader)
  return !!a && !!b && a.version === b.version && SHA.test(a.commit) && SHA.test(b.commit) && (a.commit.startsWith(b.commit) || b.commit.startsWith(a.commit))
}

export type FileBuildDue =
  | ({ due: true } & FileBuildGap)
  /** The host runs another file build and is not updated for it by itself; `why` for Walnut Health. */
  | ({ due: false; why: string } & FileBuildGap)
  | { due: false; why?: undefined }

/**
 * An update is due for the file build: it differs, and this leader build did not already go there in
 * an update that ran (`sent`) unless someone asks for it now (`requested`). Pure.
 */
export function fileBuildDue(f: FileBuildFacts & { hostKey: string; sent: string | null; requested: boolean }): FileBuildDue {
  const gap = fileBuildDiffers(f)
  if (!gap) return { due: false }
  if (gap.leader === f.sent && !f.requested) {
    return { due: false, ...gap, why: `its Walnut service took this build's update (${gap.leader}) and still runs ${gap.host}, so Walnut does not send it again by itself; a newer build tries again (host_daemon_update ${f.hostKey} does now)` }
  }
  return { due: true, ...gap }
}

/** The file builds of a decision, due or held (null: none differs). */
export function fileBuildGapOf(d: FileBuildDue): FileBuildGap | null {
  return 'leader' in d && d.leader ? { host: d.host, leader: d.leader } : null
}

const KEY_MARK = '+file:'

/** The key an update's records go by: the daemon version, and with a file build due, that build too. */
export function updateKeyOf(expected: string, gap: { leader: string } | null | undefined): string {
  return gap ? `${expected}${KEY_MARK}${gap.leader}` : expected
}

/** What the host runs in the same terms as updateKeyOf: its daemon version, and its file build where that differs. */
export function runningKeyOf(version: string | null, gap: { host: string } | null | undefined): string | null {
  return gap && version ? `${version}${KEY_MARK}${gap.host}` : version
}

/** The daemon version a key names (the key itself for a plain build). */
export function updateKeyBuild(key: string): string {
  const at = key.indexOf(KEY_MARK)
  return at === -1 ? key : key.slice(0, at)
}

/** A key of a file build update (updateKeyOf with a file build due). */
export function isFileBuildKey(key: string): boolean {
  return key.includes(KEY_MARK)
}

/** The leader build a file build key names (null for a plain build's key). */
function updateKeyLeader(key: string): string | null {
  const at = key.indexOf(KEY_MARK)
  return at === -1 ? null : key.slice(at + KEY_MARK.length)
}

/**
 * The host runs the daemon version this leader sends: only then can its walnut file alone differ
 * (another daemon version is another build anyway).
 */
export function onDaemonVersion(running: string | null | undefined, expected: string | null | undefined): boolean {
  return !!running && !!expected && running === expected
}

/**
 * An update is due to another build than the host runs: another daemon version (`running` '' or
 * null when none runs), or, on this one, the walnut file fileBuildDue says is due.
 */
export function updateDue(running: string | null | undefined, expected: string, fileDue: boolean): boolean {
  return running !== expected || fileDue
}

/**
 * An update recorded under `key` (a wait, a failure, its launch) still stands while the host runs
 * `version`, with `gap` its file build that differs now (null: none): a plain build until the host
 * runs it, a file build until the host runs that daemon version from that leader build (no other
 * file build, or the one the key names).
 */
export function updateStillDue(key: string, version: string | null | undefined, gap: FileBuildGap | null | undefined): boolean {
  const leader = updateKeyLeader(key)
  if (leader === null) return version !== key
  return version !== updateKeyBuild(key) || (!!gap && !sameFileBuild(gap.host, leader))
}

/**
 * The build this leader sends a host's one service, cached for the process (its build does not
 * change while it runs) once it is known: read, or NoHostFile (a source run, an uncommitted tree:
 * no build to compare). Any other error (a read that failed for now) is not kept, so the next
 * call reads it again. Read ahead on a hello that names a file build; the hello itself only peeks.
 */
let leaderId: string | null | undefined
let leaderRead: Promise<string | null> | null = null
type LeaderRead = () => Promise<{ id: string }>
const readLeaderBuild: LeaderRead = async () => (await import('../core/host-server/index.js')).sharedHostFileSource().buildId()
let readLeader: LeaderRead = readLeaderBuild
export function leaderFileBuild(): Promise<string | null> {
  if (leaderId !== undefined) return Promise.resolve(leaderId)
  if (leaderRead) return leaderRead
  const read: Promise<string | null> = readLeader().then(
    (b) => (leaderId = b.id && cleanBuildId(b.id) ? b.id : null),
    async (err: unknown) => {
      const { NoHostFile } = await import('../core/host-server/host-file.js')
      if (err instanceof NoHostFile) leaderId = null
      return null
    },
  ).finally(() => { if (leaderRead === read) leaderRead = null })
  leaderRead = read
  return read
}

/** Whether this leader's build was read (leaderFileBuild settled), so peekLeaderFileBuild's null means "none", not "not yet". */
export function leaderFileBuildKnown(): boolean {
  return leaderId !== undefined
}

/** The leader build once read (leaderFileBuild); null before. */
export function peekLeaderFileBuild(): string | null {
  return leaderId ?? null
}

/** Tests only: the build this leader sends (undefined: read it again), and how it is read (null: the real source). */
export function _setLeaderFileBuildForTest(id: string | null | undefined, read: LeaderRead | null = null): void {
  leaderId = id
  leaderRead = null
  readLeader = read ?? readLeaderBuild
}

/**
 * For the server's life, by every host name of the daemon (sameDaemonHosts, as the update claim
 * goes): the leader build an update that ran sent there for its file build. Two names of one
 * daemon are one service: neither sends that build again by itself. In memory: a new server tries
 * once more, and the gap between replacements bounds that.
 */
const sent = new Map<string, string>()

export function noteFileBuildSent(names: readonly string[], leader: string): void {
  for (const name of names) sent.set(name, leader)
}

export function fileBuildSentTo(names: readonly string[]): string | null {
  for (const name of names) {
    const leader = sent.get(name)
    if (leader) return leader
  }
  return null
}

/** Tests only. */
export function _resetFileBuildSentForTest(): void {
  sent.clear()
}
