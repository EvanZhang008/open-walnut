/**
 * What a Codex start that names no mode runs in (codex-launch-mode.ts): the host's own config.toml,
 * else `session.codex_default_mode`, else a preset that asks, never full access nobody chose.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-codex-launch-mode'))

/** Another host's files, by host; an Error is a link that failed. */
const remoteToml = new Map<string, string | Error | [failsFirst: string, then: string]>()
vi.mock('../../src/core/daemon-file-reader.js', () => ({
  DaemonFileReader: class {
    constructor(private host: string) {}
    async readFileBytes(): Promise<Buffer | null> {
      const held = remoteToml.get(this.host)
      if (Array.isArray(held)) { remoteToml.set(this.host, held[1]); throw new Error(held[0]) }
      if (held instanceof Error) throw held
      return held === undefined ? null : Buffer.from(held)
    }
  },
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { recordedSessionMode } from '../../src/core/sessions/acp-recorded-mode.js'
import { ENGINE_REGISTRY } from '../../src/core/agents/engine-registry.js'
import { carriedPermission } from '../../src/core/sessions/carried-permission.js'
import { chosenCodexPreset, resolveCodexLaunchMode, unnamedAcpStartMode } from '../../src/providers/codex-launch-mode.js'

let home: string
const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME }

async function writeToml(content: string, dir = path.join(home, '.codex')): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'config.toml'), content)
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-launch-mode-'))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  remoteToml.clear()
})

