/**
 * The message-hint registry: every piece of Walnut text that rides a message to a
 * session's model, defined in ONE place. A hint is an entry here (built in) or in
 * config `session.hints` (custom); the send pipeline (hint-send.ts) asks the
 * registry which hints a message carries, so adding a hint is adding an entry,
 * never a change to a send path.
 *
 * Each entry says:
 *   - its text (`render`; a custom hint's fixed `text`),
 *   - what it currently says (`identity`, compared by the `on_change` trigger),
 *   - when it goes out (`triggers`, any one that holds sends it; hint-schedule.ts),
 *   - who gets it (`audience`: roles, agent ids, session ids; empty = everyone),
 *   - where it goes (`placement`: before or after the message).
 *
 * The user and agents change an entry through the same route (`/api/v1/hints`,
 * ops hint_list / hint_set / hint_reset); a change is a config override on top
 * of the built-in default, so "reset" is deleting the override.
 *
 * Standing rules a session should always hold (core instructions, routing rules)
 * are NOT hints: they live in the system prompt and reach a running session through
 * the instruction notice (sessions/instruction-notice.ts).
 */

import type {
  Config, MessageHintRole, MessageHintSettings, MessageHintTrigger, SessionOutputMode,
} from '../types.js';
import {
  RICH_OUTPUT_MODE_OFF_INSTRUCTION, RICH_OUTPUT_MODE_ON_INSTRUCTION, RICH_OUTPUT_MODE_REMINDER, resolveEffectiveOutputMode,
} from '../sessions/output-mode.js';
import { VOICE_REPLY_TEXT } from '../sessions/voice-reply.js';
import { voiceCutText, type VoiceCut } from '../sessions/voice-cut.js';
import { voiceStateIdentity, voiceStateText, type VoiceState } from '../sessions/voice-state.js';
import { sentFromArg, sentFromOfArg, sentFromText } from '../sessions/sent-from.js';
import { getHintContext, hintContextText } from './hint-context.js';
import { ASK_THREAD_RE, askHintText, askNameOf } from '../sessions/ask-thread.js';
import { briefHintText, type BriefHintState } from '../sessions/brief-hint.js';
import { threadHintText, threadsTidyText, type ThreadHintState, type ThreadsTidyState } from '../org/thread-capture.js';
import { tasksDoneNamed, type TasksDoneSaid } from '../org/thread-tasks-done.js';
import { heldIdentity, threadsHeldChangeText, threadsHeldText, type ThreadsHeldState } from '../org/threads-held.js';
import { pilesDue, pileText } from '../org/unread-pile.js';
import { ROLE_RULES_HINT, USER_WORDS_HINT, WALNUT_ONLY_KINDS } from './hint-origin.js';
import { threadsOnNow } from '../org/keeps-threads.js';
import { ORG_HAND_ON_HINT } from '../org/core-instructions.js';
import { teamGuidanceChangeText, teamGuidanceIdentity, teamGuidanceText, type TeamGuidanceState } from '../org/reflection/team-guidance-hint.js';
import { orgRulesIdentity, orgRulesText, type OrgRulesState } from '../org/org-rules-hint.js';

export const HINT_TRIGGERS: readonly MessageHintTrigger[] = [
  'every_turn', 'every_n_turns', 'session_start', 'after_compaction', 'on_change', 'on_request',
];
export const HINT_ROLES: readonly MessageHintRole[] = ['main', 'lead', 'worker', 'ask', 'other'];
export const HINT_KIND_RE = /^[a-z][a-z0-9-]{1,40}$/;
export const HINT_TEXT_MAX = 2000;
export const HINT_EVERY_MAX = 1000;

