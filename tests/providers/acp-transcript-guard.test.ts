/**
 * The transcript read guard on ACP engines (src/providers/acp-transcript-guard.ts): every ACP
 * engine is either guarded or says why not, Codex gets the hook with the trust Codex computes,
 * and pi's extension refuses a bulk read through the same sh + awk program.
 *
 * PRIVACY: every path is made up (/home/u, this file's own temp dir). Nothing reads a real store.
 */
import { describe, it, expect, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { SESSION_ENGINE_IDS } from '../../src/core/types.js'
import { isAcpEngine } from '../../src/core/agents/engine-registry.js'
import {
  ACP_ENGINE_GUARDS, CODEX_EXTRA_ARGS_ENV, CODEX_GUARD_KEY, codexGuardArgs, codexGuardHash, codexGuardHook, codexGuardTrust,
  guardedAdapterEnv, piGuardExtension,
} from '../../src/providers/acp-transcript-guard.js'
import { withCodexGuardHash, type CodexLaunch } from '../../src/providers/codex-app-server/launch.js'
import { TRANSCRIPT_READ_GUARD_COMMAND } from '../../src/providers/transcript-read-guard-hook.js'
import { guardedPath } from '../setup/exec-guard.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-guard-test-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('every ACP engine is judged', () => {
  it('lists each ACP engine of the registry as guarded, with how, or not, with why', () => {
    const acp = SESSION_ENGINE_IDS.filter((id) => isAcpEngine(id))
    expect(acp.length).toBeGreaterThan(5)
    const unjudged = acp.filter((id) => !(id in ACP_ENGINE_GUARDS))
    expect(unjudged, 'a new ACP engine: give it the guard through its own hooks, or say in ACP_ENGINE_GUARDS why it has none').toEqual([])
    expect(Object.keys(ACP_ENGINE_GUARDS).filter((id) => !acp.includes(id as never)), 'listed but no longer an ACP engine').toEqual([])
    for (const [id, g] of Object.entries(ACP_ENGINE_GUARDS)) expect(g.guarded ? g.how : g.why, id).toMatch(/\w{4,}.{20,}/)
    expect(ACP_ENGINE_GUARDS.codex.guarded && ACP_ENGINE_GUARDS.pi.guarded).toBe(true)
  })
})

