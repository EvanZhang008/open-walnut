/**
 * Session budgets, server side: a thin relay to the daemon on the session's host,
 * which prices the session (the same per-request cost the picker shows), pauses
 * it at its limit and keeps the budget while the Mac is away
 * (src/providers/usage-budget-runtime.ts).
 *
 * The server's own jobs: hand the host the price list the cost line uses, and
 * tell the user once about each pause (sweepSessionBudgets, one bounded
 * `usage.budget.list` per connected host).
 */
import crypto from 'node:crypto';
import { WALNUT_HOME } from '../../constants.js';
import { getConfig } from '../config-manager.js';
import { getSessionByClaudeId } from '../session-tracker.js';
import { link } from '../hosts/link.js';
import { markLinkFailure } from '../../providers/link-failure.js';
import { currentPriceSnapshot, ensurePriceBook } from './price-book.js';
import type { PriceSnapshot } from './price-data.js';
import type { BudgetPrices, BudgetState } from '../../providers/usage-budget-runtime.js';
import type { SessionRecord } from '../types.js';
import { BUDGET_ENGINES } from './budget-engines.js';
import { BUDGET_PAUSED, budgetMoney, budgetSettleReason, type BudgetPausedParams } from '../human-inbox/walnut-letters/budget-paused.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';
import type { StillNeededContext } from '../human-inbox/walnut-letters/kind.js';
import type { LetterRecord } from '../human-inbox/types.js';
import { readHostOf } from '../sessions/session-row-owner.js';
import { needCapability } from '../../providers/daemon-capability-need.js';
import { sharedLoopBudget } from '../../providers/loop-budget.js';
import { POLLED_HOST_READ_MS } from '../hosts/polled-read-wait.js';
import { HostReconnectingError, boundHostRead } from '../hosts/remote-read-bound.js';

/** Engines whose per-request usage the host can price (session-cost-core.ts). */
export { BUDGET_ENGINES };
/** How often the host prices a budgeted session between responses, in seconds (mirrors CHECK_EVERY). */
export const BUDGET_CHECK_EVERY_SEC: Record<string, number> = { claude: 2, codex: 5, opencode: 30 };

function fail(code: string, message: string, status: number) {
  return Object.assign(new Error(message), { code, status });
}
/** The daemon's error code as an HTTP status. */
function statusOf(code: string): number {
  return code === 'BUDGET_CONFLICT' ? 409 : code === 'BAD_REQUEST' ? 400 : code === 'NOT_FOUND' ? 404 : code === 'NOT_OWNED' ? 403 : 503;
}

/** With no LiteLLM snapshot, an empty one still lets the host price with the built-in table. */
const EMPTY_SNAPSHOT: PriceSnapshot = { source: 'litellm', url: '', fetchedAt: '1970-01-01T00:00:00.000Z', models: {} };

export async function budgetPrices(): Promise<BudgetPrices> {
  await ensurePriceBook();
  const snapshot = currentPriceSnapshot() ?? EMPTY_SNAPSHOT;
  const overrides = (await getConfig()).usage?.prices;
  const hash = crypto.createHash('sha256').update(JSON.stringify([snapshot.fetchedAt, Object.keys(snapshot.models).length, overrides ?? null])).digest('hex').slice(0, 16);
  return { snapshot, ...(overrides ? { overrides } : {}), hash };
}

/** No connection to the session's host is the link's failure, tagged so its route answers it as the host's (link-failure.ts). */
async function hostConnection(host: string) {
  try {
    const conn = await link(host);
    await conn.connect();
    return conn;
  } catch (err) {
    throw markLinkFailure(err, 'no-link');
  }
}

async function target(sid: string) {
  const session = await getSessionByClaudeId(sid);
  if (!session) throw fail('session_not_found', 'Session not found', 404);
  const engine = session.engine ?? 'claude';
  if (!(BUDGET_ENGINES as readonly string[]).includes(engine)) {
    throw fail('budget_unsupported', 'A budget needs per-request usage, which this session\'s engine does not record.', 400);
  }
  const host = readHostOf(session) ?? '__local__';
  const conn = await hostConnection(host);
  // budget-v1 hosts priced only some Claude models; their budgets stay enforced by
  // that daemon until it updates (it does on connect), but this server cannot read them.
  if (!needCapability(conn, 'budget-v2')) throw fail('budget_needs_upgrade', 'The session\'s host runs an older Walnut server; it updates on its next connect. Its saved budget still holds.', 503);
  return { session, engine, conn };
}

