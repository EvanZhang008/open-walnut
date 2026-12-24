/**
 * A model or effort pick of a session its host runs and judges (session-controls.ts
 * applySessionModelChange, applySessionEffortChange).
 *
 * The pick is the host's row's: `cliModel`, `effort` and an agent pick's one-turn mark
 * `modelTemporary` are host fields (session-row-owner.ts). 2026-12-23: the leader carried the pick
 * out itself and wrote all three on its copy, where each write was left out as another server's.
 * A pick made while the session was stopped was lost, and an agent's one-turn switch was never
 * moved back (the host's own model restore reads the mark on the host's row).
 *
 *   on the leader  the pick is handed whole to the host (host-judged-controls.ts); only the pick
 *                  for the next Ask Walnut is kept here; a host from before the member takes the
 *                  live apply as before, and a pick no running CLI took is refused, never
 *                  answered as done
 *   on the host    the same control runs on its own row and its own CLI: its row names its own
 *                  key, which is this machine there, never a host to reach
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  judge: 'host' as 'host' | 'here',
  replica: false,
  row: null as null | Record<string, unknown>,
  reads: 0,
  updates: [] as Array<Record<string, unknown>>,
  /** The hosts this server's pool holds a link to, by the name asked. */
  linked: new Set<string>(),
  live: null as null | Record<string, unknown>,
  onHost: { model: null as unknown, effort: null as unknown },
  handed: [] as unknown[][],
  remembered: [] as unknown[][],
  heldForSpawn: [] as unknown[][],
}))

vi.mock('../../../src/core/sessions/judge-of.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/judge-of.js')>()),
  judgeOf: () => m.judge,
}))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/server-role.js')>()),
  isHostReplica: () => m.replica,
}))
// The hand-over is the double; what an older host's failed live apply answers is the real function.
vi.mock('../../../src/core/sessions/host-judged-controls.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/host-judged-controls.js')>()),
  changeModelOnHost: async (...args: unknown[]) => { m.handed.push(['model', ...args]); return m.onHost.model },
  changeEffortOnHost: async (...args: unknown[]) => { m.handed.push(['effort', ...args]); return m.onHost.effort },
}))
vi.mock('../../../src/core/sessions/ask-walnut-launch.js', () => ({
  rememberAskWalnutSessionPick: async (...args: unknown[]) => { m.remembered.push(args) },
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  // A copy, as the store gives: a write never changes a row a caller already holds.
  getSessionByClaudeId: async () => { m.reads++; return m.row ? { ...m.row } : null },
  updateSessionRecord: async (_sid: string, u: Record<string, unknown>) => {
    m.updates.push(u)
    m.row = { ...(m.row ?? {}), ...u }
    return m.row
  },
}))
vi.mock('../../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { getOrAttachLiveSession: async () => m.live ?? undefined },
  holdEffortForSpawn: (...args: unknown[]) => { m.heldForSpawn.push(args) },
}))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ isDaemonConnected: (host: string) => m.linked.has(host) }))
vi.mock('../../../src/core/host-model-catalog.js', () => ({ getHostModelCatalog: async () => null }))
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: async (host: string) => host }))
// A link that answers: the read runs as it is (the bound's own waits are remote-read-bound's tests).
vi.mock('../../../src/core/hosts/remote-read-bound.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/hosts/remote-read-bound.js')>()),
  boundHostRead: (_host: unknown, read: () => Promise<unknown>) => read(),
}))

import { SessionControlError, applySessionEffortChange, applySessionModelChange, handleSessionControlRelay } from '../../../src/core/sessions/session-controls.js'
import { PICK_VIA_COMPANION_WAIT_MS } from '../../../src/core/sessions/host-judged-controls.js'

/** A CLI that takes what it is told and reads it back. */
function liveCli(model = 'opus'): Record<string, unknown> {
  let runs = model
  return {
    applyModel: async (to: string) => { runs = to; return true },
    refreshAppliedSettings: async () => ({ model: runs }),
    applyEffort: async () => true,
    refreshEffectiveEffort: async () => 'low',
    getSettingsSnapshot: async () => ({ applied: { model: runs } }),
    getModelCatalog: async () => ({ models: [] }),
    invalidateModelCatalog: () => {},
  }
}

