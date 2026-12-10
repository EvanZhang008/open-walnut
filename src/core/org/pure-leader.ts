/**
 * Pure leader: a task the user turned it on for leads its work instead of doing it (experiment
 * pure_leader, Task.pure_leader, the + menu's Pure leader row).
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
 *  - the reminder at its 3rd command of a turn (providers/org-work-guard-hook.ts, role `leader`),
 *    installed when its Claude Code process starts with this block in its prompt.
 * It only reminds and never refuses a command (2026-11-04, the user of a switch that refused the 4th:
 * "remove this shodln;'t do this at all"). Unlike a VP, a subagent of any kind is handing on, not
 * doing: starting one never counts.
 */
import { createHash } from 'node:crypto';
import { versionedBlock } from '../sessions/instruction-diff.js';
import { ORG_SELF_COMMAND_LIMIT, ordinal } from './core-instructions.js';
import { pureLeaderNow } from './pure-leader-switch.js';

export { pureLeaderNow, setPureLeaderSwitch } from './pure-leader-switch.js';

export type PureLeaderTask = { pure_leader?: boolean; org_role?: string; walnut_agent?: boolean; project?: string };

/** An ask (a Walnut agent, an "Ask ..." project) dispatches; its persona decides, never this switch. */
const isAsk = (t: PureLeaderTask) => !!t.walnut_agent || /^Ask /.test(t.project ?? '');

/** Whether the task's own switch holds: on, the experiment on, and no org node (Main and a VP always lead) nor an ask. */
export function isPureLeader(task: PureLeaderTask | null | undefined): boolean {
  return pureLeaderNow() && task?.pure_leader === true && !task.org_role && !isAsk(task);
}

const RULES = [
  'You lead this task: you plan, decide and hand the work on, and your subagents (your Agent tool) and your subtasks (Walnut tasks) do it. '
    + 'For the work he gave you, this replaces the rules above (and task_create\'s description) that tell you to do the work with your own tools however big it is, '
    + 'to create a task only when the user asks, and to ask him before splitting an ask into several tasks.',
  `Run at most ${ORG_SELF_COMMAND_LIMIT} commands of your own in a turn, and only to look; Walnut's own ops and starting a subagent do not count, host_exec and the browser do. `
    + `Walnut reminds you at your ${ordinal(ORG_SELF_COMMAND_LIMIT)} and never stops a command.`,
  'A detail or a bounded piece that comes back within this turn (a lookup, a count, a draft, a check, a build) goes to a subagent. '
    + 'A whole piece of work that runs on or needs its own session, host or follow-up goes to a subtask: task_create for a new one, one per area and never one per step, '
    + 'or task_send to the subtask that already owns it, with the user\'s words and what you saw so far.',
  'Split only the work the user gave you, and say in your reply what went to whom; a new goal, or a step that involves other people or speaks in his name, still waits for his yes.',
  'A question he asks you directly is yours to answer: look with a subagent and answer it yourself. Read what comes back, decide, and tell him.',
].join('\n');

const VERSION = `v${createHash('sha1').update(RULES).digest('hex').slice(0, 8)}`;

/** The block's head, as instruction-diff.ts names its kind and org-work-guard reads the role from a prompt. */
export const PURE_LEADER_HEAD_RE = /(^|\n)Pure leader, the user's setting for your task \(v[0-9a-f]{8}\): he turned Pure leader on for it/;

/** The versioned block of a Pure leader's prompt (session-context.ts), '' for any other task. */
export function pureLeaderBlock(task: PureLeaderTask | null | undefined): string {
  if (!isPureLeader(task)) return '';
  return versionedBlock(`Pure leader, the user's setting for your task (${VERSION}): he turned Pure leader on for it, so you lead it and hand the work on.`, VERSION, RULES);
}

/** Whether a session's prompt says it runs as a Pure leader (the spawn reads it to add the reminder hook). */
export function pureLeaderOfPrompt(prompt: string | undefined): boolean {
  return !!prompt && PURE_LEADER_HEAD_RE.test(prompt);
}