/** What a hint's content functions read. */
export interface HintContentInput {
  config: Pick<Config, 'session'> | null;
  record: {
    output_mode?: SessionOutputMode;
    threadMeta?: ReadonlyArray<{ seq?: number; thread?: string; title?: string; question?: string }>;
    asksSent?: ReadonlyArray<{ thread: string; name: string }>;
  } | null;
  /** The send asked for this hint (`on_request`), with its argument. */
  request?: { arg?: string };
  /** The identity this session was last told, if any. */
  toldHash?: string;
  /** The words of the message the hint rides. */
  message?: string;
  /** Main's or a lead's chat: is the user away from it (org/user-away.ts)? Absent elsewhere. */
  away?: { away: boolean; lastSeenAt: number | null } | null;
  /** Main's or a lead's chat: the focus space the user is in (focus-spaces/active.ts), null = none. Absent elsewhere. */
  focus?: { name: string; until?: number } | null;
  /** Main's or a lead's Brief: how old, what moved since (sessions/brief-hint.ts). Absent elsewhere. */
  brief?: BriefHintState | null;
  /** Main's or a lead's chat: the user's message was filed as this thread (org/thread-capture.ts). */
  thread?: ThreadHintState | null;
  /** Main's or a lead's Threads that need its decision now (org/thread-capture.ts threadsTidyOf). */
  threadsTidy?: ThreadsTidyState | null;
  /** What a node that keeps Threads holds on them (org/threads-held.ts). Absent elsewhere. */
  threadsHeld?: ThreadsHeldState | null;
  /** Messages since this hint was last told to the session, and when; absent when never told. */
  sinceTold?: number;
  toldAt?: string;
  /** When its last whole statement went out (the last one may have told only what changed). */
  wholeAt?: string;
  /** The role of the session's task, as the audience rules see it (hint-send.ts hintTargetOf). */
  role?: MessageHintRole;
  /** The session's task is a Pure leader (org/pure-leader.ts isPureLeader): it hears the hand-on hint by its own switch. */
  pureLeader?: boolean;
  /** The guidance of the node that manages the session's task (org/reflection/team-guidance-hint.ts). */
  teamGuidance?: TeamGuidanceState | null;
  /** The ORG rules and memory of the nodes above the session's task (org/org-rules-hint.ts). */
  orgRules?: OrgRulesState | null;
  /** Main's or a lead's first rules (org/role-rules.ts). */
  roleRules?: string | null;
  /** His words in the task, when a compaction's readback of them is still due (hint-send.ts userWordsDue). */
  userWords?: string | null;
  /** The reading of this session's last spoken answer was cut, and it was not told yet (sessions/voice-cut.ts). */
  voiceCut?: Pick<VoiceCut, 'id' | 'heard' | 'unheard'> | null;
  /** On a voice message to Main: the team's lists now (sessions/voice-state.ts). Absent on every other message. */
  voiceState?: VoiceState | null;
}

/** `part`: this text is only what changed; the whole statement keeps its place in the schedule (hint-schedule.ts). */
export interface HintRender { text: string; arg?: string; part?: boolean; /** The cards the list of threads names as having every task complete: kept as said once the message is out (thread-tasks-done.ts). */ tasksDone?: TasksDoneSaid }

interface HintSpec {
  kind: string;
  label: string;
  description: string;
  /** Triggers this hint can use at all (a request-only hint has no schedule). */
  allowed: readonly MessageHintTrigger[];
  defaults: Required<Pick<MessageHintSettings, 'enabled' | 'triggers' | 'placement'>> & { every_turns?: number; audience?: MessageHintSettings['audience'] };
  /** What it says now; null = nothing to say to this session. */
  identity(input: HintContentInput): string | null;
  /** Its text for this send, given why it is due; null = say nothing this time. */
  render(input: HintContentInput, reasons: ReadonlySet<MessageHintTrigger>): HintRender | null;
  /** Kinds that say this and more: on a message that carries one, this hint counts as told and adds no text. */
  coveredBy?: readonly string[];
}

/** The `still-lead` hint: who it is and why, in one sentence. */
export const STILL_LEAD_TEXT = 'you still lead: hand the work to the task that owns it or to a subagent, never do it yourself, because your context has to hold all of your team\'s work.';

const SCHEDULED: readonly MessageHintTrigger[] = HINT_TRIGGERS.filter((t) => t !== 'on_request');
const periodicOnly = (reasons: ReadonlySet<MessageHintTrigger>) =>
  [...reasons].every((r) => r === 'every_turn' || r === 'every_n_turns');

