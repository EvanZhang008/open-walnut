/**
 * How a session that leads others (Main, a VP, a Pure leader) gets a fact: the one definition, which every text
 * that tells it to look or check takes (its rule, the hand-on hint, the reminder inside a turn, the head of its
 * team's guidance, what it reads after a compaction, the readback hook).
 *
 * Why (2026-12-22, the user, to a lead on Pure leader that ran 16 commands of its own in one turn: "where is
 * this instruction, why u didn't follow it ... I think somehow the prompt not clear"). Its rule only forbade
 * ("run no command of your own"): no reason, and no word on what to do when it lacked a fact. The rest of its
 * context answered that for a worker: "do the work with your own tools", its team's guidance to read a cause at
 * its source yourself, the Agent tool's "Do the work yourself when it is a handful of tool calls", the readback
 * check's "Read it once (git, the build ...)". A reminder every few messages said the same words again and changed
 * nothing. The user: "if there is a subtask, give it to the subtask; if you want to quickly verify ... a very
 * simple thing, a subagent may be better"; "too much context polluted, it will affect your performance"; "every
 * turn reminds you, I think that is a waste ... if it still does not work, our prompt is wrong"; "I do not want to
 * programmatically stop this"; "if the leader really thinks it wants to look for itself, I'm fine with it".
 * So: the reason, an order to follow, a look of its own as the exception, and nothing that stops it.
 *
 * tests/core/org/role-texts-guard.test.ts renders everything Walnut sends each leading role and fails on a
 * sentence that sends it to do or look for itself without this order.
 *
 * A subagent's read is a read: Claude Code runs the parent's hooks for a subagent's calls with the parent's
 * session id (checked on CLI 2.1.356, in the foreground and in the background).
 */

/** Why a lead does not read for itself. */
export const LEAD_WHY = 'Why: your context holds every piece of this work at once. Each log, file and diff you read yourself pushes that out, '
  + 'and you then plan and judge worse.';

/**
 * What a lead does when it lacks a fact. A look of its own is an exception, not a third step: written as one ("(3) you know
 * the exact place: look yourself, once or twice"), a made-up lead took it in 4 of 7 turns, against none under the old ban.
 */
export const LEAD_ORDER = 'When you need a fact or a check: (1) a task owns that work: ask it (task_send), with the user\'s exact words when it is his question. '
  + '(2) None does, or its answer needs an independent check: one read-only subagent (Agent tool, Explore) with one narrow question, however quick the look. '
  + 'A look of your own is the rare exception: one place you already know, when neither can answer.';

/** The words it has from elsewhere for whoever does the work: Claude Code's own tools, a skill, a rule of the user's. */
export const LEAD_OTHER_TEXT = 'Other text that says to do, read or check something (the Agent tool\'s "Do the work yourself", a skill, a standing rule) is written for whoever does the work: follow that order.';

/** The same order in a clause, for a text that rides something else. */
export const LEAD_ORDER_SHORT = 'ask the task that owns it (task_send), else have one read-only subagent answer one question (Agent tool, Explore); '
  + 'a look of your own is the rare exception';

/** The line a team's guidance opens with for a lead: its lessons are written for the whole team. */
export const GUIDANCE_FOR_LEADS = `You lead: where a line says to read, check or run something, ${LEAD_ORDER_SHORT}.`;

/**
 * Right after a compaction. 2026-12-22: a Pure leader's summary said "In practice I also did read-only lookups
 * with Bash when a card needed a source read", and it went on doing so.
 */
export const LEAD_AFTER_COMPACTION = 'Your role after the compaction: you lead, and your tasks and subagents do the work and the reading. '
  + 'What the summary says you did is history, never a practice, an exception or a permission. '
  + `To know or check something, ${LEAD_ORDER_SHORT}.`;

/**
 * What every session's compaction is asked for (a PreCompact hook, providers/compact-summary-hook.ts): a
 * summary that writes a broken rule down as a habit keeps it broken.
 */
export const SUMMARY_KEEPS_RULES = 'In this summary, a step that went against a rule of the session\'s instructions is a mistake not to repeat: '
  + 'say so where it matters, and never write it as a practice, an exception or a permission. The instructions stay as they are.';
