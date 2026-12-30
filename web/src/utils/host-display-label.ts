/**
 * The ONE name a surface shows for an exec host.
 *
 * Order: the live status label (it follows a rename in Settings without a
 * reload), then the label the caller already carries (a working-dirs row, the
 * draft's `hostLabel`), then the alias. No host at all (or `__local__`) is the
 * machine Walnut's server runs on: "This Mac" on a Mac, "This computer" on any
 * other (localHostLabel), the same word the folder picker's host tab uses. The
 * cloud box's alias is internal and never shown: without a label it is "Cloud",
 * the server's twin rule (core/hosts/host-display-name.ts).
 */
import { thisMachine, thisMachineLabel, type MachineWords } from '../../../src/core/own-machine';
import { POD_NAME_RE } from '../../../src/pods/protocol';

/** The words for a machine of a known platform (a host's own reading): core/own-machine.ts. */
export { thisMachine, thisMachineLabel, type MachineWords };

/**
 * The platform of the machine the server's data calls its own (`__local__`), as GET /api/config
 * names it (`platform`, api/config.ts): the leader's, also on a host replica, which reads it from
 * its config copy's `leader_machine` (core/own-machine.ts ownPlatform). Until it answers, and for an
 * older server that names none, a Mac.
 */
let serverPlatform = 'darwin';
/**
 * The name of the server's machine for a window that is not on it, after a leader switch left that machine a host row
 * (GET /api/config `serverMachine`, src/web/server-machine.ts, the one source): "This Mac" becomes that name. Null for
 * an older server, with the experiment off, with no such row, and for a window on that machine: the words as they were.
 */
let serverMachine: string | null = null;
const platformListeners = new Set<() => void>();

export function noteServerPlatform(answer: unknown): void {
  const a = answer && typeof answer === 'object' ? answer as { platform?: unknown; serverMachine?: unknown } : null;
  if (!a) return;
  const platform = typeof a.platform === 'string' && a.platform ? a.platform : serverPlatform;
  const machine = typeof a.serverMachine === 'string' && a.serverMachine.trim() ? a.serverMachine.trim() : null;
  if (platform === serverPlatform && machine === serverMachine) return;
  serverPlatform = platform;
  serverMachine = machine;
  for (const fn of platformListeners) fn();
}
/** The server machine's name when the window is not on it (see serverMachine), else null. */
export function getServerMachine(): string | null {
  return serverMachine;
}
/**
 * What the server's machine words are made of, as one value that changes when either part does: the platform alone
 * while no name is known (so it is the platform, as before), else the platform and the name. The snapshot of
 * useServerPlatform (web/src/hooks/useHostDisplayLabel.ts), so a name noted on a later answer draws the words again.
 */
export function serverWordsKey(): string {
  return serverMachine === null ? serverPlatform : `${serverPlatform}\n${serverMachine}`;
}
export function getServerPlatform(): string {
  return serverPlatform;
}
export function subscribeServerPlatform(fn: () => void): () => void {
  platformListeners.add(fn);
  return () => { platformListeners.delete(fn); };
}

/** The server's own machine as a label or at a sentence's start: "This Mac", "This computer", or its name (serverMachine). */
export function localHostLabel(): string {
  return serverMachine ?? thisMachineLabel(serverPlatform);
}
/** The same inside a sentence: "this Mac", "this computer", or its name. */
export function localHostWords(): string {
  return serverMachine ?? thisMachine(serverPlatform);
}
/** The machine the main Walnut runs on, as an owner says it: "your Mac", or its name after a switch (serverMachine). */
export function mainMachineWords(): string {
  return serverMachineOr('your Mac');
}
/** The server's own machine in words a sentence keeps on every platform ("this computer"), or its name (serverMachine). */
export function serverMachineOr(words: string): string {
  return serverMachine ?? words;
}

/** The cloud companion's host alias (core/hosts/cloud-box-host.ts), and its name when nothing else is known. */
export const CLOUD_BOX_ALIAS = '__cloudbox__';
export const CLOUD_BOX_LABEL = 'Cloud';
/** The cluster of a pod whose host row is not here (it sleeps), as the server names one with no label (core/pods/config.ts). */
export const POD_CLUSTER_LABEL = 'k8s cluster';