const BUILT_IN: readonly HintSpec[] = [
  {
    kind: 'question',
    label: 'Question number',
    description: 'Names an Ask here question by its thread number and name, and asks the model to put its answer inside a tag with that number, so the answer is filed under that question and nothing else is.',
    allowed: ['on_request'],
    defaults: { enabled: true, triggers: ['on_request'], placement: 'before' },
    identity: (i) => (i.request?.arg ? `question ${i.request.arg}` : null),
    render: (i) => {
      const thread = i.request?.arg;
      if (!thread || !ASK_THREAD_RE.test(thread)) return null;
      // A follow-up in the thread keeps the name its first send gave it: the answer must match both.
      const sent = i.record?.asksSent?.find((a) => a.thread === thread);
      const flat = /^\d+$/.test(thread) ? Number(thread) : null;
      const name = sent?.name ?? askNameOf(i.record?.threadMeta?.find((m) => (m.thread ?? (m.seq !== undefined ? String(m.seq) : '')) === thread || (flat !== null && m.seq === flat && !m.thread)), i.message);
      // The answer is filed ONLY from the tag (2026-11-03, the user: "we must make it strict ...
      // the thread-id and thread name in a html tag format, in the first send"; "each question has
      // a thread id and thread name, and they must match, each ask from us in that thread also
      // remind model about this, the thread can be nested"). The reader is web/src/utils/ask-answer.ts;
      // the Stop hook names a question still without one (src/core/sessions/ask-unanswered.ts).
      return { arg: thread, text: askHintText(thread, name) };
    },
  },
  {
    kind: 'rich-output',
    label: 'Rich output',
    description: 'Tells the model the session is on rich output (markdown first, HTML and SVG where markdown has no shape), and that it is off again after a switch. At session start, after a compaction and on a switch.',
    allowed: SCHEDULED,
    // No reminder every few messages (2026-11-06, the user: "Yes reduce"): the start and the compaction carry it.
    // every_turns stays the spacing a person gets when they turn every_n_turns back on.
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'on_change'], every_turns: 5, placement: 'after' },
    identity: (i) => resolveEffectiveOutputMode(i.record, i.config),
    render: (i, reasons) => {
      const mode = resolveEffectiveOutputMode(i.record, i.config);
      if (mode === 'markdown') {
        // Plain markdown is what a model does untold: only a switch away from rich needs words.
        return reasons.has('on_change') && i.toldHash === 'rich' ? { text: RICH_OUTPUT_MODE_OFF_INSTRUCTION } : null;
      }
      return { text: periodicOnly(reasons) ? RICH_OUTPUT_MODE_REMINDER : RICH_OUTPUT_MODE_ON_INSTRUCTION };
    },
  },
  {
    kind: 'sent-from',
    label: 'Which app sent it',
    description: 'On every message a person sends: the app it came from (the iPhone app, the web console in a browser, the Mac app) and whether it was spoken in voice mode, dictated or typed, so the session knows which client the words are about.',
    // Before voice-reply: voice mode's block stays last, it overrides the output style for that reply.
    // Walnut asks for it on each person's send itself (hint-send.ts sentFromRequested); a client's own ask is dropped.
    allowed: ['on_request'],
    defaults: { enabled: true, triggers: ['on_request'], placement: 'after' },
    identity: (i) => (sentFromOfArg(i.request?.arg) ? `sent-from ${i.request!.arg}` : null),
    render: (i) => {
      const from = sentFromOfArg(i.request?.arg);
      return from ? { arg: sentFromArg(from), text: sentFromText(from) } : null;
    },
  },
  {
    kind: 'voice-state',
    label: 'The team, on a voice message to Main',
    description: 'On a message the user says to Main in voice mode (experiment voice_central): the team\'s three lists as they stand now, what needs the user, what is being worked on and what waits, at most 15 tasks each, so Main answers in its first sentence. All of it the first time and after a compaction, then only the lists that moved, and nothing when none did.',
    // Only a voice message has the lists to say (hint-send.ts), so its triggers never put them on another one.
    allowed: ['session_start', 'after_compaction', 'on_change'],
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'on_change'], placement: 'after' },
    identity: (i) => (i.voiceState ? voiceStateIdentity(i.voiceState) : null),
    render: (i, reasons) => (i.voiceState ? { text: voiceStateText(i.voiceState, [...reasons].every((r) => r === 'on_change') ? i.toldHash : undefined) } : null),
  },
  {
    kind: 'voice-reply',
    label: 'Voice reply',
    description: 'On a voice send (voice mode on the phone or the web): answer with a short spoken part first.',
    allowed: ['on_request'],
    defaults: { enabled: true, triggers: ['on_request'], placement: 'after' },
    identity: (i) => (i.request ? 'voice' : null),
    render: (i) => (i.request ? { text: VOICE_REPLY_TEXT } : null),
  },
  {
    kind: 'voice-interrupted',
    label: 'Spoken answer cut short',
    description: 'After the person cut the reading of an answer short (voice mode on the phone or the web, by talking over it or a tap): the next message says how much of it they heard. Once for a cut.',
    // Its identity is the cut's id, so the two triggers together send it once: `session_start` for a
    // session never told one, `on_change` for a cut after one it was told (hint-schedule.ts). No
    // other trigger fits: any of them would say the same cut again.
    allowed: ['session_start', 'on_change'],
    defaults: { enabled: true, triggers: ['session_start', 'on_change'], placement: 'after' },
    identity: (i) => i.voiceCut?.id ?? null,
    render: (i) => (i.voiceCut ? { text: voiceCutText(i.voiceCut) } : null),
  },
  {
    kind: 'object-context',
    label: 'What the person asks about',
    description: 'On a message asked from an object (a web page in the browser side panel, a mail, a tab the person let the ask act in): what Walnut knows of it, beside the person\'s words instead of inside them.',
    allowed: ['on_request'],
    defaults: { enabled: true, triggers: ['on_request'], placement: 'before' },
    identity: (i) => (i.request?.arg ? `context ${i.request.arg}` : null),
    render: (i) => {
      const c = getHintContext(i.request?.arg)
      return c ? { arg: i.request!.arg!, text: hintContextText(c) } : null
    },
  },
  {
    kind: 'user-away',
    label: 'User away',
    description: 'Main, the leads and a task with Threads on hear one line when the user has been away from this chat for a while, and one when he is back. What needs him then and is on none of his threads goes to his inbox; steps on the way stay in the status line until he is back.',
    allowed: SCHEDULED,
    defaults: { enabled: true, triggers: ['session_start', 'on_change', 'after_compaction'], placement: 'after' },
    // 2026-10-31, the user: when he is not in a node's chat, an important update goes to his inbox.
    // 2026-11-04, the user: one place per update; a thread's news stays in its thread (thread-rules.ts).
    // No time in it: a restart that forgets a heartbeat must not make the same absence news again.
    identity: (i) => (!i.away ? null : i.away.away ? 'away' : 'present'),
    render: (i) => {
      if (!i.away) return null;
      if (i.away.away) return { text: userAwayText(i.away.lastSeenAt) };
      // Back: said once, after an away note; a chat he never left needs no words.
      return i.toldHash === 'away' ? { text: USER_BACK_TEXT } : null;
    },
  },
  {
    kind: 'user-focus',
    label: 'User focusing',
    description: 'Main and the leads hear one line when the user enters a focus space (experiment focus_workspace), and one when he leaves it: while he focuses, only what is about his focus or cannot wait should reach him.',
    allowed: SCHEDULED,
    defaults: { enabled: true, triggers: ['session_start', 'on_change', 'after_compaction'], placement: 'after' },
    // 2026-11-21, the user: a focus workspace where nothing else reaches him; Main still sees all.
    identity: (i) => (i.focus === undefined ? null : i.focus ? `focus ${i.focus.name}|${i.focus.until ?? ''}` : 'none'),
    render: (i) => {
      if (i.focus === undefined) return null;
      if (i.focus) return { text: userFocusText(i.focus) };
      // Left: said once, after a focus note.
      return i.toldHash?.startsWith('focus ') ? { text: USER_FOCUS_ENDED_TEXT } : null;
    },
  },
  {
    kind: 'brief',
    label: 'Brief reminder',
    description: 'Main and the leads: keep the Brief (the letter above their chat) current, written by the node itself with brief_write. Every 3 messages, and when its team moved since it was written.',
    allowed: SCHEDULED,
    // 2026-10-31, the user: "每三轮提示他一下 ... 你有什么新的 update，你要自己去写 ... 这就是一个 file".
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'on_change', 'every_n_turns'], every_turns: 3, placement: 'after' },
    identity: (i) => (i.brief ? `${i.brief.at ?? 'none'}|${i.brief.key}` : null),
    render: (i, reasons) => {
      if (!i.brief) return null;
      // A rewrite changes what it says; only a Brief that is behind needs words then.
      if (!i.brief.stale && [...reasons].every((r) => r === 'on_change')) return null;
      return { text: briefHintText(i.brief) };
    },
  },
  {
    kind: 'threads',
    label: 'Threads',
    description: 'Main, the leads and a task with Threads on: one line on each message the user sends there, naming the Thread it was filed under (for a new thread, his other open ones to merge it into; for a message typed in one box of its card, the question it follows). Any task hears one line when the message is a button he pressed on its decision or question, with the buttons that stood there.',
    allowed: SCHEDULED,
    // 2026-11-01, the user: every request of his becomes a thread the node keeps; "if my multiple
    // ask is about the same thread, add it below that thread".
    defaults: { enabled: true, triggers: ['every_turn'], placement: 'after' },
    identity: (i) => (i.thread ? `${i.thread.threadId}|${i.thread.created ? 'new' : 'in'}` : null),
    render: (i) => (i.thread ? { text: threadHintText(i.thread) } : null),
  },
  {
    kind: 'threads-tidy',
    label: 'Threads cleanup',
    description: 'Main, the leads and a task with Threads on: one line naming the user\'s Threads that need the node\'s decision (did he react to your answer? needs a title; answered, still new). At session start, after a compaction and every 3 messages, when there is one; on a message that also files a thread it joins that line.',
    allowed: SCHEDULED,
    // 2026-11-01, the user: "you should proactively clean the thread ... make sure this is a Walnut
    // feature, not just your memory".
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'every_n_turns'], every_turns: 3, placement: 'after' },
    identity: (i) => (i.threadsTidy ? i.threadsTidy.key : null),
    render: (i) => (i.threadsTidy ? { text: threadsTidyText(i.threadsTidy) } : null),
  },
  {
    kind: 'threads-held',
    label: 'Threads you hold',
    description: 'Main, the leads and a task with Threads on: the ids and titles of their open threads (and those of tasks below shown on them; with threads_explicit_open each with its one-line summary), grouped by what each waits on, with counts, at session start, after a compaction and every 10 messages (with threads_explicit_open also on any message 4 hours after the last list, and a node whose list changed through someone else since, that got a message after it but sends none in that time, is woken once to get it, each row with how many replies he has not read); when they changed through someone else, only the rows that are new and the ids that left; the whole list keeps its own clock. Never on two messages in a row for a change, never with no open thread.',
    allowed: SCHEDULED,
    // 2026-11-29, the user, paraphrased: the node must know which threads it holds, after a compaction and every so many turns, like a todo list.
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'every_n_turns', 'on_change'], every_turns: 10, placement: 'after' },
    identity: (i) => heldIdentity(i.threadsHeld, i.toldHash, i.sinceTold, i.toldAt, Date.now(), i.wholeAt),
    // A change through someone else is told as that change alone (2026-12-23: a lead with 41 threads
    // read the whole 2 KB list 8 times in 90 minutes, each for one or two rows). The note is a part:
    // the whole list still comes 10 messages and 4 hours after the last WHOLE one (hint-schedule.ts),
    // which a change note alone used to put off (QA 2026-12-18 N1).
    render: (i, reasons) => {
      if (!i.threadsHeld) return null;
      const change = [...reasons].every((r) => r === 'on_change') ? threadsHeldChangeText(i.threadsHeld, i.toldHash, i.toldAt, i.wholeAt) : null;
      if (change) return { text: change, part: true };
      const text = threadsHeldText(i.threadsHeld);
      const done = tasksDoneNamed(i.threadsHeld.tasksDone ?? []);
      return text ? { text, ...(done.length ? { tasksDone: { node: i.threadsHeld.node, said: done } } : {}) } : null;
    },
  },
  {
    kind: 'threads-pile',
    label: 'Unread replies pile up',
    description: 'Main, the leads and a task with Threads on: a card of its own where three or more replies wait for the user to read, and the call that puts one summary in their place. With the next message once there are three, again after three more, or a day later while the pile still stands; at most two cards at a time.',
    allowed: SCHEDULED,
    // 2026-12-27, the user: three or more unread on one matter become one summary, written by the agent itself; "we just give a hint".
    defaults: { enabled: true, triggers: ['session_start', 'on_change'], placement: 'after' },
    identity: (i) => pilesDue(i.threadsHeld?.piles?.() ?? [], i.toldHash, Date.now())?.key ?? null,
    render: (i) => { const now = pilesDue(i.threadsHeld?.piles?.() ?? [], i.toldHash, Date.now()); return now ? { text: pileText(now.due) } : null; },
  },
  {
    kind: 'hand-on',
    label: 'Hand the work on',
    description: 'Main, the leads and a Pure leader (by its own switch, whatever roles are ticked): how to get a fact without doing the work, the task that owns it first, then a read-only subagent; a look of its own is the exception. At session start; the readback after a compaction says it too.',
    allowed: SCHEDULED,
    // 2026-11-03, the user: "walnut probally shoudo't stoop it, it shudo use prompt and in correct time
    // to avoid forget, some instruction eaach compation or at start some ever xround".
    // 2026-12-22, the user: "every turn reminds you, I think that is a waste": no longer every 3 messages.
    defaults: { enabled: true, triggers: ['session_start'], every_turns: 3, placement: 'after', audience: { roles: ['main', 'lead'] } },
    identity: (i) => handOnText(i.role, i.pureLeader),
    render: (i) => { const text = handOnText(i.role, i.pureLeader); return text ? { text } : null; },
  },
  {
    kind: 'team-guidance',
    label: 'Team guidance',
    description: 'The lessons the reflection of the VP (or the CEO) that manages this task wrote for its team, one rule a line, and for a session that is no org node the index of the org\'s skills. At session start, after a compaction, and when they change (then only the lines that changed); nothing when there are none.',
    allowed: SCHEDULED,
    // 2026-11-19, the user's lead for the user: the sessions under a VP read it when they start and after every compaction.
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'on_change'], placement: 'after' },
    identity: (i) => (i.teamGuidance ? teamGuidanceIdentity(i.teamGuidance) : null),
    // A change alone tells only what changed; a start or a compaction, where nothing is held, the whole.
    render: (i, reasons) => (!i.teamGuidance ? null
      : { text: i.toldHash !== undefined && [...reasons].every((r) => r === 'on_change') ? teamGuidanceChangeText(i.teamGuidance, i.toldHash) : teamGuidanceText(i.teamGuidance) }),
  },
  {
    kind: 'org-rules',
    label: 'ORG rules and memory',
    description: 'The rules and memory the user set on the CEO, the VP and the Directors above this task (at most 20 of each a node, each 1 to 3 sentences), broadest first: every rule in full, memory while it fits. At session start, after a compaction, and when they change; nothing when there are none.',
    allowed: SCHEDULED,
    // 2026-12-11, the user: each org level keeps at most 20 rules of 1 to 3 sentences, read by the sessions under it.
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'on_change'], placement: 'after' },
    identity: (i) => (i.orgRules ? orgRulesIdentity(i.orgRules) : null),
    // A change says the whole again: they change seldom, and a session's record keeps only their digest.
    render: (i) => { const text = i.orgRules ? orgRulesText(i.orgRules, i.toldHash) : null; return text ? { text } : null; },
  },
  {
    kind: USER_WORDS_HINT,
    label: 'Your words after a compaction',
    description: 'What you wrote in this task, in your own words, read back to a session whose conversation was compacted. Claude Code sessions read it right after the compaction; this carries it with the next message for what did not arrive then (another engine, a session started before that, a Walnut that was away).',
    allowed: ['after_compaction'],
    // 2026-12-23, the user: "did u missi context?" (his pasted design came back as its first 160 characters).
    defaults: { enabled: true, triggers: ['after_compaction'], placement: 'before' },
    identity: (i) => (i.userWords ? 'words' : null),
    render: (i) => (i.userWords ? { text: i.userWords } : null),
  },
  {
    kind: 'still-lead',
    label: 'You still lead',
    description: 'A lead (a VP or another lead, and a Pure leader): one sentence every 20 messages that it still leads and why it hands the work on. Not on a message that already carries its hand-on note or its rules after a compaction.',
    allowed: ['every_n_turns'],
    // 2026-12-23: asked for as a short line every few messages, so the rule holds and the context
    // stays small. Between compactions a lead drifts into doing the
    // work (one VP session ran 19 commands of its own in 83 turns); its full rules come only at the
    // start and after a compaction, so this is one sentence, and never beside them.
    defaults: { enabled: true, triggers: ['every_n_turns'], every_turns: 20, placement: 'after' },
    coveredBy: ['hand-on', ROLE_RULES_HINT],
    identity: (i) => (i.role === 'lead' || i.pureLeader ? 'lead' : null),
    render: () => ({ text: STILL_LEAD_TEXT }),
  },
  {
    kind: ROLE_RULES_HINT,
    label: 'A lead\'s first rules after a compaction',
    description: 'What Main, a VP or another task that leads must do first of all, read again after its conversation was compacted. Claude Code sessions read it right after the compaction; this carries it with the next message for what did not arrive there.',
    allowed: ['after_compaction'],
    defaults: { enabled: true, triggers: ['after_compaction'], placement: 'before' },
    identity: (i) => (i.roleRules ? 'rules' : null),
    render: (i) => (i.roleRules ? { text: i.roleRules } : null),
  },
];

