/**
 * Work that needs a Mac's tools (Xcode, simulators, Keychain, the user's screen) runs on a Mac. While a
 * Mac led, the server's own machine was one, so such work stayed on it. After a leader switch to a
 * box that is no Mac (docs/reference/leader-switch.md) it goes to a Mac host Walnut reaches (the old
 * leader, through its door or its daemon link), by how sure Walnut is that it needs one
 * (macToolsNeed):
 *   - strong (a `mac-only` or `host:mac` tag, an iOS or Xcode folder or project, a Mac-only command
 *     its launch names): to a Mac, or it waits for one in the start queue (an automatic start or a
 *     routine run, while a Mac it knows is out of reach: capable-host-wait.ts, one clock for both),
 *     or it does not start, and says which Macs Walnut knows and why none can take it now. A resume
 *     Walnut would make by itself waits the same way (sessions/mac-resume-hold.ts). It never runs on
 *     the box that is no Mac by Walnut's own choice;
 *   - words alone (a brief that mentions iOS or the Keychain): to a Mac that can take it now, else
 *     where placement puts it, with one plain sentence saying it is no Mac (macLackSentence).
 * A host or a folder a person named, or a `host:local` tag, keeps the work there, with that
 * sentence. On a Mac leader nothing here changes anything.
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

/** Words that say the work needs the Mac itself (or its user's screen): macOnlyReason, a Mac leader's pin. */
const MAC_ONLY = /\b(ios|ipados|iphone|ipad|xcode|xcodebuild|xcrun|simulators?|testflight|swiftui|app store connect|mac app|macos|wkwebview|webkit|safari|peekaboo|osascript|browser[- ]relay|keychain|launchctl|launchd|touch id|(?:on|this|the|my|his|her|their) mac|mac's|my screen|his screen|her screen|their screen|the user's screen|screen recording)\b/i;

/**
 * The Mac's own tools by name: work that needs them runs on a Mac whatever else it says. A place
 * the result is checked in ("the Mac app", "WKWebView", "Safari") is no tool the work runs: a web
 * or server change builds and tests on any host, and its WebKit check runs on the Mac from there
 * (2026-11-12: four web tasks whose briefs said "check it in the Mac app" stayed on a Mac at load
 * 150, their test runs held by its load watchdog).
 */
