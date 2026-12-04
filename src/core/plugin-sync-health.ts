/**
 * Per-plugin sync health: what the last ticks did, and what a failure means.
 *
 * Two readers, one writer. The sync loop in web/server.ts records every tick's
 * outcome here; the connection route (GET /api/integrations/:id/connection)
 * shows it next to the plugin's own account status, and the loop itself asks
 * `decideSyncFailureNotice` what to tell the human.
 *
 * The decision is the point of this module. Before it, every failure was "one
 * more consecutive failure" and the fifth one produced a card saying "run the
 * auth command", whether the cause was a revoked token or Microsoft's token
 * endpoint being down for twenty minutes (2026-09-11: eighteen such cards from a
 * transient outage, with a valid refresh token the whole time). A plugin that
 * classifies its errors (`authKind`, see PluginAuthFailure) now gets:
 *   - 'sign-in-required' → tell the human ONCE, immediately, with a Sign in
 *     button; retrying cannot fix a dead credential.
 *   - unclassified → stay quiet until such failures have repeated
 *     (REPEATING_THRESHOLD of them in the streak), then say sync keeps failing.
 *   - 'unreachable' (the plugin's tag, or a network-shaped failure it left
 *     untagged: plugin-sync-streak.ts) → stay quiet until the provider has not
 *     answered for UNREACHABLE_CARD_AFTER_MS of awake time, then say so and that
 *     sync keeps retrying. No sign-in advice. A network that drops for minutes (a
 *     VPN that reconnects, a laptop off its network) is nothing anyone can fix, so
 *     a five-tick streak of it is no Walnut Health error (2026-12-02: socket
 *     hang-ups and ENOTFOUND for six minutes raised the background-errors alarm).
 *     The streak's start is kept on disk, so a restart does not reset the wait.
 *   - 'not-configured' → point at Settings, once.
 * Success clears the streak and the card lifecycle (publishRecovery) does the rest.
 */
import { pluginAuthFailureOf, type PluginAuthFailureKind, type PluginConnectionStatus } from './integration-types.js';
import { awakeBetween } from '../lib/sleep-ledger.js';
import { syncFailureKindOf, readKeptStreaks, writeKeptStreaks, type KeptStreaks } from './plugin-sync-streak.js';

export interface PluginSyncHealth {
  /** ISO time of the last tick that completed. */
  lastOkAt?: string;
  /** ISO time of the last tick that threw. */
  lastFailureAt?: string;
  /** First line of the last failure, for the Settings panel. */
  lastError?: string;
  /** The kind of the last failure (the plugin's tag, or unreachable for a network-shaped one). */
  lastFailureKind?: PluginAuthFailureKind;
  consecutiveFailures: number;
  /** Untagged failures in a row (the plugin's own bugs, most likely); any other tick resets it. */
  otherFailures?: number;
  /** ISO time the provider stopped answering (kept on disk); cleared by any answer. */
  unreachableSince?: string;
  /** ISO time it was last seen not answering. */
  unreachableLastAt?: string;
}

/** How many untagged failures in a row before they become a card. */
export const REPEATING_THRESHOLD = 5;

/** How long (awake time) a provider may not answer before an UNREACHABLE streak becomes a card. */
export const UNREACHABLE_CARD_AFTER_MS = 2 * 60 * 60_000;

/**
 * An unreachable streak not seen for this long (awake time) is over: the next one starts
 * fresh. A plugin switched off for a week, or a Walnut that did not run over a weekend,
 * observed nothing, so it never counts as a week-long outage.
 */
export const UNREACHABLE_GAP_MS = 30 * 60_000;

/** How far `lastAt` may run ahead of the disk before it is written again (one write per this, not per tick). */
const LAST_AT_WRITE_EVERY_MS = 10 * 60_000;

const health = new Map<string, PluginSyncHealth>();

function entry(pluginId: string): PluginSyncHealth {
  let h = health.get(pluginId);
  if (!h) {
    h = { consecutiveFailures: 0 };
    health.set(pluginId, h);
  }
  return h;
}

