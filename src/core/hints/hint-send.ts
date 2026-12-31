/**
 * The message-hint send pipeline: what ONE outgoing message carries, composed and
 * recorded. Every server path that hands a message to a session's model goes
 * through here (the web `session:send` RPC, the phone's send, the cloud relay, a
 * side thread's first question, and the queue for every other send); none of them
 * knows which hints exist. The registry (hint-registry.ts) says what each hint is,
 * the schedule (hint-schedule.ts) says when it is due, and this file joins them to
 * the session's state (`SessionRecord.hintState`).
 *
 * Three rules every path relies on:
 *   - A slash command reaches the CLI at the start of its line: no hint, not counted
 *     (inc-1788194545341: a prefixed "/compact" stopped being a command). It is escaped
 *     too, which leaves one that types no hint tag byte-exact.
 *   - The message is escaped even when nothing is due, so every unescaped Walnut
 *     block in a delivered message is one Walnut wrote (hint-format.ts).
 *   - The state advances only in `commit()`, after the text is safely queued: a
 *     throw before that leaves the hint still owed.
 */

import { REFERENCE_CARDS_OPEN } from '../sessions/reference-cards.js';
import { isPureLeader } from '../org/pure-leader.js';
import { pressIn } from '../org/box-ref.js';
import type { Config, MessageHintRole, MessageHintTrigger, SessionHintState, SessionHintTold, SessionRecord, Task } from '../types.js';
import { log } from '../../logging/index.js';
import { generateId } from '../session-queue-store.js';
import { ambientStandIn } from '../sessions/stand-in-client.js';
import { requestSentFrom, sentFromArg, sentFromBlock, sentFromOfText, SENT_FROM_KIND, type SentFrom } from '../sessions/sent-from.js';
import { composeEscaped, composeHinted, hintKindsIn, parseHinted, renderHintBlock, splitHinted, type CarriedHint } from './hint-format.js';
import { trailingVoiceBlockAt, voiceReplyBlocks } from '../sessions/voice-reply.js';
import { effectiveHints, hintApplies, needsTaskForAudience, type EffectiveHint, type HintTarget } from './hint-registry.js';
import { dueReasons } from './hint-schedule.js';
import { HOOK_RACE_MS, heldStatement, hookStatementVoid } from '../sessions/hook-statement.js';
import { swapStandingLines } from './standing-lines.js';
import './envelope-once.js';
import { noticeContentOnce } from '../sessions/notice-content-once.js';
import { readBackNote } from '../sessions/words-told.js';
import { ROLE_RULES_HINT, USER_WORDS_HINT } from './hint-origin.js';
import { withAskSent } from '../sessions/ask-unanswered.js';
import type { AwayState } from '../org/user-away.js';
import type { BriefHintState } from '../sessions/brief-hint.js';
import type { TeamGuidanceState } from '../org/reflection/team-guidance-hint.js';
import type { OrgRulesState } from '../org/org-rules-hint.js';
import type { ThreadCapture, ThreadHintState, ThreadsTidyState } from '../org/thread-capture.js';
import type { ThreadsHeldState } from '../org/threads-held.js';
import type { ReportAsk } from '../sessions/report-asks-now.js';
import { lineUuidFor } from '../../providers/batch-uuid.js';
import type { UserAskCapture } from '../sessions/user-asks.js';
import { pendingVoiceCut, settleVoiceCut, type VoiceCut } from '../sessions/voice-cut.js';
import { voiceStateFor, type VoiceState } from '../sessions/voice-state.js';
import { hearsAway, keepsThreads } from '../org/keeps-threads.js';
import { reserveFiling } from '../org/thread-filings.js';
import { noteTasksDoneSaid, type TasksDoneSaid } from '../org/thread-tasks-done.js';
import { withReadScope } from '../read-scope.js';
import { keepStoreWork } from '../../lib/kept-work.js';

type HintRecord = Pick<SessionRecord, 'output_mode' | 'output_mode_injected' | 'hintState' | 'lastCompactUuid' | 'lastCompactAt'>
  & Partial<Pick<SessionRecord, 'claudeSessionId' | 'taskId' | 'threadMeta' | 'asksSent' | 'profile' | 'inPlaceRewinds'>>;
type HintConfig = Pick<Config, 'session'> | null;

/** Hints a send asks for by kind (`on_request`), with an argument (a question's number). */
export type RequestedHints = Record<string, { arg?: string }>;

export interface HintPlan {
  before: string[];
  after: string[];
  carried: CarriedHint[];
  /** Kind → identity, for each hint this message tells, and `line:<key>` for each standing line one of them carries whole. */
  told: Record<string, string>;
  /** The cards its list of threads names as having every task complete (HintRender.tasksDone). */
  tasksDone?: TasksDoneSaid;
  /** Kind → the triggers that sent it: always some of that hint's own (tests/core/hints/hint-triggers-only.test.ts). */
  reasons: Record<string, MessageHintTrigger[]>;
}

/** The role and agent the audience rules see, from the session's task. */
export function hintTargetOf(sessionId: string, task: Pick<Task, 'id' | 'org_role' | 'agent_id' | 'parent_task_id' | 'walnut_agent' | 'project' | 'pure_leader'> | null | undefined): HintTarget {
  if (!task) return { sessionId };
  let role: MessageHintRole = 'other';
  if (task.org_role === 'main') role = 'main';
  else if (task.org_role === 'lead') role = 'lead';
  else if (task.walnut_agent || /^Ask /.test(task.project ?? '')) role = 'ask';
  else if (task.parent_task_id) role = 'worker';
  // The user's Pure leader switch (org/pure-leader.ts): never on an org node or an ask; its role stays.
  return { sessionId, role, ...(task.agent_id ? { agentId: task.agent_id } : {}), ...(isPureLeader(task) ? { pureLeader: true } : {}) };
}

/**
 * A hint the post-compaction hook stated on the current boundary that no boundary of this
 * session's own came near was told to a fork (a side question that compacted), not to this
 * conversation (sessions/hook-statement.ts). The conversation still holds what it was told before
 * that statement (`prior`): nothing is due again for a fork's compaction (2026-12-23: a lead's
 * turn-end report compacted, the next message carried all 31 KB of rules, lists and the user's
 * words again, and the session's own compaction a minute later restated them a second time).
 * With no prior, what it was told is unknown: a hint that starts with the session reads it as
 * never told, any other as told something else, before any boundary (so `on_change`,
 * `after_compaction` and `every_n_turns` all see it owed). Pure.
 */
type ToldEntry = SessionHintState['told'][string];
function toldHere(hint: EffectiveHint, t: ToldEntry | undefined, record: HintRecord | null | undefined): ToldEntry | undefined {
  if (!t?.byHookAt || (t.compact ?? '') !== (record?.lastCompactUuid ?? '') || !hookStatementVoid(t.byHookAt, record ?? {})) return t;
  if (t.prior) return t.prior;
  if (hint.triggers.includes('session_start')) return undefined;
  const { byHookAt: _fork, compact: _boundary, ...rest } = t;
  return { ...rest, send: 0, hash: '' };
}

/** The state a record had before the registry: the rich instruction it was told. */
function seededState(record: HintRecord | null | undefined): SessionHintState {
  const s = record?.hintState;
  if (s) return s;
  const told: SessionHintState['told'] = {};
  if (record?.output_mode_injected) {
    // output_mode_injected is cleared at a compaction, so a value means "told since the last one".
    told['rich-output'] = {
      send: 0, hash: record.output_mode_injected, at: new Date(0).toISOString(),
      ...(record.lastCompactUuid ? { compact: record.lastCompactUuid } : {}),
    };
  }
  return { sends: 0, told };
}

/**
 * Which hints this send carries. Pure given its inputs. `only` limits the plan to
 * hints due for one of those reasons (the post-compaction hook asks for
 * `after_compaction` alone).
 */
