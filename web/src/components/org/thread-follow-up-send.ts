/**
 * The one way a thread card's Follow up reaches the node's session: his words, filed under the
 * thread (`threadId`), and the box of the card he typed them in when he typed in one (`box`,
 * threads_box_input: the server reads that box alone, src/core/org/thread-box-follow-up.ts). Every
 * surface that draws thread cards (the Threads pane, Threads only, the card above a chat, a node's
 * rail, a task's ask card) sends through here (tests/web/thread-box-input-guard.test.ts), so none
 * of them can drop the box.
 */
import type { ImageAttachment } from '@/api/chat';
import type { SessionSendOptions } from '@/hooks/useSessionSend';
import { SERVER_UPDATING, serverTakes, THREAD_BOX_CAP } from '@/utils/server-sends';
import type { AckSeen } from './thread-left';

/**
 * The box a Follow up was typed in: its ack id, and the time its Acknowledge drew (none: it drew
 * none). `replies`: a Reply from one card of the retired request view names the replies it answers
 * (["A1"], or a fold's names): filed under their request, those alone read (core/org/box-ref.ts BoxRef.replies).
 */
export interface ThreadBox { re: string; at?: string; replies?: string[] }

/**
 * Send a message filed under a thread (from one of its boxes: `box`); null when the node has no chat
 * yet. `onAnswer`: the send's id as the server answered it (its filed message's `key`). `seen`: his
 * choice or reply on a card waiting on his decision names every entry the card's boxes drew at his
 * press (the AckSeen list "Acknowledge all" would send then); the server reads them with his answer,
 * in the same write (src/core/org/choice-reads-seen.ts). A server that does not know it reads as before.
 */
export type OnFollowUp = ((threadId: string, text: string, images?: ImageAttachment[], box?: ThreadBox, onAnswer?: (messageId: string) => void, seen?: readonly AckSeen[]) => Promise<boolean>) | null;

type Send = (sessionId: string, message: string, images?: ImageAttachment[], opts?: SessionSendOptions) => Promise<boolean>;

/**
 * A send refused for a reason the page knows, said on the box's "Not sent" line (thread-card-answer.tsx
 * FollowUp): the server does not take a box yet, or a host on the way is still updating (the
 * companion's 409 host_updating, its words as it wrote them). His words stay in the box.
 */
export class FollowUpRefused extends Error {}

/** A refusal whose words say why, as the server writes them ("Not sent: ..."). */
const SAYS_WHY = /^Not sent: /;

/**
 * A card's Follow up into `sessionId`, through the composer's own send (useSessionSend). One from a
 * box goes only to a server that says it takes a box (utils/server-sends.ts): a server without it
 * would read the whole card. Then nothing is sent and the send throws FollowUpRefused with why.
 */
export function threadFollowUp(send: Send, sessionId: string): NonNullable<OnFollowUp> {
  return async (threadId, text, images, box, onAnswer, seen) => {
    if (box && !(await serverTakes(THREAD_BOX_CAP))) throw new FollowUpRefused(SERVER_UPDATING);
    let why: string | null = null;
    const ok = await send(sessionId, text, images, { threadId, ...(onAnswer ? { onAnswer } : {}), ...(seen?.length ? { threadSeen: seen } : {}), ...(box ? { threadBox: box, onRefused: (reason: string) => { if (SAYS_WHY.test(reason)) why = reason; } } : {}) });
    if (!ok && why) throw new FollowUpRefused(why);
    return ok;
  };
}
