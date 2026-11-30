/**
 * Where a routine's run is admitted (2026-11-13: an Inbox Triage run waited hours on a full Mac,
 * "all 7 slots taken", while clouddev had room). The facts it reads (what may move, what a host
 * must have, the run's engine there) are run-placement.ts's.
 *
 * One rule, one place: admitRoutineLaunch admits the run on the host its launch names, and only
 * when that host refuses it for room (HostsFullError) and the work can run anywhere does it look
 * for another host. The choice is load placement's own (hosts/placement.ts choosePlacement over
 * hostLoads), and a host it names must pass hostBlocker. The chosen host is then admitted through
 * the same slot lock as any start (sessions/host-admission.ts): one that filled up meanwhile
 * refuses, and the next is tried. When none takes it, the caller gets the named host's own refusal
 * and its capacity wait goes on as before. Nothing here starts a session: the host gate,
 * credentials and the engine's own checks still run in quickStartSession, on the host chosen.
 *
 * A named host that is asleep or unreachable (its link down for 30 s of awake time,
 * sourceDownReason) is unavailable the same way, for an automatic run: it is never admitted on
 * there, portable work goes only to a host tagged always-on, and a run kept there gets a
 * HostsFullError with that reason (no slot words): its capacity wait holds it until the host is
 * back. A person's start is exempt, as from the slots.
 *
 * A run that needs a Mac's tools on a server that is no Mac (hosts/mac-tools-place.ts), read from
 * its own instructions (or, when those are not read in time, from its message, as words only):
 *   - strong evidence (a Mac-only command, an iOS folder): it goes to a Mac, or a NoMacHostError
 *     says which Macs Walnut knows and why none takes it now; run-start-deps.ts then waits for one
 *     in the start queue as a start does (capable-host-wait.ts, one flag and one clock), or the run
 *     fails. It is never admitted here;
 *   - words alone: to a Mac that takes it now, else admitted as any run, its first message saying
 *     plainly it is not on a Mac (macLackSentence).
 */

import { log } from '../../logging/index.js';
import { errClause } from '../../utils/format.js';
import { thisMachine, thisMachineLabel } from '../own-machine.js';
import { ALWAYS_ON_TAG } from '../hosts/capabilities.js';
import { macLackSentence, macToolsHead, macToolsMustLeave, macToolsNeed, NoMacHostError, type MacToolsNeed } from '../hosts/mac-tools-place.js';
import { HostsFullError, LOCAL_HOST } from '../sessions/host-admission.js';
import type { RoutineLaunch } from '../types.js';
import {
  defaultRunPlacementDeps, hostBlocker, keyOf, mapWalnutHomeCwd, portableWorkOf, requirementsOf,
  type AdmitOptions, type PortableWork, type RunPlacementDeps,
} from './run-placement.js';

export interface RoutineAdmission {
  /** The launch to start: the one given when it stayed, else with the host and folder chosen. */
  launch: RoutineLaunch;
  /** The admitted slot; call it once the start settled (spawned or failed). */
  release: (holdMs?: number) => void;
  /** The admission key of the host it runs on ('__local__' or the alias). */
  host: string;
  moved: boolean;
  /** Why it moved, or why work that asked for a Mac runs on no Mac (its launch's message says so too). */
  reason?: string;
}

export interface AdmitRoutineOpts {
  /** The admission id (the run's task, or `routine-run:<sid>`). */
  admissionId: string;
  admit: AdmitOptions;
  /** The run's existing task: it may move only while no session of it ran or may still come up (hasSession). */
  existingTaskId?: string;
  /** The session id the caller minted for the run: a host it moves to must take one. */
  preassignedSessionId?: string;
  /** The caller pins the host. */
  keepHost?: boolean;
}

/** How many hosts one run tries after its own (each a placement read and an admission). */
const MAX_TRIES = 8;

/**
 * How long the search for another host may take in all (WALNUT_ROUTINE_PLACE_MS): a routine's
 * delivery waits on it, so a host that does not answer never holds it longer. Past it the run
 * keeps the named host's refusal (its capacity wait).
 */
