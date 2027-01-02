/**
 * Guard for `sentBy: "person"`: an agent's or a trigger's text must never be stored as a person's
 * word, and a line with no envelope reads as a person's. It is a ratchet in the
 * sense of the other ones here: it enumerates every way a line reaches a session from the source and
 * fails when a new one lands that this file does not classify, so a new sender cannot become
 * "person" by being forgotten.
 *
 *  1. The sources that count as a person's are pinned. Adding one means reading this file.
 *  2. Every call that puts a line into a session (a send, a raw enqueue, a start) is listed per
 *     file with its sender. A new call site fails until it is listed.
 *  3. Only the files listed as a person's may pass a person source to such a call.
 *  4. A raw `enqueueMessage` outside the queue's own file must frame its text.
 *  5. Through the real queue, every source found in the code lands as the right sender.
 *  6. Every sender a call names is classified: an expression read to its possible values (a literal,
 *     a constant, both sides of a `?:`, `??` or `||`), or one in PASSED_ON below with its reason. A
 *     call naming a sender the guard can neither read nor find there fails: reading only a literal
 *     right after `source:` would let `source: human ? 'ui' : 'agent'` pass unseen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

import { PERSON_SEND_SOURCES, PERSON_START_SOURCES, isPersonSource, queueSentBy } from '../../../src/core/sessions/send-sent-by.js';
import { frameForSource, frameStartText } from '../../../src/core/sessions/send-frame.js';
import { AREA_DELIVERY_REFUSED, ROUTER_RUNTIME_SOURCE } from '../../../src/core/router/delivery-scope.js';
import { transcriptSentBy } from '../../../src/core/sessions/transcript-sent-by.js';
import { resetCache, sendMessageToSession, getQueue } from '../../../src/core/session-message-queue.js';
import { WALNUT_HOME } from '../../../src/constants.js';
import { ROOT, SRC, callSites, callSitesIn, resolveSource, sourceConstants, walk, type Site } from '../../helpers/send-call-sites.js';

/**
 * Every file that puts a line into a session, with how many calls it makes. A new file or a new
 * call fails this test: say here who the sender is, and make sure the line is framed for anyone
 * but a person (send-frame.ts), then update the count. The comment names the sender.
 */