/**
 * What of a node's work is worth words while nobody reads its chat. 2026-12-26: two tasks wrote 151 and
 * 111 texts in a night the user said nothing; he had to dig the result out of them. Most ended a
 * turn a job or another task had started: the prompt's "news goes in words" made every step news. Said
 * here and not in the prompt, so nothing changes while he is in the chat, where he wants each step. It
 * names the reminder because Claude Code's own (silent_turn_reminder) does not know he left, and brought
 * steps back in the trial. The trial: docs/reference/org-and-inbox.md, "Steps while he is away".
 */
const AWAY_STEPS_TEXT = 'Until he is back, a step on the way to what was asked (a test run, a review, a fix, a merge, a new time) is not written here, '
  + 'even when a reminder says he has not heard from you: your status report shows it, and he comes back to find one result, '
  + 'not a list of steps to read through. A turn with only such steps ends on the agent-ack line alone. '
  + 'In words: the result, what changes it for him (a part left out, another way taken), and what he must decide or act on.';

/** What a node hears while the user is away from its chat (org/user-away.ts); the rules are in its prompt (AWAY_INBOX_LINE). */
export function userAwayText(lastSeenAt: number | null, threads = threadsOnNow()): string {
  const when = lastSeenAt ? `since ${new Date(lastSeenAt).toISOString().slice(0, 16)}Z` : 'for a while';
  // Threads off as a whole (the experiment threads): there is none to be on.
  return `the user has been away from this chat ${when}: what needs his decision or review and is ${threads ? 'on none of his threads, nor' : 'not'} already your own Needs you ask, goes to his inbox (a decision as action_required). ${AWAY_STEPS_TEXT}`;
}

