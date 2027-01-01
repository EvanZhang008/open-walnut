/**
 * The report-level part of an ask a card took (ask-taken.ts, thread-report-ask.ts askNowOnThread,
 * askOnNeedsThread): the field a task's report keeps it in (`ask_taken`), how it is taken off, carried
 * by a newer report, and put back. Pure; no I/O, so every writer of a task's report can import it.
 *
 * Several at once: with a single slot, a newer report asking another decision B would drop A, or a take
 * of B overwrite it, and A would be asked nowhere once its card left needs. `ask_taken` stays the newest one,
 * read by an older build exactly as before; the one taken before it rides inside it, as its ask's own
 * `ask_taken`, and so on down (newest first). An older build asks the newest back by spreading its ask
 * fields into the report, so the next one lands as that report's `ask_taken` and it handles that one
 * as its single slot; its carry spreads the newest whole, so every one rides along. At most TAKEN_MAX.
 */
import type { StatusReport } from '../user-status.js';
import { ASK_FIELDS, besideQuestion, workReportOf } from '../turn-said.js';
import { isDecisionId, memoryOf, sameDecision, type AskOver, type DecisionWords } from '../ask-decision.js';
import type { AskAnswer } from '../same-ask.js';
import { askTakenOf, okTime, takenAsksOf, type AskTaken } from './ask-chain.js';
import type { OrgThread } from './threads-model.js';
import { certainAskId, holdsDecisionId, shownAskId } from './ask-id-words.js';

export { askTakenOf, takenAsksOf, type AskTaken } from './ask-chain.js';

/**
 * The most decisions cards take off a task's report at once. One that waits beside the report's own (`beside`) is none of them. A take past it is refused (takenFull): the
 * report keeps asking that one beside its card, two places at worst, never none. Handing the oldest
 * back instead would only have it taken again by its card still in needs.
 */
export const TAKEN_MAX = 5;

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
 * before the close that still asks the user, waits on them, or holds an ask a card took off it, on a task
 * that stayed closed longer than REOPEN_ASK_GRACE_MS, loses all of that: the close settled it, and
 * whatever wakes the task later (a late message, a peer's note) must not put a question from before
 * the close back in Needs you or on a new thread. Its words (now, next) and its times stay,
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
  if (memory) next.last_ask = memory.over ? memory : { ...memory, since: nowIso };
  return next;
}

type TakenReport = StatusReport & { ask_taken?: AskTaken };

const earliest = (a: string | undefined, b: string | undefined): string | undefined => (!okTime(a) ? (okTime(b) ? b : undefined) : !okTime(b) || Date.parse(a) <= Date.parse(b) ? a : b);
/** One take: the card and when it took it. */
const keyOf = (t: AskTaken): string => `${t.thread}@${t.at}`;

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
  return { id: a.ask_id, ask: a.ask, ...(a.ask_options?.length ? { options: a.ask_options.map((o) => o.label) } : {}), ...(a.ask_heard ? { heard: true } : {}) };
}
const sameTaken = (a: AskTaken, b: AskTaken): boolean => sameDecision(takenWords(a), takenWords(b));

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
 * both, so an answer to it on the card also answers the report's. With separate ids, a turn that has not read the answer
 * could ask the same words again under a third id. What the report's own id was counted by (its revision, what
 * was new) stays behind with it. Unchanged when the card holds none for certain. Pure.
 */
export function underCardsId(stamped: StatusReport, card: Pick<OrgThread, 'askId' | 'askIdByWords'>): StatusReport {
  const id = certainAskId(card);
  if (!isDecisionId(id) || stamped.ask_id === id) return stamped;
  const { ask_rev: _rev, ask_new: _new, ask_legacy_key: _legacy, ask_said: _said, ...rest } = stamped;
  return { ...rest, ask_id: id };
}

/** `next` (the report asking nothing of its own) remembering the ask of `was` that card `thread` took (none: it waits beside the one `next` asks), beside the ones `was` kept (the same decision taken again replaces its older take). Pure. */
export function takenOff(next: StatusReport, was: StatusReport, thread: string, at: string, left?: AskTaken['left']): StatusReport {
  const ask: Partial<StatusReport> = {};
  for (const f of ASK_FIELDS) if (was[f] !== undefined) (ask as Record<string, unknown>)[f] = was[f];
  const taken: AskTaken = { thread, at, ask, asked_at: was.at, ...(thread ? {} : { beside: true as const }), ...(left ? { left } : {}) };
  return withChain(next, [...takenAsksOf(was).filter((e) => !sameTaken(e, taken)), taken]);
}

const isTaken = (e: AskTaken, id: string | undefined): boolean => !!id && e.ask.ask_id?.toLowerCase() === id.toLowerCase();

/** `r` keeping the decision `id` no more: its task said that one is over (`over`, remembered as its last), or it was answered for him. No id: `r`. Pure. */
export function withoutTaken(r: StatusReport, id: string | undefined, over?: AskOver): StatusReport {
  const list = takenAsksOf(r), gone = list.find((e) => isTaken(e, id));
  if (!gone) return r;
  const memory = over && memoryOf({ at: gone.asked_at ?? r.at, ...gone.ask, state: 'needs' });
  return withChain(memory ? { ...r, last_ask: { ...memory, over } } : r, list.filter((e) => e !== gone));
}

/** The question `id` that waits on `r` beside its own on no card, as it is kept. Pure. */
export const looseTaken = (r: StatusReport | null | undefined, id: string | undefined): AskTaken | undefined => takenAsksOf(r).find((e) => !e.thread && isTaken(e, id));

