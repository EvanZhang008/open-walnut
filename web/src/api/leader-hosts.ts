/**
 * The switchable leader in Settings > Remote Hosts (GET /api/leader-hosts, server: src/web/routes/leader-hosts.ts and
 * src/core/leader/switch/hosts-view.ts). Facts only; the words are leader-hosts-model.ts's.
 */
import { apiGet, apiPost } from './client';

export type ReadinessKey = 'permit' | 'witnesses-here' | 'copy' | 'witnesses-there' | 'run' | 'caught-up' | 'sessions' | 'way-back' | 'other';
export type ReadinessState = 'checking' | 'ready' | 'refused' | 'not-yet' | 'waits';

export interface ReadinessFacts {
  permitState?: string;
  answered?: number;
  of?: number;
  need?: number;
  naming?: number;
  alone?: number;
  landedAgoS?: number | null;
  drift?: number;
  freeBytes?: number | null;
  needBytes?: number;
  version?: string;
  ourVersion?: string;
  catchUpMs?: number;
  budgetMs?: number;
  windowMs?: number;
  moves?: number;
  liveTurns?: number;
  liveIdle?: number;
  ends?: Array<{ title: string; why: string }>;
  relayNeeded?: boolean;
  relayCommit?: boolean;
  oldMachine?: string;
}

export interface ReadinessRow { key: ReadinessKey; state: ReadinessState; facts?: ReadinessFacts; why?: string }

export interface ReadinessCheck {
  id: string;
  host: string;
  machine: string;
  startedAt: number;
  finishedAt?: number;
  rows: ReadinessRow[];
  verdict?: 'ready' | 'one-way' | 'refused';
}

export interface CopyFacts {
  host: string | null;
  dir: string;
  held?: { batch: number; takenAt: string } | null;
  underWay?: { since: number; stagedBytes?: number; sentBytes?: number; applying?: boolean };
  lastFailure?: { at: number; reason: string };
  unreachable?: boolean;
  landedAt?: number;
  behindS: number | null;
}

export interface WitnessFacts {
  answered: number;
  of: number;
  need: number;
  naming: number;
  unconfirmed: Array<{ id: string; since: number | null }>;
  at: number;
  error?: string;
}

export interface WitnessPlace { id: string; host?: string; here?: boolean; doorHost?: string; relays?: number; /** Its door is the paired Cloud companion's. */ companion?: true }

/** A stop of the standby copy: stopped (the read back showed no takeover), or not, with why (nothing was stopped). */
export type StandbyStopResult =
  | { stopped: true; host: string | null; at: number; readBack: string | null }
  | { stopped: false; host: string | null; at: number; code: string; why: string; step?: string; takeoverTurnedOff: boolean };

/**
 * The automatic takeover's last read back after this server turned it off (core/leader/switch/standby-stop.ts): the
 * standby's watch showed it will not start one (`readBack`: that check's time), or not yet, with why.
 */
export type TakeoverOffResult =
  | { confirmed: true; host: string | null; at: number; readBack: string | null; turnedOff: boolean }
  | { confirmed: false; host: string | null; at: number; code: string; why: string; step?: string; turnedOff: boolean };

/** What a running switch needs of a host row: it goes there, and/or the host keeps these witnesses (ids). */
export interface HostNeed { target?: true; witnesses: string[] }
export interface HostRole { machine?: string; role: 'standby' | null; switchTarget: boolean }

/** A place a witness may be kept (core/leader/switch/setup-plan.ts). */
export interface SetupPlace {
  key: string;
  kind: 'host' | 'companion';
  label: string;
  host?: string;
  machine?: string | null;
  url?: string;
  /** This server reaches it before its first lead. */
  beforeLead: boolean;
  /** Why it cannot be picked; null: it can. */
  why: string | null;
}

export interface SetupInitResult { witness: string; ok: boolean; made?: boolean; joined?: boolean; error?: string }

/** A setup saved from this page (core/leader/switch/setup-record.ts). */
export interface SetupRecord {
  v: 1;
  host: string;
  machine: string;
  savedAt: number;
  witnesses: Array<{ id: string; at: string }>;
  init?: { at: number; ok: boolean; results: SetupInitResult[]; why?: string };
  initRunning?: boolean;
  /** How the witnesses' setup goes on after the restart (core/leader/switch/setup-follow.ts). */
  follow?: SetupFollow;
}

