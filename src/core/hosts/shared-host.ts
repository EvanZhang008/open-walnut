/**
 * Whether other people use a machine too (config `shared_hosts`, Settings > Remote Hosts > This host).
 *
 * A task kept local (`Task.sync_hold`) stays out of outside services. The user's own machines hold it
 * like any task; a machine somebody else works on too is where its text could be read by them, so a
 * session moves it there only on the user's words (transfer/private-consent.ts, `sharedHow`).
 *
 * One machine has several names (an SSH alias, its host network name): marked under one, it is shared
 * under all of them, by what their links proved and by what their rows say. `hostIsShared` is for what is
 * copied to a host without anyone asking: a pod and a host no row names count there too, and every host
 * while the settings cannot be read, since a copy cannot be taken back. A move asks only for `marked`.
 *
 * While the marked machine has a row, the mark is that row's: its names and its address as they are now, nothing
 * else's. A mark outlives its row: once there is none, what was known of the machine's names and addresses counts
 * (kept-names.ts), so the name that stays is shared too. `sharedHostsShown` is the setting as it counts, by the rows
 * there are: what the settings page shows and the companion is told, which know nothing of the links.
 */
import type { Config } from '../types.js';
import { isPodRow } from '../pods/rows.js';
import { isTestPod } from '../../pods/protocol.js';
import { normalizeHostKey } from '../host-key.js';
import { CLOUD_BOX_HOST_ALIAS } from './cloud-box-host.js';
import { forgetKeptNames, keptNamesOf, keptNamesVersion, placesOf, rememberOneMachine, rememberPlaces, type KeptNames } from './kept-names.js';
import { marksOf } from './shared-marks.js';
import { isFollower } from '../server-role.js';

export type SharedHow = 'marked' | 'pod' | 'unknown';

type SharedConfig = Pick<Config, 'shared_hosts' | 'hosts'>;
type Rows = Config['hosts'];

/** Whether two names are one machine as things are now. */
type SameMachine = (a: string, b: string) => boolean;
const apart: SameMachine = (a, b) => a === b;

/** What the rows alone say: one address and port, or one that is the other's address. No link has to have been up. */
function oneByRows(hosts: NonNullable<Rows>, a: string, b: string): boolean {
  if (a === b) return true;
  const [x, y] = [a, b].map((name) => (Object.hasOwn(hosts, name) ? hosts[name] : undefined));
  const places = placesOf(y);
  return placesOf(x).some((at) => places.includes(at)) || leadsTo(x, b, y) || leadsTo(y, a, x);
}

/** `row` connects to `name` itself, whose own row (when it has one) is at the same port. */
function leadsTo(row: NonNullable<Rows>[string] | undefined, name: string, other: NonNullable<Rows>[string] | undefined): boolean {
  if (typeof row?.hostname !== 'string' || row.hostname.trim().toLowerCase() !== name.toLowerCase()) return false;
  return !row.port || !other || String(row.port) === String(other.port || 22);
}

/** `name` and every row of its machine as it is now: by the rows and by `same`, one leading to the next. */
function machineNow(hosts: NonNullable<Rows>, name: string, same: SameMachine): Set<string> {
  const out = new Set([name]);
  // The set grows as it is walked.
  for (const at of out) for (const other of Object.keys(hosts)) if (!out.has(other) && (oneByRows(hosts, at, other) || same(at, other))) out.add(other);
  return out;
}

type Kept = ReadonlyMap<string, KeptNames>;
const NOTHING_KEPT: Kept = new Map();

/** Every name the mark counts for. What was kept is read only for a name with no row: with one, the row says what the machine is. */
function namesOfMark(hosts: NonNullable<Rows>, mark: string, same: SameMachine, kept: Kept): Set<string> {
  const out = new Set([mark]);
  const gone = new Set(Object.hasOwn(hosts, mark) ? [] : [mark]);
  const add = (name: string): void => {
    for (const one of machineNow(hosts, name, same)) out.add(one);
    if (!Object.hasOwn(hosts, name)) gone.add(name);
  };
  add(mark);
  for (const name of gone) {
    const was = kept.get(name);
    if (!was) continue;
    for (const other of was.names) add(other);
    if (was.at.length) for (const [other, row] of Object.entries(hosts)) if (placesOf(row).some((at) => was.at.includes(at))) add(other);
  }
  return out;
}

