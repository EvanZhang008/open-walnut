/**
 * A local claude session is told which Walnut launched it.
 *
 * The in-session `walnut` CLI and the walnut MCP child resolve their server from
 * OPEN_WALNUT_API_URL and default to :3456. Before this, a session launched by
 * any other server (an ephemeral test server, the Playwright fixture, a vitest
 * server) wrote its tasks into the user's real Walnut (reproduced 2026-09-23).
 * The spawn now carries `--settings {"env":{"OPEN_WALNUT_API_URL":…}}`, the
 * CLI's own way to set a session's env.
 *
 * ZERO real side effects: the CLI is a MockDaemon-spawned mock-claude.mjs, and
 * all stores are redirected into a temp dir by createMockConstants.
 */

// First: vi.mock's factory below calls it, and the next import already loads constants.
import { createMockConstants } from '../helpers/mock-constants.js'
import { compactOpenItemsHooks } from '../../src/providers/compact-open-items-hook.js'
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { vi } from 'vitest'

vi.mock('../../src/constants.js', () => createMockConstants())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { walnutCoordinationAllowRules } from '../../src/providers/claude-walnut-allow.js'
import { bus } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { setSelfApiRoot } from '../../src/lib/self-api-root.js'
import { GIT_TMP_GUARD_COMMAND } from '../../src/providers/git-tmp-guard-hook.js'
import { SUBAGENT_WAIT_HOOK_COMMAND } from '../../src/providers/subagent-wait-hook.js'
import { ASK_LINKS_HOOK_COMMAND } from '../../src/providers/ask-links-hook.js'
import { REPLY_LANGUAGE_HOOK_COMMAND } from '../../src/providers/reply-language-hook.js'
import { APPROVALS_GUARD_COMMAND } from '../../src/providers/approvals-guard-hook.js'
import { TMP_WRITE_NOTE_COMMAND } from '../../src/providers/tmp-write-note-hook.js'
import { CLONE_IDENTITY_COMMAND, CLONE_IDENTITY_SETTLE_COMMAND } from '../../src/providers/clone-identity-hook.js'
import { STOP_UNANSWERED_HOOK_COMMAND } from '../../src/providers/stop-unanswered-hook.js'
import { SHELL_DOLLAR_GUARD_COMMAND } from '../../src/providers/shell-dollar-guard-hook.js'
import { PATTERN_KILL_GUARD_COMMAND } from '../../src/providers/pattern-kill-guard-hook.js'
import { SOUND_GUARD_COMMAND, screenGateEndCommand } from '../../src/providers/sound-guard-hook.js'
import { CODEX_PROVIDER_GUARD_COMMAND } from '../../src/providers/codex-provider-guard-hook.js'
import { TYPECHECK_GUARD_COMMAND } from '../../src/providers/typecheck-guard-hook.js'
import { compactSummaryHooks } from '../../src/providers/compact-summary-hook.js'
import { readbackGuardHooks } from '../../src/providers/readback-guard-hook.js'
import { transcriptReadGuardHooks } from '../../src/providers/transcript-read-guard-hook.js'
import { userDataExportGuardHooks } from '../../src/providers/user-data-export-guard-hook.js'
import { ALL_SESSION_HOOKS_OFF, clearSessionHookSwitches } from '../helpers/session-hook-switches.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const tmpBase = WALNUT_HOME
let daemon: MockDaemon

