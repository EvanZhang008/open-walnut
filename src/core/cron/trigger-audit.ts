/**
 * A trigger's audit trail: what every check decided, and for a fire, what was
 * delivered where.
 *
 * Why it exists: `state.lastCheck` is ONE snapshot, so a trigger that fired at
 * 09:04 and has been quiet since looks — three hours later, from the UI — exactly
 * like a trigger that never ran. The user's question ("not sure if this works,
 * I don't see how it triggered, what got injected?") is unanswerable from a
 * single field, and answering it by grepping a daemon log is not a product.
 *
 * TWO bounded lists rather than one, because they answer different questions and
 * one would starve the other: a 30s trigger produces 120 quiet checks an hour, so
 * a single list of 20 loses every fire within ten minutes.
 *  - `checkLog` — the last N checks of ANY outcome: proof the clock is alive and
 *    where the errors are.
 *  - `fireLog` — the last N fires with the delivery result and a preview of the
 *    exact text the session received: the answer to "what did it inject".
 *
 * Everything here is pure so the shape is pinned by unit tests, and so the
 * append happens inside the same locked persist the check already does (no extra
 * write per check).
 */

import type { TriggerAuditEntry, TriggerAuditDelivery, TriggerLastCheck } from './types.js';
import { LATE_DELIVERY_MS } from './trigger-timing.js';

export { LATE_DELIVERY_MS };

/** Recent activity: ~2 minutes at the 10s floor, hours at a sane cadence. */
export const TRIGGER_CHECK_LOG_MAX = 12;
/** Fires are rare and are the thing being audited, so they get their own depth. */
export const TRIGGER_FIRE_LOG_MAX = 10;
/**
 * How much of the delivered message the audit keeps. Long enough to recognise
 * the prompt and the first item, short enough that ten of them do not turn
 * cron-jobs.json into a transcript store — the session itself holds the full
 * text, and this preview is what tells you WHICH message to go read.
 */
export const INJECTED_PREVIEW_CAP = 600;

/** Newest first, bounded. Never mutates the input (the store may be shared). */
export function appendAudit(
  list: TriggerAuditEntry[] | undefined,
  entry: TriggerAuditEntry,
  max: number,
): TriggerAuditEntry[] {
  const base = Array.isArray(list) ? list : [];
  return [entry, ...base].slice(0, Math.max(1, max));
}

/**
 * `entry` put in its place by time (newest first), unless the list already has a row of that time and
 * outcome: a check a host ran while no server took it, reported later than one after it
 * (providers/trigger-unsent-checks.ts). One older than every row of a full list is left out.
 */
export function insertAuditByTime(
  list: TriggerAuditEntry[] | undefined,
  entry: TriggerAuditEntry,
  max: number,
): TriggerAuditEntry[] {
  const base = Array.isArray(list) ? list : [];
  if (base.some((e) => e.atMs === entry.atMs && e.outcome === entry.outcome)) return base;
  const at = base.findIndex((e) => e.atMs < entry.atMs);
  // Older than every row of a full list: it would be cut at once, so nothing changes (and nothing is written).
  if (at < 0 && base.length >= Math.max(1, max)) return base;
  const next = at < 0 ? [...base, entry] : [...base.slice(0, at), entry, ...base.slice(at)];
  return next.slice(0, Math.max(1, max));
}

/** The preview, flattened and clamped, with the total length kept separately. */
export function injectedPreview(text: string): { chars: number; preview: string } {
  const chars = text.length;
  const flat = text.replace(/\r/g, '');
  if (flat.length <= INJECTED_PREVIEW_CAP) return { chars, preview: flat };
  let cut = flat.slice(0, INJECTED_PREVIEW_CAP);
  // Never end on a lone high surrogate. Slicing UTF-16 units splits an astral
  // character (an emoji in a delivered item, a rare CJK glyph) in half, and the
  // half then rides into cron-jobs.json - strict JSON readers reject a lone
  // surrogate and the whole file stops parsing, which has cost this repo a real
  // incident before. Same reason sessionHandle caps by code point.
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return { chars, preview: `${cut}…` };
}

/**
 * A fire's delivery, as the audit records it. `retrying` is deliberately its own
 * status and not an error: the fire is still owned by the daemon (unacked) and
 * will be delivered again, so calling it a failure would be a lie the user then
 * acts on.
 */
export function auditDelivery(input: {
  status: 'ok' | 'error';
  retry: boolean;
  summary?: string;
  error?: string;
  sessionId?: string;
  heldMessageId?: string;
}): TriggerAuditDelivery {
  return {
    status: input.retry ? 'retrying' : input.status,
    ...(input.summary ? { summary: clampStored(input.summary) } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.error ? { error: clampStored(input.error) } : {}),
    ...(input.heldMessageId ? { heldMessageId: input.heldMessageId } : {}),
  };
}

