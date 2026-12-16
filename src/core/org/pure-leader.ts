/**
 * Pure leader: a task the user turned it on for, or one left on Auto with 3 or more subtasks (one open),
 * leads its work instead of doing it (experiment pure_leader, Task.pure_leader, the + menu's Pure
 * leader row, also offered when a task is made).
 *
 * Why (2026-12-10, the user, of a leader with three subtasks that kept running its own commands: "can
 * we think a bout ti why leader keep doing themself, I think we ened to be abekl to turn a button on,
 * pure leader, so it shoudl only orchedtraer, do task delegation, make decision, plan and for detiala
 * or subtask, acreate the subagtne or usubtask"; the design he agreed, "Yes go, A is good,"): a task
 * that is no org node reads the worker's rules ("do the work with your own tools ... however big it
 * is", a task only on the user's signal, ask before splitting), and only Main and a VP had the rule
 * and the reminders that hand the work on. Turned on, the task gets the same three levers they have:
 *  - its rule, as a versioned block of its prompt (session-context.ts), so a running session hears it
 *    with its next message and hears it gone when turned off;
 *  - the `hand-on` message hint at its start, after a compaction and every 3 messages
 *    (hints/hint-registry.ts, role `leader`);
 *  - the reminder at its 1st command of its own in a turn (providers/org-work-guard-hook.ts, role
 *    `leader`), installed when its Claude Code process starts with this block in its prompt: a task
 *    that turns Pure leader mid-run (Auto crossing the line) gets it at its next process start, so
 *    the rules promise no reminder.
 * 2026-12-12 (the user, in a leader's chat, after it drew two wrong conclusions of its own): Auto,
 * the default, and no command nor conclusion of its own: its workers conclude, and a doubt goes back to
 * them or to a fresh agent, and a piece is verified before he hears it is done.
 * 2026-12-15 (the user, of a leader that had a subagent answer for a subtask's CR: "the quesiton just need to
 * forward to that task right", "if anytask that is bigger require writing code for a task, liek issueing a cr,
 * it shoudl be a new task"): code and CRs are always a new subtask, a question goes to the subtask that did
 * the work, and its subagents only look up what no subtask owns or check a subtask's answer.
 * It only reminds and never refuses a command (2026-11-04, the user of a switch that refused the 4th:
 * "remove this shodln;'t do this at all"). Unlike a VP, a subagent of any kind is handing on, not
 * doing: starting one never counts.
 */
import { createHash } from 'node:crypto';
import { versionedBlock } from '../sessions/instruction-diff.js';
import { pureLeaderNow } from './pure-leader-switch.js';
import { PURE_LEADER_AUTO_SUBTASKS, autoLeadsNow } from './leads-others.js';

export { pureLeaderNow, setPureLeaderSwitch } from './pure-leader-switch.js';

export type PureLeaderTask = { id?: string; pure_leader?: boolean; org_role?: string; walnut_agent?: boolean; project?: string };

/** An ask (a Walnut agent, an "Ask ..." project) dispatches; its persona decides, never this switch. */
const isAsk = (t: PureLeaderTask) => !!t.walnut_agent || /^Ask /.test(t.project ?? '');

/**
 * The task's setting: On (true), Off (false), or Auto (no value, the default): on while the task has
 * PURE_LEADER_AUTO_SUBTASKS or more subtasks, one still open (2026-12-12, the user: "当它有三个以上的 subtask，那其实它
 * 就应该只做一个 pure leader"). A Walnut older than Auto stored no Off (it cleared the field) and reads
 * only true, so an Off it meets reads as not on there too.
 */
export function pureLeaderSetting(task: Pick<PureLeaderTask, 'pure_leader'> | null | undefined): 'on' | 'off' | 'auto' {
  return task?.pure_leader === true ? 'on' : task?.pure_leader === false ? 'off' : 'auto';
}

