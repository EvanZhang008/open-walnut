import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants())
import { selectClaudeLaunchMode, managedModePresent } from '../../src/providers/claude-launch-mode.js'
import { implicitMode } from '../../src/providers/spawn-template.js'
import { readEngineSettings, type EngineSettingsView } from '../../src/core/agents/engine-settings-service.js'
import '../../src/ops/index.js'
import { walnutCoordinationAllowRules } from '../../src/providers/claude-walnut-allow.js'

async function view(files: Record<string, unknown>): Promise<EngineSettingsView> {
  return readEngineSettings('claude', '__local__', {
    read: async p => p in files ? Buffer.from(JSON.stringify(files[p])) : null,
    writeAtomic: async () => { throw new Error('Unexpected write') },
  }, { cwd: '/work/repo' })
}

describe('Claude launch permission default', () => {
  it('uses Auto only when no engine setting names a default and the engine supports it', async () => {
    const empty = await view({})
    expect(selectClaudeLaunchMode(empty, '2.1.355')).toEqual({ mode: 'auto', source: 'fallback', cli: 'auto' })
    for (const version of [undefined, '1.0.1', '2.1.198']) {
      expect(selectClaudeLaunchMode(empty, version)).toEqual({ mode: 'default', source: 'engine' })
    }
  })
  // 2027-02-16: Auto's check becomes the server's alone. Walnut's own default gives way to asking where
  // it cannot run; the day before nothing changes but the word of it. A mode someone set stays theirs.
  it('the Auto fallback gives way where its check cannot run, and says why before and after', async () => {
    const empty = await view({})
    const at = Date.UTC(2027, 1, 16, 18)
    const old = { reason: 'cli_too_old', version: '2.1.330' }
    expect(selectClaudeLaunchMode(empty, '2.1.330', { now: at - 1 })).toEqual({ mode: 'auto', source: 'fallback', cli: 'auto', autoLimit: { ...old, active: false } })
    expect(selectClaudeLaunchMode(empty, '2.1.330', { now: at })).toEqual({ mode: 'default', source: 'fallback', cli: 'default', autoLimit: { ...old, active: true } })
    expect(selectClaudeLaunchMode(empty, '2.1.355', { now: at })).toEqual({ mode: 'auto', source: 'fallback', cli: 'auto' })
    expect(selectClaudeLaunchMode(empty, '2.1.355', { now: at, model: 'gpt-6.2-sol' })).toEqual({ mode: 'default', source: 'fallback', cli: 'default', autoLimit: { reason: 'other_model', active: true } })
    // The settings' own model counts when the start names none, and never over one it names.
    const gpt = await view({ '~/.claude/settings.json': { model: 'gpt-6.2-sol' } })
    expect(selectClaudeLaunchMode(gpt, '2.1.355', { now: at }).mode).toBe('default')
    expect(selectClaudeLaunchMode(gpt, '2.1.355', { now: at, model: 'opus' }).mode).toBe('auto')
    const auto = await view({ '~/.claude/settings.json': { permissions: { defaultMode: 'auto' } } })
    expect(selectClaudeLaunchMode(auto, '2.1.330', { now: at })).toEqual({ mode: 'auto', source: 'settings', autoLimit: { ...old, active: true } })
    const plan = await view({ '~/.claude/settings.json': { permissions: { defaultMode: 'plan' } } })
    expect(selectClaudeLaunchMode(plan, '2.1.330', { now: at })).toEqual({ mode: 'plan', source: 'settings' })
  })
  it('a host template keeps the fallback as Auto with the moment it ends, so the host decides by its own clock', async () => {
    const empty = await view({})
    const at = Date.UTC(2027, 1, 16, 18)
    for (const now of [at - 1, at]) expect(implicitMode(selectClaudeLaunchMode(empty, '2.1.330', { now })), String(now)).toEqual({ implicitModeCli: 'auto', autoUntil: at })
    expect(implicitMode(selectClaudeLaunchMode(empty, '2.1.355', { now: at }))).toEqual({ implicitModeCli: 'auto' })
    // Settings on another maker's model do not hide the old Claude Code from a start that names Claude's.
    const gpt = await view({ '~/.claude/settings.json': { model: 'gpt-6.2-sol' } })
    expect(implicitMode(selectClaudeLaunchMode(gpt, '2.1.330', { now: at }))).toEqual({ implicitModeCli: 'auto', autoUntil: at })
    expect(implicitMode(selectClaudeLaunchMode(empty, undefined))).toEqual({ implicitModeCli: null })
  })
  it.each([['plan', 'plan'], ['bypassPermissions', 'bypass'], ['default', 'default'], ['auto', 'auto'], ['manual', 'default']])('keeps the explicit engine setting %s without overriding managed policy', async (cli, mode) => {
    const saved = await view({ '~/.claude/settings.json': { permissions: { defaultMode: cli } } })
    expect(selectClaudeLaunchMode(saved, '2.1.355')).toEqual({ mode, source: 'settings' })
  })
  it('follows local project, shared project, then user settings', async () => {
    const files = {
      '~/.claude/settings.json': { permissions: { defaultMode: 'bypassPermissions' } },
      '/work/repo/.claude/settings.json': { permissions: { defaultMode: 'plan' } },
      '/work/repo/.claude/settings.local.json': { permissions: { defaultMode: 'acceptEdits' } },
    }
    expect(selectClaudeLaunchMode(await view(files), '2.1.284').mode).toBe('accept')
    delete (files as Record<string, unknown>)['/work/repo/.claude/settings.local.json']
    expect(selectClaudeLaunchMode(await view(files), '2.1.284').mode).toBe('plan')
  })
  it('leaves unreadable or unknown settings to the engine', () => {
    expect(selectClaudeLaunchMode(null, '2.1.284')).toEqual({ mode: 'default', source: 'engine' })
  })
  it('never supplies the Auto fallback over a managed default or unreadable policy', async () => {
    expect(await managedModePresent(async p => p.includes('/etc/') ? Buffer.from('{"permissions":{"defaultMode":"plan"}}') : null)).toBe(true)
    expect(await managedModePresent(async () => Buffer.from('invalid json'))).toBe(true)
    expect(await managedModePresent(async () => null)).toBe(false)
    expect(await managedModePresent(async () => Buffer.from('{}'))).toBe(true)
  })
  it('preapproves task creation and reporting through both transports without a general shell or MCP grant', () => {
    const rules = walnutCoordinationAllowRules()
    expect(rules).toContain('mcp__walnut__task_create')
    expect(rules).toContain('Bash(walnut tools call task_create:*)')
    expect(rules).toContain('mcp__walnut__task_send')
    for (const name of ['host_exec', 'secret_get', 'password_get', 'browser', 'mcp_call']) {
      expect(rules.some(rule => rule === `mcp__walnut__${name}` || rule === `Bash(walnut tools call ${name}:*)`)).toBe(false)
    }
    expect(rules).not.toContain('Bash')
    expect(rules).not.toContain('mcp__walnut__*')
  })
})
