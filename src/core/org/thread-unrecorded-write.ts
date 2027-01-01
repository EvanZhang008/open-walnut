/**
 * An act of his on a card files the words there that no reply records (thread-unrecorded.ts) and that he did not read by it as replies of
 * their own, still unread: the act then reads what he acted on and nothing beside it, and words with no record next to an act of his are ones
 * an older version's act covered. The words he pressed on have their old mark by now, and keep it. Pure.
 */
import { answerMark, answerReply, FIRST_ROUND, openerReply, requestKey, type RequestThread } from './thread-requests.js';
import type { Edit } from './thread-requests-edit.js';
import { fileCarried } from './thread-requests-replies.js';
import { unrecordedOf } from './thread-unrecorded.js';

/** Run before the write marks any reply acted on. */
export function fileUnrecorded(e: Edit): void {
  // A copy: what is read of a thread is kept by the object, and this one is still being written.
  for (const u of unrecordedOf({ ...e.t } as unknown as RequestThread)) {
    if (u.read) continue;
    const post = u.under === 'opener', i = post ? -1 : e.msgs.findIndex((m) => m.id === u.under);
    const on = post ? e.opener : e.msgs[i], slot = post ? e.opener : e.msgs[i]?.answer;
    if (!slot || slot.at !== u.at || on?.req === undefined) continue;
    const key = requestKey(on.req, on.reqNode), head = e.head(key), round = e.round(key, FIRST_ROUND);
    if (!head) continue;
    fileCarried(head, round, { ...(post ? openerReply(slot, round, false) : answerReply(slot, round, false)), putOn: [u.under] }, i);
    if (!post) e.setMessage(i, { answerFiled: answerMark(slot) });
  }
}
