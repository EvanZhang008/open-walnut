/**
 * The cloud companion's OWN chat lane: "one conversation ⇄ one long-lived Claude
 * Code session on the companion", used only when the primary provably cannot
 * receive a phone turn (routes/cloud-chat-fallback.ts).
 *
 * Same shape as the primary's Personal AI lane (personal-ai-lane.ts), with four
 * deliberate differences, each forced by where this lane runs:
 *
 *  1. A DIFFERENT lane key (`cloud-chat:<agent>:<conv>`) in the companion's own,
 *     machine-local session registry. It can never be mistaken for the primary's
 *     `chat:` lane: parseLaneKey rejects it, and the projection excludes lanes.
 *  2. A cwd under the first `cloud.exec.cwd_roots` entry (`<root>/chat`), never
 *     the git-synced data tree. Reading the data tree from a companion session is
 *     how a stray file write would ride git-sync back to the Mac.
 *  3. A restrictive, non-interactive tool posture: no Walnut MCP server (on a
 *     replica its loopback calls 401), mode `dontAsk` (anything not pre-approved
 *     is denied without a prompt nobody could answer), only the web tools
 *     pre-approved (reads stay confined to the working directory, see below),
 *     and the built-in set cut to read and web tools, so no shell exists at all.
 *  4. The catch-up high-water mark lives in a machine-local sidecar under
 *     `cache/`, never in the conversation file (one writer: the primary).
 *
 * The conversation's history is still the context: the mint seeds the spawn
 * profile from the companion's copy of the conversation (buildLaneProfile), and each
 * later send prepends the turns the Mac answered since (buildLaneCatchUp with this
 * lane's own label and mark). Since stage 4d that copy is the Mac's
 * `conversation-bodies` copy kind once held (companion-conversation-rows.ts: the
 * phone's rows, the lane's turns and the Mac's compaction summary included); before,
 * the chat history git sync wrote, which holds every entry the primary persisted but
 * not a turn typed into a session panel on the Mac (that one lives in the Mac's CLI
 * transcript). Without a persona copy, the skills index and the standing memory come
 * from the Mac's copies too when held (laneCopyContext).
 */

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME, validateAgentId } from '../../constants.js';
import { bus, EventNames } from '../event-bus.js';
import { getConfig } from '../config-manager.js';
import { withFileLock } from '../../utils/file-lock.js';
import { writeJsonFile } from '../../utils/fs.js';
import type { SessionProfile, SessionRecord } from '../types.js';
import type { LaneSession } from './personal-ai-lane.js';
import { log } from '../../logging/index.js';
import { attributedUnlessAutomated } from './send-frame.js';

/**
 * Tools a companion chat turn may use without asking; under `dontAsk` everything
 * else is denied. Read, Glob and Grep are deliberately NOT listed: the CLI already
 * allows them inside the working directory on its own, and a whole-tool allow
 * rule would widen them to every path on the box, the data folder (device
 * tokens, keys) included, with WebFetch right there as a way out.
 */
export const CLOUD_CHAT_ALLOWED_TOOLS = ['WebSearch', 'WebFetch'];

/**
 * The ONLY built-in tools a companion chat turn can see (`--tools`). This is what
 * makes "no shell" true: `dontAsk` plus an allow list still leaves the CLI's own
 * auto-approved read-only Bash (`pwd`, `ls`, `cat` in the cwd, network probes),
 * and with WebFetch approved, injected page content could use that to send data
 * out. An allowlist of what EXISTS also keeps out Agent (a subagent would inherit
 * those auto-approvals), PowerShell, and any shell-like tool a later CLI adds.
 */
export const CLOUD_CHAT_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'];

/** The subdirectory of the first cloud-exec root the lane runs in. */
const CLOUD_CHAT_CWD_NAME = 'chat';

/** Machine-local bookkeeping: lane session → catch-up high-water mark. */
const MARKS_FILE = path.join(WALNUT_HOME, 'cache', 'cloud-chat-lanes.json');

/**
 * What the model is told about where it is running. One short block, placed
 * between the persona and the conversation seed so it outranks the persona's
 * "use your Walnut tools" guidance without burying the conversation.
 */
