/**
 * One decision, one id, whatever its words, where the task that asks says which it is. A task may reword the same
 * question at every report (a "is it done?", a time estimate or a "go with the recommendation?" added) with no new fact in
 * it. Such an ask must not read as new at every refresh, or the user is asked the same thing again
 * and again.
 *
 * The task that asks keeps the id: Walnut mints one when a task first asks the user something
 * (`ask_id` on its report), shows it to the session in the turn-end status question, and keeps it
 * on every later report that names it, in any words, or that asks in the very same words and names none. Any other words
 * with no id are another question: which one it is, only the task can say, never how alike the words look. What is really
 * new about it (FOR_USER_ASK_NEW: a new fact, option or deadline) counts its revision up. A report set from outside the turn
 * (task_report_set) keeps it the same way.
 *
 * News is the decision and its facts, never the wording: `decisionKey` is the id, its revision, how
 * many options it offers, the task's deadline and the links it points to. Every path that tells
 * someone an ask changed (status-push.ts, brief-fresh.ts, brief-refresh.ts, needs-recheck.ts,
 * org-follow.ts, threads-model.ts) compares that key; tests/core/ask-decision-news-guard.test.ts
 * lists them and runs the real rewordings through each. Pure.
 */
import { askedInWords, askKey, askShape, sameAskReworded, sameAskText, sameDirections, SAME_ASK_MIN_WORDS, type AnswerDecision } from './same-ask.js';
import { normalizeText } from './human-inbox/duplicate-letter.js';
import type { AskKind, StatusReport, UserStatus } from './user-status.js';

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

/** Under this share of shared content words, an ask the session did not say was the same is a new
 *  decision: the rewordings of 2026-11-08 shared 38% to 100%. */
const DISJOINT_SHARE = 0.15;

/** The decision a report carries, as the next report reads it back. */
export interface AskMemory {
  id: string;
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
  const own = !!report?.ask_id && (decision ? report.ask_id.toLowerCase() === decision.toLowerCase() : askKey(ask) === askKey(report.ask));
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
      id: r.ask_id, ...(r.ask_rev ? { rev: r.ask_rev } : {}), ask: r.ask, ...(r.ask_new ? { new: r.ask_new } : {}), at: r.at,
      ...(r.ask_kind ? { kind: r.ask_kind } : {}), ...(r.ask_options?.length ? { options: r.ask_options.map((o) => o.label) } : {}),
      ...(r.ask_legacy_key ? { legacy: r.ask_legacy_key } : {}),
    };
  }
  return r.last_ask ?? null;
}