/** `waiting`: the next try at `nextAt`; `stopped`: it tried its last (once this Walnut led), at `stoppedAt`. */
export interface SetupFollow { state: 'off' | 'running' | 'waiting' | 'stopped'; tries: number; nextAt: number | null; stoppedAt: number | null }

export interface SetupView {
  record: SetupRecord | null;
  permitLoaded: boolean;
  canRestart: boolean;
  startedAt: number;
  places?: SetupPlace[];
  homeBytes?: number | null;
}

export type SetupRowKey = 'walnut' | 'room' | 'copy-link' | 'witnesses-there' | 'first-lead' | 'way-back';

export interface SetupRow {
  key: SetupRowKey;
  /** `note`: said, and the save goes ahead anyway. */
  state: 'ready' | 'refused' | 'checking' | 'note';
  facts?: { version?: string; ourVersion?: string; homeBytes?: number; needBytes?: number; freeBytes?: number; readAt?: number; count?: number; of?: number; need?: number; empty?: number; kept?: string[]; hostKey?: string };
  why?: string;
}

export interface SetupCheck { host: string; at: number; rows: SetupRow[]; ready: boolean; problems: string[] }

export type SwitchStep = 'preflight' | 'handover' | 'stop-source' | 'wait-target' | 'hand-off' | 'done' | 'cancel' | 'restore' | 'start-source' | 'rolled-back';

/** The switch from this home, as the source job's record has it (core/leader/switch/window-switch.ts). */
export interface WindowSwitch {
  id: string;
  /** The machine it goes to, and its host row. */
  to: string;
  host: string | null;
  step: SwitchStep;
  /** Its job holds its lock now. */
  running: boolean;
  /** A cancel still rolls it back. */
  cancellable: boolean;
  /** The witnesses took the new leader's record: from here only forward. */
  committed: boolean;
  cancelAsked: boolean;
  startedAt: string;
  startedBy: { machine: string; via: 'cli' | 'forwarded' | 'window' } | null;
  rollbackWhy: string | null;
  /** When a cancel asked after this machine's final mark was asked: too late, the switch went on (older servers: absent). */
  cancelTooLate?: string | null;
  /** The job's own refusal, as it wrote it: nothing changed. */
  refused: string | null;
  last: { step: string; at: string; note?: string } | null;
  /** When the old leader's server began its switch stop: Walnut is down from then (older servers: absent). */
  stoppedAt?: string | null;
}

/** Whether the window offers a start (or, before a switch's commit, a resume) on a host: null, or why not. */
export interface SwitchGate { host: string; refusal: { code: string; why: string } | null }

export interface LeaderHostsFacts {
  on: boolean;
  canAct?: boolean;
  at?: number;
  section?: {
    ok: boolean; problem?: string; relayCommit: boolean; takeover: { afterS: number; maxBehindS: number } | null;
    /** Why this window may not turn the automatic takeover on (core/leader/switch/takeover-window.ts); absent from an older server. */
    takeoverRefusal?: 'no-standby' | 'unchecked' | 'one-way' | null;
    /** What the standby's copy has of the wait and limit while the takeover is on: `standby` null when not known; `savedAt` a page's save it has not taken yet (absent from an older server). */
    takeoverInUse?: { standby: TakeoverLimits | null; savedAt: number | null } | null;
  };
  /** `host`: this server's own host row, if the config has one; `atCaller`: the caller sits at this server's machine
   * (absent from an older server: `canAct` said it). */
  here?: { machine: string | null; name: string; host?: string | null; label?: string | null; atCaller?: boolean; leads: boolean; permit: { state: string; mayAct: boolean; remainingMs: number; /** The machine the witnesses named when this server lost the permission. */ lostTo?: string } | null };
  standby?: CopyFacts | null;
  witnesses?: WitnessFacts | null;
  witnessPlaces?: WitnessPlace[];
  hosts?: Record<string, HostRole>;
  check?: ReadinessCheck | null;
  setup?: SetupView;
  /** Absent from a server older than the window's switch. */
  switch?: WindowSwitch | null;
  switchOffer?: SwitchGate | null;
  switchResume?: SwitchGate | null;
  /** A server where the leader is away (the cloud companion): the standby watch's newest reading here (core/leader/switch/watch-view.ts). */
  away?: AwayFacts;
  /** The automatic takeover that made this home the leader, while it is the last change of leader (hosts-view.ts takenOverOf). */
  takenOver?: TakenOverFacts | null;
  /** While a switch runs from this home: each host row it needs (switch-host-needs.ts); the server refuses their edits. */
  switchNeeds?: Record<string, HostNeed> | null;
  /** The last stop of the standby copy asked of this server since it started (core/leader/switch/standby-stop.ts). */
  standbyStop?: StandbyStopResult | null;
  takeoverOff?: TakeoverOffResult | null;
  /** The confirm's lists for the last ready check's host (core/leader/switch/switch-plan.ts); absent from an older server. */
  switchPlan?: SwitchPlanFacts | null;
  /** On the new leader: the switch by hand that made it lead, for a day (switch-plan.ts); absent from an older server. */
  switched?: SwitchedFacts | null;
}