export interface SessionBudgetResponse {
  sessionId: string;
  title?: string;
  engine: string;
  budget: BudgetState;
  checkedAt: string | null;
  /** How often the host prices the session between responses. */
  checkEverySec: number;
  /**
   * The previous answer's fields, empty: a window still running the bundle from
   * before this answer maps over them when it opens Usage & Budget.
   */
  verifiedCostUsd: null;
  verifiedCalls: 0;
  unverifiedCalls: 0;
  byModel: [];
  byAgent: [];
}

function response(session: SessionRecord, engine: string, snapshot: { budget: BudgetState; checkedAt: string | null }): SessionBudgetResponse {
  return { sessionId: session.claudeSessionId, ...(session.title ? { title: session.title } : {}), engine,
    budget: snapshot.budget, checkedAt: snapshot.checkedAt, checkEverySec: BUDGET_CHECK_EVERY_SEC[engine] ?? 30,
    verifiedCostUsd: null, verifiedCalls: 0, unverifiedCalls: 0, byModel: [], byAgent: [] };
}

async function deadline<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    // The host's link failing this read or change ('no-answer'): a read answers host_reconnecting, a change
    // host_no_answer (it may have run there), never the route's own error (2026-11-26: five 503s an hour
    // while clouddev was unreachable).
    timer = setTimeout(() => reject(markLinkFailure(new Error('The budget host did not answer in time.'), 'no-answer')), milliseconds);
  });
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer!); }
}

/**
 * The budget panel polls this every few seconds: a host that does not answer makes the poll say so
 * (host_reconnecting) within POLLED_HOST_READ_MS, and the panel keeps the budget it shows.
 */
export const BUDGET_READ_DEADLINE_MS = POLLED_HOST_READ_MS;
export function getSessionBudget(sid: string) {
  return deadline(readPolledBudget(sid), BUDGET_READ_DEADLINE_MS);
}

/**
 * A poll never waits on a dial: a host that is not connected now (dialing, a failure the pool knows,
 * idle) answers host_reconnecting at once while its dial goes on, and the next poll finds it
 * connected; a connected host's read answers by its request ceiling (remote-read-bound.ts).
 * 2026-12-02: while clouddev was away (02:00 to 02:09Z) every poll waited its whole 4.5 s on the
 * dial `link().connect()` ran, about a hundred of them, the route's p95 4.8 s.
 */
async function readPolledBudget(sid: string) {
  const session = await getSessionByClaudeId(sid);
  const host = session ? readHostOf(session) : null;
  try {
    return await boundHostRead(host, () => readSessionBudget(sid), { answerByMs: BUDGET_READ_DEADLINE_MS, capMs: 0 });
  } catch (err) {
    // The route answers a link failure as the host's own (503 host_reconnecting), as before.
    if (err instanceof HostReconnectingError) throw markLinkFailure(new Error(err.message), 'no-link');
    throw err;
  }
}
async function readSessionBudget(sid: string) {
  const { session, engine, conn } = await target(sid);
  const result = await conn.send('usage.budget.get', { sid, engine, home: WALNUT_HOME }, BUDGET_READ_DEADLINE_MS);
  if (!result.ok || !result.result) {
    const code = String(result.code ?? 'budget_unavailable');
    throw fail(code, String(result.error ?? 'The budget could not be read'), statusOf(code));
  }
  return response(session, engine, result.result as unknown as { budget: BudgetState; checkedAt: string | null });
}

export function configureSessionBudget(sid: string, request: { limitUsd: number | null; revision: number }) {
  return deadline(writeSessionBudget(sid, request), 30_000);
}
async function writeSessionBudget(sid: string, request: { limitUsd: number | null; revision: number }) {
  const { session, engine, conn } = await target(sid);
  const result = await conn.send('usage.budget.configure', {
    sid, home: WALNUT_HOME, engine, ...request,
    ...(session.cwd ? { cwd: session.cwd } : {}),
    ...(session.acpRuntimeId ? { runtimeId: session.acpRuntimeId } : {}),
    prices: await budgetPrices(),
  }, 30_000);
  if (!result.ok || !result.result) {
    const code = String(result.code ?? result.errorKind ?? 'budget_unavailable');
    throw fail(code, String(result.error ?? 'The budget change was not confirmed'), statusOf(code));
  }
  return response(session, engine, result.result as unknown as { budget: BudgetState; checkedAt: string | null });
}