const CJK_WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * Whether `b` asks the user what `a` asks, in other words: added detail, clauses moved, a question
 * tacked on. Not when it turned around (a "not" one has and the other lacks), points elsewhere
 * ("from staging" against "from production"), names other numbers ("$20" against "$200"), shares
 * almost no word, or swaps a word or two for others and changes nothing else ("the staging
 * database" against "the production database": swapsTarget). Pure.
 */
export function sameDecisionWords(a: string | undefined | null, b: string | undefined | null): boolean {
  if (askKey(a) === askKey(b)) return true;
  const sa = askShape(a);
  const sb = askShape(b);
  if (sa.neg !== sb.neg) return false;
  if (sa.words.length < SAME_ASK_MIN_WORDS || sb.words.length < SAME_ASK_MIN_WORDS) return sameAskReworded(a, b);
  const nums = (w: readonly string[]) => w.filter((x) => x.startsWith('#'));
  const na = nums(sa.words);
  const nb = nums(sb.words);
  // A number replaced by another; one only added (a time estimate) or only dropped is detail.
  if (na.some((n) => !nb.includes(n)) && nb.some((n) => !na.includes(n))) return false;
  if (sa.links && sb.links && !sameDirections(sa.links, sb.links)) return false;
  const inB = new Set(sb.words);
  const shared = sa.words.filter((w) => inB.has(w)).length;
  if (shared / Math.min(sa.words.length, sb.words.length) < DISJOINT_SHARE) return false;
  return !swapsTarget(a ?? '', b ?? '');
}

/**
 * Whether `b` is `a` with a word or two in the middle swapped for others, and the rest as it was
 * ("Delete the staging database?" and "Delete the production database?"): another target. A word
 * only added or only dropped is not (a time estimate, "this"). Read on the text itself, so CJK and
 * Latin alike.
 */
function swapsTarget(a: string, b: string): boolean {
  // Punctuation aside: a comma added beside an inserted word is no swap.
  const plain = (t: string) => [...normalizeText(t).replace(/\p{P}+/gu, ' ').replace(/\s+/g, ' ').trim()];
  const x = plain(a);
  const y = plain(b);
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let q = 0;
  while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
  // Whole Latin words: a common prefix may end inside a word ("the s|taging", "the s|ample").
  const widen = (t: string[], from: number, to: number) => {
    let i = from;
    let j = to;
    while (i > 0 && /[\p{L}\p{N}]/u.test(t[i - 1]!) && !CJK_WORD.test(t[i - 1]!)) i--;
    while (j < t.length && /[\p{L}\p{N}]/u.test(t[j]!) && !CJK_WORD.test(t[j]!)) j++;
    return t.slice(i, j).join('').trim();
  };
  const ma = widen(x, p, x.length - q);
  const mb = widen(y, p, y.length - q);
  // Only added or only dropped (one middle holds the other) is detail, not another target.
  if (!ma || !mb || ma.includes(mb) || mb.includes(ma)) return false;
  const short = (m: string) => m.split(/\s+/).filter(Boolean).length <= 2 && [...m].filter((c) => CJK_WORD.test(c)).length <= 4 && m.length <= 24;
  return short(ma) && short(mb) && p + q >= Math.min(x.length, y.length) / 2;
}

/** A report's decision id (ask-...), never another mark (a thread's own `ak-` stamp, a Board choice's key). */
export function isDecisionId(id: string | undefined | null): id is string {
  return !!id && /^ask-[a-z0-9]{4,12}$/i.test(id);
}

/** What a text points at: its links and the ids of the things it names (a review, a ticket). */
const pointedAt = (t: string, what: RegExp): string[] => (t.match(what) ?? []).map((x) => x.replace(/[.,;:]+$/, '').toLowerCase());
const IDS = /\b[A-Z][A-Z0-9]*-\d+\b|#\d+\b/g;
const LINKS = /https?:\/\/[^\s)>\]"']+/g;

/** Both texts name things and not one in common, by their ids first (two reviews may link one plan), else by their links: two changes, whatever words they share (2026-12-23, two code reviews read as one decision). Pure. */
export function pointsElsewhere(a: string, b: string): boolean {
  for (const what of [IDS, LINKS]) {
    const x = pointedAt(a, what);
    const y = new Set(pointedAt(b, what));
    if (x.length > 0 && y.size > 0) return !x.some((p) => y.has(p));
  }
  return false;
}

/** One decision as two places read it: its id when it has one, its words, its choices. */
export interface DecisionWords {
  id?: string | null; ask?: string | null; options?: readonly string[];
  /** The asker's own word that this is another decision than any it was told of. */
  distinct?: true;
  /** Asked knowing what he wrote to it (StatusReport.ask_heard). */
  heard?: true;
}

/**
 * Whether two of ONE task's asks are one decision by their ids when both have one, else by the same
 * content words in the same order (same-ask.ts sameAskText; sameOwnDecision's first rule), never by shared words (review 2026-11-25: "Should
 * the orchard fence be two metres tall or three?" and "Should the orchard fence gate be painted
 * green or brown?" share 40% of their words, and the Chinese for "turn the sync toggle on by
 * default?" and "shorten the sync toggle's description?" pass even sameAskReworded: two decisions
 * each). A fold hides an ask; a miss only shows it twice. Pure.
 */
export function oneDecision(a: DecisionWords, b: DecisionWords): boolean {
  if (isDecisionId(a.id) && isDecisionId(b.id)) return a.id.toLowerCase() === b.id.toLowerCase();
  return sameAskText(a.ask, b.ask);
}

/**
 * Whether ONE task's decision, in two of its own places with no id linking them yet (its report's
 * ask and the question a card line put on a thread of its own, org/thread-report-ask.ts), is one
 * decision: the same content words (oneDecision), or the same question reworded (sameDecisionWords)
 * offering the same choices, each with words of its own (2026-11-25: a session put "Raised bed or
 * planting straight in the ground for the tomatoes?" on a thread and asked "Pick where the tomatoes
 * go: in a raised bed, or planted straight in the ground?", both with Raised bed and In the
 * ground). Shared words alone are never enough ("Turn the sync toggle on by default?" and "Shorten
 * the sync toggle description?"), nor yes and no for choices. Pure.
 */
