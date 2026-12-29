/**
 * Every hand-off the router decided reaches somebody, by Walnut itself (2026-12-23): a failed
 * triage mail is sent again by the system until it has an outcome, and when a few retries do not
 * help, someone has to be woken for it; a line that only says it waits is not enough.
 * One hand-off had stood on "unknown" for a week and nothing ever looked at it again.
 *
 * - A hand-off that was refused, whose outcome is not known, or that never settled is sent again
 *   under the same message id. The receiver's queue remembers an id it took for a day, so a copy
 *   that did arrive is recognised, never sent twice; where nothing can tell (the memory is over, or
 *   the owner's session started with it), the lead looks instead.
 * - After the last try the lead of the owner's project, and Main without one, gets the original and the reason.
 *   The person is never written to: the lead asks him when only he can settle it.
 * - A router that decides nothing while items wait for two hours of checks: Main is told, once.
 *
 * Run by the router wake's 5-minute check, in the background.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { clause } from '../../utils/format.js';
import { writeJsonFile } from '../../utils/fs.js';
import { readJsonFileKept } from '../../utils/json-kept.js';
import type { Task } from '../types.js';
import { readRouterAreas, routerAreasPath } from './areas.js';
import { routerLeads } from './leads.js';
import { announce, isRouterTask, routedText, SEND_REFUSED, sendAsRouter, sendRoute } from './service.js';
import { readRouterItemForDelivery, resolveRouterItem } from './source-registry.js';
import { routerKey, type OwedDelivery, type RouterStore } from './store.js';
import { type RouterItem, type RouterRoute, type RouterSource } from './types.js';

/** How long after each failed try the next one goes. With LEAD_AFTER_MS under an hour in all, the 5-minute checks included: within it somebody has the item or was told. */
export const REDELIVER_AFTER_MS: readonly number[] = [5 * 60_000, 10 * 60_000, 15 * 60_000];
/** How long after the last failed try the lead is woken. */
export const LEAD_AFTER_MS = 5 * 60_000;
/** With nobody above the owner to tell (Main's own), the tries go on this far apart. */
const NO_LEAD_EVERY_MS = 60 * 60_000;
/** An older build's hand-offs with no outcome told about in one pass, after this build's own: an install may hold many. */
export const OLD_ROWS_PER_PASS = 5;
/** A hand-off still under way: a send or a start may take this long. */
export const DELIVERY_SETTLES_MS = 10 * 60_000;
/** The queue forgets an id it took after a day (relay-fates.ts FATE_HORIZON_MS); past this, an unconfirmed send is not repeated. */
export const ARRIVAL_KNOWN_MS = 20 * 60 * 60_000;
/** An item the router could decide and did not for this long wakes Main. */
export const UNDECIDED_MS = 2 * 60 * 60_000;
/** A router that decided something this lately is at work on its list. */
export const DECIDING_MS = 30 * 60_000;
/** An item passed over this long is told about also while the router decides others; and how far apart two alarms are. */
export const PASSED_OVER_MS = 12 * 60 * 60_000;
/** Longer than this between two checks is time Walnut was away, not time the router had. */
const CHECK_GAP_MS = 15 * 60_000;

export interface RedeliverDeps {
  home?: string;
  now?: () => number;
  store?: RouterStore;
  taken?: (messageId: string) => Promise<boolean>;
  send?: (route: RouterRoute, text: string) => Promise<unknown>;
  /** The owner task; undefined when there is none with this id. */
  getTask?: (id: string) => Promise<Task | null | undefined>;
  /** Who is woken for a hand-off to this task, first choice first. */
  leads?: (task: Task | undefined) => Promise<Task[]>;
  /** One message to a lead, once per id. */
  tell?: (taskId: string, message: { id: string; title: string; text: string }) => Promise<unknown>;
}

export interface RedeliverResult { arrived: number; sent: number; failed: number; toLead: number; stuck: number }

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

const running = new Set<string>();
const acted = (one: RedeliverResult) => one.sent + one.failed + one.toLead + one.stuck;
const codeOf = (error: unknown): string => (error as { code?: string } | undefined)?.code ?? '';
const wordsOf = (error: unknown): string => ((error as Error | undefined)?.message ?? String(error)).slice(0, 500);

/** One pass over an area's hand-offs with no outcome. Never two at once; never throws for one row. */
export async function redeliverOwed(areaId: string, deps: RedeliverDeps = {}): Promise<RedeliverResult> {
  const result: RedeliverResult = { arrived: 0, sent: 0, failed: 0, toLead: 0, stuck: 0 };
  if (running.has(areaId)) return result;
  running.add(areaId);
  try {
    const home = deps.home ?? WALNUT_HOME;
    const now = deps.now ?? Date.now;
    const store = deps.store ?? (await import('./runtime.js')).routerStore(areaId, home);
    let old = 0;
    for (const owed of await store.owedDeliveries()) {
      if (!isDue(owed, now()) || (owed.attempts === undefined && old >= OLD_ROWS_PER_PASS)) continue;
      const before = acted(result);
      try { await one(owed, store, home, now, deps, result); } catch (error) {
        result.stuck += 1;
        if (codeOf(error) === 'throttled') break; // the Router's own send limit: the rest goes at the next check
        log.web.warn('router: a hand-off with no outcome could not be looked at; the next check tries again', { areaId, key: owed.route.key, error: String(error) });
      }
      // One with nobody to tell stays as it is, and takes no other's place.
      if (owed.attempts === undefined && acted(result) > before) old += 1;
    }
    if (result.arrived + result.sent + result.failed + result.toLead) log.web.info('router: hand-offs with no outcome', { areaId, ...result });
  } finally { running.delete(areaId); }
  return result;
}