const marksIn = (config: SharedConfig): string[] => Object.keys(marksOf(config.shared_hosts, config.hosts) ?? {});

/** Every name the marks count for. */
function markedNames(config: SharedConfig, same: SameMachine, kept = NOTHING_KEPT): ReadonlySet<string> {
  return new Set(marksIn(config).flatMap((mark) => [...namesOfMark(config.hosts ?? {}, mark, same, kept)]));
}

/**
 * Why `host` counts as shared, or null for a machine of the user's own. `same`: whether two names are one machine,
 * by what a link proved. `marked`: markedNames of `config`, when the caller has it. Pure.
 */
export function sharedIn(
  config: SharedConfig, host: string | null | undefined, same: SameMachine = apart, marked: ReadonlySet<string> = markedNames(config, same),
): SharedHow | null {
  const key = normalizeHostKey(host);
  if (key === '__local__') return null;
  const hosts = config.hosts ?? {};
  const row = Object.hasOwn(hosts, key) ? hosts[key] : undefined;
  if (marked.has(key)) return 'marked';
  // `marked` may be a minute old (markedNow): what a link proved since counts at once.
  if (marked.size && ([...marked].some((name) => same(key, name)) || [...machineNow(hosts, key, same)].some((name) => marked.has(name)))) return 'marked';
  if (isPodRow(row) || isTestPod(key)) return 'pod';
  return row || key === CLOUD_BOX_HOST_ALIAS ? null : 'unknown';
}

/**
 * Whether two names are one machine, by the settings and the links as they are now. A follower is told the setting as
 * it counts on the primary, each row by name: its own links say nothing more, so every machine gives one answer.
 */
async function sameNow(config: Config): Promise<SameMachine> {
  if (isFollower()) return apart;
  const [{ joinedTwins }, { daemonTwinGroups }, { sameMachineReader }] = await Promise.all([import('./joined-twins.js'), import('./daemon-twins.js'), import('../session-channel/revoked-hosts.js')]);
  const rows = config.hosts ?? {};
  const main = new Map(joinedTwins(rows, config.net).map((t) => [t.alias, t.joined]));
  const one = (name: string): string => main.get(name) ?? name;
  // The pairs as recorded, also of a machine none of whose names can be used now (joinedTwins leaves those out).
  const groups = daemonTwinGroups(rows);
  const sameMachine = sameMachineReader();
  return (a, b) => one(a) === one(b) || groups.some((g) => g.includes(a) && g.includes(b)) || sameMachine(a, b);
}

/** The names the marks of a config count for, with what was kept of those that have no row. */
interface Marked { names: ReadonlySet<string>; kept: Kept }
const markedMemo = new WeakMap<object, { version: number; until: number; marked: Promise<Marked> }>();
/** What a link proves shows in no settings file: the names are read again this long after. */
const MARKED_FOR_MS = 60_000;

/**
 * `markedNames` with what was kept, and what this config says of a marked machine kept for the day its row is
 * gone. Once per config and change of what is kept: every copy round asks for every host. A follower is told the
 * setting as it counts (sharedHostsShown) and keeps nothing itself.
 */
function markedNow(config: SharedConfig, same: SameMachine): Promise<Marked> {
  const was = markedMemo.get(config);
  if (was && was.version === keptNamesVersion() && Date.now() < was.until) return was.marked;
  const marked = readMarked(config, same);
  markedMemo.set(config, { version: keptNamesVersion(), until: Date.now() + MARKED_FOR_MS, marked });
  return marked;
}