/**
 * Bound on the delivery strings the audit stores. The executor's summary and a
 * failure's message are not produced by this module: a summary names a session
 * whose title is arbitrary, and an error can carry a subprocess's whole stderr.
 * Ten fire rows holding tens of KB each would turn the cron store into a log.
 */
export const AUDIT_TEXT_CAP = 200;

/** One line, clamped, never ending on half an astral character. */
function clampStored(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= AUDIT_TEXT_CAP) return flat;
  const cut = flat.slice(0, AUDIT_TEXT_CAP);
  const last = cut.charCodeAt(cut.length - 1);
  return `${last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut}…`;
}

/** Drop undefined-valued keys so a stored entry has no noise in it. */
function compact(entry: TriggerAuditEntry): TriggerAuditEntry {
  const out = {} as Record<string, unknown>;
  for (const [k, v] of Object.entries(entry)) {
    if (v !== undefined) out[k] = v;
  }
  return out as TriggerAuditEntry;
}

export function checkedAuditEntry(input: {
  atMs: number;
  outcome: 'quiet' | 'error';
  reason?: TriggerAuditEntry['reason'];
  durationMs?: number;
  error?: string;
  warnings?: readonly string[];
  killedAtLimit?: boolean;
  limitSeconds?: number;
  fault?: TriggerAuditEntry['fault'];
  unreadable?: true;
  reportedLate?: true;
}): TriggerAuditEntry {
  return compact({
    atMs: input.atMs,
    outcome: input.outcome,
    reason: input.reason,
    durationMs: input.durationMs,
    error: input.error,
    warnings: auditWarnings(input.warnings),
    killedAtLimit: input.killedAtLimit ? true : undefined,
    limitSeconds: input.limitSeconds,
    fault: input.fault,
    unreadable: input.unreadable,
    reportedLate: input.reportedLate,
  });
}

/** Most warnings one row keeps: the History line shows the first, the rest are for the curious. */
const AUDIT_WARNINGS_MAX = 3;

/** A row's warnings, bounded like every other string the audit stores; undefined when none. */
export function auditWarnings(warnings: readonly unknown[] | undefined): string[] | undefined {
  if (!Array.isArray(warnings)) return undefined;
  const kept = [...new Set(warnings.filter((w): w is string => typeof w === 'string' && w.trim() !== '').map(clampStored))];
  return kept.length ? kept.slice(0, AUDIT_WARNINGS_MAX) : undefined;
}

export function firedAuditEntry(input: {
  atMs: number;
  seq: number;
  items: number;
  durationMs?: number;
  /** The time limit the check that made this fire ran under. */
  limitSeconds?: number;
  error?: string;
  /** The caller's authoritative attempt number for THIS fire (state.fireRetry). */
  attempts?: number;
  /** A backlog delivered as one envelope: how many fires, and when the oldest was. */
  coalesced?: number;
  firstAtMs?: number;
  /** When the delivery started; kept only when that was late (LATE_DELIVERY_MS). */
  deliveredAtMs?: number;
  delivery: TriggerAuditDelivery;
  injected?: { chars: number; preview: string };
  warnings?: readonly string[];
}): TriggerAuditEntry {
  const merged = input.coalesced !== undefined && input.coalesced > 1;
  const oldest = merged && input.firstAtMs !== undefined ? input.firstAtMs : input.atMs;
  const late = input.deliveredAtMs !== undefined && input.deliveredAtMs - oldest > LATE_DELIVERY_MS;
  return compact({
    atMs: input.atMs,
    outcome: 'fired',
    seq: input.seq,
    items: input.items,
    durationMs: input.durationMs,
    limitSeconds: input.limitSeconds,
    error: input.error,
    attempts: input.attempts !== undefined && input.attempts > 1 ? input.attempts : undefined,
    coalesced: merged ? input.coalesced : undefined,
    firstAtMs: merged ? input.firstAtMs : undefined,
    deliveredAtMs: late ? input.deliveredAtMs : undefined,
    delivery: input.delivery,
    injected: input.injected,
    warnings: auditWarnings(input.warnings),
  });
}

/**
 * A WAKE-fired run's audit line: the routine ran because enough events arrived.
 *
 * Same row shape as a trigger's fire so one list reads uniformly, minus the
 * daemon's (epoch, seq) — a wake fire is counted by this server, has no daemon
 * sequence, and is never replayed, so there are no attempts to fold. `items` is
 * the counter value the dispatch observed, which is exactly what the run
 * consumed. It exists for the same reason the trigger trail does: without it, a
 * run woken by 20 new items is indistinguishable from the clock's own tick, and
 * nothing records what was injected.
 */
