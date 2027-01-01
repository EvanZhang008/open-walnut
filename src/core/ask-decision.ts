/**
 * One decision, one id, as the task that asks says it: Walnut mints one when a task first asks the user something
 * (`ask_id` on its report) and shows it to the session in the turn-end status question. A later report asks that same
 * decision when it writes that id, in whatever words, or puts the question in its very words (same-ask.ts askedInWords).
 * Anything else, "new" or no word at all, is another decision with an id of its own, and the earlier one waits on beside it
 * (open-ask-kept.ts): Walnut never reads from two wordings that one took the place of the other. What is really new about a
 * decision (FOR_USER_ASK_NEW: a new fact, option or deadline) counts its revision up. A report set from outside the turn
 * (task_report_set) is read the same way.
 *
 * News is the decision and its facts, never the wording: `decisionKey` is the id, its revision, how
 * many options it offers, the task's deadline and the links it points to. Every path that tells
 * someone an ask changed (status-push.ts, brief-fresh.ts, brief-refresh.ts, needs-recheck.ts,
 * org-follow.ts, threads-model.ts) compares that key; tests/core/ask-decision-news-guard.test.ts
 * lists them and runs the real rewordings through each. Pure.
 */
import { askedInWords, exactWords, type AnswerDecision, type AskAnswer } from './same-ask.js';
import type { AskKind, StatusReport, UserStatus } from './user-status.js';
import { takenAsksOf } from './org/ask-chain.js';

/** How a decision id looks: `ask-` and a few base-36 characters. */
export const ASK_ID_RE = /\bask-[a-z0-9]{4,12}\b/i;

/** A decision a task stopped asking (a re-check turn that ran, a wait) is the same one when it asks
 *  it again within this long. */
export const ASK_MEMORY_MS = 7 * 24 * 60 * 60_000;
/**
 * A decision no report asks now is still remembered: a week from when it ended, not from when it was first asked. A question
 * that waited on him for more than a week was forgotten by the first report after his answer, so taking that answer back, or
 * opening its closed card (kept a week from its close, threads-model.ts CLOSED_KEEP_MS), asked him nothing. One that still
 * waits is on the report itself (open-ask-kept.ts) and has no such limit; one a card asks in its place counts from when it left
 * the report (`since`).
 */
export const stillRemembered = (m: Pick<AskMemory, 'at' | 'over' | 'since'>, nowMs: number): boolean => nowMs - Date.parse(m.over?.at ?? m.since ?? m.at) <= ASK_MEMORY_MS;

/** The decision a report carries, as the next report reads it back. */
export interface AskMemory {
  id: string;
  /** Its other ids (StatusReport.ask_also). */
  also?: string[];
  rev?: number;
  ask: string;
  /** The last thing the session named as new about it (FOR_USER_ASK_NEW). */
  new?: string;
  at: string;
  /** How the user answers it and the options it offered: other options are news. */
  kind?: AskKind;
  options?: string[];
  /** The key of its words when an older Walnut asked it with no id (a watch armed then keeps it). */
  legacy?: string;
  /** How it ended, once no report asks it any more (open-ask-kept.ts). */
  over?: AskOver;
  /** When it left the report with no such end: a card asks it again, or its task was opened again. */
  since?: string;
}

/** How a question to him ended: why, by whom (a task that said so with close_why; none: Walnut's own reading), and when. */
/** A report's question alone, as it was: the fields that make an ask (turn-said.ts ASK_FIELDS names only these), so nothing of where the report came from. */
export type AskFields = Partial<Pick<StatusReport, Extract<keyof StatusReport, `ask${string}` | 'kindless_ask' | 'same_as' | 'decision_owner'>>>;