const CALL_SITES: Record<string, number> = {
  // A person typed the words (the console, the phone, the terminal, a letter answer, a button)
  'src/commands/direct-commands.ts': 1,            // `walnut start` typed at a terminal
  'src/providers/daemon-connection.ts': 1,         // the phone's message relayed by the companion
  'src/web/routes/quick-input-v1.ts': 3,           // the launcher; a session calling it is `api-agent`
  'src/web/routes/session-chat.ts': 2,             // the console's composer
  'src/web/routes/session-send-v1.ts': 1,          // the phone; a session calling it is `api-agent`
  'src/web/routes/session-launch-v1.ts': 2,        // the phone's launch; a session calling it is `api-agent`
  'src/core/sessions/mobile-launch.ts': 2,         // the launch takes the route's source
  'src/web/routes/sessions.ts': 2,                 // quick-start, one in a pod of its own too; a session calling it is `api-agent`
  'src/core/sessions/quick-start.ts': 1,           // continues a conversation with the start's own source
  'src/core/sessions/session-lifecycle.ts': 1,     // "continue" pressed by a person
  'src/core/sessions/session-extras.ts': 1,        // "execute plan" pressed by a person
  'src/core/org/thread-follow.ts': 1,              // his Follow up on a moved thread, sent on to the node holding it now
  'src/core/org/thread-reply.ts': 1,               // his reply on a thread below, sent to the task that owns it (an agent's as its own)
  'src/core/sessions/side-thread-manager.ts': 2,   // a side-thread question; the digest is Walnut's (framed)
  'src/core/sessions/engine-switch.ts': 3,         // re-sends a held row as stored (an agent's kept its frame)
  'src/core/sessions/engine-switch-resume.ts': 1,
  'src/core/transfer/fetch-left-work.ts': 1,       // what a move left on a host that came back: walnut-notify
  'src/core/transfer/left-memory.ts': 1,           // the memory a move had left came: walnut-notify
  'src/core/sessions/engine-switch-watch.ts': 1,   // a pending switch whose wait ran out: walnut-notify
  'src/web/routes/chat-turn-relay.ts': 1,          // joins an existing lane; sends no first message
  'src/web/routes/conversations.ts': 1,
  'src/web/routes/personal-ai-v1.ts': 1,
  // Walnut, a task or a script sends: framed unless an envelope already frames the text
  'src/core/boards/board-delivery.ts': 1,          // a due reminder is `board-reminder`; a user's thread message is theirs
  'src/core/offline-merge/asked-starts.ts': 1,     // what a person typed for a start while the Mac was away, into the session the task has by now
  'src/core/sessions/queued-start-words.ts': 2,    // a queued start's words, sent to the session its task got another way: a routine's as `routine-trigger`, any other with the start's own source
  'src/core/sessions/start-queue.ts': 3,           // a queued start run as `start-queue`, framed as the asking session's (the pass's, the user's Start now), and its failure told to the asker
  'src/core/hooks/actions.ts': 1,
  // The answer to a session's own approval request, and its held ask's "ask again" or lapse: one Walnut notice each (walnut-notify).
  'src/core/approvals/tell-asker.ts': 2,
  // The person's answer on a sign-in of theirs that no call of the agent's read (ready, Done, a no): one Walnut notice (walnut-notify).
  'src/core/browser-control/sign-in-late.ts': 1,
  'src/core/hosts/exec-grants.ts': 1,
  'src/core/human-inbox/letter-ops.ts': 2,        // the user's letter answer; a task's answer is framed
  'src/core/offline-handover.ts': 1,
  'src/core/org/lead-waits.ts': 1,
  'src/core/org/org-autostart.ts': 1,             // Main uses the shared routine launch gate
  'src/core/org/org-store.ts': 2,
  'src/core/org/thread-recheck.ts': 1,
  'src/core/routines/executors/session.ts': 1,    // Sends to a conversation; new starts use the shared gate
  'src/core/routines/executors/watcher.ts': 1,    // Singleton sends; new starts use the shared gate
  'src/core/routines/run-start-deps.ts': 2,       // Deferred create and admitted replay keep their original source
  'src/core/routines/trigger-health.ts': 1,
  'src/core/router/service.ts': 2,                // the routed item, sent into its owner as the Router (or its first message)
  'src/core/router/wake.ts': 2,                   // the router's scoped runtime wake
  'src/core/session-auto-continue.ts': 1,
  // A host that runs its sessions queues the lines its leader queued, as stored there (a person's as
  // typed, the rest framed by the leader's send; one that still reads as a person's framed here).
  'src/core/sessions/handed-holds.ts': 1,
  'src/core/sessions/handed-holds-back.ts': 1,
  'src/core/sessions/held-notices-sweep.ts': 1,
  // A held note delivered by hand (the delivery.stuck alarm's fix, POST /api/delivery/:id/settle), as Walnut's held notes.
  'src/core/sessions/delivery-stuck.ts': 1,
  // Walnut's idle compaction: the bare `/compact` command, passed unframed (send-frame.ts), as a quiet turn.
  'src/core/sessions/idle-compaction.ts': 1,
  // "Prompt is too long" recovery: its bare `/compact` (unframed, a quiet turn) and the resend note, both agents'.
  'src/core/sessions/context-full-recovery.ts': 1,
  // A refused turn: the note that names the new model and resends what got no answer (an agent's).
  'src/core/sessions/safeguard-switch.ts': 1,
  'src/core/session-message-queue.ts': 2,          // the queue's own enqueue inside sendMessageToSession, and enqueueUntilStored's retry of it
  'src/core/sessions/adopt-notice.ts': 1,
  'src/core/org/follow-up-answer.ts': 2,             // a session told its decision was settled by words it already has, or left open by a picture send, as Walnut's quiet notes
  'src/core/org/reflection/nightly.ts': 1,           // a node's day, to the node itself, as Walnut's note
  'src/core/org/organize/ask.ts': 1,        // the Organize key (or one card's Compact) asks each card's agent to put it in order, as Walnut's note
  'src/core/org/direction-notice.ts': 1,             // a worker's leader is told another leader directed it, as Walnut's notice
  // A teammate's folded ask answered elsewhere: one Walnut note, source wait-until like needs-recheck.
  'src/core/sessions/ask-answer.ts': 1,
  // An answer given for the user taken back: one Walnut note into a running turn (ask-withdraw.ts tellNow).
  'src/core/sessions/ask-withdraw.ts': 1,
  'src/core/sessions/app-state.ts': 1,
  'src/core/sessions/auto-recover-env.ts': 1,
  'src/core/sessions/background-work-wake.ts': 1, // a Codex session's own leftover command ended
  'src/core/sessions/brief-refresh.ts': 1,
  'src/core/sessions/caller-notice.ts': 1,         // tells each calling session what did not happen (a held write refused, a note dropped)
  'src/core/sessions/reply-outbox.ts': 1,          // an owed answer sent again as it was stored: the answering task's own source
  'src/core/sessions/endpoint-wait.ts': 1,         // its one continue, as auto-continue
  'src/core/sessions/folder-gone.ts': 1,           // a new conversation's first line: a notice, then the rows that waited as stored
  'src/core/sessions/lane-turn.ts': 3,             // frames the first line for its source; a joined message goes as its lane's source
  'src/core/sessions/machine-wake.ts': 1,
  // A Walnut tool the CLI refused: one Walnut notice (walnut-notify) naming what to use instead.
  'src/core/sessions/missing-walnut-tool.ts': 1,
  // A turn claiming its own work with nothing armed to wake it: one Walnut note (nothing-wakes).
  'src/core/sessions/nothing-wakes.ts': 1,
  // A lost pod is back at an earlier state: one Walnut notice (pod-back), queued with the message that waits for it.
  'src/core/pods/sessions-back.ts': 2,
  'src/core/sessions/needs-recheck.ts': 1,
  // Another team's news on the matter of an open ask: one Walnut note, source wait-until like needs-recheck.
  'src/core/sessions/matter-news.ts': 1,
  // Two places asking him one decision: one Walnut note to the one that gives way, and one more when the
  // place it left the decision to stops asking it; source wait-until like matter-news.
  'src/core/sessions/standing-asks.ts': 1,
  // A task that pointed its decision at a card is told he answered there: one Walnut note, source wait-until.
  'src/core/sessions/card-answered.ts': 1,
  'src/core/sessions/session-request-notify.ts': 4, // and the 10-minute silent-target notice (remindSilent)
  'src/core/sessions/session-send-core.ts': 5,
  'src/core/sessions/status-push.ts': 1,
  'src/core/sessions/voice-aside.ts': 1,           // the words the session said aloud beside its step
  'src/core/sessions/subtask-notices.ts': 1,
  'src/core/sessions/left-running.ts': 1,          // what a failed move had stopped, told to the session that goes on: walnut-notify
  'src/core/sessions/switch-asker.ts': 1,          // a switch or a move that did not happen, told to the agent that asked: walnut-notify
  'src/core/sessions/task-session-claim.ts': 1,
  // frameStartText; a continued conversation (a move off a lost host, a start that gave way to its host's) passes the start's source
  'src/core/sessions/task-start.ts': 4,
  // The one wake of a session that owes the user an answer: a Walnut envelope, source wait-until like needs-recheck.
  'src/core/sessions/usage-limit-wait.ts': 1,     // the continue at the usage limit's reset (auto-continue's source)
  'src/core/sessions/user-asks.ts': 1,
  // A turn that took his words and ended on the agent-ack line alone: one Walnut envelope asking it to answer him.
  'src/core/sessions/ack-on-person.ts': 1,
  'src/core/sessions/worker-question.ts': 1,       // a worker's question: its own session is the caller
  'src/core/health-monitor/fix-task.ts': 3,         // a health alarm's fix task: quickStartSession frames Walnut's brief; the alarm's note to a task that has it (walnut message, source health-alarm), or a start with it
  'src/core/status-consistency.ts': 1,
  // A light subagent's end: a Walnut notice (walnut-notify) into the session that ran it.
  'src/core/subagents/registry.ts': 1,
  // A loop reading a host job that can no longer change: one Walnut notice (walnut-notify) into the reading session.
  'src/core/hosts/host-exec-stale-reads.ts': 1,
  // A low disk: one Walnut notice (walnut-notify) asking an open task to clear its own folder.
  'src/core/task-dir-size-notice.ts': 1,
  // A link watcher's news (pull requests: source pr-watch; changes: source change-watch), a Walnut envelope.
  'src/core/task-news.ts': 1,
  'src/core/task-wait-until.ts': 2, // the wake, and the same id again onto its row still queued
  // A topic's wake: a `topic` envelope (source topic), an agent's row, never the user's own.
  'src/core/topics/topic-delivery.ts': 1,
  'src/core/transfer/in-task.ts': 1,              // a transfer that only changes settings sends its typed words with the route's source
  'src/core/usage-watch/runtime.ts': 1,              // a real-use alarm's note to the task that shipped the change (walnut message, source health-alarm)
  'src/core/workspaces/manager.ts': 3,              // workspace launch and its folder fallback keep the start's original source
  // an ACP session's first line (framed by its start); a textless kick for rows a late init put back;
  // a refused start's first line kept for Retry (Claude Code not installed), as its start framed it
  'src/providers/claude-code-session.ts': 3,
  'src/providers/subagent-runner.ts': 2,
  'src/web/routes/messages-v1.ts': 1,              // task_send: the caller session, or an automation, is the sender
  'src/web/routes/notifications.ts': 1,
  'src/web/routes/task-v1.ts': 1,                  // task_start: a caller session makes it a peer note
  'src/web/routes/triage-rules-v1.ts': 2,          // triage_route: an item a routing rule sends (or starts its task with), as `api-agent`
};