export function planHints(input: {
  hints: readonly EffectiveHint[];
  target: HintTarget;
  record: HintRecord | null | undefined;
  config: HintConfig;
  requested?: RequestedHints;
  only?: ReadonlySet<string>;
  /** Kinds the message already carries (composed upstream). */
  skip?: ReadonlySet<string>;
  /** The post-compaction hook: every hint with `after_compaction` is due, whatever was told. */
  afterCompaction?: boolean;
  /** Who wrote this message; absent = not a person (a host's peer note). Never changes which hints are due. */
  sentBy?: 'person' | 'agent';
  /** The message's own words (a question's name is read from them); absent on a host's tail. */
  message?: string;
  /** Main's or a lead's chat: the user's presence there (org/user-away.ts). */
  away?: { away: boolean; lastSeenAt: number | null } | null;
  /** Main's or a lead's chat: the focus space the user is in (focus-spaces/active.ts). */
  focus?: { name: string; until?: number } | null;
  /** Main's or a lead's Brief (sessions/brief-hint.ts). */
  brief?: BriefHintState | null;
  /** A person typed this message into the chat (not a letter's answer): he is in it. */
  inChat?: boolean;
  /** Main's or a lead's: the user's message was filed as this thread (org/thread-capture.ts). */
  thread?: ThreadHintState | null;
  /** Main's or a lead's Threads that need its decision (org/thread-capture.ts threadsTidyOf). */
  threadsTidy?: ThreadsTidyState | null;
  /** What a node that keeps Threads holds on them (org/threads-held.ts). */
  threadsHeld?: ThreadsHeldState | null;
  /** The guidance of the node that manages this task (org/reflection/team-guidance-hint.ts). */
  teamGuidance?: TeamGuidanceState | null;
  /** The ORG rules and memory above this task (org/org-rules-hint.ts). */
  orgRules?: OrgRulesState | null;
  /** Main's or a lead's first rules (org/role-rules.ts), said after a compaction only. */
  roleRules?: string | null;
  /** His words in the task, when a compaction's readback of them is still due (userWordsDue). */
  userWords?: string | null;
  /** The cut of this session's last spoken answer it was not told yet (sessions/voice-cut.ts). */
  voiceCut?: Pick<VoiceCut, 'id' | 'heard' | 'unheard'> | null;
  /** A voice message to Main: the team's lists now (sessions/voice-state.ts). */
  voiceState?: VoiceState | null;
}): HintPlan {
  const state = seededState(input.record);
  const send = state.sends + 1;
  const plan: HintPlan = { before: [], after: [], carried: [], told: {}, reasons: {} };
  /** Kind → identity, of each hint that applies here and names kinds that say it in full. */
  const covered = new Map<string, string>();
  /** Kind → the standing lines its text carries whole: told only when that text goes out. */
  const lines = new Map<string, Record<string, string>>();
  for (const hint of input.hints) {
    if (!hint.enabled || input.skip?.has(hint.kind) || !hintApplies(hint, input.target)) continue;
    const request = input.requested?.[hint.kind];
    const told = input.afterCompaction ? undefined : toldHere(hint, state.told[hint.kind], input.record);
    // A message he typed into this chat is the user in it, whatever the clock says.
    const away = input.inChat && input.away ? { away: false, lastSeenAt: Date.now() } : input.away;
    const content = {
      config: input.config, record: input.record ?? null, ...(request ? { request } : {}), ...(told ? { toldHash: told.hash } : {}),
      // The message's own words, never the cards Walnut adds to them.
      ...(input.message !== undefined ? { message: input.message.split(REFERENCE_CARDS_OPEN)[0] } : {}),
      ...(away ? { away } : {}), ...(input.focus !== undefined ? { focus: input.focus } : {}), ...(input.brief ? { brief: input.brief } : {}),
      ...(input.thread ? { thread: input.thread } : {}),
      ...(input.threadsTidy ? { threadsTidy: input.threadsTidy } : {}),
      ...(input.threadsHeld ? { threadsHeld: input.threadsHeld } : {}), ...(told ? { sinceTold: send - told.send, toldAt: told.at } : {}),
      ...(input.teamGuidance ? { teamGuidance: input.teamGuidance } : {}),
      ...(input.orgRules ? { orgRules: input.orgRules } : {}),
      ...(input.roleRules ? { roleRules: input.roleRules } : {}),
      ...(input.userWords ? { userWords: input.userWords } : {}),
      ...(input.voiceCut ? { voiceCut: input.voiceCut } : {}),
      ...(input.voiceState ? { voiceState: input.voiceState } : {}),
      ...(input.target.role ? { role: input.target.role } : {}),
      ...(input.target.pureLeader ? { pureLeader: true } : {}),
    };
    const identity = hint.identity(content);
    if (identity === null) continue;
    if (hint.coveredBy) covered.set(hint.kind, identity);
    // Only the hint's own triggers send it, whoever wrote the message and whatever the session's
    // role (2026-11-05: rules here added every_turn for every role and every person's message, so
    // the reply language rode every message though its triggers did not say so).
    let reasons = input.afterCompaction
      ? (hint.triggers.includes('after_compaction') ? ['after_compaction' as const] : [])
      : dueReasons({
        triggers: hint.triggers, everyTurns: hint.everyTurns, told, send, identity,
        compactUuid: input.record?.lastCompactUuid, requested: !!request,
      });
    if (input.only) reasons = reasons.filter((r) => input.only!.has(r));
    if (!reasons.length) continue;
    const rendered = hint.render(content, new Set(reasons));
    if (!rendered) continue;
    // One threads note per message: a cleanup due beside a filing note joins it as one block
    // (the user's every message to Main or a VP files one, so a cleanup kept apart rarely went out).
    const filed = hint.kind === 'threads-tidy' ? plan.carried.find((c) => c.kind === 'threads') : undefined;
    if (filed) {
      // The filing note sits where its own placement put it (a person may move it before the words).
      const old = renderHintBlock('threads', filed.text);
      const side = plan.before.includes(old) ? plan.before : plan.after;
      filed.text = `${filed.text} Also ${rendered.text}`;
      side[side.indexOf(old)] = renderHintBlock('threads', filed.text);
      plan.told[hint.kind] = identity;
      plan.reasons[hint.kind] = reasons;
      continue;
    }
    // Its fixed sentence goes as its short form once this conversation holds it (standing-lines.ts), whole again after a compaction.
    const standing = rendered.standing ? swapStandingLines(rendered.text, input.afterCompaction ? {} : input.record) : { text: rendered.text, told: {} };
    const block = renderHintBlock(hint.kind, standing.text, rendered.arg);
    (hint.placement === 'before' ? plan.before : plan.after).push(block);
    plan.carried.push({ kind: hint.kind, ...(rendered.arg ? { arg: rendered.arg } : {}), text: standing.text });
    if (rendered.standing) lines.set(hint.kind, standing.told);
    if (rendered.tasksDone) plan.tasksDone = rendered.tasksDone;
    plan.told[hint.kind] = rendered.told ?? identity;
    plan.reasons[hint.kind] = reasons;
  }
  // A hint another one on this message says in full adds no text and counts as told: its clock starts again.
  for (const hint of input.hints) {
    const identity = covered.get(hint.kind);
    if (identity === undefined || !hint.coveredBy?.some((k) => plan.carried.some((c) => c.kind === k))) continue;
    plan.told[hint.kind] = identity;
    const at = plan.carried.findIndex((c) => c.kind === hint.kind);
    if (at < 0) continue;
    const block = renderHintBlock(hint.kind, plan.carried[at]!.text, plan.carried[at]!.arg);
    plan.before = plan.before.filter((b) => b !== block);
    plan.after = plan.after.filter((b) => b !== block);
    plan.carried.splice(at, 1);
    delete plan.reasons[hint.kind];
    lines.delete(hint.kind);
  }
  for (const told of lines.values()) Object.assign(plan.told, told);
  return plan;
}

/** The state after a send that told `told` (pure). */
export function advanceHintState(
  cur: SessionHintState | undefined,
  record: HintRecord | null | undefined,
  told: Record<string, string>,
  opts: { now: number; byHook?: boolean; count?: boolean; /** With the user's words: which it gave whole (sessions/words-told.ts). */ readBack?: SessionHintTold['readBack'] },
): SessionHintState {
  const base = cur ?? seededState(record);
  const sends = base.sends + (opts.count === false ? 0 : 1);
  const at = new Date(opts.now).toISOString();
  const next: SessionHintState = { sends, told: { ...base.told } };
  // A message goes out: a hook statement that is void by now (a fork's) gives way to what the
  // conversation held before it. Left in place, the session's own next compaction would carry it
  // onto its boundary (hintStateAtBoundary) and a hint its hooks had no room for would count as told.
  if (!opts.byHook) {
    for (const [kind, t] of Object.entries(base.told)) {
      if (t.prior && t.byHookAt && opts.now - Date.parse(t.byHookAt) > HOOK_RACE_MS && hookStatementVoid(t.byHookAt, record ?? {})) next.told[kind] = t.prior;
    }
  }
  for (const [kind, hash] of Object.entries(told)) {
    // A hook's statement may be a fork's: what the conversation held before it is kept beside it.
    const held = opts.byHook ? heldStatement(base.told[kind], record ?? {}) : undefined;
    next.told[kind] = {
      send: sends, hash, at,
      ...(record?.lastCompactUuid ? { compact: record.lastCompactUuid } : {}),
      ...(opts.byHook ? { byHookAt: at } : {}),
      ...(held ? { prior: held } : {}),
      ...(kind === USER_WORDS_HINT && opts.readBack ? { readBack: opts.readBack } : {}),
    };
  }
  return next;
}

