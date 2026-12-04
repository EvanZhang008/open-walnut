/**
 * The Mac's spawn template for a host (src/providers/spawn-template.ts), filled by the
 * daemon's core (src/providers/host-start-core.ts), equals what claude-code-session.ts
 * `send()` hands the daemon's `start` for the same inputs
 * (docs/plan/walnut-replica-servers-impl.md section 8, WP12).
 *
 * Both are built by claude-session-argv.ts and claude-session-settings.ts (a source ratchet,
 * claude-session-argv-ratchet.test.ts, keeps it so); this test is the behavior check that the
 * daemon's slot fill (host-start-core.ts) puts the same values where `send()` does.
 *
 * Why: a new ask while the Mac is away runs on the host from that template, so a host-started
 * ask must run the CLI the Mac would have started. This drives the REAL `send()` against a mock daemon
 * (tests/helpers/mock-daemon.ts records every start payload) and compares argv element by
 * element: the `--settings` JSON with the compact hook, `--debug`, the mode, model,
 * effort, persona and tool flags. A model value outside the picker (a host catalog id)
 * rides as itself on both paths, with --effort by the same rule. Neither path mounts a
 * walnut MCP server on the host: the session's walnut tools are the `walnut` CLI through
 * the daemon's gateway socket. The start carries no env of its own (the daemon builds the
 * CLI's env for both paths alike), which is asserted too.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { guardedPath } from '../setup/exec-guard.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { createHostStart } from '../../src/providers/host-start-core.js'
import { buildHostSpawnTemplate, buildRoutineSpawnTemplate, hostEffortRules } from '../../src/providers/spawn-template.js'
import { HOOK_PACK_MIN_CHARS, compactHookArgs, hookArgsFor, packHookArgs, packedHookCommand } from '../../src/providers/hook-files.js'
import type { SpawnTemplate } from '../../src/providers/host-start-core.js'
import { createCliArgvFiles } from '../../src/providers/cli-argv-files-core.js'
import crypto from 'node:crypto'
import { ADVERTISED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'
import { START_TASK_TOKEN } from '../../src/providers/trigger-clock-core.js'
import { modelSupportsEffort } from '../../src/core/types.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { bus } from '../../src/core/event-bus.js'
import * as launchMode from '../../src/providers/claude-launch-mode.js'

const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const HOME = '/Users/marina/.open-walnut'
const PERSONA = '## Persona override\n\nYou are Walnut, the personal AI of marina.\n\nUnicode: \u00e9\u4e2d\u{1F600}'
const CONTEXT = 'You are a coding session opened by Walnut.\n\nYou are working on the task "Plan the week" (id task-ask-9, project "Ask Walnut").'

let daemon: MockDaemon
let dir: string
const savedEnv = { debug: process.env.WALNUT_CLAUDE_DEBUG, compact: process.env.WALNUT_COMPACT_OPEN_ITEMS }

beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop() })
beforeEach(() => {
  bus.clear()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-spawn-parity-'))
})
afterEach(() => {
  if (savedEnv.debug === undefined) delete process.env.WALNUT_CLAUDE_DEBUG; else process.env.WALNUT_CLAUDE_DEBUG = savedEnv.debug
  if (savedEnv.compact === undefined) delete process.env.WALNUT_COMPACT_OPEN_ITEMS; else process.env.WALNUT_COMPACT_OPEN_ITEMS = savedEnv.compact
  delete process.env.WALNUT_TMP_GIT_GUARD
  delete process.env.WALNUT_APPROVALS_GUARD
  delete process.env.WALNUT_TMP_WRITE_NOTE
  delete process.env.WALNUT_CLONE_IDENTITY
  delete process.env.WALNUT_STOP_UNANSWERED
  delete process.env.WALNUT_SUBAGENT_WAIT
  delete process.env.WALNUT_LINK_NOTE
  delete process.env.WALNUT_REPLY_LANGUAGE_GATE
  delete process.env.WALNUT_READBACK_GUARD
  delete process.env.WALNUT_SHELL_DOLLAR_GUARD
  delete process.env.WALNUT_PATTERN_KILL_GUARD
  delete process.env.WALNUT_SOUND_GUARD
  delete process.env.WALNUT_CODEX_PROVIDER_GUARD
  delete process.env.WALNUT_TYPECHECK_GUARD
  fs.rmSync(dir, { recursive: true, force: true })
})

interface Case {
  name: string
  sid: string
  mode?: string
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  env: { WALNUT_CLAUDE_DEBUG?: string; WALNUT_COMPACT_OPEN_ITEMS?: string; WALNUT_TMP_GIT_GUARD?: string; WALNUT_APPROVALS_GUARD?: string; WALNUT_TMP_WRITE_NOTE?: string; WALNUT_CLONE_IDENTITY?: string; WALNUT_SHELL_DOLLAR_GUARD?: string; WALNUT_PATTERN_KILL_GUARD?: string; WALNUT_SOUND_GUARD?: string; WALNUT_CODEX_PROVIDER_GUARD?: string; WALNUT_TYPECHECK_GUARD?: string; WALNUT_STOP_UNANSWERED?: string; WALNUT_SUBAGENT_WAIT?: string; WALNUT_LINK_NOTE?: string; WALNUT_REPLY_LANGUAGE_GATE?: string; WALNUT_READBACK_GUARD?: string }
  streamPartial?: boolean
  permissionPrompt?: boolean
  bypassAllowed?: boolean
  /** The agent's tool lists, in the template and in send()'s profile alike. */
  allowedTools?: string[]
}

