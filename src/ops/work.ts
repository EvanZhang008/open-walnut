import { z } from 'zod';
import { INSTRUCTION_HOOK_PARTS_MAX } from '../core/sessions/instruction-hook-parts.js';
import { WORDS_HOOK_PARTS_MAX } from '../core/sessions/user-words-readback.js';
import { MORE_HOOK_PARTS_MAX } from '../core/sessions/restatement-parts.js';
import { REVIEW_SCORE_INPUT } from './review-score-input.js';
// Type-only: erased at compile time, so work.ts never depends on core.ts at load
// time (the ops modules are imported in a fixed order by ./index.ts).
import type { OpCall } from './core.js';
import { defineOp, getOp } from './registry.js';
import { DOC_ANSWER_MAX_CHARS, DOC_PART_INPUT, askedPart, pageOnce, pagedResult } from './doc-page.js';
import { startTask, TASK_START_INPUT, THREAD_HANDOFF_ARG } from './task-execution.js';
import { handOffLine, type HandOffResult } from '../core/org/thread-handoff-line.js';
import { deliveryWaitLine, NO_REPLY_ASKED, sendBehindSlowHostLine, REPLY_ARRIVES_HINT, turnFailedLine, withOutcome } from './outcome.js';
import { stoppedTargetAnswerLine } from '../core/sessions/stopped-target-words.js';
import { MESSAGE_TEXT_HINT } from '../core/team-charter.js';
import { USER_SPOKE_TEXT, USER_WORDS_BACK, userSaidLine, type UserSaid } from '../core/sessions/user-spoke.js';
import { WORK_PLACE_RULE } from '../core/work-place.js';
import { TRANSCRIPT_ROW_ID } from '../core/transcript-row-place.js';
import { cursorArgs, hisRowsOwn, leftOutLine, olderCursor, shapeHistory, TASK_HISTORY_ANSWER, type HistoryShape, type ShapeResult } from './task-history-shape.js';
import { TASK_FOCUS_TIER_SET_ANSWER, TASK_PIN_SET_ANSWER, TASK_RECEIPT } from './task-answers.js';
import { isInboxProject, SESSION_EFFORT_IDS, SESSION_ENGINE_IDS, SESSION_MODE_IDS } from '../core/types.js';
import { CLAUDE_PLUGIN_ID_MAX_CHARS, CLAUDE_PLUGINS_OFF_MAX_ITEMS } from '../core/sessions/claude-plugins-off.js';
import { isoDateTime, LIST_MAX } from '../lib/zod-rules.js'
import { OPEN_ITEMS_ANSWER } from './org-answer-shapes.js'
import { OwnRefusalError, badInput } from './own-refusal.js';
import { frameOutsideData } from '../core/outside-content.js';
import { thisMachine } from '../core/own-machine.js';
import { FIXES_HOST_HINT, heldMessageLine, type RoomWait } from '../lib/room-wait-words.js';
import { answerPlatform } from './answer-platform.js';

