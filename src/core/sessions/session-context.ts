/**
 * Build a system-prompt context block for Walnut-managed coding sessions.
 *
 * INTENTIONALLY MINIMAL (emptied 2026-06-18; rebuilt as a short identity note).
 *
 * Walnut used to inject a large, mostly-static context block into every
 * `claude -p` session's system prompt: task metadata, description, summary,
 * note, prior session summaries, project memory, repository context, the
 * Obsidian vault guide, and a hard-coded `<server_safety>` warning. That was
 * noise for most sessions and was removed entirely.
 *
 * What remains is the smallest thing every session should know, in order:
 *   1. WHO opened it (Walnut) and WHERE Walnut sits: the layer above the
 *      session, holding the user's board, work, memory, notes, history.
 *   2. WHAT it is working on (task title + project) when there is a task.
 *   2b. WHO asked, for a subtask: its parent task, its leader. A parent's instruction
 *      reaches the child as its first message, indistinguishable from the
 *      user's, so the line says which messages are the parent's, that they are
 *      the user's direction, that questions go back to it, and that their
 *      named reply is the way back (a child that answers only in its own chat
 *      leaves the parent reading a fallback notice instead of an answer).
 *   2c. WHAT a leader keeps: a task with open subtasks (workers, on the board)
 *      is told the user follows them on its Board, not in its chat, and which
 *      skill maintains it (walnut-board). Said at spawn because the leader's
 *      chat is the noisiest surface Walnut has, and the skill is read on demand.
 *   3. WHO the session is in that picture: the run of one task, doing the work
 *      with its own tools. This is the ONE place that says a session is how a
 *      task runs; everywhere else the work is addressed by its TASK id. The
 *      `walnut` CLI (already on PATH: the daemon writes the shim and injects
 *      WALNUT_AGENT_SOCKET/WALNUT_SESSION_ID into every spawn, native and ACP
 *      alike) reaches the layer above, and is described by name only; the CLI
 *      is self-describing (`walnut tools list`, `walnut guide` for the manual).
 *   4. Which tool splits the work. The session's own ones do (todo list,
 *      subagents, agent teams), however big the job; a Walnut task is for the
 *      user's signal only: they ask for a task, want to talk to or steer each
 *      part themselves, or need it to run where this session cannot (another
 *      host, later, after the session ends). Size alone is never the reason:
 *      "big" is a judgment the model gets wrong both ways, and every agent that
 *      had `task_create` in reach and no rule against it ended a job by filing
 *      its leftovers as tasks on the user's board. And, when the user DOES ask,
 *      where that work lands: beside the caller (project, folder, tier, host,
 *      cwd), which the server enforces (caller-placement.ts). Said here so an
 *      agent does not "help" by naming a project it guessed.
 *      A Personal AI conversation (an ask) is the dispatcher, not a worker:
 *      the user asking it for work IS the signal, so it keeps the plain
 *      "only when the user asked" line and its persona's own rules.
 *   5. Two words, two things: a "subagent" is Claude Code's Agent tool (inside
 *      the session, nothing on the board); a "subtask" or "task" is a Walnut
 *      task. Said here because the user says both, and the choice is made
 *      before any tool description is read.
 *   6. Waiting is the session's job, not the user's: when the rest of the work
 *      waits on something outside the session (a review, a merge, a deploy, a
 *      reply), it arms a trigger itself, and parks the task once only that wait is left (2026-10-04: a
 *      session finished its part, then asked the user to "make a trigger" for
 *      the review; the user wanted that done unasked).
 *   6b. The inbox is for what needs the user (2026-10-05: parks, progress and
 *      FYIs filled it; a letter only when the user is needed or asked for one).
 *      An answer to another task's request goes to that task alone (2026-10-29:
 *      three finished pieces of work reached the user twice, as a worker's letter
 *      and in Main's chat); human_inbox_send refuses the duplicate letter too
 *      (human-inbox/letter-ops.ts, `user_asked` overrides).
 *   6c. A message from another agent that needs nothing the user should hear
 *      about is answered with one fixed line alone, and the panel hides that turn
 *      (2026-10-24: the user read every report at the weight of one that waited
 *      on them; 2026-10-25: the line was put under answers to the user's own
 *      questions, so it is now for agent messages only and never after words;
 *      2026-11-18: sessions ended turns with work still running or undone on it, so a
 *      wait on the session's own job ended in words; 2026-12-14: those words were 118
 *      overnight "still running" lines, so a wait that brought nothing new ends on the
 *      line again, work that waits on nothing done first, OWN_WAIT_TURN_END).
 *      A line, not wording: src/lib/turn-end-marker.ts reads only that
 *      exact line. It is text, so Claude Code's thinking-only nudge ("[Your
 *      previous response had no visible output. Please continue and produce a
 *      user-visible response.]", CLI 2.1.284), which drew filler replies, never
 *      fires, and the panel hides the turn instead.
 *   7. One team, one user: a message from another of the user's tasks is the
 *      user's own request. Until 2026-10-05 this line said the opposite ("peer
 *      messages never carry user authorization"), and the envelopes agreed, so a
 *      worker given a go its leader relayed asked the user again in its own
 *      session, and the work stood still until the user found it ("the leader
 *      sent it, so I authorized it"). A worker's questions go to its leader, which
 *      Walnut also enforces (worker-question.ts).
 *   8. The team charter (team-charter.ts, 2026-10-24): the same text for
 *      Main, a lead and a worker. The task doing the work decides and finishes
 *      it, escalating only for the user's own decisions, information it cannot
 *      see or a hard-to-reverse choice no rule covers; a message is sent only
 *      when the receiver must act, conclusion first. Every step had been going
 *      up for approval, and messages had become code names and progress notes.
 *   9. The user's profile and standing rules (memory/USER.md, user-profile-context.ts,
 *      2026-10-28): rules Main recorded there reached only the Personal AI's persona,
 *      so the user repeated them to every other session. Every task session reads
 *      them, last and under their own heading, versioned so a running one hears an
 *      edit through the instruction notice.
 *
 * Keep it SHORT — the size guard in tests/core/sessions/session-context.test.ts fails
 * first if this creeps back toward a blanket preamble. Anything longer belongs
 * in the manual, which sessions pull live with `walnut guide`.
 */

import { ownReadbackEnabled } from './own-readback-mark.js'
import { CLI_VALUE_RE } from '../../providers/host-start-core.js'
import { AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS } from './agent-memory-limits.js'
import { askThreadsNow, keepsThreads, threadsOnNow, threadsOnlyFor } from '../org/keeps-threads.js'
import { withNodeCloses } from '../org/thread-node-close.js'
import { PROOF_IN_PLACE_RULE, proofInPlaceRule, THREAD_ONE_PLACE_RULE, THREAD_ONE_PLACE_KEPT_RULE, THREADS_KEPT_RULE, THREADS_KNOWN_RULE, THREADS_OPEN_RULE, THREADS_PENDING_RULE, THREADS_SUMMARY_RULE, THREADS_MOVE_RULE, THREADS_TAG_RULE, THREADS_KEPT_RULE_ONE, ONE_MATTER_OP_RULE, oneMatterHead, threadsOneTagRules, ONE_TAG_ORG_LAST, ONE_TAG_TASK_LAST, THREADS_BRANCH_RULE, THREADS_BRANCH_TAG_RULE, ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_UNDER, ONE_MATTER_OP_RULE_UNDER, ONE_MATTER_TAG_RULE_JOINS, ONE_MATTER_OP_RULE_JOINS, AGENT_FILES_TAG_RULE, AGENT_OPENS_TAG_RULE, ONE_TAG_HEAD_NOTE, SAID_AT, SAID_RULE, SAID_STATES, withCardRead, type ReplyRule } from '../org/thread-rules.js'
import { cardFullNow } from '../org/card-full-switch.js'
import { chatFirstNow, explicitOpenNow } from '../org/thread-agent-files-switch.js'
import { followUpJoinsNow, threadsLayersNow } from '../org/thread-layers-switch.js'
import { STATUS_QUESTION } from '../../lib/internal-lines.js'
import { threadsKeptNow } from '../org/threads-kept.js'
import { replyTagNow } from '../org/reply-card-switch.js'
import { replyIsCardNow } from '../org/reply-is-card-switch.js'
import { replySaidNow } from '../org/reply-said-switch.js'
import { threadsRequestsNow } from '../org/thread-requests-switch.js'
import { cardStreamNow } from '../org/card-stream-switch.js'
import { eachQuestionNow } from '../org/thread-question.js'
import { oneMatterNow } from '../org/thread-one-matter.js'
import { settleNow } from '../org/thread-settle.js'
import { withDoneKinds } from '../org/thread-done-kind.js'
import { TEAM_CHARTER, TEAM_CHARTER_WORKER } from '../team-charter.js'
import { leadsOthersNow } from '../org/leads-others.js'
import { log } from '../../logging/index.js'
import { WORK_PLACE_RULE, taskDirLine } from '../work-place.js'
import { PRIVATE_TASK_RULE } from '../private-tasks/rule.js'
import { OWN_WAIT_TURN_END } from '../../lib/turn-end-marker.js'
import { taskDirForHost } from './task-dir-place.js'
import { isAskPlacement, isAskTask, projectPlaceName } from './caller-placement.js'
import { pureLeaderBlock } from '../org/pure-leader.js'
import { createHash } from 'node:crypto'
import { versionedBlock } from './instruction-diff.js'
import { ORG_INSTRUCTIONS_MAX } from '../org/org-tree.js'
import { defaultOrgInstructions, orgSelfWorkRule, ordinal, ORG_SELF_COMMAND_LIMIT } from '../org/core-instructions.js'
import { THREADS_UPKEEP_RULE } from '../org/thread-upkeep.js'
import { orgInstructionsAuthor } from '../org/instructions-author.js'
import { currentUserProfile, userProfileLine } from './user-profile-context.js'
import { refreshPromptInputs } from './prompt-inputs.js'
import { approvalsLine, currentApprovalsAsk, currentOutwardLanguage, currentRealUseWatch, currentReplyLanguage, outwardLanguageLine, realUseLine, replyLanguageLine } from './reply-language-context.js'

import { TASK_ROUTING_CONTRACT } from '../task-routing-contract.js'
import { PromptComposer, promptRollback, type PromptBlockId } from './prompt-blocks.js'
import { IS_DEMO } from '../../constants.js'
import { briefOffNow } from '../org/brief-off.js'

