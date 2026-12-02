/**
 * This leader's link to a machine, for the handover gate (backend-handover-gate.ts `linkOf`): the session links of every
 * row of Walnut's that reaches that machine's daemon, taken together.
 *
 * Why every row: the machine's lease counts from the last frame its daemon heard from this Walnut on ANY socket bound to
 * this Walnut's home (daemon-standalone.ts heardFrom notes `leaderBook.noteHeard(home)`: per home, not per row). One machine
 * can be reached under two rows (an SSH row and its host network row, a found twin: core/hosts/daemon-twins.ts; 2026-11-20
 * `clouddev` and `newdev` were one daemon). While the row a plugin is placed on is down and another row of that machine is up,
 * the machine still hears this leader, renews its lease and keeps running the plugin; counting its silence from the placed
 * row alone made the leader run it too, for as long as the other row stayed up.
 *
 * Which rows are one machine: the twins Walnut recorded for it (daemonTwinsOfNow, by the daemon's own word), and any row
 * whose pooled connection was last up on the same daemon process as this row's (`daemonInstanceId`), for a pair not
 * recorded yet. Nothing here dials: it reads the pool only.
 */
import type { SessionLink } from './backend-handover-gate.js'

/** What this reads of one pooled connection (providers/daemon-connection.ts DaemonConnection). */
export interface MachineLinkConn {
  sessionWriteBound(): SessionLink | null
  /** The daemon process this connection was last up on (kept while it is down); null before any hello. */
  readonly daemonInstanceId: string | null
}

export interface MachineLinkDeps {
  /** The pooled connection under a row's key (daemon-connection.ts peekDaemonConnection). */
  peek(hostKey: string): MachineLinkConn | null
  /** The other rows recorded as that machine's daemon (core/hosts/daemon-twins.ts daemonTwinsOfNow). */
  twins(hostKey: string): readonly string[]
  /** Every row Walnut knows (config.hosts keys). */
  hostKeys(): Iterable<string>
}

/** The other rows that reach `hostKey`'s daemon: recorded twins, and rows last up on the same daemon process. */
export function machineRows(hostKey: string, d: MachineLinkDeps): string[] {
  const out = new Set(d.twins(hostKey))
  const instance = d.peek(hostKey)?.daemonInstanceId ?? null
  if (instance) for (const key of d.hostKeys()) if (key !== hostKey && d.peek(key)?.daemonInstanceId === instance) out.add(key)
  out.delete(hostKey)
  return [...out].sort()
}

/**
 * The links of one machine as one: up when any row is (`other` when only another row is: the placed row's own view says
 * nothing of what the machine runs then), else down since the latest row went down; null when no row was ever up in this
 * process. The epoch is always the placed row's own: the host-server views the gate reads are asked on that row only.
 */
export function mergeMachineLinks(own: SessionLink | null, others: ReadonlyArray<SessionLink | null>): SessionLink | null {
  if (own?.open) return own
  const epoch = own?.epoch !== undefined ? { epoch: own.epoch } : {}
  const rest = others.filter((l): l is SessionLink => !!l)
  if (rest.some((l) => l.open)) return { open: true, other: true, ...epoch }
  const down = [own, ...rest].filter((l): l is Extract<SessionLink, { open: false }> => !!l && !l.open)
  if (!down.length) return null
  return { open: false, downSince: Math.max(...down.map((l) => l.downSince)), ...epoch }
}

/** This leader's link to the machine `hostKey` names, every row of it together. */
export function machineLinkOf(hostKey: string, d: MachineLinkDeps): SessionLink | null {
  const own = d.peek(hostKey)?.sessionWriteBound() ?? null
  return mergeMachineLinks(own, machineRows(hostKey, d).map((key) => d.peek(key)?.sessionWriteBound() ?? null))
}

/**
 * Whether the machine `hostKey` names is still one of Walnut's: any row of it is (`rowIn`). A row removed or turned off is
 * never dialled again, but another row of that machine still on is, and the machine hears this leader there.
 */
export function machineInWalnut(hostKey: string, d: MachineLinkDeps, rowIn: (hostKey: string) => boolean): boolean {
  return rowIn(hostKey) || machineRows(hostKey, d).some(rowIn)
}
