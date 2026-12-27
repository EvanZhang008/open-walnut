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
import { wasAsked } from './thread-requests-replies.js';
import { itemOver, itemPicked, itemQuestion, itemPickMoved, withReplies, type ItemEnd } from './thread-picked.js';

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
 * it moved) is left as it is. Never two.
 */
export function openHeldThread(file: ThreadsFile, kind: HeldKind, id: string, fresh: () => OrgThread, at: string, by: ThreadWriter): { file: ThreadsFile; thread: OrgThread; changed: 'opened' | 'reopened' | null } {
  const cur = file.threads.find((t) => t.id === id);
  if (cur) {
    if (!heldAside(cur, kind)) return { file, thread: cur, changed: null };
    const { closed: _c, ...rest } = cur;
    const { off: _o, ...mark } = markOf(cur, kind)!;
    const next = { ...rest, state: 'needs', [kind]: mark, updatedAt: at, by } as OrgThread;
    return { file: { ...file, threads: file.threads.map((t) => (t.id === id ? next : t)) }, thread: next, changed: 'reopened' };
  }
  const thread = fresh();
  return { file: { ...file, threads: [...file.threads, thread] }, thread, changed: 'opened' };
}

type BoardAsks = Pick<ItemEnd, 'asks' | 'offers'>;

/** How the item ended, as its thread says it. */
export type HeldOutcome =
  /** He answered it himself: nothing new for him, so the thread closes as known. `pick`: the choice he pressed; none when he wrote back. `asks`, `offers`: what its Board asks there now (choice-thread-model.ts choiceAsks). */
  | { kind: 'his'; words: string; pick?: Picked } & BoardAsks
  /** Someone answered it for him (a lead, a VP, Main, another task): news for him, so it stays as answered. */
  | { kind: 'for_him'; words: string } & BoardAsks
  /** Nobody needs to answer it any more (settled, withdrawn, archived, gone): the thread closes as dropped. `why`: the asker's own reason; none when the item is only gone. */
  | { kind: 'moot'; words: string; byHim?: boolean; why?: string }
  /** The experiment went off: closed, and opened again when it comes back. */
  | { kind: 'off' };

const REPLY_MAX = 2000;

/** The summary is how the item ended in his own words (letter-threads.ts letterOutcome: quoted, long ones cut), and they are `text`. Pure. */
export function endedInHisWords(t: Pick<OrgThread, 'reply' | 'reply_by'>, text: string): boolean {
  const words = text.replace(/\s+/g, ' ').trim();
  return t.reply_by === 'human' && !!words && !!t.reply?.includes(words.length > 200 ? `\u201c${words.slice(0, 200)}` : `\u201c${words}\u201d`);
}

/**
 * The item no longer waits on him: its thread, while it still waits on him for it (holdsHeld),
 * says how it ended. A thread that left needs (his words on it made it working, its node moved it
 * on) is its own conversation now: only its item reads ended. Left live, a decision its node asked there
 * again drew the ended item, with no buttons to press (2026-12-24). Null when nothing changed.
 */
export function settleHeldThread(file: ThreadsFile, threadId: string, kind: HeldKind, outcome: HeldOutcome, at: string): { file: ThreadsFile; thread: OrgThread } | null {
  const cur = file.threads.find((t) => t.id === threadId);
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
    // Its question may wait on him still, left open by a plain reply of the node (undecided.ts): it ends with the item, whoever ended it.
    const q = itemQuestion(cur, kind);
    return swap(outcome.kind === 'his' ? itemPicked(ended, kind, outcome, at, cur.reply) : withReplies(ended, (r) => (r === q && r.undecided ? wasAsked(r, at) : r)));
  }
  let next: OrgThread;
  // He watches it: an item nobody needs any more leaves it open as answered, on his Watching list, for
  // him to close (a node's close of it is refused the same way, threads-model.ts checkHisWatch). The
  // experiment going off still closes it: it opens again, watch and all, when it comes back.
  const his = cur.watched?.by === 'human';
  if (outcome.kind === 'off') {
    next = { ...cur, [kind]: { ...mark, off: true }, closed: { how: 'dropped', at, by: 'agent', why: 'Cards of this kind are switched off.', told: true } } as OrgThread;
  } else {
    const reply = clip(outcome.words, REPLY_MAX);
    // The closed card says how it ended, in the one field every close says it in (thread-node-close.ts).
    const why = closeWhyOf(outcome.words) || 'It needs no answer any more.';
    const by: ThreadWriter = outcome.kind === 'his' || (outcome.kind === 'moot' && outcome.byHim) ? 'human' : 'agent';
    // Walnut wrote this summary from the item: no session's words, and nothing kept beside the ones before it (threads-model.ts setReply, which this file cannot import: a cycle).
    // The line under the title said it waits on him: it goes with the question.
    const { replyIs: _i, replyWhole: _w, replyEarlier: _e, replyKey: _k, latest: _line, latest_at: _l, latestSaid: _said, latestCut: _cut, reply_sid: _sid, reply_host: _h, ...bare } = cur;
    const { snoozed: _s, ...rest } = bare;
    next = {
      ...(outcome.kind === 'for_him' ? bare : rest), state: 'answered', reply, reply_by: by, replyAt: at, updatedAt: at, by,
      // Ended: a later ask on this thread is the node's own, never this item's again.
      [kind]: { ...mark, done: true, ...(outcome.kind === 'moot' ? { moot: true as const } : {}) },
      ...(outcome.kind === 'his' ? { closed: { how: 'acked' as const, at, by, why, reacted: true, told: true }, reactedAt: at } : {}),
      ...(outcome.kind === 'moot' && (!his || by === 'human') ? { closed: { how: 'dropped' as const, at, by, why, told: true } } : {}),
    } as OrgThread;
  }
  // Found on the thread as it asked: ended, it asks nothing.
  if (outcome.kind === 'his') { const { opener, messages } = itemPicked(cur, kind, outcome, at, outcome.words); next = { ...next, ...(opener ? { opener } : {}), messages }; }
  return swap(next);
}