export function placementBudgetMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.WALNUT_ROUTINE_PLACE_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 60_000) : 12_000;
}

class PlacementTimeout extends Error {}

/** Work that needs a Mac's tools and cannot move to one at all (it is not portable, or keeps its host): why.
 *  Never leaves this module (admitRoutineLaunch catches it and throws its own words), so it carries no
 *  code: listed in tests/core/uncoded-error-classes.json beside PlacementTimeout. */
class MacCannotMove extends Error {}

/** `work`, or a PlacementTimeout once `deadline` passed; `late` gets a result that came after it. */
async function bounded<T>(work: Promise<T>, deadline: number, what: string, late?: (value: T) => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { timedOut = true; reject(new PlacementTimeout(`${what} took longer than the placement budget`)); }, Math.max(0, deadline - Date.now()));
      timer.unref?.();
    })]);
  } finally {
    if (timer) clearTimeout(timer);
    if (timedOut) void work.then((v) => late?.(v), () => undefined);
  }
}

/**
 * Whether a run that would start on `from` needs a Mac's tools there, a server that is no Mac, and
 * how sure that is: read from its own instructions (they are its launch), or, when those are not
 * read within the budget, from its message as words only (it carries a batch of mail and history).
 */
async function macNeedOf(launch: RoutineLaunch, from: string, deadline: number): Promise<MacToolsNeed | null> {
  if (!macToolsMustLeave(from)) return null;
  const text = await bounded(requirementsOf(launch), deadline, 'reading what the run needs').catch((err: unknown) => {
    log.cron.warn('routine placement: its instructions were not read in time; its message is read as words only', { jobId: launch.jobId, error: err instanceof Error ? err.message : String(err) });
    return null;
  });
  return text === null ? macToolsNeed(launch.message, launch.cwd, [], '') : macToolsNeed(text, launch.cwd, [], text);
}

/**
 * Admit a routine's run: on the host its launch names, else (that host full, or for an automatic
 * run unavailable, and the work portable) on the host placement picks that passes hostBlocker and
 * admits it. An unavailable host is never admitted on, so a run kept there is refused with a
 * HostsFullError saying why (no slot words) and waits like one on a full host. Throws the named
 * host's refusal when nothing else takes it, or when the search ran past placementBudgetMs (a slot
 * taken after that is given back). Work that needs a Mac's tools: the header.
 */