const CASES: Case[] = [
  { name: 'defaults: Auto model, the host default mode, debug and the compact hook on', sid: '11111111-2222-4333-8444-555555555551', env: {} },
  { name: 'plan, opus, low effort', sid: '11111111-2222-4333-8444-555555555552', mode: 'plan', model: 'opus', effort: 'low', env: {} },
  { name: 'haiku with an effort', sid: '11111111-2222-4333-8444-555555555553', model: 'haiku', effort: 'high', env: {} },
  { name: 'debug off, compact hook, /tmp git guard, /tmp write note, clone identity, shell dollar guard, pattern kill guard, sound guard, codex provider guard, type check guard, stop reminder, subagent wait, link note, reply-language gate and readback check off (no --settings at all)', sid: '11111111-2222-4333-8444-555555555554', model: 'sonnet-1m', env: { WALNUT_CLAUDE_DEBUG: '0', WALNUT_COMPACT_OPEN_ITEMS: '0', WALNUT_TMP_GIT_GUARD: '0', WALNUT_APPROVALS_GUARD: '0', WALNUT_TMP_WRITE_NOTE: '0', WALNUT_CLONE_IDENTITY: '0', WALNUT_SHELL_DOLLAR_GUARD: '0', WALNUT_PATTERN_KILL_GUARD: '0', WALNUT_SOUND_GUARD: '0', WALNUT_CODEX_PROVIDER_GUARD: '0', WALNUT_TYPECHECK_GUARD: '0', WALNUT_STOP_UNANSWERED: '0', WALNUT_SUBAGENT_WAIT: '0', WALNUT_LINK_NOTE: '0', WALNUT_REPLY_LANGUAGE_GATE: '0', WALNUT_READBACK_GUARD: '0' } },
  { name: 'the /tmp write note alone (compact hook and git guard off)', sid: '11111111-2222-4333-8444-55555555555b', env: { WALNUT_COMPACT_OPEN_ITEMS: '0', WALNUT_TMP_GIT_GUARD: '0' } },
  { name: 'the /tmp git guard alone (compact hook off)', sid: '11111111-2222-4333-8444-55555555555a', env: { WALNUT_COMPACT_OPEN_ITEMS: '0' } },
  { name: 'no partial messages, no permission prompt tool', sid: '11111111-2222-4333-8444-555555555555', env: {}, streamPartial: false, permissionPrompt: false },
  { name: 'bypass allowed for this Walnut', sid: '11111111-2222-4333-8444-555555555556', mode: 'bypass', model: 'fable-1m', effort: 'max', env: {}, bypassAllowed: true },
  { name: 'a host catalog model value outside the picker, with an effort', sid: '11111111-2222-4333-8444-555555555557', model: 'global.anthropic.claude-fable-5[1m]', effort: 'high', env: {} },
  { name: 'an older model value that takes no effort', sid: '11111111-2222-4333-8444-555555555558', model: 'us.anthropic.claude-haiku-4-5', effort: 'high', env: {} },
  { name: 'the agent\'s tool lists', sid: '11111111-2222-4333-8444-555555555559', env: {}, allowedTools: ['Bash(walnut:*)', 'Read'] },
]