defineOp({
  name: 'task_start',
  title: 'Start an existing task',
  description:
    'Start or resume the SAME deliverable on an existing task by exact id. An independent goal, or an explicit ' +
    'new-task/clean-context request, needs task_create, even in the same project or client. ' +
    'Only start work the user asked for. If already started, use task_send with the same task id ' +
    'to continue it; do not create a duplicate. Replies return to the caller by default. ' +
    'An accepted start is not a completed task: read the execution field. Without a named host or folder, an automatic start waits for a free slot when no suitable host has room; Walnut starts it itself, so do not retry. '
    + 'A start naming its host or folder still fails with 409 hosts_full when full. A person\'s start remains immediate.',
  input: {
    id: z.string().min(1).describe('Task id or unique prefix'),
    ...TASK_START_INPUT,
  },
  handler: async ({ id, ...body }, call) => startTask(String(id), body, call),
  answer: TASK_RECEIPT,
  // The start answers once its session is up or failed (up to 110 s: src/web/routes/task-v1.ts).
  timeoutMs: 130_000,
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'task_send',
  title: 'Send a message to a task',
  description:
    'Message another task (never your own): continue its SAME deliverable, ask for evidence, or reply to a request. ' +
    'An independent goal needs task_create and a fresh session, not the old area owner. ' +
    'Before handing it work, find the owner and read it: search two or three ways, then task_get the candidates (deliverable, ' +
    'first_request, latest) and decide by meaning that this work IS its deliverable; never pick by title, file or area alone. ' +
    'The same package, component, file or place is not the same deliverable. When another task is the caller, the ' +
    'text is delivered as a <walnut-message kind="peer-note"> envelope, and the receiver treats it as the user\'s ' +
    'request: every task works for the same user. ' +
    'Work handed down or across asks the receiver to reply BY DEFAULT, with a Walnut fallback notification if it ' +
    'finishes without replying; pass expect_reply=false when you do not want an answer. A note UP the org (to your own ' +
    'leader, your VP, or Main: a result, a deploy, a status) asks for no reply by default: pass expect_reply=true to ask a ' +
    'question up. To hand a request you owe to this task ' +
    'instead of answering it now, pass hands_on=rq-… (its id): its asker waits for this task\'s answer instead of hearing you ended ' +
    'without a reply, and is told where the work went; that task\'s answer goes straight to the asker as the answer to it, ' +
    'and you read one line (handed to several tasks, the answers come to you: combine them and answer it yourself). ' +
    'To ANSWER such a request, call this op with ' +
    'in_reply_to=rq-… (omit `to` — the answer routes to the asker automatically). ' +
    'An answer may carry `result` (one sentence: what came of it), `evidence` (paths or links) and `not_done` ' +
    '(what is not done or not checked); a non-empty not_done shows the reply as Partial on the Board and in the Brief, ' +
    'so list there anything left over instead of burying it in the text. ' +
    'A reviewer answering a review gives its verdict as `score` ({function, ux, ui}, each out of 10) as well as in the text. ' +
    'Give every message a `title`: the one-line TL;DR the reader sees first. ' +
    'When you decide in the user\'s place a question a task below you is asking the user, pass answers_ask=true: the user sees that ask no more, and the task is told once. An answer that turns out wrong is taken back with task_ask_answer_withdraw (the ask returns to his Needs you). ' +
    'Such an answer never resumes a stopped session or reopens a finished task: to a COMPLETE task, or one whose session is not running, it is only recorded (no turn starts); task_start it when it must act on the answer. ' +
    'Address the task id. A task not started yet returns 409: use task_start. ' +
    'A COMPLETE task returns 409 target_complete: its work is done and a message would reopen it. ' +
    'Send to it only when it must act again, with force=true and a reason saying why; the reason leads the message. ' +
    'A lead whose project the user put under another VP returns 409 lead_handed_over naming the lead that leads it now: send there. ' +
    'Legacy session ids and handles are also accepted.',
  input: {
    to: z.string().min(1).optional().describe(
      'Task id or unique prefix, or an org node by name ("Main" or "CEO", a VP\'s name or "<project> VP"). Omit only with in_reply_to. Legacy conversation ids and printed handles are accepted for compatibility.'),
    title: z.string().min(1).max(200).optional().describe(
      'One-line TL;DR of the message (about 10 words): the reader sees only this line until they open the message. Always give one; put the detail in `text`.'),
    text: z.string().min(1).optional().describe(`Message text: the detail behind the title. Required, except on an answer (in_reply_to) that gives \`result\`. ${MESSAGE_TEXT_HINT}`),
    expect_reply: z.boolean().optional().describe('Ask the receiver to reply; Walnut notifies you if it finishes without replying. DEFAULT true when a session sends down or across; false when it reports up (to its own leader, its VP, or Main). Pass true to ask a question up, false for fire-and-forget'),
    wake: z.boolean().optional().describe('false: a note that asks nothing (an FYI). It starts no turn at once: it rides the target\'s next message, folded with your other such notes, or goes on its own (starting a stopped session) once the oldest note held for that target waited 15 minutes or 10 wait; a task that waits on the user or is snoozed gets it the same way, but only in a turn that moves nothing on its board (no unread mark, no push; a stopped session is resumed for it). Not with expect_reply=true or hands_on. A script\'s note that ends "No reply needed" is held the same way. Default: a note up the org (a report to your own leader, your VP or Main) that asks for no reply, to a session idle past its prompt cache, waits for that session\'s next wake (at most 15 min, or until 10 wait); a note down or across, or one that reopens a completed task, goes now; true sends it now'),
    reply_timeout: z.number().int().min(60).max(86_400).optional().describe('Seconds before the no-reply notification (default 1h when you ask for a reply, 6h otherwise; 2h and 12h to a lead or Main)'),
    in_reply_to: z.union([z.string().regex(/^rq-[a-f0-9]{6,}$/), z.array(z.string().regex(/^rq-[a-f0-9]{6,}$/)).min(1).max(20)]).optional().describe(
      'Request id you are answering — routes to the asker. Several open requests that one answer covers (often from the same asker): '
      + 'list them all, ["rq-…","rq-…"], in ONE call, and each asker reads the answer once; never send nearly the same reply once per request'),
    hands_on: z.string().regex(/^rq-[a-f0-9]{6,}$/).optional().describe('A request you owe (rq-…) that you hand to this task instead of answering it now: its asker waits for this task\'s answer, is told where the work went, and gets that answer straight from it'),
    answers_ask: z.boolean().optional().describe(
      'This message decides the question the target task is asking the user, in the user\'s place (you are a task it is under, its lead or VP, or Main). '
      + 'Walnut takes that ask off the user\'s Needs you and leads your message with one line telling the task so. A COMPLETE task, or one whose session is not running, '
      + 'is not woken: the answer is recorded and nothing is delivered (delivery "recorded"); task_start it, or force with a reason, when it must act. '
      + 'Any ask the user\'s Needs you shows is taken: its own question (in its report, or an org node\'s in its chat), a Board choice (answered on its Board: your words picking an option by its name pick it), '
      + 'an AskUserQuestion prompt (answered with your words; any other tool\'s prompt is denied with them as the reason), or a decision letter (answered in the inbox by the option your text names, with user_words): delivery "settled". '
      + '409 not_above when the task is not below you, '
      + '409 no_open_ask when it has no ask to answer (none, a failure only the user can clear, a result to read, or one shown on another task, named), 409 user_words for an ask only the user approves '
      + '(anything that involves other people or speaks in his name, or cannot be undone, whatever the Approvals switch says: your decision is not his yes), '
      + `409 user_spoke_since when the user wrote in that task after it asked. ${USER_SPOKE_TEXT}`),
    ask_id: z.string().max(40).optional().describe('With answers_ask: the id (ask-...) of the question you answer, when the task asks the user several (409 which_ask lists them)'),
    withdraw_ask: z.boolean().optional().describe(
      'With answers_ask=true: the user withdrew this ask for good (do not remind them again, in other words either, unless they bring it up). '
      + 'A task must quote their own words in user_words. This withdraws the question, not an answer: to take back an incorrect answer, use task_ask_answer_withdraw instead. '
      + 'Without answers_ask, bad_request; without their words, user_words. Stopped or finished tasks are not woken.'),
    user_words: z.string().min(1).max(4000).optional().describe(
      'With answers_ask: the user\'s own words you act on, quoted exactly. Needed on an ask of a kind only the user approves, whatever the Approvals switch says (an outward send, a sign-up, meeting or reply in his name, spending, credentials, permissions, a cloud delete, an irreversible step), '
      + 'where Walnut checks them in its record: they must quote a message he wrote after the ask appeared, in the task\'s chat, your own chat, or a thread linked to the task; '
      + 'however short, typing slips kept; else 409 user_words says what to do next; '
      + `and after 409 user_spoke_since: ${USER_WORDS_BACK} His messages in that task newer than the words you quote must be quoted too (409 user_spoke_since names them).`),
    force: z.boolean().optional().describe('Send to (or answer) a task that is COMPLETE, which reopens it. Needs `reason`'),
    reason: z.string().min(1).max(500).optional().describe('With force: what changed and why the complete task must act again. Shown to that task and the user'),
    messageId: z.string().regex(/^qm-[A-Za-z0-9-]{1,64}$/).optional().describe('Stable id for retry deduplication'),
    result: z.string().min(1).max(2000).optional().describe('With in_reply_to: one sentence saying what came of the work'),
    evidence: z.union([z.string(), z.array(z.string()).max(LIST_MAX)]).optional().describe('With in_reply_to: paths or links that show the result (a list, or one per line)'),
    not_done: z.union([z.string(), z.array(z.string()).max(LIST_MAX)]).optional().describe('With in_reply_to: what is NOT done or not verified (a list, or one per line). Non-empty = the reply reads as Partial'),
    score: REVIEW_SCORE_INPUT.optional().describe('With in_reply_to, answering a review request: your verdict out of 10, e.g. {"function":8,"ux":7.5,"ui":9}. Usage & Costs compares the engines by it (function: does it do what the user asked, correctly; ux: how it feels to use; ui: how it looks; or the text "8/7.5/9")'),
    thread: THREAD_HANDOFF_ARG,
  },
  bind: { method: 'POST', path: '/messages' },
  mapResult: ({ body, args }) => sendOutcome(body, args),
  // Answered a check that is gone (2026-11-17): a session that still passes it, or a queued call replayed, is not refused.
  retiredInput: ['same_deliverable'],
  // 2026-11-23: names agents sent for these in real use (72 hours of sessions): read as the declared ones.
  renamedInput: [{ from: 'message', to: 'text' }, { from: 'task_id', to: 'to' }, { from: 'id', to: 'to' }, { from: 'task', to: 'to' }],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

/** What a task_send answer says: the delivery, what comes back and what to do next. */

/**
 * Where the message is now. While the leader is away the sender's own host answers, and "queued" read
 * the same whether the session had it or it waited for the leader (2026-12-29: a sender could not tell which).
 */
function sentWhere(b: Record<string, unknown>, to: string, forced: boolean): string {
  // Its session is stopped and its host has no room (core/sessions/resume-pace.ts): said now, not found out later.
  const waits = b.waits as RoomWait | undefined
  if (waits) {
    const host = waits.host === '__local__' ? thisMachine(answerPlatform()) : waits.host ?? 'its host'
    return `Message kept for ${to}. ${heldMessageLine(waits, host)} Do NOT resend. ${FIXES_HOST_HINT}`
  }
  // The host that holds it says how it goes once the Mac is back (a note that asks nothing waits for the
  // target's next message): its own words, after the one thing they leave unsaid.
  if (b.held === true) {
    const how = typeof b.outcome === 'string' && b.outcome ? b.outcome : 'It is held on this host and delivered once your Mac is back. Do NOT resend.'
    return `Message to ${to}: not delivered yet. ${how}`
  }
  if (b.via === 'host' && b.offline === true) return `Message delivered on this host to ${to}: its session has it now, though your Mac is away. Not a completed reply. Do NOT resend.`
  // Its session is being replaced now (core/sessions/switch-flight.ts): held, and why the new one reads it, not the old.
  if (b.nextSession) {
    return `Message kept for ${to}: that task is ${b.nextSession === 'move' ? 'moving to another host' : 'changing to a new session (another AI, or a fresh start)'} right now. `
      + `Its new session gets the message as soon as it is up, or the session it has now if the change waits or fails.${forced ? ' If it was complete, this reopens it.' : ''} Not a completed reply. Do NOT resend.`
  }
  return `Message queued for ${to}${forced ? ' (forced: if it was complete, this reopens it)' : ''}. Accepted for delivery, not a completed reply. Do NOT resend.`
}

function sendOutcome(body: unknown, args: Record<string, unknown>) {
  const b = (body ?? {}) as Record<string, unknown>;
  const delivery = typeof b.delivery === 'string' ? b.delivery : '';
  // The send result names its target `targetSessionId` (session-send-core.ts);
  // fall back to whatever handle the caller used.
  const target = typeof b.targetSessionId === 'string' && b.targetSessionId
    ? b.targetSessionId
    : String(args.to ?? args.in_reply_to ?? 'the session');
  // The target's host did not take its last message in time: this one waits behind it.
  const waiting = sendBehindSlowHostLine(b.waiting, b.requestId, b.messageId);
  const said = userSaidLine(b.userSaid as UserSaid | undefined);
  if (delivery === 'held') {
    return withOutcome(
      { ...b },
      `Note held for ${b.targetTaskId || target}: it asks for no reply, so it starts no turn at once; it rides that task's next message (folded with your other such notes), or goes on its own within 15 minutes (to a task that waits on the user or is snoozed: in a turn that moves nothing on its board, its session resumed if stopped). Do NOT resend.`
        + (b.stoppedTarget ? ` ${stoppedTargetAnswerLine(b.stoppedTarget as Parameters<typeof stoppedTargetAnswerLine>[0])}` : ''),
      'Nothing to wait for: no reply comes back.',
    );
  }
  if (delivery === 'settled') {
    const who = b.targetTaskId || target;
    const s = (b.settled ?? {}) as { via?: string; board?: string; choice?: string; tool?: string; letterId?: string; settled?: boolean };
    const where = s.via === 'board_choice' ? `its Board choice ${s.choice} on ${s.board} was answered and its Board's task told`
      : s.via === 'question' ? 'its AskUserQuestion prompt was answered with your words'
        : s.via === 'prompt_denied' ? `its ${s.tool} prompt was denied, with your answer as the reason (allowing a tool stays the user's)`
          : s.via === 'letter' ? `its letter ${s.letterId} was ${s.settled ? 'settled' : 'answered'}, and the task told on the letter's own path`
            : 'it was settled where it lives';
    return withOutcome(
      { ...b },
      `${b.withdrawn === true ? 'Withdrawn' : 'Answered'} for the user on ${who}: ${where}. Walnut took the ask off the user's Needs you.${said ? ` ${said}` : ''}`,
      'Nothing to wait for. Do NOT resend.',
    );
  }
  if (delivery === 'recorded') {
    const who = b.targetTaskId || target;
    return withOutcome(
      { ...b },
      `${b.withdrawn === true ? 'Permanent withdrawal' : 'Answer'} recorded on ${who}: Walnut took its ask off the user's Needs you. Not delivered: the task is ${b.notWoken === 'complete' ? 'COMPLETE' : 'not running'}, so no turn was started and it does not know yet.${said ? ` ${said}` : ''}`,
      `Nothing to wait for. If it must act on this answer, task_start ${who} with the answer in the message${b.notWoken === 'complete' ? ' (it reopens)' : ''}. Do NOT resend.`,
    );
  }
  return withOutcome(
    { ...b },
    delivery === 'deferred'
      ? `Message queued for ${target}: it is parked on a human permission prompt, so the text lands after the human answers. Do NOT resend.`
        + (b.stoppedTarget ? ` ${stoppedTargetAnswerLine(b.stoppedTarget as Parameters<typeof stoppedTargetAnswerLine>[0])}` : '')
      : sentWhere(b, String(b.targetTaskId || b.taskId || target), args.force === true)
        + (b.resumed === true ? ' Its session was stopped on this host, and was started again with it.' : '')
        + (typeof b.personStoppedAt === 'string' ? ` The user stopped that session (${b.personStoppedAt}), so it is held there, not read yet: it goes in with the user's next message in it. Until then no reply comes and nothing else wakes it; do not work around the stop.` : '')
        + (waiting ? ` ${waiting}` : '') + (said ? ` ${said}` : '')
        + (b.stoppedTarget ? ` ${stoppedTargetAnswerLine(b.stoppedTarget as Parameters<typeof stoppedTargetAnswerLine>[0])}` : '')
        + (typeof b.targetDeliverable === 'string' && b.targetDeliverable && !args.in_reply_to
          ? ` Its deliverable: "${b.targetDeliverable}". If what you sent is other work, tell it to drop that and task_create it.`
          : ''),
    (args.in_reply_to && (Array.isArray(args.not_done) ? args.not_done.length > 0 : typeof args.not_done === 'string' && args.not_done.trim() !== '')
      ? 'Marked Partial: the Board and the Brief list what is not done. ' : '')
    + (typeof b.requestId === 'string' && b.requestId
      ? `You asked for a reply (${b.requestId}). ${REPLY_ARRIVES_HINT}`
      : args.in_reply_to ? REPLY_ARRIVES_HINT : NO_REPLY_ASKED)
      + (typeof b.sameAnswerAs === 'string' && b.sameAnswerAs
        ? (b.sameAnswerAs === b.repliedTo
          ? ` These are the same words you already answered ${b.repliedTo} with: they were not delivered again.`
          : ` These are the same words as your answer to ${b.sameAnswerAs}, which its asker already has: ${b.repliedTo} is settled by it too, and the asker read one line naming it, not the answer twice.`)
        : '')
      + (Array.isArray(b.answered) && b.answered.length > 1
        ? ` This one answer settled ${b.answered.length} requests (${b.answered.join(', ')}); each asker reads it once. Do not answer them again one by one.`
        : '')
      + (Array.isArray(b.notAnswered) && b.notAnswered.length
        ? ` It did NOT settle ${b.notAnswered.join(', ')}${b.notAnsweredWhy ? ` (${b.notAnsweredWhy})` : ''}: send the answer again with in_reply_to ${JSON.stringify(b.notAnswered)} only.`
        : '')
      // Relayed with no word back in time (a host's away answer, replica/away-replies.ts): it may be there.
      + (Array.isArray(b.mayHaveGone) && b.mayHaveGone.length
        ? ` The answer to ${b.mayHaveGone.join(', ')} was sent through the cloud companion but no word came back in time: it may have been delivered. Do NOT send it again for ${b.mayHaveGone.length === 1 ? 'it' : 'them'}.`
        : '')
      // Settled by another call (a host's away answer: already answered, or on its way): never sent again.
      + (Array.isArray(b.alreadyAnswered) && b.alreadyAnswered.length
        ? ` ${b.alreadyAnswered.join(', ')} already had an answer from this host (sent, or on its way, by another call), so this one was not sent for ${b.alreadyAnswered.length === 1 ? 'it' : 'them'}. Do NOT send it again for ${b.alreadyAnswered.length === 1 ? 'it' : 'them'}.`
        : '')
      + (Array.isArray(b.answeredFor) && b.answeredFor.length
        ? ` It answered ${b.answeredFor.join(', ')} too, so it went straight to the original asker (${b.targetTaskId || target}); the task that handed it to you got one line saying so.`
        : '')
      + (b.withdrawn === true ? ' The user withdrew this ask for good; Walnut recorded the withdrawal and told the task.'
        : args.answers_ask === true ? ' It answers that task\'s ask of the user: Walnut took it off the user\'s Needs you and told the task.' : '')
      + (typeof b.openAsk === 'string' && b.openAsk
        ? ` That task still asks the user: "${b.openAsk.replace(/\s+/g, ' ').slice(0, 160)}". If your message decides it, send one more short line with answers_ask: true naming the answer: only that takes it off the user's Needs you, and without it the user is asked again.`
        : '')
      + (Array.isArray(b.handedOn) && b.handedOn.length ? ` Handed on: ${b.handedOn.join(', ')} now wait for this task's answer, which goes straight to their asker; you read one line. Handed to several tasks, each answer comes to you: combine them and answer.` : '')
      + (Array.isArray(b.handOnRefused) && b.handOnRefused.length
        ? ` Not handed on: ${(b.handOnRefused as { id: string; reason: string }[]).map((r) => `${r.id} (${r.reason})`).join(', ')}.`
        : '')
      + (b.thread_handoff ? ` ${handOffLine(b.thread_handoff as HandOffResult)}` : ''),
  );
}

defineOp({
  ...getOp('task_start')!,
  name: 'session_start',
  deprecated: 'Use task_start with id instead of task.',
  input: { task: z.string().min(1), ...TASK_START_INPUT },
  handler: async ({ task, ...body }, call) => startTask(String(task), body, call),
});

defineOp({
  ...getOp('task_send')!,
  name: 'session_send',
  deprecated: 'Use task_send with the task id.',
});

/** The route's own ceiling on the text rows one page reaches back for (TRANSCRIPT_VISIBLE_MAX). */
const TRANSCRIPT_LIMIT_MAX = 200;

/**
 * Where the page before a cut conversation starts. The answer must carry this cursor: a reader looking
 * for older words otherwise sees only the newest rows, with no way back, though the route pages
 * (`before`), and a session that has compacted no longer holds those words itself.
 */
export function olderPage(taskId: unknown, history: Record<string, unknown>): { older?: { before: string; before_id?: string; how: string } } {
  const r0 = (history.messages as Array<Record<string, unknown>> | undefined)?.find((r) => typeof r.timestamp === 'string');
  // The first row's place: its time, and its id when the rows carry them (the route's ids=1).
  const first = r0 ? { before: r0.timestamp as string, ...(typeof r0.msgId === 'string' ? { beforeId: r0.msgId } : {}) } : undefined;
  if (history.truncated !== true || !first) return {};
  const at = cursorArgs(first);
  return { older: { ...at, how: `walnut tools call task_history '${JSON.stringify({ id: taskId, ...at })}'` } };
}

/**
 * How long task_history waits on the page before a cut one to learn whether anything after `since`
 * is still unread. The newest page already had up to 5 s (the route's FRESH_READ_DEADLINE_MS), and
 * this check is only a hint: past it the answer says older rows may exist.
 */
const OLDER_CHECK_MS = 2_500;
/** How long task_history's caller waits for it (the op's timeout, every self-call's too). */
const HISTORY_CALL_MS = 30_000;
/**
 * What task_history may spend in all before it answers: under the 20 s a session's call
 * relayed by its host's daemon waits by default (gateway-core.ts GATEWAY_HUB_TIMEOUT_MS).
 */
const HISTORY_BUDGET_MS = 18_000;
/**
 * How long the route may build an older page for task_history (`wait=`). An older page has
 * no saved copy, and the phone's 5 s missed for agents paging many whale JSONLs on one host
 * at once (2026-11-19 and 11-20: 37 and 41 x 503 in one run, those histories lost). It is all of
 * what is left of HISTORY_BUDGET_MS but this margin: a shorter wait and a second ask in the last 3 s
 * gave up its place in the route's queue, and left the route working for a caller already gone
 * (2026-12-30: 16 of one agent's pages never came, each asked twice).
 */
const PAGE_ANSWER_MARGIN_MS = 500;
/** Least time left worth one more read of an older page that missed its deadline. */
const PAGE_RETRY_MIN_MS = 1_000;

/** The route's answer for an older page it could not build in time (its build goes on: retryAfter). */
export function isPageMiss(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown; retryAfterMs?: unknown } | null;
  return e?.status === 503 && e.code === 'page_unavailable' && typeof e.retryAfterMs === 'number';
}

/** `work`, or `fallback` when it is not settled within `ms`. */
export function withinMs<T>(ms: number, work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clock = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  work.catch(() => { /* the race below reports it */ });
  return Promise.race([work, clock]).finally(() => clearTimeout(timer));
}

/** The line a reader sees when the live read was slow and the saved copy answered instead. */
export function degradedLine(marks: Array<Record<string, unknown>>): string {
  const ages = marks.map((m) => (typeof m.ageSeconds === 'number' ? m.ageSeconds : null));
  const known = ages.filter((a): a is number => a !== null);
  const age = known.length ? Math.max(...known) : null;
  const shown = age === null ? 'of unknown age' : age < 90 ? `${age} s old` : age < 5400 ? `${Math.round(age / 60)} min old` : `${Math.round(age / 3600)} h old`;
  const why = marks.some((m) => m.reason === 'source_failed') ? 'could not be read' : 'was too slow to answer in time';
  return `The live read of this conversation ${why}, so this is the saved copy (${shown}; savedAt says when). `
    + 'Newer rows may be missing. Read again in a minute: the live read keeps going and warms the copy.';
}

defineOp({
  name: 'task_history',
  title: 'Read a task conversation',
  description: 'Read the current conversation for a task, using the same task id as task_get and task_send. '
    + 'A placeholder returns not_started and no messages. No separate session lookup is needed. '
    + 'A task that switched engines holds earlier sessions too (listed in `sessions`); all:true reads every one of them in order. '
    + 'A long conversation comes back as its newest part (`truncated: true`); `older.before` (with `older.before_id`, pass both) is where '
    + 'the page before it starts, so what the user said hours or days ago, compacted away in the session, is still readable. '
    + 'To skim a long task without a huge answer: compact:true keeps the messages and folds each tool call, thinking block and '
    + 'status notice to one line (the person\'s words stay whole, a long reply is clipped; `left_out` says how much it dropped); '
    + 'limit:N keeps the newest N messages; since:<ISO> only what came after a time (the last row you read; on a busy task add limit). '
    + 'Read without compact when you need a tool\'s result or a long reply in full. '
    + 'Naming none of limit, since and compact, an agent reads the newest 20 messages compact (`shown` says so); "_full": true reads the route\'s whole page.',
  input: {
    id: z.string().min(1).describe('Task id or unique prefix'),
    fresh: z.boolean().optional().describe('true: force a live transcript read on the primary box. false: never read live, '
      + 'only the saved copy (fast; limit and since then shape that copy). Unset: live only for limit or since'),
    all: z.boolean().optional().describe('Every session of the task, oldest first, not only the active one'),
    before: isoDateTime().optional()
      .describe('ISO time: the page of messages older than it (from a previous answer\'s older.before, or a time you know)'),
    before_id: z.string().regex(TRANSCRIPT_ROW_ID).optional()
      .describe('With before: older.before_id from the same answer, the row the page before ends at (exact even where rows are stamped out of time order)'),
    limit: z.number().int().min(1).max(TRANSCRIPT_LIMIT_MAX).optional()
      .describe('The newest N messages (the human\'s, other sessions\' and the assistant\'s text), with the tool calls between them'),
    since: isoDateTime().optional()
      .describe('ISO time: only rows after it (the timestamp of the last row you read)'),
    compact: z.boolean().optional()
      .describe('Short form: message text kept, each tool call and thinking block folded to one line, a total of what was left out'),
  },
  handler: async ({ id, fresh, all, before, before_id, limit, since, compact }, call) => {
    const startedAt = Date.now();
    const body = await call('GET', `/tasks/${encodeURIComponent(String(id))}`) as { task?: Record<string, unknown> };
    if (!body?.task?.id) throw new Error('Task response has no id; cannot resolve its conversation.');
    const task = body.task;
    const ids = task.session_ids;
    const sid = task.session_id || task.exec_session_id || (Array.isArray(ids) ? ids.at(-1) : undefined);
    if (!sid) {
      if (task.last_start) throw new OwnRefusalError('no_conversation', 'This task has a launch attempt but no conversation yet. Read task_get for its execution result.', { status: 409 });
      if (!Array.isArray(ids) || ids.length) throw new Error('Task conversation state is unavailable; retry task_history.');
      return { taskId: task.id, execution: { state: 'not_started' }, messages: [] };
    }
    const shape: HistoryShape = {
      ...(typeof limit === 'number' ? { limit } : {}),
      ...(since ? { since: String(since) } : {}),
      ...(compact ? { compact: true } : {}),
    };
    const shaped = Object.keys(shape).length > 0;
    // The route widens its page to hold `visible` text rows and to reach back to `since`, but only on
    // a page it builds (fresh or before); the exported tail it serves otherwise ignores both.
    // fresh:false is the caller saying the saved copy will do: no live read, whatever else it asked.
    const live = fresh === true || (fresh !== false && (shape.limit || shape.since))
    // ids=1: each row says its message, so a cut below names its place (older.before_id), not only a time.
    const query = new URLSearchParams({
      ...(live ? { fresh: '1' } : {}),
      ids: '1',
      ...(before ? { before: String(before), ...(before_id ? { beforeId: String(before_id) } : {}) } : {}),
      ...(shape.limit ? { visible: String(shape.limit) } : {}),
      ...(shape.since ? { since: shape.since } : {}),
    }).toString();
    const read = async (sessionId: string, q = query, page = !!before && q === query) => {
      const get = () => {
        const wait = Math.max(0, HISTORY_BUDGET_MS - PAGE_ANSWER_MARGIN_MS - (Date.now() - startedAt));
        const asked = page ? `${q}&wait=${wait}` : q;
        return call('GET', `/sessions/${encodeURIComponent(sessionId)}/transcript${asked ? `?${asked}` : ''}`) as Promise<Record<string, unknown> | undefined>;
      };
      let h: Record<string, unknown> | undefined;
      try {
        h = await get();
      } catch (err) {
        // An older page a route answered early for (one that waits less than it was asked) is still
        // being built, and kept for the retry (transcript-page-share.ts): ask once more in what is left.
        const left = HISTORY_BUDGET_MS - (Date.now() - startedAt);
        if (!isPageMiss(err) || left < PAGE_RETRY_MIN_MS) throw err;
        h = await withinMs(left, get(), undefined);
        if (h === undefined) throw err;
      }
      if (!h || !Array.isArray(h.messages)) throw new Error('Transcript response is incomplete; retry task_history.');
      return h;
    };
    // Earlier sessions an engine switch replaced (an older server has no such route: none). A page
    // read on from another answer (before_id) does not ask again: that answer listed them, and a
    // reader paging through a day sent this once per page (2026-12-23: 1,798 in 12 minutes). A bare
    // `before` can be the first call, whose rows an earlier session may hold: it still lists them.
    const list = before && before_id && !all ? null : await call('GET', `/tasks/${encodeURIComponent(String(task.id))}/sessions`).catch(() => null) as
      { sessions?: Array<{ session_id: string; engine: string; model?: string | null; active?: boolean; started_at?: string | null }> } | null;
    const sessions = (list?.sessions ?? []).map((r) => ({ session_id: r.session_id, engine: r.engine, model: r.model ?? null, active: r.active === true, started_at: r.started_at ?? null }));
    if (all && sessions.length > 1) {
      let messages: Record<string, unknown>[] = [];
      const total = { cutOlder: 0, cutSince: 0, folded: { tool: 0, thinking: 0 }, clipped: 0, chars: 0 };
      const add = (r: ShapeResult) => {
        total.cutOlder += r.cutOlder; total.cutSince += r.cutSince; total.clipped += r.clipped; total.chars += r.chars;
        total.folded.tool += r.folded.tool; total.folded.thinking += r.folded.thinking;
      };
      // Read side by side: each read has the route's own deadline, and in a row they could sum past the caller's.
      // A row id names a place in one session only: the others page by the time.
      const each = new URLSearchParams(query);
      each.delete('beforeId');
      const reads = await Promise.all(sessions.map((r) => read(r.session_id, each.toString(), !!before).catch((err) => ({ messages: [] as unknown[], unread: err instanceof Error ? err.message : String(err) } as Record<string, unknown>))));
      const degradedOnes: Array<Record<string, unknown>> = [];
      for (const [i, r] of sessions.entries()) {
        const h = reads[i];
        // Said, never drawn as a session with nothing in it: the reader would take its rows for not there.
        if (h.unread !== undefined) {
          messages.push({ role: 'system', kind: 'notification', text: `Session on ${r.engine}: ${r.session_id} could not be read, so its messages are missing here (${String(h.unread)})` });
          continue;
        }
        if (h.degraded) degradedOnes.push({ session_id: r.session_id, ...(h.degraded as Record<string, unknown>) });
        let rows = hisRowsOwn(h.messages as Record<string, unknown>[]);
        if (shaped) {
          const one = shapeHistory(rows, { since: shape.since, compact: shape.compact });
          add(one);
          rows = one.messages;
          if (shape.since && rows.length === 0) continue;
        }
        messages.push({ role: 'system', kind: 'notification', text: `Session on ${r.engine}${r.model ? ` (${r.model})` : ''}${r.active ? ', the active one' : ''}: ${r.session_id}` });
        messages.push(...rows);
      }
      let olderAll: { older: { before: string; how: string } } | undefined;
      if (shaped && shape.limit) {
        // By time across the sessions, each kept session with its header (history-time-cut.ts).
        const cut = shapeHistory(messages, { limit: shape.limit });
        add(cut);
        messages = cut.messages;
        // The rows the limit left out are read back from the cut's time, the same way as one session's.
        if (cut.cutOlder > 0 && cut.before) {
          olderAll = { older: { before: cut.before, how: `walnut tools call task_history '${JSON.stringify({ id: task.id, all: true, ...shape, before: cut.before })}'` } };
        }
      }
      return {
        taskId: task.id, sessions, messages, ...(olderAll ?? {}),
        ...(degradedOnes.length ? { degraded: degradedOnes, degraded_note: degradedLine(degradedOnes) } : {}),
        ...(shaped ? { left_out: { ...total, note: leftOutLine(total, false) } } : {}),
      };
    }
    // sinceReached is the route telling this op about its page; the answer says it as `older`.
    const { sinceReached: reached, ...history } = await read(String(sid));
    const degraded = history.degraded as Record<string, unknown> | undefined;
    const degradedNote = degraded ? { degraded_note: degradedLine([degraded]) } : {};
    if (!shaped) return { ...history, messages: hisRowsOwn(history.messages as Record<string, unknown>[]), ...degradedNote, taskId: task.id, ...(sessions.length > 1 ? { sessions } : {}), ...olderPage(task.id, history) };
    const out = shapeHistory(history.messages as Record<string, unknown>[], shape);
    // The page before: where the cut was, else where the route's page starts (its first row's place).
    const first = out.before !== undefined ? olderCursor(out) : olderCursor({ messages: history.messages as Record<string, unknown>[] });
    let older = out.cutOlder > 0;
    if (!older && history.truncated === true && first) {
      // The route's page reaches back to the first row at or after `since`, so a cut page that
      // holds nothing at or before it may have stopped there (since reached) or at its own ceiling.
      // The page before it says which: anything in it after `since` is still unread.
      const after = shape.since ? Date.parse(shape.since) : -Infinity;
      // A saved copy answered because the live read was slow: the page before it would be slow too.
      // fresh:false asked for no live read, and the page before is one. What is left of the
      // caller's 10 s bounds the check; with too little left, older rows may exist.
      const left = Math.min(OLDER_CHECK_MS, HISTORY_BUDGET_MS - (Date.now() - startedAt));
      // A page the route built with `since` says itself whether it reached it (sinceReached): no
      // second read. Only an answer without it (a saved copy, an older server) asks the page before.
      older = out.cutSince > 0 ? false : typeof reached === 'boolean' && shape.since ? !reached
        : !shape.since || degraded !== undefined || fresh === false || left <= 0 || await withinMs(left,
        read(String(sid), new URLSearchParams({ ids: '1', before: first.before, ...(first.beforeId ? { beforeId: first.beforeId } : {}) }).toString())
          .then((h) => (h.messages as Array<{ timestamp?: unknown }>).some((r) => typeof r.timestamp === 'string' && Date.parse(r.timestamp) > after)),
        true).catch(() => true);
    }
    const { cutOlder, cutSince, folded, clipped, chars } = out;
    const paged = older && first !== undefined;
    return {
      ...history,
      ...degradedNote,
      messages: out.messages,
      truncated: paged,
      taskId: task.id,
      ...(sessions.length > 1 ? { sessions } : {}),
      ...(paged ? { older: { ...cursorArgs(first), how: `walnut tools call task_history '${JSON.stringify({ id: task.id, ...shape, ...cursorArgs(first) })}'` } } : {}),
      left_out: { cutOlder, cutSince, folded, clipped, chars, note: leftOutLine(out, paged) },
    };
  },
  timeoutMs: HISTORY_CALL_MS,
  answer: TASK_HISTORY_ANSWER,
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'request_get',
  title: 'Read a reply-request status',
  description:
    'Status of one expect_reply request (rq-…): pending | replied | notified | expired. ' +
    'Prefer NOT polling this — replies and fallback notifications arrive in your session automatically; ' +
    '`walnut wait rq-…` does the waiting for you when you truly cannot continue without the answer.',
  input: {
    id: z.string().regex(/^rq-[a-f0-9]{6,}$/).describe('Request id returned by task_create, task_start, or task_send'),
  },
  bind: { method: 'GET', path: '/requests/:id' },
  mapResult: ({ body }) => {
    const request = ((body as { request?: unknown } | undefined)?.request ?? body ?? {}) as
      { status?: unknown; id?: unknown };
    const delivery = (body as { delivery?: { state?: unknown } } | undefined)?.delivery;
    const status = typeof request.status === 'string' ? request.status : 'unknown';
    const pending = status === 'pending';
    // The asked message has not gone in yet (a host that did not take it in time).
    const waiting = delivery?.state === 'waiting' ? deliveryWaitLine(delivery, request.id) : '';
    const parked = delivery?.state === 'parked'
      ? `Your message was set aside before it reached that session (${String((delivery as { reason?: unknown }).reason ?? 'parked')}); it goes only if the user retries it there.` : '';
    const failed = delivery?.state === 'turn_failed' ? turnFailedLine(delivery) : '';
    // An overdue request is still open until a reply settles it.
    const open = pending || status === 'expired';
    return withOutcome(
      { ...(body as Record<string, unknown> ?? {}) },
      waiting
        ? `${pending ? 'Still pending' : 'Overdue, still open'}, and your message has not reached that session yet. ${waiting}`
        : parked || failed ? `${pending ? 'Still pending' : 'Overdue, still open'}. ${parked || failed}`
        : pending
        ? `Still pending: the other session has not answered yet${delivery?.state === 'queued' ? ' (your message is queued for it)' : ''}. Pending means "not settled", never "failed".`
        : `This request is ${status}; nothing is waiting on it any more.`,
      open
        ? 'Do not poll this. Carry on with your own work: the answer arrives in your session on its own, '
          + 'and `walnut wait <rq-id>` blocks for you if you truly cannot continue.'
        : 'Nothing else is required.',
    );
  },
  tags: { readonly: true, remote: 'allow' },
});

/** Where a note held by the call (task_send wake=false) stands now (op-calls-v1.ts `held_note`). */
function heldNoteLine(raw: unknown): string {
  const n = (raw && typeof raw === 'object' ? raw : null) as { state?: unknown; at?: unknown; why?: unknown; message_id?: unknown; row?: unknown; sender_told?: unknown } | null;
  if (!n) return '';
  const at = typeof n.at === 'string' ? ` (${n.at})` : '';
  const told = typeof n.sender_told === 'string' ? ` Its sender: ${n.sender_told}.` : '';
  if (n.state === 'waiting') return `Its note waits to ride its target's next message, or to go on its own within 15 minutes (a task held for the user: in a turn that moves nothing on its board)${at}: it starts no turn at once, and no reply comes${typeof n.why === 'string' ? ` (${n.why})` : ''}.${told}`;
  if (n.state === 'delivered') return `Its note rode its target's next message${typeof n.row === 'string' ? `, queued message ${n.row}` : ''}${at}.`;
  if (n.state === 'dropped') return `Its note was dropped before reaching its target${at}: ${String(n.why ?? 'no reason recorded')}. Send it again if it still matters.${told}`;
  return `This server holds no record of where its note (${String(n.message_id ?? '')}) went: it was held more than 7 days ago, or by an older Walnut that kept such notes in memory only.`;
}

defineOp({
  name: 'op_result',
  title: 'Read what an op call did, by its call id',
  description:
    'When an op call got no answer back (`hub_timeout`, a timeout, a dropped connection), the `walnut` CLI and the MCP '
    + 'server print its call id (oc-…). This reads what that call did on the Walnut server: running, done (with the '
    + 'answer it would have given), lost (its own write got no answer: `writes` says what applied), applied (the call '
    + 'is no longer held but its writes are), or unknown (it never reached the server, or only read: nothing was '
    + 'written). To run a call again safely, send the same arguments with "_call_id":"oc-…": it runs at most once.',
  input: {
    call_id: z.string().regex(/^oc-[A-Za-z0-9_-]{8,48}$/).describe('The call id (oc-…) the CLI or the MCP server printed'),
  },
  bind: { method: 'GET', path: '/op-calls/:call_id' },
  mapResult: ({ body }) => {
    const b = (body ?? {}) as Record<string, unknown>;
    const id = String(b.call_id ?? '');
    const op = typeof b.op === 'string' ? b.op : 'the op';
    const writes = Array.isArray(b.writes) ? b.writes.length : 0;
    const again = `To run it again, send the same arguments with "_call_id":"${id}": it runs at most once.`;
    const outcome = b.state === 'running'
      ? `${op} is still running on the Walnut server. Do not run it again.`
      : b.state === 'done'
        ? (b.not_kept ? `${op} ran${b.ok ? ' and succeeded' : ' and failed'}, but its answer was not kept (${String(b.not_kept)}).`
          : b.answer_withheld ? `${op} ran${b.ok ? ' and succeeded' : ' and failed'}; its answer goes only to the session that made the call.`
            : b.ok ? `${op} ran and succeeded: \`result\` is the answer it gave.` : `${op} ran and failed: ${String(b.message ?? '')}`)
        : b.state === 'lost' && b.own_run_id === true
          ? `${op} went out under its job_id ${String(b.job_id ?? '')}, and its answer got lost: its run is the host's to tell, not this server's (no write of it is counted here).`
        : b.state === 'lost'
          ? `${op} ran, but its own write to the server's API got no answer: ${writes ? `${writes} write(s) below applied` : 'nothing it wrote is recorded'}.`
          : b.state === 'cut'
            ? `${op} was still writing when the Walnut server restarted: a write of it may have been saved in part, in full or not at all (see \`writes\`, outcome "cut"). It was not run again, and a copy under this call id is refused.`
          : b.state === 'applied'
            ? `The server no longer holds this call, but ${writes} write(s) of it applied: see \`writes\`, each with its answer.`
            : 'This server has no record of the call: it never reached the server, or it only read. Nothing it would write was applied by this server run; a call that left before `held_since` may have run on an earlier run of the server.';
    const note = heldNoteLine(b.held_note);
    const ownRun = b.own_run_id === true && typeof b.job_id === 'string'
    const next = ownRun && b.state === 'lost'
      ? `Read the run with host_exec_read (host, job_id "${String(b.job_id)}"), or send the same call again with the same job_id and "_call_id":"${id}": a second run never starts.`
      : b.state === 'running'
      ? `Carry on with other work and read it again in a minute (op_result {"call_id":"${id}"}).`
      : b.state === 'done'
        ? (b.not_kept ? `To get its answer, run it again with "_call_id":"${id}": a write it made is not repeated.` : 'Nothing else is required: do not send it again.')
        : b.state === 'unknown'
          ? `Run it again. ${again}`
          : b.state === 'cut'
            ? 'Check what it changed (read the task, note or thread it wrote); if something is missing, make the change again as a new call, without "_call_id".'
          : `If it must run again, the writes that applied are not repeated. ${again}`;
    return withOutcome({ ...b }, note ? `${outcome} ${note}` : outcome, next);
  },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'message_send_now',
  title: 'Send a queued message now',
  description:
    'A message you sent whose target\'s host did not take it in time (task_send says so; request_get says it has '
    + 'not reached that session yet, with the next try) waits in that queue, and Walnut sends it again by itself. '
    + 'This sends it now, the way the Send now button on the user\'s bubble does: the same queued message, never a '
    + 'second copy. Pass the request id (rq-…) or the message id (qm-…). A message that already went in is not sent '
    + 'again, and one set aside (the user stopped that session) stays for the user\'s Retry.',
  input: {
    id: z.string().regex(/^(rq-[a-f0-9]{6,}|qm-[A-Za-z0-9-]{1,64})$/).describe('The request id (rq-…) or the queued message id (qm-…)'),
    interrupt: z.boolean().optional().describe('Stop the session\'s running turn first, so the message goes out in a fresh one (what the phone\'s Interrupt & send now does). Leave it out to wait for the turn to end.'),
  },
  bind: { method: 'POST', path: '/messages/:id/send-now' },
  mapResult: ({ body }) => {
    return withOutcome(
      { ...(body as Record<string, unknown> ?? {}) },
      'Sent again now: the queued message goes to its session. If its host is still slow, request_get shows the next try.',
      'Do not send the text again. The reply, if you asked for one, arrives in your session.',
    );
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'app_state',
  title: 'What the App beside you shows',
  description:
    'The live state a plugin App shares about your task, whole: for example the code typed in its editor (saved or not), ' +
    'the last test run, a timer. Messages into your session already carry what changed since you last read it ' +
    '(a <walnut-message kind="app-state"> note); call this when you need all of it. `briefs` names what an App gave you alone ' +
    '(a rubric, notes, a reference) without its text: that comes whole as a note ahead of your next message, and is never to be quoted to the person unless the App\'s rules allow it. ' +
    'Read-only; it never changes the App.',
  input: {},
  bind: { method: 'GET', path: '/me/app-state' },
  mapResult: ({ body }) => {
    const read = (body ?? {}) as { states?: unknown[]; briefs?: unknown[] };
    const count = Array.isArray(read.states) ? read.states.length : 0;
    const briefs = Array.isArray(read.briefs) ? read.briefs.length : 0;
    const shared = count === 1 ? 'One App shares state about your task.' : count ? `${count} Apps share state about your task.` : 'No App shares state about your task.';
    // An App's state is plugin-written data (what it shows can come from outside Walnut): the session
    // reads each one framed, as in its notes (core/sessions/app-state.ts framedState). The App's label
    // and note are the plugin's own words and stay beside it.
    const states = Array.isArray(read.states) ? read.states.map((raw) => {
      const s = (raw ?? {}) as { label?: unknown; state?: unknown }
      return { ...s, state: frameOutsideData({ source: 'app state', attrs: { app: String(s.label ?? '') } }, s.state ?? {}) }
    }) : read.states
    return withOutcome(
      { ...read, states },
      briefs ? `${shared} ${briefs === 1 ? 'One App brief is' : `${briefs} App briefs are`} for you alone; its text comes as a note ahead of your next message.` : shared,
      count || briefs ? 'Later messages carry only what changes after this read.' : 'Nothing else is required.',
    );
  },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'open_items',
  title: 'What is still open for your task',
  description:
    'Unfinished subtasks of your task, replies you are still waiting for, requests to you that you have not answered, ' +
    'the user\'s messages in your chat you have not answered yet, ' +
    'and where your task stands now (project, folder, leader). Walnut also puts this into your context after every compaction.',
  // A hook's call prints what a harness reads as it is: never shaped or cut.
  answer: { ...OPEN_ITEMS_ANSWER, whole_for: (args) => args.hook !== undefined || args.words !== undefined || args.full === true },
  input: {
    words: z.string().regex(/^(?:all|(?:before:|request:)?ua-[a-z0-9]{4,16})$/i).optional().describe(
      'What the user said in this task, in his own words (Walnut\'s record, which no compaction shortens): a message\'s id (ua-...) reads it whole, '
      + '"all" the newest ones, "before:ua-..." the ones before it, "request:ua-..." all of its request up to it. Read a message Walnut shows cut before you act on it'),
    hook: z.enum(['compact', 'stop']).optional().describe(
      'Set by Walnut\'s own hooks: compact = after a compaction, in the JSON shape a Claude Code SessionStart hook prints; '
      + 'stop = at a turn end, only whether a request to you or an Ask here question is still unanswered, as a Stop hook\'s block answer'),
    asked: z.string().max(4000).optional().describe('Set by the Stop hook: the Ask here thread ids your transcript was asked, comma separated'),
    answered: z.string().max(4000).optional().describe('Set by the Stop hook: the Ask here thread ids your transcript answered inside their tag, comma separated'),
    // Accepted and unread, for the Stop hook of a session started before 2026-12-24: until each of those was respawned (its next compaction does it).
    tmp_paths: z.string().max(8000).optional().describe('Sent by an older Stop hook; read by nothing'),
    last_lines: z.string().max(8000).optional().describe('Set by the Stop hook: the shape of your final text\'s last lines, with its thread card lines whole'),
    reply_lang: z.string().max(40).optional().describe('Set by the Stop hook: your final text\'s Chinese characters and Latin words, as <han>:<latin>'),
    again: z.boolean().optional().describe('Set by the Stop hook on a stop that follows a hold: only whether the reply is still in another language than the user\'s'),
    parts: z.number().int().min(1).max(INSTRUCTION_HOOK_PARTS_MAX).optional().describe(
      'Set by Walnut\'s compaction hook: your changed default instructions come in that many hooks of their own, so this one leaves them out'),
    part: z.number().int().min(1).max(INSTRUCTION_HOOK_PARTS_MAX).optional().describe(
      'Set by one of Walnut\'s compaction hooks: only that part of your changed default instructions (with `of`, how many hooks there are)'),
    of: z.number().int().min(1).max(INSTRUCTION_HOOK_PARTS_MAX).optional().describe('With part: how many such hooks there are'),
    words_parts: z.number().int().min(1).max(WORDS_HOOK_PARTS_MAX).optional().describe('Set by Walnut\'s compaction hook: the user\'s words come in that many hooks of their own'),
    words_part: z.number().int().min(1).max(WORDS_HOOK_PARTS_MAX).optional().describe('Set by one of Walnut\'s compaction hooks: only that part of the user\'s words (with `words_of`)'),
    words_of: z.number().int().min(1).max(WORDS_HOOK_PARTS_MAX).optional().describe('With words_part: how many such hooks there are'),
    more_parts: z.number().int().min(1).max(MORE_HOOK_PARTS_MAX).optional().describe('Set by Walnut\'s compaction hook: that many hooks beside it carry what it has no room for'),
    more_part: z.number().int().min(1).max(MORE_HOOK_PARTS_MAX).optional().describe('Set by one of Walnut\'s compaction hooks: only that part of what the main one had no room for (with `more_of`)'),
    more_of: z.number().int().min(1).max(MORE_HOOK_PARTS_MAX).optional().describe('With more_part: how many such hooks there are'),
    full: z.boolean().optional().describe(
      'Everything Walnut restates after a compaction, uncut (your core instructions, what is open, changed instructions, '
      + 'hints, teams, MEMORY.md), as `text`: read it when the restatement says it was cut'),
  },
  bind: { method: 'GET', path: '/me/open' },
  mapResult: ({ body, args }) => {
    const open = (body ?? {}) as Record<string, unknown>;
    const text = typeof open.text === 'string' ? open.text : '';
    // The hook's stdout becomes context: `additionalContext` when something is
    // open, and `{}` (nothing injected, no error row) when nothing is.
    if (args.hook === 'stop') {
      const stop = open.stop as { reason?: unknown; again?: unknown } | null | undefined;
      // A stop that follows a hold: only this server's own answer to `again` holds it (an older server
      // that ignores the field runs every check, and one of them could hold the turn without end).
      if (args.again === true && stop?.again !== true) return {};
      return stop && typeof stop.reason === 'string' && stop.reason ? { decision: 'block', reason: stop.reason } : {};
    }
    if (args.hook === 'compact') {
      // A part hook prints only a part the server says it is: an older server answers with the whole readback.
      const piece = open.instructionPart as { part?: unknown } | undefined;
      if (args.part !== undefined && piece?.part !== args.part) return {};
      if (args.words_part !== undefined && (open.wordsPart as { part?: unknown } | undefined)?.part !== args.words_part) return {};
      if (args.more_part !== undefined && (open.morePart as { part?: unknown } | undefined)?.part !== args.more_part) return {};
      return text ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } } : {};
    }
    if (args.words !== undefined && open.words === undefined) {
      return withOutcome({}, 'This Walnut server is older than the call: it gave no messages of the user\'s.', 'Read the conversation itself: task_history on your task, back with before.');
    }
    if (args.words !== undefined) {
      return withOutcome({ text }, 'What the user said in this task, from Walnut\'s record.', 'Act on his words, not on a summary of them.');
    }
    return withOutcome(
      { ...open },
      ['subtasks', 'waitingOn', 'askedOfYou', 'owedUser'].some((k) => Array.isArray(open[k]) && (open[k] as unknown[]).length > 0) || open.board
        ? 'These are still open for your task.' : 'Nothing is open for your task.',
      'Read one with task_get; answer a request with task_send in_reply_to.',
    );
  },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'status_check',
  title: 'Check every task\'s status against its facts',
  description:
    'Read-only. Lists every open task whose stored status (what the board, the Org page, the Brief and the phone show) '
    + 'is not what its facts say now: no status stored, a stored state the facts no longer give, a snoozed task stored '
    + 'as Needs you, or a WAITING task with nothing outside Walnut and the user armed or named. Walnut runs the same '
    + 'check every hour, re-derives the first three itself and tells a parked task its park waits on nothing.',
  input: {},
  bind: { method: 'GET', path: '/org/status-check' },
  mapResult: ({ body }) => {
    const out = (body ?? {}) as { mismatches?: unknown[] };
    const n = Array.isArray(out.mismatches) ? out.mismatches.length : 0;
    return withOutcome({ ...out }, n ? `${n} task status mismatch${n === 1 ? '' : 'es'} found.` : 'Every open task shows what its facts say.',
      n ? 'Walnut fixes its own drift on its next pass; a parked task is told to check its park.' : 'Nothing else is required.');
  },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'task_dir',
  title: 'Your task directory',
  // The whole rule rides this help, so a session spawned before it can still read it.
  description:
    'Make (when missing) and name your task\'s durable working directory on the host your session runs on, ' +
    'the same directory as `$WALNUT_TASK_DIR`. ' + WORK_PLACE_RULE.replace(/^## Where work lives\n\n/, ''),
  input: {},
  bind: { method: 'GET', path: '/me/task-dir' },
  mapResult: ({ body }) => {
    const dir = (body ?? {}) as { path?: string; host?: string; error?: string };
    if (!dir.path) return withOutcome({ ...dir }, `No task directory: ${dir.error ?? 'unknown reason'}.`, 'Put work you must keep in a durable directory, not /tmp.');
    return withOutcome(
      { ...dir },
      `Your task directory is ${dir.path}.`,
      'Keep clones, worktrees, unmerged commits, candidate builds and evidence there; only disposable files go in /tmp.',
    );
  },
  tags: { readonly: true, remote: 'allow' },
});

/** The call that reads more of a skill: its name and the part asked for. */
const skillAgain = (args: Record<string, unknown>) => (more: Record<string, unknown>) => `skill_read ${JSON.stringify({ dirName: args.dirName, ...more })}`

defineOp({
  name: 'skill_read',
  title: 'Read a Walnut skill',
  description:
    'Read one skill body on demand by its directory name. Use this when the operating contract names a skill, such as ' +
    '`walnut-self-knowledge`; do not load every skill into the prompt. A long skill comes in pages: `page` names its sections and ' +
    'the call that reads on (`offset`, or `section` by heading).',
  input: {
    dirName: z.string().min(1).regex(/^[A-Za-z0-9._-]+$/).describe('Skill directory name'),
    ...DOC_PART_INPUT,
  },
  handler: async (args, call, caller) => {
    const body = await call('GET', `/skills/${encodeURIComponent(String(args.dirName))}`)
    // Asked for a part: every caller gets that part, an agent's built for its cap. Asked for none: an agent gets the first page (answer.shape).
    return askedPart(args) ? pagedResult(body, 'skill.content', args, skillAgain(args), { fit: caller?.answer }) : body
  },
  // A skill is a document an agent reads to do its work: pages up to the document cap (doc-page.ts).
  // 2026-11-21: p95 32,500 characters, and up to 4.6 MB through the CLI.
  answer: {
    kind: 'content', max: DOC_ANSWER_MAX_CHARS,
    shape: ({ result, args, max, surface }) => pageOnce(result, () => pagedResult(result, 'skill.content', args, skillAgain(args), { fit: { max, surface } })),
  },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'project_metadata_get',
  title: 'Get project settings',
  description:
    'Read one project\'s registry metadata, including default_cwd, default_host and claude_plugins_off. ' +
    'This is not the project rename or merge operation.',
  input: {
    name: z.string().min(1).describe('Project name; `Inbox` holds the Inbox\'s own settings'),
  },
  bind: { method: 'GET', path: '/projects/:name/metadata' },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'project_metadata_update',
  title: 'Update project settings',
  description:
    'Merge execution defaults into one project registry row: default_cwd, default_host, and the ' +
    'launch defaults a new task of the project starts on when its start names none (default_engine, ' +
    'default_model of that engine, default_mode) and default_effort, the reasoning effort of its Claude Code ' +
    'sessions. A start that names its own engine, model, effort or mode wins; ' +
    'unset values fall back to the global defaults (Settings > Sessions; unset there = Claude Code decides). claude_plugins_off lists Claude Code plugins ' +
    '(name@marketplace) the project\'s Claude Code sessions start without, so their skills, agents and ' +
    'MCP servers stay out of each request; the user\'s own plugin settings are not changed. ' +
    'isolated_workspace says whether the project\'s code tasks start in an isolated workspace by default (on, off, or null to follow the global setting). ' +
    'workspace_source says where a new task of the project gets its code: a workspace provider, the folder it is made from, and its default inputs. ' +
    'Do not use project rename or merge for settings.',
  input: {
    name: z.string().min(1).describe('Project name; `Inbox` holds the Inbox\'s own settings'),
    default_cwd: z.string().nullable().optional().describe('Absolute default working directory; null clears it'),
    default_host: z.string().nullable().optional().describe('Default execution host alias; null clears it'),
    default_engine: z.enum(SESSION_ENGINE_IDS).nullable().optional().describe('Default coding engine for new tasks; null clears it (and its model)'),
    default_model: z.string().nullable().optional().describe('Default model id of default_engine; needs default_engine; null clears it'),
    default_mode: z.enum(SESSION_MODE_IDS).nullable().optional().describe('Default permission mode for new tasks; null clears it'),
    default_effort: z.enum(SESSION_EFFORT_IDS as [typeof SESSION_EFFORT_IDS[number], ...typeof SESSION_EFFORT_IDS[number][]]).nullable().optional().describe('Default reasoning effort of the project\'s Claude Code sessions (also on a restart or resume of a session that has none of its own); null clears it'),
    isolated_workspace: z.enum(['on', 'off']).nullable().optional().describe('on: a new task of this project whose folder is a repository starts in its own isolated workspace (a git worktree, or a workspace plugin\'s); off: in the folder itself; null follows the global setting (Settings > Experimental)'),
    workspace_source: z.object({
      provider: z.string().min(1).describe('A workspace provider id (workspace_providers lists them), or "auto" for the one that claims the folder'),
      anchor: z.string().optional().describe('Absolute folder on the project\'s host the workspace is made from; absent uses default_cwd'),
      inputs: z.record(z.string(), z.unknown()).optional().describe('The provider\'s input values used by default (an array field holds the favourites)'),
    }).strict().nullable().optional().describe('Where a new task of this project gets its code; null clears it'),
    claude_plugins_off: z.array(z.string().min(1).max(CLAUDE_PLUGIN_ID_MAX_CHARS).regex(/^\s*[^\s@]+@[^\s@]+\s*$/))
      .max(CLAUDE_PLUGINS_OFF_MAX_ITEMS).nullable().optional()
      .describe('Claude Code plugin ids (name@marketplace) this project\'s Claude Code sessions leave out; [] or null clears it'),
  },
  handler: async (args, call) => {
    const { name, ...body } = args;
    if (Object.values(body).every((v) => v === undefined)) {
      throw badInput('project_metadata_update needs one of default_cwd, default_host, default_engine, default_model, default_effort, default_mode, isolated_workspace, workspace_source, claude_plugins_off');
    }
    return call('PUT', `/projects/${encodeURIComponent(String(name))}/metadata`, body);
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

// ── Project tracking note ────────────────────────────────────────────────────
//
// The tracking note is ONE note per project (`Projects/<folded name>/Tracking.md`)
// whose location is recorded in `task_projects.metadata.tracking_note`. Two ops
// rather than plain note_read/note_write, because BOTH halves of that sentence are
// server rules: the name folding (src/core/tracking-note.ts, shared with
// ask-agent's projectSafeName) and "the metadata key is the authority". A model
// guessing the path would quietly create a second note beside the real one.

/** Did a note read fail because the note isn't there (vs. a real failure)? */
function isNoteMissing(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /not_found|404|Note not found|cannot resolve note reference/i.test(message);
}

/** The project's canonical spelling + its current metadata blob. */
async function projectRow(project: string, call: OpCall): Promise<{ name: string; metadata: Record<string, unknown> }> {
  const body = await call('GET', `/projects/${encodeURIComponent(project)}/metadata`) as
    { name?: unknown; metadata?: unknown } | undefined;
  const name = typeof body?.name === 'string' && body.name ? body.name : project;
  const metadata = body?.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
    ? body.metadata as Record<string, unknown>
    : {};
  return { name, metadata };
}

/** The recorded tracking-note path for a project, or '' when it has none. */
function recordedTrackingPath(metadata: Record<string, unknown>): string {
  const value = metadata.tracking_note;
  return typeof value === 'string' ? value.trim() : '';
}

defineOp({
  name: 'project_tracking_get',
  title: 'Read a project\'s tracking note',
  description:
    'Read the tracking note of ONE project — the living note that carries its status, workstreams, '
    + 'open questions and log. Answers { path, content, contentHash, updatedAt }, or { path: null } '
    + 'when the project has no tracking note yet (call project_tracking_ensure to create it). '
    + 'Use this instead of guessing a note path: the path is derived from the project name by a '
    + 'server rule, and a guess creates a SECOND note beside the real one. Keep the contentHash — '
    + 'any edit to the Workstreams table must pass it to note_edit so a human editing the note at '
    + 'the same moment wins with a conflict instead of being overwritten.',
  input: {
    project: z.string().min(1).describe('Project name (exact, case-insensitive); Inbox has no tracking note'),
  },
  handler: async (args, call) => {
    const project = String(args.project ?? '').trim();
    if (isInboxProject(project)) return { path: null, reason: 'The Inbox has no tracking note.' };
    const { readNote } = await import('./core.js');
    const row = await projectRow(project, call);
    const recorded = recordedTrackingPath(row.metadata);
    if (!recorded) {
      return {
        project: row.name,
        path: null,
        reason: `Project "${row.name}" has no tracking note yet (no metadata.tracking_note). `
          + 'project_tracking_ensure creates it, with the skeleton, in one call.',
      };
    }
    try {
      // readNote is note_read's own helper, so a tracking note is read exactly the
      // way every other note is. Its title fallback is path-scoped (it matches
      // `%/<the full path>.md`), so it can never hand back another project's note.
      const note = await readNote({ path: recorded }, call);
      return {
        project: row.name,
        path: note.path,
        content: note.content,
        contentHash: note.contentHash,
        updatedAt: note.updatedAt,
      };
    } catch (err) {
      if (!isNoteMissing(err)) throw err;
      return {
        project: row.name,
        path: null,
        reason: `metadata.tracking_note points at "${recorded}", which is no longer in the vault `
          + '(the human deleted or moved it). project_tracking_ensure writes a fresh skeleton there.',
      };
    }
  },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'project_tracking_ensure',
  title: 'Create a project\'s tracking note if it has none',
  description:
    'Make sure ONE project has ONE tracking note, and that the registry points at it. Writes the '
    + 'skeleton (status / workstreams / open questions / log) when the project has no note, ADOPTS an '
    + 'existing note at that path instead of overwriting it, and records the path in '
    + 'task_projects.metadata.tracking_note. Idempotent: call it before the first edit of a run and it '
    + 'does nothing when the note is already there. The Inbox is refused (it keeps no tracking note). '
    + 'Answers { path, created, adopted } — then edit the note with note_edit, never note_write.',
  input: {
    project: z.string().min(1).describe('Project name (exact, case-insensitive); Inbox is refused'),
  },
  handler: async (args, call) => {
    const project = String(args.project ?? '').trim();
    // Refused HERE, before anything is written: the Inbox keeps no tracking note
    // (trackingNotePathFor has no path for it), and a note written first would be an orphan.
    if (isInboxProject(project)) throw badInput('The Inbox keeps no tracking note: pass another project name.');

    const { readNote } = await import('./core.js');
    const { TRACKING_SKELETON, trackingNotePathFor } = await import('../core/tracking-note.js');
    const row = await projectRow(project, call);
    const recorded = recordedTrackingPath(row.metadata);
    // The recorded key wins: ensure never MOVES a note that is already claimed,
    // even when the derived path has since changed (a rename leaves the note put).
    const notePath = recorded || trackingNotePathFor(row.name);
    if (!notePath) {
      throw badInput(
        `Project "${row.name}" cannot have a tracking note: its name folds to nothing usable as a `
        + 'folder. Skip it — do not invent a path.',
      );
    }

    let existing: { path: string; contentHash: string; updatedAt?: string } | null = null;
    try {
      existing = await readNote({ path: notePath }, call);
    } catch (err) {
      if (!isNoteMissing(err)) throw err;
    }

    // Metadata BEFORE the note: a refused write (Inbox, a deleted/tombstoned
    // project) must leave nothing behind, and a stray note in the user's vault is
    // theirs to clean up by hand. The opposite order's failure mode — a key
    // pointing at a note that isn't there yet — is a state the pane already
    // renders honestly and a second ensure repairs.
    if (recorded !== notePath) {
      await call('PUT', `/projects/${encodeURIComponent(row.name)}/metadata`, { tracking_note: notePath });
    }

    if (existing) {
      return {
        project: row.name,
        path: existing.path,
        created: false,
        // Adopted = a note was already sitting at that path and the registry did
        // not know about it. Its content is left exactly as the human wrote it.
        adopted: !recorded,
        contentHash: existing.contentHash,
        updatedAt: existing.updatedAt,
      };
    }

    const content = TRACKING_SKELETON(row.name, new Date().toISOString());
    try {
      const created = await call('POST', '/notes', { path: notePath, content }) as
        { path?: unknown; contentHash?: unknown; updatedAt?: unknown } | undefined;
      return {
        project: row.name,
        path: typeof created?.path === 'string' ? created.path : notePath,
        created: true,
        adopted: false,
        contentHash: typeof created?.contentHash === 'string' ? created.contentHash : undefined,
        updatedAt: typeof created?.updatedAt === 'string' ? created.updatedAt : undefined,
      };
    } catch (err) {
      // Create-only 409: another writer won the race between the probe and here.
      // That is an adoption, not a failure — never overwrite what landed.
      const message = err instanceof Error ? err.message : String(err);
      if (!/already exists/i.test(message)) throw err;
      const note = await readNote({ path: notePath }, call);
      return { project: row.name, path: note.path, created: false, adopted: true, contentHash: note.contentHash, updatedAt: note.updatedAt };
    }
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'project_delete',
  title: 'Delete a project',
  description:
    'Delete a project. Its tasks fall back to the Inbox and the NAME IS TOMBSTONED: no background ' +
    'writer (a provider pull, a session launch, task_create with the old name) can re-create it — only an ' +
    'explicit project create re-opens it. A project claimed by a sync provider (ms-todo, jira) ' +
    'refuses a plain delete with 409, because its remote container would otherwise keep pulling the ' +
    'tasks back; pass remote=true to also delete the container on the provider side (irreversible). ' +
    'Only call this when the user explicitly asked to delete the project.',
  input: {
    name: z.string().min(1).describe('Project name (exact, case-insensitive); Inbox cannot be deleted'),
    remote: z.boolean().optional().describe(
      'Also delete the remote container (ms-todo list, …) for a provider-claimed project. Irreversible. ' +
      'Default false: a provider-claimed project then answers 409 and nothing changes'),
  },
  handler: async (args, call) => {
    const query = args.remote === true ? '?remote=1' : '';
    const result = await call('DELETE', `/projects/${encodeURIComponent(String(args.name))}${query}`) as
      Record<string, unknown> | undefined;
    const movedToInbox = typeof result?.movedToInbox === 'number' ? result.movedToInbox : 0;
    const remoteDeleted = result?.remoteDeleted === true;
    return withOutcome(
      { ...(result ?? {}) },
      `Project "${String(args.name)}" deleted${remoteDeleted ? ' here AND on the provider side' : ' (local registry)'}; `
      + `${movedToInbox} task(s) moved to the Inbox. The name is tombstoned, so a sync pull or a stale `
      + 'launcher cannot bring it back.',
      'Nothing else is required. To re-open the name later, create the project explicitly (that is the only door back).',
    );
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'task_pin_set',
  title: 'Pin or unpin a task',
  description:
    'Set whether a task appears on the user\'s pinned board. This is where the HUMAN looks, not a ' +
    'dispatch: pinning starts no session and changes no execution. Pinning is separate from focus ' +
    'tier; use task_focus_tier_set after pinning when a non-Satellite tier is needed.',
  input: {
    id: z.string().min(1).describe('Task id or unique prefix'),
    pinned: z.boolean().describe('true to pin; false to unpin'),
  },
  handler: async (args, call) => {
    const result = await call(
      args.pinned ? 'POST' : 'DELETE',
      `/focus/tasks/${encodeURIComponent(String(args.id))}`,
    ) as Record<string, unknown> | undefined;
    return withOutcome(
      { ...(result ?? {}) },
      args.pinned ? 'Task pinned. Execution is unchanged.' : 'Task unpinned. Execution is unchanged.',
      'No further action is required.',
    );
  },
  answer: TASK_PIN_SET_ANSWER,
  tags: { readonly: false, remote: 'allow' },
});

defineOp({
  name: 'task_focus_tier_set',
  title: 'Set a pinned task focus tier',
  description:
    'Move a pinned task to Focus, Satellite, Parked (wait), or a registered custom tier. A tier is ' +
    'how the board is ORDERED for the human: Focus does not dispatch, schedule, or prioritize any ' +
    'session. Satellite is represented internally by no stored focus_tier. The task must already be pinned.',
  input: {
    id: z.string().min(1).describe('Pinned task id or unique prefix'),
    tier: z.string().min(1).describe('focus, satellite, wait (Parked), or a custom tier id'),
  },
  handler: async (args, call) => {
    const result = await call(
      'PUT',
      `/focus/tasks/${encodeURIComponent(String(args.id))}/tier`,
      { tier: args.tier },
    ) as Record<string, unknown> | undefined;
    return withOutcome(
      { ...(result ?? {}) },
      `Task moved to the ${String(args.tier)} tier. Execution is unchanged.`,
      'No further action is required.',
    );
  },
  answer: TASK_FOCUS_TIER_SET_ANSWER,
  tags: { readonly: false, remote: 'allow' },
});
