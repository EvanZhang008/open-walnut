/**
 * Work that needs a Mac's tools (Xcode, simulators, Keychain, the user's screen) runs on a Mac. While a
 * Mac led, the server's own machine was one, so such work stayed on it. After a leader switch to a
 * box that is no Mac (docs/reference/leader-switch.md) it goes to a Mac host Walnut reaches (the old
 * leader, through its door or its daemon link), or it waits for one in the start queue (an automatic
 * start or a routine run, while a Mac it knows is out of reach: capable-host-wait.ts, one clock for
 * both), or it does not start, and says which Macs Walnut knows and why none can take it now. A
 * resume Walnut would make by itself waits the same way (sessions/mac-resume-hold.ts). It never runs
 * on the box that is no Mac by Walnut's own choice. What needs a Mac is read from records
 * (macToolsNeed: a tag, an iOS or Xcode folder, a declared capability), never from a brief's words.
 * A host or a folder a person named, or a `host:local` tag, keeps the work there, with one plain
 * sentence saying it is no Mac (macLackSentence). On a Mac leader such work stays on its Mac.
 *
 * Which hosts are Macs: what Walnut already records of each (the platform its daemon reported, kept
 * in the host's profile, or the `macos` tag the person declared: hosts/capability-reader.ts), never
 * a guess from its name. Every caller that decides where Mac-tools work runs asks macToolsMustLeave
 * (tests/core/hosts/mac-tools-place-ratchet.test.ts lists them, and every way a start skips
 * placement).
 */
import { log } from '../../logging/index.js';
import { isOwnMachineHost, ownPlatform, thisMachine } from '../own-machine.js';
import type { HostLoadView } from './host-loads.js';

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
  /** As a start's refusal carries it (task-start.ts QuickStartError): the start queue reads it the same way. */
  readonly body = { code: 'no_capable_host' };
  /** The Macs that could take it once they are back (out of reach now), by name. */
  readonly outOfReach: string[];
  /** `why`: why it needs a Mac (macToolsNeed), for a wait's status (Task.start_queue `mac_why`). */
  constructor(message: string, readonly candidates: MacCandidate[], readonly unknown: string[] = [], readonly why?: string) {
    super(message);
    this.name = 'NoMacHostError';
    this.outOfReach = outOfReachOf(candidates);
  }
}

const NOT_CONNECTED = 'not connected now';

/** The Macs that could take the work once they are back: the ones not connected now, by host. */
export function outOfReachOf(candidates: readonly MacCandidate[]): string[] {
  return candidates.filter((c) => c.why?.startsWith(NOT_CONNECTED)).map((c) => c.host);
}

/** The first sentence of every such refusal: what the work needs, and that this machine is no Mac. */
export function macToolsHead(why: string): string {
  return `it needs a Mac's tools (${why}), and ${thisMachine()}, where Walnut runs now, is not a Mac.`;
}

/**
 * Why Mac-tools work did not start, as a clause after "Task <id> did not start: " or "Not started: ":
 * what it needs, that this machine is no Mac, and each Mac Walnut knows with why it cannot take it.
 * `why`: macToolsNeed's words ("it is tagged mac-only"); `unknown`: hosts with no system on record.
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
      return pickableHosts(config.hosts ?? {}, config.net, config) as Array<[string, { cloud_box?: unknown; label?: unknown }]>;
    },
    tags: async (host) => {
      const { readHostCapabilities } = await import('./capability-reader.js');
      const c = await readHostCapabilities(host).catch(() => null);
      // A host whose daemon never said its system, and that the person tagged no system for, is not known.
      return !c || (c.unknown.includes('system') && !c.os && !c.tags.some((t) => t === MAC_TAG || t === 'linux' || t === 'windows')) ? null : c.tags;
    },
    loads: async (hosts) => (await import('./host-loads.js')).hostLoads({ hosts }),
    weight: async (host) => {
      const [{ getConfig }, { placementWeight }] = await Promise.all([import('../config-manager.js'), import('./host-loads.js')]);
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
  if (!pick) throw new NoMacHostError(noMacSentence(why, candidates, unknown), candidates, unknown, why);
  const reason = `it needs a Mac's tools (${why}), and ${thisMachine()} is not a Mac; ${pick.label} is a Mac`;
  log.session.info('mac tools: the work goes to a Mac', { from, to: pick.host, why });
  return { host: pick.host, moved: true, from, reason, hosts: views, forFiles: true };
}

/**
 * The tags put on a task to say where it runs. `mac-only` and `host:mac`: it needs a Mac.
 * `host:local`: it stays on the machine Walnut runs on; where that is a Mac both read the same, and
 * where it is not the work stays there all the same, saying what it lacks (macToolsNeed `stays`).
 * A plain word is stored as a label (tag-model.ts): `mac-only` reads `label:mac-only` on a task.
 * Documented in docs/reference/leader-switch.md ("Work that needs a Mac's tools").
 */
const MAC_PIN_TAG = /^((?:label:)?mac-only|host:mac)$/i;
const HERE_PIN_TAG = /^host:local$/i;
const IOS_FOLDER = /(^|\/)(ios-native|[^/]+\.xcodeproj|[^/]+\.xcworkspace)(\/|$)/;

/**
 * Why work needs a Mac's tools, in words for a sentence ("it is tagged mac-only"). `stays`: a
 * `host:local` tag keeps it on the machine Walnut runs on.
 */
export interface MacToolsNeed { why: string; stays?: true }

/** Why a `host:local` task stays where it is, in a clause for macLackSentence. */
export const HERE_TAG_WORDS = 'that tag keeps it on the machine Walnut runs on';

/**
 * Whether the work needs a Mac's tools, from what is recorded about it: its tags, the iOS or Xcode
 * folder it runs in, the capability tags its routine declares (`placement.capabilities`). Never from
 * the words of its title or brief: a brief names Xcode, an iPhone or "this Mac" for many reasons, in
 * any language, and none of them says where the work runs. Whoever writes the brief says that with
 * the start's host (an alias, or "@macos", "@ios") or a tag.
 */
export function macToolsNeed(cwd: string | undefined, tags: readonly string[] = [], capabilities: readonly string[] = []): MacToolsNeed | null {
  const tag = tags.find((t) => MAC_PIN_TAG.test(t));
  if (tag) return { why: `it is tagged ${tag.replace(/^label:/, '')}` };
  const here = tags.find((t) => HERE_PIN_TAG.test(t));
  if (here) return { why: `it is tagged ${here}`, stays: true };
  if (cwd && IOS_FOLDER.test(cwd)) return { why: `its folder ${cwd} is iOS or Xcode work` };
  return capabilities.includes(MAC_TAG) ? { why: `its placement asks for ${MAC_TAG}` } : null;
}

/**
 * The one plain sentence for Mac-tools work that runs on `where`, which is no Mac: why it would want
 * one, why it kept its host, and what it may lack.
 */
export function macLackSentence(why: string, where: string, because: string): string {
  return `Walnut runs this on ${where}, which is not a Mac, though ${why} (${because}): a Mac's tools (Xcode, simulators, the Keychain) are not there.`;
}
