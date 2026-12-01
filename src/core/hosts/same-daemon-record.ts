/**
 * Host aliases a daemon confirmed are one daemon, kept in each alias's host profile
 * (`sameDaemon`), so a server that just started still pushes one set for all of them
 * (daemon-connection.ts sameDaemonHosts). The daemon keeps ONE trigger set per Walnut:
 * without this, the first link back after a restart pushed its own alias's set alone, and the
 * other alias's triggers stayed disarmed for as long as its link stayed down.
 *
 * A pair is written only from the daemon's own word (both links' hellos named one process),
 * never from a hostname or an address. Each side is recorded with what a dial of its alias
 * reaches (linkIdentityOf: the network key, or the user, host and port ssh resolves); one that
 * now resolves anywhere else, cannot be resolved, or has no row, voids the pair. A pair whose two
 * aliases are both up on different daemon processes is dropped (forgetSameDaemon).
 *
 * A daemon whose hello carries this machine's stable id (`machineId`, machine-id-core.ts) needs no
 * pair: each alias's profile keeps the id its last hello gave (`machine`, rememberMachineId), with
 * what the row connected to then, and aliases with one id are one machine (sameMachineAliases),
 * whether or not their links were ever up together. A pair is still how an older daemon, whose
 * hello has no id, joins its aliases.
 */
import { readHostProfile, updateHostProfile } from './host-profile.js';
import type { SshTarget } from '../../providers/session-io.js';
import type { Config } from '../types.js';
import { isMachineId } from '../../providers/machine-id-core.js';

type HostRow = { hostname?: unknown; user?: unknown; port?: unknown; transport?: unknown; endpoint?: unknown } | undefined;

type SshResolver = (name: string) => Promise<{ hostname: string; port: number; user: string } | null>;

/** `ssh -G`, as a dial of that name resolves it (~/.ssh/config applied); never the real ~/.ssh under a test runner. */
const realResolver: SshResolver = async (name) => {
  const { realSshReachAllowed } = await import('../../lib/real-ssh-guard.js');
  if (!realSshReachAllowed()) return null;
  return (await import('./ssh-resolve.js')).resolveSshName(name);
};
let resolveSsh: SshResolver = realResolver;

/** Tests: stand in for `ssh -G` (null restores it). */
export function __setSshResolverForTest(fn: SshResolver | null): void {
  resolveSsh = fn ?? realResolver;
}

/**
 * What an alias's row connects to now, or null when that cannot be told (no row, a name ssh does
 * not resolve). A network row is its machine's key; an SSH row is the user, host and port a dial
 * of it uses, with ~/.ssh/config applied, so a HostName changed there voids a pair as a changed
 * row does.
 */
export async function linkIdentityOf(alias: string, row: HostRow): Promise<string | null> {
  if (alias === '__local__') return 'local';
  if (!row) return null;
  try {
    // Loaded when asked: a static import put link.ts into daemon-connection's own import graph, and
    // tests that mock daemon-connection then reached a real dial (list-dirs-incomplete, list-dirs-no-dial).
    const { linkTarget } = await import('./link.js');
    return await targetIdentityOf(alias, linkTarget(alias, { hosts: { [alias]: row } } as never));
  } catch { return null; }
}

/** The connection's actual target, resolved with the same rules as its config row. */
export async function targetIdentityOf(alias: string, target: SshTarget | null): Promise<string | null> {
  if (alias === '__local__') return 'local';
  if (!target) return null;
  // A door host: Walnut has no link to it, so no record of a shared daemon names it (and its placeholder is never resolved).
  if (target.via === 'door') return null;
  if (target.via === 'net') return target.endpoint ? `net:${target.endpoint.toLowerCase()}` : null;
  const resolved = await resolveSsh(target.sshAlias ?? target.hostname).catch(() => null);
  if (!resolved) return null;
  return JSON.stringify(['ssh', target.user || resolved.user, resolved.hostname.toLowerCase(), String(target.port || resolved.port)]);
}

