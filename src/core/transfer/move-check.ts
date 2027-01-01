/**
 * The target host looked at BEFORE a move changes anything (2026-12-30: a move stopped the old
 * session, copied for minutes, and only then met a signed-out engine, a full disk or a host that
 * did not answer; and nothing ever compared the two hosts' setups).
 *
 *   targetBlockers  what makes the move fail there for certain: the host does not answer, the
 *                   engine is missing or signed out, the disk is full. engine-switch.ts asks it when
 *                   the move is asked for and again right before the old session is stopped (a move
 *                   can wait hours for a turn), so a refused move leaves the task as it was.
 *   checkMove       the whole answer a person or an agent reads first (GET /tasks/:id/move-check,
 *                   task_move with check_only): the blockers, what the move goes ahead with but should be
 *                   known (a busy host, what the new host lacks), and what could not be read.
 *
 * Only a definite answer blocks. A probe that did not answer in time is `unknown`, said as that:
 * never "fine", and never a refusal. A busy host is no blocker: the host was picked by name, and a
 * move off a host in trouble must be able to land.
 */
import type { SessionEngine } from '../types.js';
import { log } from '../../logging/index.js';
import { clause, errClause } from '../../utils/format.js';
import { thisMachine } from '../own-machine.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { hostDisplayName } from '../hosts/host-display-name.js';
import { engineCaps, isAcpEngine } from '../agents/engine-registry.js';
import { SIGN_IN_REQUIRED } from '../../ops/own-refusal.js';
import { LOCAL_HOST } from './planner.js';
import { MOVE_MIN_FREE_BYTES } from './move-room.js';
import { setupCompared, setupGaps, type SetupGap } from './setup-diff.js';
import type { HostLoadView } from '../hosts/host-loads.js';

export type MoveFindingCode =
  | 'host_unreachable' | 'host_lost_acp' | 'engine_not_on_host' | 'engine_signed_out' | 'disk_full'
  | 'old_host_lost' | 'engine_outdated' | 'disk_low' | 'host_busy' | 'setup'
  | 'sign_in_unknown' | 'load_unknown' | 'setup_unknown';

export interface MoveFinding {
  code: MoveFindingCode;
  /** One plain sentence. */
  words: string;
  /** The technical line behind `words`, for an agent that reads it. */
  detail?: string;
  /** What to run to put it right, when there is such a command. */
  commands?: string[];
  /** The person may go ahead anyway (`override_readiness`): the check itself can be wrong about it. */
  overridable?: true;
  /** `setup`: what the new host lacks, by kind and name. */
  gaps?: SetupGap[];
  /** `engine_signed_out` on an engine Walnut can sign in from Settings: which, and where. */
  signIn?: { engine: string; host: string; hostName: string };
}

export interface MoveCheck {
  host: string;
  hostName: string;
  fromHost: string;
  fromHostName: string;
  engine: SessionEngine;
  checkedAt: string;
  /** No blocker: the move would go ahead now. */
  canMove: boolean;
  blockers: MoveFinding[];
  /** The move goes ahead with these. */
  warnings: MoveFinding[];
  /** What could not be read: not known, never "fine". */
  unknown: MoveFinding[];
}

/** A sign-in or version answer this fresh is not asked for again. */
const READINESS_FRESH_MS = 60_000;
/** Each probe's own bound. */
const PROBE_MS = 15_000;
/** The probes and the dial before them together: the web's menu waits 30 s for the whole answer. */
const TARGET_MS = 22_000;
/** Free inodes under which a disk takes practically no new file. */
const MIN_FREE_INODES = 20_000;

