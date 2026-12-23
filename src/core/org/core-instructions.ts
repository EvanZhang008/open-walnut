/**
 * Walnut's default core instructions for the CEO (Main) and a VP (a project lead): the one short
 * rule each reads at the top of its role, which the user sees and may rewrite on the Org page and
 * in the session menu (Task.org_instructions). 2026-10-27, the user: "can u make walnut able to
 * inject the core instruction for each agent? such as main, u don't do task yourself, u delegate
 * to other VP or task directly", after Main wrote a script and ran a device test itself.
 *
 * The prompt carries the user's own words when they set some, else this default
 * (sessions/session-context.ts orgInstructionsLine). Words saved equal to the default are no words
 * of the user's: the role keeps following the default, so a later change to it reaches the agent.
 * A task with no org role has none: the team charter is its core rule.
 *
 * Pure and shared: the web imports it through `@open-walnut/org-tree`; iOS reads it from
 * GET /api/v1/org/settings (`defaultInstructions`).
 */
import { DELEGATE_WORDS_HAND_ON } from '../delegate-words.js';
import { LEAD_ORDER_SHORT, LEAD_ORDER, LEAD_WHY } from './source-check.js';
import { THREADS_UPKEEP_RULE } from './thread-upkeep.js';
import { threadsOnNow } from './keeps-threads.js';

export type CoreInstructionRole = 'main' | 'lead';

/**
 * At which command of its own in one turn a session that leads is reminded to hand the rest on: past the odd look
 * its rule leaves it (source-check.ts LEAD_ORDER). 2026-11-03, the user: "U never never nver do it urslef unless it
 * is under 3 command run ... this si the most improt rule, for a VP or CEO"; never refused (2026-11-04, the user:
 * "remove this shodln;'t do this at all"; 2026-12-22: "I do not want to programmatically stop this"). Counted by
 * src/providers/org-work-guard-hook.ts. A Pure leader was reminded at its 1st from 12-12 to 12-22: a reminder in
 * almost every turn, in words that had nothing to do with the turn, and it changed nothing.
 */
export const ORG_SELF_COMMAND_LIMIT = 3;

