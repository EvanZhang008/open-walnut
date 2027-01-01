/**
 * Personal AI lanes — "one chat conversation ⇄ one long-lived Claude Code session".
 *
 * Lanes are the ONLY chat engine: the old in-process agent loop is gone
 * (62e54ed4 removed its callers, 0e5672fd deleted the module). A Personal AI
 * chat turn is delivered into a `claude` CLI session that the
 * daemon owns. That session is bound to the conversation by its `lane` field
 * (`chat:<agentId>:<conversationId>`), which is what makes it durable: the lane is
 * persisted on the SessionRecord, so it survives the CLI being reaped, the web
 * server restarting, and the daemon restarting. Lane records are also exempt from
 * host capacity and hidden from the default session lists (session-tracker.ts).
 *
 * The lifecycle here is deliberately thin — TWO states, no reaping of our own:
 *
 *   - no record for the lane → mint an id, seed the record, spawn with the user's
 *     message as the first turn.
 *   - record exists → return its id. Reviving a dead CLI is NOT our job: the
 *     normal send path (`sendMessageToSession` → session-runner `processNext`)
 *     already cold-`--resume`s a reaped process and re-applies the profile from
 *     the record (`resolveResumeArgs`). Re-implementing that here would be a
 *     second, divergent revival path.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME, validateAgentId } from '../../constants.js';
import { bus, EventNames } from '../event-bus.js';
import { getConfig } from '../config-manager.js';
import { getSessionByLane, createSessionRecord } from '../session-tracker.js';
// One source of truth for the seed's header: the store renders the block, this
// module splices it into the spawn prompt and has to find it again on a repair.
import { CONVERSATION_SEED_HEADER, clipRenderedSeed } from '../chat-history.js';
import { GLOBAL_MEMORY_HEADING, TASK_ROUTING_OPENING, personaBuiltBesideSessionContext, personaLeftRoutingOut, personalAiPersona, consoleAgentPersona, mergeProfiles, personalAiMcpProfile } from './profiles.js';
import { acpPersonaProfile, promptRollback } from './prompt-blocks.js';

const LANE_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
import { buildCompactSessionSkillsPrompt, buildSessionSkillsPrompt } from '../skill-loader.js';
import type { SessionEngine, SessionProfile, SessionRecord, Task } from '../types.js';
import { engineCaps, isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { resolveDefaultEngine } from '../agents/default-engine.js';
import { buildAskProfilePrefix } from './ask-profile-prefix.js';
import { log } from '../../logging/index.js';
import { execHostOf } from './session-row-owner.js';
import { livesInDataFolder } from './folder-record.js';
import { armWait, keepStoreWork, storeWork } from '../../lib/kept-work.js';

/** The lane key a Personal AI conversation's session is bound to. */
export function personalAiLaneKey(agentId: string, conversationId: string): string {
  return `chat:${encodeURIComponent(validateAgentId(agentId))}:${conversationId}`;
}

/**
 * Inverse of `personalAiLaneKey` — recover the (agentId, conversationId) a lane-bound
 * session belongs to. Returns null for anything that is not a Personal AI chat lane
 * (a future lane namespace, a hand-edited record, an empty string).
 *
 * The agent component is URI-encoded so namespaced Plugin agent ids remain one
 * lane segment. The conversation id is everything after the first separator.
 */