async function readMarked(config: SharedConfig, same: SameMachine): Promise<Marked> {
  const marks = marksIn(config);
  if (!marks.length || isFollower()) return { names: markedNames(config, same), kept: NOTHING_KEPT };
  const hosts = config.hosts ?? {};
  const kept = new Map<string, KeptNames>();
  // A name with no row may lead to another: read until they lead to no further one.
  for (;;) {
    const unread = [...markedNames(config, same, kept)].filter((name) => !Object.hasOwn(hosts, name) && !kept.has(name));
    if (!unread.length) break;
    for (const name of unread) kept.set(name, await keptNamesOf(name));
  }
  const names = new Set<string>();
  for (const mark of marks) for (const name of namesOfMark(hosts, mark, same, kept)) {
    names.add(name);
    if (Object.hasOwn(hosts, name)) await rememberPlaces(name, placesOf(hosts[name]));
    // The day the marked row is gone, this name carries its mark, wherever its own row goes.
    if (name !== mark) await rememberOneMachine([mark, name]);
  }
  return { names, kept };
}

/** `sharedIn`, by the settings and the links as they are now. */
export async function sharedHow(host: string | null | undefined): Promise<SharedHow | null> {
  const config = await (await import('../config-manager.js')).getConfig({ view: true });
  const same = await sameNow(config);
  return sharedIn(config, host, same, (await markedNow(config, same)).names);
}

/**
 * `shared_hosts` as it counts, by name: every row a mark reaches by any way known here, and each mark that reaches
 * no machine as it is written, so its reader can say so. Undefined while the setting is not there.
 */
export async function sharedHostsShown(config: Config): Promise<Config['shared_hosts']> {
  const marks = marksOf(config.shared_hosts, config.hosts);
  if (!marks || !Object.keys(marks).length) return marks;
  const same = await sameNow(config);
  const { names, kept } = await markedNow(config, same);
  const hosts = config.hosts ?? {};
  const shown = new Set(Object.keys(hosts).filter((name) => sharedIn(config, name, same, names) === 'marked'));
  for (const mark of Object.keys(marks)) if (mark === CLOUD_BOX_HOST_ALIAS || ![...namesOfMark(hosts, mark, same, kept)].some((name) => shown.has(name))) shown.add(mark);
  return Object.fromEntries([...shown].sort().map((name) => [name, true]));
}

/** `sharedHostsShown` of the settings as they are. */
export async function sharedHostsNow(): Promise<Config['shared_hosts']> {
  return sharedHostsShown(await (await import('../config-manager.js')).getConfig({ view: true }));
}

/** Waits for which names are one machine: what is told to another machine before it would leave a name out. Throws when it does not come. */
export async function namesOfMachinesRead(): Promise<void> {
  const { daemonTwinsRead, daemonTwinsReadyWithin } = await import('./daemon-twins.js');
  await daemonTwinsReadyWithin();
  if (!daemonTwinsRead()) throw new Error('which names are one machine is not known yet');
}

interface Doc { hosts?: unknown; shared_hosts?: unknown }

/**
 * What a write of the settings does to the marks, asked before the write and applied in it (`doc`: as it is
 * written, `before`: its rows until then).
 *  - `carry`: a marked row that goes leaves its mark to the machine's other names.
 *  - `unmark`: these machines are the user's own again, under every name they have now. A mark of a row that is gone
 *    may count for other machines too (an address it once had): each of those keeps one of its own. `done`
 *    afterwards: what was kept of the unmarked machines goes, and what others kept of them.
 */