/**
 * The bus emits that start a session with a first message. `true`: the emitter says the text is
 * attributed (a person typed it, or its sender framed it). `false`: the runner frames it as Walnut's.
 * A new emitter is framed by default; list it here to say which it is.
 */
const START_EMITTERS: Record<string, boolean[]> = {
  'src/core/ai/ai-agent.ts': [false],              // ai.run: an automation's prompt
  'src/core/sessions/cloud-chat-lane.ts': [true],  // the companion's chat
  'src/core/sessions/lane-fork.ts': [false],       // created idle, no message
  'src/core/sessions/personal-ai-lane.ts': [true, true], // lane-turn.ts framed the first line for its source
  'src/core/sessions/quick-start.ts': [true],      // attributed when the source is a person's
  'src/core/sessions/session-controls.ts': [true], // attributed when the source is a person's
  'src/core/sessions/session-lifecycle.ts': [true], // the first message again, as stored
  'src/core/sessions/session-rewind.ts': [true],   // the earlier message again, as stored
  'src/core/sessions/side-thread-fork.ts': [true], // the person's side question; another asker's is framed by the manager and attributed to nobody
  'src/web/routes/session-chat.ts': [true],        // the console's composer
  'src/web/routes/sessions.ts': [true],            // generated plan framed separately from the person's typed instructions
};

