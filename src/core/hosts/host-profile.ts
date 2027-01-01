/**
 * What Walnut has learned about each execution host, so work moved there
 * starts with the right expectations: what kind of machine it is, what is
 * installed, where repositories live, which other hosts it can reach, and what
 * the work done there says it is for.
 *
 * Three layers, each with its own writer:
 *   probed   — the host's daemon measured it (host.facts); refreshed on use.
 *   observed — Walnut saw it happen (a repo cloned at a path, a direct copy
 *              that worked or failed).
 *   learned  — Walnut's own short description of the host, regenerated in the
 *              background from the sessions that ran there (host-learning.ts),
 *              the way each project's summary is. No session is asked to write it.
 * Nothing here is required: a host with no profile can still take a transfer,
 * and that transfer is what fills the profile in.
 *
 * Stored as ~/.open-walnut/hosts/<alias>.json, which git-sync carries to the
 * companion. Machine facts only; never credentials or proxy values.
 */
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';

export const HOST_PROFILES_DIR = path.join(WALNUT_HOME, 'hosts');
const MAX_REPO_PATHS = 100;
export const PROBE_MAX_AGE_MS = 7 * 24 * 3600_000;

export type HostKind = 'laptop' | 'public-cloud-vm' | 'private-cloud-vm' | 'dev-box' | 'unknown';

/** The daemon's host.facts reply (providers/host-facts-core.ts), as stored. */
export type HostFacts = import('../../providers/host-facts-core.js').HostFacts;

export interface HostProfile {
  host: string;
  kind: HostKind;
  kindReasons: string[];
  /** The user named the kind; probes no longer change it. */
  kindSetByUser?: boolean;
  userNote?: string;
  /** `machineId`: the id the probed daemon's hello gave (absent: probed before Walnut stamped it). */
  probed?: HostFacts & { machineId?: string };
  /**
   * What described the machine this alias stood for before (foreignProbe): a probe the alias's
   * machine now never took, with the kind it gave, kept instead of read (its home, OS and tools are
   * another machine's). For `__local__` also the note and the learned summary: a data dir moved to
   * another machine (a leader switch, a restore) describes the old one there.
   */
  formerMachine?: Pick<HostProfile, 'probed' | 'kind' | 'kindReasons' | 'kindSetByUser' | 'userNote' | 'learned'> & { at: string };
  /**
   * Capabilities the person declared for this machine while it led (`local_capabilities`) that no
   * host row took when the lead moved off it (leader/switch/machine-facts.ts): its card keeps them,
   * and they are `local_capabilities` again when it leads again.
   */
  declaredCapabilities?: string[];
  observed: {
    /** repo key (remote URL, else folder name) → path on this host. */
    repoPaths: Record<string, { path: string; at: string }>;
    /** other host alias → can this host copy files from it directly. */
    reaches: Record<string, { ok: boolean; at: string; error?: string }>;
  };
  /** Walnut's description of the host and how many sessions it was written from. */
  learned?: { summary: string; sessionCount: number; at: string };
  /**
   * When Walnut's link to the host first came up (recordHostConnected). With `probed`, the
   * record that the host connected before, in any earlier run of the server.
   */
  connectedAt?: string;
  /**
   * Other aliases a daemon confirmed reach the same daemon as this one, each with what both
   * rows connected to then (same-daemon-record.ts). One trigger set is pushed for all of them.
   */
  sameDaemon?: Record<string, { self: string; other: string; at: string }>;
  /**
   * The machine id this alias's daemon gave in its last hello (machine-id-core.ts), with what the
   * alias's row connected to then (same-daemon-record.ts). Aliases with one id are one machine.
   */
  machine?: { id: string; link: string; at: string };
  /**
   * Every name this one ever proved one machine with, and the addresses a marked machine's rows had: what a
   * mark of `shared_hosts` goes by once a row is gone (kept-names.ts). Never what two names are merged by.
   */
  oneMachine?: { names: string[]; at: string[] };
  /** The copies on this host that took tasks kept local, by kind (local-held.ts). */
  localHeld?: string[];
  updatedAt: string;
}

// Underscores too: this Mac is `__local__` and the cloud box `__cloudbox__`.
const SAFE_ALIAS = /^[A-Za-z0-9_.@-]{1,128}$/;

function profilePath(host: string): string {
  if (!SAFE_ALIAS.test(host)) throw Object.assign(new Error(`Invalid host alias: ${host}`), { status: 400, code: 'bad_host' });
  return path.join(HOST_PROFILES_DIR, `${host}.json`);
}