export async function marksWriter(): Promise<{ carry(doc: Doc, before: Rows): void; unmark(marks: Record<string, boolean>, hosts: readonly string[]): Record<string, boolean>; done(hosts: readonly string[]): Promise<void> }> {
  const config = await (await import('../config-manager.js')).getConfig({ view: true });
  const same = await sameNow(config);
  const marks = marksIn(config);
  const kept = marks.length ? (await markedNow(config, same)).kept : NOTHING_KEPT;
  const rows = config.hosts ?? {};
  const ownOf = (hosts: readonly string[]): Set<string> => new Set(hosts.flatMap((host) => [...machineNow(rows, host, same)]));
  const reaching = (mark: string, own: ReadonlySet<string>): Set<string> | null => {
    const names = namesOfMark(rows, mark, same, kept);
    return [...names].some((name) => own.has(name)) ? names : null;
  };
  return {
    carry: (doc, before) => {
      // A setting that names no machine marks them all, those to come too: nothing to carry.
      if (!before || !doc.shared_hosts || typeof doc.shared_hosts !== 'object') return;
      const hosts = (doc.hosts && typeof doc.hosts === 'object' ? doc.hosts : {}) as NonNullable<Rows>;
      const stored = marksOf(doc.shared_hosts, { ...before, ...hosts }) ?? {};
      const gone = Object.keys(stored).filter((mark) => Object.hasOwn(before, mark) && !Object.hasOwn(hosts, mark));
      if (!gone.length) return;
      for (const mark of gone) {
        // What its machine was until this write, and what it is with the rows as they are written.
        const names = new Set([before, { ...before, ...hosts }].flatMap((all) => [...machineNow(all, mark, same)]));
        const others = [...names].filter((name) => Object.hasOwn(hosts, name));
        if (!others.length) continue;
        delete stored[mark];
        for (const name of others) stored[name] = true;
      }
      doc.shared_hosts = stored;
    },
    unmark: (stored, hosts) => {
      const own = ownOf(hosts);
      const out: Record<string, boolean> = {};
      for (const [mark, on] of Object.entries(stored)) {
        const names = reaching(mark, own);
        if (!names) out[mark] = on;
        else for (const name of names) if (Object.hasOwn(rows, name) && !own.has(name)) out[name] = true;
      }
      return out;
    },
    done: async (hosts) => {
      const own = ownOf(hosts);
      const beside = marks.flatMap((mark) => [...reaching(mark, own) ?? []]);
      await forgetKeptNames([...own], [...own].flatMap((name) => placesOf(Object.hasOwn(rows, name) ? rows[name] : undefined)), beside);
    },
  };
}

interface Known { config: SharedConfig; same: SameMachine; marked: ReadonlySet<string> }

/**
 * What a copy is judged by, or null while it is not known who uses a machine: the settings cannot be
 * read or are not here yet, or a machine is marked and which names are one machine was not read yet.
 */
async function known(): Promise<Known | null> {
  const { getConfig, readsHostSettings } = await import('../config-manager.js');
  const config = await getConfig({ view: true });
  if (!readsHostSettings(config)) return null;
  if (marksIn(config).length) {
    const { daemonTwinsRead, daemonTwinsReadyWithin } = await import('./daemon-twins.js');
    await daemonTwinsReadyWithin();
    if (!daemonTwinsRead()) return null;
  }
  const same = await sameNow(config);
  return { config, same, marked: (await markedNow(config, same)).names };
}

/** Not known counts as shared: a copy cannot be taken back. This machine is the user's own whatever can be read. */
function sharedForCopies(now: Known | null, host: string | null | undefined): boolean {
  if (!now) return normalizeHostKey(host) !== '__local__';
  return sharedIn(now.config, host, now.same, now.marked) !== null;
}

/** Whether what is kept local stays off `host`'s copies: marked, a pod, a host no row names, or settings nobody could read. */
export async function hostIsShared(host: string | null | undefined): Promise<boolean> {
  return sharedForCopies(await known(), host);
}

/** `hostIsShared` of every host the settings name, in one text: it changes when an answer does, or a host comes or goes. */
export async function sharedHostsMark(): Promise<string> {
  const now = await known();
  if (!now) return 'not known';
  const names = new Set([...Object.keys(now.config.hosts ?? {}), ...now.marked]);
  return JSON.stringify([...names].sort().map((name) => [name, sharedForCopies(now, name)]));
}