/** A filled template's args as the daemon's start records and runs them (its hook texts put back). */
const asStarted = (args: string[]) => createCliArgvFiles({ fs, path, crypto, dir: '/nonexistent/argv' }).inlineArgs(args)

/** A template as the push sends it to this daemon (spawn-template.ts push*SpawnTemplate): its hook scripts as files when it reads them. */
function pushed<T extends { argv: unknown[] }>(t: T): T {
  return { ...t, argv: hookArgsFor({ hasCapability: (c: string) => (ADVERTISED_DAEMON_CAPABILITIES as readonly string[]).includes(c) }, t.argv) }
}

async function startPayload(sid: string, from: MockDaemon = daemon): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const hit = from.getCommandHistoryFor('start').find((c) => c.payload.sid === sid)
    if (hit) return hit.payload
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`no start for ${sid}`)
}

describe('a filled template equals what claude-code-session.ts builds', () => {
  for (const c of CASES) {
    it(c.name, async () => {
      for (const [k, v] of Object.entries(c.env)) process.env[k] = v
      if (!('WALNUT_CLAUDE_DEBUG' in c.env)) delete process.env.WALNUT_CLAUDE_DEBUG
      if (!('WALNUT_COMPACT_OPEN_ITEMS' in c.env)) delete process.env.WALNUT_COMPACT_OPEN_ITEMS
      if (!('WALNUT_TMP_GIT_GUARD' in c.env)) delete process.env.WALNUT_TMP_GIT_GUARD
      if (!('WALNUT_APPROVALS_GUARD' in c.env)) delete process.env.WALNUT_APPROVALS_GUARD
      if (!('WALNUT_TMP_WRITE_NOTE' in c.env)) delete process.env.WALNUT_TMP_WRITE_NOTE
      if (!('WALNUT_CLONE_IDENTITY' in c.env)) delete process.env.WALNUT_CLONE_IDENTITY
      if (!('WALNUT_SHELL_DOLLAR_GUARD' in c.env)) delete process.env.WALNUT_SHELL_DOLLAR_GUARD
      if (!('WALNUT_PATTERN_KILL_GUARD' in c.env)) delete process.env.WALNUT_PATTERN_KILL_GUARD
      if (!('WALNUT_SOUND_GUARD' in c.env)) delete process.env.WALNUT_SOUND_GUARD
      if (!('WALNUT_CODEX_PROVIDER_GUARD' in c.env)) delete process.env.WALNUT_CODEX_PROVIDER_GUARD
      if (!('WALNUT_TYPECHECK_GUARD' in c.env)) delete process.env.WALNUT_TYPECHECK_GUARD
      if (!('WALNUT_STOP_UNANSWERED' in c.env)) delete process.env.WALNUT_STOP_UNANSWERED
      if (!('WALNUT_SUBAGENT_WAIT' in c.env)) delete process.env.WALNUT_SUBAGENT_WAIT
      if (!('WALNUT_LINK_NOTE' in c.env)) delete process.env.WALNUT_LINK_NOTE
      if (!('WALNUT_REPLY_LANGUAGE_GATE' in c.env)) delete process.env.WALNUT_REPLY_LANGUAGE_GATE
      if (!('WALNUT_READBACK_GUARD' in c.env)) delete process.env.WALNUT_READBACK_GUARD
      const hs = createHostStart({ fs, path, dir, keyOf: () => 'k', now: () => 1, log: () => {}, busy: () => 0 })
      hs.setTemplate(HOME, pushed(buildHostSpawnTemplate({
        home: HOME, hostKey: 'marina', cwd: dir, env: { ...process.env },
        streamPartialMessages: c.streamPartial, permissionPrompt: c.permissionPrompt, bypassAllowed: c.bypassAllowed,
        ...(c.allowedTools ? { agents: { general: { allowedTools: c.allowedTools } } } : {}),
      })))
      const filled = hs.plan(HOME, {
        sid: c.sid, taskId: 'task-ask-9', agentId: 'general', title: 'Plan the week',
        ...(c.mode ? { mode: c.mode } : {}), ...(c.model ? { model: c.model } : {}), ...(c.effort ? { effort: c.effort } : {}),
        persona: { text: PERSONA, context: CONTEXT }, firstMessage: 'plan my week',
      }, 'marina')
      if (!filled.ok) throw new Error(filled.message)

      // The Mac's own path: the persona as the profile (no MCP mount, as every session this
      // Mac runs on a remote host), the session context as the append prompt, on a remote host.
      const session = new ClaudeCodeSession('task-ask-9', 'Ask Walnut', MOCK_CLI)
      ;(session as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
      session.send(
        'plan my week', dir, undefined, c.mode ?? filled.plan.mode, c.model, CONTEXT, 'marina', undefined, undefined,
        c.permissionPrompt, undefined, c.streamPartial, c.effort, undefined,
        { preassignedSessionId: c.sid, profile: { systemPrompt: PERSONA, systemPromptMode: 'append', ...(c.allowedTools ? { allowedTools: c.allowedTools } : {}) } },
      )
      const payload = await startPayload(c.sid)
      const built = payload.args as string[]
      expect(asStarted(filled.plan.args)).toEqual(built)
      // The template went as hook files (hook-files-v1) whenever it carries a long hook.
      if (built.some((x) => x.length > 60_000)) expect(filled.plan.args).toContain('--walnut-hook-file')
      // The start sends no env: the daemon builds the CLI's env itself, the same for both.
      expect(payload).not.toHaveProperty('env')
      expect(payload.cwd).toBe(filled.plan.cwd)
      expect(payload.mode).toBe(filled.plan.mode)

      const settingsAt = built.indexOf('--settings')
      if (c.env.WALNUT_COMPACT_OPEN_ITEMS === '0' && c.env.WALNUT_TMP_GIT_GUARD === '0' && c.env.WALNUT_APPROVALS_GUARD === '0' && c.env.WALNUT_TMP_WRITE_NOTE === '0' && c.env.WALNUT_CLONE_IDENTITY === '0' && c.env.WALNUT_SHELL_DOLLAR_GUARD === '0' && c.env.WALNUT_PATTERN_KILL_GUARD === '0' && c.env.WALNUT_SOUND_GUARD === '0' && c.env.WALNUT_TYPECHECK_GUARD === '0' && c.env.WALNUT_CODEX_PROVIDER_GUARD === '0' && c.env.WALNUT_STOP_UNANSWERED === '0' && c.env.WALNUT_SUBAGENT_WAIT === '0' && c.env.WALNUT_LINK_NOTE === '0' && c.env.WALNUT_REPLY_LANGUAGE_GATE === '0' && c.env.WALNUT_READBACK_GUARD === '0') {
        expect(JSON.parse(built[settingsAt + 1]).permissions.allow).toContain('mcp__walnut__task_create')
      } else {
        const settings = JSON.parse(built[settingsAt + 1]) as { env?: unknown; hooks?: { SessionStart?: Array<{ matcher: string }>; PreToolUse?: Array<{ matcher: string }>; PostToolUse?: Array<{ matcher: string }> } }
        expect(settings.hooks?.SessionStart?.[0]?.matcher).toBe(c.env.WALNUT_COMPACT_OPEN_ITEMS === '0' ? undefined : 'compact')
        expect(settings.hooks?.PreToolUse?.map((g) => g.matcher)).toEqual([
          ...(c.env.WALNUT_TMP_GIT_GUARD === '0' ? [] : ['Bash']), ...(c.env.WALNUT_APPROVALS_GUARD === '0' ? [] : ['Bash|Write|Edit|MultiEdit|NotebookEdit']), ...(c.env.WALNUT_CLONE_IDENTITY === '0' ? [] : ['Bash']),
          ...(c.env.WALNUT_SHELL_DOLLAR_GUARD === '0' ? [] : ['Bash']), ...(c.env.WALNUT_PATTERN_KILL_GUARD === '0' ? [] : ['Bash']), ...(c.env.WALNUT_SOUND_GUARD === '0' ? [] : ['Bash']),
          ...(c.env.WALNUT_TYPECHECK_GUARD === '0' ? [] : ['Bash']), ...(c.env.WALNUT_CODEX_PROVIDER_GUARD === '0' ? [] : ['Bash']),
          ...(c.env.WALNUT_LINK_NOTE === '0' ? [] : ['AskUserQuestion']), ...(c.env.WALNUT_REPLY_LANGUAGE_GATE === '0' ? [] : ['AskUserQuestion']),
          // The readback check (readback-guard-hook.ts) on the ops whose words reach someone.
          ...(c.env.WALNUT_READBACK_GUARD === '0' ? [] : ['Bash|mcp__walnut__.*']),
        ])
        expect(settings.hooks?.PostToolUse?.map((g) => g.matcher)).toEqual([
          ...(c.env.WALNUT_TMP_WRITE_NOTE === '0' ? [] : ['Write|Bash']), ...(c.env.WALNUT_CLONE_IDENTITY === '0' ? [] : ['Bash']),
          // The screen gate's end stamp rides with the sound guard (screen-gate.ts).
          ...(c.env.WALNUT_SOUND_GUARD === '0' ? [] : ['Bash']),
          ...(c.env.WALNUT_READBACK_GUARD === '0' ? [] : ['*']),
        ])
        expect(((settings.hooks as { Stop?: unknown[] } | undefined)?.Stop ?? []).length).toBe((c.env.WALNUT_STOP_UNANSWERED === '0' ? 0 : 1) + (c.env.WALNUT_READBACK_GUARD === '0' ? 0 : 1))
        expect(((settings.hooks as { SubagentStop?: unknown[] } | undefined)?.SubagentStop ?? []).length).toBe(c.env.WALNUT_SUBAGENT_WAIT === '0' ? 0 : 1)
        // A remote host's session never carries the Mac's API root.
        expect(settings.env).toBeUndefined()
      }
      expect(built.includes('--debug')).toBe(c.env.WALNUT_CLAUDE_DEBUG !== '0')
      expect(built).toContain('--allow-dangerously-skip-permissions')
      expect(built).not.toContain('--dangerously-skip-permissions')
      expect(built).not.toContain('--mcp-config')
      try { session.detach() } catch { /* the mock daemon reaps its CLIs at stop */ }
    })
  }
})

describe('native launch reads the implicit mode before the daemon starts it', () => {
  it.each([
    { mode: 'auto', source: 'fallback', cli: 'auto' },
    { mode: 'plan', source: 'settings' },
    { mode: 'default', source: 'engine' },
  ] as const)('carries $source $mode without overriding engine settings', async choice => {
    const spy = vi.spyOn(launchMode, 'resolveClaudeLaunchMode').mockResolvedValue(choice)
    const sid = `44444444-2222-4333-8444-55555555555${choice.mode === 'auto' ? '1' : choice.mode === 'plan' ? '2' : '3'}`
    const session = new ClaudeCodeSession('task-ask-9', 'Test', MOCK_CLI)
    ;(session as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
    try {
      session.send('hello', dir, undefined, undefined, undefined, undefined, 'marina', undefined, undefined,
        undefined, undefined, undefined, undefined, undefined, { preassignedSessionId: sid })
      const payload = await startPayload(sid)
      const args = payload.args as string[]
      expect(payload.mode).toBe(choice.mode)
      const at = args.indexOf('--permission-mode')
      if ('cli' in choice) expect(args[at + 1]).toBe(choice.cli)
      else expect(at).toBe(-1)
      expect(spy).toHaveBeenCalledWith('marina', dir)
    } finally { session.detach(); spy.mockRestore() }
  })
})

describe('the template\'s effort rules decide as the Mac does', () => {
  it('for every model value the Mac knows a rule for, and for ones it does not', () => {
    const rules = hostEffortRules()
    const hs = createHostStart({ fs, path, dir, keyOf: () => 'k', now: () => 1, log: () => {}, busy: () => 0 })
    const values = [
      'opus', 'sonnet', 'haiku', 'opus[1m]', 'global.anthropic.claude-fable-5[1m]', 'us.anthropic.claude-haiku-4-5',
      'claude-haiku-4-5-20251001', 'claude-opus-4-6', 'claude-sonnet-4-5', 'acme-model-7', 'mistral.large-3',
      ...rules.overrides.map((o) => `claude-${o.match}`), ...rules.families.map((f) => `x.${f.match}-9`),
    ]
    const t = buildHostSpawnTemplate({ home: HOME, hostKey: 'marina', cwd: dir, env: {}, now: 1 })
    hs.setTemplate(HOME, pushed({ ...t, models: {} }))
    for (const [i, v] of values.entries()) {
      const r = hs.plan(HOME, {
        sid: `11111111-2222-4333-8444-${(700000000000 + i).toString().padStart(12, '0')}`, taskId: 'task-ask-9', title: 'x',
        model: v, effort: 'low', persona: { text: 'You are Walnut.' }, firstMessage: 'hi',
      }, 'marina')
      if (!r.ok) throw new Error(`${v}: ${r.message}`)
      expect(r.plan.args.includes('--effort'), v).toBe(modelSupportsEffort(v))
    }
  })
})

describe('a filled routine template equals what claude-code-session.ts builds for a routine run (clock-host-start-v1)', () => {
  // A routine run on the Mac: no profile, the session context as the append prompt, the
  // mode it names none of (DEFAULT_SESSION_MODE), its own folder, on that host.
  const ROUTINE_TASK = 'mrun1abc-0a1b2c3d'
  const context = (id: string) => `You are a coding session opened by Walnut.\n\nYou are working on the task "Routine: Nightly build" (id ${id}, project "Routines").`
  const RCASES: Array<{ name: string; sid: string; model?: string; effort?: 'low' | 'high' | 'max' }> = [
    { name: 'Auto model, no effort', sid: '22222222-2222-4333-8444-555555555551' },
    { name: 'opus with an effort', sid: '22222222-2222-4333-8444-555555555552', model: 'opus', effort: 'high' },
    { name: 'a host catalog model value', sid: '22222222-2222-4333-8444-555555555553', model: 'global.anthropic.claude-fable-5[1m]', effort: 'max' },
  ]
  for (const c of RCASES) {
    it(c.name, async () => {
      delete process.env.WALNUT_CLAUDE_DEBUG
      delete process.env.WALNUT_COMPACT_OPEN_ITEMS
      const hs = createHostStart({ fs, path, dir, keyOf: () => 'k', now: () => 1, log: () => {}, busy: () => 0 })
      hs.setTemplate(HOME, pushed(buildRoutineSpawnTemplate({ home: HOME, hostKey: 'marina', env: { ...process.env } })), 'routine')
      const filled = hs.planRoutine(HOME, {
        sid: c.sid, taskId: ROUTINE_TASK, title: 'Routine: Nightly build', cwd: dir, mode: 'bypass',
        ...(c.model ? { model: c.model } : {}), ...(c.effort ? { effort: c.effort } : {}),
        context: context(START_TASK_TOKEN), taskToken: START_TASK_TOKEN, firstMessage: 'build the nightly', routine: { id: 'job-1', slotMs: 1 },
      }, 'marina')
      if (!filled.ok) throw new Error(filled.message)
      const session = new ClaudeCodeSession(ROUTINE_TASK, 'Routines', MOCK_CLI)
      ;(session as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
      session.send(
        'build the nightly', dir, undefined, 'bypass', c.model, context(ROUTINE_TASK), 'marina', undefined, undefined,
        undefined, undefined, undefined, c.effort, undefined, { preassignedSessionId: c.sid },
      )
      const payload = await startPayload(c.sid)
      expect(asStarted(filled.plan.args)).toEqual(payload.args)
      expect(payload).not.toHaveProperty('env')
      expect(payload.cwd).toBe(filled.plan.cwd)
      expect(payload.mode).toBe(filled.plan.mode)
      expect(payload.args as string[]).not.toContain('--allowedTools')
      try { session.detach() } catch { /* the mock daemon reaps its CLIs at stop */ }
    })
  }
})

describe('the hooks of a template, for either kind of daemon (hook-files.ts)', () => {
  const settingsOf = (argv: SpawnTemplate['argv']) => argv[argv.indexOf('--settings') + 1] as string
  const ROOM = 120 * 1024 // host-start-core.ts MAX_TEMPLATE_STRING
  // What an older daemon's one settings string may take: 2026-12-03 a third of the room was left for
  // the next hooks; 2026-12-04 the readback check (readback-guard-hook.ts, its program in one command)
  // took 9 KB of it, and 30% stays.
  const PACKED_MAX = ROOM * 0.7
  type Hooks = Record<string, Array<{ hooks: Array<{ command: string }> }>>
  const commands = (settings: string) => Object.values(JSON.parse(settings).hooks as Hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.command)))
  const template = () => buildHostSpawnTemplate({ home: HOME, hostKey: 'marina', cwd: dir, env: {}, now: 1 })

  it('carries the screen gate (screen-gate.ts), and every string fits a daemon that takes each hook script as its own string', () => {
    const t = template()
    const hooks = JSON.parse(settingsOf(t.argv)).hooks as Hooks
    expect(hooks.PreToolUse.some((g) => g.hooks.some((h) => h.command.includes('walnut_screen_gate begin')))).toBe(true)
    expect(hooks.PostToolUse.some((g) => g.hooks.some((h) => h.command.includes('walnut_screen_gate end')))).toBe(true)
    for (const a of compactHookArgs(t.argv)) if (typeof a === 'string') expect(a.length).toBeLessThan(ROOM)
  })

  it('an older daemon gets the same hooks packed in its one settings string, with room to spare: no guard is left out', () => {
    const t = template()
    const plain = commands(settingsOf(t.argv))
    const sent = hookArgsFor({ hasCapability: () => false }, t.argv)
    const packed = commands(settingsOf(sent as SpawnTemplate['argv']))
    expect(packed).toEqual(plain.map((c) => (c.length >= HOOK_PACK_MIN_CHARS ? packedHookCommand(c) : c)))
    expect(plain.filter((c) => c.length >= HOOK_PACK_MIN_CHARS).length).toBeGreaterThan(8)
    // As they are, the hooks no longer fit (2026-12-03); packed, 30% of the room is left for the next ones.
    for (const a of sent) if (typeof a === 'string') expect(a.length).toBeLessThan(PACKED_MAX)
    expect(packHookArgs(['claude', '-p'])).toEqual(['claude', '-p'])
  })

  // 2026-12-03: the screen gate's hooks took a session's settings past 128 KB, the most one argv
  // string holds on Linux. A daemon that files a start's settings never notices; one that hands them
  // to the CLI inline (an older daemon, the standalone mock daemon of the e2e tests) could start no
  // session at all (E2BIG), and the start fell through to a real CLI.
  it('a start to a daemon that hands the CLI its settings inline has the long hooks packed, each string well under one argv string of Linux; a daemon that files them gets them as they are', async () => {
    const older = await createMockDaemon()
    older.omitCapabilities(['hook-files-v1', 'start-arg-refs-v1'])
    const startArgs = async (to: MockDaemon, sid: string, host: string) => {
      const session = new ClaudeCodeSession('task-ask-9', 'Ask Walnut', MOCK_CLI)
      ;(session as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${to.port}`
      session.send('plan my week', dir, undefined, undefined, undefined, CONTEXT, host, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { preassignedSessionId: sid, profile: { systemPrompt: PERSONA, systemPromptMode: 'append' } })
      const args = (await startPayload(sid, to)).args as string[]
      try { session.detach() } catch { /* the mock daemon reaps its CLIs at stop */ }
      return args
    }
    try {
      const filed = await startArgs(daemon, '11111111-2222-4333-8444-5555555555c1', 'marina')
      const inline = await startArgs(older, '11111111-2222-4333-8444-5555555555c2', 'marina-older')
      const plain = commands(settingsOf(filed))
      expect(plain.filter((c) => c.length >= HOOK_PACK_MIN_CHARS).length).toBeGreaterThan(8)
      expect(plain.some((c) => c.startsWith('walnut_hook='))).toBe(false)
      expect(commands(settingsOf(inline))).toEqual(plain.map((c) => (c.length >= HOOK_PACK_MIN_CHARS ? packedHookCommand(c) : c)))
      for (const a of inline) expect(a.length).toBeLessThan(PACKED_MAX)
    } finally { await older.stop() }
  })

  // 2026-12-03: the built template outgrew one string, and three test files that handed a daemon the
  // template as built (which the Mac never sends) broke on main. A test that gives a daemon a template
  // puts it in a form the Mac sends, through hook-files.ts.
  it('a test that hands a daemon a built template sends it as the Mac does, never as built', () => {
    const root = path.resolve(import.meta.dirname, '..')
    const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.test\.ts$/.test(f)).map((f) => path.join(root, f))
    const hands = /\.setTemplate\(|leader\.spawnTemplate/
    const builds = /\bbuild(Host|Routine)SpawnTemplate\b/
    const sends = /\b(hookArgsFor|packHookArgs|compactHookArgs)\(/
    const handing = files.filter((f) => { const text = fs.readFileSync(f, 'utf8'); return hands.test(text) && builds.test(text) })
    expect(handing.length).toBeGreaterThanOrEqual(4)
    expect(handing.filter((f) => !sends.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f))).toEqual([])
  })

  // The packed form must be the same hook: each long hook of a template, run plain and packed under
  // every shell here, on a call it lets through and on calls a guard refuses. MACHINE SAFETY: a hook
  // only reads its stdin; the commands below are data in that JSON, and the PATH holds no real tools
  // but the ones a hook needs.
  const SHELLS = ['/bin/sh', '/bin/bash', '/bin/dash', '/bin/zsh'].filter((s) => fs.existsSync(s))
  const payload = (tool: string, input: Record<string, unknown>) => JSON.stringify({
    session_id: 's', transcript_path: '/x.jsonl', cwd: '/home/u', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 't',
  })
  const PAYLOADS = [
    payload('Bash', { command: 'ls -la' }),
    payload('Bash', { command: 'afplay /tmp/x.wav' }),
    payload('Bash', { command: 'cliclick c:1,1' }),
    payload('Bash', { command: 'cd /tmp && git clone https://example.com/r.git' }),
    payload('Write', { file_path: '/tmp/notes/plan.md', content: 'x' }),
  ]
  // Never synchronously: a few hundred synchronous spawns in a row hold the worker's event loop past
  // vitest's own worker RPC timeout on a loaded machine (2026-11-11, sound-guard.test.ts).
  it.each(SHELLS)('under %s a packed hook answers as the plain one does', async (shell) => {
    const env = { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u' }
    const run = (command: string, input: string) => new Promise<{ status: number; stdout: string }>((resolve) => {
      const c = execFile(shell, ['-c', command], { encoding: 'utf8', env, timeout: 30_000, maxBuffer: 1 << 20 }, (err, stdout) => {
        resolve({ status: err ? Number((err as { code?: unknown }).code ?? -1) : 0, stdout })
      })
      // A hook that leaves before it reads its input closes the pipe: that is its answer, not an error.
      c.stdin!.on('error', () => {})
      c.stdin!.end(input)
    })
    const long = [...new Set(commands(settingsOf(template().argv)).filter((c) => c.length >= HOOK_PACK_MIN_CHARS))]
    const pairs = long.flatMap((command) => PAYLOADS.map((input) => ({ command, input })))
    let refusals = 0
    let next = 0
    const worker = async () => {
      for (let k = next++; k < pairs.length; k = next++) {
        const { command, input } = pairs[k]
        const plain = await run(command, input)
        expect(await run(packedHookCommand(command), input), command.split('\n')[0]).toEqual(plain)
        if (plain.stdout.includes('"deny"')) refusals++
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    // The comparison is of real answers: some of these calls are refused.
    expect(refusals).toBeGreaterThanOrEqual(2)
  }, 180_000)
})