function emptyProfile(host: string): HostProfile {
  return { host, kind: 'unknown', kindReasons: [], observed: { repoPaths: {}, reaches: {} }, updatedAt: new Date().toISOString() };
}

const LOCAL = '__local__';

/** This machine's stable id (machine-id.ts, read once per process); null when it cannot be had. */
async function thisMachineId(): Promise<string | null> {
  const { readMachineId } = await import('../machine-id.js');
  return readMachineId().catch(() => null);
}

/**
 * Whether the profile's probe was taken on another machine than the one the alias stands for now:
 * `__local__` is the machine this server runs on, any other alias the machine its daemon's last
 * hello named (`machine`). A probe with no stamp (taken before Walnut stamped one) is another
 * machine's on `__local__` when its OS is not this one's: a data dir a leader switch or a restore
 * carried from the Mac to a Linux box keeps `hosts/__local__.json`, and its macOS, iOS and home
 * must not become the Linux box's.
 */
export async function foreignProbe(profile: HostProfile, host: string): Promise<boolean> {
  const p = profile.probed;
  if (!p) return false;
  const now = host === LOCAL ? await thisMachineId() : profile.machine?.id ?? null;
  if (p.machineId && now && p.machineId !== now) {
    // A new id on the same system under the same name is this machine with a fresh home (a
    // container's leader restarted), not another machine: its person's note stays where it is.
    if (host !== LOCAL || p.os?.platform !== process.platform || !p.fqdn) return true;
    const short = (n: string) => n.toLowerCase().split('.')[0];
    return short(p.fqdn) !== short(os.hostname());
  }
  if (p.machineId && now) return false;
  return host === LOCAL && !p.machineId && !!p.os?.platform && p.os.platform !== process.platform;
}

/** The profile with another machine's description moved into `formerMachine` (foreignProbe). */
async function withoutForeignProbe(profile: HostProfile, host: string): Promise<HostProfile> {
  if (!(await foreignProbe(profile, host))) return profile;
  const local = host === LOCAL;
  // A kind the person named for an alias still names the alias; on `__local__` it named the old machine.
  const keepKind = !local && profile.kindSetByUser;
  const { probed, userNote, learned, kindSetByUser, ...rest } = profile;
  const former: NonNullable<HostProfile['formerMachine']> = {
    probed, kind: profile.kind, kindReasons: profile.kindReasons, at: new Date().toISOString(),
    ...(kindSetByUser && !keepKind ? { kindSetByUser } : {}),
    // A note or summary moved by an earlier read stays: a second move must not drop the person's words.
    ...(local && (userNote ?? profile.formerMachine?.userNote) ? { userNote: userNote ?? profile.formerMachine?.userNote } : {}),
    ...(local && (learned ?? profile.formerMachine?.learned) ? { learned: learned ?? profile.formerMachine?.learned } : {}),
  };
  return {
    ...rest, formerMachine: former,
    ...(keepKind ? { kindSetByUser } : { kind: 'unknown' as const, kindReasons: [] }),
    ...(!local && userNote ? { userNote } : {}), ...(!local && learned ? { learned } : {}),
  };
}

export async function readHostProfile(host: string): Promise<HostProfile> {
  try {
    // `notes` is what sessions used to write (host_note_add, removed): dropped on read.
    const { notes: _dropped, ...raw } = JSON.parse(await fs.readFile(profilePath(host), 'utf8')) as Partial<HostProfile> & { notes?: unknown };
    const base = emptyProfile(host);
    return await withoutForeignProbe({
      ...base, ...raw, host,
      observed: { repoPaths: { ...(raw.observed?.repoPaths ?? {}) }, reaches: { ...(raw.observed?.reaches ?? {}) } },
      kindReasons: Array.isArray(raw.kindReasons) ? raw.kindReasons : [],
    }, host);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptyProfile(host);
    throw err;
  }
}

const chains = new Map<string, Promise<unknown>>();

/** Read-modify-write one host's profile, serialized per host, written atomically. */
export async function updateHostProfile(host: string, mutate: (p: HostProfile) => void): Promise<HostProfile> {
  const run = (chains.get(host) ?? Promise.resolve()).then(async () => {
    const profile = await readHostProfile(host);
    mutate(profile);
    profile.updatedAt = new Date().toISOString();
    await fs.mkdir(HOST_PROFILES_DIR, { recursive: true });
    const file = profilePath(host);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, file);
    return profile;
  });
  chains.set(host, run.catch(() => undefined));
  return run;
}