export async function admitRoutineLaunch(
  launch: RoutineLaunch, opts: AdmitRoutineOpts, deps: RunPlacementDeps = defaultRunPlacementDeps(),
): Promise<RoutineAdmission> {
  const from = keyOf(launch.host);
  // A person's start goes to the host it names whatever it is doing (its errors are theirs to read).
  let deadline = Date.now() + placementBudgetMs();
  const mac = await macNeedOf(launch, from, deadline);
  let macNote: string | undefined;
  if (mac) {
    const head = macToolsHead(mac.why);
    const notHere = new HostsFullError(`Not started: ${head}`, { taskId: opts.admissionId, host: from, label: thisMachineLabel(), reason: head });
    let because: string | NoMacHostError;
    try {
      if (opts.keepHost) throw new MacCannotMove('its retry keeps the host of its first attempt');
      return await searchElsewhere(launch, opts, deps, from, notHere, false, deadline, mac);
    } catch (err) {
      if (err instanceof PlacementTimeout) {
        // A capacity wait: its replay looks for a Mac again.
        if (mac.strong) throw notHere;
        because = 'no Mac could be chosen within the placement budget';
      } else if (err instanceof NoMacHostError) {
        // run-start-deps.ts: it waits for one (capable-host-wait.ts), or the run fails.
        if (mac.strong) throw err;
        because = err;
      } else if (err instanceof HostsFullError && !mac.strong) {
        // The Mac is full: words alone do not hold the run for it.
        because = `${err.detail.label ?? err.detail.host} has no room (${err.detail.reason})`;
      } else if (err instanceof MacCannotMove) {
        // It may neither stay nor move: it fails, with both reasons (no wait would ever start it).
        if (mac.strong) throw new Error(`Not started: ${head} It cannot move to a Mac: ${errClause(err)}.`);
        because = err.message;
      } else throw err;
    }
    // Its words alone asked for a Mac and none takes it: it runs as any run, saying so.
    macNote = macLackSentence(mac.why, thisMachine(), because);
    launch = { ...launch, message: `${macNote}\n\n${launch.message}` };
    log.cron.info('routine placement: Mac-tools work runs on a server that is no Mac, saying so', { jobId: launch.jobId, note: macNote });
    deadline = Date.now() + placementBudgetMs();
  }
  const macTried = !!macNote;
  const down = opts.admit.automatic && from !== LOCAL_HOST
    ? await bounded(deps.unavailable(from), deadline, 'reading whether its host answers').catch((err: unknown) => {
      // Not known: the start goes on as before.
      log.cron.debug('routine placement: whether its host answers is not known', { host: from, error: err instanceof Error ? err.message : String(err) });
      return null;
    })
    : null;
  let refused: HostsFullError;
  if (down) {
    refused = new HostsFullError(`Not started: ${down.label} cannot take it (${down.reason}).`, { taskId: opts.admissionId, host: from, label: down.label, reason: down.reason });
  } else {
    try {
      return { launch, release: await deps.admit(opts.admissionId, from, opts.admit), host: from, moved: false, ...(macNote ? { reason: macNote } : {}) };
    } catch (err) {
      if (!(err instanceof HostsFullError)) throw err;
      refused = err;
    }
    deadline = Date.now() + placementBudgetMs();
  }
  if (opts.keepHost) throw refused;
  try {
    return await searchElsewhere(launch, opts, deps, from, refused, !!down, deadline, null, macTried);
  } catch (err) {
    if (!(err instanceof PlacementTimeout)) throw err;
    log.cron.warn('routine placement: the search for another host ran out of time; the run keeps its host', { host: from, jobId: launch.jobId, why: refused.detail.reason, error: err.message });
    throw refused;
  }
}

