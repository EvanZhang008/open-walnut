/**
 * The status side question keeps the task's threads current (2026-11-20, the user, approving design
 * "A": "ask it also the actual status of this, if there are multiple thread please ask for multiple
 * thread, then set the status correctly. like in this case, it is basically a waiting status right.
 * also that side question will also maintain the thread, also we prefer the thread instead of inbox").
 *
 * A task that keeps Threads and is no Org node (Main and the leads keep their own thread rules) is
 * shown its open threads by a short ref (t1, t2...) in the status question (status-question.ts
 * askStatus), and answers one FOR_USER_THREAD line per thread, plus FOR_USER_THREAD_NEW for a
 * subject it now follows that no thread covers. Walnut then:
 *  - writes each thread by the task itself (applyThreadLines): working, pending (waiting), answered,
 *    or closed when done and the task opened it (his own request is answered; he closes it); one whose
 *    result he acknowledged only closes on done, and no other line writes it (org/thread-known.ts lineMay);
 *  - sets the task's state from them when FOR_USER_STATE said needs with no ask, or done while a
 *    subject still runs (settleStateFromThreads). A real ask always wins.
 * No line ever moves a thread into needs: what needs the user's decision is FOR_USER_ASK. That ask
 * lives on one of the threads (FOR_USER_ASK_THREAD names it, else Walnut's rule picks it), which
 * reads needs while the task asks it (org/thread-report-ask.ts), so he sees one card for it.
 * The refs live in memory between the question and its answer only, so a thread opened meanwhile
 * never shifts them.
 */
import { explicitOpenNow, notOnHeldChat } from '../org/thread-agent-files-switch.js';
import { log } from '../../logging/index.js';
import { newSubjectsOnly } from '../org/thread-same-subject.js';
import type { Task } from '../types.js';
import { OUTSIDE_WAIT_KINDS, waitWordsNameUser, type StatusReport } from '../user-status.js';
import { cutEnd } from '../text-cut.js';
import { spokenPart, type SpokenThread } from './status-thread-carded.js';
import { holdsAskThreads, keepsThreads } from '../org/keeps-threads.js';
import { THREAD_TITLE_MAX, type OrgThread, type ThreadsFile } from '../org/threads-model.js';
import type { AskScope } from '../org/ask-threads.js';
import { exchangesOf } from '../org/thread-view.js';
import { settleNow } from '../org/thread-settle.js';
import { withDoneKinds } from '../org/thread-done-kind.js';
import { linesNow, reactedSince } from '../org/threads-model.js';
import { oneCardNow } from '../org/one-card.js';
import { linesAreCards, threadsKeptNow } from '../org/threads-kept.js';
import { replyIsCardNow } from '../org/reply-is-card-switch.js';
import { markerRe } from './status-marker.js';
import { JOINS_ASKED_MAX, readSplitLines, splitQuestionPart, type JoinedMessage } from './status-thread-split.js';
import { MERGE_UNTITLED_LINE, MERGES_ASKED_MAX, mergeQuestionPart, readMergeLines, type HeldTitle } from './status-thread-title.js';
import { answerSteps } from './status-thread-pre.js';
import { CARD_KEEPS_LINE, cardPart } from './status-thread-card.js';
import { ASKED_MARK, CARD_ASKS_MARK, askedRule, noteLineAsks, REFUSED_RULE, refusedMark } from './status-thread-asked.js';
import { inStateOrder, OVERDUE_WORDS, REMIND_LIST_MAX, reminderItem, reminderPart, type ReminderMark } from './status-thread-remind.js';
// The line-to-write rule lives in status-thread-line.ts; its names stay importable from here.
import type { OwnThreadWrite, OwnWriteRefused, OwnWritesOut } from '../org/threads-store.js';
import type { TurnBound } from '../org/reply-card-op.js';
import type { SaidLine } from '../org/reply-said.js';
import type { SaidRefusal } from '../org/thread-requests-said.js';
import { lineWordsCurrentNow, planThreadWrites, unwrittenOf, withStoreRefusals, type LineOutcome, type StatusThreadLine, type StatusThreadNew, type ThreadLineState, type ThreadMark, type ThreadMarks } from './status-thread-line.js';
// The question's read side lives in status-thread-question.ts; its names stay importable from here.
export { listForQuestion, threadQuestionFor, threadQuestionOf, type QuestionMemory } from './status-thread-question.js';

export { THREAD_LINE_STATES, type StatusThreadLine, type StatusThreadNew, type ThreadLineState, type ThreadMark, type ThreadMarks } from './status-thread-line.js';
/** The open threads the question listed, by ref: `untitled` still under Walnut's stand-in title, `wrote` he wrote since an answer it holds. */
export type ThreadRefs = ReadonlyMap<string, ThreadRef>;
export interface ThreadRef { id: string; title: string; untitled?: boolean; retitle?: boolean; wrote?: boolean; upTo?: string; hisAt?: string; joined?: string; mergeInto?: string; own?: boolean }
/**
 * One thread as the question lists it (linesAreCards marks `untitled` and `wrote`): `upTo` its
 * newest message then, `hisAt` his newest message in any thread then (a reaction is judged on it).
 */
