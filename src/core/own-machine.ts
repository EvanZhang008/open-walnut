/**
 * The machine Walnut's server runs on, in a person's words: "this Mac" on macOS, "this computer"
 * on any other platform. The leader was a Mac until a leader switch could move it to a Linux box
 * (docs/reference/leader-switch.md); a sentence that names the server's own machine (host
 * `__local__`, `local`, or no host at all) says what that machine is instead of "this Mac"
 * everywhere.
 *
 * ONE helper for the server's answers and the web console. The server reads its own platform
 * (ownPlatform); the console passes the platform its server names in GET /api/config `platform`
 * (web/src/utils/host-display-label.ts). Pure: the browser imports it, and only ownPlatform reads
 * the process, through globalThis, so the console's type check holds.
 * tests/core/own-machine-words-ratchet.test.ts keeps a new literal "this Mac" out of the source.
 */

/** The words on macOS, and anywhere else. */
export const MAC_WORDS = 'this Mac' as const
export const OTHER_WORDS = 'this computer' as const
export type MachineWords = typeof MAC_WORDS | typeof OTHER_WORDS

/**
 * The header a server puts on every /api answer past auth, a Mac's too (src/web/server.ts), so an op
 * a caller runs on another machine words the server's machine by the server's platform, not its own
 * (src/ops/answer-platform.ts), and a companion carrying a leader's answer can tell a Mac leader
 * from an older one, whose answers carry none (web/v1-forward/stream-forward.ts).
 */
export const SERVER_PLATFORM_HEADER = 'x-walnut-platform'

/**
 * Host alias of the cloud box as seen from the primary. Stable: it lands in session records. Here, not in
 * hosts/cloud-box-host.ts (which hands it on): the browser's words read it too, and that file keeps state.
 */
export const CLOUD_BOX_HOST_ALIAS = '__cloudbox__'

type ProcessLike = { platform?: unknown; env?: Record<string, string | undefined> }

/**
 * A follower's leader platform (a host replica, the cloud companion): `__local__` in the data it
 * serves is the leader's machine, never the one the follower runs on. Set only by a follower, as it
 * learns it (replication/needs-leader.ts noteLeaderMachine: a replica's config copy, the answers the
 * companion carries from its leader); a leader and a browser never set it.
 */
let followerLeaderPlatform: string | null = null

/** A follower names its leader's platform (`darwin` while it is a Mac, or not known); null on a leader. */
export function setFollowerLeaderPlatform(platform: string | null): void {
  followerLeaderPlatform = platform === null ? null : platform.trim() || 'darwin'
}

/**
 * The platform of the machine the server's data calls its own: WALNUT_LEADER_PLATFORM, which a test
 * cluster sets so its leader stands for a Mac wherever it runs (tests/helpers/replica-cluster.ts)
 * and a test sets to read the other platform's words; else, on a follower, its leader's; else this
 * process's. A process with no platform (a browser) is a Mac, as every server older than the leader
 * switch was.
 */
export function ownPlatform(env?: Record<string, string | undefined>): string {
  const proc = (globalThis as { process?: ProcessLike }).process
  const pinned = (env ?? proc?.env)?.WALNUT_LEADER_PLATFORM?.trim()
  if (pinned) return pinned
  if (followerLeaderPlatform) return followerLeaderPlatform
  return typeof proc?.platform === 'string' && proc.platform ? proc.platform : 'darwin'
}

/**
 * "this Mac" on macOS, "this computer" anywhere else; the server's own platform unless one is named
 * (a Node platform: `darwin` is a Mac, any other value is not).
 */
export function thisMachine(platform: string = ownPlatform()): MachineWords {
  return platform === 'darwin' ? MAC_WORDS : OTHER_WORDS
}

/** The same as a label or at the start of a sentence: "This Mac", "This computer". */
export function thisMachineLabel(platform: string = ownPlatform()): Capitalize<MachineWords> {
  const words = thisMachine(platform)
  return (words.charAt(0).toUpperCase() + words.slice(1)) as Capitalize<MachineWords>
}

/**
 * The server's own machine where a lower layer's error named its daemon key (`__local__`):
 * "your Mac" on macOS, as those sentences always said there, "this computer" anywhere else
 * (hosts/host-display-name.ts inHostTerms).
 */
export function yourMachine(platform: string = ownPlatform()): string {
  return platform === 'darwin' ? 'your Mac' : thisMachine(platform)
}

/** No host, `local` and `__local__` all name the server's own machine. */
export function isOwnMachineHost(host: string | null | undefined): boolean {
  return !host || host === '__local__' || host === 'local'
}

/** A host in a sentence: the server's own machine in its words, any other by `name` (its alias by default). */
export function hostWords(host: string | null | undefined, name: (host: string) => string = String, platform?: string): string {
  return isOwnMachineHost(host) ? thisMachine(platform) : name(host as string)
}