/** What Main and a lead hear while the user is in a focus space (focus-spaces/active.ts). */
export function userFocusText(focus: { name: string; until?: number }): string {
  const until = focus.until ? ` until ${new Date(focus.until).toISOString().slice(11, 16)}Z` : ''
  return `the user is focusing on "${focus.name}"${until}: his windows show only that and hold everything else back. Bring him only what is about it or cannot wait; the rest keeps for when he leaves.`;
}

export const USER_FOCUS_ENDED_TEXT = 'the user left his focus space: everything reaches him again as usual.';

export const USER_BACK_TEXT = 'the user is back in this chat: updates go here again, not to his inbox, and so does each step worth telling him, as before he left. '
  + 'Begin with a line on what changed while he was away that he has not been told.';

const BUILT_IN_BY_KIND = new Map(BUILT_IN.map((s) => [s.kind, s]));

export function isBuiltInHint(kind: string): boolean {
  return BUILT_IN_BY_KIND.has(kind);
}

/** One hint as it applies now: the built-in default with the config override on top. */
export interface EffectiveHint {
  kind: string;
  label: string;
  description: string;
  builtIn: boolean;
  enabled: boolean;
  triggers: MessageHintTrigger[];
  everyTurns?: number;
  placement: 'before' | 'after';
  audience: { roles: MessageHintRole[]; agents: string[]; sessions: string[] };
  allowedTriggers: MessageHintTrigger[];
  /** A custom hint's text. */
  text?: string;
  /** True when config changes this kind. */
  overridden: boolean;
  /** The settings stored for it, as stored. */
  override?: MessageHintSettings;
  /** Kinds that say this and more (HintSpec.coveredBy). */
  coveredBy?: readonly string[];
  identity(input: HintContentInput): string | null;
  render(input: HintContentInput, reasons: ReadonlySet<MessageHintTrigger>): HintRender | null;
}

