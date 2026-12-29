/**
 * A message of the user's that belongs to another task is forwarded by the task that got it.
 *
 * 2026-11-09 (the org reflection): a complaint reached the wrong task and was then flagged as
 * misdirected, and that task told the user to send it to the voice task himself; the charter then said to
 * forward a message the user SAYS reached the wrong chat. 2026-12-01 (the org reflection): a task asked
 * the user to save a utility account's password in Walnut Passwords; five minutes later the address, the
 * password and the utility's name arrived in the main-CI task instead, with no mention of a wrong chat.
 * That task asked whether to ignore it or which task it was for, its VP told it to ignore it and told the
 * user there was no need to paste it again, and the asking task was still asking for the same four hours
 * later. A message that names
 * another task or its subject, or answers a question another task has open, is that task's even when he
 * says nothing about it; only a message no task fits is asked about. A secret is never copied into another
 * chat: the owner is told where it is and reads it there (task_history), then saves it itself.
 *
 * Every reader, one rule: the charter bullet every task, lead and Main gets (team-charter.ts), and so the
 * operating contract the Personal AI and lanes get. tests/core/misplaced-message-rule.test.ts keeps it.
 */

/** The charter bullet. */
export const MISPLACED_MESSAGE_RULE = 'A message of the user\'s that belongs to another task is yours to forward: they say it reached the wrong chat, or it names that task or its subject, or it answers a question that task has open. Find the owner yourself (search, task_list, open_items), send it their exact words and screenshots, and tell the user in one line where it went; ask them only when no task fits, never to resend it. A password or other secret is never copied into another chat, whose record keeps it: tell the owner where it is (your task id and the message time) so it reads it there and saves it to Walnut Passwords itself.'

/** Phrases every reader must keep (the test reads them). */
export const MISPLACED_MESSAGE_MARKS = [
  'reached the wrong chat',
  'answers a question that task has open',
  'Find the owner yourself',
  'ask them only when no task fits',
  'never to resend it',
  'never copied into another chat',
] as const
