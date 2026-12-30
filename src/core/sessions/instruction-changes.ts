/**
 * What each reworded sentence of the default instructions was: the same rule in other words, or a
 * changed rule. Whoever edits a sentence adds one entry here, in the same change.
 *
 * A running session is told what changed in its default instructions (instruction-notice.ts). A notice
 * for every reworded sentence would fill the context of each running session, though most rewordings
 * change no rule. Only the author knows which is which, so the author says it:
 *
 *  - `wording: [from, to]`: the sentence `from` now reads `to` and asks the same. No running session
 *    is told. One sentence split in two, or two joined, is a run: hashes joined by "+". Neither side
 *    is ever empty: a sentence added or taken out is always a change of meaning.
 *  - `meaning` and `why`: the sentence now asks something else. Sessions get the new sentence with
 *    this reason (at most WHY_MAX_BYTES), never the old one.
 *
 * A change with no entry counts as a change of meaning: a forgotten entry costs a notice, never a rule.
 *
 * Nobody computes a hash by hand: `bun scripts/instruction-changes.ts` (and the test
 * tests/core/sessions/instruction-changes-guard.test.ts, as a printed hint that never fails for a
 * missing entry) prints both entries ready to paste for every changed sentence; then `bun scripts/instruction-changes.ts --write`.
 * An entry may stand anywhere, best beside the ones for the same block: only entries that name one same
 * sentence must be in order of time (a wording that changed twice is two entries, applied one after the
 * other). So when two authors add entries at once, a merge that keeps both sides is right in either
 * order. Entries are never edited or removed: a session weeks old still holds the first wording.
 *
 * A mark says nothing once its older wording is back in the text: sessions on the newer one are told. If
 * putting it back changed no rule either, that is one more entry, the other way round.
 *
 * The user's own text (USER.md, a role's instructions) is marked where it is saved instead: `wording_only`
 * on memory_write and org_node_edit (saved-wording.ts).
 */

/** A sentence, or a run of them, in the words it had and the words it has: sentence hashes (instruction-wording.ts). */
export type WordingMark = readonly [from: string, to: string];

export type InstructionChange = { readonly on: string } & (
  | { readonly wording: WordingMark }
  | { readonly meaning: string; readonly why: string }
);

/** The most a `why` may take, in UTF-8 bytes: one clause. */
export const WHY_MAX_BYTES = 120;

