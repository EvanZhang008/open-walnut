/**
 * What the cards of the new Threads screen share (request-view-cards.tsx, request-view-decision.tsx):
 * the controls they write through, the greyed look and its label, and the one way his words go from
 * a card (to that card's request, so the server reads that card and files the new round under it).
 */
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import { threadAnswerSource } from './thread-text-source';
import type { OnFollowUp } from './thread-follow-up-send';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { StayLabel } from './stay-label';
import { STAY_GREYED } from '@/utils/stay-live';
import { ACK_WORD, SNOOZED_WORD } from './stay-words';
import { ackSeenOf, namesOf, pagePressOf, patchBoxes, type LegacyEntry, type ReplyCard, type RequestEntry } from './request-view-model';
import type { FiledRecord, RequestStay, StayRecord } from './useRequestStay';
import type { StayClear } from './ack-stay-release';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { BRANCH_OUT } from '../../../../src/core/org/box-ref';
import type { ParentLine } from '@open-walnut/thread-groups';
import type { TreeNav } from './request-view-tree';
import { shownName } from './request-view-tree-model';

/**
 * What a card's controls need: the node's thread store and its send, each written through the one way
 * a card's control writes (useLeaveCard.ts), and the page's stay that greys the card in place.
 */
export interface RequestActs {
  state: OrgThreadsState;
  onFollowUp: OnFollowUp;
  /** Whether the node has a chat to send to yet. */
  canSend: boolean;
  /** The node the page is of: where its folds are kept (view-memory.ts usePageViewOf). */
  node: string;
  /** The session its chat runs in, for "Show in chat" on his words (thread-chat-jump.ts), or none. */
  chatSid: string | null;
  /** The entries the server's card holds now (what an Acknowledge may name), or undefined with threads_reply_is_card off. */
  entries: (t: OrgThread) => readonly LegacyEntry[] | undefined;
  /** His Clear all of the page's greyed cards (threads_ack_clear: the stay ends now, as at its end); none with nothing greyed or the switch off. */
  clear: StayClear | null;
  /** He acted on these replies of this request: greyed now (useRequestStay.ts); the undo takes it off. */
  press: (e: RequestEntry, names: readonly string[], word: string) => () => void;
  /** His Undo of the press that greyed these replies (an Acknowledge, his Snooze), by the record the page kept of it (useRequestStay.ts `file`); none otherwise. */
  undoOf: (e: RequestEntry, names: readonly string[]) => (() => void) | undefined;
  /** The server answered his press on these replies: what its Undo takes back. */
  filed: (e: RequestEntry, names: readonly string[], record: StayRecord | undefined) => void;
  /** Open the thread page of `threadId`, at request `no` when given (a "#57" link; on that page already, brings it into view). */
  open: (threadId: string, no?: number) => void;
  /** Before a press greys the card `name` of request `key`: the focus goes on to the next key he can press (ack-stay-focus.ts focusOnwardFrom). */
  focusOn: (key: string, name: string) => void;
  /** A "started from" link asked to see reply `name` of request `no` (its folds open, it takes the focus); `at` tells one ask from the next. */
  reveal: Reveal | null;
  /** Sub-threads (threads_layers on: request-view-tree.tsx); null with that switch off: no parent line, no Branch out. */
  tree: RequestTreeActs | null;
}

/** A reply a link asked to see: thread, request number, reply name. */
export interface Reveal { threadId: string; no: number; name: string; at: number }

/** What the cards read and do of sub-threads (request-view-tree-model.ts). */
export interface RequestTreeActs {
  /** Each thread's parent here, by thread id (parentsHere). */
  parents: ReadonlyMap<string, ParentLine>;
  /** The threads under `threadId` here, oldest first. */
  branches: (threadId: string) => OrgThread[];
  nav: TreeNav;
  /** The thread is a sub-thread here: it offers no Branch out (one level is stored). */
  isBranch: (threadId: string) => boolean;
  /**
   * The parent Walnut put this sub-thread under, when it is not drawn (threads_layers_auto off): the
   * page says why it stands alone with no Branch out. Undefined for every other thread.
   */
  placedHidden: (threadId: string) => ParentLine | undefined;
  /**
   * His Branch out of request `e`: the request, its follow-ups with it, becomes a sub-thread, whose
   * page opens. False when the server refused it (said on the thread); the words why when it was not
   * sent at all (the server cannot make a sub-thread now: utils/server-sends.ts branchOutRefusal).
   */
  branchOut: (e: RequestEntry) => Promise<boolean | string>;
  /** What the node holds now, for a Branch out from one card to find what it made (request-view-tree-model.ts branchResult). */
  threads: () => readonly OrgThread[];
}

export interface CardProps { e: RequestEntry; now: number; stay: RequestStay; acts: RequestActs }

/** His press, greyed at once (`undo` takes the grey off): the write, and the grey off again when it did not go. */
export async function pressed(undo: () => void, write: Promise<boolean>): Promise<boolean> {
  const ok = await write.catch(() => false);
  if (!ok) undo();
  return ok;
}

/**
 * One press: greyed at once with its Undo (the promise of its record, useRequestStay.ts `waiting`), the
 * write, and once the server answered, the record its Undo takes back kept with the grey (`recordOf`;
 * none when it did not go, and the grey comes off). Resolves whether it went.
 */
function pressWithUndo(acts: RequestActs, e: RequestEntry, names: readonly string[], word: string, write: Promise<boolean>, recordOf: () => FiledRecord | undefined): Promise<boolean> {
  let answer!: (r: FiledRecord | undefined) => void;
  const waiting = new Promise<FiledRecord | undefined>((resolve) => { answer = resolve; });
  const ungrey = acts.press(e, names, word);
  acts.filed(e, names, { waiting });
  return pressed(ungrey, write.then((ok) => {
    const rec = ok ? recordOf() : undefined;
    answer(rec);
    acts.filed(e, names, rec);
    return ok;
  }, (err: unknown) => { answer(undefined); throw err; }));
}