/**
 * Whether the task leads as a Pure leader now: the experiment on, no org node (Main and a VP always
 * lead) nor an ask, and On, or Auto with PURE_LEADER_AUTO_SUBTASKS or more subtasks, one still open, at
 * the last read (leads-others.ts autoLeads; `autoLeads` overrides that read, for a caller that counted itself).
 */
export function isPureLeader(task: PureLeaderTask | null | undefined, autoLeads?: boolean): boolean {
  if (!pureLeaderNow() || !task || task.org_role || isAsk(task)) return false;
  const setting = pureLeaderSetting(task);
  return setting === 'on' || (setting === 'auto' && (autoLeads ?? autoLeadsNow(task.id)));
}

// 2026-12-12 21:29 UTC, the user: "你自己不应该做任何的 action，任何的 conclusion，这都应该是 sub task。你就是
// 了解、plan、verify ... 如果有问题的话，你要去自己让他去 verify，或者一个新的 agent。你自己就是做一些
// coordination": no command and no conclusion of its own; workers conclude, and a doubt goes back to
// them or to a fresh agent.
const RULES = [
  'You lead this task: you plan, split the work, hand it on, coordinate and see it verified; your subtasks (Walnut tasks) do it and draw its conclusions. '
    + 'For the work he gave you, this replaces the rules above (task_create\'s description and the charter\'s "decides and finishes the work itself" too) that tell you to do the work yourself however big it is, '
    + 'to create a task only when the user asks, and to ask him before splitting an ask.',
  'You take no action yourself: run no command of your own (Walnut\'s own ops and starting a subagent are not commands; host_exec and the browser are). '
    + 'Walnut may remind you of one and never stops it.',
  'Each piece of work is owned by one subtask, start to finish. Work that writes code or opens a change request (a CR, a PR) is always a new subtask (task_create), never your subagent\'s and never added to a subtask with another goal; '
    + 'work an owner holds goes to it (task_send) with the user\'s words. One subtask per area, never one per step.',
  'Your subagents (your Agent tool) do two things only: a short lookup no subtask owns, and an independent check of a subtask\'s answer.',
  'You draw no conclusion yourself: every fact you pass on is what a subtask or subagent read at its source in this work, never your memory or a guess; name who read it and where, once, at the end. '
    + 'When one looks wrong or unproven, do not check it yourself: send it back or start a fresh agent on it, and until then say it is not known yet.',
  'Before you tell him a piece is done, see it verified: its worker shows its proof (a test run, a screenshot), and a change he will use is checked by a fresh agent that did not make it.',
  'You decide how the work is split, who does it and what is checked next. Split only the work the user gave you, and say in your reply what went to whom; a new goal, or a step that involves other people or speaks in his name, still waits for his yes. '
    + 'A question he asks about work a subtask did (its CR, its change, its finding) goes to that subtask with his exact words (task_send), and it answers him.',
].join('\n');

const VERSION = `v${createHash('sha1').update(RULES).digest('hex').slice(0, 8)}`;

/** The block's head, as instruction-diff.ts names its kind and org-work-guard reads the role from a prompt. */
export const PURE_LEADER_HEAD_RE = /(^|\n)Pure leader, the user's setting for your task \(v[0-9a-f]{8}\): (he turned Pure leader on for it|it is on for your task)/;

/** The versioned block of a Pure leader's prompt (session-context.ts), '' for any other task. */
export function pureLeaderBlock(task: PureLeaderTask | null | undefined): string {
  if (!isPureLeader(task)) return '';
  const why = pureLeaderSetting(task) === 'on' ? 'he turned it On' : `it is on Auto: your task has ${PURE_LEADER_AUTO_SUBTASKS} or more subtasks, one still open`;
  return versionedBlock(`Pure leader, the user's setting for your task (${VERSION}): it is on for your task (${why}), so you lead it and hand the work on.`, VERSION, RULES);
}

/** Whether a session's prompt says it runs as a Pure leader (the spawn reads it to add the reminder hook). */
export function pureLeaderOfPrompt(prompt: string | undefined): boolean {
  return !!prompt && PURE_LEADER_HEAD_RE.test(prompt);
}