export const INSTRUCTION_CHANGES: readonly InstructionChange[] = [
  { on: '2026-12-24', meaning: '3f44d2b9a661', why: 'a line without it is unclear: be specific, "you asked: ...", so that the reader knows what it answers' },
  // The card line's state in the three words he sees, and needs= (lib/card-line-words.ts).
  { on: '2026-12-24', meaning: '1236e8096a97', why: 'wip, snoozed and done are the words he sees; the older ones are still taken' },
  { on: '2026-12-24', meaning: 'f02c4d2f5847', why: 'done alone now asks him to read; before, it said there was nothing for him' },
  { on: '2026-12-24', meaning: '098ae9f78d3c', why: 'a result written as plain wip counts as read, so it is never shown as new' },
  { on: '2026-12-24', wording: ['4185954a25eb', '54ceeb0d5625'] },
  { on: '2026-12-24', wording: ['4913feb5fad3', '55ee51f81188'] },
  { on: '2026-12-24', meaning: '7885455b6246', why: 'progress replies in a row under one message bury the one that matters' },
  { on: '2026-12-24', meaning: '7ea05d1316c1', why: 'wip, snoozed and done are the words he sees; the older ones are still taken' },
  { on: '2026-12-24', meaning: '2a4e188b80b6', why: 'a result written as plain wip counts as read, so it is never shown as new' },
  { on: '2026-12-24', wording: ['09f83b4c94e7', 'c00efafcdce4'] },
  { on: '2026-12-24', meaning: '0bec86e89b55', why: 'written on a card of its own too, the same decision stands before him twice' },
  { on: '2026-12-24', wording: ['1dd4902c737a', 'c949d8b924a4'] },
  { on: '2026-12-24', wording: ['e30ac962572a', '641e504281f3'] },
  { on: '2026-12-24', wording: ['3b41240df3c5', 'f72ca7031f04'] },
  { on: '2026-12-24', meaning: '2ef2a6b95452', why: 'wip, snoozed and done are the words he sees; the older ones are still taken' },
  { on: '2026-12-24', wording: ['693f31fba859', '9af48e4c99e2'] },
  { on: '2026-12-24', meaning: 'af01ac9fe04b', why: 'progress replies in a row under one message bury the one that matters' },
  { on: '2026-12-24', wording: ['eeb2b616b3c5', '300c38ba9916'] },
  { on: '2026-12-24', meaning: 'ed12fb2ae59f', why: 'wip, snoozed and done are the words he sees; the older ones are still taken' },
  { on: '2026-12-24', wording: ['8d65799c6cf6', '57c7878db790'] },
  { on: '2026-12-25', meaning: '4f6d78ce4039', why: 'a pressed "I do it" can be misread as the user doing it, and the agent then waits for nothing' },
  // A wait is a snooze with a time (org/thread-wait-time.ts).
  { on: '2026-12-25', meaning: '401eb1e60950', why: 'a snoozed thread with no time is looked at by nobody again; now you are woken at its time' },
  { on: '2026-12-25', meaning: 'b04204bf2ad5', why: 'a snoozed thread with no time is looked at by nobody again; now you are woken at its time' },
  { on: '2026-12-25', wording: ['2a4e188b80b6', 'b8bc934939ed'] },
  // The hidden lines draw the card (thread-rules.ts EACH_WORDS); a handed ask keeping one is said at the hand-off (thread-handoff-line.ts handOffLine).
  { on: '2026-12-25', meaning: '5f283b573060', why: 'without the two lines his chat draws no card, and he cannot find what was answered on the thread' },
  { on: '2026-12-25', wording: ['cbdcc2dc7584', 'e2c7ada5ad0b'] },
  { on: '2026-12-25', wording: ['3da61521e6b2', '7cff930c1092'] },
  // thread-rules.ts REQUEST_RULE: request= with title= and about= took the place of asks=.
  { on: '2026-12-26', meaning: '85ce5b52c2f9', why: 'with no title a Request has no name on his page, and he cannot tell it from the others' },
  { on: '2026-12-26', meaning: '69ea6df77877', why: 'a title is read alone, long after the message, so it must be clear by itself' },
  // thread-rules.ts REQUEST_RULE: the opening of a thing he asked to have done, with its Chinese words.
  { on: '2026-12-26', meaning: '1e847e035f5e', why: '"You want:" put into Chinese can read as his own to do, even on a job that is done' },
  { on: '2026-12-26', wording: ['69ea6df77877', 'df3a2861b69b'] },
  // thread-rules.ts SAY_ONCE: what is worth words on a card, named, in place of "progress only news".
  { on: '2026-12-26', meaning: '78cf4dda1c5c', why: 'a later time or version number alone is no news: a card written anew for it stands unread again' },
  { on: '2026-12-26', meaning: '86af5c4aa3ad', why: 'a later time or version number alone is no news: a card written anew for it stands unread again' },
  { on: '2026-12-26', wording: ['99f7d12d6186', 'c928190eb00f'] },
  // SAY_ONCE (org/thread-rules.ts): what ends an ask; "Twice hides what's new" is said once, at the end of the next sentence.
  { on: '2026-12-26', meaning: '59f1242ae14e', why: 'a done line must not take an undecided question off the card; it stays until one of these' },
  { on: '2026-12-26', wording: ['ed92ff2dc982', '76d251f6edfb'] },
  { on: '2026-12-26', wording: ['78cf4dda1c5c', '76d251f6edfb'] },
  { on: '2026-12-26', wording: ['86af5c4aa3ad', 'ac1a79e84d01'] },
  // thread-rules.ts: each block of a card in one message is filed by its own line.
  { on: '2026-12-26', meaning: 'd0f5d315e1e5', why: 'answers to two questions joined into one are filed under neither' },
  // thread-rules.ts: his chat words answer a decision when the session says so (org/asked-answer.ts), so they may go on its card.
  { on: '2026-12-27', meaning: '9bdda04fa4b6', why: 'a decision answered in the chat must not go on asking on the card' },
  { on: '2026-12-27', meaning: '45420ed87b87', why: 'his words on a waiting decision end nothing by themselves now, so they may go on its card' },
  // thread-rules.ts LINE_FACTS: the words of a wip or snoozed line are his to read too (org/reply-said.ts onlyTold).
  { on: '2026-12-27', meaning: '20b8c00e482e', why: 'a finding written on a plain wip line is his to read too, so it is shown to him' },
  { on: '2026-12-28', meaning: '242bef7ff841', why: 'approval covers the exact words sent in the name of the user, so a summary is not enough' },
  // SAY_ONCE (org/thread-rules.ts): one summary in place of a pile of unread replies (org/unread-pile.ts).
  { on: '2026-12-28', meaning: '9cc78e25c79c', why: 'several unread replies on a card must be read one by one; one summary takes their place' },
  // AGENT_OPENS_TAG_RULE (org/thread-rules.ts): his chat line goes where the line that answers it says (org/thread-chat-first.ts placeTurn).
  { on: '2026-12-28', meaning: '2ad9b401923e', why: 'when one reply writes two threads, his question must be put on one, or he cannot find it' },
  { on: '2026-12-28', wording: ['c928190eb00f', 'f2dfede6e487'] },
  // CARD_REST (org/thread-rules.ts): a decision and what he has not read of its question are one message (org/ask-beside-reply.ts).
  { on: '2026-12-29', meaning: '6492b49f337a', why: 'an update and then a decision that says it all again is the same thing to read twice' },
  { on: '2026-12-29', wording: ['9bdda04fa4b6', '276cd2bf7f6b'] },
  // thread-rules.ts CARD_REST: a line's question is its ask=, else its latest= line (lib/card-tag.ts stateLine), never its words.
  { on: '2026-12-29', meaning: 'b1fa17635dfd', why: 'no question is read out of your words now: the card asks its ask=, else its latest= line' },
  // org/thread-rules.ts, one matter is one thread and one Request in it (org/request-place.ts): a line speaks of a Request only for another or an older one.
  { on: '2026-12-30', meaning: '29fb1c5dfdb4', why: 'one matter over several cards, or several Requests of one card, is read in pieces' },
  { on: '2026-12-30', meaning: 'e03dc779a1c7', why: 'a title for each message splits one matter into many Requests' },
  { on: '2026-12-30', meaning: '3fd2ed3940e7', why: 'only another matter, or an older one, is worth a word: with none, your reply is in the one going on' },
  { on: '2026-12-30', meaning: 'dcf6190eaaa6', why: 'a matter grows with each message, and a title for its first question no longer says what it is' },
  { on: '2026-12-30', meaning: 'fda20f8e1eea', why: 'an answer to one half of a request is no answer to the whole' },
  { on: '2026-12-30', meaning: 'e4c612acef95', why: 'the title is no part of this any more: his next message on a matter needs none' },
  { on: '2026-12-30', wording: ['df3a2861b69b', '5cb7f9cab6d2'] },
  { on: '2026-12-30', meaning: '4b02ec1e6692', why: 'a late answer names its Request with request="#57"; only a correction names an answer' },
  { on: '2026-12-30', meaning: 'a8e2406985f2', why: 'your lines for a card take the messages of the turn, with no word for it' },
  // LINE_FACTS: what needs="nothing" is for, and what is not worth a word.
  { on: '2026-12-30', meaning: '35386aacec98', why: 'a line marked so is not shown as unread, so no block or cost goes there' },
  { on: '2026-12-30', meaning: 'ce283dba8fb7', why: 'such a message is one more to open, and tells nothing' },
  { on: '2026-12-30', wording: ['caf20d0b2ea2', '4abc34dc8df5'] },
  // message_reactions: an emoji on his message in place of words that only say it was received (thread-rules.ts REACT_RULE).
  { on: '2026-12-30', meaning: '7a85fc3713cf', why: 'words that only say "received" are one more message to read and acknowledge' },
  { on: '2026-12-30', meaning: '489dcf04fa2d', why: 'an emoji shows it was received and leaves nothing to read' },
  { on: '2026-12-30', meaning: '0d324d27a368', why: 'an emoji answers no question, and the state says where the whole matter stands, not whether his message is answered' },
  // request= names whom the words answer, and answers no other message of his (request-place.ts requestLines).
  { on: '2026-12-31', meaning: '92ac884f261a', why: 'one number answers that message alone, and his new one goes on waiting; with both numbers the same words answer both' },
  // The mark of an answer given mid-turn (lib/answer-tag.ts).
  { on: '2026-12-31', wording: ['ee16f0461790', 'e653d36132ce'] },
  { on: '2026-12-31', meaning: 'c1f95d81b6c0', why: 'plain words before more work fold with its steps, and only you know which of them are the answer' },
  // Private matters: said again where a synced task turns into one.
  { on: '2026-12-31', meaning: 'f8ec4b629b37', why: 'the note of a synced task goes out to the service with it' },
  { on: '2026-12-31', meaning: '63b998b80797', why: 'a task that turned private goes on sending each new line until it is made local' },
  // thread-rules.ts CARD_REST: a question put with no word of which it is ends none (org/undecided.ts oneWaiting).
  { on: '2026-12-30', meaning: '780f6460a0a7', why: 'a new question took the one still waiting off the card, and nobody asked it again; without ask= the card shows none' },
];
