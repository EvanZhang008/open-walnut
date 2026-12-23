/**
 * The router's missed-message check (2026-11-16, the Slack source: "a missed-message reconciliation
 * (compare router intake with Slack's own counts)"). Once an hour per area, each bound account whose
 * source can say what it saw (`recent` on its adapter) is compared with what reached the router: an
 * arrival its filter takes that is neither an item of the area nor a row of its ledger was missed
 * (a poll that failed, a restart between the fetch and the intake), and enters now, through the same
 * intake as any arrival. The counts are kept per area for the router page ("Slack saw 12, the router
 * had 12"). Mail is counted from its local cache, seven days back (2026-12-23: 126 of 1003 inbox mails
 * in five weeks had no decision and nobody knew, because mail was the one kind never compared).
 *
 * Counts and ids only; never an item's words. A source that cannot answer is reported as such, never
 * as "nothing missed".
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { activeRouter, readRouterAreas, routerAreasPath, sourceTakes, updateRouterAreas, type RouterAreasFile } from './areas.js';
import { chatSourcesEnabled, enterArrivals } from './plugin-intake.js';
import { coveredArrivals, ledgerDecidedAt, type DecidedAt } from './account-intake.js';
import { hasRouterRecent, recentRouterSources, type RouterRecentArrival } from './source-registry.js';
import { routerKey } from './store.js';
import type { RouterSource, RouterSourceKind } from './types.js';

/** How far back each check looks: a day, so a missed arrival is found on the next hourly check. */
export const ROUTER_RECONCILE_WINDOW_MS = 24 * 60 * 60_000;
/** A kind whose own record is a local cache looks back further: a mail missed over a weekend is still found. */
export const ROUTER_RECONCILE_WINDOWS: Partial<Record<RouterSourceKind, number>> = { mail: 7 * 24 * 60 * 60_000 };
/** A binding is written during its first intake, a little after the arrivals that made it: they count. */
export const ROUTER_RECONCILE_BIND_MARGIN_MS = 10 * 60_000;
/** An arrival younger than this may still be on its way through the intake: not counted yet. */
export const ROUTER_RECONCILE_GRACE_MS = 5 * 60_000;
export const ROUTER_RECONCILE_EVERY_MS = 60 * 60_000;

export interface RouterReconcileAccount {
  kind: RouterSourceKind;
  account: string;
  /** What the source saw in the window that the account's filter takes. */
  saw: number;
  /** What the source saw that the filter leaves out. */
  filtered: number;
  /** Of `saw`, what had reached the router (an item of the area or a ledger row). */
  had: number;
  /** Of `saw`, what had not. */
  missed: number;
  /** Of `missed`, what this check entered (the rest the intake refused: gone from the cache, another area's). */
  entered: number;
  /** Of `entered`, what was recorded as not routed at once, with nobody woken (a late newsletter). */
  noise?: number;
  /** From when this account was counted, for a kind that looks back further than the report's window. */
  sinceMs?: number;
  /** The source could not say what it saw: nothing above is counted. */
  error?: string;
}

export interface RouterReconcileReport {
  areaId: string;
  at: number;
  sinceMs: number;
  untilMs: number;
  accounts: RouterReconcileAccount[];
  /** When the check first looked at each account of a kind that looks back days; kept through a check that could not ask it. */
  starts?: Array<{ kind: RouterSourceKind; account: string; at: number }>;
}

export interface RouterReconcileDeps {
  home?: string;
  now?: () => number;
  readAreas?: (home: string) => Promise<RouterAreasFile>;
  hasRecent?: (kind: RouterSourceKind) => boolean;
  recent?: (kind: RouterSourceKind, account: string, sinceMs: number, untilMs: number) => Promise<RouterRecentArrival[]>;
  routesFor?: (areaId: string, sources: readonly RouterSource[]) => Promise<Map<string, unknown>>;
  enter?: (sources: readonly RouterSource[], home: string) => Promise<readonly RouterSource[]>;
  kick?: (areaId: string) => Promise<void>;
  /** When listed items were decided (account-intake.ts); absent = the area's ledger. */
  decidedAt?: DecidedAt;
  /** Records one late arrival as not routed, for the area's router; false when it could not. */
  settleNoise?: (areaId: string, source: RouterSource, reason: string) => Promise<boolean>;
  /** Takes an entered arrival off the area's items again; the next check finds it missing. */
  drop?: (source: RouterSource, home: string) => Promise<void>;
  /** Whether one kind is checked (its intake switch); absent = that kind's experiment. */
  enabled?: (kind: RouterSourceKind) => Promise<boolean>;
  /**
   * The hourly check's last report (null: none yet). A kind that looks back days starts at its first
   * check and never before: turning the check on must not pour a week of old mail into the router.
   * What was missed before that comes in by a catch-up, on purpose. Absent = the whole window.
   */
  previous?: RouterReconcileReport | null;
  catchUp?: RouterCatchUp;
}