/** Where a plugin goes in a switch: with the main Walnut, staying on its host, or to confirm once a host reports it. */
/** `attention`: on, but not running here now; `why` says why. */
export interface PluginPlan { id: string; name: string; group: 'moves' | 'stays' | 'confirm' | 'attention'; /** null: this machine. */ host: string | null; automatic?: true; why?: string }

export interface SwitchPlanFacts {
  host: string;
  checkId: string;
  plugins: PluginPlan[];
  /** Live sessions that stay: the hosts running them, and how many run on this machine outside the data folder. */
  sessions: { hosts: string[]; here: number };
}

export interface SwitchedFacts {
  id: string;
  from: string;
  fromHost: string | null;
  ledAt: string;
  downtimeMs: number | null;
  sessions: { moved: number; ended: Array<{ title: string; why: string }>; hosts: string[] };
  agents: { moved: number; of: number; waiting: number; stayed: Array<{ title: string; why: string }> } | null;
  plugins: PluginPlan[];
  copyBack: { host: string | null; state: 'waits' | 'sending' | 'landed'; unreachable: boolean } | null;
}

/** The standby watch's newest note one server read (core/leader/switch/watch-view.ts AwayWatch); times in ms. */
export interface AwayWatch {
  machine: string;
  state: 'off' | 'watching' | 'gone' | 'waiting-for-person' | 'started' | 'given-up' | string;
  at: number;
  why?: string;
  leader?: string;
  gone?: boolean;
  goneForMs?: number;
  answered?: number;
  of?: number;
  needed?: number;
}

export interface AwayFacts {
  readAt: number;
  /** This server keeps a witness of this Walnut: only then can a watch's note reach it. */
  keeps: boolean;
  watch: AwayWatch | null;
  stale: boolean;
  unread?: string;
}

export interface TakenOverFacts {
  id: string;
  from: string;
  to: string;
  ledAt: string;
  /** The moment the copy stops at, by the old leader's clock ('' unknown). */
  takenAt: string;
  behindAtMostMs?: number;
  byHand: boolean;
}

/** The facts this window read last, by any part of it (Remote Hosts, Phones & Cloud): null before the first answer. */
let lastRead: LeaderHostsFacts | null = null;

/**
 * The last answer of GET /api/leader-hosts in this window: a part that opens names the main Walnut's machine from it
 * at once (never "This Mac" first when it runs elsewhere), until its own read answers.
 */
export function lastLeaderHostsFacts(): LeaderHostsFacts | null {
  return lastRead;
}

const readListeners = new Set<() => void>();

/** Called each time a new answer is stored (useSyncExternalStore's subscribe); returns the way to stop. */
export function subscribeLeaderHostsFacts(listener: () => void): () => void {
  readListeners.add(listener);
  return () => { readListeners.delete(listener); };
}

export async function fetchLeaderHosts(): Promise<LeaderHostsFacts> {
  // An older server has no such route: 404 is expected there, not an error to log.
  const f = await apiGet<LeaderHostsFacts>('/api/leader-hosts', undefined, { timeoutMs: 15_000, quietStatuses: [404], priority: 'low' });
  // An older answer that came back late (two reads crossed) never draws over a newer one: the context's own rule
  // (LeaderHostsContext.tsx), so the fold of the own host row cannot flip back.
  if (!(lastRead?.at && f.at && f.at < lastRead.at && lastRead.at - f.at < 60_000)) {
    lastRead = f;
    for (const listener of [...readListeners]) listener();
  }
  return f;
}

export function startLeaderCheck(host: string): Promise<{ check: ReadinessCheck }> {
  return apiPost<{ check: ReadinessCheck }>('/api/leader-hosts/check', { host });
}

