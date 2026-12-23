/**
 * An ask whose answer lives outside Walnut is read there again before it is asked or kept
 * (2026-11-20, the user: "Alreqady did, can y fucking remove the rehad, after u saw my reply").
 * A Slack monitor task asked him for two hours which time to move a meeting to, though he had
 * answered in the same DM at once: its trigger delivered only other people's messages, and the
 * task never read the DM again before rewording its ask.
 *
 * Three readers, one rule: the team charter every task and lead gets (team-charter.ts), the
 * needs re-check and the letter re-check (sessions/needs-recheck.ts, sessions/letter-recheck.ts),
 * and the overdue check of a thread waiting on him (org/thread-recheck.ts). The data half: the
 * Slack and mail trigger templates hand the user's own replies over, marked `from_user`.
 * tests/core/answered-there-ratchet.test.ts keeps every reader.
 */

/**
 * The charter bullet (team-charter.ts). Its second sentence is the same day's other case (2026-11-20,
 * the user: "why the fuck is this need you, shoudl be done right , nothing need from me"): a task
 * whose CRs he had already agreed to publish sat in Needs you asking whether to swap in their new
 * descriptions, a step that only finished what he had agreed to; its reason was his words about
 * one other CR, said in another task (org/user-kind.ts citesUserWords checks that now).
 * Its last sentence (2026-11-21): a card asked "put it in this position, ok?" with a "Put it here,
 * ship" button and nothing to show where; org/ask-clarity.ts refuses such a question.
 * Its end is the one place that says what a choice carries (2026-12-23: cards explained only the recommended button,
 * or asked a pick with none; the user wants this said in the prompt, not caught by a word check).
 */
export const ANSWERED_THERE_RULE = 'Ask the user each thing once. A step that follows from what they already agreed to is yours: do it, then tell them in one line. Words of theirs cover only what they were about, never a rule for anything else. Before you ask, read again where the answer would be (a Slack channel, a mail thread, a code review, a ticket outside Walnut; their cards and chats in it), the user\'s own messages there included: when they already answered or acted, drop the ask and say so in one line. A question reads on its own to someone who never saw the task: what it is, and a screenshot or design page for how something looks. A design or picture reaches them only after your own reviewer subagent on another model checked each image and scored function, experience and interface out of 10; put the scores in the page and your reply. Text-only or colour-only changes skip it. A question waiting on them says first what they decide and what you recommend. Every choice, yes and no too, is its own button, your pick first, and each one, not only your pick, says what happens once they press it and who does it.'

/** The line a re-check of an open ask carries. */
export const ANSWERED_THERE_RECHECK = 'When the ask is about a conversation or item outside Walnut (a Slack DM or channel, a mail '
  + 'thread, a code review, a ticket), read it again there (if you lead, have a read-only subagent read it), the user\'s own replies included: when they already answered '
  + 'there, the ask is done, so close it yourself (settle the letter, close the thread or set it answered with one line '
  + 'saying they answered there) instead of asking again.'

/** Phrases every reader must keep (the ratchet reads them). */
export const ANSWERED_THERE_MARKS = ["the user's own", 'outside Walnut'] as const