/**
 * His Acknowledge of these replies, written through the card's one way (useLeaveCard.ts); its Undo is
 * there from the press (pressWithUndo) and takes back the server's record of this press, or the
 * page's own of one it read nothing of (pagePressOf).
 */
export function ackPress(acts: RequestActs, leave: CardLeave, e: RequestEntry, names: readonly string[], patch: OrgThreadPatch): Promise<boolean> {
  const before = new Set((e.t.ackUndo ?? []).map((r) => r.at));
  let saved: OrgThread | undefined;
  return pressWithUndo(acts, e, names, ACK_WORD, leave.patch(patch, undefined, (t) => { saved = t; }), () => pagePressOf(before, saved, patchBoxes(patch), Date.now()));
}

/**
 * His Snooze from a card (`write`, ThreadTools' own): the card greys "Snoozed" in place and the thread
 * keeps its place till the stay ends; its Undo unsnoozes it through the same card path.
 */
export function snoozePress(acts: RequestActs, leave: CardLeave, e: RequestEntry, names: readonly string[], write: () => Promise<boolean>): void {
  void pressWithUndo(acts, e, names, SNOOZED_WORD, write(), () => ({ snooze: true, take: () => leave.patch({ snooze: '' }) }));
}

/**
 * The box his words from card `c` name (thread-follow-up-send.ts ThreadBox `re`): his last message of
 * the request, or the first post for a request the node opened: the request the server files his
 * words under (thread-requests-write.ts boxReplies).
 */
export function replyRe(e: RequestEntry): string | null {
  const mine = e.r.messageIds;
  if (mine.length) return mine[mine.length - 1]!;
  return e.t.opener ? 'opener' : null;
}

/**
 * His words sent from a card. From one card (`c`): to that card's request (its box, `re`) naming the
 * card's replies (`replies`), so the server files them under that request whatever threads_box_input
 * says and reads those replies alone (thread-requests-write.ts boxReplies): a Reply on A1 never
 * leaves A1 unread, never reads A2, and his words on one request never move another. A request of a
 * thread from before the numbers is read as its Acknowledge reads it (useLeaveCard.ts boxWords).
 * His Follow up on a request (`follow`, no card): to that request's box, naming FOLLOW_ONLY, so the
 * server keeps the box whatever threads_box_input says and reads nothing with it: his words are a
 * new request that says "Follow-up to #n", and no reply or decision of #n is read or answered.
 * Else as every card sends them (useLeaveCard.ts words).
 */
export function sendTo(acts: RequestActs, leave: CardLeave, e: RequestEntry, c: ReplyCard | null, text: string, images?: ImageAttachment[], follow = false, branch?: (messageId: string) => void): Promise<boolean> {
  const re = c || (follow && e.r.no !== undefined) ? replyRe(e) : null;
  const go = acts.onFollowUp;
  // His Branch out from card `c`: its Reply's box, naming BRANCH_OUT too (a mark, no reply's place:
  // core/org/box-ref.ts), so the server makes his words a sub-thread (core/org/thread-branch-out.ts).
  // The reply the card shows comes first: the sub-thread records it as where it started (thread-branch-out.ts branchFromOf).
  // `branch` hears the send's id, which his filed words keep (their `key`): the card finds what THIS send made by it.
  const replies = c ? (e.r.no !== undefined ? (branch ? [BRANCH_OUT, shownName(c), ...namesOf(c).filter((n) => n !== shownName(c))] : namesOf(c)) : []) : re ? [FOLLOW_ONLY] : [];
  const send = () => (!go ? Promise.resolve(false) : re ? go(e.t.id, text, images, { re, ...(replies.length ? { replies: [...replies] } : {}) }, branch) : go(e.t.id, text, images));
  if (!c || !re) return leave.words(c ? 'reply' : 'follow-up', text, send);
  const seen = c.kind === 'decision' || e.r.no !== undefined ? null : ackSeenOf(e, c, acts.entries(e.t));
  return leave.boxWords({ re, seen }, text, send);
}

/**
 * The reply name a Follow up on a request names: round A's reply 0, which no reply ever holds (replies
 * count from 1). The box is kept as every named box is and reads nothing (core/org/thread-capture.ts boxFields).
 */
export const FOLLOW_ONLY = 'A0';

/** A decision still waiting on him, as its card's by-line says it. */
export const OPEN_DECISION = 'Needs your choice';
export const KIND_LABEL: Record<ThreadReply['kind'], string> = { working: 'Working', update: 'Update', answer: 'Answer', ask: OPEN_DECISION };

/** A card's attributes: its name and kind, and while it stays after his press, the greyed look every greyed box takes (thread-ack-stay.css). */
export function cardData(c: ReplyCard, word: string | undefined, until: number | null): Record<`data-${string}`, string | undefined> {
  return { 'data-name': c.name, 'data-kind': c.kind, ...(word ? { 'data-ack-stay': '', ...STAY_GREYED, ...(until ? { 'data-ack-until': String(until) } : {}) } : {}) };
}

/** What a greyed card says where its keys were, with its Undo when the press can be taken back: the one label of a greyed card (stay-label.tsx StayLabel). */
export const Stayed = ({ word, undo, clear }: { word: string | undefined; undo?: () => void; clear: StayClear | null }) => <StayLabel on={!!word} scope=".org-request-card" place="start" clear={clear} {...(word ? { word } : {})} {...(undo ? { undo } : {})} />;

export function sourceOf(r: ThreadReply) {
  return threadAnswerSource({ text: r.text, at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) });
}