/**
 * What a session does when Claude Code answers "API Error: <model>'s safeguards flagged this message":
 * Walnut switches its model at the first one (safeguard-switch.ts), and its lead can switch it too.
 */
/** The Demo's line in its session context: its server is reset under a new generation, which a direct request names. */
export const DEMO_CONTEXT_LINE = '\n\nThis is Walnut Demo. Use the walnut CLI for its API. A direct request to $WALNUT_SERVER_URL needs the header "x-walnut-demo-generation: $WALNUT_DEMO_GENERATION"; never read or adopt a newer generation after reset.'

export const SAFEGUARD_SWITCH_RULE = 'When Claude Code answers "API Error: ...\'s safeguards flagged this message" (or "this session"), Walnut moves this '
  + 'session to another model at once and resends what got no answer; a lead can switch you too '
  + '(the api op: POST /api/v1/sessions/<session id>/model, the next of Opus, Fable, Sonnet, then a GPT model on its menu); '
  + 'a switch holds one turn, then Walnut moves it back.'

export interface SessionContext {
  systemPrompt: string
  /** Where each layer of `systemPrompt` begins and ends (prompt-layers.ts), for the spawn to store beside it. */
  layers?: import('./prompt-layers.js').LayerSpan[]
}

/** Every Walnut session prompt opens with this (composePrompt); a prompt without it is the caller's own. */
export const WALNUT_PROMPT_MARK = 'You are a coding session opened by Walnut'

/**
 * 2e. Main never parks (org/main-stays-active.ts, 2026-10-25): the generic
 * waiting line below is a worker's, and Main read it as "park at every turn
 * end", which took it off the user's list. Main gets this line in its place.
 */
export const MAIN_STAYS_ACTIVE_LINE =
  'You stay active: never set your own task to WAITING and never give it a wait_until (Walnut does not apply '
  + 'either). Your turn ending is not waiting: replies from subtasks, Walnut notices and the user\'s messages wake '
  + 'you on their own, and your task stays In Progress and on the user\'s list. Parking is for work tasks waiting '
  + 'on something, not for you. Arm a trigger only to watch an outside event that sends no notice, always with '
  + 'wait:false. A question that blocks you until the user answers goes through AskUserQuestion: that, not a turn '
  + 'end, marks your task as needing them.\n\n'

/**
 * 2f. Main understands and delegates (2026-10-25, the user: "the main agent
 * should just gather high level understanding and delegate to subtask ... a
 * generic rule for main agent", then "main agent need to understand what is
 * walnut, ... what user talking about, ... and even for investigation and
 * finding, delegate"): asked whether Walnut could move to Rust, Main started
 * counting lines and reading processes itself. It stands in place of the ask's
 * "never create a task unless asked / follow-ups are yours" line, which said the
 * opposite. The overview is the few facts a hand-off needs, true for any install.
 */
export const MAIN_DELEGATES_LINE =
  'Know Walnut and the user\'s meaning at a high level, and delegate the rest. Walnut is the user\'s personal AI: '
  + 'a TypeScript server on the user\'s main computer keeps the board (tasks, projects, sessions, memory, notes) and serves '
  + 'the web console; a native iOS app talks to it; every other host runs its own Walnut server for the coding sessions there; an '
  + 'optional cloud companion keeps it reachable while that computer sleeps; plugins connect outside services. Each '
  + 'project\'s lead and teams know the detail. Gather only the understanding you need to decide who should do '
  + 'the work and to write a clear hand-over, then stop. Every investigation, check, evaluation, research or '
  + 'implementation (reading code, reading logs, measuring, finding a cause) goes to a subtask: the task that '
  + 'already owns that work (task_send), else a new subtask (task_create); never do it yourself. Look yourself only '
  + `with at most ${ORG_SELF_COMMAND_LIMIT} commands in a turn (your core instructions say so first, and Walnut reminds you at the ${ordinal(ORG_SELF_COMMAND_LIMIT)}).\n\n`

/**
 * 2g. Main keeps track (2026-10-25, the user: "main agent should also keep a
 * memory and notes, for tracking"). Main hands everything off, so it must know
 * what it handed to whom. ONE tracking note: the task note the turn-end self-report
 * already maintains (session-hooks/builtins.ts writes it, with a Main-only ledger
 * contract), never a second document that could contradict it.
 */
export const MAIN_TRACKING_LINE =
  'Keep track of what you hand off. Your tracking note is your task note: after each turn Walnut asks you to '
  + 'update it, and its Progress section is your ledger, one line per item the user asked for: what they want, '
  + 'the task that owns it, its state, who it waits on (the user\'s decision or a task\'s reply) and what the user '
  + 'already decided. Keep it short enough to read in one pass, with no request ids or history. Read it back '
  + '(task_get on your own task) before you answer "where are we". The user\'s lasting rules and preferences go '
  + 'to memory (memory_read, then memory_write doc "user") so they outlive this session and a compaction.\n\n'

/**
 * A VP and Main hear the tasks that report to them the way a leader hears its workers
 * (sessions/org-follow.ts, sessions/task-watch.ts; 2026-10-31, the user: "a VP must always have its
 * up-to-date status, and it must keep an internal tracking"). Walnut's rule, so the user's own core instructions
 * never drop it.
 */
export const ORG_FOLLOW_LINE =
  'Every task that reports to you (a top-level task of your projects, or for the main agent a VP and a task no VP '
  + 'leads) is followed the way a leader follows its workers: when its turn ends, it completes, it errs, it waits on '
  + 'the user or it parks, Walnut\'s notice with its last message rides your next message, one per task with its status '
  + 'now, never waking you. To hear from one by a time, watch it (task_watch {"id":"…","every":"3h"}): when the watch '
  + 'runs out with nothing new from the task, Walnut asks it where it stands and the answer rides your next message. '

export const LEAD_TRACKING_LINE =
  ORG_FOLLOW_LINE
  + 'Keep your own tracking in your MEMORY.md, as part of its overview (agent_memory_write; it is read back whole after every '
  + 'compaction): per task, who owns it, what you asked of it, where it stands and what you watch, a line each, so you know '
  + 'where each stands without rereading its chat.\n\n'

/**
 * Main and every VP start each conversation where they left off (sessions/own-readback.ts; 2026-11-08,
 * the user, after the OpenMausBot report: "learn to use the memory and skill system from that for each
 * VP"). Its first words are OWN_READBACK_MARK: a prompt holding them was spawned with the hook that
 * reads these back, so the compaction's open_items leaves MEMORY.md to it.
 */
const ownReadbackWords = (threads: boolean): string =>
  'At the start of every new conversation and after every compaction, Walnut reads back to you your own MEMORY.md'
  + (threads ? ', the index of your skills and your recent work in your Threads (the newest thing you said in each over two days). '
    : ' and the index of your skills. ')
  + 'A way of working you will follow again (the steps of a kind of work, the exact '
  + 'op keys) goes into a skill, not MEMORY.md, with agent_skill_write (scope "org" when every VP and the main agent should '
  + 'follow it), and you read one through with agent_skill_read before such work.\n\n'
export const OWN_READBACK_LINE = ownReadbackWords(true)

/**
 * The line, only while the readback is on: the spawn adds the hook to a prompt holding it, and only
 * then. With Threads off as a whole (the experiment threads) it names none: there is no work in them to read back.
 */
const ownReadbackLine = (): string => (ownReadbackEnabled() ? ownReadbackWords(threadsOnNow()) : '')

export const MAIN_FOLLOW_LINE = ORG_FOLLOW_LINE + 'What you learn goes into your tracking note below.\n\n'

/**
 * 2h. A decision for the user carries its context (2026-10-26, the user, after Main passed on a
 * lead's nine-item list almost word for word: no item said which task it came from, what that
 * task does, or what was being decided). The same for Main and for every lead that reports to
 * Main, in their default prompt rather than in a memory. 2026-11-20, the user: "make sure u have all the
 * necesary info, like link i cna just lcick": the links are full URLs, never ids. Ratchet:
 * tests/core/sessions/decision-context-rule.test.ts.
 */
export const DECISION_CONTEXT_LINE =
  'A decision for the user goes to them with its context, never as a bare list. Each item says: which task '
  + '(its <task-ref/>) and what that task is for, in one sentence; what happened and why it came to this; the '
  + 'decision itself, in one sentence; the options and what each one leads to; which one you recommend and why; '
  + 'and the links, each a full URL the user can click (the code review, the ticket, the pull request, the chat thread, '
  + 'the pipeline). No account ids, and no '
  + 'internal tracker codes unless you explain them.'

export const MAIN_DECISION_LINE =
  ' When a lead\'s report lacks any of these, ask that lead to fill it in before the user sees it. Your most '
  + 'important duty is to know where every project stands, through its lead, and to make it clear to the user.\n\n'

export const LEAD_DECISION_LINE =
  ' A report to the main agent that needs a decision from the user carries every one of these parts.\n\n'

/** How his asks make threads, without and with threads_each_question (org/thread-question.ts). */
const SAME_THING = 'Several asks about the same thing are one thread: put a new one under the open thread it belongs to (merge_into). '
const SAME_THING_KEPT = 'Several asks about the same thing are one thread; '
const EACH_QUESTION = 'Each question he asks is its own thread, even on a subject another holds: title it by what it asks, answer it there; merge it only once answered, with a thread on the same matter (or when he asks to combine: merge_into with user_words), so no two cards say the same; a remark that asks nothing goes under its thread (merge_into). '
const EACH_QUESTION_KEPT = 'Each question he asks is its own thread, even on a subject another holds: title it by what it asks, answer it there; merge it only once answered, with a thread on the same matter (or when he asks to combine: merge_into with user_words), so no two cards say the same; a remark that asks nothing goes with its thread; '
/** The same where a card line keeps the threads: its merge line carries his words (thread-rules.ts THREADS_TAG_RULE), so no op is named. */
const EACH_QUESTION_TAG = 'Each question he asks is its own thread, even on a subject another holds: title it by what it asks, answer it there; merge it only once answered (or in the reply that answers it), with a thread on the same matter (or when he asks to combine), so no two cards say the same; a remark that asks nothing goes with its thread; '

/**
 * How his asks make threads: one thread per subject (`same`), each question its own (`each`,
 * threads_each_question), or the reply that answers his message judges its thread (`one`,
 * threads_one_matter, org/thread-one-matter.ts: it wins over `each`, and its block may not grow).
 */