async function searchElsewhere(
  launch: RoutineLaunch, opts: AdmitRoutineOpts, deps: RunPlacementDeps, from: string, refused: HostsFullError, unavailable: boolean, deadline: number,
  /** It needs a Mac's tools and may not stay on `from` (mac-tools-place.ts): only a Mac takes it. */
  mac: MacToolsNeed | null = null,
  /** A Mac was looked for already and none takes it: any host may (its message says so). */
  macTried = false,
): Promise<RoutineAdmission> {
  // A task that has a session keeps its host: its conversation is there, or a spawn whose outcome is unknown.
  if (opts.existingTaskId && await bounded(deps.hasSession(opts.existingTaskId), deadline, 'reading its sessions').catch((e: unknown) => {
    if (e instanceof PlacementTimeout) throw e;
    return true;
  })) {
    if (mac) throw new MacCannotMove('its task already has a session where it is');
    throw refused;
  }
  const portable = await bounded(portableWorkOf(launch, from, deps, { macTried }), deadline, 'reading what the run needs');
  if ('stays' in portable) {
    if (mac) throw new MacCannotMove(portable.stays);
    log.cron.debug('routine placement: the run keeps its host', { host: from, jobId: launch.jobId, refused: refused.detail.reason, why: portable.stays });
    throw refused;
  }
  // Work leaving a host that is asleep goes only to a host that stays up (fleet tag always-on,
  // hosts/capabilities.ts): a laptop could sleep the same way. A full host's work goes anywhere it fits.
  const work: PortableWork = unavailable
    ? { ...portable.work, tags: [...new Set([...portable.work.tags, ALWAYS_ON_TAG])] }
    : portable.work;
  const tried = new Map<string, string>([[from, mac ? refused.detail.reason : unavailable ? refused.detail.reason : 'it is the full host']]);
  for (let round = 0; round < MAX_TRIES; round++) {
    const decision = await bounded(deps.place({
      defaultHost: from === LOCAL_HOST ? '' : from, text: portable.text, cwd: launch.cwd, toolsOnly: true,
      // Its instructions are its launch: a Mac-only command there is strong evidence.
      launch: portable.text, ...(macTried ? { macTried: true } : {}),
      // Placement never keeps the work on a host that cannot take it now.
      ...(unavailable ? { unavailable: refused.detail.reason } : {}),
      eligible: async (host) => tried.get(host) ?? hostBlocker(host, work, launch, opts, deps),
    }), deadline, 'choosing a host').catch((err: unknown) => {
      if (err instanceof PlacementTimeout) throw err;
      // No Mac can take it now: the caller waits for one or says so (the header).
      if (mac && err instanceof NoMacHostError) throw err;
      log.cron.warn('routine placement: no host could be chosen', { error: err instanceof Error ? err.message : String(err) });
      return null;
    });
    // Words alone asked for a Mac and placement found none: the caller runs it here, saying why.
    if (mac && decision?.noMac) throw decision.noMac;
    if (!decision?.moved) break;
    const to = keyOf(decision.host);
    if (tried.has(to)) break;
    const cwd = await bounded(mapWalnutHomeCwd(launch.cwd, from, to, deps), deadline, 'mapping its folder').catch((e: unknown) => {
      if (e instanceof PlacementTimeout) throw e;
      return null;
    });
    if (!cwd) {
      tried.set(to, 'its Walnut home is not known');
      continue;
    }
    let release: (holdMs?: number) => void;
    try {
      // An admission that answers after the budget is given back at once.
      release = await bounded(deps.admit(opts.admissionId, to, opts.admit), deadline, `admitting it on ${to}`, (late) => late());
    } catch (err) {
      if (!(err instanceof HostsFullError)) throw err;
      // The Mac it needs is full: it waits for a slot there (its capacity wait), as a start does.
      if (mac) throw err;
      // Filled up between placement's reading and its slot lock: the next host.
      tried.set(to, `it filled up first (${err.detail.reason})`);
      continue;
    }
    // From here the slot is held: every way out but the return gives it back.
    let gone: string | null;
    try {
      gone = await bounded(deps.ensureDir(cwd, to), deadline, `making ${cwd} on ${to}`)
        .then(() => null, (e: unknown) => {
          if (e instanceof PlacementTimeout) throw e;
          return `its folder could not be made (${e instanceof Error ? e.message : String(e)})`;
        });
      // The link may have dropped while the slot was taken and the folder made.
      gone ??= to !== LOCAL_HOST && !await bounded(deps.connected(to), deadline, 'checking its link').catch((e: unknown) => {
        if (e instanceof PlacementTimeout) throw e;
        return false;
      }) ? 'it disconnected' : null;
    } catch (err) {
      release();
      throw err;
    }
    if (gone) {
      release();
      tried.set(to, gone);
      continue;
    }
    const placed: RoutineLaunch = { ...launch, cwd };
    if (to === LOCAL_HOST) delete placed.host;
    else placed.host = to;
    const view = decision.hosts.find((h) => h.host === to);
    const reason = mac ? decision.reason
      : `${refused.detail.label ?? from} ${unavailable ? 'cannot take it' : 'has no room'} (${refused.detail.reason}); ${view?.label ?? (to === LOCAL_HOST ? thisMachine() : to)} has room`
      + (view ? ` (${view.running} of ${view.runningLimit} slots taken)` : '');
    log.cron.info('routine placement: the run starts on another host', { from, to, jobId: launch.jobId, what: work.what, cwd, reason });
    return { launch: placed, release, host: to, moved: true, reason };
  }
  // Placement kept it on its own host: no Mac took it (each one's why is in the log above).
  if (mac) throw new NoMacHostError(`Not started: ${macToolsHead(mac.why)} No Mac could take it now.`, [], [], mac.why);
  throw refused;
}