/** Whether this row's next step is due. A row an older build made counts no tries: it had one. */
export function isDue({ route, attempts }: OwedDelivery, now: number): boolean {
  if (route.status === 'routing') return now - route.at >= DELIVERY_SETTLES_MS;
  return now - route.at >= (REDELIVER_AFTER_MS[(attempts ?? 1) - 1] ?? ((attempts ?? 1) > REDELIVER_AFTER_MS.length + 1 ? NO_LEAD_EVERY_MS : LEAD_AFTER_MS));
}

async function one(owed: OwedDelivery, store: RouterStore, home: string, now: () => number, deps: RedeliverDeps, result: RedeliverResult): Promise<void> {
  const route = { ...owed.route, createdAt: owed.createdAt };
  const taken = deps.taken ?? (async (id: string) => await (await import('../session-message-queue.js')).takenOnce(id));
  if (await taken(route.messageId!)) {
    const settled = await store.settleArrived(route.key, route.messageId!, now());
    if (settled) { result.arrived += 1; await announce(settled, {}); }
    return;
  }
  // No such task answers undefined: only that reads as gone. A store that cannot be read throws, and waits for the next check.
  const getTask = deps.getTask ?? (async (id: string) => (await (await import('../task-manager.js')).listTasksByIds([id]))[0]);
  const target = (await getTask(route.taskId!)) ?? undefined;
  const reachable = !!target && !isRouterTask(await readRouterAreas(home), target);
  const above = (await (deps.leads ?? routerLeads)(target)).filter((lead) => lead.id !== route.taskId);
  // An older build's hand-off left no receipt a queue could know it by, and may be weeks old: its lead
  // looks, its owner gets no second copy. With nobody above, only one that was refused by an open owner goes there.
  const old = owed.attempts === undefined;
  if (old && !above.length && !(reachable && route.status === 'failed' && target!.phase !== 'COMPLETE')) return;
  const item = await resolveRouterItem(route.source).catch(() => undefined) ?? itemOf(route);
  const content = await readRouterItemForDelivery(route.source).catch(() => undefined);
  const send = deps.send ?? sendRoute;
  // It may be there already and nothing can tell: another copy is not the way to find out.
  const began = Date.parse(target?.last_start?.at ?? '');
  const maybeThere = route.status !== 'failed' && (old || now() - route.at > ARRIVAL_KNOWN_MS || (target?.last_start?.state !== 'failed' && began >= route.createdAt));
  const triesLeft = !old && !maybeThere && owed.attempts! <= REDELIVER_AFTER_MS.length;
  // Finished since the decision, without this item: a resend would wake it (service.ts refuses the same at the decision).
  const finished = target?.phase === 'COMPLETE' && Date.parse(target.completed_at ?? '') >= route.createdAt;
  // An owner with nobody above it (Main) keeps being tried, once an hour: a second copy beats silence.
  if (reachable && ((triesLeft && !finished) || !above.length)) {
    // The claim: of two servers on one ledger, or a router's own retry meanwhile, one sends.
    if (!await store.redeliver(route.key, route.at, now())) return;
    try {
      await send(route, routedText(item, route, maybeThere ? `${BRIEF_GONE} It may be a second copy: nothing could tell whether the first one arrived.` : BRIEF_GONE, content));
      result.sent += 1;
      await settle({ status: 'routed' });
    } catch (error) {
      if (codeOf(error) === 'throttled') {
        await store.notTried(route.key, route.messageId!, route.status === 'failed' ? 'failed' : 'unknown', wordsOf(error), now());
        throw error;
      }
      result.failed += 1;
      await settle({ status: SEND_REFUSED.includes(codeOf(error)) ? 'failed' : 'unknown', error: wordsOf(error) });
    }
    return;
  }
  const why = reachable && maybeThere ? `whether it reached "${target!.title}" (${route.taskId}${target!.phase === 'COMPLETE' ? ', finished now' : ''}) on ${new Date(route.createdAt).toISOString().slice(0, 10)} was never confirmed (${route.error ?? 'no answer came back'})`
    : reachable && finished ? `"${target!.title}" (${route.taskId}) finished before it arrived`
    : reachable ? `${old ? 'the only try' : `${owed.attempts} tries`} did not reach "${target!.title}" (${route.taskId}): ${route.error ?? 'no answer came back'}`
    : target ? `"${target.title}" (${route.taskId}) is a router now` : `its owner task ${route.taskId} is gone`;
  const maybe = route.status === 'failed' ? '' : ' It may have arrived there after all: look before you act on it.';
  let last: unknown = new Error('no lead and no Main to hand it to');
  for (const lead of above) {
    try {
      const handed: RouterRoute = { ...route, taskId: lead.id, messageId: `qm-route-lead-${hash([route.key, route.messageId, lead.id])}`,
        reason: `The router could not hand it to its owner: ${clause(why)}.${maybe} Settle it now: give it to a task that takes it, or deal with it yourself.` };
      await send(handed, routedText(item, handed, `Why the router chose its owner: ${route.reason}`, content));
    } catch (error) { last = error; continue; }
    const settled = await store.handedToLead(route.key, route.at, lead.id, `Handed to ${lead.id} instead: ${why}`.slice(0, 500), now());
    result.toLead += 1;
    if (settled) await announce(settled, {});
    return;
  }
  throw last;

  async function settle(patch: { status: 'routed' | 'failed' | 'unknown'; error?: string }): Promise<void> {
    const { route: after } = await store.settle(route.key, route.messageId!, patch, now());
    if (after) await announce(after, {});
  }
}