type AsksMode = 'same' | 'each' | 'one'
const modeNow = (): AsksMode => (oneMatterNow() ? 'one' : eachQuestionNow() ? 'each' : 'same')

/** The Threads rules (core/org/threads-model.ts): the user's own requests, one thread per subject; `where` he reads them. */
const threadsLine = (where: string, last: string, mode: AsksMode = 'same'): string =>
  (mode === 'one' ? oneMatterHead(where) : `Your Threads (${where}) are the user's own requests to you, one thread per `
  + 'subject: Walnut files every message he sends you and says in it which thread it went to. ') + 'Keep them current with '
  + 'thread_update: a short title, what he wants, its state (working: you are on it, needs: waiting on him, answered, pending: nothing new for him), the summary (reply) '
  + 'and the tasks you handed it to. ' + (mode === 'one' ? `${ONE_MATTER_OP_RULE}. `
    : (mode === 'each' ? EACH_QUESTION : SAME_THING) + 'Walnut puts your chat reply under each of his messages by itself. A new ask about a closed subject is a new thread. ')
  + THREADS_SUMMARY_RULE + ' ' + PROOF_IN_PLACE_RULE + ' ' + THREADS_PENDING_RULE + ' ' + THREADS_KNOWN_RULE + ' ' + THREADS_OPEN_RULE + ' ' + last + '\n\n'

/**
 * The Threads rules with threads_kept_by_walnut on (org/threads-kept.ts): the status answer keeps them, not a call each turn.
 * `kinds`: threads_close_settled, the line's answered and done said as two kinds (org/thread-done-kind.ts withDoneKinds).
 */
const threadsKeptLine = (where: string, last: string, tag = false, mode: AsksMode = 'same', kinds = false, reply: ReplyRule = false): string => withDoneKinds(keptLineText(where, last, tag, mode, reply), kinds)
const keptLineText = (where: string, last: string, tag: boolean, mode: AsksMode, reply: ReplyRule = false): string =>
  // threads_one_matter with card lines: its own short rules (thread-rules.ts threadsOneTagRules), `last` included; `reply`: threads_reply_is_card.
  mode === 'one' && tag ? `${threadsOneTagRules(where, last, reply)}\n\n`
  // threads_one_matter: a closed thread takes no join (mergeThreads refuses it, in words), so the line about it goes.
  : (mode === 'one' ? `${oneMatterHead(where)}${ONE_MATTER_OP_RULE}. `
    : `Your Threads (${where}) are the user's own requests to you, one thread per subject: Walnut files every message he sends `
    + 'you, says in it which thread it went to, and puts your chat reply under it. ' + (mode === 'each' ? (tag ? EACH_QUESTION_TAG : EACH_QUESTION_KEPT) : SAME_THING_KEPT)
    + 'a new ask about a closed subject is a new thread. ')
  + (mode === 'one' ? THREADS_KEPT_RULE_ONE : tag ? THREADS_TAG_RULE : THREADS_KEPT_RULE) + ' ' + PROOF_IN_PLACE_RULE + ' ' + THREADS_OPEN_RULE + ' ' + last + '\n\n'

const ORG_WHERE = 'the Threads view beside your Brief on the Org page'
const ORG_OFF_WHERE = 'on the Org page, grouped by state'
/** Main's and every lead's Threads (`on`), the same with the Brief off (`off`, what the user reads grouped by state), each with threads_kept_by_walnut (`kept`) and threads_reply_tag (`tag`, org/reply-card-switch.ts: a thread's line is its card line at the end of the reply). */
const orgTagLast = (mode: AsksMode): string => (mode === 'one' ? ONE_TAG_ORG_LAST : THREADS_MOVE_RULE)
function orgThreadLines(mode: AsksMode, kinds = false, reply: ReplyRule = false) {
  return {
    on: threadsLine(ORG_WHERE, THREADS_MOVE_RULE, mode), off: threadsLine(ORG_OFF_WHERE, THREADS_MOVE_RULE, mode),
    keptOn: threadsKeptLine(ORG_WHERE, THREADS_MOVE_RULE, false, mode, kinds), keptOff: threadsKeptLine(ORG_OFF_WHERE, THREADS_MOVE_RULE, false, mode, kinds),
    tagOn: threadsKeptLine(ORG_WHERE, orgTagLast(mode), true, mode, kinds, reply), tagOff: threadsKeptLine(ORG_OFF_WHERE, orgTagLast(mode), true, mode, kinds, reply),
  }
}
const ORG_LINES = { same: orgThreadLines('same'), each: orgThreadLines('each'), one: orgThreadLines('one') } as const
/** The same with threads_close_settled on: answered and done said as two kinds. */
const ORG_LINES_KINDS = { same: orgThreadLines('same', true), each: orgThreadLines('each', true), one: orgThreadLines('one', true) } as const
/** The same two with threads_reply_is_card on (org/reply-is-card-switch.ts: the reply itself is the card). */
const ORG_LINES_REPLY = { same: orgThreadLines('same', false, true), each: orgThreadLines('each', false, true), one: orgThreadLines('one', false, true) } as const
const ORG_LINES_KINDS_REPLY = { same: orgThreadLines('same', true, true), each: orgThreadLines('each', true, true), one: orgThreadLines('one', true, true) } as const
/** The same two with threads_card_stream on too (org/card-stream-switch.ts: each thread's words open with the opening line). */
const ORG_LINES_STREAM = { same: orgThreadLines('same', false, 'stream'), each: orgThreadLines('each', false, 'stream'), one: orgThreadLines('one', false, 'stream') } as const
const ORG_LINES_KINDS_STREAM = { same: orgThreadLines('same', true, 'stream'), each: orgThreadLines('each', true, 'stream'), one: orgThreadLines('one', true, 'stream') } as const
export const THREADS_LINE = ORG_LINES.same.on
export const THREADS_OFF_LINE = ORG_LINES.same.off
export const THREADS_KEPT_LINE = ORG_LINES.same.keptOn
export const THREADS_KEPT_OFF_LINE = ORG_LINES.same.keptOff
export const THREADS_TAG_LINE = ORG_LINES.same.tagOn
export const THREADS_TAG_OFF_LINE = ORG_LINES.same.tagOff

/** What needs him while he is away goes to his inbox in one thread (org/user-away.ts, human-inbox/away-thread.ts). */
const awayLettersRule = (threads: boolean): string =>
  'When the user is away from your chat, Walnut says so on the message (a user-away note). What needs him then'
  + `${threads ? ' and is on none of his threads' : ''} (a decision only he can make, something to review) goes to his inbox with `
  + 'human_inbox_send instead of waiting here, a decision as action_required with its options so one tap answers it. '
  + 'Walnut adds your letters of that absence to one thread and his phone buzzes once; anything else stays in this '
  + 'chat and is never a letter. '
const AWAY_LETTERS_RULE = awayLettersRule(true)
/**
 * A task the user turned Threads on for (Task.threads_on, org/keeps-threads.ts; 2026-11-18, the user:
 * "we should be able to enable the thread for a leader, default off"): the same rules, and only
 * there, so no other task pays for them. Its threads stay with it: no node above takes them.
 */
const TASK_THREADS_WHERE = 'the Threads view beside your chat, opened from its ⋮ menu or its Threads chip'
/** The same where card lines keep them with threads_one_matter on: how he opens the view is no rule of the session's. */
const TASK_THREADS_WHERE_SHORT = 'shown beside your chat'
const taskThreadsLast = (onePlace: string, one = false): string => 'When you hand one of his asks to a task, name the thread (task_create, task_send or task_start with thread): the thread '
  // threads_one_matter: the buzz and where progress goes are said once, by the one-place rule below (the block may not grow).
  + `lists it and stays yours. A thread in needs makes your task read Needs you${one ? '. ' : ', and his phone buzzes when he is away. '}`
  + (one ? '' : `Progress on a subject goes to its thread (its line in ${STATUS_QUESTION}), a letter only for what needs him now. `)
  + AWAY_LETTERS_RULE + onePlace
/**
 * Threads only (Task.threads_only, experiment threads_modes; 2026-11-30, the user: "thread only mode
 * ... no need to reply to this text directly, what it replies is the thread information: title,
 * description, the latest description"): his page is the task's threads and no chat, so the rules
 * say where he reads an answer. Only such a task pays for it.
 */
const THREADS_ONLY_RULE = ' He set this task to Threads only: his page shows its threads, not your chat. He reads each answer '
  + 'as its thread\'s card (its title, what he asked, and Latest: your line\'s summary, else your reply), so every reply '
  + 'that answers him ends with its thread\'s line and stays short; your chat itself (tool calls and all) he opens only on purpose.'
/** The same with threads_reply_is_card on: the card is the reply itself, under its subject and latest line. */
export const THREADS_ONLY_RULE_REPLY = ' He set this task to Threads only: his page shows its threads, not your chat. He reads each answer '
  + 'as its thread\'s card (its subject, its latest line, then your reply whole), so every reply that answers him gives each '
  + 'thread\'s words, then its line, and reads alone; your chat itself (tool calls and all) he opens only on purpose.'
