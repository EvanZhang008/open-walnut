/**
 * What the Transfer window says before a pick (transfer-known.ts): which machines are not connected
 * now and which engines a machine has said it lacks, from what Walnut keeps, never waiting for one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const st = vi.hoisted(() => ({
  frames: {} as Record<string, Record<string, unknown>>,
  linked: {} as Record<string, { hasCapability: (c: string) => boolean; send: (...a: unknown[]) => Promise<unknown> }>,
}))
vi.mock('../../../src/core/hosts/host-connect-action.js', () => ({ hostStatusFrame: (host: string) => st.frames[host] }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: (host: string) => st.linked[host] }))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: Object.fromEntries(Object.keys(st.frames).map((h) => [h, { hostname: `${h}.example.invalid` }])) }),
}))

import { hostAwayNow, knownAgainstTransfer } from '../../../src/core/transfer/transfer-known.js'
import { resolveHostAcpArtifacts } from '../../../src/providers/acp-host-artifacts.js'
import { hostAdapterSpec } from '../../../src/core/agents/host-adapter-spec.js'
import { _resetHostEngineCache, _seedHostEngineCache } from '../../../src/core/agents/host-engines.js'

beforeEach(() => { st.frames = {}; st.linked = {}; _resetHostEngineCache() })
afterEach(() => { _resetHostEngineCache() })

describe('hostAwayNow', () => {
  it('away is what Walnut tried and did not reach; a machine it connects to on use stays pickable', () => {
    const away: Record<string, object> = {
      'the last dial failed': { connected: false, phase: 'failed' },
      'it is dialed again and again': { connected: false, phase: 'tunnel', lastError: 'no answer' },
      'the reconnect has failed once': { connected: false, phase: 'reconnecting', lastError: 'no answer' },
      'remote hosts are off here': { connected: false, phase: 'off' },
      'only its door reaches it': { connected: false, phase: 'idle', via: 'door' },
    }
    const open: Record<string, object> = {
      connected: { connected: true, phase: 'connected' },
      'never dialed (it connects on use)': { connected: false, phase: 'idle' },
      'its turn to connect comes': { connected: false, phase: 'queued' },
      'its first connect runs': { connected: false, phase: 'upload', firstConnect: true },
      'the link dropped a moment ago': { connected: false, phase: 'reconnecting' },
      'this machine just woke': { connected: false, phase: 'reconnecting', lastError: 'This Mac just woke', lastWoke: 'This Mac just woke' },
    }
    for (const [what, s] of Object.entries(away)) expect(hostAwayNow(s as never), what).toBe(true)
    for (const [what, s] of Object.entries(open)) expect(hostAwayNow(s as never), what).toBe(false)
  })
})

describe('knownAgainstTransfer', () => {
  const hosts = [{ alias: 'box-7', name: 'Build box' }, { alias: 'attic', name: 'Attic' }]

  it('names a machine that is away and an engine that is missing by the machine\'s shown name', async () => {
    st.frames = { 'box-7': { connected: true, phase: 'connected' }, attic: { connected: false, phase: 'failed' } }
    _seedHostEngineCache('box-7', {
      claude: { installed: true, version: null, reason: null },
      codex: { installed: false, version: null, kind: 'not_installed', reason: 'codex is not installed: install it with `get codex`' },
    })
    const known = await knownAgainstTransfer(['claude', 'codex'], hosts)
    expect([...known.away]).toEqual(['attic'])
    expect(known.why('claude', 'attic')).toBe('Attic is not connected now')
    expect(known.why('codex', 'box-7')).toBe('Codex is not installed on Build box')
    expect(known.why('claude', 'box-7')).toBeNull()
  })

  it('says plainly what a host\'s own Walnut server answers when it lacks a part of its own', async () => {
    // The daemon's real line (acp-host-artifacts.ts), which carries no kind: worded there, read here.
    const no = resolveHostAcpArtifacts(hostAdapterSpec('codex')!, { artifactDir: undefined })
    const reason = no.ok ? '' : no.error.replace(/^.*? cannot run on this host: /, '')
    st.frames = { 'box-7': { connected: true, phase: 'connected' } }
    st.linked['box-7'] = { hasCapability: () => true, send: async () => ({ ok: true, engines: { codex: { installed: false, version: null, reason } } }) }
    await knownAgainstTransfer(['codex'], hosts.slice(0, 1))
    await vi.waitFor(async () => expect((await knownAgainstTransfer(['codex'], hosts.slice(0, 1))).why('codex', 'box-7'))
      .toBe('Walnut on Build box needs an update before it can run Codex'))
  })

  it('a machine that has not said is asked behind the answer, never waited for, and stays open meanwhile', async () => {
    st.frames = { 'box-7': { connected: true, phase: 'connected' } }
    let answer: (v: unknown) => void = () => {}
    const send = vi.fn(() => new Promise((r) => { answer = r }))
    st.linked['box-7'] = { hasCapability: () => true, send }
    // `send` never settles here: an answer at all is an answer that did not wait for it.
    const first = await knownAgainstTransfer(['codex'], hosts.slice(0, 1))
    expect(first.why('codex', 'box-7')).toBeNull()
    expect(first.asking).toBe(true)
    expect(first.askingOf.size).toBe(1)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    answer({ ok: true, engines: { codex: { installed: false, version: null, reason: 'codex is not installed' } } })
    await vi.waitFor(async () => {
      const next = await knownAgainstTransfer(['codex'], hosts.slice(0, 1))
      expect(next).toMatchObject({ asking: false })
      expect(next.why('codex', 'box-7')).toBe('Codex is not installed on Build box')
    })
  })
})