export function wakeAuditEntry(input: {
  atMs: number;
  items: number;
  durationMs?: number;
  error?: string;
  delivery: TriggerAuditDelivery;
  injected?: { chars: number; preview: string };
}): TriggerAuditEntry {
  return compact({
    atMs: input.atMs,
    outcome: 'fired',
    items: input.items,
    durationMs: input.durationMs,
    error: input.error,
    delivery: input.delivery,
    injected: input.injected,
  });
}

/**
 * Fold a RUN'S OUTCOME into the row that recorded its dispatch, or append it.
 *
 * Why this is not just `appendAudit`: a run has two moments and they are learned
 * by two different layers. The dispatch row is written by applyJobResult the
 * instant the executor returned ("fired, 22 items, a session was started"); how
 * the run actually ENDED is only known later, by whoever watches the session
 * (src/core/triage/runs.ts). Appending would make one run read as two fires —
 * exactly the confusion this trail exists to remove — so the outcome merges into
 * the newest fired row when that row belongs to this run, and is appended when
 * there is none (a clock-driven run writes no dispatch row at all, because
 * applyJobResult only logs a fire when a wake counter was consumed).
 *
 * `ref` is what makes "belongs to this run" decidable, and it is deliberately an
 * identity rather than a time window: two runs of the same routine can start
 * inside a minute of each other, so "the newest row, recently" would hand run 1's
 * verdict to run 2's row. An executor that starts a session puts the task id in
 * its dispatch summary, so the row that names THIS run's task is the row to
 * update; anything else appends. The OLD row is spread first so its `injected`
 * preview survives an outcome that carries none.
 */
export function mergeRunOutcome(
  list: TriggerAuditEntry[] | undefined,
  entry: TriggerAuditEntry,
  ref: string,
  max: number,
): TriggerAuditEntry[] {
  const base = Array.isArray(list) ? list : [];
  const at = ref
    ? base.findIndex((e) => isRunRow(e, ref))
    : -1;
  // No row of this run yet: its fire is recorded once its start returns, and a run can end
  // first (a session that answers at once). Kept apart, named, for that row to fold in.
  if (at < 0) return appendAudit(base, ref ? { ...entry, outcomeOf: ref } : entry, max);
  const merged = [...base];
  merged[at] = {
    ...base[at],
    ...entry,
    // The dispatch knew the real batch size and the text it sent; an outcome that
    // counted neither must not overwrite them with nothing.
    items: entry.items ?? base[at].items,
    delivery: entry.delivery ?? base[at].delivery,
    injected: entry.injected ?? base[at].injected,
  };
  return merged.slice(0, Math.max(1, max));
}

/** Whether this fire's row names run `ref`. A fire held for the task's move names the task too, and is no run of it. */
function isRunRow(row: TriggerAuditEntry, ref: string): boolean {
  return row.outcome === 'fired' && !row.delivery?.heldMessageId && (row.delivery?.summary ?? '').includes(ref);
}

/** Where one job keeps its fires: the fire log, the check log, and `lastCheck` when the newest check fired. */
type FireRecords = { fireLog?: TriggerAuditEntry[]; checkLog?: TriggerAuditEntry[]; lastCheck?: TriggerLastCheck };

/**
 * What became known of a fire after its row was written, put on every place that shows the fire: an
 * outcome written on the fire log alone had the short list say "delivery error" while the full record
 * (check log, lastCheck) still said the message would be sent. `patch` answers the row's new version,
 * or null to leave it. True when a row changed.
 */
export function patchFireRows(state: FireRecords, patch: (row: TriggerAuditEntry) => TriggerAuditEntry | null, logs: readonly ('fireLog' | 'checkLog')[] = ['fireLog', 'checkLog']): boolean {
  let changed = false;
  for (const log of logs) {
    state[log] = state[log]?.map((row) => {
      const next = row.outcome === 'fired' ? patch(row) : null;
      if (!next) return row;
      changed = true;
      if (state.lastCheck?.outcome === 'fired' && state.lastCheck.atMs === row.atMs) {
        const { error: _old, ...rest } = state.lastCheck;
        state.lastCheck = next.error ? { ...rest, error: next.error } : rest;
      }
      return compact(next);
    });
  }
  return changed;
}

/** A run's later outcome on every record of its fire: `ref` names the run (mergeRunOutcome). */
export function applyRunOutcome(state: FireRecords, entry: TriggerAuditEntry, ref: string): void {
  state.fireLog = mergeRunOutcome(state.fireLog, entry, ref, TRIGGER_FIRE_LOG_MAX);
  let found = false;
  patchFireRows(state, (row) => {
    if (found || !isRunRow(row, ref)) return null;
    found = true;
    return { ...row, error: entry.error, delivery: entry.delivery ?? row.delivery };
  }, ['checkLog']);
}

