/**
 * An ask whose answer lives outside Walnut is read there again before it is asked or kept
 * (2026-11-20, the user: "Alreqady did, can y fucking remove the rehad, after u saw my reply").
 * A Slack monitor task asked him for two hours which time to move a meeting to, though he had
 * answered in the same DM at once: its trigger delivered only other people's messages, and the
 * task never read the DM again before rewording its ask.
 *
 * The rule itself is in the charter every task and lead gets (tell-and-ask-rule.ts). This is the line for
 * its one re-check, of an ask still open: the task's status, a Board choice or a letter
 * (sessions/needs-recheck.ts). The data half: the Slack and mail trigger templates hand the user's own replies over, marked `from_user`.
 * tests/core/answered-there-ratchet.test.ts keeps every reader.
 */

/** The line a re-check of an open ask carries. */
export const ANSWERED_THERE_RECHECK = 'When the ask is about a conversation or item outside Walnut (a Slack DM or channel, a mail '
  + 'thread, a code review, a ticket), read it again there (if you lead, have a read-only subagent read it), the user\'s own replies included: when they already answered '
  + 'there, the ask is done, so close it yourself (settle the letter, close the thread or set it answered with one line '
  + 'saying they answered there) instead of asking again.'

/** Phrases every reader must keep (the ratchet reads them). */
export const ANSWERED_THERE_MARKS = ["the user's own", 'outside Walnut'] as const