export const CLOUD_CHAT_NOTE = `## Answering from the cloud companion

The user's primary Walnut box (their Mac) is unreachable right now, so Walnut's cloud companion is answering this turn instead. Walnut's own tools (tasks, notes, memory, sessions, the walnut CLI) are NOT available here, and neither is a shell or file editing: you can read files in your working directory and search or fetch the web. When a request needs the user's Walnut data or their Mac, say briefly that it has to wait until the Mac is back, and help with everything else. This turn is saved and handed to the Mac when it reconnects.`;

/**
 * The lane's permission mode. Part of the tool posture above, not a preference:
 * with no one to answer a prompt, `dontAsk` is what keeps everything outside the
 * allow list from running. So it is never switchable (see cloudChatLaneControls).
 */
export const CLOUD_CHAT_MODE = 'dontAsk' as const;


const CLOUD_CHAT_LANE_PREFIX = 'cloud-chat:';

/** The lane key a companion-answered conversation is bound to. */
export function cloudChatLaneKey(agentId: string, conversationId: string): string {
  return `${CLOUD_CHAT_LANE_PREFIX}${encodeURIComponent(validateAgentId(agentId))}:${conversationId}`;
}

/** True for a record bound to a companion chat lane. */
export function isCloudChatLaneKey(lane: string | undefined | null): boolean {
  return typeof lane === 'string' && lane.startsWith(CLOUD_CHAT_LANE_PREFIX);
}

/**
 * Every way to change a session's mode asks this first, in the core, whatever route it came by
 * (`mode`: the mode asked for; absent = a run that picks a looser one itself): the chat
 * lane keeps its own. 409 for it, nothing for any other session. A copy of it is refused where every
 * copy asks first (session-controls.ts assertMayCopy).
 */
export async function assertModeFree(record: Pick<SessionRecord, 'lane'>, mode?: string): Promise<void> {
  if (!isCloudChatLaneKey(record.lane) || mode === CLOUD_CHAT_MODE) return;
  const { SessionControlError } = await import('./session-controls.js');
  throw new SessionControlError('The cloud companion answers in a fixed mode, so this chat\'s mode cannot be changed while it answers', 409);
}

/**
 * How many companion chat lanes hold a CLI on this box right now (spawning or
 * alive). Lanes skip the session-limit check (session-tracker.ts), so the model
 * pill's mint, which spawns one just because a conversation was opened, is held
 * to `cloud.exec.max_sessions` with this count instead.
 */
export async function liveCloudChatLaneCount(): Promise<number> {
  const { listSessions, livenessOfAll } = await import('../session-tracker.js');
  const lanes = (await listSessions()).filter((s) => !s.archived && !s.host && isCloudChatLaneKey(s.lane)
    && s.process_status !== 'stopped' && s.process_status !== 'error');
  const spawning = lanes.filter((s) => s.status_reason === 'awaiting_spawn');
  const alive = await livenessOfAll(lanes.filter((s) => s.status_reason !== 'awaiting_spawn'));
  return spawning.length + alive.filter(Boolean).length;
}

/**
 * The controls answer for a companion chat lane THIS box runs, or null when the
 * session is anything else (then the caller relays as before). One mode option,
 * the lane's own: the phone's mode pill shows the truth and offers no switch the
 * box would refuse.
 */
export async function cloudChatLaneControls(
  sessionId: string,
): Promise<{ engine: 'claude'; controls: unknown[] } | null> {
  const { cloudExecActive } = await import('../cloud-owned-session.js');
  if (!(await cloudExecActive())) return null;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId).catch(() => null);
  if (!record || record.host || !isCloudChatLaneKey(record.lane)) return null;
  const { claudeModeControls } = await import('./session-extras.js');
  const mode = record.mode || CLOUD_CHAT_MODE;
  return { engine: 'claude', controls: claudeModeControls(mode, [mode]) };
}