export function sameOwnDecision(a: DecisionWords, b: DecisionWords): boolean {
  if (oneDecision({ ask: a.ask }, { ask: b.ask })) return true;
  const oa = a.options ?? [];
  const ob = b.options ?? [];
  if (!oa.length || !ob.length || optionsAnswerAsk(oa) || optionsAnswerAsk(ob)) return false;
  return sameDecisionWords(a.ask, b.ask) && !optionsChanged({ kind: 'single', options: [...oa] }, { ask_kind: 'single', ask_options: ob.map((label, i) => ({ id: `o${i}`, label })) });
}

/**
 * Whether two places of ONE task hold one decision: by the decision id both store, else by the one
 * task's words rule (sameOwnDecision). Two ids that differ do not make two decisions here: within one
 * task each place mints its own until they are linked (a line written while the status answer was on
 * its way), and the words rule is the strict one. Since 2026-12-15 it only picks words, never makes
 * two places one decision: a merge's refusal sentence (org/thread-merge-way.ts); a thread and the
 * task's ask are one only by an id the thread holds for certain (org/ask-id-words.ts holdsDecisionId). Pure.
 */
export function sameTaskDecision(a: DecisionWords, b: DecisionWords): boolean {
  if (isDecisionId(a.id) && isDecisionId(b.id) && a.id.toLowerCase() === b.id.toLowerCase()) return true;
  return sameOwnDecision(a, b);
}

/** How the user answers: a choice (single or multi) with its options, or freely (yes or no, text). */
function choiceOf(kind: AskKind | undefined, options: readonly string[] | undefined): { kind: 'free' | 'single' | 'multi'; options: string[] } {
  return kind === 'single' || kind === 'multi' ? { kind, options: [...(options ?? [])] } : { kind: 'free', options: [] };
}

/** Two option labels name one option: the words of one all in the other ("Standard" and "the
 *  Standard plan"), or the same in other words. */
function sameLabel(a: string, b: string): boolean {
  const wa = askShape(a).words;
  const wb = askShape(b).words;
  const within = (x: readonly string[], y: readonly string[]) => x.length > 0 && x.every((w) => y.includes(w));
  const nums = (w: readonly string[]) => w.filter((v) => v.startsWith('#')).sort().join(' ');
  if (nums(wa) === nums(wb) && (within(wa, wb) || within(wb, wa))) return true;
  return sameDecisionWords(a, b);
}

/** The options the user picks from now differ from those of before: another way to pick (one or
 *  several), or another option (its words compared by sameDecisionWords, so a label reworded is the
 *  same one). Buttons taken off a question (he answers it freely now), or put on it only as yes and
 *  no, are the same question shown another way, never news. Options with words of their own are
 *  news: told as the same ask with new options, never as another ask (brief-refresh.ts). */
export function optionsChanged(was: Pick<AskMemory, 'kind' | 'options'>, now: Pick<StatusReport, 'ask_kind' | 'ask_options'>): boolean {
  const a = choiceOf(was.kind, was.options);
  const b = choiceOf(now.ask_kind, now.ask_options?.map((o) => o.label));
  // Buttons taken off: he answers freely what he could pick before.
  if (b.kind === 'free') return false;
  // Buttons put on: news unless they only say yes or no.
  if (a.kind === 'free') return !optionsAnswerAsk(b.options);
  if (a.kind !== b.kind) return true;
  if (a.options.length !== b.options.length) return true;
  const used = new Set<number>();
  return !b.options.every((label) => {
    const i = a.options.findIndex((x, j) => !used.has(j) && sameLabel(x, label));
    if (i < 0) return false;
    used.add(i);
    return true;
  });
}

/** An option that is only a yes or a no ("Yes", "No (recommended)", and the same in Chinese). */
const ANSWER_ONLY = /^\s*(?:yes|no|ok|okay|sure|go ahead|\u53ef\u4ee5|\u597d|\u884c|\u540c\u610f|\u4e0d|\u4e0d\u8981|\u4e0d\u540c\u610f)\s*[.!\u3002\uff01]?\s*(?:[(\uff08](?:recommended|\u63a8\u8350)[)\uff09])?\s*$/i;

