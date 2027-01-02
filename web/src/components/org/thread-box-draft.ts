/**
 * Where a thread card's reply words wait until sent: ONE key per card (the one field is the card's,
 * never a box's), whatever boxes it holds, so the user's words never split over two keys when
 * a newer box comes. A decision has its own field, in its own box, under a key that names its question (decisionDraftKey, or
 * its ask's, letter's or Board choice's): the same one on every surface, and never another question's (else words for
 * one question could go out as the answer to the next). Words of a question the thread asks no more stay under their key, and
 * goneWords finds them: they are drawn with that said, and go as a reply (thread-box-reply.tsx WordsAtEnd).
 *
 * Earlier versions kept a box's own field per box (boxDraftKey), and a decision's words under the card's key. Words he left
 * there are not lost: the card's field gathers a box's once, before its composer first reads it, when its own key holds none
 * (gatherCardDraft), and the decision's field takes back its own (wordsBackFrom).
 */
import { clearDraft, draftHash, draftHolds, moveDraft, draftKey, draftKeysWith, onDraftKeys, readDraft, readDraftJson, shownDraft, writeDraft, writeDraftJson } from '@/utils/drafts';
import { NOT_SENT } from './not-sent';
import { asksOf, begunOn, moveBegun, noteAsks } from './words-begun';
import { decisionOf, lockOf, parsedLock, sameLock, type OpenDecision } from './card-field-target';
import { askedAs } from './kept-question';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import type { CardBoxes } from './thread-card-boxes-model';
import type { OrgThread } from '@/api/org-threads';

/** The card's one reply field (thread-card-field.tsx CardField, thread-card-answer.tsx FollowUp). */
export const cardDraftKey = (threadId: string): string => draftKey('thread-follow', threadId);

/** What the card's field's words were begun for (card-field-target.ts FieldLock), beside its draft. */
export const cardTargetKey = (threadId: string): string => draftKey('thread-follow', threadId, 'to');

/** Where a box's own reply waits until sent: never the key of an older version's box field, which the card's field gathers. */
export const boxReplyDraftKey = (threadId: string, key: string): string => draftKey('thread-follow', threadId, 'reply', key);

/** Whether his words, not sent yet, wait in the card: in its reply field (or its decision's own), or in the Reply of one of its boxes (`boxKeys`, and what he wrote on a message of it elsewhere: messageOf). */
export const typedInCard = (t: DraftCard, boxKeys: readonly string[] = []): boolean =>
  !!shownDraft(cardDraftKey(t.id)) || decisionDrafts(t.id).some((d) => draftHolds(d.draft)) || boxKeys.some((k) => draftHolds(boxReplyDraftKey(t.id, k)))
  || wroteAll().some((d) => d.thread === t.id && (d.to === DECISION || boxKeys.some((k) => messageIn(k) === d.to)) && draftHolds(d.key))
  || wroteAll().some((d) => d.thread !== t.id && (messageOf(t, d) || broughtTo(t, d.key)) && draftHolds(d.key));

/**
 * The Reply of one answer in the box `key`: by the message it answers and the answer's own id, which the box's Reply finds as words on
 * that message (draftIn). One with no id goes by its time, as in earlier versions: two of one moment then have one Reply between them.
 */
export const answerDraftKey = (threadId: string, { key, at }: AnswerPiece, reply: AnswerId): string => boxReplyDraftKey(threadId, `${messageIn(key)}:${reply?.id ?? at}`);
type AnswerPiece = { key: string; at: string }; type AnswerId = { id: string } | undefined;
/** Words he began on that answer under its time, into its own key; the first of two of one moment has them. */
export const takeAnswerDraft = (threadId: string, piece: AnswerPiece, reply: AnswerId): void => { if (reply) moveReply(answerDraftKey(threadId, piece, undefined), answerDraftKey(threadId, piece, reply)); };

/** A box's own field of an earlier version: the thread and the box's stable key (read only to gather it). */
export const boxDraftKey = (threadId: string, key: string): string => draftKey('thread-follow', threadId, 'box', key);

