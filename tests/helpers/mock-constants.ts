/**
 * Shared test utility: generates a mock constants object that redirects
 * all file paths to a unique temporary directory.
 *
 * Usage in test files:
 *   import { createMockConstants } from '../helpers/mock-constants.js';
 *   vi.mock('../../src/constants.js', () => createMockConstants());
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

// Real daemon binaries path (not mocked — needed for live tests)
const REAL_DAEMON_BINARIES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../dist/daemon-binaries',
);

export function createMockConstants(prefix = 'walnut-test', overrides: Record<string, unknown> = {}) {
  const tmpBase = path.join(
    os.tmpdir(),
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  // Create the home HERE, in the worker, so tests/setup/tmp-reaper.ts sees the
  // creation and removes it after the file. Left to the code under test, the
  // first mkdir often happens in a spawned daemon or CLI, which the reaper cannot
  // observe — those homes were the leak that outlived the reaper (2026-09-16).
  fs.mkdirSync(tmpBase, { recursive: true });
  // The log dir sits BESIDE the home, not in it. The logger appends to LOG_DIR
  // from a 2s timer, and most test files delete their home in a hook: a flush that
  // landed between rm's unlink and rmdir of `logs/` failed the rm with ENOTEMPTY
  // and the test with it (CI 2026-10-03, plugin-capabilities). Made here, in the
  // worker, so the reaper removes it after the file like the home.
  const logDir = `${tmpBase}-logs`;
  fs.mkdirSync(logDir, { recursive: true });
  const tasksDir = path.join(tmpBase, 'tasks');
  const validateAgentId = (agentId: string) => {
    const ordinary = /^[a-z0-9_-]{1,64}$/i.test(agentId);
    const plugin = /^[a-z0-9][a-z0-9._-]{0,63}:[a-z0-9][a-z0-9._/-]{0,127}$/i.test(agentId);
    if (!ordinary && !plugin) throw new Error(`Invalid agentId: ${JSON.stringify(agentId)}`);
    return agentId;
  };
  const agentPathSegment = (agentId: string) => encodeURIComponent(validateAgentId(agentId));
  return {
    IS_EPHEMERAL: false,
    IS_DEMO: false,
    CLOUD_MODE: false,
    WALNUT_HOME: tmpBase,
    TASKS_DIR: tasksDir,
    TASKS_FILE: path.join(tasksDir, 'tasks.json'),
    ARCHIVE_DIR: path.join(tasksDir, 'archive'),
    MEMORY_DIR: path.join(tmpBase, 'memory'),
    SESSIONS_DIR: path.join(tmpBase, 'memory', 'sessions'),
    PROJECTS_DIR: path.join(tmpBase, 'memory', 'projects'),
    DAILY_DIR: path.join(tmpBase, 'memory', 'daily'),
    MEMORY_FILE: path.join(tmpBase, 'memory', 'MEMORY.md'),
    USER_FILE: path.join(tmpBase, 'memory', 'USER.md'),
    LEGACY_MEMORY_FILE: path.join(tmpBase, 'MEMORY.md'),
    PROJECTS_MEMORY_DIR: path.join(tmpBase, 'memory', 'projects'),
    CONFIG_FILE: path.join(tmpBase, 'config.yaml'),
    SYNC_DIR: path.join(tmpBase, 'sync'),
    PLUGIN_STORES_DIR: path.join(tmpBase, 'plugin-stores'),
    SESSIONS_FILE: path.join(tmpBase, 'sessions.json'),
    CLAUDE_HOME: path.join(tmpBase, '.claude'),
    CLAUDE_SETTINGS_FILE: path.join(tmpBase, '.claude', 'settings.json'),
    CLAUDE_PLUGINS_DIR: path.join(tmpBase, '.claude', 'plugins'),
    HOOK_LOG_FILE: path.join(tmpBase, 'hook-errors.log'),
    GLOBAL_SKILLS_DIR: path.join(tmpBase, 'skills'),
    BUILTIN_SKILLS_DIR: path.join(tmpBase, 'data', 'skills'),
    CLAUDE_SKILLS_DIR: path.join(tmpBase, '.claude', 'skills'),
    CHAT_HISTORY_FILE: path.join(tmpBase, 'chat-history.json'),
    chatHistoryFile: (agentId?: string) => {
      if (!agentId || agentId === 'general') return path.join(tmpBase, 'chat-history.json');
      return path.join(tmpBase, `chat-history-${agentPathSegment(agentId)}.json`);
    },
    // Per-agent conversation registry (multi-conversation model).
    CONVERSATIONS_DIR: path.join(tmpBase, 'conversations'),
    conversationDir: (agentId: string) => path.join(tmpBase, 'conversations', agentPathSegment(agentId)),
    conversationIndexFile: (agentId: string) => path.join(tmpBase, 'conversations', agentPathSegment(agentId), '_index.json'),
    conversationFile: (agentId: string, conversationId: string) =>
      path.join(tmpBase, 'conversations', agentPathSegment(agentId), `${conversationId}.json`),
    workingMemoryFile: (agentId: string, conversationId: string) =>
      path.join(tmpBase, 'conversations', agentPathSegment(agentId), `${conversationId}.working-memory.md`),
    validateConversationId: (id: string) => {
      if (!id || !/^conv-[A-Za-z0-9-]+$/.test(id)) throw new Error(`Invalid conversation id: ${id}`);
      return id;
    },
    isValidSessionUuid: (id: unknown): id is string =>
      typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
    validateAgentId,
    agentPathSegment,
    agentIdFromPathSegment: (segment: string) => validateAgentId(decodeURIComponent(segment)),
    agentMemoryDir: (agentId?: string) => {
      if (!agentId || agentId === 'general') return tmpBase;
      return path.join(tmpBase, 'memory', 'agents', agentPathSegment(agentId));
    },
    agentDailyDir: (agentId?: string) => {
      if (!agentId || agentId === 'general') return path.join(tmpBase, 'memory', 'daily');
      return path.join(tmpBase, 'memory', 'agents', agentPathSegment(agentId), 'daily');
    },
    CRON_FILE: path.join(tmpBase, 'cron-jobs.json'),
    PLUGIN_A_SYNC_FILE: path.join(tmpBase, 'sync', 'plugin-a-sync.json'),
    USAGE_DB_FILE: path.join(tmpBase, 'usage.sqlite'),
    USAGE_ARCHIVE_FILE: path.join(tmpBase, 'usage-archive.sqlite'),
    USAGE_ASIDE_FILE: path.join(tmpBase, 'usage-aside.sqlite'),
    SESSION_STREAMS_DIR: path.join(tmpBase, 'sessions', 'streams'),
    SESSION_QUEUE_FILE: path.join(tmpBase, 'session-message-queue.json'),
    IMAGES_DIR: path.join(tmpBase, 'images'),
    // An isolated server keeps what a person sent where it saves it (src/lib/kept-sent-dirs.ts).
    KEPT_IMAGES_DIR: path.join(tmpBase, 'images'),
    KEPT_PASTES_DIR: path.join(tmpBase, 'pastes'),
    REMOTE_IMAGES_DIR: path.join(tmpBase, 'images', 'remote'),
    MOBILE_STAGED_IMAGES_DIR: path.join(tmpBase, 'images', 'mobile'),
    PASTES_DIR: path.join(tmpBase, 'pastes'),
    LOG_DIR: logDir,
    // An isolated server keeps its kept logs in its own log dir (src/lib/kept-log-dir.ts).
    KEPT_LOG_DIR: logDir,
    PHONE_LOG_DIR: path.join(logDir, 'ios-client'),
    SERVER_LOG_DIR: logDir,
    // Per-test dtach socket dir. MUST stay isolated: the terminal orphan reaper
    // kills every socket here whose sessionId is missing from the (empty) test
    // registry, so a shared dir means a test server ends the developer's live
    // production terminals. See DTACH_SOCKET_DIR in src/constants.ts.
    DTACH_SOCKET_DIR: path.join(logDir, 'term'),
    // Not a Demo: terminals use DTACH_SOCKET_DIR above (src/lib/demo-terminal-dir.ts).
    DEMO_TERMINAL_DIR: null,
    LOG_PREFIX: 'open-walnut-test-',
    FREQUENT_DIRS_FILE: path.join(tmpBase, 'frequent-directories.json'),
    ASK_WALNUT_LAUNCH_FILE: path.join(tmpBase, 'ask-walnut-launch.json'),
    MENTION_DIRS_FILE: path.join(tmpBase, 'mention-directories.json'),
    HOST_MODEL_CATALOG_FILE: path.join(tmpBase, 'cache', 'host-model-catalogs.json'),
    PROJECTION_CACHE_DIR: path.join(tmpBase, 'cache', 'projections'),
    HISTORY_CACHE_DIR: path.join(tmpBase, 'cache', 'history'),
    HOST_ANSWERS_CACHE_DIR: path.join(tmpBase, 'cache', 'host-answers'),
    TRANSCRIPT_CACHE_DIR: path.join(tmpBase, 'cache', 'transcripts'),
    TASK_QUEUE_DIR: path.join(tmpBase, 'cache', 'task-queue'),
    CONTROL_QUEUE_DIR: path.join(tmpBase, 'cache', 'control-queue'),
    SEND_QUEUE_DIR: path.join(tmpBase, 'cache', 'send-queue'),
    LEADER_STATE_DIR: path.join(tmpBase, 'cache', 'leader'),
    HOST_LINK_LEDGER_FILE: path.join(tmpBase, 'cache', 'host-link-ledger.json'),
    SLEEP_LEDGER_FILE: path.join(tmpBase, 'cache', 'sleep-ledger.json'),
    IDLE_STOP_DECLINED_FILE: path.join(tmpBase, 'cache', 'idle-stop-declined.json'),
    SERVER_ALIVE_FILE: path.join(tmpBase, 'cache', 'server-alive.json'),
    HUMAN_INBOX_QUEUE_DIR: path.join(tmpBase, 'cache', 'human-inbox-queue'),
    NOTES_DIR: path.join(tmpBase, 'notes'),
    REPOSITORIES_DIR: path.join(tmpBase, 'repositories'),
    REPOS_MEMORY_DIR: path.join(tmpBase, 'skills', 'repos'),
    COMMANDS_DIR: path.join(tmpBase, 'commands'),
    BUILTIN_COMMANDS_DIR: path.join(tmpBase, 'data', 'slash-commands'),
    DAEMON_BINARIES_DIR: REAL_DAEMON_BINARIES_DIR,
    TOPICS_DIR: path.join(tmpBase, 'memory', 'topics'),
    MEMORY_INDEX_FILE: path.join(tmpBase, 'memory', 'index.md'),
    WORKING_MEMORY_FILE: path.join(tmpBase, 'memory', 'working-memory.md'),
    TMP_DIR: path.join(tmpBase, 'tmp'),
    RECORDINGS_DIR: path.join(tmpBase, 'tmp', 'recordings'),
    // Synced (git-tracked) user preferences — tmp/'s opposite.
    CONFIG_SHARE_DIR: path.join(tmpBase, 'config', 'share'),
    UI_PREFS_FILE: path.join(tmpBase, 'config', 'share', 'ui-prefs.json'),
    STT_VOCAB_FILE: path.join(tmpBase, 'config', 'share', 'stt-vocab.txt'),
    // Non-path scalar constants — must be mirrored here too, otherwise any
    // module under test that imports them sees `undefined` (vitest throws on
    // unmocked named exports of a mocked module).
    QUICK_START_MESSAGE_SPILL_LIMIT: 25_000,
    QUICK_START_MESSAGE_HARD_LIMIT: 2_000_000,
    // Deterministic in tests: no Fix-Walnut source dir unless a test opts in.
    WALNUT_INSTALL_DIR: null,
    WALNUT_PACKAGE_ROOT: null,
    WALNUT_REPO_URL: 'https://example.invalid/open-walnut.git',
    ...overrides,
  };
}