/** Old missed arrivals brought in on purpose, some at a time (POST /api/v1/router/catch-up). */
export interface RouterCatchUp {
  sinceMs: number;
  /** Count and name them only: nothing enters. */
  dryRun?: boolean;
  /** How many may enter for the router to read, oldest first; the noise and the handled do not count. */
  limit?: number;
  /** The newest arrival to look at; absent = now. */
  untilMs?: number;
  /**
   * Already dealt with elsewhere, by catchUpKey: `reason` is kept as its not-routed decision. Only what
   * arrived by `at`: on a handle that names a conversation, a later reply is mail nobody has read.
   */
  handled?: ReadonlyMap<string, { reason: string; at: number }>;
  /** Every missed arrival found, before any enters. */
  onMissing?: (missing: readonly RouterRecentArrival[]) => void;
}

const CATCH_UP_SPAN_MS = 24 * 60 * 60_000;

/** One arrival whatever its cached version. */
export const catchUpKey = (source: RouterSource): string => routerKey({ kind: source.kind, account: source.account, message: source.message });

const LOOKUP_BATCH = 200;

function reportPath(home: string, areaId: string): string {
  return path.join(path.dirname(routerAreasPath(home)), `reconcile-${areaId}.json`);
}

export async function readReconcileReport(areaId: string, home = WALNUT_HOME): Promise<RouterReconcileReport | null> {
  const report = await readJsonFile<RouterReconcileReport | null>(reportPath(home, areaId), null).catch(() => null);
  return report && report.areaId === areaId && Array.isArray(report.accounts) ? report : null;
}

