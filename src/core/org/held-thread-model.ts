/**
 * A thread that holds something outside Threads that waits on the user: a decision letter
 * (experiment letters_as_threads, letter-thread-model.ts) or a Board choice (experiment brief_off,
 * choice-thread-model.ts). One rule for both: the thread's id comes from what it holds, so one item
 * has one thread; it waits on him in needs while the item is live; when the item ends the thread
 * says how; the experiment going off sets it aside (`off`) and coming back on opens it again.
 *
 * Pure: each function takes the file and returns the next one. The runtime (held-threads.ts and
 * its two users) runs them under the threads file lock.
 */
import crypto from 'node:crypto';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';
import { hasOtherChoices } from './held-over.js';
import { closeWhyOf } from './thread-node-close.js';
import { clipTo as clip } from './thread-answer-max.js';
import { holdsHeld, liveHeld, markOf, type HeldKind, type Marks } from './held-marks.js';
import type { Picked } from './thread-ask-choices.js';
import { isOpenerCopy } from './thread-message-fields.js';
import type { ThreadReply } from './thread-requests.js';
import { wasAsked } from './thread-requests-replies.js';
import { itemOver, itemPicked, itemPickMoved, itemQuestion, itemTold, withReplies, type ItemEnd } from './thread-picked.js';
import { readWithAnswer, requestOfAsk, type HisAct } from './request-replied.js';
import { requestSeen } from './thread-requests-ack.js';
import { decisionReadOn } from './choice-reads-seen.js';
import { legacyReadMarks } from './thread-answer-ack.js';
import { holdsForHim, unansweredOf, type Status5Thread } from './thread-status5.js';
import { cardSays } from './thread-said.js';
import { sharedAnswers } from './thread-view.js';

// The reads of whether a thread still holds its item are pure, for the web too (held-marks.ts).
export { holdsHeld, liveHeld, type HeldKind };
type Holding = Pick<OrgThread, 'closed' | 'state'> & Marks & { movedTo?: unknown };

/** The one thread id of a held item: `key` is the letter's id, or `<board>/<choice id>`. */
export function heldThreadId(kind: HeldKind, key: string): string {
  return `th-${crypto.createHash('sha256').update(`${kind}:${key}`).digest('hex').slice(0, 24)}`;
}

/** Set aside when the experiment went off, and not moved on since: the experiment coming back opens it again. */
export function heldAside(t: Holding, kind: HeldKind): boolean {
  const m = markOf(t, kind);
  return !!m?.off && !m.done && !t.movedTo && (!!t.closed || t.state === 'needs');
}

/**
 * The item's thread on `file`: `fresh()` opened in needs when the file has none with its id; one
 * set aside holds it again; any other (open, closed by him or its node, ended, a pointer to where
 * it moved) is left as it is, unless he took back the answer that ended it (`takenBack`). Never two.
 */
export function openHeldThread(file: ThreadsFile, kind: HeldKind, id: string, fresh: () => OrgThread, at: string, by: ThreadWriter, takenBack = false): { file: ThreadsFile; thread: OrgThread; changed: 'opened' | 'reopened' | null } {
  const cur = file.threads.find((t) => t.id === id);
  if (cur) {
    if (takenBack && markOf(cur, kind)?.done && !markOf(cur, kind)?.moot) {
      const next = askedAgain(cur, kind, fresh(), at);
      return { file: { ...file, threads: file.threads.map((t) => (t.id === id ? next : t)) }, thread: next, changed: 'reopened' };
    }
    if (!heldAside(cur, kind)) return { file, thread: cur, changed: null };
    const { closed: _c, ...rest } = cur;
    const { off: _o, ...mark } = markOf(cur, kind)!;
    const next = { ...rest, state: 'needs', [kind]: mark, updatedAt: at, by } as OrgThread;
    return { file: { ...file, threads: file.threads.map((t) => (t.id === id ? next : t)) }, thread: next, changed: 'reopened' };
  }
  const thread = fresh();
  return { file: { ...file, threads: [...file.threads, thread] }, thread, changed: 'opened' };
}

/**
 * `t`, whose item his answer ended, once he took that answer back before the task read it: it asks him for the item as `asked`, the
 * thread as it was opened, does, under the id the question had, so it is the same decision and no new one. What the end wrote on it
 * (the summary, the close) goes. Asking something of its own by now, it goes on with that, and its item waits beside it. Pure.
 */