/** A label that only says yes or no, with no words of its own (ANSWER_ONLY). */
export const answersOnly = (label: string): boolean => ANSWER_ONLY.test(label);

/** Every option only says yes or no: the question as it was, with two buttons for its answers. Any
 *  option with words of its own may bring a new target, direction or number, so it is news
 *  (for example "Yes, water the beds by the shed" on a question about the beds by the gate). */
function optionsAnswerAsk(labels: readonly string[]): boolean {
  return labels.length > 0 && labels.every((l) => ANSWER_ONLY.test(l));
}

/** What the session said of its decision (FOR_USER_ASK_ID, FOR_USER_ASK_NEW), read off the report. */
export interface AskDeclared { id?: string; isNew?: boolean; newFact?: string }

/**
 * The report as stored: a needs report keeps the decision of the one before it (or the one it
 * remembers, asked again within ASK_MEMORY_MS) where the session names it by its id, or names none and asks in the very
 * same words; else it is a new decision. A new fact the session names counts the revision up once. Any other report
 * remembers the last decision (`last_ask`). `declared` is what the session wrote.
 */
export function stampAskDecision(
  report: StatusReport, prev: StatusReport | null | undefined,
  declared: AskDeclared = {}, opts: { mint?: () => string; nowMs?: number } = {},
): StatusReport {
  const { ask_id: _id, ask_rev: _rev, ask_new: _new, last_ask: _last, ask_legacy_key: _legacy, ask_said: _said, ...rest } = report;
  const mint = opts.mint ?? mintAskId;
  // An ask an older Walnut stored with no id is the decision it was: it gets one now, the key of its
  // words kept so a watch armed on them still counts.
  const legacy = prev?.state === 'needs' && prev.ask && !prev.ask_id;
  const memory: AskMemory | null = legacy
    ? { id: mint(), ask: prev!.ask!, at: prev!.at, ...(prev!.ask_kind ? { kind: prev!.ask_kind } : {}), ...(prev!.ask_options?.length ? { options: prev!.ask_options.map((o) => o.label) } : {}), legacy: askKey(prev!.ask) }
    : memoryOf(prev);
  const nowMs = opts.nowMs ?? Date.parse(report.at);
  const recent = !!memory && (prev?.state === 'needs' || stillRemembered(memory, nowMs));
  if (report.state !== 'needs' || !report.ask) {
    return recent ? { ...rest, last_ask: memory! } : rest;
  }
  let keep = false;
  let said = false;
  if (memory && recent && !declared.isNew) {
    if (declared.id && declared.id.toLowerCase() === memory.id.toLowerCase()) keep = said = true;
    // Named none: only the very same words are the same question. Two questions can share a word such as "which",
    // and an id kept on likeness would store the press on one as the answer to the other.
    else if (!declared.id) keep = askedInWords(memory.ask, report.ask);
  }
  if (!keep) return { ...rest, ask_id: mint() };
  // Other options, or another way to answer, are news without a word from the session.
  const options = optionsChanged(memory!, report)
    ? `new options: ${(report.ask_options ?? []).map((o) => o.label).join(' | ') || 'none, answered freely'}`.slice(0, 240) : undefined;
  const fact = declared.newFact?.replace(/\s+/g, ' ').trim() || options;
  // A new fact named again in other words is the same fact: one revision.
  const fresh = !!options || (!!fact && !(memory!.new && (memory!.new === fact || sameAskReworded(memory!.new, fact))));
  const rev = (memory!.rev ?? 0) + (fresh ? 1 : 0);
  return {
    ...rest, ask_id: memory!.id, ...(rev ? { ask_rev: rev } : {}),
    ...(fresh ? { ask_new: fact } : memory!.new ? { ask_new: memory!.new } : {}),
    ...(memory!.legacy ? { ask_legacy_key: memory!.legacy } : {}),
    ...(said ? { ask_said: true as const } : {}),
  };
}

/** A FOR_USER_ASK_NEW that says nothing is new, in English or in the user's language (2026-11-10, on
 *  production: a session wrote the Chinese for "nothing new" at every turn, and each counted as a new
 *  fact). The CJK forms: none, no, not yet any, nothing new, no new situation, fact or content. */