export type ListedBudget = BudgetState & { sid: string };

export function money(n: number | null | undefined): string {
  return budgetMoney(n, 'en');
}

function letterParams(budget: ListedBudget, title: string): BudgetPausedParams {
  return {
    title, ...(budget.reason ? { reason: budget.reason } : {}), spentUsd: budget.spentUsd, limitUsd: budget.limitUsd,
    ...(budget.unpricedModel ? { unpricedModel: budget.unpricedModel } : {}),
    ...(budget.checkError ? { checkError: budget.checkError } : {}),
    ...(budget.stopError ? { stopError: budget.stopError } : {}),
  };
}

/** The inbox letter for one pause (words: human-inbox/walnut-letters/budget-paused.ts). */
export function pauseLetterMarkdown(budget: ListedBudget, title: string, lang: LetterLang = 'en'): string {
  return BUDGET_PAUSED.render(lang, letterParams(budget, title)).markdown;
}

/**
 * The pauses each host listed in its last answer to the sweep, so the letter sweep can tell an
 * open pause letter whose pause is over (walnut-letters/budget-paused.ts). In memory: after a
 * restart nothing is settled until a host answers again.
 */
const pausesSeen = new Map<string, { at: number; pauseIds: Set<string> }>();
/** A host's answer older than this says nothing about its pauses now. */
const PAUSES_SEEN_FRESH_MS = 10 * 60_000;

/** The letter sweep's rule for a pause letter: the reason to settle it, or null to keep it. */
export async function budgetLetterSettleReason(letter: LetterRecord, ctx: StillNeededContext): Promise<string | null> {
  const taskId = letter.taskRefs?.[0];
  if (taskId && (await ctx.task(taskId))?.phase === 'COMPLETE') return budgetSettleReason(ctx.lang, 'taskDone');
  const pauseId = (letter.createdByOp ?? '').slice('budget-paused:'.length);
  const host = !letter.sender?.host || letter.sender.host === 'local' ? '__local__' : letter.sender.host;
  const seen = pausesSeen.get(host);
  if (!pauseId || !seen || ctx.now - seen.at > PAUSES_SEEN_FRESH_MS) return null;
  return seen.pauseIds.has(pauseId) ? null : budgetSettleReason(ctx.lang, 'over');
}

const SWEEP_HOST_MS = 8_000;

/**
 * The pauses whose letter is in the inbox (sent now, or found by its op key): a pause stays listed
 * until its limit changes, and the sweep asks nothing more about it. Kept to the pauses the last
 * pass listed; after a restart the first pass asks the inbox once per pause (by op key), so a pause
 * from before still gets its one letter. 2026-11-28: every pass sent each listed pause through the
 * letter path again (the duplicate check normalized the whole inbox each time), seconds of the
 * server's loop per pass on a loaded Mac.
 */
const letteredPauses = new Set<string>();
/**
 * The price list each host's connection was last handed, and when: a host that still answers
 * another hash (its save failed, say) gets the list again a minute later, not every pass. A daemon
 * that restarted keeps its saved list (usage-budget-runtime setPrices), so it answers the same hash;
 * one that lost it gets the list within that minute.
 */
const pricesPushed = new Map<string, { conn: object; hash: string; at: number }>();
const PRICES_PUSH_AGAIN_MS = 60_000;

/** For tests: forget the pauses lettered and the prices pushed, as a restarted server does. */
export function resetBudgetSweepForTests(): void {
  letteredPauses.clear();
  pricesPushed.clear();
  pausesSeen.clear();
}

/**
 * Tell the user about every pause once: one bounded list call per connected
 * host. The host keeps a pause (with its id) across a Mac that was off, so the
 * first sweep after the Mac returns still finds it; the letter's op key keeps
 * it to one letter per pause.
 */