/** The strings of a list from config.yaml, which a person may have hand-edited into any shape. */
function stringsOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function audienceOf(s?: MessageHintSettings['audience']): EffectiveHint['audience'] {
  const a = s && typeof s === 'object' ? s : undefined;
  return {
    roles: stringsOf(a?.roles).filter((r): r is MessageHintRole => (HINT_ROLES as readonly string[]).includes(r)),
    agents: stringsOf(a?.agents),
    sessions: stringsOf(a?.sessions),
  };
}

function customSpec(kind: string, o: MessageHintSettings): HintSpec | null {
  const text = typeof o.text === 'string' ? o.text.trim() : '';
  if (!text) return null;
  return {
    kind,
    label: (typeof o.label === 'string' && o.label.trim()) || kind,
    description: 'A custom hint.',
    allowed: SCHEDULED,
    defaults: { enabled: true, triggers: ['session_start', 'after_compaction', 'on_change'], placement: 'after' },
    identity: () => text,
    render: () => ({ text }),
  };
}

/** Every hint, in the order they are composed: built-ins first, then custom ones by kind. */
/** The hand-on hint's words: Main's or a lead's rule, a Pure leader's (org/pure-leader.ts), null for any other. */
function handOnText(role: MessageHintRole | undefined, pureLeader?: boolean): string | null {
  return role === 'main' || role === 'lead' || pureLeader ? ORG_HAND_ON_HINT : null;
}

