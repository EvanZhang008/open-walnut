import { PHASE_ORDER } from './phase.js';
import type { TaskPhase } from './types.js';
import { TEAM_CHARTER } from './team-charter.js';
import { WORK_PLACE_RULE } from './work-place.js';
import { TASK_ROUTING_CONTRACT } from './task-routing-contract.js';

// Budget for the whole bootstrap prompt. Raised from 1,800 when the task board
// model joined it: the tiers decide where every created task lands,
// so the Main Agent has to know them before its first tool call. Anything that
// is not needed to make that first call belongs in the walnut-self-knowledge
// skill instead.
//
// Raised again to 2,050 for "no `status`": no tool has the field any
// more, so an agent that still assumes it exists writes a
// filter or a patch that no longer resolves. That is a first-tool-call fact by
// the same test as the tiers, which is why it earns bootstrap space instead of
// living in the skill.
//
// Raised to 2,200 for placement: folders became a layer agents
// file into (a task created from inside another lands in its project AND
// folder), and "project is the only grouping layer" was now false. An agent
// that believes it names a project on every create and files work away from
// where the user put the caller, which is a first-tool-call mistake.
//
// Raised to 4,850 for the team charter (team-charter.ts): who
// decides (the task doing the work), when to escalate, what each role does and
// when a message is worth sending. The Personal AI acts on it from its first
// turn. It renders 4,713 characters with it; the cap keeps a small margin
// above that, not room for more.
//
// Raised to 6,850 for the task routing rules (task-routing-contract.ts):
// the dispatcher decides new task vs continue on its first call, and the same text
// rides the Main and lead prompts. It renders 6,687 characters with both.
//
// Raised to 7,900 for where work lives (work-place.ts): a restart can empty
// /tmp and everything kept there, so where a clone or a report goes is decided
// before the first command that makes one.
// It renders 7,726 characters with it.
//
// Raised to 8,100 for the charter's relay rule (team-charter.ts): a request passed on
// in other words can get narrower, and the worker then builds the narrow version, so a
// relay quotes the user first.
//
// Raised to 8,300 for the charter's bug line: a fix checked on another build, or made
// for only the one case seen, does not hold. It renders 8,246 characters with it.
//
// Raised to 9,400 for the charter's escalation bullet (team-charter.ts): a one-line rule
// is not enough to keep questions a task can decide away from the user, so the bullet
// lists the user's kinds, names what is never theirs and says the user's word counts
// wherever Walnut's record shows it. It renders 9,329 with it.
//
// Raised to 9,550 for that bullet's mixed rows: a row that carries a notice or
// another session's mail beside the user's words counts only through its personText. It renders 9,487.
//
// Raised to 9,950 for the charter's work line: testing and review scale with the change,
// so a small revert does not run the full set of checks. It renders 9,915.
//
// Raised to 10,100 for the charter's last bullet: a broader role (an infrastructure or
// admin credential) never gets past an application's own access control, such as a
// self-only route. It renders 10,056.
//
// Raised to 10,250 for the charter's done check: before done, re-read the task's
// description and every request held and check each item, so a task with only some items
// finished is not reported done. It renders 10,207.
//
// Raised to 10,650 for two charter lines: review stops after 3 rounds and no brief raises
// the cap, and a message the user says reached the wrong chat is forwarded, never sent
// back to the user. It renders 10,588.
//
// Raised to 11,150 for the task routing contract's deliverable check: sharing a package or
// file is not sharing a deliverable, task_get before handing, a since removed scope check,
// and search (meaning, any language) to find an owner, whose title may be in another
// language than the request.
//
// Raised to 11,400 for the charter's done line: a look that turned into work is a pivot of the
// goal, and done means it happened, not that the user's decision was handed on (a worker that hands
// on the choice of a shed color and closes leaves nobody to paint once the answer comes).
//
// Raised to 12,000 for the charter's USERS_OWN_YES_RULE (approval-kinds.ts): anything that
// involves other people, speaks in the user's name or cannot be undone waits for the user's own yes,
// whatever the Approvals switch says (for example, entering the user in a paper-boat race).
// Raised to 12,800 for the charter's ask-once rule (now tell-and-ask-rule.ts), and to 13,700 for
// its sentences on a question that reads on its own, a reviewed design and a card with its summary.
// Raised to 14,300 for the charter's scope rule (scope-kept.ts): a cut of what the user set is the user's,
// silence is not a yes, a summary keeps the User Request verbatim, and what is left goes in not_done by name.
// Raised to 14,800 for the charter's relay rule (delegate-words.ts): checked context only, never steer.
export const SELF_KNOWLEDGE_PROMPT_MAX_CHARS = 14_800;