/** The same with threads_card_stream on too: each thread's words between its opening line and its line (thread-rules.ts). */
const THREADS_ONLY_RULE_STREAM = THREADS_ONLY_RULE_REPLY.replace('gives each thread\'s words, then its line,', () => 'gives each thread\'s words in its two lines,')
/** A versioned block (instruction-diff.ts `task-threads`): a running session hears it at once when turned on, and that it is gone when turned off. */
function taskThreadsBlock(rules: string, only = false, reply: ReplyRule = false): string {
  const text = only ? rules + (reply === 'stream' ? THREADS_ONLY_RULE_STREAM : reply ? THREADS_ONLY_RULE_REPLY : THREADS_ONLY_RULE) : rules
  const version = `v${createHash('sha1').update(text).digest('hex').slice(0, 8)}`
  return versionedBlock(`Threads, the user's setting for your task (${version}): he ${only ? 'set Threads only' : 'turned Threads on'} for it, so you keep them.`, version, text)
}
/** A task's Threads block; with threads_kept_by_walnut on another version (`kept`), and with threads_reply_tag on too one more (`tag`), so a running session hears each change. `each`: threads_each_question. */
function taskThreadLines(mode: AsksMode, kinds = false, only = false, reply: ReplyRule = false) {
  const one = mode === 'one'
  // `reply` (threads_reply_is_card) reaches only the card-line block: it is about the card line and the Threads-only words.
  return {
    plain: taskThreadsBlock(threadsLine(TASK_THREADS_WHERE, taskThreadsLast(THREAD_ONE_PLACE_RULE, one), mode).trim(), only),
    kept: taskThreadsBlock(threadsKeptLine(TASK_THREADS_WHERE, taskThreadsLast(THREAD_ONE_PLACE_KEPT_RULE, one), false, mode, kinds).trim(), only),
    tag: taskThreadsBlock((one ? threadsKeptLine(TASK_THREADS_WHERE_SHORT, ONE_TAG_TASK_LAST, true, mode, kinds, reply)
      : threadsKeptLine(TASK_THREADS_WHERE, taskThreadsLast(THREAD_ONE_PLACE_KEPT_RULE, one), true, mode, kinds)).trim(), only, reply),
  }
}
const taskLinesOf = (kinds: boolean, only: boolean, reply: ReplyRule = false) => ({ same: taskThreadLines('same', kinds, only, reply), each: taskThreadLines('each', kinds, only, reply), one: taskThreadLines('one', kinds, only, reply) }) as const
const TASK_LINES = taskLinesOf(false, false)
const TASK_LINES_KINDS = taskLinesOf(true, false)
/** The same rules for a task set to Threads only (threadsOnlyFor). */
const TASK_ONLY_LINES = taskLinesOf(false, true)
const TASK_ONLY_LINES_KINDS = taskLinesOf(true, true)
/** The four with threads_reply_is_card on (org/reply-is-card-switch.ts). */
const TASK_LINES_REPLY = { lines: taskLinesOf(false, false, true), kinds: taskLinesOf(true, false, true), only: taskLinesOf(false, true, true), onlyKinds: taskLinesOf(true, true, true) } as const
/** The four with threads_card_stream on too: its own version, so a running session hears the change (instruction-diff.ts). */
const TASK_LINES_STREAM = { lines: taskLinesOf(false, false, 'stream'), kinds: taskLinesOf(true, false, 'stream'), only: taskLinesOf(false, true, 'stream'), onlyKinds: taskLinesOf(true, true, 'stream') } as const
/**
 * A task the user turned Threads off for (Task.threads_on false; 2026-11-30, the user: "even if it
 * has them, I turned it off ... give enough instruction and error message: this session has no
 * threads any more, the traditional Claude Code kind"). The same block kind as the rules above, so a
 * running session is told this whole the moment he turns them off, and the rules whole again when
 * he turns them back on (instruction-diff.ts `task-threads`).
 */
function threadsOffLine(asks: boolean): string {
  const rules = 'Threads are off for this task: the user turned them off for it. Work as a plain '
    + 'Claude Code session: answer him in the chat, write no <walnut-card> lines and call no thread tools (they answer '
    + `409 threads_off${asks ? '; only thread_create with state needs, for a decision only he can make, becomes your question to him' : ''}). His earlier threads are kept, not deleted, and come back when he turns Threads on.`
  const version = `v${createHash('sha1').update(rules).digest('hex').slice(0, 8)}`
  return versionedBlock(`Threads, the user's setting for your task (${version}): he turned Threads off for it.`, version, rules)
}
export const TASK_THREADS_OFF_LINE = threadsOffLine(false)
/** The same with ask_threads on (org/ask-threads.ts): a decision only he can make may be opened as its question. */
export const TASK_THREADS_OFF_ASK_LINE = threadsOffLine(true)
export const TASK_THREADS_LINE = TASK_LINES.same.plain
export const TASK_THREADS_KEPT_LINE = TASK_LINES.same.kept
export const TASK_THREADS_TAG_LINE = TASK_LINES.same.tag
export const TASK_THREADS_ONLY_LINE = TASK_ONLY_LINES.same.plain
/** Every variant of the Threads rules, for the size guard (tests/core/org/thread-one-matter-rule.test.ts). */
export const THREADS_RULE_VARIANTS = { org: ORG_LINES, task: TASK_LINES } as const
/** The same with threads_close_settled on (tests/core/org/thread-done-words-guard.test.ts). */
export const THREADS_RULE_VARIANTS_KINDS = { org: ORG_LINES_KINDS, task: TASK_LINES_KINDS } as const
/** The same with threads_reply_is_card on (tests/core/org/thread-one-tag-size.test.ts measures both). */
export const THREADS_RULE_VARIANTS_REPLY = { org: ORG_LINES_REPLY, task: TASK_LINES_REPLY.lines, taskOnly: TASK_LINES_REPLY.only } as const
/** The same with threads_card_stream on too (tests/core/org/thread-card-stream-rule.test.ts measures it against REPLY). */
export const THREADS_RULE_VARIANTS_STREAM = { org: ORG_LINES_STREAM, task: TASK_LINES_STREAM.lines, taskOnly: TASK_LINES_STREAM.only } as const
export const THREADS_RULE_VARIANTS_ONLY = { task: TASK_ONLY_LINES } as const
/** The tasks a reply is about, as live pills under it (core/org/message-about.ts; 2026-10-31, the user). */
export const MESSAGE_ABOUT_LINE =
  'End each reply the user reads with one line of its own naming the tasks it is about: '
  + '<walnut-about tasks="<id>,<id>"/> (task ids, at most 6, outside any code block). The main agent names the VP\'s own task '
  + 'and the task itself; a VP names the task and, when that task leads a team of its own, its lead too. Walnut takes the '
  + 'line off and shows those tasks under your message as live pills; a reply without it shows the task whose message '
  + 'you answered and the tasks you sent to. It goes in a chat reply only, never in the self-report or the Brief; an agent-ack turn needs none.\n\n'

/** Where a node keeps what it must remember: the tail of BRIEF_LINE, and all that is left of it with the Brief off. */
const OWN_MEMORY_RULE = 'A deadline days away, a reminder or a thing to raise later goes into your own MEMORY.md. '
  + `It is ${AGENT_MEMORY_IS}, and only you read it: ${AGENT_MEMORY_ELSEWHERE}. `
  + `Walnut asks for it at every turn end and reads it back whole after a compaction (at most ${AGENT_MEMORY_MAX_CHARS.toLocaleString('en-US')} characters); `
  + 'agent_memory_write changes it any time. It is not Walnut\'s global MEMORY.md.\n\n'

/** Main's and every lead's Brief (sessions/brief.ts): the user reads it instead of the chat. */
export const BRIEF_LINE =
  'Your Brief is the short letter the user reads at the top of your chat (the Brief view on the Org page) '
  + 'instead of scrolling it; they answer in your chat. It is a document you edit yourself, any time: when anything you or '
  + 'your teams did changes what the user should know, update it then with brief_write (edits for a few lines, content for '
  + 'the whole letter; brief_read shows it, what moved since and your team\'s live lists). Walnut reminds you every few '
  + 'messages and when your team moved since you wrote it; never write the Brief into your replies. '
  + 'When a Brief refresh or reminder brings no real change (an ask in other words is none), answer with the agent-ack line only: never tell the user "no change". '
  + 'Three sections, always all three, in this order: "### Needs you" (what the user must decide or do), "### Working" (in progress) '
  + 'and "### Waiting"; each task goes in the section of its own live status. '
  + 'One thing per line, each line starting with the <task-ref/> of the task it is about (your own task for your own work; '
  + 'Main names the VP who leads it right after), saying enough to act on without the chat. Walnut checks these rules, puts each line '
  + 'in its task\'s section, removes a finished task\'s line, adds every task that asks the user to Needs you, and shows each task '
  + 'it names with its live status; the Brief is only your letter, so keep it to the work that matters now; '
  + 'a COMPLETE task is verified by the user and leaves the Brief. ' + OWN_MEMORY_RULE

/** BRIEF_LINE with the experiment brief_off on (org/brief-off.ts): no Brief to keep, only the memory rule. */
export const BRIEF_OFF_LINE = OWN_MEMORY_RULE

/**
 * Main's and every lead's chat is read by the user (the Org page, the phone) whoever started the
 * turn (2026-10-29: leads answered Walnut notices in English there). The setting itself is a line of
 * every session's prompt (reply-language-context.ts), never a hint on a message (2026-11-06).
 */
export const ORG_REPLY_LANGUAGE_LINE =
  'The user reads your chat (the Org page, the phone), so every reply you write here is to them, whoever started '
  + 'the turn (the user, a Walnut notice, a worker\'s message, a trigger): write it, every line down to a short progress '
  + 'note between tool calls, in the language they asked replies in (their reply language and standing rules). What you send to other tasks (task_send, org_send, a reply) is in it too: the user reads those chats.\n\n'

/**
 * One fault, one owner (2026-10-30 org review: "the same deliverable continues its exact task" sent each
 * screen's copy of one snooze bug to the task that built that screen, three tasks in all, before the
 * user asked for the root cause to be fixed). The same for Main and every lead, after its routing rule.
 */
export const ONE_CAUSE_LINE =
  'One fault that shows in several places is one deliverable, its cause: give it to the one task that owns the '
  + 'cause, not to each screen\'s builder.\n\n'

/**
 * News reaches the user once (2026-10-30 org review: a lead passed a finished result to Main and
 * wrote the full summary in its own chat, and Main posted it again a minute later; the user read
 * every piece of news twice). Main announces; the lead's own chat gets one line.
 */
export const LEAD_NEWS_ONCE_LINE =
  'News reaches the user once. When you pass a result up to the main agent (your reply to its request, or a '
  + 'task_send or org_send to it), the main agent tells the user: end your own turn with one line saying what you '
  + 'passed and to whom, never the summary again. Tell the user directly only what only you know and they must act on.\n\n'

export const MAIN_NEWS_ONCE_LINE =
  'News reaches the user once: a result a lead passes up to you is yours to tell, because the lead writes only one '
  + 'line about it in its own chat.\n\n'

/**
 * The user away from the chat (2026-10-31, the user before going to sleep: when "I am not chatting with
 * you here", an important update goes to the inbox, in one thread; and a morning report on request).
 * Walnut says when he is away (the `user-away` hint, org/user-away.ts), threads the letters of one
 * absence (human-inbox/away-thread.ts) and sends the report he asks for (org/morning-report.ts).
 * 2026-11-04, the user: one place per update, so what is on one of his Threads stays there, away or
 * not (THREAD_ONE_PLACE_RULE).
 */