const NOTHING_NEW = new RegExp(
  '^(?:none|n/a|nothing(?: new)?|no(?: change| new (?:fact|facts|info|information))?|same'
  + '|\u65e0|\u6ca1\u6709|\u6682\u65e0|\u5c1a\u65e0'
  + '|(?:\u65e0|\u6ca1\u6709|\u6682\u65e0)(?:\u65b0)?(?:\u60c5\u51b5|\u4e8b\u5b9e|\u5185\u5bb9|\u53d8\u5316|\u8fdb\u5c55)?'
  + '|\u306a\u3057|\uc5c6\uc74c)[\s.\u3002!\uff01]*$', 'iu');

/** What the session declared, from the raw FOR_USER_ASK_ID / FOR_USER_ASK_NEW values. */
export function readDeclared(idWord: string | undefined, newWord: string | undefined): AskDeclared {
  const out: AskDeclared = {};
  const id = (idWord ?? '').trim();
  if (/^new\b/i.test(id)) out.isNew = true;
  else {
    const m = ASK_ID_RE.exec(id);
    if (m) out.id = m[0];
  }
  const fact = (newWord ?? '').replace(/\s+/g, ' ').trim();
  if (fact && !NOTHING_NEW.test(fact)) out.newFact = fact.slice(0, 240);
  return out;
}

const ASKED_HEAD = '\n\nYour ask to the user is decision ';

/**
 * The turn-end status question's part on the task's own decision: '' when it asks none now. A
 * decision it stopped asking is never named as its ask (2026-11-13: a compacted session read an
 * answered decision from here and asked it again); asked again in its words, stamping still keeps
 * its id (stampAskDecision, ASK_MEMORY_MS).
 */
export function askDecisionQuestion(report: StatusReport | null | undefined, held?: { ask: string; id?: string }): string {
  // A question a refused close keeps is asked still, though the report asks nothing (sessions/hold-items.ts keptQuestion).
  const prev = report && held?.id && !(report.state === 'needs' && report.ask?.trim()) ? { state: 'needs' as const, at: report.at, ask: held.ask, ask_id: held.id } : report;
  // A needs report with no ask is his reply to read, not a decision: the one it asked before (last_ask,
  // kept so a rewording keeps its id) is never named as "your ask" (2026-11-26: an answered ask, dropped
  // at the turn end, was named again in the next turn's question).
  if (prev?.state !== 'needs' || !prev.ask?.trim()) return '';
  const memory = memoryOf(prev);
  if (!memory) return '';
  const words = memory.ask.replace(/\s+/g, ' ').slice(0, 200);
  const last = memory.new ? ` The last new thing you named about it: "${memory.new.replace(/\s+/g, ' ').slice(0, 160)}".` : '';
  return `${ASKED_HEAD}${memory.id}: "${words}".${last}\n`
    + `FOR_USER_ASK_ID: needs-you only: ${memory.id} while you ask the user that same decision, in whatever words (Walnut keeps it as one ask, and tells no one it changed); "new" when you now ask the user a different decision. Otherwise none.\n`
    + 'FOR_USER_ASK_NEW: needs-you with the same decision only: what is really new about it since you last asked, in one line: a new fact, a new option or a new deadline. Other words, added detail or a time estimate are not new. Otherwise none.\n'
    + 'FOR_USER_ASK_CLOSE_WHY: only when that decision is over though the user has not answered it, or he answered it on another card: why, in one line he reads on its card. Without it the question stays with him, for a report that asks nothing ends no question. Otherwise none.';
}

/** The decision a turn-end question with that part (askDecisionQuestion) names: the one its answer's close_why is about, whatever he answered while it was on its way. */
export const askedDecisionIn = (question: string): string | undefined => {
  const at = question.indexOf(ASKED_HEAD);
  return at < 0 ? undefined : ASK_ID_RE.exec(question.slice(at + ASKED_HEAD.length))?.[0];
};

/**
 * A report as a writer hands it in, its `ask_id` and `ask_new` being what the session (or the
 * task_report_set caller) said, resolved against the report before it into the stored decision.
 * Every writer of task.status_report runs this (status-question.ts, report-set.ts).
 */
export function stampSaidDecision(report: StatusReport, prev: StatusReport | null | undefined, opts: { mint?: () => string; nowMs?: number } = {}): StatusReport {
  return stampAskDecision(report, prev, readDeclared(report.ask_id, report.ask_new), opts);
}