/** The sources a person passes. Pinned: a new one is a decision, not a side effect. */
const PERSON_SOURCES_PINNED = [
  'api-v1', 'chat', 'cli', 'cloud-fallback', 'cloud-exec-launch', 'human-inbox', 'mobile', 'mobile-launch',
  'mobile-launch-bridge', 'quick-input', 'quick-start', 'side-thread', 'ui', 'web-api',
];

/**
 * What each source found in the code is, written out here and not read from the code under test: a
 * source missing from this table fails until someone says who it is.
 */
const SOURCE_SENDER: Record<string, 'person' | 'agent'> = {
  ...Object.fromEntries(PERSON_SOURCES_PINNED.map((s) => [s, 'person' as const])),
  peer: 'agent', 'walnut-notify': 'agent', transfer: 'agent', 'engine-switch': 'agent', 'start-queue': 'agent',
  'routine-trigger': 'agent', 'routine-watcher': 'agent', 'router-runtime': 'agent', 'brief-refresh': 'agent', 'side-thread-digest': 'agent',
  'voice-aside': 'agent', 'app-state': 'agent', subagent: 'agent', 'notification-fix': 'agent', 'session-start': 'agent', 'task-description': 'agent',
  'api-agent': 'agent', 'board-reminder': 'agent', 'auto-continue': 'agent', 'hook:abc': 'agent',
  'brand-new-source': 'agent', 'background-work-ended': 'agent', 'idle-compact': 'agent', 'context-compact': 'agent', 'context-recovery': 'agent', 'safeguard-switch': 'agent', 'pr-watch': 'agent', 'change-watch': 'agent',
  // Bus tags of emits that are attributed on their own (START_EMITTERS), not send sources a person types into.
  'web-ui': 'agent', 'subagent-runner': 'agent',
  // A person's source sent by a browser under automation (sessions/automated-client.ts, sendSourceOf).
  'browser-automation': 'agent',
  // The same sent by a test run (sessions/stand-in-client.ts).
  'test-run': 'agent',
  // A node's day, sent to the node itself (core/org/reflection/nightly.ts).
  'org-reflection': 'agent',
  // A task's reply on a thread below (core/org/thread-reply.ts; his own goes as `ui`).
  agent: 'agent',
  // Walnut's own notes, named by a constant at their call (rule 6 reads them).
  'card-check': 'agent', 'choice-recheck': 'agent', 'direction-notice': 'agent', 'folder-gone': 'agent', 'follow-up-answer': 'agent',
  'health-alarm': 'agent', 'held-notes': 'agent', 'machine-recovered': 'agent', 'org-autostart': 'agent', 'router-delivery': 'agent',
  'nothing-wakes': 'agent', 'thread-recheck': 'agent', topic: 'agent', 'wait-until': 'agent',
  // Removed notes, still in older queued rows (core/sessions/task-wait-resume.ts).
  'thread-audit': 'agent', 'title-topic': 'agent',
  // The Organize key asking a card's agent to put its cards in order (core/org/organize/ask.ts).
  'organize-stale': 'agent',
  // What a session is told after its pod was lost (core/pods/sessions-back.ts).
  'pod-back': 'agent',
};

