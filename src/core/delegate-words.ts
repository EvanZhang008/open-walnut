/**
 * Passing on the user's request: their exact words, checked context, and no steering. On 2026-11-21
 * the Walnut VP added its own approach and checklist to a request and so led a task off course. The
 * task holds more context, so it gets the request verbatim and decides; added context must not
 * influence that decision, and discussion comes at the end. This holds for every VP in Walnut, so it
 * is built into Walnut itself.
 *
 * Every reader, one rule: the charter bullet every task, lead and Main gets (team-charter.ts), the
 * live op help of every send (MESSAGE_TEXT_HINT, and the instruction of task_create and task_start),
 * the `hand-on` hint that rides Main's and a lead's messages (org/core-instructions.ts), and the
 * walnut-session-messaging skill. tests/core/delegate-words-ratchet.test.ts keeps every reader.
 *
 * On 2026-11-22 a VP put its own reading beside a request that was already clear and dropped the More
 * menu under + that the request named, so a camera button landed on the wrong level. Clear words get no
 * reading; words with several readings get them named, none picked. The sender adds only context: the
 * user's original words are the whole instruction.
 */

/** The charter bullet. */
export const DELEGATE_WORDS_RULE = 'When you pass on the user\'s request to another task, quote their own words first, exactly, with every screenshot they gave (its path or link): they are the whole instruction. After them add only context you checked, each fact with its source (else whose word it is), and never steer: no instruction, plan, fix, checklist, options or pick of your own, because the task holds more context and decides; the discussion with the user comes at the end. Steps the user named pass on exactly. When their words are clear, add no reading of your own, for a wrong one sends the task the wrong way; when they can be read more than one way, name the readings and pick none.'

/** The same in one sentence, for op help and the hints that ride a message. */
export const DELEGATE_WORDS_SHORT = 'Passing on the user\'s request: their exact words and screenshots first, then only context you '
  + 'checked, with its source; never steer it (no instruction, plan, fix, checklist, pick or reading of yours): the task decides, and the discussion '
  + 'comes at the end.'

/** The shortest form, for the `hand-on` hint that rides Main's and a lead's messages. */
export const DELEGATE_WORDS_HAND_ON = 'Hand on the user\'s exact words, then only context you checked; no reading of yours, never steer the task\'s decision.'

/** Phrases every reader must keep (the ratchet reads them). */
export const DELEGATE_WORDS_MARKS = ['words', 'context you checked', 'never steer'] as const