export type ListedThread = Pick<OrgThread, 'id' | 'title' | 'state'> & { untitled?: boolean; retitle?: boolean; wrote?: boolean; upTo?: string; hisAt?: string; acked?: boolean; joined?: JoinedMessage; held?: HeldTitle; card?: string; asked?: boolean; cardAsks?: boolean; refused?: string; near?: string[]; besideOnly?: boolean; reminder?: ReminderMark; overdue?: boolean; own?: boolean };
/** The report's fields the thread lines fill (readThreadLines), each written to the threads, never stored with the report. */
export const THREAD_REPORT_KEYS = ['threads', 'threads_new', 'ask_thread', 'thread_titles', 'threads_seen', 'threads_split', 'joins_checked', 'threads_merge', 'merges_checked'] as const;
export type ThreadReportKey = typeof THREAD_REPORT_KEYS[number];

/** The report's thread fields taken off it (status-question.ts stores the rest), and the rest. Pure. */
export function takeThreadFields(report: StatusReport): { lines: Pick<StatusReport, ThreadReportKey>; rest: StatusReport } {
  const rest: StatusReport = { ...report };
  const lines: Record<string, unknown> = {};
  for (const k of THREAD_REPORT_KEYS) {
    if (rest[k] !== undefined) lines[k] = rest[k];
    delete rest[k];
  }
  return { lines: lines as Pick<StatusReport, ThreadReportKey>, rest };
}
/** A message of his newer than an answer he may have reacted to, for the question to quote. */
export interface HisWords { threadId: string; text: string }

/** What the question says of a thread whose result he acknowledged (org/thread-known.ts lineMay): what a line still does there. */
const ACKED_WORDS = 'he acknowledged its result: a line only closes it (done); news for him is your thread_update';

/** Threads listed at most (newest change first): the block costs every status question. */
export const THREAD_LIST_MAX = 12;
export const THREAD_NEW_MAX = 3;
const TITLE_SHOWN_MAX = 60;
export const PROGRESS_MAX = 240;
/** His newer messages the question quotes, and how much of each. */
export const HIS_SHOWN_MAX = 3;
const HIS_TEXT_MAX = 80;

/**
 * Whether the status question asks this task about its threads: a task that keeps them, and with
 * threads_kept_by_walnut on (org/threads-kept.ts) Main and every lead too, whose threads it then keeps.
 */
export function asksThreads(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined): boolean {
  if (!task || !keepsThreads(task)) return false;
  return !task.org_role || threadsKeptNow();
}

/**
 * The line's format with threads_reply_is_card on (org/reply-part.ts statusLineWords): the card is
 * the reply itself, so the line's words are its one line of what is newest, never the description.
 */
const LATEST_LINE_FORMAT = 'One line per thread, which Walnut writes as its state and the one line under its subject on his card (your reply is the card itself): '
  + 'FOR_USER_THREAD: <ref> | <working | waiting | answered | done> | <what is newest for him, at most 60 width units (a CJK character counts 2): his open question, else the result or what he must decide>'

/**
 * The same with threads_explicit_open on: Walnut writes the state alone. The one line under the subject
 * is the thread's own TL;DR, the node's to keep with thread_update, never written from this answer
 * (status-thread-line.ts withoutTldr; QA 2026-12-18: reasons the reply never gave, one line on 12 threads).
 */
const TLDR_LINE_FORMAT = 'One line per thread, of which Walnut writes only the state (the line under its subject is the thread\'s own TL;DR: keep it with thread_update tldr): '
  + 'FOR_USER_THREAD: <ref> | <working | waiting | answered | done> | <what your reply said of it, in a few words; nothing it did not say>'

/** How the question marks a thread whose title still asks him (staleAskTitle). */
export const RETITLE_WORDS = 'its title still asks him, though nothing on it waits on him now';

export { staleAskTitle } from './status-thread-line.js';

/** A thread in needs is listed only for its join check, or as an untitled thread's possible subject: no line is asked for it. */
export const NEEDS_NO_LINE = 'waits on him: no line for it';
export const NEEDS_JOIN_WORDS = 'waits on him: no line for it, only its message below';

/**
 * Whether its status answer's ask lives on one of its threads (org/thread-report-ask.ts): Main and
 * the leads ask him with thread_update into needs. With ask_threads on, every task that is no Org
 * node, Threads off included (org/keeps-threads.ts holdsAskThreads).
 */
export function placesAskOnThread(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined): boolean {
  return holdsAskThreads(task);
}

/** Whether its status answer's thread lines and new subjects are its own (a task that keeps Threads and is no Org node): its state may be settled from them. */
export function linesAreOwn(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined): boolean {
  return !!task && !task.org_role && keepsThreads(task);
}

/**
 * The block the status question adds, and the refs it listed. `org`: Main's or a lead's (no new
 * subjects; its asks go into needs by thread_update). With threads_kept_by_walnut or
 * threads_reply_tag on (org/threads-kept.ts linesAreCards), the line is the thread's summary, an
 * untitled thread is named, and a reaction of his is asked. Pure.
 */