export function effectiveHints(config: Pick<Config, 'session'> | null | undefined): EffectiveHint[] {
  const raw = config?.session?.hints;
  // A hand-edited config never breaks a send or the host slice: a malformed entry is skipped.
  const overrides: Record<string, MessageHintSettings> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [kind, o] of Object.entries(raw)) if (o && typeof o === 'object' && !Array.isArray(o)) overrides[kind] = o;
  }
  const specs: Array<{ spec: HintSpec; o?: MessageHintSettings; builtIn: boolean }> = BUILT_IN.map((spec) => ({
    spec, o: overrides[spec.kind], builtIn: true,
  }));
  for (const kind of Object.keys(overrides).sort()) {
    if (BUILT_IN_BY_KIND.has(kind) || !HINT_KIND_RE.test(kind) || (WALNUT_ONLY_KINDS as readonly string[]).includes(kind)) continue;
    const spec = customSpec(kind, overrides[kind]);
    if (spec) specs.push({ spec, o: overrides[kind], builtIn: false });
  }
  return specs.map(({ spec, o, builtIn }) => {
    const triggers = (o?.triggers !== undefined ? stringsOf(o.triggers) as MessageHintTrigger[] : spec.defaults.triggers)
      .filter((t) => spec.allowed.includes(t));
    const every = typeof o?.every_turns === 'number' && o.every_turns >= 1 ? Math.floor(o.every_turns) : spec.defaults.every_turns;
    return {
      kind: spec.kind,
      label: spec.label,
      description: spec.description,
      builtIn,
      enabled: typeof o?.enabled === 'boolean' ? o.enabled : spec.defaults.enabled,
      triggers: [...new Set(triggers)],
      ...(every !== undefined ? { everyTurns: every } : {}),
      placement: o?.placement === 'before' || o?.placement === 'after' ? o.placement : spec.defaults.placement,
      audience: audienceOf(o?.audience ?? spec.defaults.audience),
      allowedTriggers: [...spec.allowed],
      ...(builtIn ? {} : { text: typeof o?.text === 'string' ? o.text.trim() : undefined }),
      overridden: !!o,
      ...(o ? { override: o } : {}),
      ...(spec.coveredBy ? { coveredBy: spec.coveredBy } : {}),
      identity: spec.identity,
      render: spec.render,
    };
  });
}

export function findHint(config: Pick<Config, 'session'> | null | undefined, kind: string): EffectiveHint | undefined {
  return effectiveHints(config).find((h) => h.kind === kind);
}

/** The session a send goes to, as the audience rules see it. */
export interface HintTarget {
  sessionId: string;
  role?: MessageHintRole;
  agentId?: string;
  /** A task the user turned Pure leader on for (org/pure-leader.ts): its role stays what it was. */
  pureLeader?: boolean;
}

export function hintApplies(hint: EffectiveHint, target: HintTarget): boolean {
  const a = hint.audience;
  if (a.sessions.length && !a.sessions.includes(target.sessionId)) return false;
  // A Pure leader hears the hand-on hint by its own switch, whatever roles the hint names (a saved
  // audience from before the switch holds only Main's and the leads'); every other hint by its role.
  const byOwnSwitch = hint.kind === 'hand-on' && !!target.pureLeader;
  if (a.roles.length && !a.roles.includes(target.role ?? 'other') && !byOwnSwitch) return false;
  if (a.agents.length && !(target.agentId && a.agents.includes(target.agentId))) return false;
  return true;
}

/** Does any enabled hint restrict by role or agent (so the send must read the task)? */
export function needsTaskForAudience(hints: readonly EffectiveHint[]): boolean {
  // user-away reads the task to know it is Main or a lead (org/user-away.ts).
  return hints.some((h) => h.enabled && (h.audience.roles.length > 0 || h.audience.agents.length > 0 || h.kind === USER_WORDS_HINT || h.kind === ROLE_RULES_HINT || h.kind === 'user-away' || h.kind === 'voice-state' || h.kind === 'user-focus' || h.kind === 'brief' || h.kind === 'threads' || h.kind === 'threads-tidy' || h.kind === 'threads-held' || h.kind === 'hand-on' || h.kind === 'still-lead' || h.kind === 'team-guidance' || h.kind === 'org-rules'));
}