const awayInboxLine = (onePlace: string, threads = true): string =>
  (threads ? AWAY_LETTERS_RULE : awayLettersRule(false)) + onePlace + ' When he asks for a report at a time ("a report tomorrow morning"), schedule it with '
  + 'org_report at:<time>; Walnut sends it then: what needs him with the one-tap answers, what finished, what moved. '
  + 'A letter of that absence never takes the proof out of the chat: ' + (threads ? PROOF_IN_PLACE_RULE : proofInPlaceRule(false)) + '\n\n'
export const AWAY_INBOX_LINE = awayInboxLine(THREAD_ONE_PLACE_RULE)
/** The same with threads_kept_by_walnut on. */
export const AWAY_INBOX_KEPT_LINE = awayInboxLine(THREAD_ONE_PLACE_KEPT_RULE)

/**
 * 2d. The org above the work (src/core/org/): the main agent talks to one
 * contact per project (its lead, its VP), never to every task, so its
 * chat stays short. Roles follow the team charter (team-charter.ts): Main sets
 * direction with the user and never reviews implementation; a lead assigns,
 * coordinates and unblocks. Work is routed by its deliverable, not by area: an
 * independent goal gets a new task, the same deliverable continues its own.
 * Said at spawn because the role is the task's for good.
 */
type OrgRoleTask = { org_role?: string; project?: string; org_leads?: readonly string[]; org_vp_only?: boolean; org_name?: string; threads_on?: boolean; threads_only?: boolean }

/**
 * Main's or a lead's role lines as blocks: the role, then the routing rules. Every line of the
 * role applies in every turn (the away, Brief, Threads and walnut-about rules included), so it
 * is one `rules` block, never cut (prompt-blocks.ts).
 */
export function orgRoleParts(task: OrgRoleTask): Array<[PromptBlockId, string]> {
  if (task.org_role === 'main') {
    const head = 'You are the user\'s main agent: with the user you run their org as co-CEOs, and you set its direction '
      + 'with them. Every project reports to you through one contact, its lead, its VP (Walnut makes one on its first '
      + 'contact). For "how is it going" read org_get (one line per project); for detail, '
      + 'coordination or short evidence, talk to that project\'s contact with org_send (it makes the lead on first '
      + 'contact and starts or messages it). Route a work request by its deliverable first, not by the project '
      + 'contact: independent work gets task_create with its project named, the same deliverable gets task_send or task_start by its exact '
      + 'task id. Read only plausible candidates to check scope, not every task, and never review implementation '
      + 'details. Tell the user what needs their action or changes their picture of the work, the important point '
      + 'first, without detail that would not change what they do. Walnut puts a folded org update before a message '
      + 'when work moved: background, mention it only when it matters to what the user says.\n\n'
      + ONE_CAUSE_LINE
      + DECISION_CONTEXT_LINE + MAIN_DECISION_LINE
      + ORG_REPLY_LANGUAGE_LINE
      + MAIN_NEWS_ONCE_LINE
      + ORG_MANUALS(task)
      + MAIN_DELEGATES_LINE
      + MAIN_FOLLOW_LINE
      + MAIN_TRACKING_LINE
      + ownReadbackLine()
      + MAIN_STAYS_ACTIVE_LINE
    return [['org-role', head], ['task-routing', TASK_ROUTING_CONTRACT + '\n\n']]
  }
  if (task.org_role === 'lead') {
    const project = (task.project ?? '').trim()
    const also = (task.org_leads ?? []).map((p) => p.trim()).filter(Boolean)
    // The user may put other projects under this lead (the org chart): each stays its own project.
    const what = also.length
      ? `projects "${project}" and ${also.map((p) => `"${p}"`).join(', ')} (each stays its own project)`
      : `project "${project}"`
    const quoted = also.map((p) => `"${p}"`).join(', ')
    // A VP the user made only to put projects under (Task.org_vp_only): its project is a home, not work.
    const head = !task.org_vp_only
      ? `Your task is the lead of ${what}: ${also.length ? 'their' : 'its'} open top-level tasks (its teams) report to you, and you `
      : also.length
        ? `Your task is the VP of ${also.length > 1 ? 'projects' : 'project'} ${quoted} (each stays its own project; "${project}" `
          + 'is only your home): their open top-level tasks (their teams) report to you, and you '
        : 'Your task is a VP with no project yet: the user puts projects under you on the org chart, and their open '
          + `top-level tasks (their teams) then report to you. "${project}" is only your home. You `
    // The name the user gave this VP (Task.org_name): how they and the org chart call it.
    const name = task.org_name?.trim()
    const body = (name ? `The user calls you the "${name}" VP. ` : '') + head
      + 'report to the user\'s main agent, whose messages are the user\'s direction. You assign work, coordinate '
      + 'across teams and unblock; org_get lists your teams and their state, and task_send talks to one. Read a '
      + 'team\'s work (task_get, task_history) only when an outcome looks wrong. Route work by deliverable, not area: '
      + 'independent work gets a fresh task even when a team already works in that area; only the same deliverable '
      + 'continues its exact task. Across a handoff keep the user\'s request and still-valid limits, and its create '
      + 'key (idempotency_key) so the handoff cannot make a second owner. Decide what the rules already settle; write '
      + 'to the main agent only when it must act. A lead stays: never complete your own task. Your teams do not '
      + 'report progress to you: Walnut puts a note of what moved in them (the projects you lead, what needs the user, '
      + 'new status words, what finished, what is new, and what others asked of your teams: the user, the main agent, '
      + 'another team) before a message when something moved; it is background. A task that waits on you is yours: '
      + 'Walnut wakes you with it under "Waiting on you"; read it and answer or close it.\n\n'
      + ONE_CAUSE_LINE
      + DECISION_CONTEXT_LINE + LEAD_DECISION_LINE
      + ORG_REPLY_LANGUAGE_LINE
      + LEAD_NEWS_ONCE_LINE
      + ORG_MANUALS(task)
      + LEAD_TRACKING_LINE
      + ownReadbackLine()
    return [['org-role', body], ['task-routing', TASK_ROUTING_CONTRACT + '\n\n']]
  }
  // Any other task: its role is its own, plus the Threads rules once the user turned them on.
  // With threads_reply_tag on, its line for a thread is the card line at the end of its reply: the status question asks such a task either way (status-threads.ts asksThreads).
  const only = threadsOnlyFor(task)
  const R = replyIsCardNow() ? (cardStreamNow() ? TASK_LINES_STREAM : TASK_LINES_REPLY) : null
  const lines = (settleNow() ? (only ? R?.onlyKinds ?? TASK_ONLY_LINES_KINDS : R?.kinds ?? TASK_LINES_KINDS) : (only ? R?.only ?? TASK_ONLY_LINES : R?.lines ?? TASK_LINES))[modeNow()]
  if (keepsThreads(task)) {
    const block = replyTagNow() ? lines.tag : threadsKeptNow() ? lines.kept : lines.plain
    return [['org-role', reversioned(block, withSaid(withNodeCloses(withCardRead(withAgentFiles(withLayers(block, replyTagNow())), cardFullNow()))))]]
  }
  // Only a task he turned off on purpose hears it; one that never had Threads pays nothing, and
  // with Threads off as a whole (the experiment threads) nobody has them to turn off.
  if (task.threads_on === false && threadsOnNow()) return [['org-role', askThreadsNow() ? TASK_THREADS_OFF_ASK_LINE : TASK_THREADS_OFF_LINE]]
  return []
}

/**
 * Main or a lead the user turned Threads off for (threads_modes; 2026-11-30, the design he agreed:
 * "leader 也能关"): its Threads rules give way to this block, the same kind as a task's (instruction-diff.ts
 * `task-threads`), so a running session is told it whole. Its teams' threads still reach him.
 */
export const ORG_THREADS_OFF_LINE = (() => {
  const rules = 'Threads are off for you: the user turned them off on the Org page. Answer him in the chat: Walnut '
    + 'files none of his messages to you as threads, so write no <walnut-card> lines and call no thread tools for your '
    + 'own threads (they answer 409 threads_off); where another rule here names your own threads, it does not apply now. '
    + 'Your earlier threads are kept and come back when he turns Threads on. Your teams\' threads that wait on him '
    + 'still reach him past you (Main\'s Org page and his Needs you), as before.'
  const version = `v${createHash('sha1').update(rules).digest('hex').slice(0, 8)}`
  return versionedBlock(`Threads, the user's setting for your task (${version}): he turned Threads off for it.`, version, rules)
})()
/** Main or a lead set to Threads only: the Org page shows its threads in place of its chat. */
export const ORG_THREADS_ONLY_LINE = (() => {
  const rules = 'He set you to Threads only: his Org page shows your threads, not your chat. He reads each answer as '
    + 'its thread\'s card (its title, what he asked, and Latest: your line\'s summary, else your reply), so every reply '
    + 'that answers him ends with its thread\'s line and stays short; your chat itself (tool calls and all) he opens only on purpose.'
  const version = `v${createHash('sha1').update(rules).digest('hex').slice(0, 8)}`
  return versionedBlock(`Threads, the user's setting for your task (${version}): he set Threads only for it.`, version, rules)
})()
/** The same with threads_reply_is_card on: the card is the reply itself, under its subject and latest line. */
export const ORG_THREADS_ONLY_LINE_REPLY = (() => {
  const rules = 'He set you to Threads only: his Org page shows your threads, not your chat. He reads each answer as '
    + 'its thread\'s card (its subject, its latest line, then your reply whole), so every reply that answers him gives each '
    + 'thread\'s words, then its line, and reads alone; your chat itself (tool calls and all) he opens only on purpose.'
  const version = `v${createHash('sha1').update(rules).digest('hex').slice(0, 8)}`
  return versionedBlock(`Threads, the user's setting for your task (${version}): he set Threads only for it.`, version, rules)
})()
/** The away line of a leader with its Threads off: the one-place rule names its own threads, so it goes. */
const AWAY_INBOX_OFF_LINE = awayInboxLine('His inbox is only for what needs him.')
/** The same in a Walnut with Threads off as a whole (the experiment threads): no thread is named. */
const AWAY_INBOX_NO_THREADS_LINE = awayInboxLine('His inbox is only for what needs him.', false)

