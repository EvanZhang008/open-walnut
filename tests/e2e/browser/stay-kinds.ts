/**
 * Every kind of stay a list's press makes (web/src/components/org/ack-stay.ts and ack-stay-place.ts: each
 * `stay*` press of the model; stay-words.ts: each word a greyed card says), and how the browser guard of
 * thread-reply-stays.spec.ts covers it: walked there (`walk`: the test's title), or not yet with the
 * reason (`left`). tests/web/stay-kinds-guard.test.ts fails when the source gains a press or a word
 * this table does not name, so a new kind is never drawn without its case.
 */
/**
 * `clear`: a card this kind greys whole offers his Clear all on the card (tests/web/ack-clear-guard.test.ts
 * draws each such card and counts one); none for a kind that never greys a classic list's card whole.
 */
export interface StayKind { press: string[]; words: string[]; walk?: string; left?: string; clear?: true }

export const STAY_KINDS: Record<string, StayKind> = {
  reply: { press: ['stayChose'], words: ['REPLIED_WORD'], walk: 'a typed reply on a decision', clear: true },
  choice: { press: ['stayChose'], words: ['CHOSE_WORD'], walk: 'a choice clicked on a decision', clear: true },
  ackCard: { press: ['stayAcked'], words: ['ACK_WORD'], walk: 'his Acknowledge of a card', clear: true },
  ackBox: { press: ['stayBoxes', 'stayLastBox'], words: [], walk: 'his Acknowledge of one box', clear: true },
  ackAll: { press: [], words: [], walk: 'Acknowledge all', clear: true },
  boxFollowUp: { press: ['stayFollowed'], words: ['FOLLOWED_WORD'], left: 'not walked yet (2026-12-11 time box): a follow-up from a box field needs threads_box_input, a ninth switch for this file; thread-card-boxes.spec.ts walks it' },
  snooze: { press: ['staySnoozed'], words: ['SNOOZED_WORD'], left: 'not walked yet (2026-12-11 time box): his Snooze greys the card whole as at his press, thread-list-every-press-stays.spec.ts', clear: true },
  approval: { press: ['stayApproved'], words: ['APPROVED_WORD', 'DENIED_WORD'], left: 'not walked yet (2026-12-11 time box): an approval on a card needs an approval fixture, thread-approval.spec.ts', clear: true },
  changeAnswer: { press: [], words: ['CHANGED_WORD'], left: 'Change answer is the new Threads screen only (request-view-decision.tsx), not the classic list' },
  nodeClose: { press: [], words: ['MOVED_WORD', 'MERGED_WORD', 'CLOSED_WORD'], left: 'no press of his: the node closed or moved the card (node-close-stay.ts, leave-motion-stay.ts)' },
  branch: { press: [], words: ['BRANCHED_WORD', 'BRANCHING_WORD'], left: 'Branch out is the new Threads screen only' },
  fold: { press: ['stayFolded'], words: ['FOLDED_WORD'], left: 'his \u00d7 greys a card "Folded" only on the new Threads screen\'s old cards (request-view-old-cards.tsx `folds`): thread-request-view-old-cards.spec.ts walks it' },
}

/**
 * Words of stay-words.ts that name no stay: the keys beside the word, the words where an Undo would be on
 * a press none takes back, the hidden status his Undo leaves, and the ring's hover text.
 */
export const NOT_A_STAY = ['UNDO_WORD', 'NO_UNDO_WORDS', 'UNDONE_WORD', 'CLEAR_ALL_WORD', 'REOPEN_WORD', 'RING_AFTER_ACK', 'RING_AFTER_PRESS', 'RING_AFTER_CLOSE', 'CHOSE_LABEL_MAX']