/** The own field of a thread's decision (thread-card-answer.tsx DecisionChoices), by the question it asks: an ask, a letter or a Board choice by its id, the thread's own by its words (put otherwise, it is another). */
export const decisionDraftKey = (threadId: string, { id, ask }: OpenDecision): string => draftKey('thread-follow', threadId, 'decision', draftHash(id === 'own' ? `${id}\n${ask}` : id));
/** The field of a task's ask, wherever that is answered (OrgInlineAnswer.tsx). */
export const askReplyDraftKey = (sessionId: string | null | undefined, askId: string): string => draftKey('ask-reply', String(sessionId), askId);
/** `key` is the field of the ask `askId`, in whichever session it is asked. */
export const repliesToAsk = (key: string, askId: string): boolean => key.startsWith(draftKey('ask-reply', '')) && key.endsWith(`:${askId}`);

/** Beside a decision's key: the key his words for it are under, where its field has one of its own kind (an ask's, a letter's, a Board choice's). */
const AT = ':at';
/** Every question of the thread he has written words for: its own key, and the draft they are in. */
function decisionDrafts(threadId: string): Array<{ key: string; draft: string }> {
  const of = draftKey('thread-follow', threadId, 'decision');
  return draftKeysWith(FOLLOW).filter((k) => (k === of || k.startsWith(`${of}:`)) && !['seen', 'asks', NOT_SENT].some((x) => k.endsWith(`:${x}`))).flatMap((k) => {
    if (!k.endsWith(AT)) return [{ key: k, draft: k }];
    const draft = readDraftJson<unknown>(k);
    return typeof draft === 'string' ? [{ key: k.slice(0, -AT.length), draft }] : [];
  });
}
/**
 * The questions of `t` still open whose own field holds words he has not sent, by their reply ids, each by the key its own field keeps them
 * under (KeptAnswer.tsx, thread-card-answer.tsx). Words he sends beside them answer none of them: he is still writing that answer.
 */
export const heldAsks = (t: OrgThread): string[] => t.messages.flatMap((m) => ((m as { replies?: ThreadReply[] }).replies ?? []).flatMap((r) =>
  r.kind === 'ask' && !r.acted && r.id && draftHolds(decisionDraftKey(t.id, decisionOf(askedAs(t, r, m.id)))) ? [r.id] : []));
/** He wrote words for a question of this thread, whether it is asked now or not. */
export const wroteAnswer = (threadId: string): boolean => decisionDrafts(threadId).length > 0;
/** The drafts that hold words he wrote for a question the thread does not ask now (`asked`: all it does). One an older version kept with no question named is none it asks. */
export const goneWords = (threadId: string, asked: readonly OpenDecision[]): string[] => { const open = askedDrafts(threadId, asked); return [...new Set(decisionDrafts(threadId).map((d) => d.draft))].filter((d) => !open.has(d) && draftHolds(d)); };
/**
 * The drafts his words for the questions `asked` are in. A question is the same one by its id, whoever asks it: its task's report, or the
 * thread itself once the report asks another beside it, where its field has another key (words-begun.ts asksOf).
 */
export const askedDrafts = (threadId: string, asked: readonly OpenDecision[]): ReadonlySet<string> => {
  const keys = new Set(asked.map((a) => decisionDraftKey(threadId, a))), ids = new Set(asked.flatMap((a) => a.askId ?? (a.id.startsWith('ask:') ? a.id.slice(4) : [])));
  const held = new Set([...ids].map((id) => decisionDraftKey(threadId, { id: `ask:${id}`, ask: '', question: '' })));
  return new Set([...keys, ...decisionDrafts(threadId).filter((d) => keys.has(d.key) || held.has(d.key) || ids.has(asksOf(d.draft) ?? '')).map((d) => d.draft)]);
};
/**
 * Of those, the drafts no field shows: a question has one field on a card, and where that one holds words, any other draft of the question
 * stands nowhere (two cards of it were drawn, each with a key of its own, and he wrote in both). The card's end draws them (WordsAtEnd).
 */