export function fetchLeaderCheck(): Promise<{ check: ReadinessCheck | null }> {
  return apiGet<{ check: ReadinessCheck | null }>('/api/leader-hosts/check', undefined, { timeoutMs: 10_000, priority: 'low' });
}

/** The setup's check (it asks the host for its Walnut's version, so it may take a few seconds). Changes nothing. */
export function checkSetup(host: string, witnesses: string[]): Promise<{ check: SetupCheck }> {
  return apiPost<{ check: SetupCheck }>('/api/leader-hosts/setup/check', { host, witnesses }, { timeoutMs: 60_000 });
}

export function saveSetup(host: string, witnesses: string[]): Promise<{ record: SetupRecord }> {
  return apiPost<{ record: SetupRecord }>('/api/leader-hosts/setup', { host, witnesses }, { timeoutMs: 60_000 });
}

export function restartForSetup(): Promise<{ restarting: boolean }> {
  return apiPost<{ restarting: boolean }>('/api/leader-hosts/setup/restart', {});
}

export function retrySetupWitnesses(): Promise<{ record: SetupRecord }> {
  return apiPost<{ record: SetupRecord }>('/api/leader-hosts/setup/witnesses', {}, { timeoutMs: 240_000 });
}

export function retrySetupCopy(): Promise<{ started: boolean }> {
  return apiPost<{ started: boolean }>('/api/leader-hosts/setup/copy', {});
}

/** Undo a setup saved here while no witness was set up. `restart`: `now` (Walnut restarts), `needed` (quit and open it again), `none`. */
export function undoSetup(): Promise<{ undone: boolean; restart: 'now' | 'needed' | 'none'; why?: string }> {
  return apiPost<{ undone: boolean; restart: 'now' | 'needed' | 'none'; why?: string }>('/api/leader-hosts/setup/undo', {});
}

/**
 * Stop the standby copy (POST /setup/stop) kept on `host` (null: a folder on this machine): the takeover off, a read
 * back of its watch, then the copies stop. A read back that cannot show it safe answers 409 with the result; a copy
 * kept elsewhere by now answers 409 standby_moved and nothing is done.
 */
export function stopStandbyCopy(host: string | null): Promise<StandbyStopResult> {
  return apiPost<StandbyStopResult>('/api/leader-hosts/setup/stop', { host });
}

/**
 * Turn the automatic takeover off and read the standby back (409 takeover_unconfirmed until it confirms). `check`: read
 * back only, writing nothing (409 takeover_on when it is on again).
 */
export function turnTakeoverOff(host: string | null, o: { check?: boolean } = {}): Promise<TakeoverOffResult> {
  return apiPost<TakeoverOffResult>('/api/leader-hosts/setup/takeover-off', { host, ...(o.check ? { check: true } : {}) });
}

export interface TakeoverLimits { afterS: number; maxBehindS: number }

/** The page's choices (core/leader/switch/takeover-limits.ts). */
export const TAKEOVER_AFTER_CHOICES_S = [300, 600, 1800] as const;
export const TAKEOVER_MAX_BEHIND_CHOICES_S = [60, 300, 900] as const;

/** Change the automatic takeover's wait and/or copy limit (only while it is on: 409 takeover_off). */
export function saveTakeoverLimits(l: Partial<TakeoverLimits>): Promise<{ saved: TakeoverLimits; savedAt: number | null; changed: boolean }> {
  return apiPost<{ saved: TakeoverLimits; savedAt: number | null; changed: boolean }>('/api/leader-hosts/setup/takeover-limits', l, { timeoutMs: 20_000 });
}

/** Start the switch to a host row's machine: only on a ready readiness check of it from the last 10 minutes (else 409 with its code). */
export function startLeaderSwitch(host: string): Promise<{ switchId: string }> {
  return apiPost<{ switchId: string }>('/api/leader-hosts/switch', { host }, { timeoutMs: 30_000 });
}

/** Request cancellation: the job rolls the switch back at its next step if it still can. */
export function cancelLeaderSwitch(): Promise<{ restarted: boolean }> {
  return apiPost<{ restarted: boolean }>('/api/leader-hosts/switch/cancel', {}, { timeoutMs: 30_000 });
}

/** Resume a stopped switch: before its commit only past the start's gate; after it, finish it. */
export function resumeLeaderSwitch(): Promise<{ restarted: boolean }> {
  return apiPost<{ restarted: boolean }>('/api/leader-hosts/switch/resume', {}, { timeoutMs: 30_000 });
}