export function threadQuestionBlock(open: readonly ListedThread[], langName?: string, opts: { org?: boolean; his?: readonly HisWords[]; omitted?: number; spoken?: readonly SpokenThread[] } = {}): { block: string; refs: Map<string, ThreadRef> } {
  const kept = linesAreCards();
  const refs = new Map<string, ThreadRef>();
  const joins: Array<{ ref: string; joined: JoinedMessage }> = [];
  const merges: Array<{ ref: string; held: HeldTitle; likeRef: string }> = [];
  // A reminder's short items (threads_reminder, status-thread-remind.ts) come after the ones asked a
  // line, grouped by state, with a cap of their own.
  const full = open.filter((t) => !t.reminder).slice(0, THREAD_LIST_MAX);
  const shown = [...full, ...inStateOrder(open.filter((t) => t.reminder)).slice(0, REMIND_LIST_MAX)];
  const refById = new Map(shown.map((t, i) => [t.id, `t${i + 1}`]));
  const listed = shown.map((t, i) => {
    const ref = `t${i + 1}`;
    // A held title is asked only beside the thread it reads like (review: never one he cannot see named).
    const likeRef = t.held ? refById.get(t.held.like) : undefined;
    const held = t.held && likeRef && merges.length < MERGES_ASKED_MAX ? t.held : undefined;
    if (held) merges.push({ ref, held, likeRef: likeRef! });
    // Asked again by its title when its other thread is not listed; not while it waits its turn. His
    // own question (threads_each_question) is asked its title again, never a merge.
    const untitled = t.untitled && !(t.held && likeRef && !t.held.own);
    const marks = kept ? { ...(untitled ? { untitled: true } : {}), ...(t.retitle && !untitled ? { retitle: true } : {}), ...(t.wrote && !t.reminder ? { wrote: true } : {}) } : {};
    const joined = t.joined && joins.length < JOINS_ASKED_MAX ? t.joined : undefined;
    if (joined) joins.push({ ref, joined });
    refs.set(ref, { id: t.id, title: t.title, ...marks, ...(t.upTo !== undefined ? { upTo: t.upTo } : {}), ...(t.hisAt !== undefined ? { hisAt: t.hisAt } : {}), ...(joined ? { joined: joined.messageId } : {}), ...(held && !held.own ? { mergeInto: held.like } : {}), ...(t.own ? { own: true } : {}) });
    const title = t.title.replace(/\s+/g, ' ').trim();
    if (t.reminder) return reminderItem(ref, title, t.reminder);
    // The threads listed beside an untitled one as its possible subject (status-thread-title.ts nearThreads).
    const near = marks.untitled ? (t.near ?? []).map((id) => refById.get(id)).filter((r): r is string => !!r) : [];
    const said = [t.state, ...(t.state === 'needs' ? [joined ? NEEDS_JOIN_WORDS : NEEDS_NO_LINE] : []), ...(near.length ? [`he wrote in ${near.join(', ')} just before it: merge it into one only if it is that subject`] : []), ...(t.acked ? [ACKED_WORDS] : []), ...(t.overdue ? [OVERDUE_WORDS] : []), ...(marks.untitled ? ['untitled'] : []), ...(marks.retitle ? [RETITLE_WORDS] : []), ...(marks.wrote ? ['he wrote elsewhere since your answer here'] : []), ...(t.refused ? [refusedMark(t.refused)] : t.asked ? [ASKED_MARK] : t.cardAsks ? [CARD_ASKS_MARK] : [])].join(', ');
    return `${ref} "${title.slice(0, cutEnd(title, TITLE_SHOWN_MAX))}" (${said}${t.acked ? '' : cardPart(t.card)})`;
  });
  const words = langName ? ` (titles and progress in ${langName})` : '';
  const split = [splitQuestionPart(joins, words), mergeQuestionPart(merges)].filter(Boolean).map((x) => `\n${x}`).join('');
  const asked = shown.some((t) => (t.asked && !t.refused) || t.cardAsks) ? `\n${askedRule(!!opts.org, oneCardNow())}` : '';
  const refused = shown.some((t) => t.refused) ? `\n${REFUSED_RULE}` : '';
  const remind = reminderPart(shown.slice(full.length).map((t, i) => ({ state: t.state, text: listed[full.length + i], ...(t.reminder?.acked ? { acked: true } : {}) })), opts.omitted ?? 0);
  const lines = listed.slice(0, full.length);
  if (kept) return { block: keptBlock(lines, refs, words, !!opts.org, opts.his ?? [], remind, opts.spoken ?? []) + asked + refused + split, refs };
  // threads_explicit_open: a thread is opened by thread_create alone, never by this answer (QA 2026-12-18 N2).
  const newLine = explicitOpenNow() ? '' : `A subject you now follow that no thread covers: FOR_USER_THREAD_NEW: <working | waiting> | <title> | <one line on where it stands> (at most ${THREAD_NEW_MAX}).`;
  const rule = 'What needs the user\'s decision stays on FOR_USER_ASK, never a thread line.';
  // Its ask lives on a thread only with threads_one_card on (org/one-card.ts, thread-report-ask.ts).
  const askLine = oneCardNow() ? ' With a FOR_USER_ASK, the thread it is about: FOR_USER_ASK_THREAD: <ref>.' : '';
  const head = (lines.length ? `\nThis task's open threads (one per subject the user follows here): ${lines.join('; ')}.` : '') + (remind ? `\n${remind}` : '');
  const block = head
    ? `${head}\nOne line per thread: FOR_USER_THREAD: <ref> | <working | waiting | answered | done> | <one line on where it stands>${words}. ${[CARD_KEEPS_LINE, newLine, rule].filter(Boolean).join(' ')}${askLine}`
    : newLine ? `\n${newLine.replace(/\.$/, '')}${words}. ${rule}` : '';
  return { block: block + asked + refused + split, refs };
}