export const strayWords = (threadId: string, asked: readonly OpenDecision[]): string[] => asked.flatMap((a) => {
  const all = [...askedDrafts(threadId, [a])].filter(draftHolds), own = decisionDraftKey(threadId, a), shows = a.id === 'own' ? own : all.find((d) => !d.startsWith(FOLLOW)) ?? own;
  return all.includes(shows) ? all.filter((d) => d !== shows) : [];
});
/** A box on this page shows `draft`, with something of his in it: it is not taken from under him. */
const onPage = (draft: string): boolean => typeof document !== 'undefined' && [...document.querySelectorAll<HTMLTextAreaElement>('textarea[data-draft-key]')].some((f) => f.dataset.draftKey === draft);
/** The field `draft` of the question `asked`, of a kind with a key of its own: said beside the question while it holds words, so they are found once the thread asks it no more. `named`: with the question itself, for a place that says it then (begunFor). */
export function keepAsked(threadId: string, asked: OpenDecision, draft: string, named = false): void {
  const key = decisionDraftKey(threadId, asked), at = `${key}${AT}`, had = readDraftJson<unknown>(at);
  if (draft === key) return;
  const holds = draftHolds(draft);
  if (named) {
    // Two places may keep one draft, each with its own wording of the question, or two fields of one question: what stands first stays, or
    // each would write over the other, told of it every time, without end.
    const on = begunKey(draft), was = parsedLock(readDraftJson<unknown>(on));
    if (holds && !was) writeDraftJson(on, lockOf(asked)); else if (!holds && was) clearDraft(on);
    if (holds && typeof had === 'string' && draftHolds(had)) return;
  }
  if (!holds) { if (had === draft) clearDraft(at); } else if (had !== draft) writeDraftJson(at, draft);
}

/** The question the words of `draft` were begun for, where that is kept beside them. */
export function begunFor(draft: string): OpenDecision | undefined { const lock = parsedLock(readDraftJson<unknown>(begunKey(draft))); return lock?.to === 'decision' ? { id: lock.id, ask: lock.ask, question: lock.question } : undefined; }
/** The field his words for the question `asked` are in now, when they are. */
export const draftOfAsked = (threadId: string, asked: OpenDecision): string | undefined => { const key = decisionDraftKey(threadId, asked); return decisionDrafts(threadId).find((d) => d.key === key && draftHolds(d.draft))?.draft; };

/** A chat thread card's Reply field (sessions/chat-card-reply.tsx): the thread, and the reply row the card is of. */
export const chatCardDraftKey = (threadId: string, rowAt: string): string => draftKey('thread-follow', threadId, 'chat', rowAt);

/**
 * Words left under an earlier version's key of a box of this card (in `boxKeys` order), moved into the card's key when
 * that one holds none: the first that holds words, written there through the draft door and gone from where it was, so
 * they show once. The others stay where they are (never two drafts joined into one text he did not write). Words of a send
 * still on its way are no draft (shownDraft). Idempotent. A box's words were a follow-up of that box, never a decision's
 * answer, so with them goes that they are a reply (cardTargetKey).
 */
export function gatherCardDraft(threadId: string, boxKeys: readonly string[]): void {
  const into = cardDraftKey(threadId);
  if (readDraft(into)) return;
  for (const from of boxKeys.map((k) => boxDraftKey(threadId, k))) {
    const words = shownDraft(from);
    if (!words) continue;
    writeDraftJson(cardTargetKey(threadId), lockOf(null));
    writeDraft(into, words);
    clearDraft(from);
    return;
  }
}

/** Beside a decision's Reply of an earlier version, and beside the field of a task's ask (keepAsked `named`): what its words were begun for. */
const begunKey = (draft: string): string => `${draft}:for`;

/**
 * Words he began for `decision` elsewhere on its card, into the decision's own field `into`, when that holds none: from the
 * card's end, or from the Reply the decision's box had (`box`: that box's key). Never words he began for something else.
 */
export function wordsBackFrom(threadId: string, decision: OpenDecision, into: string, box?: string): void {
  const reply = box === undefined ? null : boxReplyDraftKey(threadId, box), own = decisionDraftKey(threadId, decision);
  // Begun in the question's own key, where this place answers it in a field of its kind's.
  if (own !== into && draftHolds(own) && !draftHolds(into)) moveWords(own, into);
  // Or in the field it had while another asked it: the same question by its id. Never one still drawn: he may be writing in it.
  for (const from of askedDrafts(threadId, [decision])) if (from !== into && draftHolds(from) && !draftHolds(into) && !onPage(from)) moveWords(from, into);
  for (const [from, to] of [[cardDraftKey(threadId), cardTargetKey(threadId)], ...(reply ? [[reply, begunKey(reply)]] : [])] as Array<[string, string]>) {
    if (draftHolds(into)) return;
    if (draftHolds(from) && sameLock(parsedLock(readDraftJson<unknown>(to)), lockOf(decision))) moveWords(from, into, to);
  }
}

/** The draft whole, its pictures too; with no room for it there, or on its way to the agent, it stays where it is with all that is kept beside it. */
function moveWords(from: string, into: string, beside?: string): void {
  moveBegun(from, into);
  if (!moveDraft(from, into)) { moveBegun(into, from); return; }
  if (beside) clearDraft(beside);
}