/** Compares one area's accounts with what their sources saw, enters the missed, and keeps the counts. */
export async function reconcileArea(areaId: string, deps: RouterReconcileDeps = {}): Promise<RouterReconcileReport> {
  const home = deps.home ?? WALNUT_HOME;
  const now = (deps.now ?? Date.now)();
  const untilMs = Math.min(now - ROUTER_RECONCILE_GRACE_MS, deps.catchUp?.untilMs ?? Infinity);
  const sinceMs = now - ROUTER_RECONCILE_WINDOW_MS;
  const file = await (deps.readAreas ?? readRouterAreas)(home);
  const area = file.areas.find((one) => one.id === areaId);
  const accounts: RouterReconcileAccount[] = [];
  const hasRecent = deps.hasRecent ?? hasRouterRecent;
  const recent = deps.recent ?? recentRouterSources;
  const routesFor = deps.routesFor ?? (async (id: string, sources: readonly RouterSource[]) => {
    const { routerStore } = await import('./runtime.js');
    return await routerStore(id, home).getSources(sources);
  });
  const enter = deps.enter ?? ((sources: readonly RouterSource[], at: string) => enterArrivals(sources, at));
  const settleNoise = deps.settleNoise ?? ((id: string, source: RouterSource, reason: string) => settleLateNoise(id, source, reason, home));
  const decidedAt: DecidedAt = deps.decidedAt ?? ((id, sources) => ledgerDecidedAt(id, sources, home));
  const drop = deps.drop ?? dropArrival;
  // A paused router decides nothing: what would only be recorded stays missed until it runs.
  const settles = !!activeRouter(file, areaId);
  const starts = (deps.previous?.starts ?? []).filter((one) => file.accountBindings?.some((binding) => binding.kind === one.kind && binding.account === one.account && binding.areaId === areaId));
  let enteredAny = false;
  let room = deps.catchUp?.limit ?? Infinity;
  for (const binding of (file.accountBindings ?? []).filter((one) => one.areaId === areaId)) {
    if (!hasRecent(binding.kind)) continue;
    const row: RouterReconcileAccount = { kind: binding.kind, account: binding.account, saw: 0, filtered: 0, had: 0, missed: 0, entered: 0 };
    accounts.push(row);
    try {
      const entry = area?.sources.find((one) => one.kind === binding.kind && one.account === binding.account);
      // Never before the binding (less its first intake's margin), and never before the filter
      // last changed: widening a filter takes the next arrivals, it does not reach back a day.
      const longWindow = ROUTER_RECONCILE_WINDOWS[binding.kind];
      let first = 0;
      if (longWindow && deps.previous !== undefined) {
        const known = starts.find((one) => one.kind === binding.kind && one.account === binding.account);
        // An account bound since the last check is counted from its binding; an older one from now.
        first = known?.at ?? (deps.previous && binding.boundAt > deps.previous.at ? binding.boundAt - ROUTER_RECONCILE_BIND_MARGIN_MS : now);
        if (!known) starts.push({ kind: binding.kind, account: binding.account, at: first });
      }
      const from = Math.max(deps.catchUp?.sinceMs ?? now - (longWindow ?? ROUTER_RECONCILE_WINDOW_MS), first, binding.boundAt - ROUTER_RECONCILE_BIND_MARGIN_MS, entry?.includeAt ?? 0);
      if (longWindow) row.sinceMs = from;
      const seen = await recent(binding.kind, binding.account, from, untilMs);
      const taken = seen.filter((one) => sourceTakes(entry, one.labels));
      row.saw = taken.length;
      row.filtered = seen.length - taken.length;
      const missing: RouterRecentArrival[] = [];
      for (let at = 0; at < taken.length; at += LOOKUP_BATCH) {
        const batch = taken.slice(at, at + LOOKUP_BATCH);
        const routes = await routesFor(areaId, batch.map((one) => one.source));
        // The intake's own rule: a mail whose cached version moved since is had, a later reply on it is not.
        const open = batch.filter((one) => !routes.has(routerKey(one.source))).map((one) => ({
          one, listed: { source: one.source, ...(one.scopeKey ? { canonicalKey: one.scopeKey } : {}), ...(one.arrivedAt !== undefined ? { arrivedAt: one.arrivedAt } : {}) },
        }));
        const covered = await coveredArrivals(file, areaId, open.map((entry) => entry.listed), decidedAt);
        for (const entry of open) if (!covered.has(entry.listed)) missing.push(entry.one);
      }
      row.had = taken.length - missing.length;
      row.missed = missing.length;
      deps.catchUp?.onMissing?.(missing);
      const settled = (one: RouterRecentArrival): string | undefined => {
        const done = deps.catchUp?.handled?.get(catchUpKey(one.source));
        return done && one.arrivedAt !== undefined && one.arrivedAt <= done.at ? done.reason : one.lateNoise;
      };
      const oldest = deps.catchUp?.dryRun ? [] : [...missing].sort((a, b) => (a.arrivedAt ?? 0) - (b.arrivedAt ?? 0));
      let noise = 0;
      // One at a time and before the rest: a wake meanwhile finds at most one of them waiting, and one
      // that could not be recorded is taken off again (still missed) instead of reaching the router.
      if (settles) for (const one of oldest) {
        const why = settled(one);
        if (why === undefined) continue;
        for (const source of await enter([one.source], home)) {
          if (await settleNoise(areaId, source, why).catch(() => false)) { noise += 1; row.entered += 1; }
          // Decided by the router meanwhile: it stays listed, as any decided item.
          else if ((await routesFor(areaId, [source])).size) row.entered += 1;
          else await drop(source, home);
        }
      }
      const reading = oldest.filter((one) => settled(one) === undefined && room-- > 0);
      if (reading.length) row.entered += (await enter(reading.map((one) => one.source), home)).length;
      if (row.entered) {
        if (noise) row.noise = noise;
        enteredAny ||= row.entered > noise;
        log.web.info('router reconcile: entered arrivals the intake missed', {
          areaId, kind: binding.kind, missed: row.missed, entered: row.entered, ...(noise ? { noise } : {}),
        });
      }
    } catch (error) {
      row.error = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    }
  }
  const report: RouterReconcileReport = { areaId, at: now, sinceMs, untilMs, accounts, ...(starts.length ? { starts } : {}) };
  // A catch-up is not the hourly check: its counts go to its caller, never over the kept report.
  if (accounts.length && !deps.catchUp) await writeJsonFile(reportPath(home, areaId), report);
  if (enteredAny) {
    const kick = deps.kick ?? (async (id: string) => (await import('./plugin-intake.js')).kickRouterWake(id));
    await kick(areaId).catch(() => undefined);
  }
  return report;
}

async function dropArrival(source: RouterSource, home: string): Promise<void> {
  await updateRouterAreas(home, (file) => {
    file.openItems = (file.openItems ?? []).filter((one) => routerKey(one.source) !== routerKey(source));
    return file;
  });
}

/** The router's own not_routed decision for a mail found too late to matter: it stays where it is, and nobody is woken. */
async function settleLateNoise(areaId: string, source: RouterSource, reason: string, home: string): Promise<boolean> {
  const [{ routeItem }, { activeRouter }, { routerStore }] = await Promise.all([import('./service.js'), import('./areas.js'), import('./runtime.js')]);
  const areas = await readRouterAreas(home);
  const router = activeRouter(areas, areaId);
  if (!router) return false;
  const { route } = await routeItem({ source, reason, notRouted: true, keepInMail: true, byTaskId: router.taskId },
    { areas, store: routerStore(areaId, home) });
  return route.status === 'not_routed';
}