const shownTitle = (title: string): string => { const t = title.replace(/\s+/g, ' ').trim(); return t.slice(0, cutEnd(t, TITLE_SHOWN_MAX)); };

/** The block with threads_kept_by_walnut on: the line is what his card says, so it says how to write it. */
function keptBlock(listed: readonly string[], byRef: ReadonlyMap<string, ThreadRef>, words: string, org: boolean, his: readonly HisWords[], remind = '', spoken: readonly SpokenThread[] = []): string {
  const refs = [...byRef.values()];
  // threads_explicit_open: no new subject is opened from this answer (thread_create alone).
  const newLine = explicitOpenNow() ? '' : `A subject you now follow that none of these threads covers (one subject is one thread: a subject one covers is its line): FOR_USER_THREAD_NEW: <working | waiting> | <title> | <one line on where it stands> (at most ${THREAD_NEW_MAX}).`;
  // A node opens no thread from this question, so it needs no list of what its reply already keeps.
  const said = org ? '' : spokenPart(spoken, shownTitle);
  if (!listed.length && !remind) return org || !newLine ? '' : `\n${said ? `${said}\n` : ''}${newLine.replace(/\.$/, '')}${words}. What needs the user's decision stays on FOR_USER_ASK, never a thread line.`;
  const parts = [
    ...(listed.length ? [`This task's open threads (one per subject the user follows here): ${listed.join('; ')}.`] : []),
    ...(said ? [said] : []),
    ...(remind ? [remind] : []),
    (replyIsCardNow() ? (explicitOpenNow() ? TLDR_LINE_FORMAT : LATEST_LINE_FORMAT) : `One line per thread, which Walnut writes as its state and the summary on his card: FOR_USER_THREAD: <ref> | <working | waiting | answered | done> | <where it stands for him, latest first, readable alone by someone who never saw this chat: the result or the question itself (name the task by its title and where it stands, never only that it was given, sent or told), then at most one sentence of background; a proof's path or URL when there is one>`) + `${words}.`
      + withDoneKinds(` working: you are on it now; waiting: a team or something outside has it (both hidden from him); answered: the result he asked for is in (shown to him); done: finished, or nothing left for him. ${CARD_KEEPS_LINE}`, settleNow()),
  ];
  // A thread his own question opened is never offered for a merge (threads_each_question).
  if (refs.some((r) => r.untitled)) parts.push(`Each untitled thread gets a short title: FOR_USER_THREAD_TITLE: <ref> | <title>.${refs.length > 1 && refs.some((r) => r.untitled && !r.own) ? ` ${MERGE_UNTITLED_LINE}` : ''}`);
  if (refs.some((r) => r.retitle)) parts.push(`Each thread whose title still asks him what no longer waits on him gets a title that names the subject as it stands now: FOR_USER_THREAD_TITLE: <ref> | <title>${words}.`);
  if (refs.some((r) => r.wrote)) {
    // His own words, so the reaction is judged against what he said, never against a label (review round 1).
    const refOfId = new Map([...byRef].map(([ref, r]) => [r.id, ref]));
    const spokenTitle = new Map(spoken.map((t) => [t.id, shownTitle(t.title)]));
    const where = (id: string) => refOfId.get(id) ?? (spokenTitle.has(id) ? `"${spokenTitle.get(id)}"` : 'another thread');
    const quoted = his.slice(0, HIS_SHOWN_MAX).map((w) => `${where(w.threadId)}: "${oneLine(w.text, HIS_TEXT_MAX)}"`);
    parts.push(`${quoted.length ? `His messages since, newest first: ${quoted.join('; ')}. ` : ''}Of the threads he wrote elsewhere since, the ones whose answer he reacted to in those words (a reply about it, an ok or thanks, a follow-up that builds on it; unsure: not seen): one line, refs only, FOR_USER_THREAD_SEEN: <ref>, <ref>. Leave the line out when none. Walnut marks that answer known, and closes a done one.`);
  }
  if (!org && newLine) parts.push(newLine);
  parts.push(org
    ? 'What needs his decision is a thread_update into needs (with user_kind), never a thread line.'
    : `What needs the user's decision stays on FOR_USER_ASK, never a thread line.${oneCardNow() ? ' With a FOR_USER_ASK, the thread it is about: FOR_USER_ASK_THREAD: <ref>.' : ''}`);
  return `\n${parts.join('\n')}`;
}

/** The answers on `t` not known yet that he wrote to the node after (thread-capture.ts threadsTidyOf, its `reacted`). Pure. */
export function answersHeWroteAfter(file: ThreadsFile, t: OrgThread): string[] {
  return exchangesOf(t).filter((x) => !!x.answer && !x.known && reactedSince(file, x.answer)).map((x) => x.answer!.at);
}

/** He wrote to the node after an answer on `t` that is not known yet. Pure. */
export function wroteSinceAnswer(file: ThreadsFile, t: OrgThread): boolean {
  return answersHeWroteAfter(file, t).length > 0;
}

