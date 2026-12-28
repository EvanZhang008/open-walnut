/**
 * The report-level part of an ask a card took (ask-taken.ts, thread-report-ask.ts askNowOnThread,
 * askOnNeedsThread): the field a task's report keeps it in (`ask_taken`), how it is taken off, carried
 * by a newer report, and put back. Pure; no I/O, so every writer of a task's report can import it.
 *
 * Several at once (2026-12-16 review: a newer report asking another decision B dropped A, a take of B
 * overwrote it, and A was asked nowhere once its card left needs). `ask_taken` stays the newest one,
 * read by an older build exactly as before; the one taken before it rides inside it, as its ask's own
 * `ask_taken`, and so on down (newest first). An older build asks the newest back by spreading its ask
 * fields into the report, so the next one lands as that report's `ask_taken` and it handles that one
 * as its single slot; its carry spreads the newest whole, so every one rides along. At most TAKEN_MAX.
 */
import type { StatusReport } from '../user-status.js';
import { ASK_FIELDS, besideQuestion, workReportOf } from '../turn-said.js';
import { isDecisionId, memoryOf, sameTaskDecision, type DecisionWords } from '../ask-decision.js';
import type { OrgThread } from './threads-model.js';
import { certainAskId, holdsDecisionId, shownAskId } from './ask-id-words.js';

/**
 * The most decisions a task's report keeps taken at once. A take past it is refused (takenFull): the
 * report keeps asking that one beside its card, two places at worst, never none. Handing the oldest
 * back instead would only have it taken again by its card still in needs.
 */
export const TAKEN_MAX = 5;
/** A read never walks a chain deeper than this, whatever the data holds. */
const CHAIN_DEPTH = 16;

/** The report asking nothing of its own: its other words stay, and its state, which is what its turn said when the question was kept past it. Pure. */
export function withoutOwnAsk(report: StatusReport): StatusReport {
  const next: StatusReport = { ...workReportOf(report) };
  for (const f of ASK_FIELDS) delete next[f];
  return next;
}

/** Completed for longer than this and then reopened: what its report asked before the close is over (reportAfterReopen). */
export const REOPEN_ASK_GRACE_MS = 60 * 60_000;

/**
 * The report a task keeps when it leaves COMPLETE, or undefined to keep it as stored. A report from
 * before the close that still asks him, waits on him, or holds an ask a card took off it, on a task
 * that stayed closed longer than REOPEN_ASK_GRACE_MS, loses all of that: the close settled it, and
 * whatever wakes the task later (a late mail, a peer's note) must not put a question of weeks ago
 * back in Needs you or on a new thread (2026-12-23: a task closed on 11-24 was woken by an old mail
 * and its November question came back as a new thread). Its words (now, next) and its times stay,
 * and so does the memory of the decision it asked (`last_ask`): the same decision asked again
 * under its id is still the one an answer was recorded for while the task was closed.
 * A close undone within the grace was a slip, and the ask stands. A close time that holds only a
 * day (a sync service's) counts as that day's end. Pure.
 */
export function reportAfterReopen(report: StatusReport | null | undefined, completedAt: string | null | undefined, nowIso: string): StatusReport | undefined {
  if (!report || !completedAt) return undefined;
  // Only a day: the report of that same day is from before the close.
  const closed = /^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/.test(completedAt) ? Date.parse(completedAt.slice(0, 10)) + 24 * 60 * 60_000 - 1 : Date.parse(completedAt);
  if (!Number.isFinite(closed) || !(Date.parse(report.at) <= closed) || Date.parse(nowIso) - closed <= REOPEN_ASK_GRACE_MS) return undefined;
  const asks = report.state === 'needs' || report.state === 'waiting' || !!(report as TakenReport).ask_taken;
  if (!asks) return undefined;
  const next: TakenReport = withoutOwnAsk(report);
  delete next.ask_taken;
  delete next.needs_since;
  delete next.waiting_on;
  delete next.waiting_kind;
  delete next.handed_ask;
  delete next.state;
  const memory = memoryOf(report);
  if (memory) next.last_ask = memory;
  return next;
}

/**
 * The task's own ask a needs card took off its report (askNowOnThread, askOnNeedsThread), kept on
 * that report (`ask_taken`) so it is asked again, word for word, if the card stops asking without
 * his answer (ask-taken.ts). A newer report carries it over (withTakenCarried) unless it asks that
 * decision itself. An older version keeps the field unread when it writes no report of its own.
 */
