/**
 * Fork a Personal AI conversation — "copy this chat's history into a new
 * conversation and keep talking there".
 *
 * A chat conversation is backed by a lane-bound Claude Code session, so the
 * fork is a SESSION fork underneath: a fresh conversation is created, a new
 * session id is minted and seeded with `forkedFromSessionId`, and the spawn
 * rides the CLI's native `--resume <src> --fork-session` (the same mechanism
 * task-session forks use in session-controls.ts). The fork is a new chat, so it
 * gets its own ask like every chat (lane-ask-link.ts); its lifecycle stays the
 * conversation's.
 *
 * The spawn is emitted HERE, at fork time, with an empty first message (the
 * same created-idle contract the lane-session endpoint uses): the forked id
 * does not exist in any CLI JSONL until `--fork-session` runs, so deferring
 * the spawn to the first send would cold-`--resume` an id the CLI has never
 * seen and die with "No conversation found".
 */

import { keepStoreWork } from '../../lib/kept-work.js';
import crypto from 'node:crypto';
import { bus, EventNames } from '../event-bus.js';
import { getSessionByLane, createSessionRecord } from '../session-tracker.js';
import { createConversation, listConversations } from '../conversations.js';
import { SessionControlError, assertMayCopy } from './session-controls.js';
import { cutFields } from '../../providers/untouched-fork.js';
import { COPY_MOVED_ON, copySourceFor } from './copy-source.js';
import { inheritedMode, namedModeFields } from './imported-mode.js';
import { log } from '../../logging/index.js';
import type { ConversationMeta } from '../types.js';

export interface LaneForkResult {
  conversation: ConversationMeta;
  sessionId: string;
}

export async function forkLaneConversation(
  agentId: string,
  conversationId: string,
): Promise<LaneForkResult> {
  // Lane key format is frozen (persisted on every lane SessionRecord) — the
  // canonical builder lives in the lane module; inlined here to keep this file
  // free of that module's heavyweight profile imports.
  const sourceLane = `chat:${agentId}:${conversationId}`;
  const source = await getSessionByLane(sourceLane);
  if (!source) {
    throw new SessionControlError('This conversation has no session yet — nothing to fork', 409);
  }
  if (!source.cwd) {
    throw new SessionControlError('Source session has no working directory — cannot fork', 400);
  }
  // Which id `--resume` targets. A lane with no delivered message has NO CLI
  // JSONL (the fork spawn is init-only — it writes nothing until its first
  // stdin turn), so resuming it dies with "No conversation found". The
  // CONVERSATION's messageCount is the honest signal for a chat no message
  // reached (touchLaneConversation feeds it on every real send); a chat that
  // went back into a copy nobody used yet has messages and a session with no
  // transcript. Either way the copy is made of what the session SHOWS: the
  // nearest session above it that holds a conversation, cut where its rewind
  // left it (copy-source.ts). A lane with nothing to copy is unforkable.
  let sourceTitle = source.title ?? 'Chat';
  let holdsNone = false;
  try {
    const convs = await listConversations(agentId);
    const meta = convs.find((c) => c.id === conversationId);
    if (meta) {
      sourceTitle = meta.isMain ? 'CEO' : meta.title;
      holdsNone = meta.messageCount === 0;
    }
  } catch {
    /* title/guard read failed — cosmetic; never block the fork on it */
  }
  const copyOf = await copySourceFor(source, { holdsNone });
  if ('no' in copyOf) {
    throw new SessionControlError(copyOf.no === 'moved_on' ? COPY_MOVED_ON : 'This conversation is empty — nothing to fork', 409);
  }
  const resumeFromId = copyOf.from;
  const cut = cutFields(copyOf.cut);
  // A copy the session runner would refuse is refused here, before a conversation, a task or a row
  // is made for it (copy-scope.ts): the session asked for, and the one whose conversation is copied.
  await assertMayCopy(source);
  if (copyOf.row && copyOf.row.claudeSessionId !== source.claudeSessionId) await assertMayCopy(copyOf.row);
  // Strip a previous fork decoration so titles don't compound without bound
  // ("Fork of Fork of Fork of …" — same rule task forks apply).
  const { forkTitleOf } = await import('../fork-base-title.js');
  const forkTitle = forkTitleOf(sourceTitle).slice(0, 60);

  // New conversation first (server sets it active), then bind the forked
  // session to ITS lane before the spawn — same seed-before-spawn contract as
  // getOrCreateLaneSession, so a concurrent send finds the record and queues.
  const conversation = await createConversation(agentId, forkTitle);
  const forkSessionId = crypto.randomUUID();
  const lane = `chat:${agentId}:${conversation.id}`;
  const { askTaskForLaneMint } = await import('./lane-ask-link.js');
  // A fork is the user's own "keep going in a copy", so it is an ask at once.
  const askTaskId = await askTaskForLaneMint(agentId, conversation.id, { create: true });

  // The copy runs in its source's mode (imported-mode.ts): it named none, so a chat set to Default
  // or Plan was copied into the launch mode.
  const mode = inheritedMode(source);
  await createSessionRecord(forkSessionId, askTaskId, '', source.cwd, {
    title: forkTitle,
    ...namedModeFields(mode),
    // The fork inherits the source's launch bundle verbatim: same persona, same
    // effort, re-applied from the record on every cold resume.
    ...(source.profile ? { profile: source.profile } : {}),
    ...(source.effort ? { effort: source.effort } : {}),
    ...(source.subagentModel ? { subagentModel: source.subagentModel } : {}),
    lane,
    forkedFromSessionId: resumeFromId,
    ...cut,
    initialProcessStatus: 'idle',
    initialStatusReason: 'awaiting_spawn',
  });

  bus.emit(EventNames.SESSION_START, {
    taskId: askTaskId,
    // Created idle — the user's next message rides session:send like any lane.
    message: '',
    cwd: source.cwd,
    title: forkTitle,
    ...(mode ? { mode } : {}),
    ...(source.profile ? { profile: source.profile } : {}),
    ...(source.effort ? { effort: source.effort } : {}),
    ...(source.subagentModel ? { subagentModel: source.subagentModel } : {}),
    // Fork must resume on the parent's exact --model arg (see session-controls:
    // the CLI does not inherit a model across --fork-session).
    ...(source.cliModel ? { model: source.cliModel } : {}),
    lane,
    preassignedSessionId: forkSessionId,
    forkedFromSessionId: resumeFromId,
    ...(cut.rewoundAtMessageUuid ? { resumeSessionAtMessageUuid: cut.rewoundAtMessageUuid } : {}),
    ...(cut.rewoundAtRowId ? { rewoundAtRowId: cut.rewoundAtRowId } : {}),
  }, ['session-runner'], { source: 'lane-fork' });
  void keepStoreWork(import('./user-asks.js').then((m) => m.carryUserWords(source.taskId, askTaskId)));

  log.session.info('lane fork: conversation forked', {
    agentId, conversationId, newConversationId: conversation.id,
    sourceSessionId: source.claudeSessionId, resumeFromId, forkSessionId,
  });

  return { conversation, sessionId: forkSessionId };
}
