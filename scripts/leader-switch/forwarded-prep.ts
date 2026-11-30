/**
 * The switches the scenario `forwarded` (remote-rehearsal.ts) makes first, so that the machine that does not lead is a
 * lasting host of the leader: its host service of this Walnut runs and serves the leader relay. A machine is a host of
 * the leader once it was the old machine of a switch (host-follow.ts configureOldMachineHostService), and it stays one
 * only while the leader's config lets a follower server run there: a host row whose server switch is off (the person's)
 * has the new leader take the switch's host service down seconds after its commit (core/host-server/manager.ts offNow,
 * takeDown 'off'), its relay socket with it; the switch's preflight now refuses such a switch first
 * (core/leader/switch/old-machine-service.ts).
 *
 * The full run's main scenario ends with A leading and B its host, so `forwarded` needs no switch there. Under `--only`
 * (main skipped) the same state takes two switches (to B and back). One switch leaves A as the host: only when B's row
 * turns its server off (2026-11-29: the one-box world turned A's off, and every request over A's relay socket after
 * the takedown failed, connect ENOENT).
 */

/** What the leader's config.yaml says of its hosts' servers (only the switch is read). */
export interface HostRows { [hostKey: string]: { server?: { enabled?: unknown } } | undefined }

/** Whether the leader lets `machine` keep a host service of this Walnut: its row does not turn its server off. */
export function keepsHostService(hosts: HostRows | null | undefined, machine: string): boolean {
  return hosts?.[machine]?.server?.enabled !== false
}

/**
 * How many switches `forwarded` makes first: 0 when the other machine already serves the relay and may keep doing so;
 * 2 when it may but is no host yet (to it and back, as main leaves the world); 1 when it may not but the leader may
 * (the leader becomes its host). Null when neither machine may keep a host service: no switch makes one.
 */
export function forwardedPrepSwitches(o: { hosts: HostRows | null | undefined; leader: string; other: string; otherServesRelay: boolean }): 0 | 1 | 2 | null {
  if (keepsHostService(o.hosts, o.other)) return o.otherServesRelay ? 0 : 2
  return keepsHostService(o.hosts, o.leader) ? 1 : null
}