const LINE_RE = markerRe('FOR_USER_THREAD(_NEW)?', 'gm');
const ASK_THREAD_RE = markerRe('FOR_USER_ASK_THREAD', 'm');
const TITLE_RE = markerRe('FOR_USER_THREAD_TITLE', 'gm');
const SEEN_RE = markerRe('FOR_USER_THREAD_SEEN', 'm');
const refOf = (raw: string): string => raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const flat = (s: string): string => s.replace(/\s+/g, ' ').replace(/[*`]+$/, '').trim();
function oneLine(s: string, max: number): string {
  const t = flat(s);
  return t.slice(0, cutEnd(t, max));
}

function stateWord(raw: string): ThreadLineState | null {
  const w = raw.trim().toLowerCase().replace(/^[*_`"']+|[*_`"'.]+$/g, '');
  return w.startsWith('working') ? 'working' : w.startsWith('waiting') ? 'waiting'
    : w.startsWith('answered') ? 'answered' : w.startsWith('done') ? 'done' : null;
}

/** A line's summary that lost its end to `max` (card-full.ts lineSummaryMax): its thread or new title, and its length. */
export interface LineCut { name: string; thread?: string; length: number }

/**
 * The thread lines of an answer, by the refs the question listed. Unknown refs and state words are
 * dropped. `max`: a summary's length (today 240); `cuts` collects each that lost its end to it. Pure.
 */
export function readThreadLines(answer: string, refs: ThreadRefs, opts: { max?: number; cuts?: LineCut[] } = {}): Pick<StatusReport, ThreadReportKey> {
  const max = opts.max ?? PROGRESS_MAX;
  const progressOf = (raw: string, name: string, thread?: string): string => {
    const p = oneLine(raw, max);
    if (opts.cuts && p.length < flat(raw).length) opts.cuts.push({ name, ...(thread ? { thread } : {}), length: flat(raw).length });
    return p;
  };
  const named = refs.get(/^[*_`"'\s]*(t\d+)\b/i.exec(ASK_THREAD_RE.exec(answer)?.[1] ?? '')?.[1].toLowerCase() ?? '');
  const threads = new Map<string, StatusThreadLine>();
  const opened: StatusThreadNew[] = [];
  const known = new Set([...refs.values()].map((r) => r.title.trim().toLowerCase()));
  for (const m of answer.matchAll(LINE_RE)) {
    const parts = m[2].split(/[|\uff5c]/);
    if (m[1]) {
      const state = stateWord(parts[0] ?? '');
      const title = oneLine(parts[1] ?? '', THREAD_TITLE_MAX);
      if ((state !== 'working' && state !== 'waiting') || !title || known.has(title.toLowerCase()) || opened.length >= THREAD_NEW_MAX) continue;
      known.add(title.toLowerCase());
      const progress = progressOf(parts.slice(2).join('|'), `the new thread "${title}"`);
      opened.push({ title, state, ...(progress ? { progress } : {}) });
      continue;
    }
    const target = refs.get(refOf(parts[0] ?? ''));
    const state = stateWord(parts[1] ?? '');
    if (!target || !state || threads.has(target.id)) continue;
    const progress = progressOf(parts.slice(2).join('|'), target.id, target.id);
    threads.set(target.id, { id: target.id, title: target.title, state, ...(progress ? { progress } : {}), ...(target.upTo !== undefined ? { upTo: target.upTo } : {}), ...(target.hisAt !== undefined ? { hisAt: target.hisAt } : {}) });
  }
  // A title only for a thread the question named untitled, a reaction only where he wrote since an answer.
  const titles = new Map<string, ThreadMark>();
  for (const m of answer.matchAll(TITLE_RE)) {
    const [ref, ...rest] = m[1].split(/[|\uff5c]/);
    const target = refs.get(refOf(ref ?? ''));
    const title = oneLine(rest.join('|'), THREAD_TITLE_MAX);
    if ((target?.untitled || target?.retitle) && title && !titles.has(target.id)) titles.set(target.id, markOf(target, { title, ...(target.retitle ? { retitle: true } : {}) }));
  }
  const seen = new Map<string, ThreadMark>();
  for (const ref of seenRefs(SEEN_RE.exec(answer)?.[1] ?? '')) {
    const target = refs.get(ref);
    if (target?.wrote && !seen.has(target.id)) seen.set(target.id, markOf(target));
  }
  return {
    ...(threads.size ? { threads: [...threads.values()] } : {}), ...(opened.length ? { threads_new: opened } : {}), ...(named ? { ask_thread: named.id } : {}),
    ...(titles.size ? { thread_titles: [...titles.values()] } : {}), ...(seen.size ? { threads_seen: [...seen.values()] } : {}),
    ...readSplitLines(answer, refs, { ref: refOf, state: stateWord, text: oneLine, titleMax: THREAD_TITLE_MAX, progressMax: max, progress: (raw, name) => progressOf(raw, name) }),
    ...readMergeLines(answer, refs, refOf, threads.size > 0),
  };
}

/** A title or a reaction for one listed thread, with its newest message then. */
const markOf = (r: ThreadRef, more: { title?: string; retitle?: boolean } = {}): ThreadMark => ({ id: r.id, ...(r.upTo !== undefined ? { upTo: r.upTo } : {}), ...(r.hisAt !== undefined ? { hisAt: r.hisAt } : {}), ...more });

/**
 * The refs of a FOR_USER_THREAD_SEEN line, only when the whole line is a list of refs (review round
 * 1: "none (t2 unsure)" and "not t1" named refs the model was not sure of). Anything else, words
 * around a ref included, names none: unsure is unseen.
 */
export function seenRefs(raw: string): string[] {
  const v = raw.replace(/[*_`]/g, '').trim().replace(/[.\u3002]$/, '').trim();
  if (!/^t\d+(?:\s*[,\uff0c\u3001;\uff1b\s]\s*t\d+)*$/i.test(v)) return [];
  return [...new Set(v.toLowerCase().match(/t\d+/g) ?? [])];
}

/**
 * The task's state from its thread lines (2026-11-20, the user: "then set the status correctly. like
 * in this case, it is basically a waiting status right"). The case: FOR_USER_STATE needs-you with no
 * FOR_USER_ASK read "something to read: It answered your question" while all that was left was a
 * rollout outside. In order:
 *  - a real ask of the user (FOR_USER_ASK, or a wait on the user) always wins, and so does an ask
 *    Walnut already turned into a report to its lead (kindless_ask), or a needs-you while one of its
 *    threads waits on him (`asksUser`): unchanged;
 *  - the task's own work going on (working, or waiting on its own build): unchanged;
 *  - any thread working: working;
 *  - else the task's own named wait stands; else any thread waiting: waiting outside, on those threads;
 *  - else (answered or done only): unchanged, as today.
 * Only a state it changes is marked `from_threads` (its answered threads carry what it answered).
 * Pure; the lines stay on the result for the caller to apply.
 */
export function settleStateFromThreads(report: StatusReport, opts: { asksUser?: boolean } = {}): StatusReport {
  const lines = [...(report.threads ?? []), ...(report.threads_new ?? [])];
  if (!lines.length) return report;
  if ((report.state === 'needs' && report.ask?.trim()) || report.kindless_ask) return report;
  // A needs-you whose ask a thread carries (that thread waits on him: `asksUser`) is a real ask
  // too: another thread's wait never turns it into Waiting (2026-12-02:
  // mvbddhrq-6617 waited on his Touch ID on one thread, and its wait for an extension on another
  // parked it with a 4-hour clock; user-ask-park.ts).
  if (report.state === 'needs' && opts.asksUser) return report;
  // A turn that answered his message keeps answered_person beside this state (status-question.ts):
  // it reads "the answer to read; then it waits on: ..." until he writes again or its next turn of
  // its own parks it (user-status.ts), so the answer is his to read first (2026-10-31, the user: "I
  // have not even read it and it is put into wait") and the wait is named (review round 1).
  // A wait that names him, by its kind or its words, is his (report-phase.ts phaseForReport).
  if (report.state === 'waiting' && (report.waiting_kind === 'you' || waitWordsNameUser(report.waiting_on, !!report.waiting_kind && OUTSIDE_WAIT_KINDS.has(report.waiting_kind)))) return report;
  // Its own work going on is working already, in its own words.
  if (report.state === 'working' || (report.state === 'waiting' && report.waiting_kind === 'own')) return report;
  if (lines.some((l) => l.state === 'working')) return asState(report, 'working');
  if (report.state === 'waiting') return report;
  const waiting = lines.filter((l) => l.state === 'waiting').map((l) => l.title.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!waiting.length) return report;
  const on = waiting.join('; ');
  return { ...asState(report, 'waiting'), waiting_kind: 'outside', waiting_on: on.slice(0, cutEnd(on, PROGRESS_MAX)) };
}

function asState(report: StatusReport, state: 'working' | 'waiting'): StatusReport {
  const { waiting_kind: _k, waiting_on: _o, ask_kind: _ak, ask_options: _ao, ask_more: _am, ask_own: _aw, ...rest } = report;
  return { ...rest, state, from_threads: true };
}

export { lineWords, patchForLine, planThreadWrites } from './status-thread-line.js';

/**
 * Write the report's thread lines to `taskId`'s threads, by the task, and put the ask the stored
 * report makes (`asks`) on its thread in the same write (org/thread-report-ask.ts). Never throws;
 * returns the threads changed. `from`: the lines came off a reply's card lines (org/reply-card.ts),
 * which the log then says, so a write is never read as the status question's. `sid`: the session
 * that answered, told what the new subjects' check read (org/thread-one-matter-check.ts tellSameOpened).
 * `out`: gets every line's outcome (status-thread-line.ts LineOutcome), for the reply's card lines
 * to tell their session what wrote nothing. `op`: the status answer's turn bound (org/reply-card-op.ts
 * answerBound): its lines yield to the session's own op of that turn, and are told so. `said`: the
 * card lines' word on their replies (org/reply-said.ts), handed to the store's write, whose refused
 * places go to `out.said` (org/thread-requests-said.ts); the status question's own lines give none.
 */
export async function applyThreadLines(taskId: string, report: Pick<StatusReport, ThreadReportKey>, asks?: StatusReport | null, from?: 'reply card lines', sid?: string, scope?: AskScope, out?: { outcomes?: LineOutcome[]; said?: SaidRefusal[]; made?: OwnWritesOut['made'] }, op?: TurnBound, said?: readonly SaidLine[]): Promise<string[]> {
  // One subject is one thread (org/thread-same-subject.ts): a new subject whose title repeats an open
  // thread of the task is that thread's line; one of another task's opens nothing (that task keeps it).
  // One matter, one card (threads_card_check): a new subject the thread check's model reads as an
  // open card's matter still opens as given (a wrong "same" must cost him nothing); the node is told
  // which card it read, and merges them itself.
  // threads_explicit_open: an answer's new subject opens nothing, whatever it says (a brake: thread_create alone opens one).
  const sorted = report.threads_new?.length && !explicitOpenNow() ? await (await import('../org/thread-one-matter-check.js')).sortByMatter(taskId, await newSubjectsOnly(taskId, report.threads_new)) : null;
  const opened = sorted?.fresh ?? [];
  const named = new Set((report.threads ?? []).map((l) => l.id));
  const lines = [...(report.threads ?? []), ...(sorted?.own ?? []).filter((o) => !named.has(o.id)).map((o) => ({ id: o.id, title: o.item.title, state: o.item.state, ...(o.item.progress ? { progress: o.item.progress } : {}) }))];
  if (sorted?.elsewhere.length) log.session.info('status question: new subjects kept elsewhere', { taskId, kept: sorted.elsewhere.map((e) => ({ title: e.item.title, thread: e.id, task: e.taskId })) });
  const marks: ThreadMarks = { ...(report.thread_titles?.length ? { titles: report.thread_titles } : {}), ...(report.threads_seen?.length ? { seen: report.threads_seen } : {}) };
  const marked = !!(marks.titles || marks.seen);
  const joins = report.joins_checked?.length ? report.joins_checked : null;
  const checks = !!(report.merges_checked?.length || report.threads_merge?.length);
  const { reportAskOf } = await import('../org/thread-report-ask.js');
  // `asks` given: the task places its ask (or, asking nothing now, takes its places off). Its detail
  // goes with it: a thread opened for it (`scope`, org/ask-threads.ts) opens with those words.
  const reported = asks ? reportAskOf(asks) : undefined;
  const ask = reported && asks?.ask_more?.trim() ? { ...reported, more: asks.ask_more.trim() } : reported;
  // The node spoke for these threads now: Walnut's own judges leave them alone for a reply no newer (org/lines-spoken.ts).
  if (lines.length) (await import('../org/lines-spoken.js')).noteLinesSpoken(taskId, lines.map((l) => l.id));
  if (!lines.length && !opened.length && !marked && !joins && !checks && ask === undefined) return [];
  try {
    const { askThreadsPlaced, writeOwnThreads, readThreads } = await import('../org/threads-store.js');
    // Only the ask, and its place would not move: no write.
    if (!lines.length && !opened.length && !marked && !joins && !checks) {
      const cur = await readThreads(taskId);
      if (askThreadsPlaced(taskId, cur, ask ?? null, new Date().toISOString(), report.ask_thread, scope) === cur) return [];
    }
    // Its joins, held titles and new titles first, in the same write (status-thread-pre.ts): a line
    // then speaks for what each thread holds now.
    const by = `task:${taskId}` as const;
    const lang = joins ? await (await import('../human-inbox/walnut-letters/languages.js')).walnutLetterLanguage() : 'en';
    const steps = answerSteps(report, marks, by, lang);
    // A seen mark, and a done line (it may close), rest on his reaction: his words since are read,
    // not only their time (org/thread-seen-check.ts). The write the claim rests on is refused for
    // the threads it names, so their answer stays on his card.
    const claimed = [...new Set([...(marks.seen ?? []).map((m) => m.id), ...lines.filter((l) => l.state === 'done').map((l) => l.id)])];
    // The claims his words vouch for (the judge's own verdict): the only seen claim a done line's close for his reaction rests on.
    const vouched = new Set<string>();
    // A done line's seen claim on a card his words reacted on is read by the same judge (thread-seen-check.ts reactionClaims).
    const reacting = lines.filter((l) => l.state === 'done' && (l.seen || marks.seen?.some((m) => m.id === l.id))).map((l) => l.id);
    const unseen = claimed.length ? await (await import('../org/thread-seen-check.js')).unseenClaims(taskId, claimed, vouched, reacting) : undefined;
    let held: string[] = [];
    let asked: string[] = [];
    let restated: string[] = [];
    let written: string[] = [];
    let outcomes: LineOutcome[] = [];
    // The writes the store did not make (threads-store.ts writeOwnThreads): their lines say so.
    const stored: OwnWritesOut = { refused: [], ...(out?.said ? { said: out.said } : {}), ...(out?.made ? { made: out.made } : {}) };
    let before: ThreadsFile | null = null;
    // What the lines themselves wrote, and the threads there were: the card read reads only those (org/card-full.ts linesToRead).
    let planned: OwnThreadWrite[] = [];
    let had = new Set<string>();
    const changed = await writeOwnThreads(taskId, (cur) => {
      before = cur;
      had = new Set(cur.threads.map((t) => t.id));
      const said = steps.after(lines, marks);
      // Each line and mark as it names a thread now: a merge since the answer's list put its thread under another.
      const now = <T extends { id: string }>(of: readonly T[]) => linesNow(cur, of, (l) => l.id, (l, id) => ({ ...l, id })).lines;
      // threads_explicit_open: no line or mark of the answer writes his chat held while a turn runs, which
      // would make it a thread (thread-chat-only-write.ts); only thread_create does (heldAsChat).
      const notChat = <T extends { id: string }>(of: readonly T[]) => notOnHeldChat(cur.threads, of);
      const a = { lines: notChat(now(said.lines)), marks: { ...(said.marks.titles ? { titles: notChat(now(said.marks.titles)) } : {}), ...(said.marks.seen ? { seen: notChat(now(said.marks.seen)) } : {}) } };
      const p = planThreadWrites(cur, a.lines, opened, a.marks, !from, from ? undefined : op, undefined, vouched);
      held = p.held;
      asked = p.asked;
      restated = p.restated;
      written = p.writes.map((w) => w.id);
      outcomes = p.outcomes;
      planned = p.writes;
      return p;
    }, by, ask !== undefined ? { ask, ...(report.ask_thread ? { named: report.ask_thread } : {}), ...(scope ? { scope } : {}) } : undefined, steps.pre, unseen, stored, said);
    outcomes = withStoreRefusals(outcomes, stored.refused);
    const did = steps.done();
    // threads_card_full: an answered card these lines put in his sight is read alone, after the turn; what it leaves unsaid rides to the session (org/card-full.ts).
    const full = await import('../org/card-full.js');
    full.readLinesLater({ taskId, ...(sid ? { sessionId: sid } : {}), before, changed: full.linesToRead(changed, planned, had), door: from ? 'card_line' : 'status_line' });
    if (did.opened.length) log.session.info('status question: joined messages split into threads of their own', { taskId, opened: did.opened });
    if (did.merged.length || did.held.length) log.session.info('status question: repeated titles held or merged', { taskId, merged: did.merged, held: did.held });
    // Its merges of threads holding his words were never made: each is proposed to the chat, the judge's SAME's way (org/thread-for-now.ts proposeRead).
    if (did.proposed.length && sid) await (await import('../org/thread-for-now.js')).proposeRead(taskId, sid, did.proposed, 'the status answer read it as that subject', 'status_answer');
    // An answer with no thread line still places the task's ask on a thread: said as that, so the
    // log never reads as a thread line written (2026-11-25, a live check read it so).
    const onlyAsk = !lines.length && !opened.length && !marked && !joins && !checks;
    if (out) out.outcomes = outcomes;
    // The lines that wrote nothing, and why (ids and reasons only); a reply's are on its own row (reply-card.ts).
    const unwritten = from ? [] : unwrittenOf(outcomes);
    if (changed.length || unwritten.length) log.session.info(from ? 'reply card lines: threads kept current' : onlyAsk ? 'status question: the ask\'s place on a thread moved, no thread line written' : 'status question: threads kept current', { taskId, changed, ...(from ? {} : { lines: lines.length }), ...(unwritten.length ? { unwritten } : {}) });
    if (held.length) log.session.info('status question: lines left out on threads whose result he acknowledged', { taskId, held });
    if (restated.length) log.session.info('status question: an answer that said its cards again, those words not written', { taskId, restated });
    noteLineAsks(taskId, asked, written);
    if (asked.length) log.session.info('status question: lines that asked the user to decide, not written', { taskId, asked });
    // A card left with nothing to read (status-thread-line.ts readablePlan) is told whatever the switch says too (unwrittenRefusals).
    const tells = (!from && outcomes.some((o) => o.why === 'nothing_to_read')) || lineWordsCurrentNow();
    // The status answer's lines that wrote nothing are told to the session that answered, as a
    // reply's are (review r1: they were only logged), once per thread and reason while it stands.
    // A line that yielded to the op of its turn is told whatever the switch says, as a reply's is (org/reply-card-op.ts).
    const yielded = from ? [] : outcomes.filter((o) => o.why === 'yielded').map((o) => o.id);
    if (yielded.length) log.session.info('status question: lines for threads the session\'s own op wrote that turn, not written', { taskId, sessionId: sid, threads: yielded, ...(op?.since ? {} : { bound: 'none known: the op stands' }) });
    // An answered or done line that left his newest message with nothing to read (status-thread-line.ts answerInReply): told whatever the switch says too.
    const inReply = from ? [] : outcomes.filter((o) => o.why === 'answer_in_reply').map((o) => o.id);
    if (inReply.length) log.session.info('status question: answered lines for threads whose newest message of his waits, not written', { taskId, sessionId: sid, threads: inReply });
    if (!from && sid && (yielded.length || inReply.length || tells)) {
      const told = await import('../org/reply-card-told.js');
      const refusals = [...yielded.map((id) => told.refusal.yielded({ thread: id }, !op?.since)), ...inReply.map((id) => told.refusal.unwritten(id, 'answer_in_reply')), ...told.unwrittenRefusals(outcomes)];
      if (refusals.length || (lineWordsCurrentNow() && written.length)) await told.tellRefusals({ taskId, sessionId: sid, refusals, turnEnd: new Date().toISOString(), ...(lineWordsCurrentNow() ? { written: changed } : {}), via: 'status answer' });
    }
    if (sorted?.same.length) await (await import('../org/thread-one-matter-check.js')).tellSameOpened(taskId, sid, sorted.same, (await readThreads(taskId)).threads.filter((t) => changed.includes(t.id)));
    return changed;
  } catch (err) {
    log.session.warn('status question: thread lines not applied', { taskId, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}