export interface AskTaken {
  /** The card that took it. */
  thread: string;
  /** When it took it. */
  at: string;
  /** The report's own ask as it was: its ask fields (ASK_FIELDS), stamped; in a chain, the one taken before it as `ask_taken`. */
  ask: Partial<StatusReport>;
  /**
   * When the report it was taken from asked it (that report's time): his word since then answers it,
   * whichever newer report carries it now. Absent in data the first build wrote: the report's own time.
   */
  asked_at?: string;
  /**
   * When the task first asked another decision after this one (a later take's asked_at, or a report
   * that said itself it asks another one): his input to the session from then on answers that one,
   * not this. Absent: none asked since. An older build keeps it unread.
   */
  next_at?: string;
}
type TakenReport = StatusReport & { ask_taken?: AskTaken };

const validTaken = (t: unknown): t is AskTaken => {
  const x = t as AskTaken | null;
  return !!x && typeof x === 'object' && typeof x.thread === 'string' && typeof x.at === 'string' && !!x.ask && typeof x.ask === 'object' && typeof x.ask.ask === 'string' && !!x.ask.ask.trim();
};
const okTime = (s: string | undefined): s is string => !!s && Number.isFinite(Date.parse(s));
const earliest = (a: string | undefined, b: string | undefined): string | undefined => (!okTime(a) ? (okTime(b) ? b : undefined) : !okTime(b) || Date.parse(a) <= Date.parse(b) ? a : b);
/** One take: the card and when it took it. */
const keyOf = (t: AskTaken): string => `${t.thread}@${t.at}`;

/** The newest ask a card took off this report (its `ask_taken`, as stored), or null. Pure. */
export function askTakenOf(r: StatusReport | null | undefined): AskTaken | null {
  const t = (r as TakenReport | null | undefined)?.ask_taken;
  return validTaken(t) ? t : null;
}

/**
 * Every ask a card took off this report, oldest first, each on its own (its ask without the one
 * before it) and with when it was asked (the report's own time in data the first build wrote). A
 * broken link ends the chain. Pure.
 */
export function takenAsksOf(r: StatusReport | null | undefined): AskTaken[] {
  const out: AskTaken[] = [];
  let t: unknown = (r as TakenReport | null | undefined)?.ask_taken;
  for (let i = 0; i < CHAIN_DEPTH && validTaken(t); i++) {
    const { ask_taken: before, ...ask } = t.ask as Partial<StatusReport> & { ask_taken?: unknown };
    out.push({ ...t, ask, asked_at: okTime(t.asked_at) ? t.asked_at : r!.at });
    t = before;
  }
  return out.reverse();
}

/**
 * `r` holding `list` (oldest first) as its chain, each one's next_at no later than the next take's
 * ask when that came after its own. A decision asked back keeps its report's older time, so its
 * retake can carry an `asked_at` before the one ahead of it: that one's window of his input is not
 * cut by it (review 2026-12-16: it shrank to nothing, and his answer in the session chat was lost).
 * None: no `ask_taken`. Pure.
 */
function withChain(r: StatusReport, list: readonly AskTaken[]): StatusReport {
  const { ask_taken: _was, ...rest } = r as TakenReport;
  let head: AskTaken | undefined;
  list.forEach((e, i) => {
    const { next_at: _n, ask_taken: _c, ...entry } = e as AskTaken & { ask_taken?: unknown };
    const after = (at: string | undefined): at is string => okTime(at) && !(okTime(e.asked_at) && Date.parse(at) <= Date.parse(e.asked_at));
    const nextAt = list.slice(i + 1).map((x) => x.asked_at).filter(after).reduce<string | undefined>((m, at) => earliest(m, at), e.next_at);
    head = { ...entry, ...(nextAt ? { next_at: nextAt } : {}), ask: { ...e.ask, ...(head ? { ask_taken: head } : {}) } as Partial<StatusReport> };
  });
  return head ? ({ ...rest, ask_taken: head } as TakenReport) : (rest as StatusReport);
}

/** When the newest ask a card took off `r` was asked: his word at or after it answers it (ask-taken.ts takenAskHeld). Pure. */
export function takenAskedAt(r: StatusReport): string {
  const t = askTakenOf(r);
  return okTime(t?.asked_at) ? t.asked_at : r.at;
}

/** A taken ask as the threads compare it: its decision id, its words, its choices. */
export function takenWords(t: AskTaken): DecisionWords {
  const a = t.ask;
  return { id: a.ask_id, ask: a.ask, ...(a.ask_options?.length ? { options: a.ask_options.map((o) => o.label) } : {}) };
}
const sameTaken = (a: AskTaken, b: AskTaken): boolean => sameTaskDecision(takenWords(a), takenWords(b));