/** The streaks as on disk. Nothing is written until the last run's are restored (restoreSyncStreaks). */
const kept: KeptStreaks = {};
let restored = false;

function keep(pluginId: string, h: PluginSyncHealth): void {
  const before = kept[pluginId];
  if (h.unreachableSince && h.unreachableLastAt) {
    if (before?.since === h.unreachableSince
      && Date.parse(h.unreachableLastAt) - Date.parse(before.lastAt) < LAST_AT_WRITE_EVERY_MS) return;
    kept[pluginId] = { since: h.unreachableSince, lastAt: h.unreachableLastAt };
  } else {
    if (!before) return;
    delete kept[pluginId];
  }
  if (restored) void writeKeptStreaks(kept);
}

function endUnreachable(pluginId: string, h: PluginSyncHealth): void {
  if (!h.unreachableSince) return;
  delete h.unreachableSince;
  delete h.unreachableLastAt;
  keep(pluginId, h);
}

export function recordSyncSuccess(pluginId: string, at: Date = new Date()): PluginSyncHealth {
  const h = entry(pluginId);
  h.lastOkAt = at.toISOString();
  h.consecutiveFailures = 0;
  h.otherFailures = 0;
  delete h.lastFailureKind;
  endUnreachable(pluginId, h);
  return h;
}

export function recordSyncFailure(
  pluginId: string,
  err: unknown,
  at: Date = new Date(),
  awakeMs: (from: number, to: number) => number = awakeBetween,
): PluginSyncHealth {
  const h = entry(pluginId);
  const kind = syncFailureKindOf(err);
  const message = err instanceof Error ? err.message : String(err);
  const iso = at.toISOString();
  h.lastFailureAt = iso;
  h.lastError = message.split('\n')[0].slice(0, 300);
  h.consecutiveFailures += 1;
  if (kind) h.lastFailureKind = kind;
  else delete h.lastFailureKind;
  h.otherFailures = kind === undefined ? (h.otherFailures ?? 0) + 1 : 0;
  if (kind !== 'unreachable') {
    // The provider answered (an error is an answer): whatever outage there was is over.
    endUnreachable(pluginId, h);
    return h;
  }
  const last = h.unreachableLastAt ? Date.parse(h.unreachableLastAt) : NaN;
  if (!h.unreachableSince || !Number.isFinite(last) || awakeMs(last, at.getTime()) > UNREACHABLE_GAP_MS) {
    h.unreachableSince = iso;
  }
  h.unreachableLastAt = iso;
  keep(pluginId, h);
  return h;
}

/**
 * Take back the streaks a previous run kept, so a restart does not reset an outage's wait.
 * Called once when sync polling starts, with the plugins this run has: one removed since
 * is dropped. A plugin that already synced fine in this run keeps its clean record; one
 * already failing keeps the earlier start; the gap rule ends a streak seen too long ago
 * on its next failure.
 */
export async function restoreSyncStreaks(pluginIds: readonly string[]): Promise<void> {
  const onDisk = await readKeptStreaks();
  for (const id of pluginIds) {
    const k = onDisk[id];
    if (!k) continue;
    const h = entry(id);
    if (h.lastOkAt || (h.consecutiveFailures > 0 && !h.unreachableSince)) continue; // answered in this run
    if (!h.unreachableSince || Date.parse(k.since) < Date.parse(h.unreachableSince)) h.unreachableSince = k.since;
    if (!h.unreachableLastAt) h.unreachableLastAt = k.lastAt;
  }
  for (const k of Object.keys(kept)) delete kept[k];
  for (const [id, h] of health) {
    if (h.unreachableSince && h.unreachableLastAt) kept[id] = { since: h.unreachableSince, lastAt: h.unreachableLastAt };
  }
  restored = true;
  await writeKeptStreaks(kept);
}

export function getSyncHealth(pluginId: string): PluginSyncHealth | undefined {
  const h = health.get(pluginId);
  return h ? { ...h } : undefined;
}

/** Test seam. */
export function _resetSyncHealthForTesting(opts: { restart?: boolean } = {}): void {
  health.clear();
  for (const k of Object.keys(kept)) delete kept[k];
  // A restart: nothing is written until restoreSyncStreaks runs.
  restored = !opts.restart;
}