/** The configured rows now; null when config.yaml could not be read (then nothing is joined from a record). */
async function rowsNow(): Promise<Record<string, HostRow> | null> {
  const { getConfig, isFallbackConfig } = await import('../config-manager.js');
  const config = await getConfig();
  if (isFallbackConfig(config)) return null;
  return (config.hosts ?? {}) as Record<string, HostRow>;
}

/** The row's current identity, also used to snapshot an explicitly routed direct connection. */
export async function configuredIdentityOf(host: string): Promise<string | null> {
  const rows = await rowsNow();
  return rows ? linkIdentityOf(host, rows[host]) : null;
}

/**
 * The aliases recorded as reaching `host`'s daemon whose rows, and `host`'s own, still connect where they did.
 * `config`: check against these rows instead of config.yaml's (a caller that already holds the config).
 */
export async function recordedSameDaemon(host: string, config?: Pick<Config, 'hosts'>): Promise<string[]> {
  // The profile first: most aliases have no pair, and resolving an SSH row runs `ssh -G`.
  const pairs = (await readHostProfile(host)).sameDaemon ?? {};
  if (!Object.keys(pairs).some((other) => other !== host)) return [];
  const rows = config ? ((config.hosts ?? {}) as Record<string, HostRow>) : await rowsNow();
  const mine = rows && await linkIdentityOf(host, rows[host]);
  if (!rows || !mine) return [];
  const out: string[] = [];
  for (const [other, pair] of Object.entries(pairs)) {
    if (other !== host && pair?.self === mine && pair.other === await linkIdentityOf(other, rows[other])) out.push(other);
  }
  return out;
}

/** Pairs this server wrote or read as written, so a push does not rewrite the profile each time. */
const written = new Set<string>();

/** Record that `others` reach the same daemon process as `host` (its hello and theirs said so), in both profiles. */
export async function rememberSameDaemon(host: string, others: readonly string[], dialled: ReadonlyMap<string, string | null>): Promise<void> {
  const rows = await rowsNow();
  const mine = rows && await linkIdentityOf(host, rows[host]);
  if (!rows || !mine || dialled.get(host) !== mine) return;
  let changed = false;
  /** The aliases confirmed here that a list of hosts can join (never this Mac's own key). */
  const paired: string[] = [];
  for (const other of others) {
    const theirs = await linkIdentityOf(other, rows[other]);
    if (!theirs || other === host || dialled.get(other) !== theirs) continue;
    if (other !== '__local__') paired.push(other);
    for (const [a, self, b, peer] of [[host, mine, other, theirs], [other, theirs, host, mine]] as const) {
      const key = JSON.stringify([a, self, b, peer]);
      if (written.has(key)) continue;
      const current = (await readHostProfile(a)).sameDaemon?.[b];
      if (current?.self !== self || current.other !== peer) {
        await updateHostProfile(a, (p) => { p.sameDaemon = { ...(p.sameDaemon ?? {}), [b]: { self, other: peer, at: new Date().toISOString() } }; });
        changed = true;
      }
      written.add(key);
    }
  }
  // Every list of hosts reads the pairs from a snapshot (daemon-twins.ts): a new pair joins the machine's names now.
  // A pair confirmed again that the snapshot lacks (a first read that failed) is read too; one it holds costs nothing.
  const lacking = host !== '__local__' && paired.length > 0 && !(await import('./daemon-twins.js')).daemonTwinsKnown(host, paired);
  if (changed || lacking) void refreshTwins();
}

/** Loaded when needed: daemon-twins.ts reads this module. */
function refreshTwins(): Promise<void> {
  return import('./daemon-twins.js').then((m) => m.refreshDaemonTwins()).catch(() => undefined);
}

/** The two are up on different daemon processes: the pair goes from both profiles. */
export async function forgetSameDaemon(host: string, other: string): Promise<void> {
  // Rare (two daemons where one was seen): the next confirmed pair is checked against the file again.
  written.clear();
  let forgot = false;
  for (const [a, b] of [[host, other], [other, host]]) {
    if (!(await readHostProfile(a)).sameDaemon?.[b]) continue;
    await updateHostProfile(a, (p) => {
      const { [b]: _gone, ...rest } = p.sameDaemon ?? {};
      p.sameDaemon = rest;
    });
    forgot = true;
  }
  if (forgot) void refreshTwins();
}