/**
 * Append a fire's own row (the one that names its run's task in its summary), folding in that
 * run's outcome when the outcome came first (mergeRunOutcome kept it as `outcomeOf`). The result
 * is the row the usual order gives: one row per run, with its batch, its preview and its verdict
 * (2026-11-26: a triage run whose mock CLI answered at once had two rows, and the fire's row never
 * said "ended ok", tests/e2e/triage-run.test.ts).
 */
export function appendFireRow(
  list: TriggerAuditEntry[] | undefined,
  entry: TriggerAuditEntry,
  max: number,
): TriggerAuditEntry[] {
  const appended = appendAudit(list, entry, max);
  return entry.outcome === 'fired' ? foldEarlyOutcome(appended, entry.delivery?.summary, max) : appended;
}

/**
 * The fire row whose summary is `fireSummary` is in `list` now: fold into it the outcome of its
 * run that came first (kept apart as `outcomeOf` by mergeRunOutcome), as the usual order would
 * have merged it. Both ways a fire's row is written call it: its first append (appendFireRow)
 * and a later attempt's merge (mergeFireAttempt), since a first attempt that failed names no task
 * yet, so the outcome can only be matched once a retry's summary names it.
 */
function foldEarlyOutcome(list: TriggerAuditEntry[], fireSummary: string | undefined, max: number): TriggerAuditEntry[] {
  if (!fireSummary) return list;
  const early = list.findIndex((e) => !!e.outcomeOf && fireSummary.includes(e.outcomeOf));
  if (early < 0) return list;
  const { outcomeOf, ...outcome } = list[early]!;
  return mergeRunOutcome(list.filter((_, i) => i !== early), outcome, outcomeOf!, max);
}

/**
 * Fold a fire's later attempt into the entry it belongs to instead of appending a
 * second row. A transient delivery failure is replayed by the daemon about once a
 * minute, so three attempts of ONE fire would otherwise read as three fires —
 * exactly the confusion this trail exists to remove. Matched on (epoch, seq)
 * carried by the caller: same fire, updated verdict.
 */
export function mergeFireAttempt(
  list: TriggerAuditEntry[] | undefined,
  entry: TriggerAuditEntry,
  max: number,
): TriggerAuditEntry[] {
  const base = Array.isArray(list) ? list : [];
  const at = base.findIndex((e) => isFireRowOf(e, entry));
  // A first attempt is a fire's own row: a run that ended while it was being delivered (a clock
  // routine's session that answered at once) left its outcome waiting for it.
  if (at < 0) return appendFireRow(base, entry, max);
  const merged = [...base];
  // Spread the OLD row first: a later attempt that failed before building the
  // envelope carries no injected preview, and dropping the one attempt 1 did
  // record would lose the answer to "what was it trying to send".
  merged[at] = {
    ...base[at],
    ...entry,
    attempts: entry.attempts ?? (base[at].attempts ?? 1) + 1,
  };
  // A retry that delivered names the run's task for the first time: an outcome that came while
  // the failed attempt's row named none is folded in now.
  return foldEarlyOutcome(merged.slice(0, Math.max(1, max)), merged[at].outcome === 'fired' ? merged[at].delivery?.summary : undefined, max);
}

/** The fired row of fire (epoch, seq): a batch's row carries its first fire's seq (trigger-apply.ts identity). Pure. */
export function isFireRowOf(e: TriggerAuditEntry, fire: { epoch?: string; seq?: number }): boolean {
  return e.outcome === 'fired' && e.seq === fire.seq && (e.epoch ?? '') === (fire.epoch ?? '');
}

/** Why fire's row takes no answer now: not written yet, or answered already; null when it does. Pure. */
export function fireAnswerRefusal(list: TriggerAuditEntry[] | undefined, fire: { epoch?: string; seq: number }): 'no-row' | 'answered' | null {
  const row = Array.isArray(list) ? list.find((e) => isFireRowOf(e, fire)) : undefined;
  return !row ? 'no-row' : row.answer ? 'answered' : null;
}

/**
 * How the turn that took fire ended, set on its row (and `ackNote` when its message carried the
 * noisy-trigger line: routines/trigger-ack-streak.ts). Never adds a row, so no early outcome waits
 * on it; a row already answered keeps its answer. Pure.
 */
export function withFireAnswer(
  list: TriggerAuditEntry[] | undefined,
  fire: { epoch?: string; seq: number },
  answer: 'ack' | 'words',
  ackNote = false,
): TriggerAuditEntry[] {
  const base = Array.isArray(list) ? list : [];
  return base.map((e) => (isFireRowOf(e, fire) && !e.answer ? { ...e, answer, ...(ackNote ? { ackNote: true } : {}) } : e));
}