/** Words an earlier version kept in the Reply `from`, into `into` when that holds none. */
export function moveReply(from: string, into: string): void { if (draftHolds(from) && !draftHolds(into)) moveWords(from, into, begunKey(from)); }

/** All he began under `from`, its pictures too, into `into`, with what it was begun on; false: it stays where it is (drafts.ts moveDraft). */
export function moveBegunDraft(from: string, into: string): boolean { if (!moveDraft(from, into)) return false; moveBegun(from, into); clearDraft(begunKey(from)); return true; }

/** The keys of every box a card holds, its decision's among them: where a Reply of it may keep his words (typedInCard). Pure. */
export const boxKeysOf = (boxes: Pick<CardBoxes, 'decision' | 'open' | 'earlier'> | null): readonly string[] =>
  (boxes ? [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier].map((b) => b.key) : []);

const FOLLOW = draftKey('thread-follow', '');
/** The key of a decision's box (ack-stay.ts DECISION_BOX), and what the key of its Reply starts with (thread-decided.ts replyKeyOf). */
const DECISION = 'decision';

/** A draft of a card's field or Reply: the thread he wrote it on, and the message (or the card's own words) it is a Reply to. */
interface Wrote { key: string; thread: string; to?: string }
/** The records kept beside a Reply's draft: what it was begun for, the question it names, what he had before him, that it did not go. */
const BESIDE: ReadonlySet<string> = new Set(['for', 'seen', 'asks', 'at', NOT_SENT]);
/** The message a box's key starts with. */
const messageIn = (key: string | undefined): string | undefined => key?.split(':')[0];
const parsed = new WeakMap<readonly string[], Wrote[]>();
/** Every draft of a thread's: its field's, a decision's own, and each Reply's. The records kept beside one, and a chat card's own, are none. */
function wroteAll(): Wrote[] {
  const keys = draftKeysWith(FOLLOW);
  if (!parsed.has(keys)) parsed.set(keys, keys.flatMap((key) => {
    const [thread = '', place, to, ...more] = key.slice(FOLLOW.length).split(':');
    // A box of one older reply is named by its message and that reply's time, colons and all (request-unread-in-view.ts).
    const decision = place === 'decision', beside = BESIDE.has((decision ? [to, ...more] : more).at(-1) ?? '') || (place !== 'reply' && !decision && !!to);
    return beside || (place && !decision && !(place === 'reply' && to)) ? [] : [{ key, thread, ...(to && !decision ? { to } : {}) }];
  }));
  return parsed.get(keys)!;
}

/**
 * THE ONE RULE of where words the user has not sent are drawn: they belong to what he was writing on, and
 * stay under the key they were begun with; the card that holds it now draws them. So a merge moves no words, his
 * Undo of it gives none back, and a window with his caret in them loses none. This is the message of `t` the
 * draft belongs to, or null when none is: the message he replied to, wherever it is now; for words on a whole
 * thread the AI merged into this one (`was`), the message he had before him as he began, else that thread's
 * newest. With none of his there (a thread its agent opened), or the one he began on gone to another thread, no
 * other message stands in for it: they are drawn at the card's end (endsIn). Pure but for what he had before
 * him (words-begun.ts), kept beside the draft.
 */
function messageOf(t: DraftCard, d: Wrote): string | null {
  const here = (id: string | undefined) => (id && t.messages.some((m) => m.id === id) ? id : null);
  if (here(d.to)) return d.to!;
  if (d.thread === t.id || !t.was?.includes(d.thread)) return null;
  const began = messageIn(begunOn(d.key)) ?? d.to;
  // `opener`, `description`: the agent's own post there, which is no message.
  return began && /^tm-/.test(began) ? here(began) : t.messages.filter((m) => m.mergedFrom === d.thread).at(-1)?.id ?? null;
}
type DraftCard = Pick<OrgThread, 'id' | 'messages' | 'was'>;
type DraftBox = { key: string; messages: ReadonlyArray<{ id: string }> };