export function hostDisplayLabel(
  alias: string | null | undefined,
  liveLabel?: string,
  fallbackLabel?: string,
): string {
  if (!alias || alias === '__local__') return localHostLabel();
  // A task's own pod (src/pods/protocol.ts podNameFor) is named after its cluster, never by its alias.
  const label = liveLabel || fallbackLabel;
  if (POD_NAME_RE.test(alias) && (!label || label === alias)) return POD_CLUSTER_LABEL;
  return label || (alias === CLOUD_BOX_ALIAS ? CLOUD_BOX_LABEL : alias);
}

/**
 * How this machine reaches a host: itself, over SSH, through the host network, (the cloud box)
 * through the cloud companion, or only through the door the host dials in to this Walnut
 * (core/hosts/host-transports.ts). From the host's status frame (`ssh: false` + `via`,
 * src/core/hosts/host-status.ts); a frame from an older server names no route, and then a
 * host-network machine or a door host is still known by its placeholder hostname.
 */
export type HostRoute = 'local' | 'ssh' | 'host-network' | 'cloud' | 'door';

/** The placeholder hostnames a host-network machine (core/net/net-mac.ts) and a door host carry. */
const NET_HOSTNAME_SUFFIX = '.walnut-net.invalid';
const DOOR_HOSTNAME_SUFFIX = '.walnut-door.invalid';

export function hostRoute(
  alias: string | null | undefined,
  status?: { ssh?: false; via?: 'host-network' | 'cloud' | 'door'; hostname?: string; transport?: string } | null,
): HostRoute {
  if (!alias || alias === '__local__') return 'local';
  if (alias === CLOUD_BOX_ALIAS) return 'cloud';
  if (status?.ssh === false) return status.via ?? 'host-network';
  if (status?.hostname?.endsWith(NET_HOSTNAME_SUFFIX)) return 'host-network';
  if (isDoorRow(status)) return 'door';
  return 'ssh';
}

/** Is this hosts row (or frame) one reached only through its door? As the server reads it (host-transports.ts reachedOnlyThroughDoor). */
export function isDoorRow(def: { transport?: string; hostname?: string; cloud_box?: boolean } | null | undefined): boolean {
  return !!def && def.cloud_box !== true && (def.transport === 'door' || !!def.hostname?.endsWith(DOOR_HOSTNAME_SUFFIX));
}

/** The name and the line a door host's tag says (host-transports.ts HOST_TRANSPORT_WORDS.door). */
export const DOOR_TRANSPORT_WORDS = { name: 'Dials in', how: 'reached only through its door: it dials in to this Walnut, and Walnut has no link of its own to it' } as const;

/** The sentence for a door host, as the server says it (core/hosts/host-transports.ts doorOnlySentence). */
export function doorOnlySentence(label: string, what?: string): string {
  return `${label} is ${DOOR_TRANSPORT_WORDS.how}${what ? `, so ${what}` : ''}`;
}

/**
 * What a door host not dialed in says in its Details (its row and the overview say the server's short line,
 * host-transports.ts doorStateLine): how it is reached, and what makes it dial in. `open === false`: this
 * Walnut's door is closed now, so nothing dials in, and a machine handed over while it was closed was never
 * told to dial (docs/reference/leader-switch.md "Not built yet").
 */
export function doorDetail(label: string, open: boolean | undefined): string[] {
  if (open !== false) return [`${doorOnlySentence(label)}.`, `It dials in by itself while Walnut runs on ${label}: nothing here dials it.`];
  return [
    `${doorOnlySentence(label)}.`,
    'This Walnut\'s door is open only while a host runs its own sessions ("Each computer runs its own sessions"), and no host does now.',
    `A machine handed over while the door was closed never dials in: to reach ${label}, replace this row with one Walnut can dial (SSH or the host network).`,
  ];
}

/**
 * The small host tag beside a remote file, terminal or editor, by the real connection:
 * "SSH: Dev box" over SSH, "Host network: Studio" on the host network, "Dials in: Old Mac"
 * for a door host, just "Cloud" for the cloud box.
 */
export function remoteHostTag(alias: string, label: string, route: HostRoute = hostRoute(alias)): string {
  if (route === 'cloud' || route === 'local') return label;
  if (route === 'door') return `Dials in: ${label}`;
  return route === 'host-network' ? `Host network: ${label}` : `SSH: ${label}`;
}

/** How a port of the host reaches this machine, in words ("over an SSH tunnel"). */
export function hostRouteTunnelWords(route: HostRoute): string {
  if (route === 'door') return 'nowhere: it is reached only through its door, which carries no ports';
  if (route === 'host-network') return 'through the host network';
  if (route === 'cloud') return 'through the cloud companion';
  if (route === 'local') return 'directly';
  return 'over an SSH tunnel';
}