function askedAgain(t: OrgThread, kind: HeldKind, asked: OrgThread, at: string): OrgThread {
  const { done: _d, ...mark } = markOf(t, kind)!, q = itemQuestion(t, kind);
  // What Walnut filed as how it ended ("You answered: ...") was never so.
  const ending = (r: ThreadReply): boolean => t.state === 'answered' && t.by === 'human' && r.from === 'summary' && r.by === 'human' && r.text === t.reply;
  const stood = <T extends { replies?: ThreadReply[] }>(h: T): T => (h.replies?.some((r) => r === q || ending(r))
    ? { ...h, replies: h.replies.filter((r) => !ending(r)).map((r) => { if (r !== q) return r; const { acted: _a, ...rest } = r; return rest; }) } : h);
  const waits = { ...t, ...(t.opener ? { opener: stood(t.opener) } : {}), messages: t.messages.map(stood), [kind]: { ...mark, again: at }, updatedAt: at } as OrgThread;
  const line = asked.latest ? { latest: asked.latest, latest_at: asked.latest_at } : {};
  if (t.movedTo || (t.state === 'needs' && !t.closed)) return t.latest || t.movedTo ? waits : { ...waits, ...line };
  const { closed: _c, reactedAt: _r, replyIs: _i, replyWhole: _w, replyEarlier: _e, replyKey: _k, latestSaid: _s, latestCut: _u, latest: _l, latest_at: _t, last: _last, reply: _y, replyAt: _yAt, reply_by: _yBy, ...rest } = waits;
  // His words left the card's own summary as it was; an end wrote its own over it, so it says the question's words again.
  const says: Pick<OrgThread, 'reply' | 'replyAt' | 'reply_by'> = t.state === 'working' && t.reply ? t : asked.reply || !q?.text ? asked : { reply: q.text, replyAt: q.at, reply_by: asked.by };
  return {
    ...rest, state: 'needs', ask: asked.ask, ...(q?.askId ? { askId: q.askId } : {}),
    ...(says.reply ? { reply: says.reply, replyAt: says.replyAt, reply_by: says.reply_by } : {}), ...line, by: asked.by,
  } as OrgThread;
}

type BoardAsks = Pick<ItemEnd, 'asks' | 'offers'>;

/** How the item ended, as its thread says it. */
export type HeldOutcome =
  /** He answered it himself: nothing new for him, so the thread closes as known, once no other message on it is his to read and no question of his waits. `pick`: the choice he pressed; none when he wrote back. `asks`, `offers`: what its Board asks there now (choice-thread-model.ts choiceAsks). */
  | { kind: 'his'; words: string; pick?: Picked; /** He acknowledged it and picked nothing (decision-ack.ts). */ ack?: true; /** Pressed on the thread's card, which went that far (ThreadMessage.drewTo); none: in the inbox or on the Board. */ drewTo?: string } & BoardAsks
  /** Someone answered it for him (a lead, a VP, Main, another task): news for him, so it stays as answered. */
  | { kind: 'for_him'; words: string } & BoardAsks
  /** Nobody needs to answer it any more (settled, withdrawn, archived, gone): the thread closes as dropped, on the same terms. `why`: the asker's own reason; none when the item is only gone. */
  | { kind: 'moot'; words: string; byHim?: boolean; why?: string }
  /** The experiment went off: closed, and opened again when it comes back. */
  | { kind: 'off' };

const REPLY_MAX = 2000;

/** `t` with what his answer to its item, given on the card, reads: every other message of the question's Request he had before him (request-replied.ts), as his press on a question of the task's does, on both records: the message's act and the older read mark. */
function readWithItem(t: OrgThread, kind: HeldKind, by: HisAct, shared: ReadonlySet<string>): OrgThread {
  const q = itemQuestion(t, kind), ids = new Set(q?.id ? readWithAnswer(t as never, q.id, by) : []), its = (r: ThreadReply) => r.id ?? (isOpenerCopy(r) ? t.opener?.id : undefined);
  const marked = q?.id ? decisionReadOn(t, requestSeen(t, requestOfAsk(t as never, q.id), by, shared), by.at, shared) : t;
  return withReplies(marked, (r) => (ids.has(its(r) ?? '') ? { ...r, acted: { at: by.at, how: 'reply' } } : r));
}

/**
 * The item no longer waits on him: its thread, while it still waits on him for it (holdsHeld),
 * says how it ended. A thread that left needs (his words on it made it working, its node moved it
 * on) is its own conversation now: only its item reads ended. Left live, a decision its node asked there
 * again drew the ended item, with no buttons to press (2026-12-24). Null when nothing changed.
 */