export interface AskOver { why: string; by?: string; at: string; /** He answered it on that card (sessions/decision-twins.ts), with words of that time. */ there?: { thread: string; task?: string; at: string; /** The question's fields on the report as they were, for one he takes his answer back on. */ asked?: AskFields } ; /** What he did on the task's own card ended it, his close too (sessions/decision-twins.ts closedOnReport, org/thread-report-ask.ts offByHisAct): the question's fields as they were, for when he takes that back. */ asked?: AskFields }
/** The words a card closed for each of these says after who closed it. */
export const ASK_OVER = {
  card: 'You answered it on this card.',
  chat: 'You wrote in the chat after it was asked.',
  closed: 'You closed its card.',
  set: 'You set where the task stands yourself.',
  replaced: 'The task asks you something else now.',
  elsewhere: 'It is asked on another card now.',
  beside: 'It is asked over the chat now.',
  unasked: 'The task no longer asks it, and gave no reason.',
} as const;
/** ASK_OVER.elsewhere where the card that asks it now is known, by its title, and that card's task when it is another one. */
export const askedOnCard = (card: string, task?: string): string => `It is asked on "${card.replace(/\s+/g, ' ').trim().slice(0, 80)}"${task ? ` of "${task.replace(/\s+/g, ' ').trim().slice(0, 80)}"` : ''} now.`;
/** The same for one the task handed a node above it to put before him (handed-asks.ts), by that node's title. */
export const handedTo = (node: string): string => `The task handed it to "${node.replace(/\s+/g, ' ').trim().slice(0, 80)}", which has it now.`;


/** The decision on a task's shown status (UserStatus.decision). */
export interface StatusDecision {
  id: string;
  /** The id, its revision and its facts: two statuses with one key ask the same, unchanged. */
  key: string;
  rev?: number;
  /** What the session named as new at its last revision. */
  new?: string;
  /** The session named the decision itself on its last report (StatusReport.ask_said). */
  said?: true;
}