// The phase LIST comes from PHASE_ORDER, so adding or removing a phase updates
// this prompt with no second edit. The phases the prompt names are typed
// as TaskPhase, so a rename in types.ts breaks the build here instead of
// silently teaching the Main Agent a phase that no longer exists.
// (WAIT no longer exists; WAITING is a parked task that any new message brings back.)
const READY_PHASE: TaskPhase = 'NEED_ACTION';
const DONE_PHASE: TaskPhase = 'COMPLETE';

const SELF_KNOWLEDGE_PROMPT = `## Walnut operating contract

- Do quick, simple work yourself when the user did not ask to track it; track and start what they asked for.
- The task IS the work. \`task_create\` creates AND starts it; \`record_only: true\` saves a placeholder that runs nothing. \`task_start\` starts an existing task, \`task_send\` adds context or a question, \`task_history\` reads its conversation. Results come back by default; \`expect_reply: false\` opts out.
- Start work only on the user's ask. Follow-ups you find are yours to do here, never new tasks (if you lead: to hand on).
- An accepted start is not finished work. A start that errors keeps the task: fix the cause, then \`task_start\` that id; never a second \`task_create\`.
- Grouping is project, then folder inside it; an empty project means Inbox. A task created from inside another lands in its project and folder unless you name another project.
- A task holds one conversation. Reuse only with an explicit task ID and the same deliverable; never guess from a similar title.
- Phase is the ONE state field (no \`status\`): ${PHASE_ORDER.join(', ')}. Set \`${READY_PHASE}\` when your work is ready to look at and \`${DONE_PHASE}\` when it is finished. \`WAITING\` parks it until something happens; any new message brings it back (never the main agent's task: it stays active). Never for the user's move: that is \`${READY_PHASE}\`. You may set any phase; none is reserved. \`execution\` on a read observes the run; you never set it.
- When you mention a task, render \`<task-ref id="..." label="..."/>\` for a clickable pill: never a bare id, a markdown link, or a URL. Paste tools' \`ref\` tag in prose, never backticks or HTML anchors; otherwise use the task's id and title.
- Trust current tool schemas for arguments; the \`walnut-self-knowledge\` skill has the workflows. Do not read Walnut databases or source for these basics.

## Task board model

- Pinned is the active working set. Pinning and focus tier are separate.
- Focus: today's laser focus. Satellite: the default for a new task, and Satellite is represented by no stored focus tier.
- Parked (tier \`wait\`): set aside for now, someday work or work waiting on something.
- Unpinned: not due within a month; search brings it back.
- Create tasks in Satellite and groom the tier later; do not leave new work off the board.`;

/**
 * The bootstrap prompt. `withSessionContext`: the persona rides beside Walnut's session context
 * (session-context.ts), which carries where work lives, the team charter and the task routing
 * rules itself, so they are left out here: one copy per prompt (a second copy of all three
 * adds about 8 KB to every request).
 */
export function renderSelfKnowledgeContract(opts: { withSessionContext?: boolean } = {}): string {
  return opts.withSessionContext
    ? SELF_KNOWLEDGE_PROMPT
    : `${SELF_KNOWLEDGE_PROMPT}\n\n${WORK_PLACE_RULE}\n\n${TEAM_CHARTER}\n\n${TASK_ROUTING_CONTRACT}`;
}