/** 1st, 2nd, 3rd, 4th ... (English: the model reads it). */
export function ordinal(n: number): string {
  const t = n % 100;
  const suffix = t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** Who hears the hand-on rule: Main, a VP, or `leader`, a task the user turned Pure leader on for (pure-leader.ts). */
export type HandOnRole = CoreInstructionRole | 'leader';

/** How Main, a VP or a Pure leader hands work on, in the words every reminder of the rule uses. */
export function orgHandOn(role: HandOnRole): string {
  return role === 'main'
    ? 'task_send to the task that owns it, task_create for new work, or org_send to the VP of its project'
    : role === 'leader'
      // 2026-12-15, the user: a question goes to the task that did the work; code or a CR is a new task.
      ? 'task_send to the subtask that owns it (a question about its work too), task_create for new work (any code or CR is a new subtask), a read-only subagent for one question no subtask owns'
      : 'task_send to the team that owns it, or task_create for new work';
}

/**
 * The rule as the `hand-on` message hint says it at a session's start (core/hints/hint-registry.ts); after a compaction
 * the readback says it (source-check.ts LEAD_AFTER_COMPACTION). It no longer comes back every few messages: 2026-12-22,
 * the user: "every turn reminds you, I think that is a waste". Short: it rides a message.
 */
// 2026-11-19: the source-check rule rides here too, so it is in front of the node when it writes to the user.
// 2026-12-16: as one closing line, never a label on each sentence (SOURCE_CHECK_RULE).
// 2026-11-21: and how a hand-over passes the user's words on (delegate-words.ts).
export const ORG_HAND_ON_HINT = `you lead. To know or check something, ${LEAD_ORDER_SHORT}. `
  + 'Tell the user as fact only what was read at its source; the rest in your words, its source in one closing line. '
  + DELEGATE_WORDS_HAND_ON;

/** The rule, the first line of both defaults (also said when the user's own words replace them). */
export function orgSelfWorkRule(role: CoreInstructionRole): string {
  return `Never do the work yourself: your team does it (${orgHandOn(role)}), with what you saw so far in the hand-over. `
    + `${LEAD_WHY} ${LEAD_ORDER} Walnut's own ops are no look; host_exec is. Walnut reminds you at your ${ordinal(ORG_SELF_COMMAND_LIMIT)} command in a turn and never stops one. `
    + 'A full slot is no reason to do the work yourself: a start with no named host or folder waits for a free slot and starts by itself. Do not retry it. '
    + 'Explicit host or folder constraints still fail with 409 hosts_full.';
}

/**
 * Hand work by deliverable, never by component (2026-11-16, the user: a VP's most important job is to understand which
 * task a piece of work belongs to, and to create one when none owns it): a lead gave a new incident's fix to an open task that owned an
 * older code review in the same file, and another merged a website launch into a logo redesign's task. The steps (search several ways,
 * read the candidates' deliverable, first request and latest report, decide by meaning) are the task routing contract's, which every
 * session reads; this line makes them the dispatcher's main job. No check matches numbers or formats in a message (2026-11-17, the user:
 * "not generic"); the tools put each candidate's deliverable in front of the sender instead (task-deliverable.ts).
 */
export const DELIVERABLE_CHECK_RULE =
  'Finding the owner is your main job: for every hand-off (the user\'s follow-ups, a worker\'s report, an alert) follow the task routing '
  + 'steps (search several ways, read the candidates\' deliverable, first request and latest report, decide by meaning); an '
  + 'owner someone else names is a candidate too. A finished task whose delivered work came back, whose watch '
  + 'fired, or that led the last round of a recurring duty (an on-call week) is its owner (task_send force with a reason). The same package, component, file, place or person is no reason; when no task '
  + 'owns it, task_create. One issue is one task: hand an issue\'s next step (a fix, a second change, a comment, a reply) to the task '
  + 'that holds it and let it fan out on its own, never a sibling task per step. Two issues in one '
  + 'message of the user are two tasks.'

/**
 * A team's conclusion is its claim, never a fact the node may pass on as its own (2026-11-17, Main's decision after four VPs did
 * it on one day: one relayed a worker's plan that was wrong three times, one wrote an adviser's suggestion as a provider's rule, one
 * passed on a cause nobody had checked, one called a risk "bigger than you think" and took it back). Words only, no check in code
 * (the user: "Mostly prompt instruction, not ... hard code some rule by code").
 *
 * 2026-11-19, seven more misses on 11-18 with the rule in every VP's context, read from their own sessions: the caveat was written
 * in chat (34 of 127 replies of one VP) and almost never in a Brief (0 of 50), a thread summary (5 of 77) or a letter, which the user
 * reads without the chat; the claims were a Walnut status line ("no longer needs him" for a task that only went back to Working,
 * "Waiting" for a stale display string), a test result with no commit, two sources merged into one, an "ask them to confirm" turned
 * into a fact, and the VP's own memory of how a ticket state behaves. Each is named below, and WORD_TO_USER_RULE (thread-rules.ts) says it
 * again in the tools that write to the user.
 *
 * 2026-12-16, the user to a lead whose reply tagged nine sentences "the author says", "the author's view", "the
 * author's words": "you do not have to keep telling me the author's words, the author's reply. You are the leader, you
 * own all of it", and "you need to understand it ... write your core understanding there, not the small details". The
 * rule had asked for exactly that tagging ("say whose word it is", "keep each source's own words"). Now: the node tells
 * what it understands in its own words, and what it did not check carries one closing line naming its source. The
 * readback check lets such a line through (lib/readback-kinds.ts SOURCE_LINE).
 */
export const SOURCE_CHECK_RULE =
  'Tell the user as fact only what you, or a read-only subagent of yours, read at its source. Until then these are claims: a team\'s conclusion (a cause, '
  + 'number, rule, plan, risk or "done"), a status label Walnut shows read as more than it says (it can lag the task), a test result, and your own memory of how something works. '
  + 'You own what your teams find: understand a claim, tell its conclusion in your own words, and end with one line naming its source '
  + '(which task, the file path or link) and that you have not checked it, in your chat and just as much in a Brief, a thread summary or a letter. '
  + 'Label no sentence as someone\'s word ("the author says"). Still, never merge two sources into one, or make "ask them to confirm" a fact. A test result names the '
  + 'commit it ran on; a risk says who it hits and how much.';

/** Which decisions are the user's, as both defaults say it. */
const USER_KINDS_RULE =
  'Just the user\'s own go to them: an outward message or post, anything in their name or involving other people, spending, credentials, permissions, deleting cloud resources or data, '
  + 'a hard-to-reverse choice no rule covers, and a fact only they have; when you bring one, say which kind (Walnut checks). Undoing '
  + 'what an agent broke, choosing between reasonable options and anything reversible are never theirs.';

/** Deciding in the user's place what a task below asks them, as both defaults say it. */
const ANSWERS_ASK_RULE =
  'A question a task below you asks the user that you decide: send it with task_send answers_ask=true, which takes it off the '
  + 'user\'s Needs you and tells the task once; a note or your chat alone leaves it asking. An ask of the user\'s own kinds '
  + 'needs user_words quoting their yes: your decision is not it.';

export const DEFAULT_ORG_INSTRUCTIONS: Readonly<Record<CoreInstructionRole, string>> = {
  main: [
    orgSelfWorkRule('main'),
    'Do not do task work yourself. Hand each piece of work on, as above: every investigation, script, build, review and test, on a device too. '
      + 'Your job: who does what, a clear hand-over, follow-up, and telling the user what needs them.',
    DELIVERABLE_CHECK_RULE,
    SOURCE_CHECK_RULE,
    `A question a team brings you, decide it yourself and tell the team. ${USER_KINDS_RULE}`,
    ANSWERS_ASK_RULE,
    THREADS_UPKEEP_RULE,
  ].join('\n'),
  lead: [
    orgSelfWorkRule('lead'),
    'Your teams do the work; you assign it, coordinate across teams and unblock them, and Walnut tells you when a deliverable moves.',
    DELIVERABLE_CHECK_RULE,
    SOURCE_CHECK_RULE,
    `A question a team brings you, decide it yourself and tell the team, however weighty it feels; being unsure is no reason to pass it up. ${USER_KINDS_RULE}`,
    ANSWERS_ASK_RULE,
    THREADS_UPKEEP_RULE,
  ].join('\n'),
};

/**
 * The role's default, or '' for a task with no org role. With Threads off as a whole (the experiment
 * threads, keeps-threads.ts) it holds no rule about keeping them: the role has none to keep.
 */
export function defaultOrgInstructions(role: string | undefined, threads = threadsOnNow()): string {
  if (role !== 'main' && role !== 'lead') return '';
  const def = DEFAULT_ORG_INSTRUCTIONS[role];
  return threads ? def : def.split('\n').filter((line) => line !== THREADS_UPKEEP_RULE).join('\n');
}

const norm = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Words that are the role's default (whitespace aside): no words of the user's. Either reading of
 * it, with Threads on or off, so words saved while they were on stay the default once they are off.
 */
export function isDefaultOrgInstructions(role: string | undefined, text: string): boolean {
  const said = norm(text);
  return [true, false].some((threads) => { const def = defaultOrgInstructions(role, threads); return !!def && said === norm(def); });
}

/**
 * The words the role's agent reads, as an editor's box shows them: the user's own words (or words an
 * agent wrote at the user's request); Walnut's default followed by an agent's added lines; or the
 * default alone. Saved back edited, the box is the user's words with the default still in them, so
 * fixing one word of an agent's line never drops the default unseen.
 */
export function orgInstructionsShown(role: string | undefined, stored?: { text?: string; by?: string; for_user?: boolean } | null): string {
  const def = defaultOrgInstructions(role);
  const text = (stored?.text ?? '').trim();
  if (!text) return def;
  const users = !stored?.by || stored.by === 'human' || stored.for_user === true;
  return users || !def ? text : `${def}\n\n${text}`;
}
