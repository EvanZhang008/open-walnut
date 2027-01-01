/**
 * Names and numbers both boxes agree on (docs/plan/walnut-control-plane.md).
 * No imports: the routes layer reads these at module load.
 */

/** The primary's heartbeat, a `mobile-event` frame down its own bridge to the companion. */
export const LEADER_HEARTBEAT_KIND = 'leader-heartbeat'

/** How often the primary sends it. The takeover window (60s by default) is four of these. */
export const LEADER_HEARTBEAT_MS = 15_000

/** How long a restart notice holds the takeover off: a deploy is back well within it. */
export const LEADER_RESTART_GRACE_MS = 5 * 60_000

/**
 * A break between the primary and the companion this short is none: nothing is taken as missed in it, on either side.
 * The primary starts its tasks after it without reading the companion's journal first (offline-merge/companion-start-wait.ts),
 * and a companion that restarted within it goes on by the primary's last word (backup-leader.ts). Below the takeover window.
 */
export const SHORT_BREAK_MS = 45_000

/** What a heartbeat carries. */
export interface LeaderHeartbeatFrame {
  /** The primary's instance id: the name of the Walnut on every host's leader book. */
  walnutId: string
  /** The user lets the companion lead while the primary is away. */
  backup: boolean
  /** Set on the last heartbeat before a planned restart (a deploy). */
  restartingMs?: number
  /**
   * The leader's switch host_runs_sessions is on (session-channel/switch.ts): the companion opens
   * the listener door its hosts dial (session-channel/listener-door.ts). Absent: off.
   */
  hostRunsSessions?: true
  /**
   * The tasks changed since the last whole round of the task copy reached the companion
   * (replication/copy-behind.ts); `many`: more than it names, or not known yet. Said only while the
   * companion may start sessions (`companion_starts_sessions`). Absent: nothing is said of the copy.
   */
  tasksBehind?: string[] | 'many'
}
