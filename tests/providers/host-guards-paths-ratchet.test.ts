/**
 * The class guard for "what runs on a machine passes that machine's own guards, wherever it was sent
 * from" (src/providers/host-guards-core.ts, docs/reference/agent-guards.md).
 *
 * A machine with no hooks sent a command to one with sign-ins, and nothing read it. This file fails
 * when a new way to run something on another machine appears and nobody said how the guards of that
 * machine reach it: a new operation that takes a command, a new daemon command, a new sender of
 * exec.run, a new place the daemon starts a shell or an MCP tool.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { listOps, opInputJsonSchema } from '../../src/ops/index.js'
import { DAEMON_SOURCE_FILES } from '../../src/providers/daemon-version-check.js'
import { REVOKED_PERSON_ONLY_COMMANDS } from '../../src/providers/ephemeral-session-gate.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')
const DOC = read('docs/reference/agent-guards.md')

/** `asked`: the line that asks is in `file`. `session`: it runs in an engine session there, which loads the hooks itself. `open`: nothing asks, in the doc's words. `none`: nothing of a caller's runs. */
type Rule = { rule: 'asked'; file: string; has: string } | { rule: 'session'; why: string } | { rule: 'open'; doc: string } | { rule: 'none'; why: string }

const EXEC: Rule = { rule: 'asked', file: 'src/providers/host-exec-core.ts', has: 'const guarded = await askGuards(req, line, cwd, taskDir, calledOff.signal)' }
const MCP: Rule = { rule: 'asked', file: 'src/providers/host-mcp-core.ts', has: 'const guarded = await deps.guards?.(req.home).judge({' }
const CHECK: Rule = { rule: 'asked', file: 'src/providers/daemon-trigger-runs.ts', has: 'const stopped = await guardStop(check,' }
const CHECK_TEST: Rule = { rule: 'asked', file: 'src/providers/daemon-trigger-commands.ts', has: 'const stopped = await guardStop(spec,' }
const SCRIPT: Rule = { rule: 'asked', file: 'src/providers/workspace-core.ts', has: 'await deps.lineRefused(command, cwd, h, env.WALNUT_TASK_ID)' }

function holds(name: string, r: Rule): void {
  if (r.rule === 'asked') expect(read(r.file), name).toContain(r.has)
  else if (r.rule === 'open') expect(DOC, name).toContain(r.doc)
  else expect(r.why.length, name).toBeGreaterThan(15)
}

describe('every operation that hands a machine something to run', () => {
  /** Input names under which an operation takes something a machine runs, or the machine it runs on. */
  const RUNS = /^(command|commands|argv|run|script|shell|code|cmd|line|exec|tool|arguments|program|host|to_host|host_id)$/
  const OPS: Record<string, Rule> = {
    host_exec: EXEC, host_exec_pinned: EXEC,
    host_mcp_call: MCP,
    trigger_create: CHECK, trigger_update: CHECK, trigger_test: CHECK_TEST,
  }
  const SESSION: Rule = { rule: 'session', why: 'an engine session on that machine loads the hooks there itself' }
  const MANAGES: Rule = { rule: 'none', why: 'reads or manages a host, a run or a record: no line of the caller runs' }
  for (const n of ['task_create', 'task_start', 'session_start', 'topic_create', 'topic_members', 'task_transfer', 'task_move', 'subagent_run', 'router_create']) OPS[n] = SESSION
  for (const n of ['host_profile_get', 'host_get', 'host_exec_read', 'host_exec_stop', 'host_exec_list', 'host_mcp_list', 'host_mcp_tools', 'host_mcp_result', 'host_daemon_update', 'host_bridge_token_rotate', 'secret_list', 'workspace_providers']) OPS[n] = MANAGES
  Object.assign(OPS, {
    host_http: { rule: 'open', doc: '`host_http` (a request to a service there, no command)' },
    host_copy: { rule: 'open', doc: '`host_copy` (it writes a file there' },
    mcp_read: { rule: 'open', doc: '`mcp_read` (from elsewhere it reaches the main machine' },
    mcp_call: { rule: 'none', why: 'no session on another host may call it (remote: deny), and the caller\'s own hooks are the machine\'s' },
    approval_request: { rule: 'none', why: 'the command is text a person reads; nothing runs it' },
    password_use: { rule: 'none', why: 'the command is text a person reads; nothing runs it' },
    thread_benchmark: { rule: 'none', why: '`run` names a count of one node, not a command' },
    usage_watch: { rule: 'none', why: '`code` is an error code to look for' },
  } satisfies Record<string, Rule>)
  const taking = listOps({ includeDeprecated: true })
    .map((op) => ({ name: op.name, keys: Object.keys((opInputJsonSchema(op) as { properties?: Record<string, unknown> }).properties ?? {}).filter((k) => RUNS.test(k)) }))
    .filter((o) => o.keys.length > 0)

  it('says how that machine\'s guards reach it', () => {
    const missing = taking.filter((o) => !Object.hasOwn(OPS, o.name)).map((o) => `${o.name} (${o.keys.join(', ')})`)
    expect(missing, 'a new operation runs something on a machine: send it through a path that asks that machine\'s guards (host-guards-core.ts), or say here why nothing is asked').toEqual([])
    const names = new Set(taking.map((o) => o.name))
    expect(Object.keys(OPS).filter((n) => !names.has(n)), 'gone operations').toEqual([])
    for (const [name, r] of Object.entries(OPS)) holds(name, r)
    expect(read('src/ops/mcp.ts')).toMatch(/name: 'mcp_call'[\s\S]*?remote: 'deny'/)
  })
})

