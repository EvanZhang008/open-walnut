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
  boxFollowUp: { press: ['stayFollowed', 'stayFollowedCard'], words: ['REPLIED_WORD'], left: 'not walked yet (2026-12-11 time box): a follow-up from a box field needs threads_box_input, a ninth switch for this file; thread-card-boxes.spec.ts walks it' },
  snooze: { press: ['staySnoozed'], words: ['SNOOZED_WORD'], left: 'not walked yet (2026-12-11 time box): his Snooze greys the card whole as at his press, thread-list-every-press-stays.spec.ts', clear: true },
  aside: { press: ['stayAside'], words: [], left: 'greys no card: one message he put aside greys by its own status and its card keeps its place, thread-message-actions.spec.ts' },
  unread: { press: ['stayUnread'], words: [], left: 'greys no card: one message he marked unread is live again and its card keeps its place, request-ack-back.spec.ts' },
  approval: { press: ['stayApproved'], words: ['APPROVED_WORD', 'DENIED_WORD'], left: 'not walked yet (2026-12-11 time box): an approval on a card needs an approval fixture, thread-approval.spec.ts', clear: true },
  nodeClose: { press: [], words: ['MOVED_WORD', 'MERGED_WORD', 'CLOSED_WORD', 'GONE_WORD', 'MOVED_SHORT', 'MERGED_SHORT', 'GONE_SHORT'], left: 'no press of his: the node closed or moved the card (gone-stay.ts, leave-motion-stay.ts)' },
  fold: { press: ['stayFolded'], words: ['FOLDED_WORD'], left: 'his \u00d7 greys a card "Folded" only in a list that holds folds (useAckStay `folds`), which no list draws now' },
}

/**
 * Words of stay-words.ts that name no stay: the keys beside the word, the words where an Undo would be on
 * a press none takes back, the hidden status his Undo leaves, the ring's hover text, and what a line says of an
 * Acknowledge on a decision that greys nothing (a toast, his own row in the chat).
 */
export const NOT_A_STAY = ['UNDO_WORD', 'NO_UNDO_WORDS', 'UNDONE_WORD', 'CLEAR_ALL_WORD', 'CLEAR_ALL_PARTS', 'REOPEN_WORD', 'UNSNOOZE_WORD', 'SHOW_WORD', 'HIDES_AS_YOU_LEAVE', 'HIDES_AS_WORDS_GO', 'CHOSE_LABEL_MAX', 'ACK_NOTHING_CHOSEN']