/** Files allowed to pass a person source to a send or a start. */
const PERSON_SOURCE_FILES = new Set([
  'src/commands/direct-commands.ts', 'src/providers/daemon-connection.ts', 'src/web/routes/quick-input-v1.ts',
  'src/web/routes/session-chat.ts', 'src/web/routes/session-send-v1.ts', 'src/web/routes/sessions.ts',
  'src/core/sessions/session-lifecycle.ts', 'src/core/sessions/session-extras.ts',
  'src/core/sessions/side-thread-manager.ts', 'src/core/sessions/engine-switch.ts',
  'src/core/human-inbox/letter-ops.ts', 'src/web/routes/task-v1.ts', 'src/web/routes/cloud-chat-fallback.ts',
  'src/core/human-inbox/item-plans.ts', 'src/core/human-inbox/item-execution.ts',
  'src/core/org/thread-follow.ts', 'src/core/org/thread-reply.ts',
  // A switch's held message sent on once the new engine runs: his own as his (`ui`), else the switch's.
  'src/core/sessions/engine-switch-resume.ts',
  // What he typed for a start on the phone or the companion while the Mac was away.
  'src/core/offline-merge/asked-starts.ts',
]);

/**
 * Senders the guard cannot read from the text, reviewed: each expression, the files allowed to use
 * it, and why its sender is right there. `(none) <fn>`: a call that names no sender at all.
 */