afterEach(async () => {
  process.env.HOME = saved.HOME
  if (saved.CODEX_HOME === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved.CODEX_HOME
  await fs.rm(home, { recursive: true, force: true })
})

describe('a Codex start that names no mode', () => {
  it('asks when nobody chose a permission, here and on another host', async () => {
    const asks = { preset: 'agent', mode: 'default', source: 'fallback' }
    expect(await resolveCodexLaunchMode(undefined)).toEqual(asks)
    await writeToml('model = "gpt-6"\n[projects."/tmp/x"]\nsandbox_mode = "danger-full-access"\n')
    expect(await resolveCodexLaunchMode('__local__')).toEqual(asks)
    expect(await resolveCodexLaunchMode('devbox')).toEqual(asks)
  })

  it('keeps what config.toml says', async () => {
    const cases: Array<[string, string, string]> = [
      ['approval_policy = "on-request"\nsandbox_mode = "danger-full-access"\n', 'agent-full-access', 'bypass'],
      ['sandbox_mode = "workspace-write"\n', 'agent', 'default'],
      ['sandbox_mode = "read-only"\n', 'read-only', 'default'],
      ['approval_policy = "never"\n', 'agent-full-access', 'bypass'],
    ]
    for (const [toml, preset, mode] of cases) {
      await writeToml(toml)
      expect(await resolveCodexLaunchMode(undefined), toml).toEqual({ preset, mode, source: 'settings' })
    }
  })

  it('reads CODEX_HOME, where Codex itself reads', async () => {
    await writeToml('sandbox_mode = "read-only"\n')
    await writeToml('sandbox_mode = "danger-full-access"\n', path.join(home, 'elsewhere'))
    process.env.CODEX_HOME = path.join(home, 'elsewhere')
    expect((await resolveCodexLaunchMode(undefined)).preset).toBe('agent-full-access')
  })

  it("another host's own config.toml decides there, never this machine's", async () => {
    await writeToml('sandbox_mode = "danger-full-access"\n')
    remoteToml.set('devbox', 'sandbox_mode = "read-only"\n')
    expect((await resolveCodexLaunchMode('devbox')).preset).toBe('read-only')
    expect((await resolveCodexLaunchMode('other')).preset).toBe('agent')
  })

  it("Walnut's own setting applies where config.toml names nothing, and only a known value of it", async () => {
    await updateConfig({ session: { codex_default_mode: 'agent-full-access' } })
    const full = { preset: 'agent-full-access', mode: 'bypass', source: 'walnut' }
    expect(await resolveCodexLaunchMode(undefined)).toEqual(full)
    expect(await resolveCodexLaunchMode('devbox')).toEqual(full)
    remoteToml.set('devbox', 'sandbox_mode = "workspace-write"\n')
    expect((await resolveCodexLaunchMode('devbox')).preset).toBe('agent')
    await updateConfig({ session: { codex_default_mode: 'bogus' as never } })
    expect((await resolveCodexLaunchMode(undefined)).source).toBe('fallback')
  })

  it('a host whose file cannot be read asks, unless Walnut\'s own setting names a preset', async () => {
    remoteToml.set('devbox', new Error('link down'))
    expect(await resolveCodexLaunchMode('devbox')).toEqual({ preset: 'agent', mode: 'default', source: 'fallback', degraded: true })
  })

  it('a start reads a host that did not answer once more, before Walnut\'s own setting applies', async () => {
    await updateConfig({ session: { codex_default_mode: 'agent-full-access' } })
    remoteToml.set('devbox', ['link down', 'sandbox_mode = "read-only"\n'])
    expect(await chosenCodexPreset('devbox', { retry: true })).toEqual({ preset: 'read-only', source: 'settings' })
  })
})

describe('the mode an unnamed ACP start is given', () => {
  it('is one that asks for Codex; a new engine is listed here with what it starts in', () => {
    const acp = [...ENGINE_REGISTRY.values()].filter((e) => e.runtimeKind === 'acp').map((e) => e.id)
    expect(acp.filter((id) => unnamedAcpStartMode(id) !== 'bypass')).toEqual(['codex'])
    // Walnut's own chat starts turns with nobody there to say yes.
    expect(unnamedAcpStartMode('codex', 'main:chat')).toBe('bypass')
  })
})

describe('a session that started asking stays so', () => {
  it('its unchosen default reads as default from the preset on its record, so a resume or a switch never carries bypass', () => {
    expect(recordedSessionMode({ engine: 'codex', mode: 'default', acpConfig: { mode: 'agent' } })).toEqual({ mode: 'default', chosen: false })
    expect(recordedSessionMode({ engine: 'codex', mode: 'default', acpConfig: { mode: 'read-only' } })).toEqual({ mode: 'default', chosen: false })
    // An old record with no asking preset of its own, and one in full access, stay as they ran.
    expect(recordedSessionMode({ engine: 'codex', mode: 'default' })).toEqual({ mode: 'bypass', chosen: false })
    expect(recordedSessionMode({ engine: 'codex', mode: 'default', acpConfig: { mode: 'agent-full-access' } })).toEqual({ mode: 'bypass', chosen: false })
    expect(recordedSessionMode({ engine: 'codex', mode: 'bypass', acpConfig: { mode: 'agent-full-access' } })).toEqual({ mode: 'bypass', chosen: true })
  })
})

describe('the permission a switch or a move carries is never wider than the session ran in', () => {
  const asked = { engine: 'codex', mode: 'default', acpConfig: { mode: 'agent' }, acpStartMode: 'agent' } as const

  it('to another ACP engine: one that asked asks on, one in full access or unnamed takes the engine\'s own', async () => {
    for (const engine of [...ENGINE_REGISTRY.values()].filter((e) => e.runtimeKind === 'acp' && e.id !== 'codex').map((e) => e.id)) {
      expect(await carriedPermission(asked, engine, '__local__'), engine).toEqual({ mode: 'default' })
    }
    expect(await carriedPermission({ engine: 'codex', mode: 'default' }, 'gemini', '__local__')).toEqual({})
  })

  it('to Claude Code: a mode nobody named leaves it to Claude Code\'s settings', async () => {
    expect(await carriedPermission(asked, 'claude', '__local__')).toEqual({})
    expect(await carriedPermission({ ...asked, modeChosen: true }, 'claude', '__local__')).toEqual({ mode: 'default' })
  })

  it('Codex to another host: the narrower of what it ran in and what that host\'s config.toml says', async () => {
    remoteToml.set('wide', 'sandbox_mode = "danger-full-access"\n')
    remoteToml.set('strict', 'sandbox_mode = "read-only"\n')
    expect(await carriedPermission(asked, 'codex', 'wide')).toEqual({ codexPreset: 'agent' })
    expect(await carriedPermission(asked, 'codex', 'strict')).toEqual({ codexPreset: 'read-only' })
    expect(await carriedPermission({ ...asked, acpConfig: { mode: 'read-only' }, acpStartMode: 'read-only' }, 'codex', 'bare')).toEqual({ codexPreset: 'read-only' })
    // An older record with no preset ran in full access: it keeps it, unless that host says less.
    expect(await carriedPermission({ engine: 'codex', mode: 'default' }, 'codex', 'bare')).toEqual({ codexPreset: 'agent-full-access' })
    expect(await carriedPermission({ engine: 'codex', mode: 'default' }, 'codex', 'strict')).toEqual({ codexPreset: 'read-only' })
  })

  it('a session set back to asking in its own control asks on every engine, though its record says bypass', async () => {
    const tightened = { engine: 'codex', mode: 'bypass', acpConfig: { mode: 'agent' }, acpStartMode: 'agent-full-access' } as const
    for (const engine of ['claude', 'gemini'] as const) expect(await carriedPermission(tightened, engine, '__local__'), engine).toEqual({ mode: 'default' })
    expect(await carriedPermission(tightened, 'codex', 'bare')).toEqual({ mode: 'default', codexPreset: 'agent' })
    // Plan turned on and off since leaves the record's mode 'default' and unchosen: still what was picked.
    expect(await carriedPermission({ ...tightened, mode: 'default', modeChosen: false }, 'claude', '__local__')).toEqual({ mode: 'default' })
    const loosened = { engine: 'codex', mode: 'default', modeChosen: true, acpConfig: { mode: 'agent-full-access' }, acpStartMode: 'agent' } as const
    expect(await carriedPermission(loosened, 'codex', 'bare')).toEqual({ mode: 'bypass', codexPreset: 'agent-full-access' })
  })

  it('Plan turned on in a session names no permission: the new host\'s read-only still applies, and Plan goes along', async () => {
    remoteToml.set('strict', 'sandbox_mode = "read-only"\n')
    const full = { engine: 'codex', acpConfig: { mode: 'agent-full-access' }, acpStartMode: 'agent-full-access' } as const
    expect(await carriedPermission({ ...full, mode: 'plan', modeChosen: false }, 'codex', 'strict')).toEqual({ mode: 'plan', codexPreset: 'read-only' })
    expect(await carriedPermission({ ...full, mode: 'default', modeChosen: false }, 'codex', 'strict')).toEqual({ codexPreset: 'read-only' })
  })

  it('a preset picked for the session goes along exactly, on any host', async () => {
    remoteToml.set('wide', 'sandbox_mode = "danger-full-access"\n')
    remoteToml.set('strict', 'sandbox_mode = "read-only"\n')
    expect(await carriedPermission({ ...asked, acpConfig: { mode: 'read-only' } }, 'codex', 'wide')).toEqual({ mode: 'default', codexPreset: 'read-only' })
    expect(await carriedPermission({ engine: 'codex', mode: 'bypass', modeChosen: true, acpConfig: { mode: 'agent-full-access' }, acpStartMode: 'agent-full-access' }, 'codex', 'strict'))
      .toEqual({ mode: 'bypass', codexPreset: 'agent-full-access' })
  })
})

it('every mirror of Codex\'s Plan onto a record keeps whether its permission was chosen', async () => {
  for (const file of ['src/providers/acp-session.ts', 'src/core/sessions/session-extras.ts']) {
    const text = await fs.readFile(path.resolve(import.meta.dirname, '../..', file), 'utf8')
    const mirrors = [...text.matchAll(/modeChosen: record\.modeChosen === true[^,}]*/g)].map((m) => m[0].trim())
    expect(mirrors.length, file).toBeGreaterThan(0)
    for (const m of mirrors) expect(m, file).toBe('modeChosen: record.modeChosen === true')
  }
})
