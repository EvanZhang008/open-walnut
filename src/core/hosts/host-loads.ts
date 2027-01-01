/**
 * How busy each host is, for placement (hosts/placement.ts) and admission (sessions/host-admission.ts).
 *
 * Caps (each env-tunable): load average per CPU 3 (the macOS load also counts threads stalled on
 * memory, which CPU use alone misses; over the cap, only our own processes' share of it counts,
 * hosts/own-load.ts), CPU busy 95%, memory available 5%, free disk 3 GB (placeMinDiskBytes: config
 * placement_min_disk_gb), and the host's slots (hostSlots: sessions in a turn at once). A host's
 * numbers come from its daemon (`host.load`, 'host-load-v1'), the server's own from this process;
 * one older than 15 s is asked again, and a host that does not answer in 4 s is unknown and never
 * chosen. Each host carries a weight (config placement_weights: 100 prefer, 50 normal, 25 less
 * often, 0 never) that scales its room score.
 *
 * Slots per host: the limit is set for each host, not one number for all, and work is
 * assigned by it: each host runs as many sessions in a turn as its cores
 * and memory allow (hostSlots), counting the starts admitted there and not yet running.
 */
import os from 'node:os';
import { execFile } from '../../lib/spawn-off-thread.js';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { thisMachine } from '../own-machine.js';
import { log } from '../../logging/index.js';
import type { HostLoad } from '../../providers/host-facts-core.js';
import { ownLoadPerCpu } from './own-load.js';
import { CLOUD_BOX_HOST_ALIAS } from './cloud-box-host.js';

export const LOCAL = '__local__';
/** A host's numbers are asked again after this (a sample older than 15 s is dropped). */
const FRESH_MS = 15_000;
/** placement_weights' default step ("Normal"). */
export const DEFAULT_WEIGHT = 50;

/** A host's placement weight: config placement_weights, 0 for `place: false`, else 50. */
export function placementWeight(host: string, config: { placement_weights?: Record<string, number>; hosts?: Record<string, { place?: boolean }> }): number {
  if (host !== LOCAL && config.hosts?.[host]?.place === false) return 0;
  const w = config.placement_weights;
  const raw = host === LOCAL ? w?.local ?? w?.[LOCAL] : w?.[host];
  const n = Number(raw);
  return raw !== undefined && Number.isFinite(n) && n >= 0 ? Math.min(n, 1000) : DEFAULT_WEIGHT;
}
const ASK_MS = 4_000;
/** A running-session scan (hostLoads) at least this slow is logged with its size. */
const SLOW_SCAN_MS = 2_000;