export class HintSettingsError extends Error {
  constructor(message: string) { super(message); }
}

/**
 * Check one kind's settings as a person or an agent sent them. Returns the
 * settings to store (unknown fields dropped), or throws HintSettingsError.
 */
export function validateHintSettings(kind: string, input: unknown): MessageHintSettings {
  if (!HINT_KIND_RE.test(kind)) throw new HintSettingsError('kind must be 2 to 41 lowercase letters, digits or dashes, starting with a letter');
  // Walnut's own text outside the registry: a custom hint by that name would read as Walnut's.
  if ((WALNUT_ONLY_KINDS as readonly string[]).includes(kind)) throw new HintSettingsError(`"${kind}" is the name of Walnut's own text; pick another name`);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HintSettingsError('settings must be an object');
  const i = input as Record<string, unknown>;
  const spec = BUILT_IN_BY_KIND.get(kind);
  const out: MessageHintSettings = {};
  if (i.enabled !== undefined) {
    if (typeof i.enabled !== 'boolean') throw new HintSettingsError('enabled must be true or false');
    out.enabled = i.enabled;
  }
  if (i.label !== undefined) {
    if (spec) throw new HintSettingsError('a built-in hint keeps its own label');
    if (typeof i.label !== 'string' || i.label.trim().length > 60) throw new HintSettingsError('label must be a string of at most 60 characters');
    if (i.label.trim()) out.label = i.label.trim();
  }
  if (i.text !== undefined) {
    if (spec) throw new HintSettingsError('a built-in hint keeps its own text (the output mode is its own setting)');
    if (typeof i.text !== 'string' || !i.text.trim()) throw new HintSettingsError('text must be a non-empty string');
    if (i.text.length > HINT_TEXT_MAX) throw new HintSettingsError(`text must be at most ${HINT_TEXT_MAX} characters`);
    out.text = i.text.trim();
  }
  if (!spec && !out.text) throw new HintSettingsError(`"${kind}" is not a built-in hint: a new hint needs its text`);
  const allowed = spec?.allowed ?? SCHEDULED;
  if (i.triggers !== undefined) {
    if (!Array.isArray(i.triggers) || i.triggers.some((t) => typeof t !== 'string' || !HINT_TRIGGERS.includes(t as MessageHintTrigger))) {
      throw new HintSettingsError(`triggers must be a list of: ${HINT_TRIGGERS.join(', ')}`);
    }
    const bad = (i.triggers as MessageHintTrigger[]).filter((t) => !allowed.includes(t));
    if (bad.length) throw new HintSettingsError(`${kind} cannot use ${bad.join(', ')} (it can use: ${allowed.join(', ')})`);
    out.triggers = [...new Set(i.triggers as MessageHintTrigger[])];
  }
  if (i.every_turns !== undefined) {
    if (typeof i.every_turns !== 'number' || !Number.isInteger(i.every_turns) || i.every_turns < 1 || i.every_turns > HINT_EVERY_MAX) {
      throw new HintSettingsError(`every_turns must be a whole number from 1 to ${HINT_EVERY_MAX}`);
    }
    out.every_turns = i.every_turns;
  }
  if (i.placement !== undefined) {
    if (i.placement !== 'before' && i.placement !== 'after') throw new HintSettingsError('placement must be "before" or "after"');
    out.placement = i.placement;
  }
  if (i.audience !== undefined) {
    const a = i.audience as Record<string, unknown>;
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new HintSettingsError('audience must be an object');
    const list = (v: unknown, name: string, ok: (s: string) => boolean): string[] | undefined => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || v.some((s) => typeof s !== 'string' || !ok(s))) throw new HintSettingsError(`audience.${name} must be a list of valid ${name}`);
      return [...new Set(v as string[])];
    };
    const roles = list(a.roles, 'roles', (s) => HINT_ROLES.includes(s as MessageHintRole)) as MessageHintRole[] | undefined;
    const agents = list(a.agents, 'agents', (s) => /^[\w.-]{1,64}$/.test(s));
    const sessions = list(a.sessions, 'sessions', (s) => /^[\w-]{1,80}$/.test(s));
    out.audience = { ...(roles?.length ? { roles } : {}), ...(agents?.length ? { agents } : {}), ...(sessions?.length ? { sessions } : {}) };
  }
  return out;
}

/** A hint as the API and the ops show it (no functions). */
export function describeHint(h: EffectiveHint) {
  return {
    kind: h.kind,
    label: h.label,
    description: h.description,
    built_in: h.builtIn,
    enabled: h.enabled,
    triggers: h.triggers,
    ...(h.everyTurns !== undefined ? { every_turns: h.everyTurns } : {}),
    placement: h.placement,
    audience: h.audience,
    allowed_triggers: h.allowedTriggers,
    ...(h.text !== undefined ? { text: h.text } : {}),
    overridden: h.overridden,
  };
}