const MAC_TOOLS = /\b(ios|ipados|iphone|ipad|xcode|xcodebuild|xcrun|simulators?|testflight|swiftui|app store connect|macos|peekaboo|osascript|keychain|launchctl|launchd|touch id|browser[- ]relay|my screen|his screen|her screen|their screen|the user's screen|screen recording)\b/i;
const THIS_MAC = /\b(?:on this|on my|this) mac\b/i;

/**
 * Commands that exist only on macOS, and an Xcode project by its file: named in what a start or a
 * run is told to do (its launch), the work runs them. A word about iOS or the Keychain in a brief is
 * not: a web change's brief names the phone it is checked on (2026-11-29 review: such a brief was
 * refused on a Linux leader while the Mac slept).
 */
const MAC_COMMANDS = /\b(xcodebuild|xcrun|simctl|xcode-select|xctest|notarytool|altool|codesign|osascript|peekaboo)\b|[\w./-]+\.(?:xcodeproj|xcworkspace)\b/i;
/**
 * The tags a person puts on a task to say where it runs. `mac-only` and `host:mac`: it needs a Mac
 * (strong evidence on any leader). `host:local`: it stays on the machine Walnut runs on; on a Mac
 * leader that machine is a Mac, so both read the same there (needsMacTools, macOnlyReason, as
 * always); on a leader that is no Mac it stays there all the same, saying what it lacks (macToolsNeed
 * `stays`). Documented in docs/reference/leader-switch.md ("Work that needs a Mac's tools").
 */
const MAC_PIN_TAG = /^(mac-only|host:mac)$/i;
const HERE_PIN_TAG = /^host:local$/i;
const pinnedTag = (tags: readonly string[]) => tags.some((t) => MAC_PIN_TAG.test(t) || HERE_PIN_TAG.test(t));
const IOS_FOLDER = /(^|\/)(ios-native|[^/]+\.xcodeproj|[^/]+\.xcworkspace)(\/|$)/;

/**
 * Why work needs a Mac's tools, in words for a sentence ("it mentions \"xcodebuild\""), and how sure
 * that is. `stays`: a `host:local` tag keeps it on the machine Walnut runs on, which is no Mac.
 */
export interface MacToolsNeed { why: string; strong: boolean; stays?: true }

/** Why a `host:local` task stays where it is, in a clause for macLackSentence. */
export const HERE_TAG_WORDS = 'that tag keeps it on the machine Walnut runs on';

/**
 * Whether the work needs a Mac's tools: strong for a tag, an iOS or Xcode folder, or a Mac-only
 * command or Xcode project `launch` names (its title and the message it starts with; `text` when no
 * launch is given); words alone (MAC_TOOLS, "this Mac") anywhere in `text` are weak. Plain words
 * about the Mac ("it lands on the Mac", "WebKit") are in most briefs and say nothing about where the
 * work runs (task-launch-plan.ts).
 */
export function macToolsNeed(text: string, cwd: string | undefined, tags: readonly string[] = [], launch: string = text): MacToolsNeed | null {
  const tag = tags.find((t) => MAC_PIN_TAG.test(t));
  if (tag) return { why: `it is tagged ${tag}`, strong: true };
  const here = tags.find((t) => HERE_PIN_TAG.test(t));
  if (here) return { why: `it is tagged ${here}`, strong: false, stays: true };
  if (cwd && IOS_FOLDER.test(cwd)) return { why: `its folder ${cwd} is iOS or Xcode work`, strong: true };
  const cmd = MAC_COMMANDS.exec(launch);
  if (cmd) return { why: `it mentions "${cmd[0]}"`, strong: true };
  const m = MAC_TOOLS.exec(text) ?? THIS_MAC.exec(text);
  return m ? { why: `it mentions "${m[0]}"`, strong: false } : null;
}

/**
 * Whether the work needs this Mac's tools, as a Mac leader has always read it (a tag, an iOS or Xcode
 * folder, MAC_TOOLS or "this Mac" in the text): such work stays on its Mac. Kept apart from
 * macToolsNeed so a Mac leader's placement is exactly as before.
 */
export function needsMacTools(text: string, cwd: string | undefined, tags: readonly string[] = []): boolean {
  if (pinnedTag(tags)) return true;
  if (cwd && IOS_FOLDER.test(cwd)) return true;
  return MAC_TOOLS.test(text) || THIS_MAC.test(text);
}

/** Why a task's work must stay on the Mac, or null: wider than needsMacTools, for a placement that is not toolsOnly. */
export function macOnlyReason(text: string, cwd: string | undefined, tags: readonly string[] = []): string | null {
  if (pinnedTag(tags)) return 'it is tagged to stay on the Mac';
  if (cwd && IOS_FOLDER.test(cwd)) return `its folder ${cwd} is iOS or Xcode work`;
  const m = MAC_ONLY.exec(text);
  return m ? `it mentions "${m[0]}", which needs the Mac` : null;
}

/**
 * The one plain sentence for Mac-tools work that runs on `where`, which is no Mac: why it would want
 * one, why it is not on one (each Mac and why, or the reason it kept its host), and what it may lack.
 */
export function macLackSentence(why: string, where: string, because: string | { candidates: MacCandidate[]; unknown?: string[] }): string {
  const reason = typeof because === 'string' ? because
    : because.candidates.length
      ? `no Mac can take it now (${because.candidates.map((c) => `${c.label === c.host ? c.host : `${c.label} (${c.host})`}: ${c.why ?? 'it can take it'}`).join('; ')})`
      : 'no host Walnut knows is a Mac';
  return `Walnut runs this on ${where}, which is not a Mac, though ${why} (${reason}): a Mac's tools (Xcode, simulators, the Keychain) are not there.`;
}