export async function sweepSessionBudgets(opts: { shouldStop?: () => boolean } = {}): Promise<{ hosts: number; paused: number; sent: number }> {
  const [{ getConnectedDaemonConnection }, { listNonTerminalSessions }, config] = await Promise.all([
    import('../../providers/daemon-connection.js'), import('../session-tracker.js'), getConfig(),
  ]);
  const prices = await budgetPrices();
  const alive = await listNonTerminalSessions();
  let hosts = 0, paused = 0, sent = 0;
  const targets = ['__local__', ...Object.keys(config.hosts ?? {})]
    .map(host => ({ host, conn: getConnectedDaemonConnection(host) }))
    .filter((t): t is { host: string; conn: NonNullable<typeof t.conn> } => !!t.conn && t.conn.hasCapability('budget-v2'));
  hosts = targets.length;
  // Every host at once, each with its own deadline: a slow host never starves the others.
  const lists = await Promise.all(targets.map(async ({ host, conn }) => {
    const runtimeIds: Record<string, string> = {};
    for (const s of alive) {
      if ((s.host ?? '__local__') === host && s.acpRuntimeId && s.claudeSessionId) runtimeIds[s.claudeSessionId] = s.acpRuntimeId;
    }
    try {
      const first = await conn.send('usage.budget.list', { runtimeIds, home: WALNUT_HOME }, SWEEP_HOST_MS);
      let listed = first.ok ? first.result as { budgets?: ListedBudget[]; pricesHash?: string | null } | undefined : undefined;
      // A host holding another price list gets this one (once per change).
      if (listed && listed.pricesHash !== prices.hash && !opts.shouldStop?.() && pricesDue(host, conn, prices.hash)) {
        pricesPushed.set(host, { conn, hash: prices.hash, at: Date.now() });
        const again = await conn.send('usage.budget.list', { runtimeIds, home: WALNUT_HOME, prices }, SWEEP_HOST_MS);
        if (again.ok) listed = again.result as typeof listed;
      }
      if (listed?.budgets) {
        pausesSeen.set(host, { at: Date.now(), pauseIds: new Set(listed.budgets.filter((x) => x.state === 'paused' && x.pauseId).map((x) => x.pauseId!)) });
      }
      return listed?.budgets ?? [];
    } catch { return []; }
  }));
  const listedPauses = new Set<string>();
  for (const budget of lists.flat()) {
    if (budget.state !== 'paused' || !budget.pauseId) continue;
    paused += 1;
    listedPauses.add(budget.pauseId);
    if (letteredPauses.has(budget.pauseId) || opts.shouldStop?.()) continue;
    // Many new pauses at once (the first pass after a restart) share the loop with its other work.
    if (sharedLoopBudget.over()) await sharedLoopBudget.yieldTurn();
    if (await sendPauseLetter(budget)) sent += 1;
    letteredPauses.add(budget.pauseId);
  }
  for (const pauseId of letteredPauses) if (!listedPauses.has(pauseId)) letteredPauses.delete(pauseId);
  return { hosts, paused, sent };
}

/** This host has not been handed this price list on this connection within the last minute. */
function pricesDue(host: string, conn: object, hash: string): boolean {
  const last = pricesPushed.get(host);
  return !last || last.conn !== conn || last.hash !== hash || Date.now() - last.at >= PRICES_PUSH_AGAIN_MS;
}

async function sendPauseLetter(budget: ListedBudget): Promise<boolean> {
  const { findLetterByOp, sendLetterOnce } = await import('../human-inbox/store.js');
  const { walnutLetterLanguage } = await import('../human-inbox/walnut-letters/languages.js');
  const opKey = `${BUDGET_PAUSED.id}:${budget.pauseId}`;
  // A pause lettered before this server started: found by its op key, nothing rendered.
  if (await findLetterByOp(opKey)) return false;
  const session = await getSessionByClaudeId(budget.sid);
  const letter = BUDGET_PAUSED.render(await walnutLetterLanguage(), letterParams(budget, session?.title ?? ''));
  const { duplicate } = await sendLetterOnce({
    subject: letter.subject,
    type: BUDGET_PAUSED.type,
    markdown: letter.markdown,
    ...(session?.taskId ? { taskRefs: [session.taskId] } : {}),
    sender: { sessionId: 'external', host: session?.host ?? 'local' },
  // By the pause alone: a budget that follows its session to a new thread id keeps its pause.
  }, { opKey });
  return !duplicate;
}