/** Write a state change against the record as it is now (compare and set, a few tries). Never throws. */
export async function writeHintState(
  sessionId: string,
  change: (cur: SessionRecord) => Partial<SessionRecord> | null,
): Promise<void> {
  try {
    const { getSessionByClaudeId, updateSessionRecordConditionally } = await import('../session-tracker.js');
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = await getSessionByClaudeId(sessionId);
      if (!cur) return;
      const patch = change(cur);
      if (!patch) return;
      const seen = JSON.stringify(cur.hintState ?? null);
      const done = await updateSessionRecordConditionally(sessionId, patch,
        (now) => JSON.stringify(now.hintState ?? null) === seen, { preserveLastActiveAt: true });
      if (done) return;
    }
  } catch (err) {
    log.session.warn('message hints: state not recorded', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

async function targetFor(sessionId: string, record: HintRecord | null | undefined, hints: readonly EffectiveHint[], clock?: import('../../lib/step-clock.js').StepClock): Promise<{ target: HintTarget; away: AwayState | null; focus?: { name: string; until?: number } | null; brief?: BriefHintState | null; threadsTidy?: ThreadsTidyState | null; threadsHeld?: ThreadsHeldState | null; teamGuidance?: TeamGuidanceState | null; orgRules?: OrgRulesState | null; userWords?: WordsDue | null; roleRules?: string | null; task?: Task }> {
  if (!record?.taskId || !needsTaskForAudience(hints)) return { target: { sessionId }, away: null };
  try {
    const { listTasksByIds } = await import('../task-manager.js');
    const task = (await listTasksByIds([record.taskId]))[0];
    clock?.mark('hints.task');
    const target = hintTargetOf(sessionId, task);
    // The org is off (org/org-enabled.ts): Main and the VPs get none of the org's own hints (away,
    // Brief, threads tidy); a person's message is still filed under its thread.
    if (target.role === 'main' || target.role === 'lead') {
      const { isOrgEnabled } = await import('../org/org-enabled.js');
      if (!(await isOrgEnabled())) return { target, away: null, brief: null, threadsTidy: null, userWords: await userWordsDue(task, record, hints), roleRules: await roleRulesDue(task, record, hints), ...(task ? { task } : {}) };
    }
    // Only a task that keeps Threads (Main, a lead, one with Threads on) hears whether the user is in its chat (hint user-away).
    const wantsAway = hearsAway(task) && hints.some((h) => h.kind === 'user-away' && h.enabled);
    const away = wantsAway ? await import('../org/user-away.js').then((m) => m.userAwayFrom(task)).catch(() => null) : null;
    clock?.mark('hints.away');
    const focus = await userFocusFor(target, hints);
    clock?.mark('hints.focus');
    const brief = await briefFor(task, target, hints);
    clock?.mark('hints.brief');
    const threadsTidy = await threadsTidyFor(task, target, hints);
    clock?.mark('hints.tidy');
    const threadsHeld = await threadsHeldOf(task, hints);
    clock?.mark('hints.held');
    const teamGuidance = await teamGuidanceOf(task, hints);
    clock?.mark('hints.guidance');
    const orgRules = await orgRulesOf(task, hints);
    const userWords = await userWordsDue(task, record, hints);
    const roleRules = await roleRulesDue(task, record, hints);
    return { target, away, ...(focus !== undefined ? { focus } : {}), brief, threadsTidy, threadsHeld, teamGuidance, orgRules, userWords, roleRules, ...(task ? { task } : {}) };
  } catch {
    return { target: { sessionId }, away: null };
  }
}

/**
 * Main's and a lead's: the focus space the user is in (null = none), while focus spaces are on
 * and the hint is; undefined (no line at all) for every other session. Never throws.
 */
async function userFocusFor(target: HintTarget, hints: readonly EffectiveHint[]): Promise<{ name: string; until?: number } | null | undefined> {
  if (target.role !== 'main' && target.role !== 'lead') return undefined;
  if (!hints.some((h) => h.kind === 'user-focus' && h.enabled)) return undefined;
  try {
    const { focusSpacesFlag } = await import('../focus-spaces/flag.js');
    if (!(await focusSpacesFlag.on())) return undefined;
    const { getActiveFocus } = await import('../focus-spaces/active.js');
    const active = await getActiveFocus();
    return active ? { name: active.name, ...(active.until !== undefined ? { until: active.until } : {}) } : null;
  } catch {
    return undefined;
  }
}

/** The task his message goes to: the one read for this send, else read now (no hint of it needed the task). */
async function sentTask(record: HintRecord, task: Task | undefined): Promise<Task | undefined> {
  return task ?? (await (await import('../task-manager.js')).listTasksByIds([record.taskId!]))[0];
}

/**
 * The questions of the task's report his line in the chat ends (sessions/report-asks-now.ts), read before the send says when he
 * wrote. None for words he put on a card, on a replica (the leader's records say what waits), with threads_answer_before_ask
 * off, or for Main and a lead, whose report asks him nothing. Never throws.
 */
async function reportAsksOf(record: HintRecord | null | undefined, task: Task | undefined, opts: HintSendOptions, words: string): Promise<readonly ReportAsk[]> {
  if (!record?.taskId || opts.threadId || !(opts.inChat ?? opts.sentBy === 'person')) return [];
  try {
    const [{ answerBeforeAskNow }, { isFollower }] = await Promise.all([import('../org/answer-before-ask-switch.js'), import('../server-role.js')]);
    const node = answerBeforeAskNow() && !isFollower() ? await sentTask(record, task) : undefined;
    return node && !node.org_role ? await (await import('../sessions/report-asks-now.js')).reportAsksLineEnds(node, opts.holdBox?.ask, words) : [];
  } catch (err) {
    log.session.warn('message hints: the questions of the report were not read', { sessionId: record.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

/** The thread this person's message files under, when the session is an Org node's. Never throws. */
async function captureThread(record: HintRecord | null | undefined, task: Task | undefined, message: string, reportAsks: readonly ReportAsk[], opts: HintSendOptions): Promise<ThreadCapture | null> {
  if (!record?.taskId) return null;
  try {
    const node = await sentTask(record, task);
    const { prepareThreadCapture } = await import('../org/thread-capture.js');
    return await prepareThreadCapture({
      task: node, message, inChat: opts.inChat ?? opts.sentBy === 'person', reportAsks,
      ...(opts.threadId ? { threadId: opts.threadId } : {}), ...(opts.threadKey ? { key: opts.threadKey } : {}),
      ...(opts.threadId && opts.threadBox ? { box: opts.threadBox } : {}), ...((press) => (press ? { press } : {}))(pressIn(opts)),
      ...(record.claudeSessionId ? { sid: record.claudeSessionId } : {}),
      ...(opts.threadAt ? { now: Date.parse(opts.threadAt) } : opts.now ? { now: opts.now() } : {}),
    });
  } catch (err) {
    log.session.warn('org threads: message not planned', { sessionId: record.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** What the threads hint says of this message: its filing, the button he pressed, on a card or on the task's own question (org/thread-pressed.ts), and the questions of the report it ended. Never throws. */
async function threadHintWithPress(thread: ThreadCapture | null, task: Task | undefined, message: string, reportAsks: readonly ReportAsk[], opts: HintSendOptions): Promise<ThreadHintState | undefined> {
  try {
    const [{ hintWithPress, pressedOnAsk }, { userWordsOf }] = await Promise.all([import('../org/thread-pressed.js'), import('../org/thread-row-words.js')]);
    const press = pressIn(opts);
    const said = task?.user_status?.askForm || reportAsks.length ? userWordsOf(message, { inChat: opts.inChat ?? opts.sentBy === 'person' }) : null;
    const hint = hintWithPress(thread, said?.via === 'chat' ? pressedOnAsk(task?.user_status, said.text, press) : undefined);
    // Where a thread took his words, the filing says what they ended (org/thread-capture.ts prepareThreadCapture).
    if (thread || said?.via !== 'chat' || !reportAsks.length) return hint;
    return (await import('../org/thread-capture.js')).withReportEnded(hint, reportAsks, said.text, press);
  } catch (err) {
    log.session.warn('message hints: a pressed button was not read', { error: err instanceof Error ? err.message : String(err) });
    return thread && !thread.silent ? thread.hint : undefined;
  }
}

/** The user's message to a task that is no Org node, filed as an ask it owes an answer (sessions/user-asks.ts). Never throws. */
async function captureUserAsk(record: HintRecord | null | undefined, task: Task | undefined, message: string, opts: HintSendOptions): Promise<UserAskCapture | null> {
  if (!record?.taskId) return null;
  try {
    const node = await sentTask(record, task);
    const { prepareUserAskCapture } = await import('../sessions/user-asks.js');
    return await prepareUserAskCapture({
      task: node, message, inChat: opts.inChat ?? opts.sentBy === 'person',
      ...(opts.threadKey ? { key: opts.threadKey } : {}),
      ...(opts.userUuid ? { line: opts.userUuid } : {}),
      ...(opts.threadId ? { thread: { id: opts.threadId, ask: opts.threadPress?.ask, box: opts.threadBox?.re } } : {}),
      ...(record.claudeSessionId ? { sid: record.claudeSessionId } : {}),
      ...(opts.now ? { now: opts.now() } : {}),
    });
  } catch (err) {
    log.session.warn('user asks: message not planned', { sessionId: record.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** The cut this session was not told yet (sessions/voice-cut.ts), under the id the send names or the record's own. */
function voiceCutOf(sessionId: string, record: HintRecord | null | undefined, now: number): (VoiceCut & { sessionId: string }) | null {
  for (const sid of new Set([sessionId, record?.claudeSessionId])) {
    const cut = pendingVoiceCut(sid, now);
    if (cut && sid) return { ...cut, sessionId: sid };
  }
  return null;
}

/** Main's or a lead's Brief state, for the `brief` hint (sessions/brief-hint.ts); null elsewhere. */
async function briefFor(task: Task | undefined | null, target: HintTarget, hints: readonly EffectiveHint[]): Promise<BriefHintState | null> {
  if (!task || (target.role !== 'main' && target.role !== 'lead') || !hints.some((h) => h.kind === 'brief' && h.enabled)) return null;
  // The Brief is off (org/brief-off.ts): nothing reminds a node to write one.
  if (await (await import('../org/brief-off.js')).briefOffOn()) return null;
  try {
    // The store's own rows, read only (no copy of each task): every send into Main or a lead passes here.
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const { briefHintStateOf } = await import('../sessions/brief-hint.js');
    return briefHintStateOf(task, await taskStoreSnapshot());
  } catch {
    return null;
  }
}

/** His words for the next message, and what is recorded of them once it is queued. */
interface WordsDue { text: string; readBack?: SessionHintTold['readBack'] }

/**
 * His words in the task, when the session's last compaction was not followed by them yet: the
 * compaction's own hooks tell them (open-items.ts), and what they did not deliver rides the next
 * message (sessions/user-words-readback.ts). The record is read only then. null otherwise. Never throws.
 */
async function userWordsDue(task: Task | undefined | null, record: HintRecord | null | undefined, hints: readonly EffectiveHint[]): Promise<WordsDue | null> {
  const boundary = record?.lastCompactUuid;
  if (!task || !record || !boundary || !hints.some((h) => h.kind === USER_WORDS_HINT && h.enabled)) return null;
  // What the conversation holds: a fork's statement (void) leaves the one before it standing.
  const told = heldStatement(record.hintState?.told[USER_WORDS_HINT], record);
  if (told?.compact === boundary) return null;
  try {
    const { wordsRecordFor, wordsRuleFor, WORDS_CLOCK_MARGIN_MS } = await import('../sessions/user-asks.js');
    const file = await wordsRecordFor(task);
    if (!file) return null;
    const rule = await wordsRuleFor(task, file, record);
    const { wordsAtOnce } = await import('../sessions/user-words-readback.js');
    const at = Date.parse(record.lastCompactAt ?? '');
    // With a margin: the boundary's clock and the record's may be two machines', and a message twice costs less than his newest one missing.
    const read = wordsAtOnce(file, { ...(Number.isFinite(at) ? { upTo: at + WORDS_CLOCK_MARGIN_MS } : {}), ...(rule ? { rule } : {}) });
    const readBack = readBackNote(read.readBack, record);
    return read.parts[0] ? { text: read.parts[0], ...(readBack ? { readBack } : {}) } : null;
  } catch {
    return null;
  }
}

/** A hint the compaction hooks stated outside stateHintsAfterCompaction, recorded as told. Never throws. */
export async function noteHintStatedByHook(sessionId: string, kind: string, now = Date.now(), readBack?: SessionHintTold['readBack']): Promise<void> {
  await writeHintState(sessionId, (cur) => ({ hintState: advanceHintState(cur.hintState, cur, { [kind]: 'words' }, { now, byHook: true, count: false, ...(readBack ? { readBack } : {}) }) }));
}

/** A lead's first rules, once its conversation was compacted (org/role-rules.ts); null for no lead, or before that. Never throws. */
async function roleRulesDue(task: Task | undefined | null, record: HintRecord | null | undefined, hints: readonly EffectiveHint[]): Promise<string | null> {
  if (!task || !record?.lastCompactUuid || !hints.some((h) => h.kind === ROLE_RULES_HINT && h.enabled)) return null;
  return (await (await import('../org/role-rules.js')).roleRulesFor(task)) || null;
}

/** The ORG rules and memory above the task, for the `org-rules` hint; null when off or none. Never throws. */
async function orgRulesOf(task: Task | undefined | null, hints: readonly EffectiveHint[]): Promise<OrgRulesState | null> {
  if (!task || !hints.some((h) => h.kind === 'org-rules' && h.enabled)) return null;
  return import('../org/org-rules-hint.js').then((m) => m.orgRulesFor(task)).catch(() => null);
}

/** The team guidance its manager wrote, for the `team-guidance` hint; null when off or none. Never throws. */
async function teamGuidanceOf(task: Task | undefined | null, hints: readonly EffectiveHint[]): Promise<TeamGuidanceState | null> {
  if (!task || !hints.some((h) => h.kind === 'team-guidance' && h.enabled)) return null;
  return import('../org/reflection/team-guidance-hint.js').then((m) => m.teamGuidanceFor(task)).catch(() => null);
}

/** What a node that keeps Threads holds on them, for the `threads-held` and `threads-pile` hints; null elsewhere or with none. Never throws. */
async function threadsHeldOf(task: Task | undefined | null, hints: readonly EffectiveHint[]): Promise<ThreadsHeldState | null> {
  if (!task || !keepsThreads(task) || !hints.some((h) => (h.kind === 'threads-held' || h.kind === 'threads-pile') && h.enabled)) return null;
  return import('../org/threads-held.js').then((m) => m.threadsHeldFor(task)).catch(() => null);
}

/** The Threads that need the node's decision (Main's, a lead's, a task with Threads on), for the `threads-tidy` hint; null elsewhere. */
async function threadsTidyFor(task: Task | undefined | null, target: HintTarget, hints: readonly EffectiveHint[]): Promise<ThreadsTidyState | null> {
  if (!task || !keepsThreads(task) || !hints.some((h) => h.kind === 'threads-tidy' && h.enabled)) return null;
  try {
    // Walnut keeps the threads from the reply's card lines and the status answer for the rest: nothing here
    // is the node's to write, unless Walnut cannot ask this session (its engine, or its last ask failed).
    if (await (await import('../sessions/status-question.js')).statusKeepsThreads(target.sessionId)) return null;
    const { readThreads } = await import('../org/threads-store.js');
    const { threadsTidyOf } = await import('../org/thread-capture.js');
    return threadsTidyOf(await readThreads(task.id));
  } catch {
    return null;
  }
}

export interface PreparedHintedSend {
  /** Text the CLI must receive. */
  enqueueText: string;
  /** What a history parse will show for it (the input, hints off, escape undone). */
  displayText: string;
  /** Did composition change the text at all? */
  changed: boolean;
  /**
   * The id his message was filed under (a Thread, a kept ask) when the send had none of its own: the
   * caller queues the row under it (sendMessageToSession `messageId`), so the row and the message
   * share one id. Absent when nothing was filed, or the send named its own (`threadKey`).
   */
  rowId?: string;
  /** The hints this message carries. */
  hints: CarriedHint[];
  /** Record the send. Call ONLY after the text is safely queued. Never throws.
   *  `intoSessionId`: the session the text went to when it had no record yet. */
  commit(intoSessionId?: string, how?: { /** The row is parked: its fixed sentences are not told yet. */ unread?: boolean }): Promise<void>;
}

export interface HintSendOptions {
  requested?: RequestedHints;
  /** The send's step clock (lib/step-clock.ts): its slow line names which part of the hints held it. */
  clock?: import('../../lib/step-clock.js').StepClock;
  /** Injectable for tests; omitted = the live config. */
  config?: HintConfig;
  /** A person typed it. */
  sentBy?: 'person' | 'agent';
  /**
   * With sentBy 'person': the app the words came from and how they were entered (sessions/sent-from.ts).
   * Absent: the current request's app (requestSentFrom); null: no app said, no block. Voice mode (a
   * voice-reply ask, or the block composed upstream) always reads as `voice`.
   */
  sentFrom?: SentFrom | null;
  /**
   * The caller frames the result in an envelope before it is sent, so the CLI never reads these words as
   * a command: a text that starts with `/` gets its hints and its escape like any other.
   */
  framedAfter?: boolean;
  /** Typed into the chat itself; default: sentBy is a person. False for a letter's answer. */
  inChat?: boolean;
  /**
   * The exact blocks an upstream sender may already have composed into `message`
   * (the companion adds the voice block before it relays a phone send). Those are
   * kept where they are; any other block in the text is the sender's own words and
   * is escaped like the rest. Default: none, so a person's text is never trusted.
   */
  upstreamBlocks?: readonly string[];
  /** The plain line a message with no words of its own carries in front of its hints. */
  emptyBodyLine?: string;
  /** The user sent it from this thread's Follow up (an Org node's Threads, org/thread-capture.ts). */
  threadId?: string;
  /** With `threadId`: the box of its card he typed it in (threads_box_input, org/thread-box-follow-up.ts). */
  threadBox?: import('../org/thread-box-follow-up.js').BoxRef;
  /** With `threadId`: the question his press answers and the option he pressed (org/box-ref.ts). */
  threadPress?: import('../org/box-ref.js').PressRef;
  /** With no `threadId`: the question or thing whose own box in the chat he typed it in (sessions/hold-box.ts): his words speak to that alone. */
  holdBox?: import('../org/box-ref.js').PressRef;
  /** With `threadId`: when he said it, for words his page kept while Walnut was away (org/held-press.ts). */
  threadAt?: string;
  /** False: not one of the user's requests to file (a side question asked beside the chat, a
   *  Retry of a message filed when it was first sent). */
  threads?: boolean;
  /** The send's own id when it has one before it is queued (the phone's qm- id): a retry of it is filed once. */
  threadKey?: string;
  /** The uuid the send gave its own line of the transcript (session:send userUuid). */
  userUuid?: string;
  now?: () => number;
  /** A preview that must tell a failure from no hints (previewNextSendHints): a failure throws. */
  throwOnFailure?: boolean;
}

/**
 * A turn must hold something to answer besides Walnut's notes: a message that is
 * only hints leaves the model nothing but the notes to answer. Such a message
 * carries one plain line of its own in front of them.
 */
export const EMPTY_BODY_LINE = 'Walnut started this turn with no message of its own: the notes below are context, not a request.';
export const WAIT_WAKE_EMPTY_LINE = 'The time you were waiting for has passed: check the thing you are waiting on.';

/**
 * The hints a send asks for, with the `sent-from` one Walnut asks for itself on a person's send
 * (sessions/sent-from.ts): `from` is the app it came from, null for any other send. A client never
 * names its own (its ask of the kind is dropped), and voice mode always reads as `voice`.
 */
export function sentFromRequested(
  asked: RequestedHints | undefined,
  from: SentFrom | null,
  upstreamKinds?: readonly string[],
): RequestedHints | undefined {
  const { [SENT_FROM_KIND]: _theirs, ...rest } = asked ?? {};
  if (!from) return Object.keys(rest).length ? rest : undefined;
  const voice = !!rest['voice-reply'] || !!upstreamKinds?.includes('voice-reply');
  return { ...rest, [SENT_FROM_KIND]: { arg: sentFromArg(voice ? { ...from, input: 'voice' } : from) } };
}

/**
 * `blocks` after `text`, but before a trailing voice-reply block, which stays last: it overrides the
 * output style for that reply (docs/reference/message-hints.md).
 */
export function appendBeforeVoice(text: string, blocks: readonly string[]): string {
  if (!blocks.length) return text;
  const at = trailingVoiceBlockAt(text);
  return at >= 0
    ? `${text.slice(0, at)}${blocks.join('\n')}\n${text.slice(at)}`
    : `${text}\n\n${blocks.join('\n')}`;
}

/**
 * The net under every way a person's words reach a session's queue (session-message-queue.ts): a
 * line of his that carries no `sent-from` block yet gets one, of the current request's app, so a
 * send path that never ran the pipeline (or a new one) still says where it came from. `text` is
 * already escaped (every queued body is), so the block appended is Walnut's. A slash command stays
 * byte-exact, and the hint turned off in Settings adds nothing. Never throws.
 */
export async function withSentFromNet(text: string, from: SentFrom | null = requestSentFrom()): Promise<string> {
  if (!from || text.trimStart().startsWith('/') || sentFromOfText(text)) return text;
  try {
    const config = await import('../config-kept.js').then((m) => m.getConfigKept()).catch(() => null);
    if (!effectiveHints(config).some((h) => h.kind === SENT_FROM_KIND && h.enabled)) return text;
    // Voice mode's own block says how the words were entered.
    const voice = voiceReplyBlocks().some((block) => text.includes(block));
    log.session.info('sent-from: a person\'s line reached the queue without the block, added by the net', { client: from.client });
    return appendBeforeVoice(text, [sentFromBlock(voice ? { ...from, input: 'voice' } : from)]);
  } catch {
    return text;
  }
}

/**
 * The message with no hint and nothing recorded, still escaped so the structural
 * rule holds. A slash command too: one that types no hint tag comes out byte-exact.
 */
function escapedOnly(message: string): PreparedHintedSend {
  const enqueueText = composeHinted(message, { before: [], after: [] });
  return { enqueueText, displayText: message, changed: enqueueText !== message, hints: [], commit: async () => {} };
}

/**
 * What this send must carry, ready to hand to `sendMessageToSession`. `message` is
 * the text the CLI would receive without hints (image preamble and reference cards
 * included). Never throws over a hint: a failure sends the message as it is.
 *
 * The prepare is one read (core/read-scope.ts): config.yaml is opened once for it, and each threads
 * file stat'd once, however many of its readers ask (getConfig, every experiment switch's on(), the
 * letter language, each readThreads). Outside a scope each of them opened config.yaml again, one
 * after another, on every send; on a host where every open waits, the person's send waited for all
 * of them. Called at the top level (a send route), the scope ends when the prepare answers: `commit()`
 * and the thread filing it hands on run after that, and the next send reads the files afresh. Called
 * inside a scope that is still live (the reply sweep, thread-reply.ts; the follow pass,
 * thread-follow.ts), the prepare joins that outer scope, and its commit runs in it too, as before.
 */
export function prepareHintedSend(
  sessionId: string,
  record: HintRecord | null | undefined,
  message: string,
  opts: HintSendOptions = {},
): Promise<PreparedHintedSend> {
  return withReadScope(() => hintedSendInScope(sessionId, record, message, opts));
}

/** prepareHintedSend's own work, inside its read scope. */
async function hintedSendInScope(
  sessionId: string,
  record: HintRecord | null | undefined,
  message: string,
  opts: HintSendOptions,
): Promise<PreparedHintedSend> {
  const now = opts.now ?? Date.now;
  // A browser under automation or a test run is never the person, whatever route it came through
  // (stand-in-client.ts): no Thread and no ask is kept for its words either (`usersWords` below).
  if (opts.sentBy === 'person' && ambientStandIn()) opts = { ...opts, sentBy: 'agent' };
  if ((message.startsWith('/') && !opts.framedAfter) || record?.profile?.areaId) return escapedOnly(message);
  try {
    // The hints' settings (session.hints): a send's wording, kept between reads (config-kept.ts).
    const config = opts.config !== undefined ? opts.config : await import('../config-kept.js').then((m) => m.getConfigKept()).catch(() => null);
    const hints = effectiveHints(config);
    opts.clock?.mark('hints.config')
    const { target, away, focus, brief, threadsTidy, threadsHeld, teamGuidance, orgRules, userWords, roleRules, task } = await targetFor(sessionId, record, hints, opts.clock);
    // What is left after the last of targetFor's own marks: the ORG rules read.
    opts.clock?.mark('hints.orgRules')
    // A message composed upstream (the companion's voice hint) keeps those blocks.
    const upstream = opts.upstreamBlocks?.length ? splitHinted(message, opts.upstreamBlocks) : null;
    // A notice's fixed sentence this conversation already holds goes as its short form (standing-lines.ts).
    const given = upstream ? upstream.text : message;
    // What its notices tell of a subtask and this conversation was given already goes as a pointer (notice-content-once.ts).
    const once = noticeContentOnce(sessionId, opts.sentBy === 'person' ? null : record, given);
    // A send must have words: one whose notices are all told already goes with them whole. Such a notice
    // rides another message (sessions/wake-policy.ts rowRides), so it is dropped there, not here.
    const standing = swapStandingLines(once.text.trim() ? once.text : noticeContentOnce(sessionId, null, given).text, opts.sentBy === 'person' ? null : record);
    const words = standing.text;
    const requested = sentFromRequested(opts.requested, opts.sentBy === 'person' ? (opts.sentFrom !== undefined ? opts.sentFrom : requestSentFrom()) : null, upstream?.kinds);
    const usersWords = opts.sentBy === 'person' && opts.threads !== false;
    // His message is filed under the id its queue row takes (`rowId`, the caller enqueues under it),
    // so a reader tells which message a row still waiting is by its id, never by its words alone
    // (org/reply-queued.ts; review 2026-12-05, S1). A send that has its own id already (the phone's
    // qm- id, the companion's relay) keeps it.
    const rowId = usersWords && !opts.threadKey ? generateId() : undefined;
    // Its line's id is that row's too, unless the send named its own (batch-uuid.ts).
    if (rowId) opts = { ...opts, threadKey: rowId, userUuid: opts.userUuid ?? lineUuidFor([{ id: rowId }]) };
    // The user's words to an Org node become one of its Threads, whether or not its hint is on.
    const reportAsks = usersWords ? await reportAsksOf(record, task, opts, words) : [];
    const thread = usersWords ? await captureThread(record, task, words, reportAsks, opts) : null;
    opts.clock?.mark('hints.thread')
    // Any other task's chat: the user's words are kept until its turn-end status says they are answered.
    // A task with Threads on keeps them too (filesUserAsks): its close and compaction read them there.
    const userAsk = usersWords ? await captureUserAsk(record, task, words, opts) : null;
    opts.clock?.mark('hints.userAsk')
    // The reading of its last answer was cut (voice mode): whatever message comes next says so, asked
    // for or not (the phone's send through the companion asks for nothing).
    const voiceCut = voiceCutOf(sessionId, record, now());
    // Said in voice mode (asked for here, or composed by the companion that relays it) by a person, to Main.
    const spoken = opts.sentBy === 'person' && (!!requested?.['voice-reply'] || !!upstream?.kinds.includes('voice-reply'));
    const voiceState = spoken && hints.some((h) => h.kind === 'voice-state' && h.enabled) ? await voiceStateFor(task) : null;
    const threadHint = usersWords ? await threadHintWithPress(thread, task, words, reportAsks, opts) : undefined;
    const plan = planHints({
      hints, target, record, config, away, brief, threadsTidy, threadsHeld, teamGuidance, orgRules, userWords: userWords?.text, roleRules, inChat: opts.inChat ?? opts.sentBy === 'person', message: words,
      ...(focus !== undefined ? { focus } : {}),
      ...(requested ? { requested } : {}),
      ...(upstream ? { skip: new Set(upstream.kinds) } : {}),
      ...(opts.sentBy ? { sentBy: opts.sentBy } : {}),
      // Absent too for a filing with no threads hint (an ask thread of a task with no Threads of its own: org/ask-threads.ts).
      ...(threadHint ? { thread: threadHint } : {}),
      ...(voiceCut ? { voiceCut } : {}),
      ...(voiceState ? { voiceState } : {}),
    });
    const carriesHints = plan.before.length + plan.after.length + (upstream ? upstream.before.length + upstream.after.length : 0) > 0;
    const body = carriesHints && !words.trim() ? (opts.emptyBodyLine ?? EMPTY_BODY_LINE) : words;
    const enqueueText = composeHinted(body, {
      before: [...(upstream?.before ?? []), ...plan.before],
      after: [...plan.after, ...(upstream?.after ?? [])],
    });
    // Reserved now, before the caller queues the message: a read of the node's threads made once the
    // session writes waits for this filing, never comes back without his message (org/thread-filings.ts).
    // Last, after every read this prepare makes of the node, so the send never waits for itself.
    const reserved = thread?.afterAnswer && record?.taskId ? reserveFiling(record.taskId) : null;
    return {
      enqueueText,
      displayText: body,
      changed: enqueueText !== message,
      hints: [...plan.carried, ...(upstream ? parseHinted(message).hints : [])],
      ...(rowId && (thread || userAsk) ? { rowId } : {}),
      async commit(intoSessionId?: string, how?: { unread?: boolean }): Promise<void> {
        const sid = intoSessionId ?? sessionId;
        // A parked row is read after what comes meanwhile: nothing goes short on its word.
        const said = how?.unread ? {} : standing.told;
        if (!how?.unread && sid === sessionId) once.told(enqueueText);
        const at = now();
        // Told with this message: the cut is not kept for another one, whatever the record's write does.
        if (voiceCut && plan.told['voice-interrupted'] === voiceCut.id) settleVoiceCut(voiceCut.sessionId, voiceCut.id);
        // The plain filing goes after the send answers, in the place it reserved; the store's readers
        // wait for it (org/thread-filings.ts). The rest (a Threads switch, another node's thread) finishes first.
        if (thread) {
          const filing = () => thread.commit({ told: !!plan.told.threads });
          if (reserved) void reserved.file(filing);
          else await filing();
        }
        opts.clock?.mark('commit.thread');
        // Not awaited: the send's own bookkeeping goes first; the ask's write is locked and deduped.
        if (userAsk) void keepStoreWork(userAsk.commit());
        // An Ask here question is kept for the Stop hook (sessions/ask-unanswered.ts) under the
        // name its hint gave it, which a follow-up in its thread repeats.
        const ask = plan.carried.find((h) => h.kind === 'question' && h.arg);
        const askName = ask ? /<walnut-ask thread="[^"]*"(?: name="([^"]*)")?>/.exec(ask.text)?.[1] ?? '' : '';
        await writeHintState(sid, (cur) => ({
          hintState: advanceHintState(cur.hintState, cur, { ...plan.told, ...said }, { now: at, ...(userWords?.readBack && sid === sessionId ? { readBack: userWords.readBack } : {}) }),
          ...(ask?.arg ? { asksSent: withAskSent(cur.asksSent, { thread: ask.arg, name: askName, words: body, at }) } : {}),
          // Kept for a rollback: the release before the registry reads its rich edge here.
          ...(plan.told['rich-output'] ? { output_mode_injected: plan.told['rich-output'] === 'rich' ? 'rich' : 'markdown' } : {}),
        }));
        if (plan.tasksDone) await noteTasksDoneSaid(plan.tasksDone);
      },
    };
  } catch (err) {
    if (opts.throwOnFailure) throw err;
    log.session.warn('message hints: send carries no hint', { sessionId, error: err instanceof Error ? err.message : String(err) });
    return escapedOnly(message);
  }
}

/**
 * The hints the next message a person types into this session's chat would carry now, planned by
 * this pipeline itself and never committed: a session's "What it reads" view
 * (sessions/session-context-layers.ts). Nothing is filed (threads: false) and nothing is recorded as
 * told. A failure throws, so the view says the preview is unavailable instead of "none".
 */
export async function previewNextSendHints(sessionId: string, record: HintRecord | null | undefined): Promise<CarriedHint[]> {
  const { stepClock } = await import('../../lib/step-clock.js');
  const clock = stepClock();
  const hints = (await prepareHintedSend(sessionId, record, '', { sentBy: 'person', inChat: true, threads: false, throwOnFailure: true, clock })).hints;
  // Where a slow preview spent its time, as every send says (core/sessions/send-steps.ts).
  const slow = clock.slow(2_000);
  if (slow) log.session.info('message hints: the next-send preview was slow', { sessionId, ...slow });
  return hints;
}

/**
 * A first message that has no session yet (a quick start): only the hints it asked for
 * (`on_request`), rendered by the registry and composed the way every send composes them.
 * Never throws: a failure leaves the message as it is.
 */
export async function requestedHintBlocks(
  message: string,
  requested: RequestedHints,
  /** `escaped`: the message is escaped already (a quick start's). `last`: Walnut's blocks that close it (voice mode's). */
  opts: { config?: HintConfig; escaped?: boolean; last?: readonly string[] } = {},
): Promise<string> {
  const last = opts.last ?? [];
  const compose = opts.escaped ? composeEscaped : composeHinted;
  try {
    const config = opts.config !== undefined ? opts.config : await import('../config-manager.js').then((m) => m.getConfig()).catch(() => null);
    const plan = planHints({ hints: effectiveHints(config), target: { sessionId: '' }, record: null, config, requested, only: new Set(['on_request']) });
    if (!plan.before.length && !plan.after.length && !last.length) return message;
    return compose(message, { before: plan.before, after: [...plan.after, ...last] });
  } catch (err) {
    log.session.warn('message hints: first message carries no requested hint', { error: err instanceof Error ? err.message : String(err) });
    return last.length ? compose(message, { before: [], after: [...last] }) : message;
  }
}

/** A start that opens a NEW conversation (not a fork, a rewind or a transfer's resume). */
export interface StartHintData {
  taskId?: string;
  profile?: SessionRecord['profile'];
  message: string;
  preassignedSessionId?: string;
  forkedFromSessionId?: string;
  resumeFile?: string;
  resumeSessionAtMessageUuid?: string;
  attributed?: true;
  /** Who started it (send-frame.ts): a person's source makes its first message say which app it came from. */
  attributionSource?: string;
  /** A person's start: the app it came from (sessions/sent-from.ts); absent, the current request's. */
  sentFrom?: SentFrom | null;
}

/**
 * The first message of a new conversation, from any launcher (task_start, a quick start, a
 * routine, a restart into a fresh conversation): the hints its triggers make due at the start
 * (`session_start` above all), placed around what the launcher composed, and recorded as told
 * once the session has its id. Without it a session's start hints went out on its SECOND message
 * (2026-11-05 review: a worker that finished in one turn never got the reply language). The
 * launcher's own text is left exactly as it built it (no second escape), and a kind it already
 * carries (a requested voice or question block) is not added twice. A fork, a rewind and a
 * transfer resume an old conversation and keep its state. Never throws.
 */
export async function prepareStartHints<T extends StartHintData>(data: T, opts: { config?: HintConfig; now?: () => number } = {}): Promise<{ data: T; commit(sessionId: string): Promise<void> }> {
  const none = { data, commit: async () => {} };
  // A start made inside a stand-in's request is not a person's (sessions/stand-in-client.ts).
  const personStart = !!data.attributed && !ambientStandIn();
  if (!data.message || data.profile?.areaId || data.message.startsWith('/') || data.forkedFromSessionId || data.resumeFile || data.resumeSessionAtMessageUuid) return none;
  try {
    const config = opts.config !== undefined ? opts.config : await import('../config-manager.js').then((m) => m.getConfig()).catch(() => null);
    const hints = effectiveHints(config);
    const carried = new Set(parseHinted(data.message).hints.map((h) => h.kind));
    // A new conversation was told nothing, whatever a pre-seeded record holds.
    const record: HintRecord = { ...(data.taskId ? { taskId: data.taskId } : {}) } as HintRecord;
    const sid = data.preassignedSessionId ?? '';
    const { target, away, focus, brief, threadsTidy, threadsHeld, teamGuidance, orgRules, roleRules } = await targetFor(sid, record, hints);
    // Typed by a person (an agent's start is attributed too, framed as its own): it says which app it came from.
    const { isPersonSource } = await import('../sessions/send-sent-by.js');
    const typed = personStart && (data.sentFrom !== undefined || isPersonSource(data.attributionSource));
    const plan = planHints({
      hints, target, record, config, away, brief, threadsTidy, threadsHeld, teamGuidance, orgRules, roleRules, skip: carried,
      ...(focus !== undefined ? { focus } : {}),
      ...(personStart ? { sentBy: 'person' as const, inChat: true } : { sentBy: 'agent' as const }),
      // A person's first message says which app it came from, as every later one does.
      ...(typed ? { requested: sentFromRequested(undefined, data.sentFrom !== undefined ? data.sentFrom : requestSentFrom(), [...carried]) } : {}),
      message: parseHinted(data.message).text,
    });
    if (!plan.carried.length) return none;
    // After the launcher's text, but before a voice-reply block it ends with: that one stays last.
    const message = appendBeforeVoice([...(plan.before.length ? [plan.before.join('\n')] : []), data.message].join('\n\n'), plan.after);
    const now = opts.now ?? Date.now;
    return {
      data: { ...data, message },
      async commit(sessionId: string): Promise<void> {
        await writeHintState(sessionId, (cur) => ({
          hintState: advanceHintState(cur.hintState, cur, plan.told, { now: now() }),
          ...(plan.told['rich-output'] ? { output_mode_injected: plan.told['rich-output'] === 'rich' ? 'rich' : 'markdown' } : {}),
        }));
        if (plan.tasksDone) await noteTasksDoneSaid(plan.tasksDone);
      },
    };
  } catch (err) {
    log.session.warn('message hints: first message carries no start hint', { taskId: data.taskId, error: err instanceof Error ? err.message : String(err) });
    return none;
  }
}

/**
 * Sources the queue composes hints for: turns nobody typed, whose replies the user
 * still reads (a trigger fire, a pull request's news, another task's message, the wait_until clock,
 * Walnut's notices, a letter reply, an automatic continue or recovery), and a
 * person's `task_send` from the CLI or the Board. Every other source the queue sees
 * is escaped only. The paths that compose before they enqueue (web, phone, cloud
 * relay, a side thread's question) pass `hinted` and are left alone.
 */
export const QUEUE_HINT_SOURCES: ReadonlySet<string> = new Set([
  // 'program-run': a plugin's own send into its run (sessions/plugin-run.ts), a 'peer' send before it was told apart.
  'routine-trigger', 'routine-watcher', 'wait-until', 'peer', 'program-run', 'walnut-notify',
  'human-inbox', 'auto-continue', 'auto-recover', 'app-state', 'cli', 'brief-refresh', 'choice-recheck', 'pr-watch', 'change-watch',
  'context-recovery', 'safeguard-switch', 'thread-recheck', 'topic',
]);

/**
 * The net under every message that ran no pipeline (an Ask conversation's turn, a line sent into a
 * running one, a health alarm, any source of its own): after a compaction it still carries the user's
 * own words and the rules (RULE_HINTS) when they are due, whatever sent it: the session acts on that
 * message too. No other hint. Never throws.
 */
async function compactionNet(sessionId: string, message: string): Promise<PreparedHintedSend> {
  const plain = escapedOnly(message);
  try {
    if ((await import('../server-role.js')).role() !== 'leader') return plain;
    const record = await (await import('../session-tracker.js')).getSessionByClaudeId(sessionId);
    if (!record?.taskId || !record.lastCompactUuid || record.profile?.areaId) return plain;
    const config = await import('../config-manager.js').then((m) => m.getConfig()).catch(() => null);
    const task = (await (await import('../task-manager.js')).listTasksByIds([record.taskId]))[0];
    if (!task) return plain;
    // Whom the hint is for, as every send asks it (Settings may name some sessions only).
    const target = hintTargetOf(sessionId, task);
    const hints = effectiveHints(config).filter((h) => (h.kind === USER_WORDS_HINT || RULE_HINTS.includes(h.kind)) && hintApplies(h, target));
    // As targetFor: with the org off, Main and the VPs hear none of the org's own rules.
    const orgOn = (target.role !== 'main' && target.role !== 'lead') || await (await import('../org/org-enabled.js')).isOrgEnabled();
    const [userWords, roleRules, orgRules, teamGuidance] = await Promise.all([
      userWordsDue(task, record, hints), roleRulesDue(task, record, hints), orgOn ? orgRulesOf(task, hints) : null, orgOn ? teamGuidanceOf(task, hints) : null,
    ]);
    const plan = planHints({ hints, target, record, config, userWords: userWords?.text, roleRules, orgRules, teamGuidance, only: new Set(['after_compaction']) });
    if (!plan.carried.length) return plain;
    const enqueueText = composeEscaped(plain.enqueueText, { before: plan.before, after: plan.after });
    return {
      ...plain, enqueueText, changed: true,
      commit: (into?: string) => writeHintState(into ?? sessionId, (cur) => ({ hintState: advanceHintState(cur.hintState, cur, plan.told, {
        now: Date.now(), count: false, ...(userWords?.readBack && (into ?? sessionId) === sessionId ? { readBack: userWords.readBack } : {}),
      }) })),
    };
  } catch {
    return plain;
  }
}

/**
 * The pipeline for a message the queue composes itself (session-message-queue.ts).
 * Always returns the text to enqueue, escaped; it carries hints only for
 * QUEUE_HINT_SOURCES on the leader, which keeps the state (any other: compactionNet). The caller commits it
 * when the row it enqueued holds `enqueueText`, which counts the send even when no
 * hint was due. Never throws.
 */
export async function prepareQueuedHintedSend(
  sessionId: string,
  source: string | undefined,
  message: string,
  /** The enqueuing send's step clock (core/sessions/send-steps.ts), when it has one. */
  clock?: import('../../lib/step-clock.js').StepClock,
): Promise<PreparedHintedSend> {
  if (message.startsWith('/')) return escapedOnly(message);
  if (!source || !QUEUE_HINT_SOURCES.has(source)) return compactionNet(sessionId, message);
  try {
    // The state lives on the leader's record; a replica's copy may lag.
    const { role } = await import('../server-role.js');
    if (role() !== 'leader') return escapedOnly(message);
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(sessionId);
    if (!record) return escapedOnly(message);
    const { queueSentBy } = await import('../sessions/send-sent-by.js');
    const { isChatSendSource } = await import('../phase.js');
    return await prepareHintedSend(sessionId, record, message, {
      sentBy: queueSentBy(source) ?? 'agent',
      inChat: isChatSendSource(source),
      ...(source === 'wait-until' ? { emptyBodyLine: WAIT_WAKE_EMPTY_LINE } : {}),
      ...(clock ? { clock } : {}),
    });
  } catch {
    return escapedOnly(message);
  }
}

/**
 * The hints a compaction may have dropped, for the post-compaction hooks to put into
 * context (open-items.ts). Every enabled hint that has `after_compaction` and applies to
 * this session is stated, whatever it was told before, so the rest of an interrupted turn
 * holds them too, the rules first. Nothing is recorded here: `told` records the kinds the
 * hooks really gave, whole (2026-12-23: the ORG rules were recorded as told and then cut off,
 * so the next messages did not bring them). Never throws.
 */
export async function stateHintsAfterCompaction(
  record: SessionRecord,
  task?: Pick<Task, 'id' | 'org_role' | 'agent_id' | 'parent_task_id' | 'walnut_agent' | 'project' | 'pure_leader'> | null,
  config?: HintConfig,
  now = Date.now(),
): Promise<{ blocks: RestatedHint[]; told: (kinds: ReadonlySet<string>) => Promise<void> }> {
  const none = { blocks: [], told: async () => {} };
  try {
    const cfg = config !== undefined ? config : await import('../config-manager.js').then((m) => m.getConfig()).catch(() => null);
    const hints = effectiveHints(cfg).filter((h) => h.triggers.includes('after_compaction'));
    const target = hintTargetOf(record.claudeSessionId, task);
    // An away note a compaction may have dropped is restated while he is still away.
    const owner = record.taskId ? await import('../task-manager.js').then((m) => m.getTask(record.taskId!)).catch(() => null) : null;
    const away = owner && hearsAway(owner) && hints.some((h) => h.kind === 'user-away' && h.enabled)
      ? await import('../org/user-away.js').then((m) => m.userAwayFrom(owner, now)).catch(() => null)
      : null;
    const brief = owner ? await briefFor(owner, target, hints) : null;
    const threadsTidy = owner ? await threadsTidyFor(owner, target, hints) : null;
    const threadsHeld = await threadsHeldOf(owner, hints);
    const teamGuidance = await teamGuidanceOf(owner, hints);
    const orgRules = await orgRulesOf(owner, hints);
    const roleRules = owner ? await import('../org/role-rules.js').then((m) => m.roleRulesFor(owner)) : '';
    const plan = planHints({
      hints, target, record, config: cfg, afterCompaction: true, away, brief, threadsTidy, threadsHeld, teamGuidance, orgRules, roleRules,
    });
    const label = new Map(hints.map((h) => [h.kind, h.label]));
    const blocks = [...plan.before, ...plan.after].map((text) => { const kind = hintKindsIn(text)[0] ?? ''; return { kind, name: label.get(kind) ?? 'a message hint', text, rule: RULE_HINTS.includes(kind) }; });
    // The rules lead: what a hook has no room for is never one of them while background stands in it.
    const rank = (kind: string): number => { const i = RULE_HINTS.indexOf(kind); return i < 0 ? RULE_HINTS.length : i; };
    blocks.sort((a, b) => rank(a.kind) - rank(b.kind));
    return {
      blocks,
      told: async (kinds) => {
        const told = Object.fromEntries(Object.entries(plan.told).filter(([kind]) => kinds.has(kind)));
        if (!Object.keys(told).length) return;
        await writeHintState(record.claudeSessionId, (cur) => ({
          hintState: advanceHintState(cur.hintState, cur, told, { now, byHook: true, count: false }),
          ...(told['rich-output'] ? { output_mode_injected: told['rich-output'] === 'rich' ? 'rich' : 'markdown', outputModeHookAt: new Date(now).toISOString() } : {}),
        }));
        // plan.tasksDone is not kept as said: a side fork's compaction runs this too and its reading is thrown
        // away (hook-statement.ts), so the next whole list names the card and keeps it.
      },
    };
  } catch {
    return none;
  }
}

/** Hints that hold rules, in the order a compaction restates them, ahead of the others. */
const RULE_HINTS: readonly string[] = [ROLE_RULES_HINT, 'org-rules', 'team-guidance', 'hand-on'];
export interface RestatedHint { kind: string; name: string; text: string; rule: boolean }

/** A hook-stated hint carried onto the boundary it answered (pure; it lives in hook-statement.ts). */
export { hintStateAtBoundary } from '../sessions/hook-statement.js';

/** The triggers a host can honour: they need no message count and no request. */
const HOST_TRIGGERS: ReadonlySet<string> = new Set(['every_turn', 'session_start', 'after_compaction', 'on_change']);

/**
 * The blocks a session's HOST appends to a message it delivers itself (a peer note
 * between two sessions on that host never reaches the server's queue; host-slice.ts
 * ships this as `replyTail`, offline-host-core.ts appends it): every after-placed
 * hint that is owed right now (one whose triggers say every_turn, a change not
 * yet told). The host cannot count messages or record what it told, so
 * `every_n_turns` waits for the server's next send, and an owed hint rides the
 * host's deliveries until the server tells it and the slice moves on. Usually
 * nothing is owed and the field is left out. Null when empty.
 */
export function hostReplyTail(
  record: HintRecord & { claudeSessionId: string },
  config: HintConfig,
  task?: Pick<Task, 'id' | 'org_role' | 'agent_id' | 'parent_task_id' | 'walnut_agent' | 'project' | 'pure_leader'> | null,
): string | null {
  const hints = effectiveHints(config).filter((h) => h.placement === 'after');
  const plan = planHints({ hints, target: hintTargetOf(record.claudeSessionId, task), record, config, only: HOST_TRIGGERS });
  return plan.after.length ? plan.after.join('\n') : null;
}

/** Display form of a delivered message: what the user typed, and the hints it carried. */
export { parseHinted };