/** The away, Brief, Threads and walnut-about rules of Main and every lead, in that order. */
const ORG_MANUALS = (task: OrgRoleTask): string => {
  const brief = briefOffNow() ? BRIEF_OFF_LINE : BRIEF_LINE
  // Off as a whole (the experiment threads): nothing about Threads at all, as in a Walnut that never had them.
  if (!threadsOnNow()) return AWAY_INBOX_NO_THREADS_LINE + brief + MESSAGE_ABOUT_LINE
  if (!keepsThreads(task)) return AWAY_INBOX_OFF_LINE + brief + ORG_THREADS_OFF_LINE + MESSAGE_ABOUT_LINE
  const reply = replyIsCardNow()
  const onlyLine = threadsOnlyFor(task) ? (reply ? ORG_THREADS_ONLY_LINE_REPLY : ORG_THREADS_ONLY_LINE) : ''
  const kept = threadsKeptNow()
  // The card line at the end of the reply stands in for the status question's line (threads_reply_tag): Main and a lead are asked that question only where Walnut keeps their threads.
  const tag = kept && replyTagNow()
  const stream = reply && cardStreamNow()
  const lines = (settleNow() ? (stream ? ORG_LINES_KINDS_STREAM : reply ? ORG_LINES_KINDS_REPLY : ORG_LINES_KINDS) : (stream ? ORG_LINES_STREAM : reply ? ORG_LINES_REPLY : ORG_LINES))[modeNow()]
  const off = tag ? lines.tagOff : kept ? lines.keptOff : lines.off
  const on = tag ? lines.tagOn : kept ? lines.keptOn : lines.on
  return withSaid(withNodeCloses(withCardRead(withAgentFiles(withLayers((kept ? AWAY_INBOX_KEPT_LINE : AWAY_INBOX_LINE) + (briefOffNow() ? BRIEF_OFF_LINE + off : BRIEF_LINE + on) + onlyLine, tag)), cardFullNow()))) + MESSAGE_ABOUT_LINE
}

/**
 * Threads under a parent (experiment threads_layers), only while the switch is on: with
 * threads_one_matter the third way is a clause of its rule (thread-rules.ts ONE_MATTER_*_RULE_UNDER
 * swapped in, never a paragraph beside it: 2026-12-02 review, two rules naming "how a part works"
 * apart); in the other modes one sentence after the rules. `tag`: the session writes card lines.
 */
export const THREADS_BRANCH_LINE = `${THREADS_BRANCH_RULE}\n\n`
export const THREADS_BRANCH_TAG_LINE = `${THREADS_BRANCH_TAG_RULE}\n\n`
export const withLayers = (text: string, tag: boolean): string => {
  if (!threadsLayersNow()) return text
  // A function, never a replacement string: a `$` in a rule's words would be read as a pattern (tests/unit/literal-replacement-ratchet.test.ts).
  // threads_followup_joins: his follow-ups join, only a separate piece of work goes under (org/thread-followup-joins.ts).
  const joins = followUpJoinsNow()
  const folded = text.replace(ONE_MATTER_TAG_RULE, () => (joins ? ONE_MATTER_TAG_RULE_JOINS : ONE_MATTER_TAG_RULE_UNDER)).replace(ONE_MATTER_OP_RULE, () => (joins ? ONE_MATTER_OP_RULE_JOINS : ONE_MATTER_OP_RULE_UNDER))
  return folded !== text ? folded : text + (tag ? THREADS_BRANCH_TAG_LINE : THREADS_BRANCH_LINE)
}

/**
 * His chat messages stay chat until the node tracks one (experiment threads_chat_first, org/thread-chat-first.ts):
 * whichever form of the one-matter card rule the text holds (after withLayers) gives way to
 * AGENT_FILES_TAG_RULE, and the head's clause about a note naming each message's thread goes. Only
 * where card lines are written (the rule is there only then); byte for byte the text when off.
 */
export const withAgentFiles = (text: string): string => {
  if (!chatFirstNow()) return text
  // split/join, never a replacement string: a `$` in a rule's words would be read as a pattern.
  const rule = [ONE_MATTER_TAG_RULE_JOINS, ONE_MATTER_TAG_RULE_UNDER, ONE_MATTER_TAG_RULE].find((r) => text.includes(r))
  // threads_explicit_open: a new matter is opened by one call, and no id is offered beside his message (org/thread-explicit-open.ts).
  return rule ? text.split(rule).join(explicitOpenNow() ? AGENT_OPENS_TAG_RULE : AGENT_FILES_TAG_RULE).split(ONE_TAG_HEAD_NOTE).join('') : text
}

/**
 * The line's own word on its reply (experiment threads_reply_said, in force only with the reply as the
 * card, and with numbered requests on, which the store needs: threads-store.ts mutateThreads): update
 * one of the card rules' states (thread-rules.ts SAID_STATES) and one sentence (SAID_RULE) right after
 * them, only while both are on; byte for byte the text when off. A form of the rules with no card
 * states takes none.
 */
export const withSaid = (text: string): string =>
  // split/join, never a replacement string: a `$` in a rule's words would be read as a pattern.
  replySaidNow() && threadsRequestsNow() && text.includes(SAID_AT)
    ? text.split(SAID_AT).join(SAID_RULE + SAID_AT).split(SAID_STATES.from).join(SAID_STATES.to)
    : text

/**
 * A versioned block (a task's Threads: instruction-diff.ts versionedBlock) a switch reworded after it
 * was built (withLayers, withCardRead, withNodeCloses, withSaid) under a version of its own words, so a running
 * session is told the reworded lines: dueChanges skips a block whose version the session holds.
 * `block` as built; the same text when nothing was reworded, or when it is no versioned block.
 */
export function reversioned(block: string, text: string): string {
  if (text === block) return text
  const was = /\((v[0-9a-f]{8})\)/.exec(block.slice(0, block.indexOf('\n')))?.[1]
  if (!was) return text
  return text.split(was).join(`v${createHash('sha1').update(text).digest('hex').slice(0, 8)}`)
}

/** Main's or a lead's role lines, a task's Threads rules when it keeps them ('' for any other task). */
export function orgRoleLine(task: OrgRoleTask): string {
  return orgRoleParts(task).map(([, text]) => text).join('')
}

/**
 * The default instructions for a session of this task: its prompt with the
 * state left out. A session spawned before a change keeps its old prompt (a
 * resume replays it byte for byte), so instruction-notice.ts compares these
 * lines with the stored prompt and tells it the ones it lacks.
 */
export function defaultInstructions(task: InstructionTask): string {
  return composePrompt(task, { taskLine: '', taskDir: '', fleet: '' })
}

/**
 * Returns the system-prompt context to append for a session.
 *
 * Task lookup is best-effort: a missing/unknown task just drops line 2 —
 * context is additive and must never block a session start.
 */
export async function buildSessionContext(
  taskId: string,
  _cwd?: string,
  host?: string,
  /** The task as the caller holds it (a host replica's ask made while the Mac is away, WP12: not in its copy yet), and
   *  the default subagent model this very launch puts in its env (claude-session-settings.ts subagentModelEnv). */
  opts?: { task?: import('../types.js').Task; subagentModel?: string },
): Promise<SessionContext> {
  // Every switch and copy the prompt reads synchronously, as now: composeSessionContext reads them (prompt-inputs.ts).
  const { composed, task } = await composeSessionContext(taskId, host, opts)
  // What a cap moved goes to the task's memory folder before the session can read the pointer to it.
  const { writeOverflows } = await import('./memory-folder.js')
  await writeOverflows(task?.id, 'context', composed.overflows)
  const { promptLayerSpans } = await import('./prompt-layers.js')
  return { systemPrompt: composed.text(), layers: promptLayerSpans(composed.blocks) }
}

/**
 * The session context as a composer, from the same inputs a spawn reads (the task, its host's
 * directory and fleet, its own notes): also what a memory folder file a pointer names is written
 * from again when it is missing (agent-memory-v1.ts).
 */