/** The machine is gone for good and nobody picks its alias again (a task's pod). */
export async function forgetHostProfile(host: string): Promise<void> {
  const run = (chains.get(host) ?? Promise.resolve()).then(() => fs.rm(profilePath(host), { force: true }));
  chains.set(host, run.catch(() => undefined));
  await run;
  chains.delete(host);
  connectedBefore.delete(host);
}

/** Name the kind of machine from what the probe saw. Generic signals only. */
export function classifyHost(facts: HostFacts): { kind: HostKind; reasons: string[] } {
  const reasons: string[] = [];
  const platform = facts.os?.platform;
  if (facts.cloud?.imds) {
    const where = [facts.cloud.provider, facts.cloud.instanceType, facts.cloud.region].filter(Boolean).join(' ');
    reasons.push(`cloud instance metadata answers${where ? ` (${where})` : ''}`);
    if (facts.cloud.hasPublicIpv4) {
      reasons.push('it has a public IPv4 address');
      return { kind: 'public-cloud-vm', reasons };
    }
    reasons.push('no public IPv4 address');
    if (facts.proxyEnv?.http || facts.proxyEnv?.https) reasons.push('traffic goes through a proxy');
    return { kind: 'private-cloud-vm', reasons };
  }
  if (platform === 'darwin' || platform === 'win32') {
    reasons.push(`${platform === 'darwin' ? 'macOS' : 'Windows'} without cloud metadata`);
    return { kind: 'laptop', reasons };
  }
  if (platform === 'linux') {
    const domain = facts.fqdn && facts.fqdn.includes('.') ? facts.fqdn.split('.').slice(1).join('.') : '';
    if (domain) reasons.push(`its name is in the ${domain} domain`);
    if (facts.proxyEnv?.http || facts.proxyEnv?.https) reasons.push('traffic goes through a proxy');
    if (facts.internet?.github === false) reasons.push('github.com is not reachable directly');
    if (domain || reasons.length > 0) return { kind: 'dev-box', reasons };
    reasons.push('Linux without cloud metadata');
    return { kind: 'unknown', reasons };
  }
  return { kind: 'unknown', reasons: ['not enough signals yet'] };
}

/**
 * A probe's reply, stamped with the id of the machine it was taken on (`machineId`: the probed
 * daemon's hello, which the caller that holds the link passes; on `__local__` always this machine's
 * own), so a probe that travels with the data dir to another machine is told apart
 * (foreignProbe). A probe of another alias with no id stays unstamped: read as that alias's.
 */
export async function recordProbedFacts(host: string, facts: HostFacts, machineId?: string | null): Promise<HostProfile> {
  // This machine's own id for its own probe, whatever the daemon said: a daemon run under another
  // HOME reads another id, and the person's note would read as another machine's.
  const stamp = host === LOCAL ? await thisMachineId() : machineId || null;
  return updateHostProfile(host, (p) => {
    p.probed = { ...facts, probedAt: facts.probedAt ?? new Date().toISOString(), ...(stamp ? { machineId: stamp } : {}) };
    if (!p.kindSetByUser) {
      const { kind, reasons } = classifyHost(facts);
      p.kind = kind;
      p.kindReasons = reasons;
    }
  });
}

/** Hosts this process knows connected before (recorded, or read so): asked once each. */
const connectedBefore = new Set<string>();

/**
 * The link to `host` came up (DaemonConnection's connected edge): recorded on its profile once,
 * so a later run of the server knows the host is established even before its link is up again.
 */
export async function recordHostConnected(host: string, at: Date = new Date()): Promise<void> {
  if (connectedBefore.has(host)) return;
  connectedBefore.add(host);
  try {
    const profile = await readHostProfile(host);
    if (profile.connectedAt || profile.probed) return;
    await updateHostProfile(host, (p) => { p.connectedAt ??= at.toISOString(); });
  } catch {
    // Not recorded: the next link-up tries again.
    connectedBefore.delete(host);
  }
}

/**
 * Did Walnut's link to `host` come up before, in this run or an earlier one: its profile records
 * a connect or a probe of its daemon, or (a host used before connects were recorded) a session
 * ran there. A record that cannot be read says yes (an established host must not read as new);
 * only a host with none of these is new.
 */
export async function hostConnectedBefore(host: string): Promise<boolean> {
  if (connectedBefore.has(host)) return true;
  try {
    const profile = await readHostProfile(host);
    let yes = !!(profile.connectedAt || profile.probed);
    if (!yes) {
      const { sessionStoreView } = await import('../session-tracker.js');
      yes = (await sessionStoreView()).some((s) => s.host === host);
    }
    if (yes) connectedBefore.add(host);
    return yes;
  } catch {
    return true;
  }
}