/** Tests: forget what this server wrote. */
export function _resetSameDaemonRecordForTest(): void {
  written.clear();
}

/** The machine ids this server recorded, as `alias|id|target`, so a hello again costs nothing. */
const machineWritten = new Set<string>();

/**
 * Record the machine id `host`'s hello gave, with what its link dialled (`dialled`, resolved here,
 * off the hello path; `target` names the dialled target cheaply, for the memo). Written only when
 * it changed; a change reads the twin snapshot again.
 */
export async function rememberMachineId(host: string, id: string, target: string, dialled: () => Promise<string | null>): Promise<void> {
  if (!isMachineId(id)) return;
  const memo = JSON.stringify([host, id, target]);
  if (machineWritten.has(memo)) return;
  const link = await dialled();
  if (!link) return;
  const current = (await readHostProfile(host)).machine;
  if (current?.id !== id || current.link !== link) {
    await updateHostProfile(host, (p) => { p.machine = { id, link, at: new Date().toISOString() }; });
    if (host !== '__local__') void refreshTwins();
  }
  machineWritten.add(memo);
}

/**
 * The aliases of one machine by the machine ids their hellos gave: each alias to the others with
 * its id, every one checked to still connect where it did when its id was recorded. This Mac's own
 * key is never in it. Profiles are read once; `ssh -G` runs only for ids two aliases share.
 */
export async function sameMachineAliases(config: Pick<Config, 'hosts'>): Promise<Map<string, string[]>> {
  // One machine, one host joins aliases only under the one-service experiment, until its real-host
  // evidence is in (A3b); off, the host list keeps today's pairs.
  const { inProcessDaemonWanted } = await import('../../providers/in-process-daemon.js');
  if (!(await inProcessDaemonWanted())) return new Map();
  const rows = (config.hosts ?? {}) as Record<string, HostRow>;
  const recorded = await Promise.all(Object.keys(rows).filter((a) => a !== '__local__').map(async (alias) => {
    const m = await readHostProfile(alias).then((p) => p.machine, () => undefined);
    return m && isMachineId(m.id) && typeof m.link === 'string' ? { alias, ...m } : null;
  }));
  const byId = new Map<string, Array<{ alias: string; link: string }>>();
  for (const r of recorded) if (r) byId.set(r.id, [...(byId.get(r.id) ?? []), { alias: r.alias, link: r.link }]);
  const out = new Map<string, string[]>();
  for (const members of byId.values()) {
    if (members.length < 2) continue;
    const still: string[] = [];
    for (const { alias, link } of members) if (await linkIdentityOf(alias, rows[alias]) === link) still.push(alias);
    if (still.length < 2) continue;
    for (const a of still) out.set(a, still.filter((b) => b !== a).sort());
  }
  return out;
}

/**
 * The aliases of `config`'s rows whose last hello gave machine id `id`, each still connecting where it did then: one
 * machine's rows by its own word (a leader switch reads its own machine's rows so, leader/switch/old-machine-rows.ts).
 */
export async function aliasesOfMachine(config: Pick<Config, 'hosts'>, id: string): Promise<string[]> {
  if (!isMachineId(id)) return [];
  const rows = (config.hosts ?? {}) as Record<string, HostRow>;
  const out: string[] = [];
  for (const alias of Object.keys(rows).filter((a) => a !== '__local__')) {
    const m = await readHostProfile(alias).then((p) => p.machine, () => undefined);
    if (m?.id === id && typeof m.link === 'string' && await linkIdentityOf(alias, rows[alias]) === m.link) out.push(alias);
  }
  return out.sort();
}

/** Tests: forget the machine ids this server wrote. */
export function _resetMachineIdRecordForTest(): void {
  machineWritten.clear();
}