function num(env: string | undefined, dflt: number): number {
  const n = Number(env);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

/**
 * Free disk under which a host takes no new work (GB), unless config `placement_min_disk_gb`
 * says otherwise. 3 GB, not 20 (decided 2026-11-21): at 20 GB
 * the Mac, which hovers between 15 and 30 GB while its tasks build, turned work away all day.
 */
export const DEFAULT_PLACE_MIN_DISK_GB = 3;

/**
 * The one reading of that floor, in bytes: env WALNUT_PLACE_MIN_DISK_GB (an operator's
 * override), else config `placement_min_disk_gb`, else DEFAULT_PLACE_MIN_DISK_GB. 0 turns it off.
 */
export function placeMinDiskBytes(config?: { placement_min_disk_gb?: number }, env: NodeJS.ProcessEnv = process.env): number {
  const fromEnv = env.WALNUT_PLACE_MIN_DISK_GB === undefined || env.WALNUT_PLACE_MIN_DISK_GB === '' ? NaN : Number(env.WALNUT_PLACE_MIN_DISK_GB);
  // Only a number counts from the config: an empty `placement_min_disk_gb:` loads as null, which Number() reads as 0 (off).
  const fromConfig = typeof config?.placement_min_disk_gb === 'number' ? config.placement_min_disk_gb : NaN;
  for (const n of [fromEnv, fromConfig]) if (Number.isFinite(n) && n >= 0) return n * 1024 ** 3;
  return DEFAULT_PLACE_MIN_DISK_GB * 1024 ** 3;
}

/**
 * Free inodes under which a host takes no new work, unless env WALNUT_PLACE_MIN_FREE_INODES says
 * otherwise (0 turns it off). A disk can take no new file with bytes to spare: 2026-12-07 the big
 * dev host ran out of all 524 million inodes with 275 GB free, from the build output of review
 * workspaces (one holds 1 to 2 million), and every test, land and command there failed with
 * ENOSPC for minutes. The free count had fallen from 98 million to 15 million over three weeks
 * and nothing looked at it. 10 million is five such builds; a small disk is judged by
 * INODE_FLOOR_SHARE of its own total instead (see inodeFloors).
 */
export const DEFAULT_PLACE_MIN_FREE_INODES = 10_000_000;
/** A disk's own total sets the floor when it is smaller: this share of it is free at least. */
export const INODE_FLOOR_SHARE = 0.05;
/** No room even for an automatic start: this many free inodes (or 1/10 of the share above of a small disk). */
export const INODE_FULL_FREE = 1_000_000;

export function placeMinFreeInodes(env: NodeJS.ProcessEnv = process.env): number {
  const n = env.WALNUT_PLACE_MIN_FREE_INODES === undefined || env.WALNUT_PLACE_MIN_FREE_INODES === '' ? NaN : Number(env.WALNUT_PLACE_MIN_FREE_INODES);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PLACE_MIN_FREE_INODES;
}

/** The two free-inode lines for a disk of `total` inodes: new work stops under `busy`, any start under `full`. */
export function inodeFloors(total: number, busyLine = DEFAULT_PLACE_MIN_FREE_INODES): { busy: number; full: number } {
  if (busyLine <= 0) return { busy: 0, full: 0 };
  const busy = Math.min(busyLine, Math.floor(total * INODE_FLOOR_SHARE));
  return { busy, full: Math.min(INODE_FULL_FREE, Math.floor(busy / 10)) };
}

export function placementCaps(env: NodeJS.ProcessEnv = process.env, config?: { placement_min_disk_gb?: number }) {
  return {
    loadPerCpu: num(env.WALNUT_PLACE_MAX_LOAD_PER_CPU, 3),
    cpuBusy: Math.min(1, num(env.WALNUT_PLACE_MAX_CPU_BUSY, 0.95)),
    memAvailShare: Math.min(1, num(env.WALNUT_PLACE_MIN_MEM_SHARE, 0.05)),
    diskFreeBytes: placeMinDiskBytes(config, env),
    inodesFree: placeMinFreeInodes(env),
  };
}

export interface HostLoadView {
  host: string;
  label: string;
  /** The daemon answered (or this is the Mac). */
  known: boolean;
  cpus?: number;
  load1?: number;
  loadPerCpu?: number;
  /** Our own processes' share of the load per CPU, set when the caps judged by it (hosts/own-load.ts). */
  ownLoadPerCpu?: number;
  /** Runnable threads of our processes and of the others (HostLoad.ownThreads), for gates with a line of their own. */
  ownThreads?: { ours: number; others: number } | null;
  cpuBusy?: number | null;
  /** Cores idle now (cpus x (1 - cpuBusy)): the free CPU a gate judges by, the load being threads. */
  freeCpus?: number | null;
  memAvailShare?: number | null;
  diskFreeBytes?: number | null;
  /** Free inodes of that disk (Linux hosts; absent elsewhere and from an older daemon). */
  inodesFree?: number | null;
  /** Sessions in a turn on it, plus the starts admitted there that are not running yet. */
  running: number;
  /** Its slots (hostSlots). */
  runningLimit: number;
  /** Its live session processes against its live limit: this Mac only (sessions/live-sessions.ts). */
  live?: LiveCount;
  memTotalBytes?: number;
  /** How much placement prefers it (placement_weights; 50 normal, 0 never). */
  weight?: number;
  /** Over at least one cap (`reasons` say which), or unknown: placement looks for another host. */
  busy: boolean;
  reasons: string[];
  /**
   * No room for an automatic start (sessions/host-admission.ts): every slot taken, memory
   * nearly gone, or load past twice its cap. The load caps alone only steer placement.
   * `fullReasons` says which, in words without live numbers (they are kept on a queued task).
   */
  full: boolean;
  fullReasons: string[];
  /** Room to take work: higher is more (0 when busy or unknown). */
  score: number;
  at?: string;
  error?: string;
  /**
   * Only on the cloud box (hostLoads with `cloudBox: true`): what it is, for whoever picks a
   * host from this list (the Move to host menu, an agent before task_move), and `autoPick:
   * false`, as no automatic pick ever takes it (it is small and costs money while it works).
   */
  note?: string;
  autoPick?: false;
}

/** What the cloud box row of the Move to host list says beside its name. */
export const CLOUD_BOX_MOVE_NOTE = 'The cloud box: a small machine that costs money while it works; pick it when asked.';

/** A host's live session processes (sessions/live-sessions.ts): all of them, the ones that must stay
 *  (in a turn, own work running, at a prompt, the user in it; plus the starts holding a slot), and its limit. */
export interface LiveCount { live: number; pinned: number; limit: number }

const cache = new Map<string, { at: number; load: HostLoad }>();
/** A host's last numbers this server holds, however old (the live limit sizes a host by its memory,
 *  which does not change between asks); null when it never answered. Asks nothing. */
export function cachedHostLoad(host: string): HostLoad | null {
  return cache.get(host)?.load ?? null;
}
/** A host that did not answer is not asked again for as long (each start would wait 4 s for it). */
const failed = new Map<string, { at: number; error: string }>();

let localFacts: { load(cmd?: Record<string, unknown>): Promise<HostLoad> } | null = null;
async function localLoad(): Promise<HostLoad> {
  if (!localFacts) {
    const { createHostFacts } = await import('../../providers/host-facts-core.js');
    localFacts = createHostFacts({
      fs, os, execFile: execFile as never, http, https, env: process.env, home: os.homedir(),
      platform: process.platform, arch: process.arch,
    });
  }
  const { localTaskDirRoot } = await import('../sessions/task-dir-place.js');
  return localFacts.load({ path: existingParent(localTaskDirRoot()) });
}

/** The nearest folder of `p` that exists (df needs one). */
function existingParent(p: string): string {
  let cur = p;
  for (let i = 0; i < 12 && cur && cur !== '/'; i++) {
    if (fs.existsSync(cur)) return cur;
    cur = cur.replace(/\/[^/]*$/, '') || '/';
  }
  return os.homedir();
}

/** Test seam: the numbers a host reports. */
type Prober = (host: string) => Promise<HostLoad>;
let prober: Prober | null = null;
/**
 * Bumped whenever the test seam swaps the prober: a probe asked before the swap writes nothing
 * after it, and a caller after it never joins one. Without it, a placement a test gave up on
 * (its budget ran out) kept probing in the background and wrote its stale answer into the next
 * test's fresh cache (2026-11-27: task-move.test.ts kept a start at home 3 times in a week, after
 * the budget test's abandoned probe stored cloud as "not connected" for 15 s).
 */
let proberGeneration = 0;
export function __setHostLoadProberForTesting(p: Prober | null): void { prober = p; proberGeneration++; cache.clear(); failed.clear(); inFlight.clear(); }

async function probe(host: string): Promise<HostLoad> {
  if (prober) return prober(host);
  if (host === LOCAL) return localLoad();
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  // Only a link already open: placement never dials a host to ask how busy it is.
  if (!getConnectedDaemonConnection(host)) throw new Error('not connected');
  const { probeHostLoad } = await import('../transfer/daemon-transfer-client.js');
  return probeHostLoad(host, { path: '~/.local/state', timeoutMs: ASK_MS });
}

/** One probe per host at a time: callers that ask meanwhile share it (a restart's recovery asks for each queued session). */
const inFlight = new Map<string, Promise<{ load?: HostLoad; error?: string }>>();

async function loadOf(host: string): Promise<{ load?: HostLoad; error?: string }> {
  const hit = cache.get(host);
  if (hit && Date.now() - hit.at < FRESH_MS) return { load: hit.load };
  const miss = failed.get(host);
  if (miss && Date.now() - miss.at < FRESH_MS) return { error: miss.error };
  const going = inFlight.get(host);
  if (going) return going;
  const p = askLoad(host, hit);
  inFlight.set(host, p);
  try { return await p; } finally { if (inFlight.get(host) === p) inFlight.delete(host); }
}

/**
 * Our share of the runnable threads, two samples a few hundred ms apart, averaged with the share
 * of the read before it (at most two minutes old): the load it scales is a 1-minute average.
 */
function smoothShare(load: HostLoad, prev: { at: number; load: HostLoad } | undefined): HostLoad {
  const now = load.ownThreads, was = prev && Date.now() - prev.at < 120_000 ? prev.load.ownThreads : null;
  if (!now || !was) return load;
  const avg = (a: number, b: number) => Math.round(((a + b) / 2) * 10) / 10;
  return { ...load, ownThreads: { ours: avg(now.ours, was.ours), others: avg(now.others, was.others) } };
}

async function askLoad(host: string, prev: { at: number; load: HostLoad } | undefined): Promise<{ load?: HostLoad; error?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const generation = proberGeneration;
  try {
    const load = smoothShare(await Promise.race([
      probe(host),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in 4 s')), ASK_MS); timer.unref?.(); }),
    ]), prev);
    if (generation === proberGeneration) {
      cache.set(host, { at: Date.now(), load });
      failed.delete(host);
    }
    return { load };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (generation === proberGeneration) failed.set(host, { at: Date.now(), error });
    return { error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * This Mac's 1-minute load per CPU for a gate that cannot wait for a probe (sync): over `line`,
 * our own processes' share of it, by the share of the last read here (at most a minute old); else
 * the whole load. A read older than FRESH_MS is asked for again in the background.
 */
export function localLoadPerCpu(line: number): number {
  const hit = cache.get(LOCAL);
  const cpus = Math.max(1, os.cpus().length);
  // Only over the line is the share needed; loadOf shares one probe among callers.
  if (os.loadavg()[0] / cpus >= line && (!hit || Date.now() - hit.at >= FRESH_MS)) void loadOf(LOCAL).catch(() => undefined);
  const share = hit && Date.now() - hit.at < 60_000 ? hit.load.ownThreads : null;
  return ownLoadPerCpu({ load: [os.loadavg()[0]], cpus, ownThreads: share }, line).perCpu;
}

/** Judge one host's numbers against the caps (pure). */
export function judgeHost(
  host: string, label: string, load: HostLoad | undefined, running: number, runningLimit: number,
  caps = placementCaps(), error?: string, live?: LiveCount,
): HostLoadView {
  const view: HostLoadView = { host, label, known: !!load, running, runningLimit, busy: false, reasons: [], full: false, fullReasons: [], score: 0 };
  if (live && live.limit > 0) view.live = live;
  // Its slots hold whether or not its load can be read.
  if (running >= runningLimit) {
    view.full = true;
    view.fullReasons.push(`all ${runningLimit} slots taken`);
  }
  // Its live processes (sessions/live-sessions.ts): full only when the ones that must stay fill the
  // limit; idle ones above it exit by themselves, so they only steer placement to another host.
  const liveFull = !!view.live && view.live.pinned >= view.live.limit;
  const liveBusy = !!view.live && view.live.live >= view.live.limit;
  if (liveFull) {
    view.full = true;
    view.fullReasons.push(`all ${view.live!.limit} live sessions busy`);
  }
  const liveReason = liveBusy ? `${view.live!.live} live sessions (limit ${view.live!.limit}, ${view.live!.pinned} busy)` : null;
  if (!load) {
    view.busy = true;
    view.reasons.push(`its load is unknown${error ? ` (${error})` : ''}`);
    if (liveReason) view.reasons.push(liveReason);
    if (error) view.error = error;
    return view;
  }
  const cpus = Math.max(1, load.cpus || 1);
  const load1 = load.load[0] ?? 0;
  // Over the cap, the load is judged by our own processes' share of it: other apps' threads are
  // not ours to wait for, and what they take of the CPU and memory still counts below.
  const own = ownLoadPerCpu(load, caps.loadPerCpu);
  const perCpu = own.rawPerCpu ?? own.perCpu;
  const judged = own.perCpu;
  const memShare = load.memAvailBytes != null && load.memTotalBytes > 0 ? Math.round((load.memAvailBytes / load.memTotalBytes) * 1000) / 1000 : null;
  Object.assign(view, {
    cpus, load1, loadPerCpu: perCpu, ...(own.rawPerCpu != null ? { ownLoadPerCpu: judged } : {}),
    ...(load.ownThreads !== undefined ? { ownThreads: load.ownThreads } : {}), cpuBusy: load.cpuBusy,
    freeCpus: load.cpuBusy != null ? Math.round(cpus * (1 - load.cpuBusy) * 10) / 10 : null, memAvailShare: memShare, diskFreeBytes: load.diskFreeBytes, at: load.at,
    ...(typeof load.inodesFree === 'number' ? { inodesFree: load.inodesFree } : {}),
    ...(load.memTotalBytes > 0 ? { memTotalBytes: load.memTotalBytes } : {}),
  });
  if (judged >= caps.loadPerCpu) {
    view.reasons.push(own.rawPerCpu != null
      ? `our share of the load ${Math.round(judged * cpus * 10) / 10} on ${cpus} CPUs (${judged} per CPU, cap ${caps.loadPerCpu}; whole load ${load1})`
      : `load ${load1} on ${cpus} CPUs (${perCpu} per CPU, cap ${caps.loadPerCpu})`);
  }
  if (load.cpuBusy != null && load.cpuBusy >= caps.cpuBusy) view.reasons.push(`CPU ${Math.round(load.cpuBusy * 100)}% busy`);
  if (memShare != null && memShare <= caps.memAvailShare) view.reasons.push(`${Math.round(memShare * 100)}% memory available`);
  if (load.diskFreeBytes != null && load.diskFreeBytes < caps.diskFreeBytes) {
    view.reasons.push(`${(load.diskFreeBytes / 1024 ** 3).toFixed(1)} GB disk free (floor ${Number((caps.diskFreeBytes / 1024 ** 3).toFixed(1))} GB)`);
  }
  // Inodes the same way as bytes (see DEFAULT_PLACE_MIN_FREE_INODES): the disk that takes no new
  // file turns work away before it takes none at all.
  if (typeof load.inodesFree === 'number' && typeof load.inodesTotal === 'number' && load.inodesTotal > 0) {
    const lines = inodeFloors(load.inodesTotal, caps.inodesFree ?? DEFAULT_PLACE_MIN_FREE_INODES);
    if (lines.busy > 0 && load.inodesFree < lines.busy) {
      view.reasons.push(`${load.inodesFree.toLocaleString('en-US')} inodes free (floor ${lines.busy.toLocaleString('en-US')})`);
    }
    if (lines.full > 0 && load.inodesFree < lines.full) view.fullReasons.push('disk nearly out of inodes');
  }
  if (running >= runningLimit) view.reasons.push(`${running} sessions in a turn (limit ${runningLimit})`);
  if (liveReason) view.reasons.push(liveReason);
  view.busy = view.reasons.length > 0;
  if (memShare != null && memShare <= caps.memAvailShare) view.fullReasons.push('memory nearly full');
  if (judged >= caps.loadPerCpu * 2) view.fullReasons.push(`load past ${caps.loadPerCpu * 2} per CPU`);
  view.full = view.fullReasons.length > 0;
  if (!view.busy) {
    // The score (cores x idle share x memory share), with the load and the sessions in it.
    const idle = load.cpuBusy != null ? 1 - load.cpuBusy : 1;
    view.score = Math.round(cpus * Math.max(0.05, 1 - judged / caps.loadPerCpu) * Math.max(0.05, idle)
      * Math.max(0.05, memShare ?? 0.5) * Math.max(0.05, 1 - running / runningLimit) * 1000) / 1000;
  }
  return view;
}

/** Most slots a host gets from its size (a setting may give more). */
export const MAX_HOST_SLOTS = 32;
const GB = 1024 ** 3;

/**
 * This machine's slots when no setting names them, pinned by a test run (tests/setup/host-slots-pin.ts):
 * a test's starts never depend on the size of the machine it runs on (a 4-CPU CI runner gets 2, and
 * a suite's third start was refused "all 2 slots taken": twice on 2026-11-10, again 11-18). A setting
 * still wins, and a test that fakes the machine's numbers (__setHostLoadProberForTesting) gets the
 * count its numbers give. Read through a globalThis key, so the setup imports nothing of the app.
 */
function localSizedSlotsPin(): number | undefined {
  const pin = (globalThis as { [k: symbol]: unknown })[Symbol.for('open-walnut.localSizedSlots')];
  return typeof pin === 'number' && pin >= 1 ? Math.floor(pin) : undefined;
}

/**
 * How many sessions a host runs in a turn at once. The host's own setting
 * (config `session_limits`, keyed 'local' for this Mac or by alias) wins; else one
 * per two CPUs and one per 3 GB of memory, whichever is fewer, 2 to MAX_HOST_SLOTS
 * (this Mac's 14 CPUs: 7, clouddev's 48 CPUs and 184 GB: 24). A host whose numbers
 * are unknown keeps the old default (7 here, 20 on another host). `sizedPin`, when given, stands
 * in for both (a test run's pin for this machine: localSizedSlotsPin).
 */
export function hostSlots(
  key: string, load: Pick<HostLoad, 'cpus' | 'memTotalBytes'> | undefined, sessionLimits: Record<string, number> | undefined,
  fallback: (key: string) => number, sizedPin?: number,
): number {
  const set = Number(sessionLimits?.[key]);
  if (sessionLimits?.[key] !== undefined && Number.isFinite(set)) return Math.max(1, Math.floor(set));
  if (sizedPin !== undefined) return sizedPin;
  if (!load || !(load.cpus > 0)) return fallback(key);
  const byCpu = Math.floor(load.cpus / 2);
  const byMem = load.memTotalBytes > 0 ? Math.floor(load.memTotalBytes / (3 * GB)) : byCpu;
  return Math.min(MAX_HOST_SLOTS, Math.max(2, Math.min(byCpu, byMem)));
}

/**
 * Every host work may run on (this Mac and each enabled host), with its load judged.
 * `cloudBox`: the cloud box too. The Move to host menu asks for it (a task moves there
 * like to any host: its link carries the session and the files); the automatic picks and
 * the slot counts leave it out, as the box is small and costs money while it works.
 */
export async function hostLoads(opts: { hosts?: string[]; cloudBox?: boolean } = {}): Promise<HostLoadView[]> {
  const { getConfig } = await import('../config-manager.js');
  const config = await getConfig();
  // Each machine once (hosts/joined-twins.ts): the Move to host menu reads this list.
  const { pickableHosts } = await import('./joined-twins.js');
  const entries = pickableHosts(config.hosts ?? {}, config.net, config).filter(([, h]) => opts.cloudBox === true || !h.cloud_box);
  const names = opts.hosts ?? [LOCAL, ...entries.map(([k]) => k)];
  // Each host's numbers are asked first, so their probes run while the sessions are judged
  // below: the answer waits for the slower of the two, never their sum (loadOf never rejects).
  const loads = new Map(names.map((h) => [h, loadOf(h)] as const));
  const { getActiveSessionsByHost, activeSessionLimitFor } = await import('../session-tracker.js');
  // The starts holding slots, read before the sessions: one whose record turns running in between
  // is counted by its hold, and once (by task) when both see it.
  const { slotHoldersOn } = await import('../sessions/host-admission.js');
  const holders = new Map(names.map((h) => [h, slotHoldersOn(h)] as const));
  const scanAt = Date.now();
  // Only the asked hosts' sessions: a start's admission on one host never waits on another's link.
  // On a host's own server this machine's sessions carry that host's key, and so does its limit.
  const { thisHostKey } = await import('../sessions/session-row-owner.js');
  const ownKey = thisHostKey();
  const keysOf = (h: string): string[] => (h === LOCAL ? ['local', ...(ownKey ? [ownKey] : [])] : [h]);
  const scanHosts = opts.hosts ? names.flatMap(keysOf) : undefined;
  const active = await getActiveSessionsByHost(scanHosts ? { hosts: scanHosts } : {}).catch(() => ({} as Record<string, import('../types.js').SessionRecord[]>));
  const scanMs = Date.now() - scanAt;
  // The session scan asks each running session's daemon: a slow one names itself in the log.
  if (scanMs >= SLOW_SCAN_MS) {
    log.session.info('host loads: the running-session scan was slow', {
      scanMs, sessions: Object.values(active).reduce((n, list) => n + list.length, 0),
    });
  }
  // A slot is a turn: a session that only waits after its turn (an armed wakeup, a background
  // command such as a land it waits on) reads as running but holds none, so that sessions which
  // only wait cannot fill the cap. Its CPU, if any, shows in the host's load. Unknown to this
  // server's runner: counted.
  const runner = await import('../../providers/claude-code-session.js').then((m) => m.sessionRunner).catch(() => null);
  const inTurn = (s: import('../types.js').SessionRecord) => runner?.isInTurn(s.claudeSessionId) !== false;
  const { hostDisplayName } = await import('./host-display-name.js');
  const caps = placementCaps(process.env, config);
  return Promise.all(names.map(async (host) => {
    const key = host === LOCAL ? ownKey || 'local' : host;
    // Its sessions in a turn and the starts holding a slot there, each task once.
    const taken = new Set(keysOf(host).flatMap((k) => active[k] ?? []).filter(inTurn).map((s) => (s.taskId ? `task:${s.taskId}` : `sid:${s.claudeSessionId}`)));
    for (const id of holders.get(host) ?? []) taken.add(`task:${id}`);
    const running = taken.size;
    const got = await loads.get(host)!;
    const label = host === LOCAL ? thisMachine() : hostDisplayName(host, config.hosts?.[host]?.label);
    const slots = hostSlots(key, got.load, config.session_limits, (k) => activeSessionLimitFor(k, undefined), host === LOCAL && !prober ? localSizedSlotsPin() : undefined);
    // This machine only: a host's live limit is the health monitor's (it stops the quiet ones there);
    // placement keeps judging a host by its slots, so a host full of idle sessions never sends new
    // starts back to this machine (2026-12-11 review: clouddev at 93 live would have read busy).
    const live = host === LOCAL ? await localLiveCount(config, runner, holders.get(host) ?? []) : undefined;
    const view = judgeHost(host, label, got.load, running, slots, caps, got.error, live);
    // The weight: the room score scaled by how much the user prefers this host.
    view.weight = placementWeight(host, config);
    view.score = Math.round(view.score * (view.weight / DEFAULT_WEIGHT) * 1000) / 1000;
    if (host === CLOUD_BOX_HOST_ALIAS) { view.note = CLOUD_BOX_MOVE_NOTE; view.autoPick = false; }
    return view;
  }));
}

/**
 * This machine's live session processes against its live limit (sessions/live-sessions.ts): the
 * starts holding a slot count as ones that must stay. Undefined with no limit or on any failure.
 */
async function localLiveCount(
  config: import('../types.js').Config,
  runner: import('../sessions/live-sessions.js').LiveRunnerView | null,
  holders: readonly string[],
): Promise<LiveCount | undefined> {
  try {
    const m = await import('../sessions/live-sessions.js');
    const limit = m.localLiveLimit(config.session);
    if (limit <= 0) return undefined;
    const { listLocalLiveSessions } = await import('../session-tracker.js');
    const live = (await listLocalLiveSessions()).filter(m.isLocalLiveProcess);
    const withinMs = m.userHereWindowMs(config.session);
    const holding = new Set(holders);
    let pinned = 0;
    for (const s of live) {
      // A start holding a slot whose session is up already is starting: it stays.
      if ((s.taskId && holding.has(s.taskId)) || m.mustStay(s, runner, false) != null || await m.userHereIn(s, withinMs)) pinned++;
    }
    // Each start not up yet is one process more, and one that must stay.
    const liveTasks = new Set(live.map((s) => s.taskId).filter(Boolean));
    const coming = holders.filter((id) => !liveTasks.has(id)).length;
    return { live: live.length + coming, pinned: pinned + coming, limit };
  } catch {
    return undefined;
  }
}