export function settleHeldThread(file: ThreadsFile, threadId: string, kind: HeldKind, outcome: HeldOutcome, at: string): { file: ThreadsFile; thread: OrgThread } | null {
  const stood = file.threads.find((t) => t.id === threadId), cur = stood && outcome.kind === 'his' && outcome.drewTo && liveHeld(stood, kind) ? readWithItem(stood, kind, { at, drewTo: outcome.drewTo }, sharedAnswers(file.threads)) : stood;
  const swap = (thread: OrgThread) => ({ file: { ...file, threads: file.threads.map((t) => (t.id === threadId ? thread : t)) }, thread });
  // Answered again on its own page: the question keeps the choice of his that stands now (none once another task answered over it), and nothing else of an ended item moves.
  if (cur && markOf(cur, kind)?.done && itemPickMoved(cur, kind, outcome)) return swap(itemPicked(cur, kind, outcome, at));
  if (!cur || !liveHeld(cur, kind)) return null;
  const mark = markOf(cur, kind)!;
  // It asks a question of its own by now (held-over.ts): only the item ends.
  if (!holdsHeld(cur, kind) || hasOtherChoices(cur, kind)) {
    if (outcome.kind === 'off') return null;
    // Left open while the thread stood elsewhere (undecided.ts), its question goes with an item another task answered, he put away himself, or its asker ended with a reason, which the question then says (as `outdated` does).
    // One that is only gone was decided by nobody: he still owes the question, and the card asks it with a field of its own (kept-served.ts).
    const why = outcome.kind === 'moot' ? outcome.why?.trim() : undefined, over = outcome.kind === 'for_him' || (outcome.kind === 'moot' && (!!outcome.byHim || !!why));
    const ended = { ...(over ? itemOver(cur, kind, (r) => ({ ...wasAsked(r, at), ...(why ? { voidWhy: why } : {}) })) : cur), [kind]: { ...mark, done: true } } as OrgThread;
    // The line Walnut opened it with said it waits for his pick (its time is the card's own): it goes; one its node wrote since stays.
    if (ended.latest_at === cur.createdAt) { delete ended.latest; delete ended.latest_at; delete ended.latestSaid; delete ended.latestCut; }
    // His own act on it ends his Snooze, wherever the card stood: a line that said wip kept it asleep over an answer he had not read (2026-12-28).
    if (outcome.kind === 'his' || (outcome.kind === 'moot' && outcome.byHim)) delete ended.snoozed;
    return swap(outcome.kind === 'his' ? itemPicked(ended, kind, outcome, at, cardSays(cur)?.text) : ended);
  }
  // The experiment going off closes it, his watch and all: it opens again when it comes back.
  if (outcome.kind === 'off') {
    return swap({ ...cur, [kind]: { ...mark, off: true }, closed: { how: 'dropped', at, by: 'agent', why: 'Cards of this kind are switched off.', told: true } } as OrgThread);
  }
  const reply = clip(outcome.words, REPLY_MAX);
  const by: ThreadWriter = outcome.kind === 'his' || (outcome.kind === 'moot' && outcome.byHim) ? 'human' : 'agent';
  // Walnut wrote this summary from the item: no session's words, and nothing kept beside the ones before it (threads-model.ts setReply, which this file cannot import: a cycle).
  // The line under the title said it waits on him: it goes with the question.
  const { replyIs: _i, replyWhole: _w, replyEarlier: _e, replyKey: _k, latest: _line, latest_at: _l, latestSaid: _said, latestCut: _cut, reply_sid: _sid, reply_host: _h, last: _last, ...bare } = cur;
  const { snoozed: _s, ...rest } = bare;
  let ended = {
    ...(outcome.kind === 'for_him' ? bare : rest), state: 'answered', reply, reply_by: by, replyAt: at, updatedAt: at, by,
    // Ended: a later ask on this thread is the node's own, never this item's again.
    [kind]: { ...mark, done: true, ...(outcome.kind === 'moot' ? { moot: true as const } : {}) },
  } as OrgThread;
  // Found on the thread as it asked: ended, it asks nothing.
  // `reactedAt` ends what an older known mark says he read: each answer keeps that as a mark of its own.
  if (outcome.kind === 'his') { const { opener, messages, entriesRead } = itemPicked({ ...cur, messages: legacyReadMarks(cur) }, kind, outcome, at, outcome.words); ended = { ...ended, ...(opener ? { opener } : {}), messages, ...(entriesRead ? { entriesRead } : {}), reactedAt: at }; }
  // News for him, or he watches one nobody needs any more: it stays on his list, for him to close (a node's close of it is refused the same way, threads-model.ts checkHisWatch).
  if (outcome.kind === 'for_him' || (outcome.kind === 'moot' && cur.watched?.by === 'human' && by !== 'human')) return swap(ended);
  // The end of its item settles that item alone. Closed over a message he has not read, the card said Done and nobody showed him the answer again (2026-12-28).
  const told = outcome.kind === 'moot' ? itemTold(cur, kind, at, outcome.why?.trim()) : null;
  const left = told ? { ...ended, ...(told.opener ? { opener: told.opener } : {}), messages: told.messages, entriesRead: told.entriesRead } : ended;
  // So does a question of his with no answer: he is owed it, and a closed card owes nobody. The end of the item answers none of them, so the card is asked as it stood.
  if (holdsForHim(left as unknown as Status5Thread, Date.parse(at)) || unansweredOf(cur as unknown as Status5Thread).length) {
    // An end that is not his takes no Snooze of his off: he put off the rest of the card too.
    return swap(by !== 'human' && cur.snoozed ? { ...left, snoozed: cur.snoozed } : left);
  }
  // The closed card says how it ended, in the one field every close says it in (thread-node-close.ts).
  const why = closeWhyOf(outcome.words) || 'It needs no answer any more.';
  return swap({ ...ended, ...(outcome.kind === 'his' ? { closed: { how: 'acked', at, by, why, reacted: true, told: true } } : { closed: { how: 'dropped', at, by, why, told: true } }) } as OrgThread);
}