const BRIEF_GONE = '(Sent again by Walnut: the first try did not arrive. The router\'s own brief was not kept; its reason is above.)';

/** The item as the ledger keeps it, for one the cache no longer holds. */
function itemOf(route: RouterRoute): RouterItem {
  return { source: route.source, key: route.key, sender: route.sender, subject: route.subject, ...(route.threadKey ? { threadKey: route.threadKey } : {}) };
}

interface UndecidedFile { at: number; toldAt?: number; items: Record<string, { waitedMs: number; told?: true }> }

const undecidedPath = (home: string, areaId: string) => path.join(path.dirname(routerAreasPath(home)), `undecided-${areaId}.json`);

/**
 * Counts how long each item has waited while the router could decide it, and tells Main about those
 * past UNDECIDED_MS: one message for a router that stands still, however many items join the line,
 * and none while it works through a long one. `pending`: what the wake would hand the router now.
 */
export async function noteUndecided(areaId: string, pending: readonly RouterSource[], deps: RedeliverDeps = {}): Promise<number> {
  const home = deps.home ?? WALNUT_HOME;
  const now = (deps.now ?? Date.now)();
  const file = undecidedPath(home, areaId);
  const before = await readJsonFileKept<UndecidedFile | null>(file, null).catch(() => null);
  if (!pending.length && !Object.keys(before?.items ?? {}).length) return 0;
  const step = before ? Math.max(0, Math.min(now - before.at, CHECK_GAP_MS)) : 0;
  const items: UndecidedFile['items'] = {};
  const late: RouterSource[] = [];
  for (const source of pending) {
    const key = routerKey(source);
    const known = before?.items?.[key];
    items[key] = known ? { ...known, waitedMs: known.waitedMs + step } : { waitedMs: 0 };
    if (!items[key]!.told && items[key]!.waitedMs >= UNDECIDED_MS) late.push(source);
  }
  let told = 0;
  let toldAt = before?.toldAt;
  const store = deps.store ?? (await import('./runtime.js')).routerStore(areaId, home);
  const stillTold = Object.values(items).some((one) => one.told) && toldAt !== undefined && now - toldAt < PASSED_OVER_MS;
  const atWork = late.length > 0 && now - (await store.lastDecisionAt() ?? 0) < DECIDING_MS
    && !late.some((one) => items[routerKey(one)]!.waitedMs >= PASSED_OVER_MS);
  if (late.length && !stillTold && !atWork) {
    const [main] = (await (deps.leads ?? routerLeads)(undefined).catch(() => []));
    if (main) {
      const keys = late.map(routerKey);
      const shown = late.slice(0, 20).map((one) => `- ${one.kind}: account ${JSON.stringify(one.account)}, message ${JSON.stringify(one.message)}`);
      await (deps.tell ?? ((taskId, { id, title, text }) => sendAsRouter({ taskId, messageId: id, title, text })))(main.id, {
        id: `qm-route-stuck-${hash([areaId, keys])}`,
        title: `The router has not decided ${late.length} incoming item${late.length === 1 ? '' : 's'} for two hours`,
        text: [
          `The router of area ${JSON.stringify(areaId)} was handed ${late.length} incoming item${late.length === 1 ? '' : 's'} two hours ago or more and has decided none of them. Nobody else has seen them.`,
          'Look at its session (an error, a model or usage limit, a prompt) and get it going again; when that takes long, read them (mail_read) and hand each one to its owner. Do not forward them to the user.',
          ...shown, ...(late.length > shown.length ? [`- and ${late.length - shown.length} more`] : []),
        ].join('\n'),
      });
      for (const key of keys) items[key]!.told = true;
      told = late.length;
      toldAt = now;
    }
  }
  await writeJsonFile(file, { at: now, ...(toldAt !== undefined ? { toldAt } : {}), items } satisfies UndecidedFile);
  return told;
}
