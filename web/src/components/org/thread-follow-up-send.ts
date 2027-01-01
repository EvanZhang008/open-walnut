/**
 * The one way a thread card's Follow up reaches the node's session: his words, filed under the
 * thread (`threadId`), and the box of the card he typed them in when he typed in one (`box`,
 * threads_box_input: the server reads that box alone, src/core/org/thread-box-follow-up.ts). Every
 * surface that draws thread cards (the Threads pane, Threads only, the card above a chat, a node's
 * rail, a task's ask card) sends through here (tests/web/thread-box-input-guard.test.ts), so none
 * of them can drop the box.
 */
import type { ImageAttachment } from '@/api/chat';
import { uploadedImageName } from '@/api/image-upload';
import { replyOnOrgThread } from '@/api/org-threads';
import type { SessionSendOptions } from '@/hooks/useSessionSend';
import { log } from '@/utils/log';
import { SERVER_UPDATING, serverSaid, THREAD_BOX_BELOW_CAP, THREAD_BOX_CAP } from '@/utils/server-sends';
import { asksElseNow, type PressRef } from '../../../../src/core/org/box-ref';
import type { AckSeen } from './thread-left';
import { randomId } from '@/utils/random-id';

/**
 * The box a Follow up was typed in: its ack id, and the time its Acknowledge drew (none: it drew
 * none). `replies`: a Reply from one card of the retired request view names the replies it answers
 * (["A1"], or a fold's names): filed under their request, those alone read (core/org/box-ref.ts BoxRef.replies).
 */
export interface ThreadBox { re: string; at?: string; replies?: string[]; /** The one reply he pressed Reply on, by its id. */ reply?: string; /** How far the card went for him (box-ref.ts BoxRef.drewTo). */ drewTo?: string }

/**
 * Send a message filed under a thread (from one of its boxes: `box`); null when the node has no chat
 * yet. `onAnswer`: the send's id as the server answered it (its filed message's `key`). `seen`: his
 * choice or reply on a card waiting on his decision names every entry the card's boxes drew at his
 * press (the AckSeen list "Acknowledge all" would send then); the server reads them with his answer,
 * in the same write (src/core/org/choice-reads-seen.ts). A server that does not know it reads as before.
 * `press`: the question his press or his words answer and the option he pressed, as the card drew them: another may have taken
 * its place by then, and the server credits the one he saw (src/core/org/pressed-question.ts).
 */
export type OnFollowUp = ((threadId: string, text: string, images?: ImageAttachment[], box?: ThreadBox, onAnswer?: (messageId: string) => void, seen?: readonly AckSeen[], press?: PressRef) => Promise<boolean>) | null;

type Send = (sessionId: string, message: string, images?: ImageAttachment[], opts?: SessionSendOptions) => Promise<boolean>;

/**
 * A send refused for a reason the page knows, said on the box's "Not sent" line (thread-card-answer.tsx
 * FollowUp): the server does not take a box yet, or a host on the way is still updating (the
 * companion's 409 host_updating, its words as it wrote them). His words stay in the box.
 */
export class FollowUpRefused extends Error {}

/** A refusal whose words say why, as the server writes them ("Not sent: ..."). */
export const SAYS_WHY = /^Not sent: /;

/**
 * A card's Follow up into `sessionId`, through the composer's own send (useSessionSend). One from a
 * box goes only to a server that says it takes a box (utils/server-sends.ts): a server without it
 * would read the whole card. Then nothing is sent and the send throws FollowUpRefused with why.
 */
export function threadFollowUp(send: Send, sessionId: string): NonNullable<OnFollowUp> {
  return async (threadId, text, images, box, onAnswer, seen, press) => {
    if (box && serverSaid(THREAD_BOX_CAP) === false) throw new FollowUpRefused(SERVER_UPDATING);
    let why: string | null = null;
    const ok = await send(sessionId, text, images, { threadId, ...(onAnswer ? { onAnswer } : {}), ...(seen?.length ? { threadSeen: seen } : {}), ...(press ? { threadPress: press } : {}), ...(box ? { threadBox: box } : {}), onRefused: (reason: string) => { if (SAYS_WHY.test(reason)) why = reason; } });
    if (!ok && why) throw new FollowUpRefused(why);
    return ok;
  };
}

/**
 * His words on the thread of a task below `viewer`: filed on the owner's record, kept while the owner is
 * away, and the leader's session told. Every card of a task below sends through here: the leader's
 * Threads list (PoppedThreadCard.tsx) and a reference card (leaderFollowUp).
 * `keys`: one key per reply, kept by its box, words and pictures until it is taken, so a retry is filed
 * once and two sends on their way at once each keep their own. From a box his words follow that box and
 * never answer the decision (`askId`), and go only to a server that takes a box here: any other would
 * read them as the decision's answer. Not sent: throws FollowUpRefused with why.
 */
export async function replyBelow(to: { viewer: string; owner: string; threadId: string; askId?: string }, keys: Map<string, string>, text: string, images: ImageAttachment[] | undefined, from: { seen?: readonly AckSeen[]; box?: ThreadBox; press?: PressRef }): ReturnType<typeof replyOnOrgThread> {
  if (from.box && serverSaid(THREAD_BOX_BELOW_CAP) === false) throw new FollowUpRefused(SERVER_UPDATING);
  const what = `${from.box?.re ?? from.press?.ask ?? ''}\u0000${text}\u0000${(images ?? []).map((i) => uploadedImageName(i) ?? `${i.mediaType}:${i.data.length}:${i.data.slice(-32)}`).join('|')}`;
  const key = keys.get(what) ?? `pr-${randomId().replace(/-/g, '').slice(0, 24)}`;
  keys.set(what, key);
  try {
    const back = await replyOnOrgThread(to.viewer, to.threadId, text, from.box ? undefined : from.press ?? (to.askId ? { ask: to.askId } : undefined), key, images, from.seen, to.owner, from.box);
    keys.delete(what);
    return back;
  } catch (err) {
    log.warn('org-threads', 'reply below not sent', { taskId: to.viewer, threadId: to.threadId, owner: to.owner, error: err instanceof Error ? err.message : String(err) });
    if (err instanceof Error && (asksElseNow(err.message) || err.message === SERVER_UPDATING)) throw new FollowUpRefused(err.message);
    throw new FollowUpRefused(images?.length ? 'Not sent. Your words and pictures are still here.' : 'Not sent. Your words are still here.');
  }
}

/** A reference card's Follow up from a task that leads the thread's owner (`viewer`). `askId`: the decision the card showed. */
export function leaderFollowUp(viewer: string, owner: string, askId: string | undefined, keys: Map<string, string>): NonNullable<OnFollowUp> {
  return async (threadId, text, images, box, onAnswer, seen, press) => {
    const back = await replyBelow({ viewer, owner, threadId, askId }, keys, text, images, { seen, box, press });
    if (back.message) onAnswer?.(back.message.id);
    return true;
  };
}