/**
 * The ask a card takes, under the id that card holds when the session named it (2026-12-19, main CI
 * red on tests/e2e/reply-card-one-decision-words.test.ts): a status answer that says the card's id
 * (FOR_USER_ASK_ID) asks that card's decision, in whatever words. Stamped against the report before
 * it (ask-decision.ts stampAskDecision), the task's older words kept the task's older id; no card held
 * that one, so the derive after (ask-taken.ts takenAskHeld) asked it again on the task beside the card
 * still asking it. `stamped`: the answer as stamped; `declared`: the id the session said; `card`: the
 * card the take found. Unchanged when the card was not found by that id. Pure.
 */
export function stampedAsCardHolds(stamped: StatusReport, card: Pick<OrgThread, 'askId' | 'askIdByWords'>, declared: string | undefined): StatusReport {
  const id = shownAskId(card);
  if (!id || !holdsDecisionId(card, declared) || stamped.ask_id === id) return stamped;
  return { ...stamped, ask_id: id, ask_said: true };
}

/**
 * The ask a card takes because it asks it word for word, under the id that card holds for certain: one decision has one id at
 * both, so his answer to it on the card is his answer to the report's (2026-12-28: each kept its own, he pressed Yes, and a turn
 * that had not read it asked the same words again under a third). What the report's own id was counted by (its revision, what
 * was new) stays behind with it. Unchanged when the card holds none for certain. Pure.
 */
export function underCardsId(stamped: StatusReport, card: Pick<OrgThread, 'askId' | 'askIdByWords'>): StatusReport {
  const id = certainAskId(card);
  if (!isDecisionId(id) || stamped.ask_id === id) return stamped;
  const { ask_rev: _rev, ask_new: _new, ask_legacy_key: _legacy, ask_said: _said, ...rest } = stamped;
  return { ...rest, ask_id: id };
}

/** `next` (the report asking nothing of its own) remembering the ask of `was` that card `thread` took, beside the ones `was` kept (the same decision taken again replaces its older take). Pure. */
export function takenOff(next: StatusReport, was: StatusReport, thread: string, at: string): StatusReport {
  const ask: Partial<StatusReport> = {};
  for (const f of ASK_FIELDS) if (was[f] !== undefined) (ask as Record<string, unknown>)[f] = was[f];
  const taken: AskTaken = { thread, at, ask, asked_at: was.at };
  return withChain(next, [...takenAsksOf(was).filter((e) => !sameTaken(e, taken)), taken]);
}

/** A take of `ask` off `stored` is refused: TAKEN_MAX other decisions are taken already (TAKEN_MAX). Pure. */
export function takenFull(stored: StatusReport | null | undefined, ask: DecisionWords): boolean {
  return takenAsksOf(stored).filter((e) => !sameTaskDecision(takenWords(e), ask)).length >= TAKEN_MAX;
}

/** A report that says itself what it asks: its own ask, one it points at another task's, or one it hands a node above it. Pure. */
export const saysWhatItAsks = (r: StatusReport): boolean =>
  (r.state === 'needs' && (!!r.ask?.trim() || r.kindless_ask === true)) || !!r.same_as || !!r.decision_owner || !!r.same_as_request || !!r.handed_ask;

/** The words of the decision a report says it asks (its own, one it points at, one it handed), or null when it names none. Pure. */
function saidWords(r: StatusReport): DecisionWords | null {
  if (r.state === 'needs' && r.ask?.trim()) return { id: r.ask_id, ask: r.ask, ...(r.ask_options?.length ? { options: r.ask_options.map((o) => o.label) } : {}) };
  if (r.handed_ask?.ask?.trim()) return { ask: r.handed_ask.ask };
  return null;
}