async function waitUntil(pred: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

/** Spawn one local session through the mock daemon and return its argv. */
async function spawnArgs(taskId: string): Promise<string[]> {
  const session = new ClaudeCodeSession(taskId, 'proj', MOCK_CLI)
  ;(session as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
  session.send('hello', tmpBase, undefined, 'bypass')
  await session.awaitSpawn().catch(() => {})
  const sid = session.sessionId!
  await waitUntil(() => daemon.getCommandHistoryFor('start').some((e) => e.payload.sid === sid))
  const args = daemon.getCommandHistoryFor('start').find((e) => e.payload.sid === sid)!.payload.args as string[]
  await session.gracefulStop(true).catch(() => {})
  return args
}

function settingsOf(args: string[]): { env?: Record<string, string>; hooks?: Record<string, unknown> } | undefined {
  const i = args.indexOf('--settings')
  if (i < 0) return undefined
  return JSON.parse(args[i + 1]) as { env?: Record<string, string>; hooks?: Record<string, unknown> }
}

function settingsEnv(args: string[]): Record<string, string> | undefined {
  return settingsOf(args)?.env
}

// The post-compaction readback and the hooks that restate the changed instructions in parts
// (compact-open-items-hook.ts; its own shape is pinned in instruction-hook-parts.test.ts).
const COMPACT_HOOK = compactOpenItemsHooks({})!

// The /tmp git guard rides the same settings arg (0b1a6017e, git-tmp-guard-hook.ts), then
// the note after a Write of a draft or plan into /tmp (tmp-write-note-hook.ts), then the clone
// identity hook before and after every Bash command (clone-identity-hook.ts).
const GUARD = { matcher: 'Bash', hooks: [{ type: 'command', command: GIT_TMP_GUARD_COMMAND, timeout: 10 }] }
// Then the guard refusing a write to Walnut's approval records (approvals-guard-hook.ts).
const APPROVALS_GUARD = { matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: APPROVALS_GUARD_COMMAND, timeout: 10 }] }
const WRITE_NOTE = { matcher: 'Write|Bash', hooks: [{ type: 'command', command: TMP_WRITE_NOTE_COMMAND, timeout: 10 }] }
const CLONE_IDENTITY = { matcher: 'Bash', hooks: [{ type: 'command', command: CLONE_IDENTITY_COMMAND, timeout: 10 }] }
const CLONE_SETTLE = { matcher: 'Bash', hooks: [{ type: 'command', command: CLONE_IDENTITY_SETTLE_COMMAND, timeout: 10 }] }
// Then the guard refusing a walnut call the shell would cut a "$14.99" from (shell-dollar-guard-hook.ts).
const DOLLAR_GUARD = { matcher: 'Bash', hooks: [{ type: 'command', command: SHELL_DOLLAR_GUARD_COMMAND, timeout: 10 }] }
// Then the guard refusing a kill by a name pattern (pattern-kill-guard-hook.ts).
const KILL_GUARD = { matcher: 'Bash', hooks: [{ type: 'command', command: PATTERN_KILL_GUARD_COMMAND, timeout: 10 }] }
// Then the guard refusing a command that makes sound on the machine (sound-guard-hook.ts).
const SOUND_GUARD = { matcher: 'Bash', hooks: [{ type: 'command', command: SOUND_GUARD_COMMAND, timeout: 10 }] }
// The screen gate's end stamp, after a Bash command (screen-gate.ts).
const SCREEN_END = { matcher: 'Bash', hooks: [{ type: 'command', command: screenGateEndCommand({ away: 300 }), timeout: 10 }] }
// Then the guard refusing a second type check of the session's own, or one past the machine's count (typecheck-guard-hook.ts).
const TYPECHECK_GUARD = { matcher: 'Bash', hooks: [{ type: 'command', command: TYPECHECK_GUARD_COMMAND, timeout: 10 }] }
// Then the guard refusing a Codex model run with no provider override (codex-provider-guard-hook.ts).
const CODEX_GUARD = { matcher: 'Bash', hooks: [{ type: 'command', command: CODEX_PROVIDER_GUARD_COMMAND, timeout: 10 }] }
// And the Stop hook that names a request the session has not answered (stop-unanswered-hook.ts).
const STOP = { Stop: [{ hooks: [{ type: 'command', command: STOP_UNANSWERED_HOOK_COMMAND, timeout: 5 }] }] }
// And the SubagentStop hook that keeps a background subagent waiting for its own commands (subagent-wait-hook.ts).
const SUBAGENT_WAIT = { SubagentStop: [{ hooks: [{ type: 'command', command: SUBAGENT_WAIT_HOOK_COMMAND, timeout: 10 }] }] }
// And the note on a question to the user that names an id with no link (ask-links-hook.ts).
const ASK_LINKS = { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: ASK_LINKS_HOOK_COMMAND, timeout: 5 }] }
const REPLY_LANGUAGE = { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: REPLY_LANGUAGE_HOOK_COMMAND, timeout: 5 }] }
// And the readback check: before a report op, after every tool, and at the turn's end (readback-guard-hook.ts).
const TRANSCRIPT_GUARD = (transcriptReadGuardHooks({}) as { PreToolUse: unknown[] }).PreToolUse
// And the user-data export guard on every shell command (user-data-export-guard-hook.ts).
const EXPORT_GUARD = (userDataExportGuardHooks({}) as { PreToolUse: unknown[] }).PreToolUse
// And what every compaction is asked for (compact-summary-hook.ts).
const SUMMARY_RULE = compactSummaryHooks({}) as { PreCompact: unknown[] }
const READBACK = readbackGuardHooks({}) as { PreToolUse: unknown[]; PostToolUse: unknown[]; PostToolUseFailure: unknown[]; Stop: unknown[]; UserPromptSubmit: unknown[] }
const TOOL_HOOKS = { PreToolUse: [GUARD, APPROVALS_GUARD, CLONE_IDENTITY, DOLLAR_GUARD, KILL_GUARD, SOUND_GUARD, TYPECHECK_GUARD, CODEX_GUARD, ASK_LINKS, REPLY_LANGUAGE, ...READBACK.PreToolUse, ...TRANSCRIPT_GUARD, ...EXPORT_GUARD], PostToolUse: [WRITE_NOTE, CLONE_SETTLE, SCREEN_END, ...READBACK.PostToolUse], PostToolUseFailure: [SCREEN_END, ...READBACK.PostToolUseFailure], Stop: [...STOP.Stop, ...READBACK.Stop], ...SUBAGENT_WAIT, UserPromptSubmit: READBACK.UserPromptSubmit, ...SUMMARY_RULE }