beforeEach(() => {
  m.judge = 'host'
  m.replica = false
  m.row = null
  m.reads = 0
  m.updates = []
  m.linked.clear()
  m.live = null
  m.onHost = { model: null, effort: null }
  m.handed = []
  m.remembered = []
  m.heldForSpawn = []
})
afterEach(() => { delete process.env.WALNUT_HOST_KEY })

describe('a pick of a session its host runs, asked of the leader', () => {
  it('is handed whole to its host, a model pick with who picked it, and its answer is the control\'s', async () => {
    m.onHost.model = { model: 'sonnet', cliModel: 'sonnet', appliedLive: false }
    m.onHost.effort = { effort: 'low', appliedLive: false, overridden: false }
    expect(await applySessionModelChange('s1', 'sonnet', { choice: 'agent' })).toEqual(m.onHost.model)
    expect(await applySessionEffortChange('s1', 'low')).toEqual(m.onHost.effort)
    expect(m.handed).toEqual([['model', 's1', 'sonnet', 'agent', undefined], ['effort', 's1', 'low', undefined]])
    // Nothing of the pick is read or written on this server's copy of the row, nor held for a spawn here.
    expect(m.reads).toBe(0)
    expect(m.updates).toEqual([])
    expect(m.heldForSpawn).toEqual([])
  })

  it('a value that is no model or no effort is refused before the host is asked', async () => {
    await expect(applySessionModelChange('s1', '  ')).rejects.toMatchObject({ statusCode: 400 })
    await expect(applySessionEffortChange('s1', 'huge')).rejects.toMatchObject({ statusCode: 400 })
    expect(m.handed).toEqual([])
  })

  it('the pick for the next Ask Walnut is kept here: not a model the CLI refused, an engine\'s own model, or Walnut\'s own switch', async () => {
    m.onHost.effort = { effort: 'low', appliedLive: true, overridden: false }
    await applySessionEffortChange('s1', 'low')
    m.onHost.model = { model: 'sonnet', cliModel: 'sonnet', appliedLive: true, effectiveModel: 'claude-sonnet-5-6' }
    await applySessionModelChange('s1', 'sonnet', { choice: 'person' })
    expect(m.remembered).toEqual([['s1', { effort: 'low' }], ['s1', { model: 'sonnet' }]])
    m.remembered = []
    // Asked not to remember it: neither pick is.
    await applySessionEffortChange('s1', 'low', { remember: false })
    // Its read-back names another model: the CLI refused or replaced the pick.
    m.onHost.model = { model: 'sonnet', cliModel: 'sonnet', appliedLive: false, effectiveModel: 'claude-opus-5-6' }
    await applySessionModelChange('s1', 'sonnet', { choice: 'person' })
    // An engine that keeps its own model answers the short shape.
    m.onHost.model = { applied: true, model: 'gpt-6' }
    await applySessionModelChange('s1', 'gpt-6', { choice: 'person' })
    // Walnut's own switch (the safeguard switch, the switch back) is nobody's pick.
    m.onHost.model = { model: 'sonnet', cliModel: 'sonnet', appliedLive: true }
    await applySessionModelChange('s1', 'sonnet', { remember: false })
    expect(m.remembered).toEqual([])
  })

  it('a host from before the member takes the live apply as before: the control goes on here', async () => {
    // Null from the hand-over (host-judged-controls.ts pickOnHost), and no row here: the control's own lookup answers.
    await expect(applySessionModelChange('s1', 'sonnet', { choice: 'person' })).rejects.toMatchObject({ statusCode: 404 })
    await expect(applySessionEffortChange('s1', 'low')).rejects.toMatchObject({ statusCode: 404 })
    expect(m.handed.map((h) => h[0])).toEqual(['model', 'effort'])
    expect(m.reads).toBe(2)
    // Its live CLI is reached through this server's handle on the session, as before the hand-over.
    m.row = { claudeSessionId: 's1', judge: 'host', host: 'devbox', process_status: 'idle', cliModel: 'opus' }
    m.linked.add('devbox')
    m.live = liveCli('opus')
    expect(await applySessionModelChange('s1', 'sonnet', { choice: 'person' })).toMatchObject({ cliModel: 'sonnet', appliedLive: true, effectiveModel: 'sonnet' })
    expect(await applySessionEffortChange('s1', 'low')).toMatchObject({ effort: 'low', appliedLive: true })
    expect(m.remembered).toEqual([['s1', { model: 'sonnet' }], ['s1', { effort: 'low' }]])
  })

  it('a host from before the member cannot keep a pick no running CLI took: refused, never answered as done', async () => {
    // This server holds a handle on a session its host runs whether or not a CLI runs there
    // (host-judged-runner.ts hands its proxy to every lookup): the apply itself says no CLI took it.
    // Written here, the pick is left out as the host's (session-tracker.ts ownedPartOf) and lost.
    const noCli = async () => { throw new Error('applyModel on devbox: no_live_session') }
    m.row = { claudeSessionId: 's1', judge: 'host', host: 'devbox', process_status: 'stopped', cliModel: 'opus' }
    m.linked.add('devbox')
    m.live = { ...liveCli('opus'), applyModel: noCli, applyEffort: noCli, getSettingsSnapshot: noCli, getModelCatalog: noCli }
    for (const pick of [() => applySessionModelChange('s1', 'sonnet', { choice: 'person' }), () => applySessionEffortChange('s1', 'low')]) {
      await expect(pick()).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_needs_update' } })
    }
    // A CLI that answers and takes nothing is the same: the pick is kept nowhere.
    m.live = { ...liveCli('opus'), applyModel: async () => false, applyEffort: async () => false }
    m.row = { ...m.row, process_status: 'idle' }
    for (const pick of [() => applySessionModelChange('s1', 'sonnet', { choice: 'person' }), () => applySessionEffortChange('s1', 'low')]) {
      await expect(pick()).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_needs_update' } })
    }
    // Its link gone since the hand-over answered, the session stopped: nothing was asked, said in the host's name.
    m.linked.clear()
    m.live = null
    m.row = { ...m.row, process_status: 'stopped' }
    await expect(applySessionModelChange('s1', 'sonnet', { choice: 'person' })).rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_reconnecting', host: 'devbox' } })
    // Never remembered for the next Ask Walnut, nor held for a spawn that runs on another server.
    expect(m.remembered).toEqual([])
    expect(m.heldForSpawn).toEqual([])
  })

  it('a running CLI on a host from before the member that did not confirm the pick may hold it: not confirmed, never "nothing changed"', async () => {
    // The session object on the host takes the value before it asks its CLI: a late answer can be a kept pick.
    const late = async () => { throw new Error('applyModel on devbox: apply_flag_settings timed out') }
    m.row = { claudeSessionId: 's1', judge: 'host', host: 'devbox', process_status: 'running', cliModel: 'opus' }
    m.linked.add('devbox')
    m.live = { ...liveCli('opus'), applyModel: late, applyEffort: late }
    for (const pick of [() => applySessionModelChange('s1', 'sonnet', { choice: 'person' }), () => applySessionEffortChange('s1', 'low')]) {
      const err = await pick().catch((e: unknown) => e) as SessionControlError
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 503, extra: { code: 'host_pick_unconfirmed' } })
      expect(err.message).not.toMatch(/timed out|needs an update/)
    }
    expect(m.remembered).toEqual([])
    expect(m.heldForSpawn).toEqual([])
  })

  it('a model the running CLI refused on a host from before the member is answered as refused, as on any session', async () => {
    m.row = { claudeSessionId: 's1', judge: 'host', host: 'devbox', process_status: 'idle', cliModel: 'opus' }
    m.linked.add('devbox')
    // It acknowledges the change and goes on running its own model.
    m.live = { ...liveCli('opus'), applyModel: async () => true }
    expect(await applySessionModelChange('s1', 'sonnet', { choice: 'person' })).toMatchObject({ cliModel: 'sonnet', appliedLive: false, effectiveModel: 'opus' })
    expect(m.remembered).toEqual([])
  })

  it('a pick the companion relays waits for the host less than the companion waits for this server', async () => {
    m.onHost.model = { model: 'sonnet', cliModel: 'sonnet', appliedLive: true }
    m.onHost.effort = { effort: 'low', appliedLive: true, overridden: false }
    // The relay's own entry (the companion's session.control command), not the option passed by hand.
    expect(await handleSessionControlRelay('model', 's1', { model: 'sonnet', choice: 'person' })).toMatchObject({ ok: true, result: m.onHost.model })
    expect(await handleSessionControlRelay('effort', 's1', { effort: 'low' })).toMatchObject({ ok: true, result: m.onHost.effort })
    expect(m.handed).toEqual([['model', 's1', 'sonnet', 'person', PICK_VIA_COMPANION_WAIT_MS], ['effort', 's1', 'low', PICK_VIA_COMPANION_WAIT_MS]])
  })
})