/** `p`, or null once `ms` passed or it failed: a probe that gives no answer is unknown. Throws only for this server's stop. */
async function answered<T>(p: Promise<T>, ms: number = PROBE_MS): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); timer.unref?.(); })]);
  } catch (err) {
    // This server's own stop is no answer about the host.
    if (interruptedByShutdown(err)) throw err;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function nameOf(host: string): Promise<string> {
  if (host === LOCAL_HOST) return thisMachine();
  const { getConfig } = await import('../config-manager.js');
  const hosts = (await getConfig().catch(() => null))?.hosts ?? {};
  return hostDisplayName(host, Object.hasOwn(hosts, host) ? hosts[host]?.label : undefined);
}

interface Findings { blockers: MoveFinding[]; warnings: MoveFinding[]; unknown: MoveFinding[] }

/** Claude Code there: found, runs, signed in, new enough (hosts/host-readiness.ts, this machine's twin local-readiness.ts). */
async function claudeFindings(host: string, name: string, ms: number): Promise<Findings> {
  const out: Findings = { blockers: [], warnings: [], unknown: [] };
  // An answer is reused only when it is good news: whoever was refused goes and signs in, then asks again at once.
  const reusable = (r: { checkedAt: number; checkError?: string; problems: unknown[] }) => !r.checkError && !r.problems.length && Date.now() - r.checkedAt < READINESS_FRESH_MS;
  let read: { problems: Array<{ kind: string; message: string; commands: string[] }>; claude: { auth?: string; unknown?: string }; checkError?: string } | null | undefined;
  if (host === LOCAL_HOST) {
    // Never asked on a server that does not ask it (a test server): nothing true to say then.
    const local = await import('../hosts/local-readiness.js');
    const known = local.getLocalClaude();
    if (known) read = reusable(known) ? known : await answered(local.refreshLocalClaude(), ms);
  } else {
    const { getHostReadiness, refreshHostReadiness } = await import('../hosts/host-readiness.js');
    const known = getHostReadiness(host);
    // `autofix: false`: this looks, it installs nothing. A probe that failed gives null, never the answer before it.
    read = known && reusable(known) ? known : await answered(refreshHostReadiness(host, { force: true, autofix: false }), ms);
  }
  for (const p of read?.problems ?? []) {
    const finding = { words: p.message, ...(p.commands.length ? { commands: p.commands } : {}) };
    if (p.kind === 'claude_missing' || p.kind === 'claude_needs_node' || p.kind === 'claude_error') out.blockers.push({ code: 'engine_not_on_host', ...finding });
    else if (p.kind === 'claude_not_logged_in') out.blockers.push({ code: 'engine_signed_out', overridable: true, ...finding });
    else if (p.kind === 'claude_outdated') out.warnings.push({ code: 'engine_outdated', ...finding });
  }
  if (!out.blockers.length && (!read || read.checkError || read.claude.unknown || read.claude.auth !== 'ok')) {
    out.unknown.push({ code: 'sign_in_unknown', words: `Whether Claude Code is signed in on ${name} could not be read.` });
  }
  return out;
}

/** Another engine: whether it is signed in there, for the engines a host can be asked about (agents/engine-sign-in.ts). */
async function otherEngineFindings(engine: SessionEngine, host: string, name: string, ms: number): Promise<Findings> {
  const out: Findings = { blockers: [], warnings: [], unknown: [] };
  const m = await import('../agents/engine-sign-in.js');
  const status = m.engineSignInSpec(engine) ? await answered(m.engineSignInStatus(engine, host), ms) : null;
  if (status?.state === 'not_signed_in') {
    out.blockers.push({ code: 'engine_signed_out', words: m.notSignedInWords(engine, name), overridable: true, signIn: { engine, host, hostName: name } });
  } else if (status?.state !== 'signed_in' && status?.state !== 'not_installed') {
    out.unknown.push({ code: 'sign_in_unknown', words: `Whether ${engineCaps(engine).displayName} is signed in on ${name} is not known before it starts there.` });
  }
  return out;
}

const gb = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** Room: the disk (no space left is a blocker), and how busy the host is (never one). Pure. */
export function roomFindings(view: HostLoadView | null | undefined, name: string, diskFloorBytes: number): Findings {
  const out: Findings = { blockers: [], warnings: [], unknown: [] };
  if (!view?.known) {
    out.unknown.push({ code: 'load_unknown', words: `How much room ${name} has could not be read${view?.error ? ` (${view.error})` : ''}.` });
    return out;
  }
  const free = view.diskFreeBytes;
  const files = view.inodesFree;
  if (typeof free === 'number' && free < MOVE_MIN_FREE_BYTES) {
    out.blockers.push({ code: 'disk_full', words: `${name} has only ${gb(free)} of free disk, too little to set the work up.`, overridable: true });
  } else if (typeof files === 'number' && files < MIN_FREE_INODES) {
    out.blockers.push({ code: 'disk_full', words: `The disk of ${name} can take almost no new file (${files} inodes free).`, overridable: true });
  } else if (view.fullReasons.some((r) => r.includes('inodes'))) {
    out.warnings.push({ code: 'disk_low', words: `The disk of ${name} is running out of inodes.` });
  } else if (typeof free === 'number' && free < diskFloorBytes) {
    out.warnings.push({ code: 'disk_low', words: `${name} has ${gb(free)} of free disk left.` });
  }
  const busy = (view.fullReasons.length ? view.fullReasons : view.reasons).filter((r) => !/disk|inodes/.test(r));
  if (busy.length) out.warnings.push({ code: 'host_busy', words: `${name} is busy: ${busy.join(', ')}. The task runs there anyway, slower.` });
  return out;
}

async function targetFindings(host: string, engine: SessionEngine): Promise<Findings & { hostName: string }> {
  const hostName = await nameOf(host);
  const t0 = Date.now();
  const none: Findings = { blockers: [], warnings: [], unknown: [] };
  if (host !== LOCAL_HOST) {
    const client = await import('./daemon-transfer-client.js');
    try {
      await client.assertHostLinked(host);
    } catch (err) {
      // This server's own stop is no answer about the host.
      if (err instanceof client.TransferServerStoppingError) throw err;
      return { ...none, hostName, blockers: [{ code: 'host_unreachable', words: err instanceof client.TransferHostOfflineError ? `${hostName} cannot be reached now.` : `${hostName} cannot be reached now: ${clause(errClause(err))}.` }] };
    }
  }
  // What the dial left of the whole, and never too little to ask (a move that waits for a link dials for minutes).
  const ms = Math.min(PROBE_MS, Math.max(3_000, TARGET_MS - (Date.now() - t0)));
  const [install, sign, room] = await Promise.all([
    (async (): Promise<Findings> => {
      const { switchHostRefusal } = await import('../sessions/engine-switch.js');
      const no = await switchHostRefusal(host, engine);
      return no ? { ...none, blockers: [{ code: 'engine_not_on_host', words: `${clause(no.words)}. ${no.next}`, ...(no.detail ? { detail: no.detail } : {}) }] } : none;
    })(),
    engineCaps(engine).runtimeKind === 'native' ? claudeFindings(host, hostName, ms) : otherEngineFindings(engine, host, hostName, ms),
    (async (): Promise<Findings> => {
      const { hostLoads, placeMinDiskBytes } = await import('../hosts/host-loads.js');
      const { getConfig } = await import('../config-manager.js');
      const [views, config] = await Promise.all([answered(hostLoads({ hosts: [host], cloudBox: true }), ms), getConfig().catch(() => undefined)]);
      return roomFindings(views?.[0], hostName, placeMinDiskBytes(config));
    })(),
  ]);
  // One sentence for one fault: a missing engine is said once, and nothing about its sign-in.
  const seen = new Set<string>();
  const blockers = [...sign.blockers, ...install.blockers, ...room.blockers].filter((b) => !seen.has(b.code) && !!seen.add(b.code));
  const missing = seen.has('engine_not_on_host');
  return {
    hostName,
    blockers: missing ? blockers.filter((b) => b.code !== 'engine_signed_out') : blockers,
    warnings: [...sign.warnings, ...room.warnings],
    unknown: [...(missing ? [] : sign.unknown), ...room.unknown],
  };
}

/** What makes a move to `host` fail for certain, asked before anything changes; empty: go ahead. */
export async function targetBlockers(host: string, engine: SessionEngine, opts: { override?: boolean } = {}): Promise<{ hostName: string; blockers: MoveFinding[] }> {
  const t0 = Date.now();
  const f = await targetFindings(host, engine);
  const blockers = f.blockers.filter((b) => !(opts.override && b.overridable));
  log.session.info('move check: the target host', {
    host, engine, ms: Date.now() - t0, blockers: blockers.map((b) => b.code), warnings: f.warnings.map((b) => b.code), unknown: f.unknown.map((b) => b.code),
    ...(opts.override ? { overridden: f.blockers.length - blockers.length } : {}),
  });
  return { hostName: f.hostName, blockers };
}

/**
 * The refusal of a move the target host cannot take, in the asker's error (engine-switch.ts), or null: go
 * ahead. Asked while the old session still runs, so its words can promise that nothing changed.
 */
export async function moveRefusal(
  req: {
    host: string; fromHost: string; engine: SessionEngine; override?: boolean
    /** The move only waits in line now, and looks again when it runs: a host away this minute is no refusal yet. */
    later?: boolean
  },
  makeError: (message: string, status: number, code: string, detail?: Record<string, unknown>) => Error,
): Promise<Error | null> {
  const found = await targetBlockers(req.host, req.engine, { override: req.override });
  const blockers = found.blockers.filter((b) => !(req.later && b.code === 'host_unreachable'));
  if (!blockers.length) return null;
  const first = blockers[0]!;
  const words = `${blockers.map((b) => b.words).join(' ')} Nothing was moved: the task stays on ${await nameOf(req.fromHost)}.`;
  // A sign-in Settings can do keeps the code and facts every surface reads for its button (delivery-failure.ts).
  if (first.signIn) return makeError(words, 409, SIGN_IN_REQUIRED, { signIn: first.signIn });
  return makeError(words, 409, first.code, { blockers });
}

/** What `to` lacks of `from`'s setup for this engine; null when either could not be read. Throws only for this server's stop. */
export async function readSetupGaps(from: string, to: string, engine: SessionEngine, cwd?: string): Promise<SetupGap[] | null> {
  const { probeHostSetup } = await import('./daemon-transfer-client.js');
  const { noLinkWait } = await import('./link-wait.js');
  // The folder's own MCP servers are read under the old folder; the new one starts with none.
  const [a, b] = await noLinkWait(() => Promise.all([answered(probeHostSetup(from, { ...(cwd ? { cwd } : {}), timeoutMs: PROBE_MS })), answered(probeHostSetup(to, { timeoutMs: PROBE_MS }))]));
  return a && b ? setupGaps(engine, a, b) : null;
}

/** The line a finished move and its new session read of the new host's setup; undefined when it lacks nothing or was not read. */
export async function setupLine(from: string, to: string, engine: SessionEngine, cwd?: string): Promise<string | undefined> {
  const gaps = await readSetupGaps(from, to, engine, cwd).catch((err: unknown) => { if (interruptedByShutdown(err)) throw err; return null; });
  if (!gaps?.length) return undefined;
  return `Not set up on ${await nameOf(to)}, though ${await nameOf(from)} has it: ${gaps.map((g) => g.words).join('; ')}. Settings, keys and sign-ins never move by themselves.`;
}

/** The host the task leaves, when it does not answer: the same verdict the move takes (engine-switch.ts switchFrom). */
async function oldHostFindings(fromHost: string, host: string, engine: SessionEngine, unstarted?: boolean): Promise<Findings> {
  const out: Findings = { blockers: [], warnings: [], unknown: [] };
  const { hostGone, probeHost } = await import('../sessions/host-lost.js');
  if ((await probeHost(fromHost)).reachable) return out;
  // No session runs there, so nothing can run twice: the task goes at once (move-unstarted.ts).
  if (unstarted) {
    out.warnings.push({ code: 'old_host_lost', words: `${await nameOf(fromHost)} cannot be reached: the task starts on the new host, and the files it has there stay there.` });
    return out;
  }
  const { acpLostWords, notYetOffWords } = await import('../sessions/engine-switch.js');
  const from = await hostGone(fromHost, { target: host });
  if (!from.gone) {
    if (from.unreachable) out.blockers.push({ code: 'host_unreachable', words: notYetOffWords(await nameOf(fromHost), from.why) });
  } else if (isAcpEngine(engine)) {
    out.blockers.push({ code: 'host_lost_acp', words: acpLostWords(await nameOf(fromHost), engine) });
  } else {
    out.warnings.push({ code: 'old_host_lost', words: `${await nameOf(fromHost)} cannot be reached: the task goes on from Walnut's copy of its conversation, and its files there come once it answers again.` });
  }
  return out;
}

/** Everything known before the move, for whoever is about to ask for it. `fromEngine`: what the task runs on now; `unstarted`: it has no session yet. */
export async function checkMove(req: { host: string; fromHost: string; engine: SessionEngine; fromEngine?: SessionEngine; unstarted?: boolean; cwd?: string }): Promise<MoveCheck> {
  const [to, from, fromHostName, gaps] = await Promise.all([
    targetFindings(req.host, req.engine), oldHostFindings(req.fromHost, req.host, req.fromEngine ?? req.engine, req.unstarted),
    nameOf(req.fromHost), readSetupGaps(req.fromHost, req.host, req.engine, req.cwd),
  ]);
  const target = { ...to, blockers: [...from.blockers, ...to.blockers] };
  const warnings = [...from.warnings, ...target.warnings];
  const unknown = [...target.unknown];
  if (gaps?.length) {
    warnings.push({ code: 'setup', words: `${target.hostName} lacks what the task has on ${fromHostName}: ${gaps.map((g) => g.words).join('; ')}.`, gaps });
  } else if (!gaps && !to.blockers.some((b) => b.code === 'host_unreachable')) {
    unknown.push({ code: 'setup_unknown', words: `What ${target.hostName} is set up with could not be compared with ${fromHostName}.` });
  }
  if (!setupCompared(req.engine)) {
    unknown.push({ code: 'setup_unknown', words: `The MCP servers and instructions of ${engineCaps(req.engine).displayName} are not compared.` });
  }
  return {
    host: req.host, hostName: target.hostName, fromHost: req.fromHost, fromHostName, engine: req.engine, checkedAt: new Date().toISOString(),
    canMove: target.blockers.length === 0, blockers: target.blockers, warnings, unknown,
  };
}