export type SyncFailureNoticeLevel = 'none' | 'sign-in' | 'not-configured' | 'repeating';

export interface SyncFailureNotice {
  level: SyncFailureNoticeLevel;
  /** Human title for the card. */
  title: string;
  /** One or two human sentences. */
  body: string;
  /** Button the card carries; the sign-in and config cases open the plugin's own page in Apps, where its settings and sign-in are. */
  action?: { label: string; to: string };
  /** The provider's own code, for the log line only. */
  code?: string;
  /** Set when only the person can fix it (audience.ts): the card reaches them; otherwise Walnut Health. */
  needsYou?: 'sign-in';
}

/** Where the console shows a plugin's account link and config: its page in Apps. */
export function pluginSettingsPath(pluginId: string): string {
  return `/apps?plugin=${encodeURIComponent(pluginId)}`;
}

/** How long an unreachable streak has gone on, in awake time; null when its start is unknown. */
function unreachableFor(
  health: Pick<PluginSyncHealth, 'unreachableSince'>,
  now: number,
  awakeMs: (from: number, to: number) => number,
): number | null {
  const since = health.unreachableSince ? Date.parse(health.unreachableSince) : NaN;
  return Number.isFinite(since) ? awakeMs(since, now) : null;
}

/** "about 3 hours", "45 minutes": how long, for a person. */
function spoken(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 90) return `${min} minutes`;
  return `about ${Math.round(min / 60)} hours`;
}

/**
 * What this failure should become for the human, given the streak so far.
 * Pure: the caller records the failure first (recordSyncFailure) and passes the
 * updated health in.
 */
export function decideSyncFailureNotice(
  pluginName: string,
  pluginId: string,
  err: unknown,
  health: Pick<PluginSyncHealth, 'consecutiveFailures' | 'otherFailures' | 'unreachableSince'>,
  now: number = Date.now(),
  awakeMs: (from: number, to: number) => number = awakeBetween,
): SyncFailureNotice {
  const auth = pluginAuthFailureOf(err);
  const raw = err instanceof Error ? err.message : String(err);
  const firstLine = raw.split('\n')[0].slice(0, 300);
  const to = pluginSettingsPath(pluginId);

  if (auth?.authKind === 'sign-in-required') {
    return {
      level: 'sign-in',
      title: `${pluginName} needs you to sign in again`,
      body: `${pluginName} could not renew its credential${auth.authCode ? ` (${auth.authCode})` : ''}. `
        + 'Sync is paused until you sign in; retrying will not fix this.'
        + (auth.authHint ? ` ${auth.authHint}` : ''),
      // A hint says the sign-in is a step Walnut cannot run, so no button pretends to.
      ...(auth.authHint ? {} : { action: { label: 'Sign in', to } }),
      needsYou: 'sign-in',
      ...(auth.authCode ? { code: auth.authCode } : {}),
    };
  }

  if (auth?.authKind === 'not-configured') {
    return {
      level: 'not-configured',
      title: `${pluginName} is not set up yet`,
      body: firstLine,
      action: { label: 'Open Settings', to },
      needsYou: 'sign-in',
    };
  }

  const none: SyncFailureNotice = { level: 'none', title: '', body: '' };
  const code = auth?.authCode ? { code: auth.authCode } : {};
  if (syncFailureKindOf(err) === 'unreachable') {
    // Judged by how long the provider has not answered, not by the tick count: a
    // streak that mixes kinds counts each kind on its own clock.
    const lasted = unreachableFor(health, now, awakeMs);
    if (lasted === null || lasted < UNREACHABLE_CARD_AFTER_MS) return none;
    return {
      level: 'repeating',
      title: `${pluginName} sync keeps failing`,
      // Not "your sign-in is fine": an address that never resolves can be a setting.
      body: `${pluginName} has not been reachable for ${spoken(lasted)}. `
        + "Check this machine's network or VPN, or the plugin's settings; sync keeps retrying on its own.",
      action: { label: 'Open Settings', to },
      ...code,
    };
  }
  // Older callers pass only the tick count: then every failure counts.
  const others = health.otherFailures ?? health.consecutiveFailures;
  if (others < REPEATING_THRESHOLD) return none;
  return {
    level: 'repeating',
    title: `${pluginName} sync keeps failing`,
    body: `${others} sync attempts in a row have failed: ${firstLine}`,
    ...code,
  };
}