describe('the same pick on the server that runs the session', () => {
  it('a host applies it to the live CLI of its own row and keeps it there, with an agent pick\'s one-turn mark', async () => {
    m.judge = 'here'
    m.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    // The pool here holds this machine as '__local__' alone: no link goes by the host's own key.
    m.row = { claudeSessionId: 's1', judge: 'host', host: 'devbox', process_status: 'idle', cliModel: 'opus' }
    m.live = liveCli('opus')
    const model = await applySessionModelChange('s1', 'sonnet', { remember: false, choice: 'agent' })
    expect(model).toMatchObject({ cliModel: 'sonnet', appliedLive: true, effectiveModel: 'sonnet' })
    const effort = await applySessionEffortChange('s1', 'low', { remember: false })
    expect(effort).toMatchObject({ effort: 'low', appliedLive: true })
    expect(m.updates).toEqual([
      { cliModel: 'sonnet' },
      { modelTemporary: { from: 'opus', to: 'sonnet', by: 'agent', at: expect.any(String) } },
      { effort: 'low' },
    ])
    // The pick for the next Ask Walnut is its leader's to keep.
    expect(m.remembered).toEqual([])
    expect(m.handed).toEqual([])
  })

  it('a host keeps a pick of a stopped session on its row for the next start', async () => {
    m.judge = 'here'
    m.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    m.row = { claudeSessionId: 's1', judge: 'host', host: 'devbox', process_status: 'stopped', cliModel: 'opus' }
    expect(await applySessionModelChange('s1', 'sonnet', { remember: false, choice: 'person' })).toMatchObject({ cliModel: 'sonnet', appliedLive: false })
    expect(await applySessionEffortChange('s1', 'low', { remember: false })).toMatchObject({ effort: 'low', appliedLive: false })
    expect(m.updates).toEqual([{ cliModel: 'sonnet' }, { effort: 'low' }])
    expect(m.heldForSpawn).toEqual([['s1', 'low']])
  })

  it('the leader still reaches a session it runs on a host through that host\'s link, and says so when there is none', async () => {
    m.judge = 'here'
    m.row = { claudeSessionId: 's1', host: 'devbox', process_status: 'idle', cliModel: 'opus' }
    m.live = liveCli('opus')
    for (const pick of [() => applySessionModelChange('s1', 'sonnet', { choice: 'person' }), () => applySessionEffortChange('s1', 'low')]) {
      const err = await pick().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SessionControlError)
      expect(err).toMatchObject({ statusCode: 503, message: 'Can\'t reach devbox right now', extra: { code: 'host_reconnecting', host: 'devbox' } })
    }
    // Nothing was written for a CLI that could not be told.
    expect(m.updates).toEqual([])
  })
})