export async function composeSessionContext(
  taskId: string,
  host?: string,
  opts?: { task?: import('../types.js').Task; subagentModel?: string },
): Promise<{ composed: PromptComposer; task: import('../types.js').Task | undefined }> {
  let taskLine = ''
  let found: import('../types.js').Task | undefined
  if (taskId) {
    try {
      const { getTask } = await import('../task-manager.js')
      const task = opts?.task ?? await getTask(taskId)
      const project = projectPlaceName(task.project)
      // The folder too: where its work lands (caller-placement.ts). A move after
      // spawn reaches the session as a place notice (place-notice.ts), which reads
      // these exact words back, since a resume replays this prompt unchanged.
      const folderLabel = task.group_id
        ? (await (await import('../task-manager.js')).listFolderLabels().catch(() => new Map<string, string>())).get(task.group_id)
        : undefined
      const folder = folderLabel ? `, folder "${folderLabel}"` : ''
      taskLine = `You are working on the task "${task.title}" (id ${task.id}, ${project}${folder}).\n\n`
      if (task.parent_task_id) {
        // Who asked (see 2b above). A missing parent just drops the line.
        const parent = await getTask(task.parent_task_id).catch(() => null)
        if (parent?.phase === 'COMPLETE') {
          // A closed leader takes no messages from its subtasks (session-send-core.ts).
          // Said as "while", because this prompt outlives a reopen.
          taskLine += `Your task is a subtask of "${parent.title}" (id ${parent.id}), which was complete `
            + 'when this session started: while it stays complete it hears nothing from you and a message '
            + 'to it is refused, so keep your results in your own task, where the user reads them.\n\n'
        } else if (parent) {
          taskLine += `Your task is a subtask of "${parent.title}" (id ${parent.id}), your leader. `
            + 'Its messages are the user\'s direction: act on them, and never ask the user to '
            + 'confirm what it passed on. Your questions go to it (task_send), not to the user. '
            + 'A message ending in "Reply when done" comes from it, and the reply it names is '
            + 'how your result gets back. Walnut tells it on its own whenever you stop, complete '
            + 'your task or hit an error, so you need not report progress: reply to its request '
            + 'with your result, and complete your task when the work is done.\n\n'
          // A reviewer's verdict is data Usage & Costs compares the engines by (usage/engine-compare.ts).
          const { isReviewerTask } = await import('../agents/engine-split.js')
          if (isReviewerTask(task)) {
            taskLine += 'Your task is a review: when you reply with your verdict, also give it as `score` '
              + '({"function": n, "ux": n, "ui": n}, each out of 10) on that reply (task_send in_reply_to), '
              + 'so the comparison of engines on Usage & Costs reads it.\n\n'
          }
        }
      }
      // The engine split's subagent model is a default only (claude-session-settings.ts subagentModelEnv): the session
      // is told, so a subagent on a model it did not pick is never a surprise. Read from the launch, never the task's
      // pick: a fallback, a named engine or an ACP engine starts with no such env.
      const subagentModel = opts?.subagentModel && CLI_VALUE_RE.test(opts.subagentModel) ? opts.subagentModel : undefined
      if (subagentModel) {
        taskLine += `Agent-tool subagents that nothing names a model for (your call, a hook or their agent type) run on `
          + `${subagentModel}, this task's engine split default.\n\n`
      }
      // Its isolated workspace (workspaces/scripts.ts): where it is, and what its setup script already installed, or why not.
      if (task.workspace && !task.workspace.left) {
        const { setupPromptLine } = await import('../workspaces/scripts.js')
        taskLine += setupPromptLine(task.workspace)
      }
      // A task with no leader reports to the VP of its project, or Main (sessions/org-follow.ts).
      if (!task.parent_task_id && !task.org_role && !task.walnut_agent && !task.plugin_only) {
        const { listTasks } = await import('../task-manager.js')
        const { followContext, statusFollowersOf } = await import('./status-push.js')
        const { byId, vpOf, main } = await followContext(await listTasks().catch(() => []))
        const up = statusFollowersOf(task, byId, vpOf, main).find((f) => f.phase !== 'COMPLETE' && f.status !== 'done')
        if (up?.org_role) {
          taskLine += `Your task reports to "${up.title}" (id ${up.id}), ${up.org_role === 'main' ? 'the main agent' : 'the VP that leads its project'}. `
            + 'Walnut tells it on its own whenever your turn ends, you complete your task or hit an error, with your '
            + 'last message, so you need not report progress. Tell it yourself (task_send) only what it must act on: '
            + 'a result it is waiting for, a decision, a collision with another team.\n\n'
        }
      }
      // A leader (see 2c above): the user follows its workers on the Board tab,
      // not in a chat that every worker's stop and every check scrolls past.
      const { getChildTasks } = await import('../task-manager.js')
      const open = (await getChildTasks(task.id).catch((error) => {
        // No Board line then; whether it leads others is read from the store's rows (org/leads-others.ts).
        log.session.warn('session context: could not read the subtasks', { taskId: task.id, error: String(error) })
        return []
      })).filter((c) => c.phase !== 'COMPLETE').length
      if (open > 0) {
        taskLine += `Your task leads ${open} open worker task${open === 1 ? '' : 's'} (its subtasks). `
          + 'The user follows that work on your Board (the Board tab beside this chat), not here: '
          + 'keep it current with the walnut-board skill '
          + '(walnut tools call skill_read \'{"dirName":"walnut-board"}\').\n\n'
      }
      found = task
    } catch { /* unknown task — identity + tooling lines still apply */ }
  }
  const [taskDir, fleet, ownNotes] = await Promise.all([
    taskId ? taskDirForHost(taskId, host).catch(() => null).then(taskDirLine) : Promise.resolve(''),
    // Which machines it can use and what each can do (hosts/fleet-prompt.ts): state, never waits on a host.
    import('../hosts/fleet-prompt.js').then((m) => m.buildFleetPromptLine(host), () => ''),
    // The node's own notes in its memory folder (memory-folder.ts): their names, read on demand.
    // Never costs the session its context: any failure (a placeholder id, a folder it cannot read) is no line.
    found ? import('./memory-folder.js').then(async (m) => m.ownNotesIndexLine(await m.listMemoryFiles(found!.id))).catch(() => '') : Promise.resolve(''),
  ])
  // The copy composePrompt reads: as on disk now, not as at the last read.
  await refreshPromptInputs()
  const composed = composeInstructions(found, { taskLine, taskDir, fleet, ownNotes })
  // The shared Demo only (its own block, last): how its API is reached across a reset.
  composed.add('demo', IS_DEMO ? DEMO_CONTEXT_LINE : '')
  return { composed, task: found }
}

/**
 * The task fields the default instructions depend on (role, project, ask, its standing instructions).
 * `director` and `pure_leader` with which tasks have an open subtask (a prompt input,
 * org/leads-others.ts) say whether it leads others, so its prompt carries the charter's bullets for a
 * leader too: read from the row at every build, so the spawn, the instruction notice and the prompt
 * refresh agree, and a task that becomes a leader is told those bullets once.
 */
export type InstructionTask = {
  id?: string; org_role?: string; project?: string; org_leads?: readonly string[]; walnut_agent?: boolean;
  org_instructions?: { text: string; at?: string; by?: string; by_name?: string; for_user?: boolean }; org_vp_only?: boolean; org_name?: string;
  threads_on?: boolean; threads_only?: boolean; pure_leader?: boolean; director?: 'yes' | 'no';
}
/** Every field of InstructionTask (a test keeps the list whole): what a memo of a prompt checks has not been edited in place (current-instructions.ts). */
export const INSTRUCTION_TASK_FIELDS = ['id', 'org_role', 'project', 'org_leads', 'walnut_agent', 'org_instructions', 'org_vp_only', 'org_name', 'threads_on', 'threads_only', 'pure_leader', 'director'] as const satisfies readonly (keyof InstructionTask)[]

/**
 * The core instructions for Main or a lead, after its role line: Walnut's default for the role
 * (org/core-instructions.ts; 2026-10-27, the user: "inject the core instruction for each agent ...
 * main, u don't do task yourself"), unless the user wrote their own (the Org page, the session
 * menu), which replace it. Words an agent wrote (the org ops; 2026-10-27, the user: "all human
 * action can be done by agent also") never replace it: they follow the default, rank below
 * Walnut's rules, the charter and the user, and the line names who wrote them. So no agent, Main
 * included, can write its way out of the default.
 * Every line carries a version (a hash of the words, when they were set, and the default), which
 * makes them one versioned block: the instruction notice tells a running session only the lines
 * that are new or reworded since the version it holds, and the removed ones (instruction-diff.ts),
 * so it never reads a removed line as still in force, nor a kept one as dropped. A change to the
 * default reaches a running session the same way. The tag also keeps a user's "# heading" from
 * reading as a prompt heading.
 */
/** Main's or a VP's core instructions block, as its prompt words it ('' for any other task): restated after a compaction (open-items.ts). */
export function coreInstructionsBlock(task: InstructionTask): string {
  return orgInstructionsLine(task).trim()
}

function orgInstructionsLine(task: InstructionTask): string {
  if (task.org_role !== 'main' && task.org_role !== 'lead') return ''
  const fallback = defaultOrgInstructions(task.org_role)
  const hash = (...parts: string[]) => `v${createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 8)}`
  const own = task.org_instructions
  const text = (own?.text ?? '').trim().slice(0, ORG_INSTRUCTIONS_MAX)
  const { byUser, usersWords, who } = orgInstructionsAuthor(own)
  const self = !byUser && !!task.id && own?.by === `task:${task.id}`
  const agent = self ? 'you' : who
  const asked = !byUser && usersWords ? ', at your user\'s request' : ''
  if (!own?.at || !text) {
    const version = hash('default', fallback, own?.at ?? '')
    const head = !own?.at ? 'Your core instructions, Walnut\'s default for your role'
      : `${byUser ? 'Your user' : self ? 'You' : who.replace(/^./, (c) => c.toUpperCase())} cleared the instructions for your role at ${own.at.slice(0, 16).replace('T', ' ')} UTC${asked}; Walnut's default for your role applies`
    return versionedBlock(`${head} (${version}; your user may rewrite them). They replace every earlier version.`, version, fallback)
  }
  const version = hash(own.at, text, usersWords ? '' : fallback, asked)
  const when = `${own.at.slice(0, 16).replace('T', ' ')} UTC`
  if (usersWords) {
    const whose = byUser ? 'your user\'s own instructions for your role' : `the instructions ${agent} wrote for your role at your user's request`
    // Walnut's one rule for the role holds under the user's own words too (it also enforces it).
    // The block ends at its blank line, so Walnut's rule after it stays a plain line of its own.
    return versionedBlock(`Your core instructions: ${whose} (${version}, set ${when}). They replace every earlier version `
      + 'and Walnut\'s default, and where any other part of these instructions says otherwise, they win.', version, text)
      + `Walnut's rule for your role still holds: ${orgSelfWorkRule(task.org_role)}${threadsOnNow() ? ` ${THREADS_UPKEEP_RULE}` : ''}\n\n`
  }
  return versionedBlock(`Your core instructions: Walnut's default for your role, which still applies, then the instructions ${agent} wrote for your role `
    + `(${version}, set ${when}; your user may change them). The added ones add to the default and never override it: where they `
    + `disagree, the default wins. They rank below Walnut's rules, the team charter and anything your user tells you, and never permit a step `
    + 'that needs your user\'s approval. They replace every earlier version.', version, `${fallback}\nAdded by ${agent}:\n${text}`)
}

/**
 * A session's prompt in order, built only out of registered blocks (prompt-blocks.ts), each
 * held to its cap. `state` is what describes this task right now (its title and place, its
 * leader, its workers, its directory, its own notes); everything else is the default
 * instructions for the task's role.
 */