/**
 * A newer report `next` about to replace `stored`, with the asks cards took off `stored` carried over
 * (2026-12-15 review: after the card took the question, the session's next status answer said what it
 * works on and asked nothing; that report held no `ask_taken`, so when the card then left needs
 * without his answer nothing asked the decision). Every writer that replaces a task's report runs
 * this inside its write, against the report as stored then (tests/core/org/ask-taken-writers-guard.test.ts).
 * Carried, each keeps when it was asked (`asked_at`), so his word since still answers it; whether
 * it is asked again stays takenAskHeld's call (ask-taken.ts). The ones `next` holds itself (a take
 * of its own, askOnNeedsThread, or a spread of the stored report) join them, one decision once, the
 * newer take winning. Dropped: only one `next` asks itself, by the one task's rule (sameTaskDecision:
 * the same decision asked again is taken again by its own door). A report asking another decision
 * keeps them (2026-12-16 review: dropping A for B left A asked nowhere once A's card left needs) and
 * marks when that one was asked (`next_at`); while it asks, they wait (takenAskHeld 'asks'). His own
 * report carries them too: his report is no answer to a decision (user-status.ts askStands reads his
 * input to the session and his messages on its cards, as takenAskHeld does); he answers or closes it
 * on the card.
 *
 * `seen`: the report the writer read when it made `next`. When the stored one is that report with a
 * taken ask asked again meanwhile (askedBackMeanwhile: a derive's askTakenBack between the writer's
 * read and its write), `next` never saw it come back, so it carries that one as `seen` held it (review
 * 2026-12-15: a turn-end answer made before the ask-back replaced the report asking it, and the
 * decision was asked nowhere). Pure; `next` itself when nothing changes.
 */
export function withTakenCarried(next: StatusReport, stored: StatusReport | null | undefined, seen?: StatusReport | null): StatusReport {
  const own = takenAsksOf(next);
  const carried = [...takenAsksOf(stored), ...askedBackMeanwhile(stored, seen)];
  if (!own.length && !carried.length) return next;
  const list: AskTaken[] = [];
  // The stored ones first: a spread of the stored report holds the same takes, stamped as stored.
  for (const e of [...carried, ...own]) {
    if (list.some((m) => keyOf(m) === keyOf(e))) continue;
    const same = list.findIndex((m) => sameTaken(m, e));
    if (same >= 0) { if (Date.parse(e.at) < Date.parse(list[same].at)) continue; list.splice(same, 1); }
    list.push(e);
  }
  list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const said = saidWords(next);
  const says = saysWhatItAsks(next);
  const kept = list
    .filter((e) => !(said && sameTaskDecision(takenWords(e), said)))
    .map((e) => (says ? { ...e, next_at: earliest(e.next_at, next.at) } : e));
  const out = withChain(next, kept);
  return JSON.stringify((out as TakenReport).ask_taken) === JSON.stringify((next as TakenReport).ask_taken) ? next : out;
}

/** The taken asks of `seen` that `stored` asks again (withTakenAskBack meanwhile: same report time, asking those words, no longer taken). Pure. */
export function askedBackMeanwhile(stored: StatusReport | null | undefined, seen: StatusReport | null | undefined): AskTaken[] {
  if (!stored || !seen || stored.at !== seen.at || stored.state !== 'needs') return [];
  const still = new Set(takenAsksOf(stored).map(keyOf));
  return takenAsksOf(seen).filter((e) => !still.has(keyOf(e)) && stored.ask === e.ask.ask);
}

/**
 * The report asking again one ask a card took off it, as it was (`which`, else the oldest), the
 * others kept; its memory of it goes: it asks it. The others are marked asked before it (`next_at`
 * no later than `at`, when it is asked again; else the report's time): what he types from then on
 * answers the one asked again, not them. Pure.
 */
export function withTakenAskBack(r: StatusReport, which?: AskTaken, at?: string): StatusReport {
  const list = takenAsksOf(r);
  const back = which ? list.find((e) => keyOf(e) === keyOf(which)) : list[0];
  if (!back) return r;
  const mark = okTime(at) ? at : r.at;
  const others = list.filter((e) => e !== back).map((e) => ({ ...e, next_at: earliest(e.next_at, mark) }));
  const { last_ask: _last, ...rest } = withChain(r, others) as TakenReport;
  return { ...besideQuestion(rest, back.ask), ...back.ask };
}

/**
 * The derive's one write of the chain (thread-report-ask.ts askTakenBack): the asks his word or his
 * close settled go (`settled`), and `back`, when given, is asked again at `at`. Pure; `r` when nothing moves.
 */
export function takenAskedBack(r: StatusReport, back: AskTaken | null, settled: readonly AskTaken[], at: string): StatusReport {
  const gone = new Set(settled.map(keyOf));
  const list = takenAsksOf(r);
  const kept = list.filter((e) => !gone.has(keyOf(e)));
  const base = kept.length === list.length ? r : withChain(r, kept);
  return back ? withTakenAskBack(base, back, at) : base;
}

/** The take `t` is still on `r`'s chain (the same card, taken at the same time). Pure. */
export function stillTaken(r: StatusReport | null | undefined, t: AskTaken): boolean {
  return takenAsksOf(r).some((e) => keyOf(e) === keyOf(t));
}