const running = new Set<string>();

async function reconcileEnabled(kind: RouterSourceKind): Promise<boolean> {
  // The intake's own switches: what the intake would refuse, the check never enters behind its back.
  if (process.env.WALNUT_MAIL_AUTO_ROUTER === '0') return false;
  // Mail's intake has no other switch; a chat kind's own switch decides.
  return kind === 'mail' || await chatSourcesEnabled(kind);
}

/** The kinds the hourly check looks at in an area now: bound, their source running, switched on. */
export async function reconcileKinds(file: RouterAreasFile, areaId: string, deps: Pick<RouterReconcileDeps, 'enabled' | 'hasRecent'> = {}): Promise<Set<RouterSourceKind>> {
  const hasRecent = deps.hasRecent ?? hasRouterRecent;
  const kinds = new Set((file.accountBindings ?? []).filter((one) => one.areaId === areaId && hasRecent(one.kind)).map((one) => one.kind));
  const on = new Set<RouterSourceKind>();
  for (const kind of kinds) if (await (deps.enabled ?? reconcileEnabled)(kind)) on.add(kind);
  return on;
}

/**
 * Runs the check when the last one is an hour old, in the background: the router wake's 5-minute
 * check calls it, so a slow source never holds the wake. One at a time per area.
 */
export async function reconcileIfDue(areaId: string, deps: RouterReconcileDeps = {}): Promise<void> {
  // Taken before the first await: two wakes of one area at once must not both pass the check.
  if (running.has(areaId)) return;
  running.add(areaId);
  try {
    const enabled = deps.enabled ?? reconcileEnabled;
    const home = deps.home ?? WALNUT_HOME;
    const now = (deps.now ?? Date.now)();
    const last = await readReconcileReport(areaId, home);
    if (last && now - last.at < ROUTER_RECONCILE_EVERY_MS && last.at <= now) return;
    const file = await (deps.readAreas ?? readRouterAreas)(home);
    const hasRecent = deps.hasRecent ?? hasRouterRecent;
    const on = await reconcileKinds(file, areaId, { enabled, hasRecent });
    if (!on.size) return;
    await reconcileArea(areaId, { ...deps, previous: last, hasRecent: (kind) => on.has(kind) && hasRecent(kind) });
  } catch (error) {
    log.web.warn('router reconcile: the check failed', { areaId, error: String(error) });
  } finally { running.delete(areaId); }
}

/**
 * Brings in arrivals missed before the hourly check looked, for the kinds that keep their own record
 * (mail). `limit` is for the whole area, so a long gap goes to the router some at a time. Null while a
 * check of this area runs.
 */
export async function catchUpArea(areaId: string, catchUp: RouterCatchUp, deps: RouterReconcileDeps = {}): Promise<{ accounts: RouterReconcileAccount[]; missing: RouterRecentArrival[] } | null> {
  if (running.has(areaId)) return null;
  running.add(areaId);
  try {
    const hasRecent = deps.hasRecent ?? hasRouterRecent;
    const enabled = deps.enabled ?? reconcileEnabled;
    const on = new Set<RouterSourceKind>();
    for (const kind of Object.keys(ROUTER_RECONCILE_WINDOWS) as RouterSourceKind[]) if (hasRecent(kind) && await enabled(kind)) on.add(kind);
    const now = (deps.now ?? Date.now)();
    const missing: RouterRecentArrival[] = [];
    const totals = new Map<string, RouterReconcileAccount>();
    let limit = catchUp.limit ?? Infinity;
    // Day by day: one answer of a source holds at most ROUTER_RECENT_MAX arrivals, the newest of its span.
    for (let from = catchUp.sinceMs; from < now; from += CATCH_UP_SPAN_MS) {
      const { accounts } = await reconcileArea(areaId, { ...deps, hasRecent: (kind) => on.has(kind), catchUp: {
        ...catchUp, limit, sinceMs: from, untilMs: from + CATCH_UP_SPAN_MS - 1, onMissing: (some) => { missing.push(...some); },
      } });
      for (const row of accounts) {
        limit -= row.entered - (row.noise ?? 0);
        const key = `${row.kind}|${row.account}`;
        const sum = totals.get(key) ?? { kind: row.kind, account: row.account, saw: 0, filtered: 0, had: 0, missed: 0, entered: 0, noise: 0, sinceMs: row.sinceMs };
        for (const field of ['saw', 'filtered', 'had', 'missed', 'entered'] as const) sum[field] += row[field];
        sum.noise = (sum.noise ?? 0) + (row.noise ?? 0);
        if (row.error) sum.error = row.error;
        totals.set(key, sum);
      }
    }
    return { accounts: [...totals.values()], missing };
  } finally { running.delete(areaId); }
}
