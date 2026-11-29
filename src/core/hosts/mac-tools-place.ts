/**
 * Work that needs a Mac's tools (Xcode, simulators, Keychain, the user's screen: placement.ts
 * needsMacTools) runs on a Mac. While a Mac led, the server's own machine was one, so such work
 * stayed on it. After a leader switch to a box that is no Mac (docs/reference/leader-switch.md) it
 * may not stay there: it goes to a Mac host Walnut reaches (the old leader, through its door or its
 * daemon link), or it does not start, and says which Macs Walnut knows and why none can take it now.
 * It never runs on the box that is no Mac. On a Mac leader nothing here changes anything.
 *
 * Which hosts are Macs: what Walnut already records of each (the platform its daemon reported, kept
 * in the host's profile, or the `macos` tag the person declared: hosts/capability-reader.ts), never
 * a guess from its name. Every caller that decides where Mac-tools work runs asks macToolsMustLeave
 * (tests/core/hosts/mac-tools-place-ratchet.test.ts lists them).
 */
import { log } from '../../logging/index.js';
import { isOwnMachineHost, ownPlatform, thisMachine } from '../own-machine.js';
import type { HostLoadView } from './placement.js';

/** The tag a Mac carries (hosts/capabilities.ts). */
export const MAC_TAG = 'macos';

/**
 * Whether work that needs a Mac's tools must leave `host`: the server's own machine when it is no
 * Mac. Any other host keeps it as before (a Mac leader; a host the start named or its project uses).
 */
export function macToolsMustLeave(host: string | null | undefined, platform: string = ownPlatform()): boolean {
  return isOwnMachineHost(host) && platform !== 'darwin';
}

/** A Mac host Walnut knows, and why it cannot take the work now (null: it can). */
export interface MacCandidate { host: string; label: string; why: string | null }

/** A start or a run that needs a Mac's tools and found no Mac to take it. Nothing was started. */
export class NoMacHostError extends Error {
  readonly code = 'no_capable_host';
  readonly status = 409;
  /** The Macs that could take it once they are back (out of reach now), by name. */
  readonly outOfReach: string[];
  constructor(message: string, readonly candidates: MacCandidate[]) {
    super(message);
    this.name = 'NoMacHostError';
    this.outOfReach = candidates.filter((c) => c.why?.startsWith(NOT_CONNECTED)).map((c) => c.host);
  }
}

const NOT_CONNECTED = 'not connected now';

/** The first sentence of every such refusal: what the work needs, and that this machine is no Mac. */
export function macToolsHead(why: string): string {
  return `it needs a Mac's tools (${why}), and ${thisMachine()}, where Walnut runs now, is not a Mac.`;
}

/**
 * Why Mac-tools work did not start, as a clause after "Task <id> did not start: " or "Not started: ":
 * what it needs, that this machine is no Mac, and each Mac Walnut knows with why it cannot take it.
 * `why`: macToolsWhy's words ("it mentions \"xcodebuild\""); `unknown`: hosts with no system on record.
 */
export function noMacSentence(why: string, candidates: MacCandidate[], unknown: string[] = []): string {
  const head = macToolsHead(why);
  const notKnown = unknown.length ? ` Not known yet whether ${unknown.join(', ')} ${unknown.length === 1 ? 'is a Mac' : 'are Macs'} (no system reported).` : '';
  if (!candidates.length) return `${head} No host Walnut knows is a Mac.${notKnown} host_list shows each host's system.`;
  const each = candidates.map((c) => `${c.label === c.host ? c.host : `${c.label} (${c.host})`}: ${c.why ?? 'it can take it'}`).join('; ');
  return `${head} No Mac can take it now: ${each}.${notKnown} host_list shows each host.`;
}

/** What macHostsFor reads, so a test can give each host's facts. */
export interface MacHostsDeps {
  /** The hosts placement may name, with their config rows (joined twins once). */
  hosts(): Promise<Array<[string, { cloud_box?: unknown; label?: unknown }]>>;
  /** A host's recorded capability tags, or null when its system is not on record. */
  tags(host: string): Promise<string[] | null>;
  /** Placement's reading of the hosts (hostLoads). */
  loads(hosts: string[]): Promise<HostLoadView[]>;
  weight(host: string): Promise<number>;
}

