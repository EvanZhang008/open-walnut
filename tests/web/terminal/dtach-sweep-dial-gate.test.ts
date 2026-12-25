/**
 * The terminal orphan sweep honours the link's dial gate (src/core/hosts/link.ts dialRefusal; drill
 * round 4, R4-1). The sweep runs on every terminal reaper pass and reaches each configured host over
 * ssh. A host removed in Settings that ~/.ssh/config also names comes back as a found host waiting for
 * the yes, with its sessions' records still here, and the sweep kept a waiting host that had sessions:
 * every pass ssh-ed the host the person removed. A host turned off was swept too.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({ reached: [] as string[], hosts: {} as Record<string, unknown>, extra: {} as Record<string, unknown>, sessions: [] as Array<Record<string, unknown>> }))

vi.mock('../../../src/web/terminal/host-shell.js', () => ({
  hostLinkRunsScripts: async () => false,
  runOnTerminalHost: async (host: string | undefined) => {
    state.reached.push(host ?? '__local__')
    return { code: 0, stdout: 'OWNER:\n', stderr: '' }
  },
}))
vi.mock('../../../src/core/session-tracker.js', () => ({ listSessions: async () => state.sessions, sessionStoreView: async () => state.sessions }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: state.hosts, ...state.extra }) }))
vi.mock('../../../src/web/terminal/terminal-manager.js', () => ({ terminalManager: { isViewing: () => false, liveSlots: () => [] } }))

import { reapOrphanDtach } from '../../../src/web/terminal/dtach-lifecycle.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

beforeEach(() => {
  state.reached = []
  state.extra = {}
})

describe('terminal orphan sweep: no ssh to a host Walnut does not reach', () => {
  it('sweeps a host on; skips one turned off and a removed host back as a found host, even with sessions there', async () => {
    state.hosts = {
      'on-box': { hostname: 'on-box.invalid', enabled: true },
      'off-box': { hostname: 'off-box.invalid', enabled: false },
      'gone-box': { hostname: 'gone-box.invalid', discovered: true, connect: 'ask', enabled: false },
    }
    state.sessions = [
      { claudeSessionId: 's-gone', host: 'gone-box', process_status: 'stopped' },
      { claudeSessionId: 's-off', host: 'off-box', process_status: 'idle' },
    ]
    await reapOrphanDtach({ remoteHosts: true })
    expect(state.reached).toContain('on-box')
    expect(state.reached).not.toContain('off-box')
    expect(state.reached).not.toContain('gone-box')
  })

  it('leaves out a host no longer in config, whatever session records still name it', async () => {
    // 2026-12-24: two removed hosts, each still named by old sessions, failed as "Unknown host" on every pass.
    state.hosts = { 'on-box': { hostname: 'on-box.invalid', enabled: true } }
    state.sessions = [{ claudeSessionId: 's-removed', host: 'removed-box', process_status: 'stopped' }]
    await reapOrphanDtach({ remoteHosts: true })
    expect(state.reached.sort()).toEqual(['__local__', 'on-box'])
  })

  it('never sweeps the leading machine\'s own row over ssh, whatever session still names it: this machine is swept as local', async () => {
    // hosts/own-host-row.ts: after a switch the new leader's config keeps a row for its own machine.
    state.hosts = { 'on-box': { hostname: 'on-box.invalid' }, 'cloud-box': { hostname: 'cloud-box.invalid' } }
    state.extra = OWN_ROW_ON
    state.sessions = [{ claudeSessionId: 's-own', host: 'cloud-box', process_status: 'idle' }]
    await asMachine('machine-b', () => reapOrphanDtach({ remoteHosts: true }))
    expect(state.reached).toContain('on-box')
    expect(state.reached).not.toContain('cloud-box')
    // On another machine the row is a host like any other.
    state.reached = []
    await asMachine('machine-a', () => reapOrphanDtach({ remoteHosts: true }))
    expect(state.reached).toContain('cloud-box')
  })
})