/** Test hook: a server restart forgets what it read. */
export function __resetHostConnectedForTests(): void {
  connectedBefore.clear();
}

export function probeIsStale(profile: HostProfile, now = Date.now()): boolean {
  const at = Date.parse(profile.probed?.probedAt ?? '');
  return !Number.isFinite(at) || now - at > PROBE_MAX_AGE_MS;
}

/** A stable key for a repository: its first remote URL without credentials, else its folder name. */
export function repoKey(remoteUrl: string | undefined, folder: string): string {
  if (remoteUrl) {
    return remoteUrl.trim().replace(/\/\/[^@/]+@/, '//').replace(/\.git$/, '').toLowerCase();
  }
  return `dir:${folder}`;
}

export async function recordRepoPath(host: string, key: string, repoPath: string): Promise<void> {
  await updateHostProfile(host, (p) => {
    p.observed.repoPaths[key] = { path: repoPath, at: new Date().toISOString() };
    const keys = Object.keys(p.observed.repoPaths);
    if (keys.length > MAX_REPO_PATHS) {
      keys.sort((a, b) => p.observed.repoPaths[a].at.localeCompare(p.observed.repoPaths[b].at));
      for (const k of keys.slice(0, keys.length - MAX_REPO_PATHS)) delete p.observed.repoPaths[k];
    }
  });
}

export async function recordReach(host: string, fromHost: string, ok: boolean, error?: string): Promise<void> {
  await updateHostProfile(host, (p) => {
    p.observed.reaches[fromHost] = { ok, at: new Date().toISOString(), ...(error ? { error: error.slice(0, 300) } : {}) };
  });
}

const GIB = 1024 ** 3;

/** A few lines describing the host, for Walnut's own readers (host_profile_get, the profile route). */
export function hostProfileSummary(profile: HostProfile, label: string): string {
  const lines: string[] = [];
  const f = profile.probed;
  const kindText: Record<HostKind, string> = {
    'laptop': 'a personal computer',
    'public-cloud-vm': 'a cloud VM with a public address',
    'private-cloud-vm': 'a cloud VM on a private network',
    'dev-box': 'a managed development machine',
    'unknown': 'a machine Walnut has not classified yet',
  };
  lines.push(`Host "${label}" is ${kindText[profile.kind]}${profile.kindReasons.length ? ` (${profile.kindReasons.join('; ')})` : ''}.`);
  if (profile.userNote) lines.push(`The user says: ${profile.userNote}`);
  if (profile.learned?.summary) lines.push(`What it is used for: ${profile.learned.summary}`);
  if (f) {
    const os = f.os?.prettyName || [f.os?.platform, f.os?.release].filter(Boolean).join(' ');
    const size = [f.cpus ? `${f.cpus} CPUs` : '', f.memBytes ? `${Math.round(f.memBytes / GIB)} GB RAM` : '',
      f.diskFreeBytes ? `${Math.round(f.diskFreeBytes / GIB)} GB free disk` : ''].filter(Boolean).join(', ');
    lines.push(`System: ${[os, f.arch].filter(Boolean).join(' ')}${size ? `, ${size}` : ''}. Home: ${f.home ?? 'unknown'}.`);
    const tools = Object.entries(f.tools ?? {});
    const have = tools.filter(([, v]) => v).map(([k, v]) => `${k} ${String(v).replace(/^[^0-9]*/, '').split(/\s/)[0] || ''}`.trim());
    const missing = tools.filter(([, v]) => !v).map(([k]) => k);
    if (have.length) lines.push(`Installed: ${have.join(', ')}.`);
    if (missing.length) lines.push(`Not found on PATH: ${missing.join(', ')}.`);
    if (f.proxyEnv?.http || f.proxyEnv?.https) lines.push('A proxy is configured in the environment.');
    if (f.internet?.github === false) lines.push('github.com did not answer directly from this host.');
    if (f.uptimeSec && f.uptimeSec > 3 * 86400) lines.push(`It has been up for ${Math.floor(f.uptimeSec / 86400)} days (likely always on).`);
  } else {
    lines.push('Not probed yet.');
  }
  const repos = Object.entries(profile.observed.repoPaths).slice(-8).map(([k, v]) => `${k.replace(/^dir:/, '')} at ${v.path}`);
  if (repos.length) lines.push(`Known repositories: ${repos.join('; ')}.`);
  return lines.join('\n');
}