export function defaultMacHostsDeps(): MacHostsDeps {
  return {
    hosts: async () => {
      const [{ getConfig }, { pickableHosts }] = await Promise.all([import('../config-manager.js'), import('./joined-twins.js')]);
      const config = await getConfig();
      return pickableHosts(config.hosts ?? {}, config.net) as Array<[string, { cloud_box?: unknown; label?: unknown }]>;
    },
    tags: async (host) => {
      const { readHostCapabilities } = await import('./capability-reader.js');
      const c = await readHostCapabilities(host).catch(() => null);
      // A host whose daemon never said its system, and that the person tagged no system for, is not known.
      return !c || (c.unknown.includes('system') && !c.os && !c.tags.some((t) => t === MAC_TAG || t === 'linux' || t === 'windows')) ? null : c.tags;
    },
    loads: async (hosts) => (await import('./placement.js')).hostLoads({ hosts }),
    weight: async (host) => {
      const [{ getConfig }, { placementWeight }] = await Promise.all([import('../config-manager.js'), import('./placement.js')]);
      return placementWeight(host, await getConfig());
    },
  };
}

/**
 * The Mac hosts for work that needs a Mac's tools, the one to take first first (room, then the most
 * of it), each with why it cannot take it now. `eligible`: the caller's own checks of a host (its
 * engine ready there, its folder set up there), asked only of a connected Mac Walnut may pick, in
 * order, until one passes. `unknown`: hosts whose system Walnut has no record of.
 */
export async function macHostsFor(
  opts: { eligible?: (host: string) => Promise<string | null> } = {},
  deps: MacHostsDeps = defaultMacHostsDeps(),
): Promise<{ pick: MacCandidate | null; candidates: MacCandidate[]; unknown: string[]; views: HostLoadView[] }> {
  const rows = (await deps.hosts()).filter(([, h]) => !h.cloud_box);
  const tagged = await Promise.all(rows.map(async ([host]) => [host, await deps.tags(host)] as const));
  const macs = tagged.filter(([, t]) => t?.includes(MAC_TAG)).map(([h]) => h);
  const unknown = tagged.filter(([, t]) => t === null).map(([h]) => h);
  if (!macs.length) return { pick: null, candidates: [], unknown, views: [] };
  const views = await deps.loads(macs);
  const viewOf = (h: string) => views.find((v) => v.host === h);
  const order = [...macs].sort((a, b) => {
    const va = viewOf(a), vb = viewOf(b);
    return Number(!va?.known) - Number(!vb?.known) || Number(!!va?.busy) - Number(!!vb?.busy) || (vb?.score ?? 0) - (va?.score ?? 0) || a.localeCompare(b);
  });
  const candidates: MacCandidate[] = [];
  let pick: MacCandidate | null = null;
  for (const host of order) {
    const v = viewOf(host);
    let why: string | null = null;
    if (!v?.known) why = `${NOT_CONNECTED}${v?.error ? ` (${v.error})` : ''}`;
    else if (await deps.weight(host) <= 0) why = 'placement never picks it (its placement weight is 0)';
    // The caller's checks run only until one Mac passes them.
    else if (!pick && opts.eligible) why = await opts.eligible(host).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    const c = { host, label: v?.label ?? host, why };
    candidates.push(c);
    if (!why && !pick) pick = c;
  }
  if (!pick) log.session.info('mac tools: no Mac can take the work', { candidates, unknown });
  return { pick, candidates, unknown, views };
}

/**
 * Placement's decision for work that needs a Mac's tools on a server that is no Mac: moved to the
 * Mac that can take it (the session sets its folder up there when it has no checkout: `forFiles`),
 * or a NoMacHostError that names every Mac and why it cannot.
 */
export async function macToolsDecision(
  from: string, why: string, eligible?: (host: string) => Promise<string | null>, deps?: MacHostsDeps,
): Promise<{ host: string; moved: true; from: string; reason: string; hosts: HostLoadView[]; forFiles: true }> {
  const { pick, candidates, unknown, views } = await macHostsFor({ ...(eligible ? { eligible } : {}) }, deps);
  if (!pick) throw new NoMacHostError(noMacSentence(why, candidates, unknown), candidates);
  const reason = `it needs a Mac's tools (${why}), and ${thisMachine()} is not a Mac; ${pick.label} is a Mac`;
  log.session.info('mac tools: the work goes to a Mac', { from, to: pick.host, why });
  return { host: pick.host, moved: true, from, reason, hosts: views, forFiles: true };
}