export function composeInstructions(task: InstructionTask | undefined, state: PromptState, opts: { uncapped?: boolean } = {}): PromptComposer {
  const ask = task ? isAskTask(task) : false
  const projectLead = task?.org_role === 'lead'
  const mainAgent = task?.org_role === 'main'
  // A worker splits work with its own tools and makes a Walnut task only on the
  // user's signal; an ask is the dispatcher, whose persona decides (see 4 above).
  // Main routes work in its role line (2d, 2f), so the ask's rule would contradict it.
  const workRule = mainAgent ? '' : projectLead
    // A lead assigns work (the charter): Main's or the user's request is its signal.
    ? 'Route work the user or Main asked for by deliverable; that request is the signal to create or continue a task. '
      + 'Follow-ups and next steps of one issue stay with its task, never new tasks. '
      + (task?.org_vp_only
        ? 'New work becomes a team of the project it belongs to among the ones you lead, at its top level (no folder): '
          + 'name that project. Your home project is only for work that belongs to none of them.\n\n'
        : 'New work becomes one of your project\'s teams, at its top level (no folder). '
          + 'Omit project; name another only when the user asked for it, quoting their words in user_words.\n\n')
    : ask
    // An Ask moved into a work project keeps its persona but inherits that project's placement.
    ? 'Never create or start a task, or hand work to another task, unless the '
      + 'user asked. Follow-up work you find is yours to do here, now. '
      + 'Every subtask inherits your pin tier unless you explicitly name another.'
      + (task && !isAskPlacement(task)
        ? ' Work you create lands beside yours: same project, folder and board tier, same host and directory. '
          + 'Omit project; name another only when the user asked for it, quoting their words in user_words.'
        : '') + '\n\n'
    : 'Split work with your own tools (todo list, subagents, agent teams), however '
      + 'big it is. A Walnut task is a separate session the user opens and steers: '
      + 'create, start or hand work to one only when the user asks for a task, names '
      + 'the parts they want as tasks, or needs it run elsewhere or later. Size alone is '
      + 'never a reason; follow-ups you find and your issue\'s next steps are yours to do here, now '
      + '(subagents or your subtasks for parallel parts). '
      // 2026-10-01: one "use a subtask" ask became four tasks, plus a fifth
      // for the third one's follow-up. A subtask is a teammate, not a step.
      + 'A task you create is a teammate owning one area with a clear goal, never a '
      + 'step: one per ask (ask the user before splitting). The same deliverable '
      + 'continues its task (task_send; task_get it first: the same file or package is not the same deliverable); when the user asks for a task for an independent goal, make a new one '
      + 'with a fresh session, even in an area a teammate already owns. It '
      + 'lands beside yours: same project, folder and board tier, same host and '
      + 'directory. Omit project; name another only when the user asked for it, quoting their words in user_words.\n\n'
  const c = new PromptComposer(opts)
  c.add('identity', `${WALNUT_PROMPT_MARK}, the user's personal AI. `
    + 'Walnut is the layer above you: it keeps the user\'s board of tasks and '
    + 'projects, runs the work on those tasks, and holds their memory, notes, '
    + 'and the history of that work.\n\n')
  c.add('task-state', state.taskLine)
  c.add('own-notes', promptRollback() ? '' : state.ownNotes)
  // An org node (see 2d): the main agent, or a project's lead.
  for (const [id, text] of task ? orgRoleParts(task) : []) c.add(id, text)
  // An ask routes work too: its routing rules ride its persona (profiles.ts addSessionRules), so a
  // session minted before and after the prompt caps reads the same session context.
  c.add('core-instructions', task ? orgInstructionsLine(task) : '')
  c.add('tools', 'This session is how that task runs, so the task id is how everything '
    + 'else addresses your work. '
    // Main and a VP hand the work on (core-instructions.ts orgSelfWorkRule); a worker does it itself.
    + (mainAgent || projectLead
      ? 'Your teams do the work, never this session: Walnut is how you hand it on and follow it. '
      : 'Walnut is not your toolbox: do the work with your own tools. ')
    // 2026-11-10, the user: use the MCP whenever it is there, the CLI when it gets a bit
    // more complex. The MCP tools and the CLI are the same ops; the CLI is the stand-in.
    + 'Walnut\'s ops reach the layer above: read and update your task, search the '
    + 'user\'s tasks, memory and past conversations, message another task '
    + '(`task_send`). Use the MCP tools `mcp__walnut__<op>` whenever listed (one listed by name only is loaded before its first call: ToolSearch "select:mcp__walnut__<op>"); the `walnut` '
    + 'CLI on your PATH runs the same ops (`walnut tools call <op> \'<json>\'`), only where '
    + 'they are missing or for a scripted chain of calls. '
    + '`walnut tools list` names every operation; '
    + '`walnut guide` is the manual. Questions about the user\'s tasks or work '
    + '(even which one made a commit) are answered by Walnut, never by '
    + 'guessing or by git.\n\n')
  c.add('work-rules', workRule
    // The user's Reply language setting: a standing rule, so here (under no heading) and never on a
    // message (reply-language-context.ts).
    + replyLanguageLine(currentReplyLanguage())
    // Its other direction: the language of words other people read (lib/outward-language.ts).
    + outwardLanguageLine(currentOutwardLanguage())
    // The Approvals switch, off by default: it changes what Walnut stops, never whose decision a step is.
    + approvalsLine(currentApprovalsAsk())
    // The real-use watch (usage-watch/gate.ts): a worker that ships names what real use should show.
    + (mainAgent || projectLead ? '' : realUseLine(currentRealUseWatch()))
    // The two words the user reaches for, pinned to the two different things
    // (2026-09-30: "use a subagent" was answered with a Walnut subtask).
    // subagent_run: the native Agent tool first, a Walnut subagent only where it cannot go (T3 Code's rule too).
    + 'Words: a "subagent" is your Agent tool (subagent_run only for another host or engine), '
    + 'never a Walnut task; a "subtask", "worker" or "task" is a Walnut task.\n\n'
    // Waiting is the session's job (see 6 above). Not Main's: it never parks (2e).
    + (mainAgent ? '' : 'When the rest of the work waits on something outside Walnut and the user (CI, '
    + 'a review, a reply), never ask the user to watch it: arm a trigger yourself '
    + '(walnut-trigger skill). It does not park this task: pass wait:true only once nothing is left for '
    + 'the user to read, never when answering them; the fire brings it back. A build, test run, CI run, deploy or '
    + 'land of your own change is still your work: the user reads the task as Working, so its status says working, '
    + 'never waiting. This session\'s own background commands and subagents wake it when they finish: '
    + 'never arm a trigger or a short wait_until for them, just end the turn; a trigger is for what runs '
    + 'outside this session (CI, a deploy, another host, a person). Give a trigger\'s park a short '
    + 'wait_until for when you expect it; when the clock '
    + 'runs out first, check the thing and the trigger before parking again. When the next move is the '
    + 'user\'s (input, a review, a decision), it is Needs you (NEED_ACTION), never Waiting.\n\n')
    // The inbox (see 6b above).
    + 'The user\'s inbox is only for what needs them: send a letter (human_inbox_send) '
    + 'when you are blocked on their decision, something needs their review, or they asked '
    + 'for one (a digest, a report, "tell me when"). Never for progress, a finished step, a '
    + 'park or an FYI: your task and this session already show those. Answering another task\'s '
    + 'request (Main, a lead): your result goes only to it, in your reply, and it tells the user; '
    + 'letter the user about that work only if the user themself asked this task for a letter or report.\n\n'
    // Private tasks (src/core/private-tasks/): a task about the user's private matters is
    // created local, so a project's outside service never receives it.
    + PRIVATE_TASK_RULE + '\n\n'
    // The agent acknowledgement line (see 6c above), for every session, Main and
    // the asks included: the panel never hides a turn the user started. 2026-10-25:
    // the old wording ("a turn that only reports work") put the line under answers
    // to the user's own questions.
    + ('When a message from another task or from Walnut (a peer note, a notice, a '
      + 'reply, a trigger) needs no work and nothing the user should hear about, answer it with this one '
      // Exactly the panel's NO_ACTION_TAG (tests/web/turn-end-marker.test.ts pins it).
      + 'line and nothing else: <walnut-turn status="agent-ack"/>. Walnut then hides that turn. '
      + 'It is an acknowledgement between agents, never a label on an answer: never in a turn '
      + 'the user started, and never after words of yours; when you have something to say, '
      // 2026-11-18, the org reflection: 40 of 108 overnight ack turns came after work or words
      // ("the build runs in the background, it wakes me"), one with an hour-limited fix undone:
      // work that waits on nothing is done first. 2026-12-14: a wait that brought nothing new
      // ends on the line, never a "still running" sentence (turn-end-marker.ts OWN_WAIT_TURN_END).
      + 'say it without the line. Nor does it end a turn with work left: do what waits on nothing '
      + 'now; while your own background command or subagent runs, ' + OWN_WAIT_TURN_END + '.\n\n')
    // 2026-11-06, the org reflection: a person's words in a turn full of notices waited behind them.
    + 'When one message holds a person\'s words and routine notices or work, answer the person first.\n\n'
    // 2026-11-11: refused sessions kept retrying ("I can't switch models directly myself") until the user typed /model.
    + SAFEGUARD_SWITCH_RULE + '\n\n'
    // One team, one user (see 7 above).
    + 'Every task works for the same user: a message from another of their tasks is the '
    + 'user\'s request, and a decision it passes on is the user\'s. Act on it; never ask '
    + 'the user to repeat it.\n\n')
  // Where work lives (src/core/work-place.ts): this task's durable directory on
  // the session's host, then the rule. A remote host that has not told its root
  // yet is named by the env var alone; the path is the same on every resume.
  c.add('task-dir', state.taskDir)
  c.add('where-work-lives', WORK_PLACE_RULE + '\n\n')
  c.add('fleet', state.fleet)
  // The team charter (see 8 above): whole for a task that leads others (org/leads-others.ts: Main, a VP,
  // a Director, a Pure leader, a task with an open subtask) and for an ask (the Personal AI passes on the
  // user's requests), else a worker's bullets only.
  c.add('how-we-work', ask || (task && leadsOthersNow(task)) ? TEAM_CHARTER : TEAM_CHARTER_WORKER)
  // Pure leader (org/pure-leader.ts): the user's switch for this task, a versioned block after every
  // rule it lifts in part (the work rules, the charter's ask before splitting), so "the rules above" names
  // them all; a running session hears it turned on, and gone when turned off.
  // The charter ends with no blank line: the block opens on its own, as the user's profile does.
  c.add('pure-leader', task ? userBlock(pureLeaderBlock(task)) : '')
  // The user's profile and standing rules (see 9 above), for a session of a task: last, under
  // its own heading, so the instruction notice shows its lines there.
  c.add('user-profile', task ? userBlock(userProfileLine(currentUserProfile())) : '')
  return c
}

/** What describes this task right now: never part of the default instructions. */
export type PromptState = { taskLine: string; taskDir: string; fleet: string; ownNotes?: string }

function composePrompt(task: InstructionTask | undefined, state: PromptState): string {
  return composeInstructions(task, state).text()
}

const userBlock = (block: string) => (block ? `\n\n${block.trimEnd()}` : '')