export function parseLaneKey(lane: string | undefined | null): { agentId: string; conversationId: string } | null {
  if (!lane || !lane.startsWith('chat:')) return null;
  const rest = lane.slice('chat:'.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  const conversationId = rest.slice(sep + 1);
  if (!conversationId) return null;
  try {
    return { agentId: validateAgentId(decodeURIComponent(rest.slice(0, sep))), conversationId };
  } catch {
    return null;
  }
}

/**
 * Retire the session bound to this conversation's lane — the "clear conversation"
 * half of the lane lifecycle.
 *
 * Clearing chat history only empties WALNUT's store; the CLI on the other side
 * still holds the whole transcript in its own JSONL and would keep answering from
 * it, so a user who cleared for privacy reasons did not actually forget anything.
 * Two effects, in this order:
 *
 *   1. stop the live CLI (canonical `terminateSession`, force — a lane owning
 *      crons must not 409 a clear), then
 *   2. archive the record, which is what makes the NEXT resolve mint a fresh
 *      session (`getSessionByLane` excludes archived rows).
 *
 * Stop-before-archive is the order that leaves a consistent record: terminate
 * writes process_status='stopped', so the row ends up archived AND terminal —
 * the shape every reaper/list already expects. (The write goes through
 * `updateSessionRecord`, not `patchSession`, deliberately: patchSession's
 * "stop it before archiving" 400 is a guard for a HUMAN archiving a live
 * session, and it would turn a failed terminate into a failed clear.)
 *
 * Neither step may block the clear — a dead CLI, an already-reaped record, or a
 * daemon that is simply gone are all normal — so every failure is warned and
 * swallowed. Worst case the archive still lands and the orphan CLI is reaped by
 * the idle timer.
 *
 * Returns the session id it retired, or null when the lane had no session.
 */
export async function archiveLaneForConversation(
  agentId: string,
  conversationId: string,
  reason: string = 'chat_cleared',
): Promise<string | null> {
  const lane = personalAiLaneKey(agentId, conversationId);
  let sessionId: string | null = null;
  try {
    const record = await getSessionByLane(lane);
    if (!record) return null;
    sessionId = record.claudeSessionId;

    try {
      const { terminateSession } = await import('./session-lifecycle.js');
      await terminateSession(sessionId, { force: true, by: 'walnut', why: 'chat_cleared' });
    } catch (err) {
      log.session.warn('Personal AI lane: stopping the CLI failed; archiving anyway', {
        lane, sessionId, error: err instanceof Error ? err.message : String(err),
      });
    }

    const { updateSessionRecord } = await import('../session-tracker.js');
    await updateSessionRecord(sessionId, {
      archived: true,
      archive_reason: reason,
    });
    log.session.info('Personal AI lane: archived', { lane, sessionId, reason });
    return sessionId;
  } catch (err) {
    log.session.warn('Personal AI lane: archive failed', {
      lane, sessionId, reason, error: err instanceof Error ? err.message : String(err),
    });
    return sessionId;
  }
}

/**
 * Stop the turn currently running in this conversation's lane — the lane half of
 * the Personal AI's "stop" button.
 *
 * Aborting the in-process AbortController is meaningless on the lane engine: the
 * work is happening in a `claude` CLI the daemon owns, so without this a stop was
 * a silent no-op — the CLI kept working and kept spending tokens. Reuses the SAME
 * canonical path the session composer's stop button uses — bus SESSION_INTERRUPT
 * → the runner's handler, which routes CLI / SDK / ACP and settles the in-flight
 * batch. Deliberately NOT a kill: no signal is ever sent from here.
 *
 * Only fires for a session the record says is live ('running'/'idle'); a stopped
 * or archived lane has nothing to interrupt. Never throws — a stop that fails to
 * reach a dead CLI must not turn into an error for the user.
 *
 * Returns the session id it interrupted, or null when there was nothing to stop.
 */
export async function interruptLaneForConversation(
  agentId: string,
  conversationId: string,
  stoppedBy: 'person' | 'stand-in' | 'agent',
): Promise<string | null> {
  const lane = personalAiLaneKey(agentId, conversationId);
  try {
    const record = await getSessionByLane(lane);
    if (!record) return null;
    if (record.process_status !== 'running' && record.process_status !== 'idle') return null;
    bus.emit(
      EventNames.SESSION_INTERRUPT,
      { sessionId: record.claudeSessionId, stoppedBy },
      ['session-runner'],
      { source: 'personal-ai-lane' },
    );
    log.session.info('Personal AI lane: interrupt requested', {
      lane, sessionId: record.claudeSessionId, processStatus: record.process_status,
    });
    return record.claudeSessionId;
  } catch (err) {
    log.session.warn('Personal AI lane: interrupt failed', {
      lane, error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export interface LaneSession {
  /** The `claude` session id backing this conversation. */
  sessionId: string;
  /**
   * True when this call SPAWNED the session and the caller's `firstMessage` was
   * consumed as the spawn's first turn. The caller MUST NOT then send it again —
   * that would deliver the same message twice.
   *
   * Why the message rides the spawn instead of an init-only spawn + a send:
   * `SESSION_START` is fire-and-forget, so a send issued immediately after it
   * races the spawn. Losing that race lands in `processNext`'s "no live session"
   * branch, which cold-`--resume`s an id the CLI has never seen — two CLI
   * processes claiming one session id. Passing the message as the first turn
   * removes the window entirely.
   */
  created: boolean;
  /** Coding-agent engine backing this lane ('claude' default). */
  engine: SessionEngine;
}

/**
 * One in-flight create per lane. Two chat sends for the same conversation can
 * arrive before the first record write lands (the per-agent turn queue serializes
 * turns, but cron/heartbeat/REST producers do not share that queue), and each
 * would otherwise mint its own session — permanently splitting the conversation
 * across two CLIs.
 */
const inFlight = new Map<string, Promise<LaneSession>>();

/**
 * What a caller that JOINED an in-flight resolve gets. Only the caller that
 * started it had its `firstMessage` ride the spawn, so a joiner always sends its
 * own message: `created: true` here would tell it the message was delivered when
 * it never was (a phone's message-less mint and its first send racing, or a cron
 * turn and a chat turn, lost the second message).
 */
function asJoiner(lane: LaneSession): LaneSession {
  return lane.created ? { ...lane, created: false } : lane;
}

/**
 * Resolve (or create) the session bound to this conversation's lane.
 *
 * `firstMessage` is only used when a session has to be created; pass the user's
 * message so the spawn's first turn IS that message, then honor `created` in the
 * result and skip your own send.
 */
export function getOrCreateLaneSession(
  agentId: string,
  conversationId: string,
  opts?: { firstMessage?: string; engine?: SessionEngine },
): Promise<LaneSession> {
  const lane = personalAiLaneKey(agentId, conversationId);
  const pending = inFlight.get(lane);
  if (pending) return pending.then(asJoiner);
  const promise = resolveLane(lane, agentId, conversationId, opts?.firstMessage ?? '', opts?.engine)
    .finally(() => { inFlight.delete(lane); });
  inFlight.set(lane, promise);
  return promise;
}

/**
 * Turn a WHOLE conversation into a task: create the task and link the
 * conversation's lane session to it (session_id slot + session_ids history +
 * the record's taskId back-pointer).
 *
 * The conversation is NOT moved, archived, or re-homed — the lane session keeps
 * its `lane` binding, so the chat surface stays exactly where it was and the
 * task's session circle simply routes back to it. That dual identity is the
 * point: one transcript, visible from both the Main Chat and the task.
 *
 * Uses linkSession (the primary `session_id` slot, same as quick-start), NOT
 * addSessionToHistory: the lane IS this task's working session, not a
 * spectator. Deleting the task later therefore requires stopping/clearing the
 * slot (force delete) — same contract as every other session-holding task.
 */
export async function promoteLaneConversationToTask(
  agentId: string,
  conversationId: string,
  input: { title?: string; project?: string },
): Promise<{ task: import('../types.js').Task; sessionId: string }> {
  const lane = personalAiLaneKey(agentId, conversationId);
  // Let a mid-flight resolve settle so we link the record it created.
  const pending = inFlight.get(lane);
  if (pending) await pending.catch(() => {});
  const record = await getSessionByLane(lane);
  if (!record) {
    const { SessionControlError } = await import('./session-controls.js');
    throw new SessionControlError('This conversation has no session yet — send a message first', 409);
  }

  // Title: caller's choice → conversation auto-title → generic.
  let title = input.title?.trim() ?? '';
  if (!title) {
    const { listConversations } = await import('../conversations.js');
    const meta = (await listConversations(agentId)).find((c) => c.id === conversationId);
    title = meta?.title?.trim() || 'Chat conversation';
  }

  // One session per task (one-session-per-task.ts): a chat already filed as an
  // ask IS its task, so promoting it moves that task onto the board as asked
  // instead of linking the same session to a second task.
  const { addTask, getTask, linkSession, togglePin, updateTask } = await import('../task-manager.js');
  const ask = record.taskId ? await getTask(record.taskId).catch(() => undefined) : undefined;
  if (ask) {
    if (!ask.pinned) await togglePin(ask.id);
    const { task: moved } = await updateTask(ask.id, {
      title,
      ...(input.project !== undefined ? { project: input.project } : {}),
    }, { source: 'lane-promote' });
    log.session.info('Personal AI lane: ask promoted in place', {
      lane, sessionId: record.claudeSessionId, taskId: moved.id, project: moved.project || '',
    });
    return { task: moved, sessionId: record.claudeSessionId };
  }
  const { task } = await addTask({
    title,
    ...(input.project !== undefined ? { project: input.project } : {}),
    // Promoting a conversation is a deliberate "track this" act, so the task
    // joins the board (Satellite = pinned, no stored tier).
    pinned: true,
  });
  const { task: linked } = await linkSession(task.id, record.claudeSessionId);
  // Back-pointer on the record: task surfaces resolve session→task through it
  // (handleSessionClick, reconciler phase sync).
  const { linkSessionToTask } = await import('../session-tracker.js');
  await linkSessionToTask(record.claudeSessionId, task.id);

  log.session.info('Personal AI lane: conversation promoted to task', {
    lane, sessionId: record.claudeSessionId, taskId: task.id, project: linked.project || '',
  });
  return { task: linked, sessionId: record.claudeSessionId };
}

/**
 * Header marking the Walnut-injected standing-memory block inside the lane's
 * system prompt. The inspector splits on it for display.
 */
export const LANE_MEMORY_HEADER = '## Standing memory (injected by Walnut)';

/**
 * Fold Walnut's persistent memory into ONE engine-neutral prompt block.
 *
 * Deliberately NOT delivered via any engine's context-file convention
 * (CLAUDE.md @imports, AGENTS.md discovery, …): those are per-engine file
 * formats that can change name or shape under us. The memory lives in Walnut's
 * own files and Walnut itself injects the content into the profile's system
 * prompt — identical for claude, codex, or any future lane engine. Edits to the
 * files land on the next cold resume (same cadence as persona drift repair).
 *
 * Never throws — a missing file contributes nothing.
 */
export async function buildLaneMemoryContext(homeDir: string = WALNUT_HOME, opts?: { omitUser?: boolean; elsewhere?: boolean }): Promise<string> {
  const readOr = async (rel: string): Promise<string> => {
    try { return (await fs.readFile(path.join(homeDir, rel), 'utf-8')).trim(); } catch { return ''; }
  };
  const [memoryMd, userMd] = await Promise.all([
    readOr('memory/MEMORY.md'),
    opts?.omitUser ? '' : readOr('memory/USER.md'),
  ]);
  return laneMemoryContextOf(memoryMd, userMd, { elsewhere: opts?.elsewhere });
}

/**
 * The standing memory block for these two documents (buildLaneMemoryContext's text). `elsewhere`: the
 * session runs on another host than Walnut's data folder, so no file it could read there is named.
 */
export function laneMemoryContextOf(memoryMd: string, userMd: string, opts: { elsewhere?: boolean } = {}): string {
  const intro = opts.elsewhere
    ? 'Walnut injects this at session start. You run on another machine than the one that holds Walnut\'s data folder, so these documents are not files here: read them with memory_read and change them with memory_write.'
    : 'Walnut injects this at session start — standing context, the same role the old per-turn memory sections played. The live files under your working directory are the source of truth; your edits to them are picked up on the next session start.';
  const daily = opts.elsewhere ? 'For "what happened / what did I do", read the tasks and their conversations with search, task_list and task_history.'
    : 'Daily activity logs live in memory/daily/<date>.md — Read recent ones on demand when the user asks "what happened / what did I do".';
  const user = userMd ? `### User profile (memory/USER.md)\n\n${userMd}` : '';
  const memory = memoryMd ? `${GLOBAL_MEMORY_HEADING}\n\n${memoryMd}` : '';
  // The rollback switch keeps the order from before the caps.
  if (promptRollback()) return [LANE_MEMORY_HEADER, intro, memory, user, daily].filter(Boolean).join('\n\n');
  // MEMORY.md last: it is the one part a cap cuts (prompt-blocks.ts standing-memory), so what moves
  // to the memory folder is its later sections, never the user's profile or these lines.
  return [LANE_MEMORY_HEADER, intro, daily, user, memory].filter(Boolean).join('\n\n');
}

/** Exact markers of retired lane-managed CLAUDE.md files (memory used to ride @imports). */
// Keep cleanup compatible without retaining the retired product name in source.
const MANAGED_LANE_CONTEXT_MARKERS = [
  '<!-- walnut:personal-ai-lane-context v1 -->',
  `<!-- walnut:${String.fromCharCode(98, 117, 116, 108, 101, 114)}-lane-context v1 -->`,
];

/**
 * Remove the previously-managed {cwd}/CLAUDE.md. Memory now rides the profile
 * injection above; leaving the old file would double-feed claude-engine lanes.
 * Marker-guarded — a user-authored CLAUDE.md is never touched. Never throws.
 */
export async function cleanupLaneClaudeMd(homeDir: string = WALNUT_HOME): Promise<void> {
  const file = path.join(homeDir, 'CLAUDE.md');
  try {
    const current = await fs.readFile(file, 'utf-8').catch(() => null);
    if (current === null || !MANAGED_LANE_CONTEXT_MARKERS.some((marker) => current.includes(marker))) return;
    await fs.rm(file, { force: true });
    log.session.info('Personal AI lane: retired managed CLAUDE.md removed (memory now injected via profile)', { file });
  } catch (err) {
    log.session.warn('Personal AI lane: removing retired CLAUDE.md failed', {
      file, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Hard ceiling the provider enforces on a spawn's system prompt
 * (claude-code-session.ts `MAX_PROFILE_PROMPT_BYTES`): the prompt rides the
 * spawn argv, so an oversized one does NOT degrade — `send()` throws and the
 * mint fails, which would take the whole chat down. Mirrored rather than
 * imported because it is a local const over there; the ratchet is a test that
 * mints on a whale conversation and asserts the prompt stays under it.
 */
const MAX_LANE_PROMPT_BYTES = 65536;

/** Argv headroom held back for the join, the header and future persona growth. */
const LANE_SEED_RESERVE_BYTES = 4096;

/** Below this there is no room for a useful recap; seeding is skipped and said. */
const LANE_SEED_MIN_BYTES = 2048;

/** The persona/skills/memory bundle + effort a claude-engine lane spawns with.
 *  Exported for quick-start's `walnutAgent` launches ("Ask Walnut" draft tab):
 *  those are ordinary task sessions that spawn with this same profile, so the
 *  persona/memory/skills bundle has exactly one builder.
 *
 *  `opts.conversationId` additionally appends the CONVERSATION SEED — the prior
 *  content of that conversation — and is passed ONLY by the mint. Two reasons it
 *  must not be passed anywhere else: the seed is a one-shot snapshot (the record
 *  keeps it verbatim, and a cold `--resume` deliberately re-emits the spawn-time
 *  prompt byte-for-byte to hold the cache prefix), and the drift-repair path
 *  compares persona halves, so a repair that rebuilt a GROWN seed would rewrite
 *  the record on every single turn. See splitLanePrompt. */
export async function buildLaneProfile(
  config: Awaited<ReturnType<typeof getConfig>>,
  agentId: string,
  opts?: {
    conversationId?: string;
    /**
     * The persona as the Mac rendered it (the `personas` copy, kinds/personas.ts):
     * its prompt already holds the Mac's memory and skills index, so neither is
     * built here, and its effort wins over this box's config. The companion's
     * chat lane passes it (cloud-chat-lane.ts).
     */
    persona?: { systemPrompt: string; systemPromptMode: 'append' | 'replace'; effort?: string };
    /**
     * Without a persona: the skills index and the standing memory as the caller read
     * them, and where the conversation seed is read. The companion's chat lane passes
     * the Mac's copies (stage 4d), not the files git sync wrote on the box.
     */
    skillsIndex?: string;
    memoryContext?: string;
    seedSource?: import('../chat-history.js').SeedSource;
    /**
     * A task session on the native engine: its Walnut session context rides beside the persona
     * and carries USER.md (user-profile-context.ts, versioned so a running session hears an
     * edit), where work lives, the charter and the routing rules, so the persona leaves them out
     * rather than carry a second copy frozen at spawn.
     */
    userInSessionContext?: boolean;
    /**
     * That session context carries the routing rules too (Main's and a lead's role does, an ask's
     * does not), so the persona leaves them out as well. Positive evidence only (contextHoldsRouting).
     */
    routingInSessionContext?: boolean;
    /**
     * Every block whole, nothing moved to a memory folder: for a prompt read where the Mac's
     * folder cannot be (the companion, the personas copy a host replica starts an ask from
     * while the Mac is away). Also on the companion itself.
     */
    uncapped?: boolean;
    /**
     * The engine reads the persona on its first message (ACP). Only the rollback switch reads it
     * (the short skills index it had then); otherwise every engine gets the one-line index.
     */
    compactSkills?: boolean;
  },
): Promise<{
  profile: import('../types.js').SessionProfile;
  effort: import('../types.js').SessionEffort;
  /** Present only when a conversation seed was requested AND rendered. */
  seed?: import('../chat-history.js').ConversationSeed;
}> {
  // Walnut's own skills (workspace / ~/.open-walnut/skills / shipped) — no CLI
  // engine ever discovers these, so the lane prompt carries the index itself.
  // ~/.claude/skills is excluded (Claude Code loads it natively). Failure is
  // non-fatal: a lane without the index still answers.
  const persona = opts?.persona;
  const skillsIndex = persona ? '' : opts?.skillsIndex
    ?? await (opts?.compactSkills && promptRollback() ? buildCompactSessionSkillsPrompt() : buildSessionSkillsPrompt()).catch(() => '');
  // Standing memory — Walnut-owned injection, engine-neutral (see
  // buildLaneMemoryContext). Rides the SAME profile as the persona.
  const memoryContext = persona ? '' : opts?.memoryContext
    ?? await buildLaneMemoryContext(WALNUT_HOME, { omitUser: opts?.userInSessionContext }).catch(() => '');
  // general = the Personal AI persona; any other agent gets ITS persona plus the
  // same two work modes — one engine, one consistent chat feel, per-agent
  // identity. Any REGISTRY agent, not only a console one: the console flag
  // decides which agents the chat pickers OFFER (getConsoleAgents), not whose
  // persona can be built — a dispatcher-launched run (subagent-runner) names a
  // background agent by design and its persona builds exactly the same way.
  let profile;
  const withSessionContext = !!opts?.userInSessionContext;
  const routingInContext = withSessionContext && !!opts?.routingInSessionContext;
  const { isFollower } = await import('../server-role.js');
  const uncapped = !!opts?.uncapped || isFollower();
  if (persona) {
    profile = mergeProfiles({ systemPrompt: persona.systemPrompt, systemPromptMode: persona.systemPromptMode }, personalAiMcpProfile())!;
  } else {
    let built;
    if (agentId === 'general') {
      built = personalAiPersona(config.user?.name ?? 'the user', skillsIndex, memoryContext, { withSessionContext, routingInContext, uncapped });
    } else {
      const { getAgent } = await import('../agent-registry.js');
      const agentDef = await getAgent(agentId);
      if (!agentDef) throw new Error(`Agent '${agentId}' not found`);
      const { loadContextSources } = await import('../context-sources.js');
      const contextBlock = await loadContextSources(agentDef, {}).catch(() => '');
      built = consoleAgentPersona(agentDef, skillsIndex, contextBlock, { withSessionContext, routingInContext, uncapped });
    }
    // What a cap moved (the skills index, the standing memory) is the same for every session:
    // the shared memory folder, which every node's agent_memory_read falls back to.
    const { writeOverflows } = await import('./memory-folder.js');
    await writeOverflows(null, 'persona', built.overflows);
    profile = mergeProfiles({ systemPrompt: built.systemPrompt, systemPromptMode: 'append' }, personalAiMcpProfile())!;
  }
  // Chat latency matters more than reasoning depth here. Without an explicit
  // effort the CLI inherits the user's global settings.json effortLevel (often
  // xhigh, tuned for coding sessions) — measured 100s+ for "what tasks do I have
  // today". Config `agent.session_effort` still wins when the user set one.
  const personaEffort = persona?.effort && LANE_EFFORTS.has(persona.effort) ? persona.effort as import('../types.js').SessionEffort : undefined;
  const effort = personaEffort ?? config.agent?.session_effort ?? 'medium';
  if (!opts?.conversationId) return { profile, effort };

  // ── Conversation seed (mint only) ──
  // The invariant this serves: an engine that answers a turn must be given the
  // conversation's whole prior content, or it denies things the user can see on
  // screen. Delivered HERE rather than as a first user turn: a turn burns a turn,
  // the model often answers it, and the mints that carry no message at all (the
  // read-driven `ensure: true` one the phone's model pill triggers on mount)
  // would produce a visible orphan turn.
  const base = profile.systemPrompt ?? '';
  const headroom = MAX_LANE_PROMPT_BYTES - Buffer.byteLength(base, 'utf-8') - LANE_SEED_RESERVE_BYTES;
  if (headroom < LANE_SEED_MIN_BYTES) {
    log.session.warn('Personal AI lane: no argv headroom for the conversation seed — the lane starts without prior turns', {
      agentId, conversationId: opts.conversationId,
      personaBytes: Buffer.byteLength(base, 'utf-8'), headroom,
    });
    return { profile, effort };
  }
  const { buildConversationSeed } = await import('../chat-history.js');
  const seed = await buildConversationSeed(agentId, opts.conversationId, { maxBytes: headroom, ...(opts.seedSource ? { source: opts.seedSource } : {}) })
    .catch((err) => {
      // A lane without prior turns still answers; a lane that failed to mint
      // does not. Never let the seed fail the spawn.
      log.session.warn('Personal AI lane: building the conversation seed failed', {
        agentId, conversationId: opts.conversationId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    });
  if (!seed || !seed.text) return { profile, effort, ...(seed ? { seed } : {}) };
  return {
    profile: { ...profile, systemPrompt: `${base}\n\n${seed.text}` },
    effort,
    seed,
  };
}

/**
 * Split a lane system prompt into its persona half and its frozen conversation
 * seed.
 *
 * The seed is a mint-time snapshot that must stay byte-stable for the life of
 * the lane (a cold `--resume` re-emits the spawn prompt verbatim so the cache
 * prefix holds). The persona half, in contrast, is refreshed whenever skills /
 * memory / the persona itself change. Comparing and rewriting only the persona
 * half is what keeps the drift repair from firing on every turn just because the
 * conversation grew — which would be a sqlite write per lane send AND a record
 * whose stored prompt grows without bound.
 */
export function splitLanePrompt(prompt: string): { persona: string; seed: string } {
  // LAST occurrence, not the first: the seed is appended, so the real boundary is
  // always the last one. The persona half can legitimately contain the header
  // string (standing memory quoting it, a skill describing this mechanism), and
  // splitting there would classify the whole persona as "seed" — after which the
  // persona half never changes, the drift repair silently stops repairing, and a
  // lane keeps a stale persona for its entire life. The same reasoning is why the
  // rendered seed neutralizes the marker inside quoted turns (chat-history
  // neutralizeSeedMarkers): the boundary must be the one WE wrote.
  const at = prompt.lastIndexOf(CONVERSATION_SEED_HEADER);
  if (at < 0) return { persona: prompt.trimEnd(), seed: '' };
  return { persona: prompt.slice(0, at).trimEnd(), seed: prompt.slice(at) };
}

/**
 * The prompt a drift repair writes: the FRESH persona plus the lane's FROZEN
 * seed, clamped to the provider's ceiling.
 *
 * Why the clamp is not optional. The mint clamps (headroom check above), but the
 * repair used to concatenate blind, and the persona is the half that grows —
 * standing memory grows every week, a skill gets added. A lane that minted at
 * 60,729 B with a 6 KB memory growth wrote a 66,729 B record: 1,193 B over the
 * ceiling. Nothing notices at write time; the next COLD RESUME throws in the
 * provider (claude-code-session MAX_PROFILE_PROMPT_BYTES) and the lane is bricked
 * — the exact "the chat is dead" outcome this whole change exists to prevent,
 * arrived at from the fix side.
 *
 * Degradation ladder, worst case last: keep the whole seed → shrink the seed from
 * its oldest end (clipRenderedSeed, which keeps the notice) → drop the seed
 * entirely. Dropping is survivable precisely because the record's seed only
 * matters on a cold resume, and a resumed CLI restores its own transcript: the
 * cost is a lost cache prefix, not lost memory.
 */
export function buildRepairedLanePrompt(
  freshPersona: string,
  frozenSeed: string,
): { prompt: string; seed: 'none' | 'whole' | 'clipped' | 'dropped' } {
  const personaBytes = Buffer.byteLength(freshPersona, 'utf-8');
  // Nothing to preserve: a lane minted before the seed existed, or one whose mint
  // had no argv headroom. Its catch-up rides the message channel instead.
  if (!frozenSeed) return { prompt: freshPersona, seed: 'none' };
  const whole = `${freshPersona}\n\n${frozenSeed}`;
  if (Buffer.byteLength(whole, 'utf-8') <= MAX_LANE_PROMPT_BYTES) return { prompt: whole, seed: 'whole' };
  // Same reserve as the mint, so a repaired record is never closer to the
  // ceiling than a freshly minted one.
  const room = MAX_LANE_PROMPT_BYTES - personaBytes - LANE_SEED_RESERVE_BYTES - 2;
  if (room < LANE_SEED_MIN_BYTES) return { prompt: freshPersona, seed: 'dropped' };
  return { prompt: `${freshPersona}\n\n${clipRenderedSeed(frozenSeed, room)}`, seed: 'clipped' };
}

/**
 * Whether a session runs with Walnut's session context, so its persona leaves out what that
 * context holds (USER.md, where work lives, the charter, the routing rules). Positive evidence only
 * (2026-11-12 review: an adopted AI search session has no stored spawn prompt, and reading that as
 * yes rebuilt its persona without any of them): the stored spawn prompt carries Walnut's mark, or,
 * with none stored yet, the persona the mint stamped on the record was built beside that context
 * (profiles.ts personaBuiltBesideSessionContext), so the repair keeps the mint's own decision.
 */
export function hasWalnutContext(
  record: { appliedAppendSystemPrompt?: string | null; profile?: { systemPrompt?: string } | null },
  mark: string,
): boolean {
  const applied = record.appliedAppendSystemPrompt;
  if (typeof applied === 'string') return applied.includes(mark);
  return personaBuiltBesideSessionContext(record.profile?.systemPrompt);
}

/**
 * Whether that session context carries the routing rules, so the persona may leave them out too
 * (2026-11-12 review: an ask minted before the caps holds them in its persona only, and a repair
 * that dropped them there left a cold resume with them in neither half). Positive evidence, like
 * hasWalnutContext: the stored spawn prompt holds them, or, with none stored yet, the persona the
 * mint stamped left them out.
 */
export function contextHoldsRouting(
  record: { appliedAppendSystemPrompt?: string | null; profile?: { systemPrompt?: string } | null },
): boolean {
  const applied = record.appliedAppendSystemPrompt;
  if (typeof applied === 'string') return applied.includes(TASK_ROUTING_OPENING);
  return personaLeftRoutingOut(record.profile?.systemPrompt);
}

/**
 * The Walnut agent's profile for a session of `task` on `host` (undefined: this machine): the persona
 * with its standing memory and skills index, and Walnut's MCP mount. On another host the persona names
 * no file of the data folder, and the mount is that host's own `walnut mcp-server`: this machine's
 * program does not exist there.
 */
async function agentProfileOn(
  task: Pick<Task, 'agent_id'>, host: string | undefined,
  beside: { userInSessionContext: boolean; routingInSessionContext: boolean },
  servesMcp: () => Promise<boolean>,
): Promise<SessionProfile> {
  const config = await getConfig();
  const agentId = task.agent_id || 'general';
  if (!host) return (await buildLaneProfile(config, agentId, beside)).profile;
  const [{ buildSessionSkillsPromptElsewhere }, { hostWalnutMcpServer }] = await Promise.all([import('../skill-loader.js'), import('./walnut-mcp-mount.js')]);
  const { profile } = await buildLaneProfile(config, agentId, {
    ...beside,
    skillsIndex: await buildSessionSkillsPromptElsewhere().catch(() => ''),
    memoryContext: await buildLaneMemoryContext(WALNUT_HOME, { omitUser: beside.userInSessionContext, elsewhere: true }).catch(() => ''),
  });
  const { mcpServers: _here, ...rest } = profile;
  return await servesMcp() ? { ...rest, mcpServers: { walnut: hostWalnutMcpServer() } } : rest;
}

/** Whether `host`'s Walnut server serves `walnut mcp-server`; undefined while it is not linked. */
async function hostServesWalnutMcp(host: string): Promise<boolean | undefined> {
  const [{ getConnectedDaemonConnection }, { WALNUT_MCP_CAPABILITY }] = await Promise.all([
    import('../../providers/daemon-connection.js'), import('./walnut-mcp-mount.js'),
  ]);
  return getConnectedDaemonConnection(host)?.hasCapability(WALNUT_MCP_CAPABILITY);
}

/**
 * The profile a start of `task` spawns with when the task is Main or an ask, else undefined. A move to
 * another host, an engine switch and a fresh start all make a new session through startSessionForTask,
 * which gave it none: the session kept the task and its conversation and lost who it is (2026-12-30,
 * read in the code before Main's first move; 2027-01-01 for the ACP engines). Never fails the start.
 * The same for every engine: an ACP session keeps the prompt half (prompt-blocks.ts acpPersonaProfile).
 */
export async function agentProfileForStart(task: Pick<Task, 'id' | 'org_role' | 'walnut_agent' | 'agent_id'>, host: string | undefined): Promise<SessionProfile | undefined> {
  if (!livesInDataFolder(task)) return undefined;
  try {
    return await agentProfileOn(task, host, { userInSessionContext: true, routingInSessionContext: task.org_role === 'main' },
      async () => await hostServesWalnutMcp(host!) !== false);
  } catch (err) {
    log.session.warn('Ask Walnut: the persona could not be built; the session starts without it', { taskId: task.id, host, error: err instanceof Error ? err.message : String(err) });
    return undefined;
  }
}

/** Last drift-repair attempt per session — the check reads skills + memory
 *  files, so once per TTL per session is plenty (a lane re-resolves every turn;
 *  this is the equivalent budget for quick-start walnut sessions). */
const walnutProfileRefreshAt = new Map<string, number>();
const WALNUT_PROFILE_REFRESH_TTL_MS = 10 * 60 * 1000;

/**
 * The same repair on an ACP engine, whose record keeps the prompt half alone: read at the next worker
 * start, or after a compaction (acp-session.ts withPersona).
 */
async function refreshAcpPersona(record: SessionRecord, task: Task): Promise<void> {
  const fresh = acpPersonaProfile(await agentProfileForStart(task, execHostOf(record)));
  if (!fresh || fresh.systemPrompt === record.profile?.systemPrompt) return;
  const { updateSessionRecord } = await import('../session-tracker.js');
  await updateSessionRecord(record.claudeSessionId, { profile: fresh });
  log.session.info('Ask Walnut: persona refreshed on an ACP record', { sessionId: record.claudeSessionId, taskId: record.taskId, engine: record.engine, had: !!record.profile?.systemPrompt });
}

/**
 * Profile drift repair for "Ask Walnut" quick-start sessions — the counterpart
 * of resolveLane's per-turn refresh for chat lanes, hooked into
 * sendMessageToSession and AWAITED there so a send that triggers a cold
 * --resume spawns with the freshly-written profile (resolveResumeArgs reads
 * the record after this returns).
 *
 * The persona/effort live on the RECORD (spawn-time args, no live channel), so
 * a walnut session minted before a personalAiProfile upgrade would keep the
 * stale persona forever without this. Identified by the task's `walnut_agent`
 * flag (the same per-task marker the UI keys the amber title on) — no new
 * record field. Every failure degrades to "stale persona until next attempt";
 * nothing here may throw into the send path.
 */
export async function refreshWalnutSessionProfile(sessionId: string): Promise<void> {
  const last = walnutProfileRefreshAt.get(sessionId);
  if (last && Date.now() - last < WALNUT_PROFILE_REFRESH_TTL_MS) return;
  if (walnutProfileRefreshAt.size > 1000) walnutProfileRefreshAt.clear();
  // Stamped BEFORE the work, deliberately: a transient failure suppresses
  // retries for one TTL instead of hammering the store on every send.
  walnutProfileRefreshAt.set(sessionId, Date.now());
  try {
    const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(sessionId);
    // Lanes have their own repair in resolveLane; a native record without a stamped prompt was never
    // a persona session. An ACP one may be an ask's from before its record kept the persona.
    if (!record || record.lane) return;
    const acp = isAcpEngine(resolveEngine(record.engine));
    const kept = record.profile;
    if (!acp && !kept?.systemPrompt) return;
    // A session its host runs and judges keeps the profile its start was given: the leader built it for that host,
    // and the row's profile is the host's to write. Rebuilt on the host (an idle compaction or a timed continue
    // sends there), it would name the host's own files and tools as Walnut's; rebuilt here, the write is dropped.
    if (record.judge === 'host') return;
    if (!record.taskId) return;
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(record.taskId).catch(() => null);
    if (!task?.walnut_agent) return;
    if (acp) return await refreshAcpPersona(record, task);
    // Rebuild the persona the task was launched with: an "Ask Mentor" must not
    // be repaired into the Personal AI.
    // USER.md rides the session context when this session has Walnut's (an adopted AI search has none).
    const { WALNUT_PROMPT_MARK } = await import('./session-context.js');
    const userInSessionContext = hasWalnutContext(record, WALNUT_PROMPT_MARK);
    const routingInSessionContext = userInSessionContext && contextHoldsRouting(record);
    // An ask on another host: one started there while the Mac was away (WP12) took no walnut MCP
    // mount and keeps none (its tools are the `walnut` CLI there), one moved or started there by this
    // server took the host's own (agentProfileOn). A record that holds this machine's mount, whose
    // program does not exist there, loses it here, before a cold resume reads it.
    const host = execHostOf(record);
    const { isHostWalnutMount } = await import('./walnut-mcp-mount.js');
    const held = kept?.mcpServers?.walnut;
    const profile = await agentProfileOn(task, host, { userInSessionContext, routingInSessionContext },
      async () => isHostWalnutMount(held) && await hostServesWalnutMcp(host!) !== false);
    const mountChanged = !!host && JSON.stringify(kept?.mcpServers) !== JSON.stringify(profile.mcpServers);
    if (kept?.systemPrompt === profile.systemPrompt && !mountChanged) return;
    // Persona only. An Ask Walnut session's effort is the user's (its launch
    // memory or the session picker — see ask-walnut-launch), never the lane
    // default this builder returns, so the repair must not touch it.
    await updateSessionRecord(sessionId, { profile });
    log.session.info('Ask Walnut: stale profile refreshed on record', { sessionId, taskId: record.taskId });
  } catch (err) {
    log.session.warn('Ask Walnut: profile refresh failed', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Wait for the record an ACP spawn creates for this lane. ACP mints its
 * own session id at provider `session/new` — there is no preassigned id to seed
 * a record with, so the lane binding rides the SESSION_START event and the
 * record appears when the worker establishes (see AcpSession.adoptSessionResponse).
 *
 * Kept work (lib/kept-work.ts): a test's end ends the wait. 2026-12-22: one a test left behind read the
 * store every 300 ms through the tests after it, and opened it while a later one removed its home.
 */
export async function waitForLaneRecord(lane: string, timeoutMs: number, engineLabel: string): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const wait = armWait(storeWork());
  try {
    for (;;) {
      const record = await keepStoreWork(getSessionByLane(lane));
      if (record) return record.claudeSessionId;
      if (Date.now() >= deadline) {
        throw new Error(`${engineLabel} session did not start in time — check that the ${engineLabel} CLI is installed and try again`);
      }
      await new Promise((r) => setTimeout(r, 300));
      if (!wait.pending()) throw new Error(`the wait for the ${engineLabel} session's record was ended`);
    }
  } finally {
    wait.drop();
  }
}

/**
 * The prior conversation wrapped onto the mint's first MESSAGE, or null when
 * there is nothing to carry that way.
 *
 * The second carrier for the conversation seed, and for an ACP lane the only one.
 * Its existence is the answer to "the argv is a hard ceiling": a system prompt
 * over 64KB makes the provider throw and the mint fail, while stdin has no
 * ceiling at all — so a recap the profile cannot hold is not lost, it changes
 * carrier. Bounded only by the token policy for that reason.
 *
 * Wrapped in the established `[Conversation context]…[/Conversation context]`
 * banner, exactly like the turn-time catch-up: the mobile transcript projection
 * strips a leading banner, the console folds it into a collapsed disclosure row,
 * and the conversation auto-titler ignores it. The store keeps the user's clean
 * text either way — both senders persist the message BEFORE the mint, so only the
 * CLI transcript ever sees the spliced copy.
 *
 * PRECONDITION: `firstMessage` is non-empty. A mint with no message (the
 * read-driven `ensure: true` one the phone's model pill fires on mount) has
 * nothing to prepend to, and inventing a turn would put a bubble on screen the
 * user never sent — the callers guard that, visibly, rather than this returning
 * null for two different reasons.
 *
 * Never throws: a lane that answers is worth more than a seeded one that never
 * minted.
 */
async function recapOntoFirstMessage(
  agentId: string,
  conversationId: string,
  firstMessage: string,
  lane: string,
): Promise<{ message: string; watermark: string; stats: import('../chat-history.js').ConversationSeedStats } | null> {
  try {
    const { buildConversationSeed, CATCH_UP_BANNER_OPEN, CATCH_UP_BANNER_CLOSE } = await import('../chat-history.js');
    // No maxBytes: this rides stdin, so only the token policy bounds it.
    const recap = await buildConversationSeed(agentId, conversationId);
    if (!recap.text) return null;
    return {
      message: `${CATCH_UP_BANNER_OPEN}\n${recap.text}\n${CATCH_UP_BANNER_CLOSE}\n\n${firstMessage}`,
      watermark: recap.watermark,
      stats: recap.stats,
    };
  } catch (err) {
    log.session.warn('Personal AI lane: building the message-carried recap failed', {
      lane, agentId, conversationId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Latch how far this lane has been caught up.
 *
 * Called ONLY when the recap was actually delivered by one of the two carriers,
 * or when there was nothing to deliver. The key's presence is what tells the
 * turn-time catch-up "this lane was seeded, only inject what another engine has
 * answered SINCE", so latching after a recap that reached neither carrier tells
 * that exact lie: trigger B is suppressed by the mark and trigger A only ever
 * carries foreign answers, so a lane that got nothing stays blind to the
 * conversation for its entire life. Measured on a 60KB persona: the record
 * carried no seed, the mark was latched anyway, and the next send found nothing
 * to inject.
 *
 * Best-effort — a lane that answers is worth more than a bookkeeping row, and the
 * worst case of a lost write is one duplicated recap later.
 */
async function latchLaneSeen(
  agentId: string,
  conversationId: string,
  sessionId: string,
  watermark: string,
  lane: string,
): Promise<void> {
  try {
    const { recordLaneSeen, laneEngineLabel } = await import('../chat-history.js');
    await recordLaneSeen(agentId, conversationId, laneEngineLabel(sessionId), watermark);
  } catch (err) {
    log.session.warn('Personal AI lane: recording the seed high-water mark failed', {
      lane, sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function resolveLane(
  lane: string,
  agentId: string,
  conversationId: string,
  firstMessage: string,
  engine?: SessionEngine,
): Promise<LaneSession> {
  const config = await getConfig();
  // The chat engine: the caller's explicit choice (a relay that already knows)
  // > the ONE default engine (Settings > Sessions), the same one coding sessions,
  // Ask Walnut asks and routines inherit. A separate chat-only knob existed for
  // a day and was removed: users read "which engine does Walnut use" as one
  // question. resolveDefaultEngine also degrades an uninstalled or unknown
  // value to claude instead of breaking the launch.
  engine ??= resolveDefaultEngine(config);
  // One-time cleanup of the retired CLAUDE.md delivery path (see
  // cleanupLaneClaudeMd) — memory now rides the profile injection below.
  await cleanupLaneClaudeMd();

  const existing = await getSessionByLane(lane);
  if (existing) {
    const existingEngine = resolveEngine(existing.engine);
    // Profile drift repair: the prompt/effort live on the RECORD (spawn-time
    // args, no live channel), so a lane minted before a personalAiProfile upgrade
    // would otherwise keep the stale persona forever. Refreshing the record here
    // makes the next cold resume (~idle timeout) pick the current one up; the
    // live CLI process keeps the old prompt until then, which is acceptable.
    // claude engine only — ACP has no profile channel (no system-prompt param).
    if (!isAcpEngine(existingEngine)) {
      // A lane of a task with Walnut's session context reads USER.md there (user-profile-context.ts).
      const { WALNUT_PROMPT_MARK } = await import('./session-context.js');
      // A prompt not stored yet (the spawn persists it a moment later) is read as the mint built it
      // (hasWalnutContext), or the repair would flip the persona between its two forms.
      const userInSessionContext = !!existing.taskId && hasWalnutContext(existing, WALNUT_PROMPT_MARK);
      const routingInSessionContext = userInSessionContext && contextHoldsRouting(existing);
      const { profile, effort } = await buildLaneProfile(config, agentId, { userInSessionContext, routingInSessionContext });
      // PERSONA halves only. The record's prompt also carries the mint-time
      // conversation seed, which is a frozen snapshot: comparing whole prompts
      // would differ on every turn (the conversation grew) and rewrite the
      // record on every send, and rebuilding the seed here would break the
      // byte-exact spawn prompt a cold --resume re-emits.
      const current = splitLanePrompt(existing.profile?.systemPrompt ?? '');
      const freshPersona = splitLanePrompt(profile.systemPrompt ?? '').persona;
      if (current.persona !== freshPersona) {
        // CLAMPED, always: the persona is the half that grows, and an over-ceiling
        // record does not degrade — it throws on the next cold resume and the lane
        // never comes back. See buildRepairedLanePrompt.
        const rebuilt = buildRepairedLanePrompt(profile.systemPrompt ?? '', current.seed);
        const { updateSessionRecord } = await import('../session-tracker.js');
        await updateSessionRecord(existing.claudeSessionId, {
          profile: { ...profile, systemPrompt: rebuilt.prompt }, effort,
        }).catch((err) => {
          log.session.warn('Personal AI lane: profile refresh failed', {
            lane, sessionId: existing.claudeSessionId,
            error: err instanceof Error ? err.message : String(err),
          });
        });
        // A clipped or dropped seed means the grown persona is crowding out the
        // conversation the lane was given — worth a warn, not an info.
        const logAt = rebuilt.seed === 'clipped' || rebuilt.seed === 'dropped'
          ? log.session.warn
          : log.session.info;
        logAt('Personal AI lane: stale profile refreshed on record', {
          lane, sessionId: existing.claudeSessionId, seed: rebuilt.seed,
          promptBytes: Buffer.byteLength(rebuilt.prompt, 'utf-8'),
        });
      }
    }
    // A real turn into a lane no task holds yet (warmed without a message, or
    // older than asks): the chat becomes an ask before the turn, so the ask's
    // phase and activity follow it from this turn on.
    if (!existing.taskId && firstMessage) {
      const { adoptLaneSessionForTurn } = await import('./lane-ask-link.js');
      await adoptLaneSessionForTurn(agentId, conversationId, existing.claudeSessionId);
    }
    log.session.info('Personal AI lane: reusing session', {
      lane, sessionId: existing.claudeSessionId, processStatus: existing.process_status,
    });
    return { sessionId: existing.claudeSessionId, created: false, engine: existingEngine };
  }

  const title = agentId === 'general' ? 'Main AI chat' : `Main AI chat (${agentId})`;
  // Every chat is an ask (lane-ask-link.ts). Found or made BEFORE the spawn so
  // its id rides SESSION_START: the runner then links the slot and moves the
  // phase exactly as for an ask started on the Mac. A mint without a message (a
  // lane warmed when a chat opens) joins nothing: linking makes the session the
  // ask's main one, so an empty warm session would replace the one the Mac
  // shows and move the ask up both lists with nothing said. Its first real
  // message adopts it (the reuse branch above).
  const { askTaskForLaneMint } = await import('./lane-ask-link.js');
  const askTaskId = firstMessage ? await askTaskForLaneMint(agentId, conversationId, { create: true }) : '';

  if (isAcpEngine(engine)) {
    // ACP lane: the worker mints the session id itself, so there is no record to
    // seed up front — emit the start (the runner routes any ACP engine to
    // handleAcpStart, which creates the lane-bound record on establish) and wait
    // for that record. ACP has no system-prompt channel, so the MESSAGE carries
    // what the claude branch puts in the profile: the persona (as a
    // prefix, ask-profile-prefix.ts: a lane has no session context for it to ride) and
    // the conversation seed. Chats now follow the one default engine, so a Codex
    // default reaches this branch without anyone opting in; a bare provider
    // chat there would be a silent downgrade.
    //
    // The invariant has no exception for a transport: an ACP lane that answers
    // turn one without the prior conversation denies text the user is looking
    // at, exactly like a claude lane would.
    //
    // Same guard, same banner, same latch-follows-delivery rule as below; the
    // `!seedInProfile` half is constantly true here because there is no profile.
    // A message-less mint still carries nothing and latches nothing, so
    // buildLaneCatchUp trigger B covers it on its first real send.
    const acpEngine = resolveEngine(engine);
    const viaMessage = firstMessage
      ? await recapOntoFirstMessage(agentId, conversationId, firstMessage, lane)
      : null;
    const personaPrefix = firstMessage
      ? buildAskProfilePrefix((await buildLaneProfile(config, agentId, { compactSkills: true })).profile)
      : '';
    bus.emit(EventNames.SESSION_START, {
      taskId: askTaskId,
      message: personaPrefix + (viaMessage?.message ?? firstMessage),
      // The caller framed `firstMessage` for its source (lane-turn.ts); the persona and recap around it are Walnut's.
      attributed: true,
      attributionSource: 'lane-turn:framed-message',
      cwd: WALNUT_HOME,
      title,
      lane,
      engine: acpEngine,
    }, ['session-runner'], { source: 'personal-ai-lane' });
    // Throws on a session that never established — and then nothing was delivered,
    // so nothing has been latched. That ordering is the point.
    const sessionId = await waitForLaneRecord(lane, 90_000, engineCaps(acpEngine).displayName);
    if (viaMessage) await latchLaneSeen(agentId, conversationId, sessionId, viaMessage.watermark, lane);
    log.session.info('Personal AI lane: ACP session created', {
      lane, sessionId, agentId, conversationId, engine: acpEngine,
      // One grep answers "did this lane ever get its history, and how".
      seedCarrier: viaMessage ? 'message' : 'none',
      seedTurns: viaMessage?.stats.turnsKept ?? 0,
      seedTurnsAvailable: viaMessage?.stats.turnsTotal ?? 0,
      seedTokens: viaMessage?.stats.tokens ?? 0,
      seedOmitted: viaMessage?.stats.omitted ?? false,
    });
    return { sessionId, created: true, engine: acpEngine };
  }

  // The seed rides the profile, so it lands on BOTH the record and the spawn —
  // deliberately the same string, because a cold --resume re-emits the record's
  // prompt and the cache prefix has to match the original spawn byte for byte.
  // A lane minted for an ask task spawns with that task's session context, which carries USER.md.
  const { profile, effort, seed } = await buildLaneProfile(config, agentId, { conversationId, userInSessionContext: !!askTaskId });
  const sessionId = crypto.randomUUID();

  // Did the seed actually ride the spawn profile? Empty text with turns available
  // means it did NOT (no argv headroom, or the build failed); empty text with no
  // turns available means there was nothing to carry.
  const seedInProfile = !!seed && (seed.text !== '' || seed.stats.turnsTotal === 0);

  // ── Fallback carrier: the first message ──
  // The argv could not hold the recap, but the conversation HAS prior content, so
  // the lane would answer its very first turn blind — the exact failure this whole
  // change exists to prevent, narrowed to one turn. So it changes carrier (see
  // recapOntoFirstMessage), which is the same channel the turn-time catch-up uses.
  //
  // Only when there IS a message to ride: a read-driven `ensure: true` mint passes
  // none, and that lane is covered by buildLaneCatchUp trigger B instead.
  let message = firstMessage;
  /** null = nothing was delivered, so nothing may be latched (see below). */
  let deliveredWatermark: string | null = seedInProfile ? (seed?.watermark ?? '') : null;
  if (!seedInProfile && firstMessage) {
    const viaMessage = await recapOntoFirstMessage(agentId, conversationId, firstMessage, lane);
    if (viaMessage) {
      message = viaMessage.message;
      deliveredWatermark = viaMessage.watermark;
      log.session.warn('Personal AI lane: the spawn argv could not hold the seed — the recap rides the first message instead', {
        lane, sessionId, agentId, conversationId,
        turns: viaMessage.stats.turnsKept, tokens: viaMessage.stats.tokens, omitted: viaMessage.stats.omitted,
      });
    }
  }

  // Seed the record BEFORE the spawn — same reason quick-start does (the id is
  // ours, so the row can exist before the CLI). Here it additionally CLOSES the
  // lane: a second message arriving during the spawn window finds this row and
  // reuses the session instead of minting a rival one.
  await createSessionRecord(sessionId, askTaskId, '', WALNUT_HOME, {
    title,
    profile,
    lane,
    effort,
    // No turn has begun from the record's point of view (the CLI isn't up yet);
    // 'running' here would paint a phantom "working…" badge.
    initialProcessStatus: 'idle',
    initialStatusReason: 'awaiting_spawn',
  });

  // Latch how far this lane has been caught up — ONLY when the recap was actually
  // delivered by one of the two carriers, or when there was nothing to deliver
  // (see latchLaneSeen). Not latching is cheap and self-healing: the very next
  // send finds no mark and no seed in the profile, and trigger B delivers the
  // recap through the message channel. That path is what the read-driven mint
  // (no message to ride) relies on.
  if (deliveredWatermark !== null) {
    await latchLaneSeen(agentId, conversationId, sessionId, deliveredWatermark, lane);
  } else {
    log.session.warn('Personal AI lane: the mint delivered no conversation seed — the next send catches the lane up instead', {
      lane, sessionId, agentId, conversationId,
      seedBuilt: !!seed, seedTurnsAvailable: seed?.stats.turnsTotal ?? 0,
      hadMessageToRide: !!firstMessage,
    });
  }

  // The spawn goes out AFTER the latch, with nothing awaited between it and the
  // return: a turn runner binds its SSE relay to this id only once we return, so
  // an await after the emit is a window in which the CLI's first frames are lost.
  // Mode is left unset → send() defaults to 'bypass', matching the in-process
  // Personal AI (which never prompted the user to approve its own tool calls).
  bus.emit(EventNames.SESSION_START, {
    taskId: askTaskId,
    message,
    // The caller framed `firstMessage` for its source (lane-turn.ts); the recap around it is Walnut's.
    attributed: true,
    attributionSource: 'lane-turn:framed-message',
    cwd: WALNUT_HOME,
    title,
    profile,
    lane,
    effort,
    preassignedSessionId: sessionId,
  }, ['session-runner'], { source: 'personal-ai-lane' });

  log.session.info('Personal AI lane: session created', {
    lane, sessionId, agentId, conversationId,
    seedCarrier: seedInProfile ? 'profile' : (message !== firstMessage ? 'message' : 'none'),
    seedTurns: seed?.stats.turnsKept ?? 0,
    seedTurnsAvailable: seed?.stats.turnsTotal ?? 0,
    seedTokens: seed?.stats.tokens ?? 0,
    seedOmitted: seed?.stats.omitted ?? false,
  });
  return { sessionId, created: true, engine: 'claude' };
}