describe('every command of the daemon that runs a process there or hands it data', () => {
  // The one list of them (a host the person revoked refuses each to an agent): a new one is classed there, and then here.
  const COMMANDS: Record<string, Rule> = {
    'exec.run': EXEC, 'mcp.call': MCP, 'triggers.test': CHECK_TEST, 'triggers.run': CHECK, 'workspace.runScript': SCRIPT,
    'exec.script': { rule: 'open', doc: '`exec.script`' }, 'http.request': { rule: 'open', doc: '`host_http` (a request to a service there, no command)' },
    ...Object.fromEntries(['fs.write', 'fs.writePart', 'fs.copy', 'fs.mkdir', 'fs.rename', 'fs.rm', 'transfer.apply', 'transfer.fetch'].map((c) => [c, { rule: 'open', doc: '`host_copy` (it writes a file there' } satisfies Rule])),
    ...Object.fromEntries(['mcp.tools', 'git.commitStart', 'workspace.create', 'turns.restore', 'vscode.ensure', 'stream.open', 'taskdir.ensure', 'service.update', 'engine.signIn'].map((c) => [c, { rule: 'none', why: 'a fixed program of Walnut\'s or a person\'s own click: no line of an agent' } satisfies Rule])),
  }
  it('says how that machine\'s guards reach it', () => {
    expect([...REVOKED_PERSON_ONLY_COMMANDS].sort()).toEqual(Object.keys(COMMANDS).sort())
    for (const [name, r] of Object.entries(COMMANDS)) holds(name, r)
  })
})

describe('inside the daemon', () => {
  const files = DAEMON_SOURCE_FILES.filter((f) => /^src\/.+\.ts$/.test(f))

  it('every shell started on a line an agent can write asks first', () => {
    // own-walnut-first.test.ts holds the list of every shell line of the daemon; those marked `own` run an agent's line.
    const sites = [...read('tests/providers/own-walnut-first.test.ts').matchAll(/\{ file: '([^']+)', has: .*?side: 'own', (?:screen: '(\w+)'|\.\.\.HOST_EXEC_JUDGE)/g)].map((m) => ({ file: m[1]!, screen: m[2] ?? 'judged' }))
    const ASKED: Record<string, Rule> = {
      'src/providers/host-exec-line.ts': EXEC, 'src/providers/host-mcp-core.ts': MCP, 'src/providers/trigger-check-core.ts': CHECK, 'src/providers/workspace-core.ts': SCRIPT,
      'src/providers/daemon-session-start.ts': { rule: 'session', why: 'an engine session: it loads that machine\'s hooks itself' },
    }
    expect(sites.length).toBeGreaterThanOrEqual(8)
    for (const s of sites.filter((x) => x.screen !== 'wrapper')) {
      expect(Object.keys(ASKED), `${s.file} runs an agent's line: ask the guards there`).toContain(s.file)
      holds(s.file, ASKED[s.file]!)
    }
  })

  it('the daemon hands its guards to each of them, and no check runs past them', () => {
    const main = read('src/providers/daemon-standalone.ts')
    for (const made of ['createHostExec({\n  guards: (home) => hostGuards(home),', 'createHostMcp({\n  guards: (home) => hostGuards(home),', 'createDaemonHostServices({ lineRefused: lineRefusedBy((home) => hostGuards(home))', 'createDaemonTriggerRuns({ judge: hostTriggerJudge, lineRefused: (...a) => lineRefusedBy(checkGuards)(...a)']) expect(main).toContain(made)
    expect(read('src/providers/daemon-host-services.ts')).toContain('\n    lineRefused,\n')
    // Each call of the check runner: a check (behind guardStop), or one of Walnut's own fixed probes, or the guards' own runner.
    const calls = files.flatMap((f) => read(f).split('\n').filter((l) => l.includes('runCheckProcess(') && !/^\s*(\/\/|\*|export function)/.test(l)).map((l) => `${f}: ${l.trim()}`))
    const known = [/daemon-trigger-runs\.ts: const running = stopped \?\? runCheckProcess\(/, /daemon-trigger-commands\.ts: const proc = stopped \?\? await runCheckProcess\(/, /run: HOST_SHELL_CONTROL/, /daemon-trigger-runs\.ts: return await runCheckProcess\(\{ run: check, timeoutSeconds: SIGN_IN_PROBE_TIMEOUT_S/]
    expect(calls.filter((c) => !known.some((k) => k.test(c)))).toEqual([])
  })

  it('only Walnut\'s own programs skip them, each named here', () => {
    const own = ['src/core/leader/switch/peer.ts', 'src/core/standby/remote-apply.ts', 'src/providers/daemon-net-update-io.ts', 'src/providers/local-daemon.ts']
    const sources = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).map((f) => `src/${f}`)
    const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    expect(sources.filter((f) => /\bwalnutOwn\b(?!\?)/.test(code(f))).sort()).toEqual([...own, 'src/providers/host-exec-core.ts'].sort())
    // A new sender of exec.run is an agent's line (host-exec.ts, which names what the caller wrote) or one of those.
    // Every file that names the command at all: its senders, and those that only list it.
    const lists = ['src/core/session-channel/door-daemon.ts', 'src/providers/daemon-drain-resend.ts', 'src/providers/daemon-standalone.ts', 'src/providers/ephemeral-session-gate.ts', 'src/providers/service-set-hold.ts']
    expect(sources.filter((f) => /['"`]exec\.run['"`]/.test(code(f))).sort()).toEqual(['src/core/hosts/host-exec.ts', ...own, ...lists].sort())
    expect(read('src/core/hosts/host-exec.ts')).toContain('asked: { ...(hasArgv ?')
  })
})
