/**
 * Every kind of stay a list's press makes (web/src/components/org/ack-stay.ts: each `stay*` press of
 * the model; stay-words.ts: each word a greyed card says), and how the browser guard of
 * thread-reply-stays.spec.ts covers it: walked there (`walk`: the test's title), or not yet with the
 * reason (`left`). tests/web/stay-kinds-guard.test.ts fails when the source gains a press or a word
 * this table does not name, so a new kind is never drawn without its case.
 */
export interface StayKind { press: string[]; words: string[]; walk?: string; left?: string }

export const STAY_KINDS: Record<string, StayKind> = {
  reply: { press: ['stayChose'], words: ['REPLIED_WORD'], walk: 'a typed reply on a decision' },
  choice: { press: ['stayChose'], words: ['CHOSE_WORD'], walk: 'a choice clicked on a decision' },
  ackCard: { press: ['stayAcked'], words: ['ACK_WORD'], left: 'his Acknowledge of a whole card: thread-ack-stays.spec.ts (another change is in that file); its rows are drawn as at his press, untouched here' },
  ackBox: { press: ['stayBoxes', 'stayLastBox'], words: [], left: 'one box acknowledged: thread-ack-stays.spec.ts, untouched here' },
  ackAll: { press: [], words: [], left: 'Acknowledge all on a card: thread-card-ack-all.spec.ts greys the card whole as stayAcked does' },
  boxFollowUp: { press: ['stayFollowed'], words: ['FOLLOWED_WORD'], left: 'a follow-up from a box field: drawn live with that box greyed, untouched here' },
  snooze: { press: ['staySnoozed'], words: ['SNOOZED_WORD'], left: 'his Snooze greys the card whole as at his press: thread-list-every-press-stays.spec.ts' },
  approval: { press: ['stayApproved'], words: ['APPROVED_WORD', 'DENIED_WORD'], left: 'an approval on a card: thread-approval.spec.ts' },
  changeAnswer: { press: [], words: ['CHANGED_WORD'], left: 'Change answer is the new Threads screen only (request-view-decision.tsx), not the classic list' },
  nodeClose: { press: [], words: ['MOVED_WORD', 'MERGED_WORD', 'CLOSED_WORD'], left: 'no press of his: the node closed or moved the card (node-close-stay.ts, leave-motion-stay.ts)' },
  branch: { press: [], words: ['BRANCHED_WORD', 'BRANCHING_WORD'], left: 'Branch out is the new Threads screen only' },
}

/** Words of stay-words.ts that name no stay: the keys beside the word and the ring's hover text. */
export const NOT_A_STAY = ['UNDO_WORD', 'CLEAR_ALL_WORD', 'REOPEN_WORD', 'RING_AFTER_ACK', 'RING_AFTER_CLOSE', 'CHOSE_LABEL_MAX']