/**
 * Whether a repeating full-reconcile failure deserves its own card right now.
 *
 * The full comparison failing is its own condition only while the regular
 * (delta) sync works: then "full sync keeps failing" is the one thing wrong.
 * While the delta loop is mid-streak, the plugin's account or network is what
 * is broken, that card (sign-in, unreachable, repeating) already says so, and
 * a second card under the same recovery key reports the same cause twice
 * (2026-10-05: an expired sign-in showed as "sync keeps failing" AND "full
 * sync keeps failing"). The reconcile card is raised again on a later
 * escalation once the delta loop is healthy and the full pull still fails.
 */
export function reconcileCardWanted(
  reconcile: { status: string; escalate?: boolean },
  health: Pick<PluginSyncHealth, 'consecutiveFailures'> | undefined,
): boolean {
  if (reconcile.status !== 'failed' || !reconcile.escalate) return false;
  return (health?.consecutiveFailures ?? 0) === 0;
}

/** Per-plugin memory of whether the sign-in card is up (the loop owns one per plugin). */
export interface ConnectionWatch {
  noticed: boolean;
}

/**
 * The sign-in card can be due while sync still SUCCEEDS: the refresh token is
 * dead but the access token in hand has an hour left. The failure path above
 * never sees that. So after a good tick the loop asks the plugin's connection
 * status and this decides: raise the card once when the state says
 * sign-in-required, and retire it (recover) when the state leaves it again
 * (the human signed in). 'signing-in' is neither: the card stays up until the
 * flow completes.
 */
export function decideConnectionNotice(
  pluginName: string,
  pluginId: string,
  status: Pick<PluginConnectionStatus, 'state' | 'detail'> | null,
  watch: ConnectionWatch,
): { notice?: SyncFailureNotice; recovered: boolean } {
  if (!status) return { recovered: false };
  if (status.state === 'sign-in-required') {
    if (watch.noticed) return { recovered: false };
    watch.noticed = true;
    return {
      recovered: false,
      notice: {
        level: 'sign-in',
        title: `${pluginName} needs you to sign in again`,
        body: status.detail?.trim()
          || `${pluginName} could not renew its credential. Sign in again before sync stops.`,
        action: { label: 'Sign in', to: pluginSettingsPath(pluginId) },
        needsYou: 'sign-in',
      },
    };
  }
  if (status.state === 'signing-in') return { recovered: false };
  if (watch.noticed) {
    watch.noticed = false;
    return { recovered: true };
  }
  return { recovered: false };
}

/**
 * One warn line per failure streak for each kind of sync card.
 *
 * A failing sync republishes its card every time the 60 s absorber window
 * opens, so a line logged at warn whenever a publish went through was one warn
 * a minute for as long as the condition lasted (2026-11-15: an expired work
 * sign-in logged "sync: repeating" about 60 times an hour all morning, beside
 * the plugin's own lines that raised a log-spike alarm). The card already
 * carries the condition; the log needs it once, when the streak starts, and
 * the repeats are debug. A kind warns again only after its streak ends.
 *
 * Kinds are namespaced (`delta:<level>`, `reconcile`) so a delta success, which
 * does not end a full-reconcile streak, resets only its own kinds.
 */
export class StreakWarnings {
  private readonly warned = new Set<string>();

  /** The level for a notice line: warn the first time `kind` publishes in its streak, debug after. */
  levelFor(kind: string, published: boolean): 'warn' | 'debug' {
    if (!published || this.warned.has(kind)) return 'debug';
    this.warned.add(kind);
    return 'warn';
  }

  /** The streak of every kind starting with `prefix` ended: their next publish warns again. */
  reset(prefix: string): void {
    for (const kind of this.warned) if (kind.startsWith(prefix)) this.warned.delete(kind);
  }
}