/** True when `child` is `parent` or lies inside it (normalized, segment-anchored). */
function isWithin(child: string, parent: string): boolean {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

export type CloudChatCwd = { ok: true; cwd: string } | { ok: false; reason: string };

/**
 * `<first cloud-exec root>/chat`, created on demand. Refused when it would land
 * inside the data tree (an operator who listed the data folder itself as a root).
 */
export async function resolveCloudChatCwd(cwdRoots: string[]): Promise<CloudChatCwd> {
  const root = cwdRoots[0];
  if (!root) return { ok: false, reason: 'no cloud exec working-directory root is configured' };
  const cwd = path.join(root, CLOUD_CHAT_CWD_NAME);
  if (isWithin(cwd, WALNUT_HOME)) {
    return { ok: false, reason: 'the first cloud exec root is inside the Walnut data folder' };
  }
  try {
    await fsp.mkdir(cwd, { recursive: true });
  } catch (err) {
    return { ok: false, reason: `the chat working directory could not be created (${err instanceof Error ? err.message : String(err)})` };
  }
  return { ok: true, cwd };
}

/**
 * The lane persona, re-postured for the companion: Walnut MCP removed, the web
 * tools pre-approved, the built-in tools cut to CLOUD_CHAT_TOOLS, and the cloud
 * note placed ahead of the seed.
 */
export function toCloudChatProfile(profile: SessionProfile, seedHeader: string): SessionProfile {
  const { walnut: _walnut, ...otherServers } = profile.mcpServers ?? {};
  const prompt = profile.systemPrompt ?? '';
  const at = prompt.lastIndexOf(seedHeader);
  const systemPrompt = at < 0
    ? `${prompt.trimEnd()}\n\n${CLOUD_CHAT_NOTE}`
    : `${prompt.slice(0, at).trimEnd()}\n\n${CLOUD_CHAT_NOTE}\n\n${prompt.slice(at)}`;
  const out: SessionProfile = {
    ...profile, systemPrompt, allowedTools: [...CLOUD_CHAT_ALLOWED_TOOLS], tools: [...CLOUD_CHAT_TOOLS],
  };
  if (Object.keys(otherServers).length > 0) out.mcpServers = otherServers;
  else delete out.mcpServers;
  return out;
}

/**
 * Stage 4d, for a lane with no persona copy: the skills index and the standing memory
 * from the Mac's copies when this box holds them (companion-host-replica.ts), so the lane
 * never reads the files git sync wrote here. A copy not held leaves its field to
 * buildLaneProfile, which reads this box's files as before. A skill's SKILL.md is on the
 * Mac: the lane cannot read it, so its location says so.
 */
async function laneCopyContext(): Promise<{ skillsIndex?: string; memoryContext?: string }> {
  const { companionCopyHolds, companionCopySkills } = await import('../companion-host-replica.js');
  const out: { skillsIndex?: string; memoryContext?: string } = {};
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  if (companionCopyHolds('skills')) {
    const { formatSessionSkillsPrompt } = await import('../skill-loader.js');
    // The prompt's own scope (skill-loader.ts getPromptSearchDirs): never the CLI's store.
    out.skillsIndex = formatSessionSkillsPrompt(companionCopySkills()
      .filter((s) => s.source !== 'claude' && s.enabled !== false && s.eligible !== false)
      .map((s) => ({
        name: text(s.name) || s.dirName, description: text(s.description), location: '(on the Mac)',
        category: text(s.category) || 'general', type: s.type === 'knowledge' ? 'knowledge' as const : 'action' as const,
        ...(s.metadata && typeof s.metadata === 'object' ? { metadata: s.metadata as Record<string, unknown> } : {}),
      })));
  }
  if (companionCopyHolds('memory')) {
    const { companionMemoryDoc } = await import('../companion-memory.js');
    const { laneMemoryContextOf } = await import('./personal-ai-lane.js');
    out.memoryContext = laneMemoryContextOf(text(companionMemoryDoc('global')?.content).trim(), text(companionMemoryDoc('user')?.content).trim());
  }
  return out;
}

// ── Sidecar marks ──

type MarksFile = Record<string, { mark: string; lane: string; updatedAt: string }>;

async function readMarks(): Promise<MarksFile> {
  try {
    const raw = JSON.parse(await fsp.readFile(MARKS_FILE, 'utf-8')) as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as MarksFile : {};
  } catch {
    return {};
  }
}

/** This lane's catch-up high-water mark, or undefined when none was recorded. */
export async function readCloudLaneMark(sessionId: string): Promise<string | undefined> {
  const entry = (await readMarks())[sessionId];
  return typeof entry?.mark === 'string' ? entry.mark : undefined;
}

/** Record how far this lane has been caught up. Never moves backward. */
export async function recordCloudLaneMark(sessionId: string, lane: string, mark: string): Promise<void> {
  await withFileLock(MARKS_FILE, async () => {
    const marks = await readMarks();
    const current = marks[sessionId]?.mark;
    if (current !== undefined && mark <= current) return;
    marks[sessionId] = { mark, lane, updatedAt: new Date().toISOString() };
    await writeJsonFile(MARKS_FILE, marks);
  });
}

// ── Resolve / mint ──

/** One in-flight resolve per lane (same reason as personal-ai-lane's map). */
const inFlight = new Map<string, Promise<LaneSession>>();

/**
 * Resolve (or create) the companion lane for this conversation. `firstMessage`
 * rides the spawn when it mints; honor `created` and do not send it again. `source`: who sent it
 * (send-sent-by.ts routeSource).
 */
export function getOrCreateCloudChatLane(
  agentId: string,
  conversationId: string,
  cwd: string,
  firstMessage: string,
  source: string,
): Promise<LaneSession> {
  const lane = cloudChatLaneKey(agentId, conversationId);
  const pending = inFlight.get(lane);
  // A joiner's message did not ride the spawn (personal-ai-lane.ts asJoiner): the
  // pill's message-less mint can be in flight when the first turn arrives.
  if (pending) return pending.then((l) => (l.created ? { ...l, created: false } : l));
  const promise = resolveCloudChatLane(lane, agentId, conversationId, cwd, firstMessage, source)
    .finally(() => { inFlight.delete(lane); });
  inFlight.set(lane, promise);
  return promise;
}

async function resolveCloudChatLane(
  lane: string,
  agentId: string,
  conversationId: string,
  cwd: string,
  firstMessage: string,
  sentAs: string,
): Promise<LaneSession> {
  const { getSessionByLane, createSessionRecord } = await import('../session-tracker.js');
  const existing = await getSessionByLane(lane);
  if (existing) {
    log.session.info('cloud chat lane: reusing session', {
      lane, sessionId: existing.claudeSessionId, processStatus: existing.process_status,
    });
    return { sessionId: existing.claudeSessionId, created: false, engine: 'claude' };
  }

  const config = await getConfig();
  const { buildLaneProfile } = await import('./personal-ai-lane.js');
  const {
    CONVERSATION_SEED_HEADER, CATCH_UP_BANNER_OPEN, CATCH_UP_BANNER_CLOSE, buildConversationSeed, cloudEngineLabel,
  } = await import('../chat-history.js');
  const sessionId = crypto.randomUUID();
  // The seed is read from THIS box's copy of the conversation: read-only, and the
  // only history the companion has while the primary is unreachable (the Mac's
  // copy once held, stage 4d; before, the chat history git sync wrote).
  const { companionSeedSource } = await import('../companion-conversation-rows.js');
  const source = await companionSeedSource(agentId, conversationId, cloudEngineLabel(sessionId)).catch(() => null);
  // The persona as the Mac renders it, when this box holds the copy (stage 2a of
  // docs/plan/walnut-companion-unified-replica.md): an agent the Mac's config
  // defines, and the Mac's memory in the prompt. Without one, this box renders it.
  const { readPersonaCopy } = await import('../replication/kinds/personas.js');
  const persona = await readPersonaCopy(agentId).catch(() => null);
  const { profile: base, effort, seed } = await buildLaneProfile(config, agentId, {
    conversationId, ...(persona ? { persona } : await laneCopyContext()), ...(source ? { seedSource: source } : {}),
  });
  const profile = toCloudChatProfile(base, CONVERSATION_SEED_HEADER);

  // Same two carriers as the primary lane: the profile when the recap fits the
  // argv, otherwise the first message (stdin has no ceiling).
  const seedInProfile = !!seed && (seed.text !== '' || seed.stats.turnsTotal === 0);
  let message = firstMessage;
  let mark: string | null = seedInProfile ? (seed?.watermark ?? '') : null;
  if (!seedInProfile && firstMessage) {
    const recap = await buildConversationSeed(agentId, conversationId, source ? { source } : undefined).catch(() => null);
    if (recap?.text) {
      message = `${CATCH_UP_BANNER_OPEN}\n${recap.text}\n${CATCH_UP_BANNER_CLOSE}\n\n${firstMessage}`;
      mark = recap.watermark;
    }
  }

  const title = agentId === 'general' ? 'Cloud chat' : `Cloud chat (${agentId})`;
  await createSessionRecord(sessionId, '', '', cwd, {
    title,
    profile,
    lane,
    effort,
    mode: CLOUD_CHAT_MODE,
    initialProcessStatus: 'idle',
    initialStatusReason: 'awaiting_spawn',
  });
  // The mark is written BEFORE the spawn, not after: the caller binds its SSE
  // relay to this id only once we return, so any await between the emit and the
  // return is a window in which the CLI's first frames go unrelayed.
  if (mark !== null) {
    await recordCloudLaneMark(sessionId, lane, mark).catch((err) => {
      log.session.warn('cloud chat lane: recording the seed mark failed', {
        lane, sessionId, error: err instanceof Error ? err.message : String(err),
      });
    });
  }
  bus.emit(EventNames.SESSION_START, {
    taskId: '',
    message,
    // The companion's chat: a person typed it, unless its route says another sent it (framed by lane-turn.ts).
    ...attributedUnlessAutomated('cloud-chat:typed-message', sentAs),
    cwd,
    title,
    profile,
    lane,
    effort,
    mode: CLOUD_CHAT_MODE,
    preassignedSessionId: sessionId,
  }, ['session-runner'], { source: 'cloud-chat-lane' });
  log.session.info('cloud chat lane: session created', {
    lane, sessionId, agentId, conversationId, cwd,
    seedCarrier: seedInProfile ? 'profile' : (message !== firstMessage ? 'message' : 'none'),
    seedTurns: seed?.stats.turnsKept ?? 0,
  });
  return { sessionId, created: true, engine: 'claude' };
}

/**
 * Context for a send into an EXISTING companion lane: the turns another engine
 * (the Mac's lane) answered since this lane's mark. Never throws; a lane that
 * answers without the recap beats a send that failed on it.
 */
export async function cloudChatLaneCatchUp(
  agentId: string,
  conversationId: string,
  sessionId: string,
  message: string,
): Promise<{ message: string; commit?: () => Promise<void> }> {
  try {
    const {
      buildLaneCatchUp, cloudEngineLabel, CONVERSATION_SEED_HEADER, CATCH_UP_BANNER_OPEN, CATCH_UP_BANNER_CLOSE,
    } = await import('../chat-history.js');
    const lane = cloudChatLaneKey(agentId, conversationId);
    const { companionSeedSource } = await import('../companion-conversation-rows.js');
    const source = await companionSeedSource(agentId, conversationId, cloudEngineLabel(sessionId));
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    let recordOnce: Promise<{ profile?: { systemPrompt?: string }; startedAt?: string } | null> | undefined;
    const record = () => (recordOnce ??= getSessionByClaudeId(sessionId).catch(() => null));
    const catchUp = await buildLaneCatchUp({
      agentId, conversationId, ...(source ? { source } : {}),
      laneLabel: cloudEngineLabel(sessionId),
      readMark: () => readCloudLaneMark(sessionId),
      seededAtMint: async () => !!(await record())?.profile?.systemPrompt?.includes(CONVERSATION_SEED_HEADER),
      laneSeededAt: async () => (await record())?.startedAt ?? '',
      // Every answer in the synced file that is not stamped `cloud:<this sid>`
      // came from somewhere else, the web chat's unstamped copies included.
      unstampedIsForeign: true,
    });
    if (!catchUp) return { message };
    const commit = (): Promise<void> => recordCloudLaneMark(sessionId, lane, catchUp.watermark);
    if (!catchUp.text) return { message, commit };
    log.session.info('cloud chat lane: injecting turns this lane has not seen', {
      sessionId, agentId, conversationId, turns: catchUp.stats.turnsKept,
    });
    return { message: `${CATCH_UP_BANNER_OPEN}\n${catchUp.text}\n${CATCH_UP_BANNER_CLOSE}\n\n${message}`, commit };
  } catch (err) {
    log.session.warn('cloud chat lane: building the catch-up failed', {
      sessionId, agentId, conversationId, error: err instanceof Error ? err.message : String(err),
    });
    return { message };
  }
}