const FORWARDS = 'passes on the source its own caller named; that caller is classified here';
const PASSED_ON: Record<string, { files: string[]; why: string }> = {
  '(none) continueTaskConversation': { files: ['src/web/routes/session-chat.ts'], why: 'the console\'s composer: the callee takes the route\'s person source' },
  '(none) enqueueMessage': { files: ['src/core/human-inbox/letter-ops.ts', 'src/core/session-message-queue.ts', 'src/core/sessions/handed-holds-back.ts', 'src/core/sessions/handed-holds.ts', 'src/core/sessions/session-send-core.ts', 'src/providers/claude-code-session.ts'], why: 'a raw enqueue names no source: its text is framed first (rule 4)' },
  '(none) getOrCreateLaneSession': { files: ['src/core/sessions/lane-turn.ts', 'src/web/routes/chat-turn-relay.ts', 'src/web/routes/conversations.ts', 'src/web/routes/personal-ai-v1.ts'], why: 'joins or makes a lane; it sends no first message' },
  '(none) performMobileLaunch': { files: ['src/core/sessions/mobile-launch.ts', 'src/web/routes/session-launch-v1.ts'], why: 'the launch takes the route\'s source (routeSource: api-agent for a session)' },
  '(none) performSessionSend': { files: ['src/core/sessions/worker-question.ts', 'src/web/routes/messages-v1.ts'], why: 'the caller session is the sender (callerSid): a peer note' },
  '(none) quickStartSession': { files: ['src/core/routines/run-start-deps.ts'], why: 'a deferred start keeps the source stored with it' },
  '(none) sendMessageToSession': { files: ['src/core/session-auto-continue.ts', 'src/core/sessions/auto-recover-env.ts', 'src/core/sessions/context-full-recovery.ts', 'src/core/sessions/endpoint-wait.ts', 'src/core/sessions/idle-compaction.ts', 'src/core/sessions/safeguard-switch.ts', 'src/core/sessions/usage-limit-wait.ts'], why: 'no source is no person\'s (isPersonSource): framed as Walnut\'s' },
  '(none) startSession': { files: ['src/core/sessions/folder-gone.ts', 'src/core/sessions/task-start.ts'], why: 'the start frames its first message itself (frameStartText), or hands on rows stored with their frames behind a notice (attributed)' },
  '`hook:${hook.id}`': { files: ['src/core/hooks/actions.ts'], why: 'a hook of the user\'s: hook:<id> is an agent\'s' },
  answerSource: { files: ['src/core/sessions/session-send-core.ts'], why: 'an answer goes as the answering task\'s send source' },
  cliSource: { files: ['src/commands/direct-commands.ts'], why: '`walnut start` typed at a terminal: cli, a person\'s' },
  'entry.source ?? START_QUEUE_SOURCE': { files: ['src/core/sessions/start-queue.ts'], why: 'a queued start keeps the source it was asked with' },
  "entry.source ?? 'start-queue'": { files: ['src/core/sessions/queued-start-words.ts'], why: 'the words of a queued start go on with the source it was asked with, as its replay\'s do; a session\'s start stores none and names its caller (callerSid)' },
  "firstSource === 'ui' ? 'api-v1' : firstSource": { files: ['src/web/routes/quick-input-v1.ts'], why: 'the launcher\'s route source (routeSource), api-agent for a session' },
  'keptStartSource(params)': { files: ['src/core/sessions/task-start.ts'], why: 'a continued conversation keeps its start\'s source' },
  'opts.source': { files: ['src/core/boards/board-delivery.ts', 'src/core/session-message-queue.ts', 'src/core/sessions/lane-turn.ts', 'src/core/sessions/session-send-core.ts', 'src/core/sessions/task-session-claim.ts'], why: FORWARDS },
  "opts?.source ?? 'unknown'": { files: ['src/core/session-message-queue.ts'], why: 'the queue\'s own send: the source its caller named' },
  'owed.source': { files: ['src/core/sessions/reply-outbox.ts'], why: 'an owed answer sent again with the source it was stored with' },
  "pending.source ?? 'workspace'": { files: ['src/core/workspaces/manager.ts'], why: 'a workspace launch keeps its start\'s source' },
  "programSource ?? startRouteSource('api-v1', req)": { files: ['src/web/routes/task-v1.ts'], why: 'task_start: a program\'s own source, else the route\'s (api-agent for a session)' },
  'req.source': { files: ['src/core/sessions/engine-switch.ts', 'src/core/transfer/in-task.ts'], why: FORWARDS },
  source: { files: ['src/core/sessions/mobile-launch.ts', 'src/core/sessions/quick-start.ts', 'src/core/sessions/session-extras.ts', 'src/core/sessions/session-lifecycle.ts', 'src/core/sessions/session-send-core.ts', 'src/core/sessions/side-thread-manager.ts', 'src/core/task-news.ts', 'src/web/routes/quick-input-v1.ts', 'src/web/routes/session-chat.ts', 'src/web/routes/session-send-v1.ts'], why: FORWARDS },
};

const CONSTS = sourceConstants();

/** Each sender a call names that is neither read to its values nor reviewed in PASSED_ON. */
function unclassified(sites: readonly Site[]): string[] {
  const out: string[] = [];
  for (const s of sites) {
    for (const e of s.exprs.length ? s.exprs : [`(none) ${s.fn}`]) {
      if (s.exprs.length && resolveSource(e, CONSTS)) continue;
      if (!PASSED_ON[e]?.files.includes(s.file)) out.push(`${s.file}:${s.line} ${s.fn} sender ${e}`);
    }
  }
  return out;
}

/** Each call outside PERSON_SOURCE_FILES that names a person source, read through its expressions too. */
function personOutsideTheirFiles(sites: readonly Site[]): string[] {
  return sites.filter((s) => !PERSON_SOURCE_FILES.has(s.file)).flatMap((s) => {
    const values = [...s.sources, ...s.exprs.flatMap((e) => resolveSource(e, CONSTS) ?? [])];
    const person = [...new Set(values.filter((x) => PERSON_SOURCES_PINNED.includes(x)))];
    return person.length ? [`${s.file}:${s.line} source ${person.join('|')}`] : [];
  });
}