/** The message of `t` the words under `key` go to, and its box among `run`; none when they are not there. */
export function draftIn<B extends DraftBox>(t: DraftCard, run: readonly B[], key: string): { m: string; box: B } | null {
  const d = wroteAll().find((x) => x.key === key), m = d ? messageOf(t, d) : null;
  if (m) { const box = run.find((b) => b.messages.some((x) => x.id === m)); return box ? { m, box } : null; }
  // One he began on an answer of the agent's own post (answerDraftKey): that box is no message of his.
  const post = d?.to && d.thread === t.id && d.to !== DECISION && !d.to.startsWith('tm-') && key !== boxReplyDraftKey(t.id, d.to) ? run.find((b) => messageIn(b.key) === d.to) : undefined;
  return post ? { m: post.key, box: post } : null;
}

/** The drafts the Reply under `run` (a box, or the boxes of one Request) draws, his own key's first: each holds words or a picture. */
export function repliesIn(t: DraftCard, run: readonly DraftBox[]): string[] {
  const own = run.map((b) => boxReplyDraftKey(t.id, b.key)).reverse();
  return [...own, ...wroteAll().map((d) => d.key).filter((k) => !own.includes(k) && k !== cardDraftKey(t.id) && draftIn(t, run, k))].filter(draftHolds);
}

/** Whether the words under `key` were begun on a thread the AI merged into `t`. */
export const broughtTo = (t: DraftCard, key: string): boolean => !!t.was?.includes(key.slice(FOLLOW.length).split(':')[0]!);

/** The Replies of decisions drawn now, by their draft keys, each by how many places. */
const standing = new Map<string, number>(), standingListeners = new Set<() => void>();
/** A decision whose Reply keeps its words under `key` is drawn, till the call of what this gives. */
export function replyStands(key: string): () => void {
  const count = (by: number) => { const n = (standing.get(key) ?? 0) + by; if (n) standing.set(key, n); else standing.delete(key); for (const cb of [...standingListeners]) cb(); };
  count(1);
  return () => count(-1);
}
export const isStanding = (key: string): boolean => standing.has(key);
/** `cb` as words he wrote come or go, or the decision they are under does. */
export function onLeftWords(cb: () => void): () => void { const off = onDraftKeys(cb); standingListeners.add(cb); return () => { off(); standingListeners.delete(cb); }; }
/** Words he left in the Reply of a decision that no card draws now (drawn anew, or cleared): the card's end draws them. Those of an earlier version, kept by the box's place (`decision:decided`), too. */
export const leftReplies = (threadId: string): string[] =>
  wroteAll().filter((d) => d.thread === threadId && d.to === DECISION && d.key !== boxReplyDraftKey(threadId, DECISION) && !isStanding(d.key) && draftHolds(d.key)).map((d) => d.key);

/** The drafts of threads merged into `t` that no box of it draws (`boxes`: all it has): the card's end draws them, so none is kept and never seen. */
export const endsIn = (t: DraftCard, boxes: readonly DraftBox[]): string[] =>
  wroteAll().filter((d) => d.thread !== t.id && broughtTo(t, d.key) && !draftIn(t, boxes, d.key) && draftHolds(d.key)).map((d) => d.key);

/** The drafts of words he began on the thread and did not send, each by its key, without the notes kept beside them. */
export const unsentOn = (threadId: string): string[] => [...new Set([...draftKeysWith(FOLLOW), ...decisionDrafts(threadId).map((d) => d.draft).filter((k) => !k.startsWith(FOLLOW) && draftHolds(k))])]
  .filter((k) => !k.startsWith(FOLLOW) || ((k === cardDraftKey(threadId) || k.startsWith(`${cardDraftKey(threadId)}:`)) && !BESIDE.has(k.slice(k.lastIndexOf(':') + 1)) && k !== cardTargetKey(threadId) && !k.startsWith(`${cardDraftKey(threadId)}:chat:`) && draftHolds(k)));
/** Those words brought in sight, whatever became of the question they were for: what waits in the Reply of one of its boxes (`boxes`) stands there; the rest goes into the Reply of the box `box` (none: the card's own field). */
export function unsentInto(threadId: string, boxes: readonly string[], box: string | undefined): void {
  const into = box ? boxReplyDraftKey(threadId, box) : cardDraftKey(threadId), stands = new Set(boxes.map((k) => boxReplyDraftKey(threadId, k)).concat(into));
  for (const k of unsentOn(threadId)) if (!stands.has(k)) {
    // They still name their question there, unless words of his for another one stand in that field: joined, they name none.
    const his = asksOf(k), asks = !draftHolds(into) || asksOf(into) === his ? his : undefined;
    if (moveDraft(k, into)) { noteAsks(k, undefined); noteAsks(into, asks); }
  }
}
