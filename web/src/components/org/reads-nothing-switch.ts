/**
 * The web's reader of threads_reply_is_card for a message filed as reading nothing
 * (core/org/reads-nothing.ts): the page's experiment flags, the one rule the server asks too
 * (replyIsCardWith). Imported by every web file that draws or counts threads (thread-badge.ts,
 * useOrgThreads.ts, top-thread-model.ts), so a follow-up's mark reads as the server's does. The
 * reader of threads_choice_reads_box comes with it: a box his choice left unread lists its card on
 * the page as on the server (core/org/thread-view.ts choiceLeftUnread).
 */
import { replyIsCardWith, setActMarkRead, setAnswerReplacedRead, setChoiceReadsRead, setReadsNothingRead } from '@open-walnut/thread-view';
import { experimentalOn } from '@/hooks/useExperimental';
// Holding words he can read (threads_holding_ack) are read by the same files: their reader comes with this one.
import './holding-ack-switch';

setReadsNothingRead(() => replyIsCardWith((id) => experimentalOn(id)));
// An answer the node corrected (a later reply's `replaces`) is history on the card only with threads_reply_said
// in force, as the server reads it (reply-said-switch.ts replySaidNow; core/org/thread-answer-replaced.ts).
setAnswerReplacedRead(() => experimentalOn('threads_reply_said') && replyIsCardWith((id) => experimentalOn(id)));
// In force only with the card's boxes, where each such box draws its own Acknowledge (as the server reads it: choice-reads-switch.ts).
setChoiceReadsRead(() => experimentalOn('threads_choice_reads_box') && experimentalOn('threads_card_boxes'));
// His act's mark (a thanks or a receipt, threads_settle_seen_own) is never drawn as a question with no answer yet, as the server reads it (settle-seen-switch.ts).
setActMarkRead(() => experimentalOn('threads_settle_seen_own'));