const SESSION_HOOKS = { ...COMPACT_HOOK, ...TOOL_HOOKS }

beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop() })

beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  daemon.clearCommandHistory()
  await fsp.rm(tmpBase, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  const [sessionDb, sessionTracker] = await Promise.all([
    import('../../src/core/session-db.js'),
    import('../../src/core/session-tracker.js'),
  ])
  sessionDb.closeDb()
  sessionTracker._resetSessionTrackerForTesting()
})

afterEach(async () => {
  await endKeptWork()
  setSelfApiRoot(null)
  bus.clear()
  await new Promise((r) => setImmediate(r))
  await fsp.rm(tmpBase, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

describe('local session spawn → launching server URL', () => {
  it('carries OPEN_WALNUT_API_URL for the server listening in this process', async () => {
    setSelfApiRoot('http://127.0.0.1:45678')
    const args = await spawnArgs('t-self-url')
    expect(settingsEnv(args)).toEqual({ OPEN_WALNUT_API_URL: 'http://127.0.0.1:45678' })
    // One settings arg carries all of it: the env, the post-compaction hook and the git guard.
    expect(args.filter((a) => a === '--settings')).toHaveLength(1)
    expect(settingsOf(args)?.hooks).toEqual(SESSION_HOOKS)
  })

  it('no server listening here: no env, the post-compaction hook still rides', async () => {
    const args = await spawnArgs('t-no-server')
    expect(settingsOf(args)).toEqual({ permissions: { allow: walnutCoordinationAllowRules() }, hooks: SESSION_HOOKS })
  })

  it('WALNUT_COMPACT_OPEN_ITEMS=0 turns the hook off, the git guard still rides', async () => {
    process.env.WALNUT_COMPACT_OPEN_ITEMS = '0'
    try {
      const args = await spawnArgs('t-hook-off')
      expect(settingsOf(args)).toEqual({ permissions: { allow: walnutCoordinationAllowRules() }, hooks: TOOL_HOOKS })
    } finally {
      delete process.env.WALNUT_COMPACT_OPEN_ITEMS
    }
  })

  it('every hook off and no server: argv unchanged from before them (no --settings)', async () => {
    Object.assign(process.env, ALL_SESSION_HOOKS_OFF)
    process.env.WALNUT_AUTO_ALLOW_OPS = '0'
    try {
      const args = await spawnArgs('t-hooks-off')
      expect(args).not.toContain('--settings')
    } finally {
      delete process.env.WALNUT_AUTO_ALLOW_OPS
      clearSessionHookSwitches()
    }
  })
})