export function mintAskId(): string {
  return `ask-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
}

/** The URLs an ask points to, as its evidence. */
export function askEvidence(text: string | undefined | null): string[] {
  const out = new Set<string>();
  for (const m of (text ?? '').matchAll(/https?:\/\/[^\s<>"'\u3000-\u303f\uff00-\uffef]+/giu)) out.add(m[0].replace(/[.,;:!?)\]}]+$/, ''));
  return [...out].sort();
}

/** The facts of an ask beside its words: its revision (a new fact named, other options: counted at
 *  stamping, stampAskDecision), its deadline, its links. */
export function askFactsOf(
  r: Pick<StatusReport, 'ask' | 'ask_more' | 'ask_rev'>, dueDate?: string | null,
): string {
  return [`r${r.ask_rev ?? 0}`, `d${(dueDate ?? '').trim().slice(0, 10)}`, askEvidence(`${r.ask ?? ''} ${r.ask_more ?? ''}`).join(' ')].join('|');
}

/** The decision of a needs report, or null for one with no id (an older Walnut wrote it). */
export function reportDecision(r: StatusReport | null | undefined, dueDate?: string | null): StatusDecision | null {
  if (!r || r.state !== 'needs' || !r.ask || !r.ask_id || !ASK_ID_RE.test(r.ask_id)) return null;
  return {
    id: r.ask_id, key: `${r.ask_id}|${askFactsOf(r, dueDate)}`,
    ...(r.ask_rev ? { rev: r.ask_rev } : {}), ...(r.ask_new ? { new: r.ask_new } : {}),
    ...(r.ask_said ? { said: true as const } : {}),
  };
}

/**
 * What an answer given for him is held against (same-ask.ts answerHolds), wherever one is checked: the shape of the question
 * the report asks and, while `ask` is that question, its decision with its facts and whether the session named it. `ask`: the
 * question checked, when it may be another than the report's own; `decision`: the id it is known by there (a fold's), which
 * says so by itself whatever the report asks by now, with the facts of the report while that still carries the id. Pure.
 */
export function answerContextOf(
  report: Pick<StatusReport, 'ask' | 'ask_id' | 'ask_more' | 'ask_kind' | 'ask_options'> | null | undefined, dueDate?: string | null,
  ask = report?.ask, decision?: string,
): AnswerDecision {
  const own = !!report?.ask_id && (decision ? report.ask_id.toLowerCase() === decision.toLowerCase() : askedInWords(ask, report.ask));
  return {
    more: report?.ask_more, kind: report?.ask_kind, options: report?.ask_options,
    ...(own ? { id: report!.ask_id, ...reportDecision(report as StatusReport, dueDate), ...(decision ? { said: true } : {}) } : decision ? { id: decision, said: true } : {}),
  };
}

/** The decision a status shows: the session's own (stamped by derive), or a Board choice's, which
 *  its Board keeps one id for. Null for any other status (a letter, a prompt, a failure: Walnut's
 *  own words, never reworded). */
export function statusDecision(s: Pick<UserStatus, 'state' | 'source' | 'choice' | 'decision'> | null | undefined): StatusDecision | null {
  if (!s || s.state !== 'needs') return null;
  if (s.decision) return s.decision;
  if (s.source === 'choice' && s.choice) {
    const id = `choice:${s.choice.board}/${s.choice.id}`;
    return { id, key: id };
  }
  return null;
}

/** The decision a task asks now: its shown status's, else its stored report's (a status between a
 *  turn's end and its report says nothing yet). */
export function taskDecision(t: { user_status?: UserStatus | null; status_report?: StatusReport | null; due_date?: string | null }): StatusDecision | null {
  const s = t.user_status;
  if (s && !s.transient) return statusDecision(s);
  return reportDecision(t.status_report, t.due_date);
}

/** Whether two statuses ask the user something that is news between them: another decision, or the
 *  same one with new facts. Null when either has no decision, so the caller judges as it did before. */
export function decisionMoved(a: StatusDecision | null | undefined, b: StatusDecision | null | undefined): boolean | null {
  if (!a || !b) return null;
  return a.key !== b.key;
}

/** The decision a report remembers: its own, or the one it carried. */
export function memoryOf(r: StatusReport | null | undefined): AskMemory | null {
  if (!r) return null;
  if (r.state === 'needs' && r.ask && r.ask_id) {
    return {
      id: r.ask_id, ...(r.ask_also?.length ? { also: r.ask_also } : {}), ...(r.ask_rev ? { rev: r.ask_rev } : {}), ask: r.ask, ...(r.ask_new ? { new: r.ask_new } : {}), at: r.at,
      ...(r.ask_kind ? { kind: r.ask_kind } : {}), ...(r.ask_options?.length ? { options: r.ask_options.map((o) => o.label) } : {}),
      ...(r.ask_legacy_key ? { legacy: r.ask_legacy_key } : {}),
    };
  }
  return r.last_ask ?? null;
}

/** A report's decision id (ask-...), never another mark (a thread's own `ak-` stamp, a Board choice's key). */
export function isDecisionId(id: string | undefined | null): id is string {
  return !!id && /^ask-[a-z0-9]{4,12}$/i.test(id);
}

/** What a text points at: its links and the ids of the things it names (a review, a ticket). */
const pointedAt = (t: string, what: RegExp): string[] => (t.match(what) ?? []).map((x) => x.replace(/[.,;:]+$/, '').toLowerCase());
const IDS = /\b[A-Z][A-Z0-9]*-\d+\b|#\d+\b/g;
const LINKS = /https?:\/\/[^\s)>\]"']+/g;

/**
 * Both texts name things and not one in common, by their ids first (two reviews may link one plan), else by their links: two things to
 * approve, whatever the words. His consent rests on it (org/thread-popup-rules.ts asksAnother): identifiers are compared, no meaning is read. Pure.
 */
export function pointsElsewhere(a: string, b: string): boolean {
  for (const what of [IDS, LINKS]) {
    const x = pointedAt(a, what), y = new Set(pointedAt(b, what));
    if (x.length > 0 && y.size > 0) return !x.some((p) => y.has(p));
  }
  return false;
}

/** One decision as two places read it: its id when it has one, its words, its choices. */
export interface DecisionWords {
  id?: string | null; ask?: string | null; options?: readonly string[];
  /** The asker's own word that this is another decision than any it was told of. */
  distinct?: true;
  /** The ids of the questions in these words that it is not (StatusReport.ask_apart). */
  apart?: readonly string[];
  /** Asked knowing what he wrote to it (StatusReport.ask_heard). */
  heard?: true;
}

/** Two places of ONE task hold one decision: by the ids when both have one, else word for word (same-ask.ts askedInWords). Pure. */
export const sameDecision = (a: DecisionWords, b: DecisionWords): boolean =>
  (isDecisionId(a.id) && isDecisionId(b.id) ? a.id.toLowerCase() === b.id.toLowerCase() : askedInWords(a.ask, b.ask));

/** How the user answers: a choice (single or multi) with its options, or freely (yes or no, text). */
function choiceOf(kind: AskKind | undefined, options: readonly string[] | undefined): { kind: 'free' | 'single' | 'multi'; options: string[] } {
  return kind === 'single' || kind === 'multi' ? { kind, options: [...(options ?? [])] } : { kind: 'free', options: [] };
}

/** The options the user picks from now differ from those of before: another way to pick (one or several), or a label added, gone or
 *  changed, in any order. Buttons taken off a question (he answers it freely now) are the same question shown another way. Pure. */
export function optionsChanged(was: Pick<AskMemory, 'kind' | 'options'>, now: Pick<StatusReport, 'ask_kind' | 'ask_options'>): boolean {
  const a = choiceOf(was.kind, was.options);
  const b = choiceOf(now.ask_kind, now.ask_options?.map((o) => o.label));
  if (b.kind === 'free') return false;
  const labels = (x: string[]) => JSON.stringify(x.map(exactWords).sort());
  return a.kind !== b.kind || labels(a.options) !== labels(b.options);
}

/** What he reads of a question: a report's own fields, or a card's given as those (org/ask-alike.ts cardRead). */
export type AskRead = Pick<StatusReport, 'state' | 'ask' | 'ask_more' | 'ask_kind' | 'ask_options'>;

/**
 * What tells a question said to be "new" from the same write sent twice: all he reads of it is the same, what is told with it and the choices too, and
 * the first still waits. Two that differ anywhere are two, or his yes to one thing would count for the other. Pure.
 */
export function sentTwice(was: AskRead, now: AskRead): boolean {
  // Each text once: an explanation that only says the question again is none.
  const read = (r: AskRead): string => JSON.stringify([[...new Set([r.ask, r.ask_more].map(exactWords))].filter(Boolean), r.ask_kind === 'multi', ...(r.ask_options ?? []).flatMap((o) => [exactWords(o.label), exactWords(o.detail), !!o.recommended])]);
  return was.state === 'needs' && !!was.ask?.trim() && read(was) === read(now);
}

interface StampOpts { mint?: () => string; nowMs?: number; answered?: readonly AskAnswer[] }

/** What the session said of its decision (FOR_USER_ASK_ID, FOR_USER_ASK_NEW), read off the report. */
export interface AskDeclared { id?: string; isNew?: boolean; newFact?: string }

/**
 * The report as stored: a needs report has the decision whose id the session wrote (the one the report before it asks or
 * remembers for ASK_MEMORY_MS, or an earlier one that still waits beside it), or that one asked again in its very words; any other
 * is a new decision, and so is one it says is "new", whatever its words (but for the same write sent twice: sentTwice). A new fact
 * the session names counts the revision up once. Any other report remembers the last decision (`last_ask`). `answered`: the task's answers; a question that waited beside another and was answered keeps its id there, so put again it is still the answered one.
 */
export function stampAskDecision(
  report: StatusReport, prev: StatusReport | null | undefined,
  declared: AskDeclared = {}, opts: StampOpts = {},
): StatusReport {
  const { ask_id: _id, ask_rev: _rev, ask_new: _new, last_ask: _last, ask_legacy_key: _legacy, ask_said: _said, ask_also: _also, ...rest } = report;
  const mint = opts.mint ?? mintAskId;
  // An ask an older Walnut stored with no id is the decision it was: it gets one now, the key of its
  // words kept so a watch armed on them still counts.
  const legacy = prev?.state === 'needs' && prev.ask && !prev.ask_id;
  const same = (a: StatusReport | null | undefined): boolean => !!a && askedInWords(a.ask, report.ask) && (!declared.isNew || sentTwice(a, report));
  // One that waits beside the last: by the id the session wrote, or, with no id, by its very words (a task with no cards puts it again so).
  // Said to be new, it is none he answered already: his yes was to that one.
  const waits = [...besideAsks(prev), ...(declared.isNew ? [] : opts.answered ?? []).flatMap((a) => (a.waited ? [{ at: a.waited.asked_at ?? a.at, ...a.waited.ask, state: 'needs' } as StatusReport] : []))];
  const beside = waits.find((a) => !!a.ask_id && a.ask_id.toLowerCase() === declared.id?.toLowerCase())
    ?? (declared.id || (prev?.state === 'needs' && same(prev)) ? undefined : waits.find((a) => !!a.ask_id && same(a)));
  const memory: AskMemory | null = legacy
    ? { id: mint(), ask: prev!.ask!, at: prev!.at, ...(prev!.ask_kind ? { kind: prev!.ask_kind } : {}), ...(prev!.ask_options?.length ? { options: prev!.ask_options.map((o) => o.label) } : {}), legacy: exactWords(prev!.ask) }
    : memoryOf(beside ?? prev);
  const nowMs = opts.nowMs ?? Date.parse(report.at);
  const recent = !!memory && (!!beside || prev?.state === 'needs' || stillRemembered(memory, nowMs));
  if (report.state !== 'needs' || !report.ask) {
    return recent ? { ...rest, last_ask: memory! } : rest;
  }
  const said = !!memory && recent && declared.id?.toLowerCase() === memory.id.toLowerCase();
  if (!said && (!memory || !recent || declared.id || !askedInWords(memory.ask, report.ask) || (declared.isNew && !same(beside ?? prev)))) return { ...rest, ask_id: mint() };
  // Other options, or another way to answer, are news without a word from the session.
  const options = optionsChanged(memory!, report)
    ? `new options: ${(report.ask_options ?? []).map((o) => o.label).join(' | ') || 'none, answered freely'}`.slice(0, 240) : undefined;
  const fact = declared.newFact?.replace(/\s+/g, ' ').trim() || options;
  // The fact it named last, written again, is no other: one revision.
  const fresh = !!options || (!!fact && memory!.new !== fact);
  const rev = (memory!.rev ?? 0) + (fresh ? 1 : 0);
  // It is still none of the questions it was not before (StatusReport.ask_apart), whatever words the report has now.
  const from = beside ?? prev, apart = rest.ask_apart ?? (from?.ask_id?.toLowerCase() === memory!.id.toLowerCase() ? from.ask_apart : undefined);
  return {
    ...rest, ask_id: memory!.id, ...(memory!.also ? { ask_also: memory!.also } : {}), ...(apart?.length ? { ask_apart: apart } : {}), ...(rev ? { ask_rev: rev } : {}),
    ...(fresh ? { ask_new: fact } : memory!.new ? { ask_new: memory!.new } : {}),
    ...(memory!.legacy ? { ask_legacy_key: memory!.legacy } : {}),
    ...(said ? { ask_said: true as const } : {}),
  };
}

/** The questions that wait beside the one `r` asks, the newest first, each as a report asking it (org/ask-chain.ts reads them). Pure. */
export const besideAsks = (r: StatusReport | null | undefined): Array<StatusReport & { thread: string }> =>
  takenAsksOf(r).reverse().map((t) => ({ at: t.asked_at!, ...t.ask, state: 'needs', thread: t.thread }));

/** Those of them that no card of the task holds: they wait on the report alone, as its own question does. Pure. */
export const looseAsks = (r: StatusReport | null | undefined): StatusReport[] => besideAsks(r).filter((q) => !q.thread && !!q.ask_id);

/** A reason a question is over, as said: led by the id of that question where he is asked several, or beside the new one asked now ("ask-...: why"). */
export function readCloseSaid(said: string): { close_why: string; close_ask?: string } {
  const led = /^(ask-[a-z0-9]{4,12})\b\s*[:\uff1a,.]?\s*(.*)$/is.exec(said.trim());
  return led ? { close_why: led[2]!, close_ask: led[1]!.toLowerCase() } : { close_why: said };
}

/** How a line of the status format says it has no value. */
const NO_VALUE = /^(?:none|n\/a|-)$/i;

/** What the session declared, from the raw FOR_USER_ASK_ID / FOR_USER_ASK_NEW values. An empty value of the format, "none", "n/a" or "-", is no line. */
export function readDeclared(idWord: string | undefined, newWord: string | undefined): AskDeclared {
  const out: AskDeclared = {};
  const id = (idWord ?? '').trim();
  if (/^new\b/i.test(id)) out.isNew = true;
  else {
    const m = ASK_ID_RE.exec(id);
    if (m) out.id = m[0];
  }
  const fact = (newWord ?? '').replace(/\s+/g, ' ').trim();
  if (fact && !NO_VALUE.test(fact)) out.newFact = fact.slice(0, 240);
  return out;
}

const ASKED_HEAD = '\n\nYour ask to the user is decision ';
/** Asked about several: its answer says which is over. */
const WHICH_OVER = ' Start it with the id of the one that is over.';

/**
 * The turn-end status question's part on the task's own decision: '' when it asks none now. A
 * decision it stopped asking is never named as its ask (2026-11-13: a compacted session read an
 * answered decision from here and asked it again); asked again in its very words, stamping still keeps
 * its id (stampAskDecision, ASK_MEMORY_MS). `beside`: those that wait beside it on no card, also in the hold of a refused close (sessions/hold-items.ts
 * asksBeside), are named with it, and in its place once the report asks nothing; one on a card is named with the task's cards (sessions/status-thread-asked.ts).
 */
export function askDecisionQuestion(report: StatusReport | null | undefined, beside: readonly StatusReport[] = looseAsks(report)): string {
  const prev = report?.state === 'needs' && report.ask?.trim() ? report : beside.find((a) => !!a.ask_id);
  // A needs report with no ask is his reply to read, not a decision: the one it asked before (last_ask,
  // kept so the same question keeps its id) is never named as "your ask" (an answered ask, dropped at the turn
  // end, must not be named again in the next question).
  if (prev?.state !== 'needs' || !prev.ask?.trim()) return '';
  const memory = memoryOf(prev);
  if (!memory) return '';
  const words = memory.ask.replace(/\s+/g, ' ').slice(0, 200);
  const last = memory.new ? ` The last new thing you named about it: "${memory.new.replace(/\s+/g, ' ').slice(0, 160)}".` : '';
  const others = beside.filter((a) => a !== prev && !!a.ask_id).map((a) => `${a.ask_id} "${a.ask!.replace(/\s+/g, ' ').slice(0, 160)}"`);
  const more = others.length ? ` You still ask him too: ${others.join('; ')}.` : '';
  return `${ASKED_HEAD}${memory.id}: "${words}".${last}${more}\n`
    + `FOR_USER_ASK_ID: needs-you only: ${memory.id} while you ask the user that same decision, in whatever words (Walnut keeps it as one ask, and tells no one it changed); "new" when you now ask the user a different decision. Otherwise none.\n`
    + 'FOR_USER_ASK_NEW: only to ask him that same decision again, as this line does: what is really new since you last asked, in one line: a fact, option or deadline, never other words, detail or a time estimate. Otherwise none.\n'
    + 'FOR_USER_ASK_CLOSE_WHY: only when that decision is over though the user has not answered it, or he answered it on another card: why, in one line he reads on its card. Without it the question stays with him, beside a new one too. Otherwise none.' + (others.length ? WHICH_OVER : '');
}

/** The decision a turn-end question with that part (askDecisionQuestion) names: the one its answer's close_why is about, whatever he answered while it was on its way. Undefined where it names several, or none. */
export const askedDecisionIn = (question: string): string | undefined => {
  const at = question.indexOf(ASKED_HEAD);
  return at < 0 || question.includes(WHICH_OVER, at) ? undefined : ASK_ID_RE.exec(question.slice(at + ASKED_HEAD.length))?.[0];
};

/**
 * A report as a writer hands it in, its `ask_id` and `ask_new` being what the session (or the
 * task_report_set caller) said, resolved against the report before it into the stored decision.
 * Every writer of task.status_report runs this (status-question.ts, report-set.ts).
 */
export function stampSaidDecision(report: StatusReport, prev: StatusReport | null | undefined, opts: StampOpts = {}): StatusReport {
  return stampAskDecision(report, prev, readDeclared(report.ask_id, report.ask_new), opts);
}