/** `r`, made from an older report, without what was answered for him meanwhile (AskAnswer.waited): an answer ends its question for good. Pure. */
export function withoutAnswered(r: StatusReport, answers: readonly AskAnswer[]): StatusReport {
  return answers.reduce((out, a) => { const e = a.waited && looseTaken(out, a.askId); return e && (e.asked_at ?? '') <= a.at ? withoutTaken(out, a.askId) : out; }, r);
}

/** `r` keeping `taken` again, once the answer to it was taken back; one it asks itself by now it asks. Pure. */
export const takenAgain = (r: StatusReport, taken: AskTaken): StatusReport => withTakenCarried(r, withChain({ at: r.at } as StatusReport, [taken]));

/** `r` with the decision `id`, kept on no card until now, on the card `thread`. Pure. */
export function takenOnCard(r: StatusReport, id: string, thread: string): StatusReport {
  const list = takenAsksOf(r), at = list.findIndex((e) => !e.thread && e.ask.ask_id === id);
  return at < 0 ? r : withChain(r, list.map((e, i) => (i === at ? { ...e, thread, beside: true as const } : e)));
}

/** `r` with the decision `id` on the card `thread` no more: on none, as one the report asks itself. Pure. */
export function offItsCard(r: StatusReport, id: string, thread: string): StatusReport {
  const list = takenAsksOf(r), at = list.findIndex(({ thread: on, ask }) => on === thread && ask.ask_id === id);
  return at < 0 ? r : withChain(r, list.map((e, i) => { if (i !== at) return e; const { beside: _card, ...loose } = e; return { ...loose, thread: '' }; }));
}

/** A take of `ask` off `stored` is refused: cards took TAKEN_MAX other decisions already. Pure. */
export function takenFull(stored: StatusReport | null | undefined, ask: DecisionWords): boolean {
  return takenAsksOf(stored).filter((e) => !e.beside && !sameDecision(takenWords(e), ask)).length >= TAKEN_MAX;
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

/** `next` is where the task stands as he set it himself, in place of the report `was`: it ends every question that report asks him itself. Pure. */
export const endedByHisLine = (next: Pick<StatusReport, 'by' | 'at'>, was: Pick<StatusReport, 'at'> | null | undefined): boolean => next.by === 'human' && !!was && next.at !== was.at;

/**
 * A newer report `next` about to replace `stored`, with the asks cards took off `stored` carried over
 * (2026-12-15 review: after the card took the question, the session's next status answer said what it
 * works on and asked nothing; that report held no `ask_taken`, so when the card then left needs
 * without his answer nothing asked the decision). Every writer that replaces a task's report runs
 * this inside its write, against the report as stored then (tests/core/org/ask-taken-writers-guard.test.ts).
 * Carried, each keeps when it was asked (`asked_at`), so his word since still answers it; whether
 * it is asked again stays takenAskHeld's call (ask-taken.ts). The ones `next` holds itself (a take
 * of its own, askOnNeedsThread, or a spread of the stored report) join them, one decision once, the
 * newer take winning. Dropped: only one `next` asks itself, by the one task's rule (sameDecision:
 * the same decision asked again is taken again by its own door). A report asking another decision
 * keeps them (2026-12-16 review: dropping A for B left A asked nowhere once A's card left needs) and
 * marks when that one was asked (`next_at`); while it asks, they wait (takenAskHeld 'asks'). A line he
 * sets on the task himself (`endedByHisLine`) ends each one that waits on no card, as it ends the report's own and as a
 * line of his in its chat does (ask-taken.ts heEndedLoose). One on a card it carries too: he answers or closes it there.
 *
 * `seen`: the report the writer read when it made `next`. When the stored one is that report with a
 * taken ask asked again meanwhile (askedBackMeanwhile: a derive's askTakenBack between the writer's
 * read and its write), `next` never saw it come back, so it carries that one as `seen` held it (review
 * 2026-12-15: a turn-end answer made before the ask-back replaced the report asking it, and the
 * decision was asked nowhere). Pure; `next` itself when nothing changes.
 */
export function withTakenCarried(made: StatusReport, stored: StatusReport | null | undefined, seen?: StatusReport | null): StatusReport {
  const next = withAnswerTakenBack(made, stored, seen);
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
  const says = saysWhatItAsks(next), hisLine = endedByHisLine(next, stored);
  const kept = list
    .filter((e) => !(said && sameDecision(takenWords(e), said)) && !(hisLine && !e.thread))
    .map((e) => (says ? { ...e, next_at: earliest(e.next_at, next.at) } : e));
  const out = withChain(next, kept);
  return JSON.stringify((out as TakenReport).ask_taken) === JSON.stringify((next as TakenReport).ask_taken) ? next : out;
}

/** He took back, between the writer's read (`seen`) and its write, the answer that ended the question `next` remembers: it is no longer remembered as answered (decision-twins.ts reportAsksAgain). Pure. */
function withAnswerTakenBack(next: StatusReport, stored: StatusReport | null | undefined, seen: StatusReport | null | undefined): StatusReport {
  const was = seen?.last_ask, now = stored?.last_ask, mine = next.last_ask;
  const same = !!mine?.over && !!was?.over && !!now && !now.over && mine.id === was.id && mine.id === now.id && mine.over.at === was.over.at;
  return same ? { ...next, last_ask: now } : next;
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