describe('Codex', () => {
  it('computes the trust hash Codex itself reports (codex app-server hooks/list, 0.144.0 and 0.175.0)', () => {
    // Codex listed this hook (`-c hooks.PreToolUse=[{matcher="Bash",hooks=[{type="command",command="true",timeout=10}]}]`) with this currentHash.
    expect(codexGuardHash({ matcher: 'Bash', command: 'true', timeout: 10 })).toBe('sha256:07fefe99fecc83c6d493e6fb3e30dce747eb9048454616b08c3f96a6a38cd84a')
  })

  it('puts the packed guard on the app-server, trusted, and nothing when the switch is off', () => {
    const args = codexGuardArgs({})
    expect(args).toHaveLength(4)
    expect(args[0]).toBe('-c')
    expect(args[1]).toMatch(/^hooks\.PreToolUse=\[\{matcher = "Bash\|apply_patch\|mcp__\.\*", hooks = \[\{type = "command", command = "walnut_hook=/)
    // No word of the program shows in a process list.
    expect(args.join(' ')).not.toMatch(/projects|conversation/)
    expect(args[3]).toBe(`hooks.state={"${CODEX_GUARD_KEY}" = {trusted_hash = "${codexGuardHash()}"}}`)
    expect(codexGuardHook().command.length).toBeLessThan(16 * 1024)
    expect(codexGuardArgs({ WALNUT_TRANSCRIPT_READ_GUARD: '0' })).toEqual([])
  })

  it('reads the guard back from hooks/list, and a launch takes the hash Codex wants', () => {
    const list = (hook: Record<string, unknown>) => ({ data: [{ cwd: '/w', errors: [], warnings: [], hooks: [{ key: 'user:pre_tool_use:0:0', trustStatus: 'untrusted' }, hook] }] })
    expect(codexGuardTrust(list({ key: CODEX_GUARD_KEY, trustStatus: 'trusted', currentHash: 'sha256:a' }))).toEqual({ state: 'trusted' })
    expect(codexGuardTrust(list({ key: CODEX_GUARD_KEY, trustStatus: 'modified', currentHash: 'sha256:b' }))).toEqual({ state: 'untrusted', currentHash: 'sha256:b', status: 'modified' })
    expect(codexGuardTrust({ data: [{ hooks: [] }] })).toEqual({ state: 'missing' })
    expect(codexGuardTrust(null)).toEqual({ state: 'missing' })
    const launch: CodexLaunch = { command: 'codex', args: ['-c', 'model="m"', ...codexGuardArgs({}), 'app-server'], version: '0.175.0', threadConfig: {}, shell: false }
    const again = withCodexGuardHash(launch, 'sha256:b')
    expect(again.args.filter((a) => a.startsWith('hooks.state='))).toEqual([`hooks.state={"${CODEX_GUARD_KEY}" = {trusted_hash = "sha256:b"}}`])
    expect(again.args.slice(0, 4)).toEqual(launch.args.slice(0, 4))
    expect(again.args.at(-1)).toBe('app-server')
  })

  it('reaches Codex through the codex-acp adapter too', async () => {
    const env = await guardedAdapterEnv({ CODEX_PATH: '/opt/codex' })
    expect(JSON.parse(env[CODEX_EXTRA_ARGS_ENV]!)).toEqual(codexGuardArgs({}))
    // The installed adapter (the patch applied) adds them to the app-server it starts, with or without a CODEX_CONFIG.
    const dist = fs.readFileSync(path.join(__dirname, '../../node_modules/@agentclientprotocol/codex-acp/dist/index.js'), 'utf8')
    expect(dist).toContain('startCodexConnection(codexPath, void 0, [...walnutStartupArgs, ...walnutCatalogArgs, ...walnutExtraArgs()])')
    const at = dist.indexOf('function walnutExtraArgs()')
    const fn = dist.slice(at, dist.indexOf('\n}\n', at) + 2)
    const saved = process.env[CODEX_EXTRA_ARGS_ENV]
    try {
      process.env[CODEX_EXTRA_ARGS_ENV] = env[CODEX_EXTRA_ARGS_ENV]
      expect(new Function(`${fn}; return walnutExtraArgs()`)()).toEqual(codexGuardArgs({}))
      process.env[CODEX_EXTRA_ARGS_ENV] = 'not json'
      expect(new Function(`${fn}; return walnutExtraArgs()`)()).toEqual([])
    } finally {
      if (saved === undefined) delete process.env[CODEX_EXTRA_ARGS_ENV]; else process.env[CODEX_EXTRA_ARGS_ENV] = saved
    }
    expect((await guardedAdapterEnv({ CODEX_PATH: '/opt/codex', WALNUT_TRANSCRIPT_READ_GUARD: '0' }))[CODEX_EXTRA_ARGS_ENV]).toBeUndefined()
  })
})

describe('Pi', () => {
  it('runs pi through a wrapper that loads the guard extension', async () => {
    const env = await guardedAdapterEnv({ PI_ACP_PI_COMMAND: "/opt/it's pi", TMPDIR: tmp })
    const wrapper = env.PI_ACP_PI_COMMAND!
    expect(path.dirname(path.dirname(wrapper))).toBe(tmp)
    expect(fs.statSync(path.dirname(wrapper)).mode & 0o777).toBe(0o700)
    expect(fs.statSync(wrapper).mode & 0o777).toBe(0o700)
    const text = fs.readFileSync(wrapper, 'utf8')
    expect(text).toMatch(/^#!\/bin\/sh\nexec '\/opt\/it'\\''s pi' -e '[^']+\/pi-guard-[0-9a-f]{16}\.ts' "\$@"\n$/)
    expect(fs.readFileSync(text.match(/-e '([^']+)'/)![1], 'utf8')).toBe(piGuardExtension())
    expect(await guardedAdapterEnv({ PI_ACP_PI_COMMAND: '/opt/pi', TMPDIR: tmp, WALNUT_TRANSCRIPT_READ_GUARD: '0' })).toEqual({ PI_ACP_PI_COMMAND: '/opt/pi', TMPDIR: tmp, WALNUT_TRANSCRIPT_READ_GUARD: '0' })
    expect(await guardedAdapterEnv({ OTHER: '1' })).toEqual({ OTHER: '1' })
    // The worker's own env may carry the other engine's variable: each is guarded on its own.
    const both = await guardedAdapterEnv({ PI_ACP_PI_COMMAND: '/opt/pi', CODEX_PATH: '/opt/codex', TMPDIR: tmp })
    expect(both.PI_ACP_PI_COMMAND).toMatch(/pi-guarded-[0-9a-f]{16}$/)
    expect(both[CODEX_EXTRA_ARGS_ENV]).toBeTruthy()
  })

  it('never writes into a folder another user or a link holds: a fresh private one instead', async () => {
    const base = fs.mkdtempSync(path.join(tmp, 'shared-'))
    const elsewhere = fs.mkdtempSync(path.join(tmp, 'elsewhere-'))
    fs.symlinkSync(elsewhere, path.join(base, `walnut-acp-guard-${process.getuid!()}`))
    const env = await guardedAdapterEnv({ PI_ACP_PI_COMMAND: '/opt/pi', TMPDIR: base })
    const dir = path.dirname(env.PI_ACP_PI_COMMAND!)
    expect(path.dirname(dir)).toBe(base)
    expect(path.basename(dir)).toMatch(/^walnut-acp-guard-[A-Za-z0-9]{6}$/)
    expect(fs.lstatSync(dir).isSymbolicLink()).toBe(false)
    expect(fs.readdirSync(elsewhere)).toEqual([])
  })

  it('blocks a bulk read in each pi tool, with the guard reason, and lets one file and other places through', async () => {
    const file = path.join(tmp, 'ext.mjs')
    fs.writeFileSync(file, piGuardExtension())
    expect(piGuardExtension()).toContain(JSON.stringify(TRANSCRIPT_READ_GUARD_COMMAND))
    const mod = await import(pathToFileURL(file).href) as { default: (pi: unknown) => void }
    let handler: ((event: unknown, ctx: unknown) => Promise<{ block: boolean; reason: string } | undefined>) | undefined
    const saved = { HOME: process.env.HOME, PATH: process.env.PATH }
    process.env.HOME = '/home/u'
    process.env.PATH = guardedPath([], '/usr/bin:/bin')
    try {
      mod.default({ on: (name: string, fn: typeof handler) => { if (name === 'tool_call') handler = fn } })
      const call = (toolName: string, input: Record<string, unknown>) => handler!({ toolName, input }, { cwd: '/home/u/work' })
      for (const [tool, input] of [
        ['bash', { command: 'cat ~/.claude/projects/*/*.jsonl' }],
        ['grep', { pattern: 'token', path: '/home/u/.claude/projects' }],
        ['read', { path: '/home/u/.open-walnut/sessions.sqlite' }],
        ['write', { path: '/home/u/work/x.py', content: 'import glob\nfor f in glob.glob("/home/u/.claude/projects/*/*.jsonl"):\n    print(open(f).read())\n' }],
        ['edit', { path: '/home/u/work/x.py', edits: [{ oldText: 'pass', newText: 'for f in glob.glob("/home/u/.claude/projects/*/*.jsonl"):\n    print(open(f).read())' }] }],
      ] as const) {
        const out = await call(tool, input)
        expect(out?.block, `${tool} ${JSON.stringify(input)}`).toBe(true)
        expect(out!.reason).toMatch(/^Walnut refused this: .*conversation records at once/)
      }
      for (const [tool, input] of [
        ['bash', { command: 'ls ~/work && cat /home/u/.claude/projects/p/one.jsonl' }],
        ['read', { path: '/home/u/.claude/projects/p/one.jsonl' }],
        ['grep', { pattern: 'x', path: '/home/u/work' }],
        ['bash', { command: 'cat /tmp/fake/home/.claude/projects/*/*.jsonl' }],
        ['ls', { path: '/home/u/.claude/projects' }],
        // Names only, as find and ls are for Claude Code.
        ['find', { path: '/home/u/.codex/sessions', pattern: '*.jsonl' }],
        // An edit that takes such a loop out: what it leaves on disk is judged, not what it removes.
        ['edit', { path: '/home/u/work/x.py', edits: [{ oldText: 'for f in glob.glob("/home/u/.claude/projects/*/*.jsonl"):\n    print(open(f).read())', newText: 'pass' }] }],
      ] as const) {
        expect(await call(tool, input), `${tool} ${JSON.stringify(input)}`).toBeUndefined()
      }
    } finally {
      process.env.HOME = saved.HOME
      process.env.PATH = saved.PATH
    }
  })
})
