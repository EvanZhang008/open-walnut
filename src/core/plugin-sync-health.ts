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
 *   - unclassified → stay quiet until the failure has repeated
 *     (REPEATING_THRESHOLD ticks in a row), then say sync keeps failing.
 *   - 'unreachable' → stay quiet until the provider has not answered for
 *     UNREACHABLE_CARD_AFTER_MS of awake time, then say so and that sync keeps
 *     retrying. No sign-in advice. A network that drops for minutes (a VPN that
 *     reconnects, a laptop off its network) is nothing anyone can fix, so a
 *     five-tick streak of it is no Walnut Health error (2026-12-02: socket hang-ups
 *     and ENOTFOUND for six minutes raised the background-errors alarm).
 *   - 'not-configured' → point at Settings, once.
 * Success clears the streak and the card lifecycle (publishRecovery) does the rest.
 */
import { pluginAuthFailureOf, type PluginAuthFailureKind, type PluginConnectionStatus } from './integration-types.js';
import { sleptBetween } from '../lib/sleep-ledger.js';

export interface PluginSyncHealth {
  /** ISO time of the last tick that completed. */
  lastOkAt?: string;
  /** ISO time of the last tick that threw. */
  lastFailureAt?: string;
  /** First line of the last failure, for the Settings panel. */
  lastError?: string;
  /** The auth class of the last failure, when the plugin said. */
  lastFailureKind?: PluginAuthFailureKind;
  consecutiveFailures: number;
  /** ISO time of the first failure of the current streak. */
  failingSince?: string;
}

/** How many failed ticks in a row before an UNCLASSIFIED failure becomes a card. */
export const REPEATING_THRESHOLD = 5;

/** How long (awake time) a provider may not answer before an UNREACHABLE streak becomes a card. */
export const UNREACHABLE_CARD_AFTER_MS = 2 * 60 * 60_000;

const health = new Map<string, PluginSyncHealth>();

function entry(pluginId: string): PluginSyncHealth {
  let h = health.get(pluginId);
  if (!h) {
    h = { consecutiveFailures: 0 };
    health.set(pluginId, h);
  }
  return h;
}

export function recordSyncSuccess(pluginId: string, at: Date = new Date()): PluginSyncHealth {
  const h = entry(pluginId);
  h.lastOkAt = at.toISOString();
  h.consecutiveFailures = 0;
  delete h.lastFailureKind;
  delete h.failingSince;
  return h;
}

export function recordSyncFailure(pluginId: string, err: unknown, at: Date = new Date()): PluginSyncHealth {
  const h = entry(pluginId);
  const auth = pluginAuthFailureOf(err);
  const message = err instanceof Error ? err.message : String(err);
  h.lastFailureAt = at.toISOString();
  h.lastError = message.split('\n')[0].slice(0, 300);
  if (h.consecutiveFailures === 0 || !h.failingSince) h.failingSince = at.toISOString();
  h.consecutiveFailures += 1;
  if (auth) h.lastFailureKind = auth.authKind;
  else delete h.lastFailureKind;
  return h;
}

export function getSyncHealth(pluginId: string): PluginSyncHealth | undefined {
  const h = health.get(pluginId);
  return h ? { ...h } : undefined;
}

/** Test seam. */
export function _resetSyncHealthForTesting(): void {
  health.clear();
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

/** Wall time minus the time this machine slept: a Mac asleep off its network saw no outage. */
function awakeBetween(from: number, to: number): number {
  return Math.max(0, to - from) - sleptBetween(from, to);
}

/** Whether an unreachable streak has gone on long enough to be a card (UNREACHABLE_CARD_AFTER_MS). */
function unreachableLongEnough(
  health: Pick<PluginSyncHealth, 'failingSince'>,
  now: number,
  awakeMs: (from: number, to: number) => number,
): boolean {
  const since = health.failingSince ? Date.parse(health.failingSince) : NaN;
  return Number.isFinite(since) && awakeMs(since, now) >= UNREACHABLE_CARD_AFTER_MS;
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
  health: Pick<PluginSyncHealth, 'consecutiveFailures' | 'failingSince'>,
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
      action: { label: 'Sign in', to },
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

  const unreachable = auth?.authKind === 'unreachable';
  if (unreachable && !unreachableLongEnough(health, now, awakeMs)) return { level: 'none', title: '', body: '' };
  if (health.consecutiveFailures >= REPEATING_THRESHOLD) {
    return {
      level: 'repeating',
      title: `${pluginName} sync keeps failing`,
      body: unreachable
        ? `${pluginName}'s provider has not answered for ${health.consecutiveFailures} attempts in a row. `
          + 'Your sign-in is fine; sync keeps retrying on its own.'
        : `${health.consecutiveFailures} sync attempts in a row have failed: ${firstLine}`,
      ...(auth?.authCode ? { code: auth.authCode } : {}),
    };
  }

  return { level: 'none', title: '', body: '' };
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
