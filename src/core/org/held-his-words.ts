/**
 * He answered a held item (a decision letter, a Board choice) in his own words, picking nothing: his
 * words are his message on its thread and the item ends, in ONE write (threads_answer_before_ask).
 *
 * Before (2026-12-24, seen on both kinds): the end was its own write, which closed the thread with a
 * summary quoting him ("You wrote back: ..."), and his words were filed a moment later (a letter) or
 * never (a Board choice). So the card closed and opened again under his eyes, his question stood on it
 * as "You answered: ..." for him to read, or was on no card once the page was read again, and what it
 * left unread depended on which write came first.
 *
 * Pure but for the switch. Runs under the threads file lock (held-threads.ts writeHeldThread).
 */
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { hasOtherChoices } from './held-over.js';
import { holdsHeld, settleHeldThread, type HeldKind, type HeldOutcome } from './held-thread-model.js';
import type { BoxRef } from './box-ref.js';
import { itemBox } from './thread-picked.js';
import { fileMessage, newThreadId, type OrgThread, type ThreadsFile } from './threads-model.js';

/** His words as the item's own record holds them. */
export interface HisHeldWords {
  text: string;
  /** Picture paths, as a chat message's are kept. */
  images?: string[];
  at: string;
  /** Names this answer, so a sync run again files it once. A letter's has none: its delivery to the session files the same words (threads-model.ts fileMessage). */
  key?: string;
  /** The letter they answer, and its subject. */
  letter?: string;
  about?: string;
  /** The box of the card he typed them in: they reply to that whole Request (request-replied.ts). None from the inbox or the Board. */
  box?: BoxRef;
  /** Typed in the field of the item's own question on the card, which went that far: that question's box is theirs (thread-picked.ts itemBox). */
  drewTo?: string;
}

/**
 * The item ended with `outcome`: settleHeldThread, his `words` filed first when they are how it ended.
 * A sync reads a record that may be old, so it files them only while the thread still waits on him for
 * the item, and for nothing of its own (held-over.ts): one that left needs has them already (the session's row, a drained send), or is history.
 * `fresh`: he wrote them just now, so they are filed wherever the thread stands (choice-threads.ts fileChoiceWords).
 */
export function settleHeldInWords(file: ThreadsFile, threadId: string, kind: HeldKind, outcome: HeldOutcome, words: HisHeldWords | undefined, at: string, fresh = false): { file: ThreadsFile; thread: OrgThread } | null {
  const cur = file.threads.find((t) => t.id === threadId);
  const files = !!words && outcome.kind === 'his' && answerBeforeAskNow() && !!cur && (fresh || (holdsHeld(cur, kind) && !hasOtherChoices(cur, kind)));
  if (!files) return settleHeldThread(file, threadId, kind, outcome, at);
  const { text, images, at: sent, key, letter, about } = words, box: BoxRef | undefined = words.box ?? (words.drewTo ? itemBox(cur, kind) : undefined), drewTo = words.box?.drewTo ?? words.drewTo;
  const filed = fileMessage(file, {
    text, ...(images?.length ? { images } : {}), via: kind === 'letter' ? 'letter' : 'follow-up', threadId, at: sent,
    ...(key ? { key } : {}), ...(letter ? { letter } : {}), ...(about ? { about } : {}), newThreadId: newThreadId(), ...(drewTo ? { drewTo } : {}),
    ...(box ? { re: box.re, ...(box.replies?.length ? { reReplies: box.replies } : {}), ...(box.reply ? { reReply: { id: box.reply, ...(box.at ? { at: box.at } : {}) } } : {}) } : {}),
  });
  return settleHeldThread(filed.file, threadId, kind, outcome, at) ?? (filed.duplicate ? null : { file: filed.file, thread: filed.thread });
}