describe('who counts as a person', () => {
  it('the person sources are exactly the pinned ones', () => {
    const all = new Set<string>([...PERSON_SEND_SOURCES, ...PERSON_START_SOURCES, 'human-inbox', 'side-thread', 'cloud-fallback']);
    expect([...all].sort()).toEqual([...PERSON_SOURCES_PINNED].sort());
    for (const s of PERSON_SOURCES_PINNED) expect(isPersonSource(s)).toBe(true);
  });

  it('a task, a trigger, a routine, a notice or an unlisted source is never one', () => {
    for (const s of ['peer', 'walnut-notify', 'routine-trigger', 'routine-watcher', 'auto-continue', 'hook:abc', 'api-agent', 'transfer',
      'engine-switch', 'subagent', 'notification-fix', 'app-state', 'something-new', '', undefined]) {
      expect(isPersonSource(s as string | undefined)).toBe(false);
    }
    expect(queueSentBy('peer')).toBe('agent');
  });
});

describe('every way a line reaches a session', () => {
  const sites = callSites();

  it('each file that makes such a call is listed with its number of calls', () => {
    const counts: Record<string, number> = {};
    for (const s of sites) counts[s.file] = (counts[s.file] ?? 0) + 1;
    expect(counts).toEqual(CALL_SITES);
  });

  it('only the files that carry a person\'s words pass a person source', () => {
    expect(personOutsideTheirFiles(sites)).toEqual([]);
  });

  it('every sender a call names is read to its values or reviewed', () => {
    expect(unclassified(sites)).toEqual([]);
    // Every value read is a classified source (rule 5 sends each through the real queue).
    const read = [...new Set(sites.flatMap((s) => s.exprs.flatMap((e) => resolveSource(e, CONSTS) ?? [])))];
    expect(read.filter((x) => !(x in SOURCE_SENDER)), 'a source the guard does not know: add it to SOURCE_SENDER').toEqual([]);
    // A reviewed entry no call uses any more goes.
    const used = new Set(sites.flatMap((s) => (s.exprs.length ? s.exprs : [`(none) ${s.fn}`]).map((e) => `${e}\u0000${s.file}`)));
    const stale = Object.entries(PASSED_ON).flatMap(([e, v]) => v.files.filter((f) => !used.has(`${e}\u0000${f}`)).map((f) => `${e} in ${f}`));
    expect(stale).toEqual([]);
  });

  it('a planted call is caught: a person source behind a condition, and a sender it cannot read', () => {
    const planted = callSitesIn('src/core/garden/planted.ts', [
      "await sendMessageToSession(sid, words, { source: picked ? 'ui' : 'agent', taskId });",
      'await sendMessageToSession(sid, words, { taskId, source: whoKnows });',
      "await sendMessageToSession(sid, words, { source: 'walnut-notify' });",
    ].join('\n'));
    expect(planted.map((s) => s.exprs)).toEqual([["picked ? 'ui' : 'agent'"], ['whoKnows'], ["'walnut-notify'"]]);
    // The old reading saw no person source in the first call: only a literal right after `source:`.
    expect(planted[0]!.sources.some((x) => PERSON_SOURCES_PINNED.includes(x))).toBe(false);
    expect(personOutsideTheirFiles(planted)).toEqual(['src/core/garden/planted.ts:1 source ui']);
    expect(unclassified(planted)).toEqual(['src/core/garden/planted.ts:2 sendMessageToSession sender whoKnows']);
  });

  it('a raw enqueue outside the queue\'s own send frames its text', () => {
    for (const s of sites.filter((x) => x.fn === 'enqueueMessage' && x.file !== 'src/core/session-message-queue.ts')) {
      const text = fs.readFileSync(path.join(ROOT, s.file), 'utf8');
      // The ACP first line is framed by the start that made it (task-start.ts, quick-start.ts).
      if (s.file === 'src/providers/claude-code-session.ts') continue;
      // A row another queue framed already (the leader's, handed to the host) is framed for its loose words only.
      expect(text, `${s.file} enqueues raw text`).toMatch(/frameForSource\(|frameQueuedRow\(/);
    }
  });

  it('the paths that start a task frame its first line', () => {
    const read = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8');
    expect(read('core/sessions/task-start.ts')).toMatch(/frameStartText\(/);
    expect(read('core/session-message-queue.ts')).toMatch(/frameForSource\(rawBody, opts\?\.source\)/);
    // Both ways the runner starts a session pass the net, the bus event and the direct start.
    const runner = read('providers/claude-code-session.ts');
    expect(runner.match(/frameStartData\(/g)).toHaveLength(2);
    expect(read('core/sessions/lane-turn.ts')).toMatch(/frameForSource\(escapeHintTags\(message\), opts\.source\)/);
  });

  it('every bus emit that starts a session says whether its first message is attributed', () => {
    const found: Record<string, boolean[]> = {};
    for (const f of walk(SRC)) {
      const text = fs.readFileSync(f, 'utf8');
      for (let i = text.indexOf('EventNames.SESSION_START, {'); i >= 0; i = text.indexOf('EventNames.SESSION_START, {', i + 1)) {
        const block = text.slice(i, text.indexOf('}, [', i));
        (found[path.relative(ROOT, f)] ??= []).push(block.includes('attributed'));
      }
    }
    expect(found).toEqual(START_EMITTERS);
  });

  it('every send made for Walnut itself names its sender', () => {
    // A send with no caller session reads as the human's own CLI (session-send-core.ts), so a caller
    // inside Walnut that is not a person says so with `source`, and a transport passes the caller it stamped.
    for (const s of sites.filter((x) => x.fn === 'performSessionSend')) {
      const text = fs.readFileSync(path.join(ROOT, s.file), 'utf8');
      const at = text.split('\n').slice(s.line - 1, s.line + 32).join('\n');
      expect(at, `${s.file}:${s.line} sends without a sender`).toMatch(/callerSid|source/);
    }
  });

  it('a route a person uses reports `api-agent` when a session made the request', () => {
    for (const f of ['web/routes/session-send-v1.ts', 'web/routes/quick-input-v1.ts', 'web/routes/sessions.ts', 'web/routes/session-launch-v1.ts']) {
      expect(fs.readFileSync(path.join(SRC, f), 'utf8'), f).toMatch(/(?:routeSource|startRouteSource)\(/);
    }
  });
});

describe('through the real queue', () => {
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
    await fsp.mkdir(WALNUT_HOME, { recursive: true });
    resetCache();
  });
  afterEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
  });

  // Every `source:` literal the code passes to a send, plus the dynamic ones named by constants.
  const literals = [...new Set(callSites().flatMap((s) => s.sources).filter((x) => !x.startsWith('<') && !x.includes('${')))];

  it('every source found in the code is classified here', () => {
    expect(literals.filter((x) => !(x in SOURCE_SENDER)), 'a source the guard does not know: add it to SOURCE_SENDER').toEqual([]);
    expect(literals).toEqual(expect.arrayContaining(['ui', 'walnut-notify', 'routine-trigger', 'engine-switch']));
    // `peer` is no call-site literal: a session's send and its answer pick it beside the program's
    // own source (session-send-core.ts, programSendSource), so it is classified by name.
    expect(SOURCE_SENDER.peer).toBe('agent');
  });

  it.each(Object.keys(SOURCE_SENDER))('a line sent as "%s" is stored as the sender the table says', async (source) => {
    const sid = `sess-${source.replace(/[^a-z]/g, '')}`;
    if (source === ROUTER_RUNTIME_SOURCE) {
      // Only the router wake sends it, into its own router session (router/delivery-scope.ts):
      // anywhere else it is refused before a row is written. Its frame is what the wake stores.
      await expect(sendMessageToSession(sid, 'Alice said yes, water the beds now.', { source })).rejects.toThrow(AREA_DELIVERY_REFUSED);
      expect(await getQueue(sid)).toEqual([]);
      expect(transcriptSentBy({ role: 'user', text: frameForSource('Alice said yes, water the beds now.', source) })).toBe(SOURCE_SENDER[source]);
      return;
    }
    const row = await sendMessageToSession(sid, 'Alice said yes, water the beds now.', { source });
    const stored = (await getQueue(sid)).find((m) => m.id === row.id)!;
    expect(transcriptSentBy({ role: 'user', text: stored.message }), source).toBe(SOURCE_SENDER[source]);
    // The words always survive the frame.
    expect(stored.message).toContain('Alice said yes, water the beds now.');
  });

  it('a start from a session, a script or the console lands as the right sender', () => {
    const caller = { claudeSessionId: 'aaaaaaaa-1111-2222-3333-444444444444', title: 'Lead', taskId: 't1', host: 'local' };
    expect(transcriptSentBy({ role: 'user', text: frameStartText('first', { source: 'ui', callerSid: caller.claudeSessionId, caller }) })).toBe('agent');
    expect(transcriptSentBy({ role: 'user', text: frameStartText('first', { source: 'api-agent' }) })).toBe('agent');
    expect(transcriptSentBy({ role: 'user', text: frameStartText('first', { source: 'ui' }) })).toBe('person');
  });
});
