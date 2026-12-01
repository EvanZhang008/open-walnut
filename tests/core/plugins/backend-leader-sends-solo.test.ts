/**
 * A leader with no leader switch counts a placed plugin's sends itself (leader/switch/local-sends.ts): the routes of
 * plugins/backend-leader-sends.ts, driven through the backend door's own answer function, with the counter boot.ts
 * mounts for a home with no permit (currentSendCounter), over real files in a temp home. No fake permit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { answerBackendLeader } from '../../../src/core/plugins/backend-leader-door.js'
import { installBackendLeaderSends, leaderSendGate, placementSendGate } from '../../../src/core/plugins/backend-leader-sends.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'
import { _forgetSoloSendLedgersForTest, closeSoloSendLedgers, currentSendCounter } from '../../../src/core/leader/switch/boot.js'
import { closeAccountDoors, setOutwardDoorChecker, setOutwardSender } from '../../../src/core/leader/switch/doors.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { soloLedgerFile } from '../../../src/core/leader/switch/local-sends.js'
import { BACKEND_LEADER_PREFIX } from '../../../src/lib/plugin-backend-names.js'

const HOST = { hostKey: 'host-a', machineId: 'machine-a' }
let home = ''
let remove: () => void

const ask = (route: string, body: Record<string, unknown>) => answerBackendLeader(HOST, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
const begin = (opId: string) => ask('send/begin', { pluginId: 'mail', kind: 'plugin-fetch', opId })
const state = async (opId: string) => ((await ask('send/status', { pluginId: 'mail', opId })).json as { state: string }).state
const install = () => installBackendLeaderSends({ permit: () => currentSendCounter(home) })

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-sends-routes-'))
  _forgetSoloSendLedgersForTest()
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'mail' ? 'host-a' : null) })
  remove = install()
})
afterEach(() => {
  remove()
  setPluginBackendAnswers(null)
  closeAccountDoors(null)
  setOutwardDoorChecker(null)
  setOutwardSender(null)
  delete process.env.WALNUT_ROLE
  delete process.env.WALNUT_PLACEMENT
  _resetServerRoleForTesting()
  _forgetSoloSendLedgersForTest()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('a solo leader (no leader switch) counts a placed plugin\'s sends', () => {
  it('the placement gate is open, and with no file yet: asking writes nothing', async () => {
    expect(await leaderSendGate({ permit: () => currentSendCounter(home) })).toEqual({ open: true })
    expect(await placementSendGate(['mail'], { permit: () => currentSendCounter(home) })).toBeNull()
    expect(fs.existsSync(path.join(home, 'cache'))).toBe(false)
  })

  it('a send from the host is counted once; a retry after a lost answer reads where the op stands and does not send again', async () => {
    expect((await begin('k1')).status).toBe(200)
    expect(await state('k1')).toBe('sending')
    const again = await begin('k1')
    expect(again.status).toBe(409)
    expect(again.json).toMatchObject({ known: 'sending', refused: 'known' })
    expect((await ask('send/report', { pluginId: 'mail', opId: 'k1', outcome: 'sent' })).status).toBe(200)
    expect(await state('k1')).toBe('sent')
    expect((await begin('k1')).json).toMatchObject({ known: 'sent' })
    // Another plugin's op of the same send id is another op.
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: () => 'host-a' })
    expect((await ask('send/begin', { pluginId: 'beta', kind: 'plugin-fetch', opId: 'k1' })).status).toBe(200)
  })

  it('a crash between the begin and the send: after a restart the op is unknown, never begun again', async () => {
    expect((await begin('k2')).status).toBe(200)
    const counter = await currentSendCounter(home)
    await (counter!.runtime as unknown as { settled(): Promise<void> }).settled()
    // The server restarts: nothing of this process is kept; the file is.
    _forgetSoloSendLedgersForTest()
    expect(await state('k2')).toBe('unknown')
    const again = await begin('k2')
    expect(again.status).toBe(409)
    expect(again.json).toMatchObject({ known: 'unknown', refused: 'known' })
  })

  it('the file lives in the data home\'s cache/, the leader data the standby copy carries', async () => {
    await begin('k3')
    expect(fs.existsSync(soloLedgerFile(home))).toBe(true)
    expect(path.relative(home, soloLedgerFile(home))).toBe(path.join('cache', 'solo-send-ledger.json'))
  })
})

describe('nothing counts where nothing may', () => {
  it('a server on a copy of the data (account doors closed) has no counter: the gate says isolated and nothing is written', async () => {
    closeAccountDoors('a copy of the data')
    expect(await currentSendCounter(home)).toBeNull()
    const gate = await leaderSendGate({ permit: () => currentSendCounter(home) })
    expect(gate).toEqual({ open: false, why: 'isolated' })
    const a = await begin('k4')
    expect(a.status).toBe(503)
    expect(a.json).toMatchObject({ refused: 'no-permit', gate: 'isolated' })
    expect(fs.existsSync(path.join(home, 'cache'))).toBe(false)
  })

  it('a restore drill\'s trial server (a checker with no sender) has no counter: trial', async () => {
    setOutwardDoorChecker(() => {}, () => false)
    expect(await currentSendCounter(home)).toBeNull()
    expect(await leaderSendGate({ permit: () => currentSendCounter(home) })).toEqual({ open: false, why: 'trial' })
  })
})

describe('while the permit runtime stops or starts on a real leader, the gate says wait, never "a test copy"', () => {
  it('a checker and a sender with no running permit (a stand-down, a takeover\'s restart): no counter, and the gate is waiting', async () => {
    setOutwardDoorChecker(() => { throw new Error('closed') }, () => false)
    setOutwardSender({ begin: async () => { throw new Error('stopping') }, report: () => {} })
    expect(await currentSendCounter(home)).toBeNull()
    expect(await leaderSendGate({ permit: () => currentSendCounter(home) })).toEqual({ open: false, why: 'waiting' })
    const a = await begin('k6')
    expect(a.status).toBe(503)
    expect(a.json).toMatchObject({ gate: 'waiting', message: expect.stringContaining('Waiting for Walnut') })
    expect((a.json as { message: string }).message).not.toMatch(/test copy/)
    expect(fs.existsSync(path.join(home, 'cache'))).toBe(false)
  })
})

describe('only the leader counts: a companion or a host replica never mounts a ledger or serves the routes', () => {
  for (const role of ['replica']) {
    it(`a server with WALNUT_ROLE=${role} has no counter, opens no ledger and writes nothing, whoever asks`, async () => {
      process.env.WALNUT_ROLE = role
      process.env.WALNUT_PLACEMENT = 'host'
      _resetServerRoleForTesting()
      expect(await currentSendCounter(home)).toBeNull()
      expect(await leaderSendGate({ permit: () => currentSendCounter(home) })).toMatchObject({ open: false })
      const a = await begin('k7')
      expect(a.status).toBe(503)
      expect(fs.existsSync(path.join(home, 'cache'))).toBe(false)
      const { resetSoloSendLedger } = await import('../../../src/core/leader/switch/boot.js')
      expect(await resetSoloSendLedger('human', home)).toBe('none')
    })
  }

  it('the runner that serves the counting routes starts only on a leader (server.ts), never with isFollower()', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/web/server.ts'), 'utf8')
    const at = src.indexOf('startLeaderBackendRunner({')
    expect(at).toBeGreaterThan(0)
    // The block that starts it sits under `if (!isFollower())`.
    expect(src.slice(Math.max(0, at - 700), at)).toMatch(/if \(!isFollower\(\)\)/)
    // No other file installs the counting routes.
    const installers = fs.readdirSync(path.resolve(__dirname, '../../../src/core/plugins')).filter((f) => f.endsWith('.ts') && /installBackendLeaderSends\(/.test(fs.readFileSync(path.resolve(__dirname, '../../../src/core/plugins', f), 'utf8')))
    expect(installers.sort()).toEqual(['backend-leader-sends.ts', 'backend-runner.ts'])
  })
})

describe('the experiment off: nothing changes for a leader that never placed a plugin', () => {
  it('the begin route is not served, and no file or folder is made', async () => {
    remove()
    remove = installBackendLeaderSends({ permit: () => currentSendCounter(home) }, { settlesOnly: true })
    expect((await begin('k5')).status).toBe(404)
    expect(await state('k5')).toBe('free')
    expect(fs.existsSync(path.join(home, 'cache'))).toBe(false)
  })
})

describe('R2-M2: a read that failed for a moment is no verdict', () => {
  it('the ledger is not kept as blocked: once the file reads, the next ask counts again and what the file held is known', async () => {
    const file = soloLedgerFile(home)
    fs.mkdirSync(file, { recursive: true })
    expect((await begin('k8')).status).toBe(503)
    const first = await currentSendCounter(home)
    expect(first?.runtime.sendStatus('plugin-backend:mail:k8')).toBe('free')
    fs.rmdirSync(file)
    fs.writeFileSync(file, JSON.stringify({ version: 1, ops: [{ id: 'plugin-backend:mail:old', state: 'sent', at: new Date().toISOString() }] }))
    expect(await state('old')).toBe('sent')
    expect((await begin('k9')).status).toBe(200)
  })
})

describe('R2-S3: a stopping server takes no send while its ledger ends its last writes', () => {
  it('a begin that arrives during the stop is refused (waiting), the one in flight lands once, and the next server reads it from the file', async () => {
    // The first begin's write is held at its rename, so the stop starts while it is in flight.
    const real = fsp.rename.bind(fsp)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const spy = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => { if (String(to).endsWith('solo-send-ledger.json')) await gate; return real(from, to) })
    try {
      const inFlight = begin('s1')
      await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 5_000, interval: 10 })
      const closing = closeSoloSendLedgers()
      // From the first moment of the stop: no counter (the route says it waits), and no second ledger opens beside the first.
      expect(await currentSendCounter(home)).toBeNull()
      const during = await begin('s1')
      expect(during.status).toBe(503)
      expect(during.json).toMatchObject({ gate: 'waiting' })
      expect((await begin('s2')).status).toBe(503)
      release()
      expect((await inFlight).status).toBe(200)
      await closing
    } finally {
      release()
      spy.mockRestore()
    }
    // The server that follows reads the file: the op begun before the stop is known, begun once; the refused one never was.
    expect(await state('s1')).toBe('unknown')
    expect((await begin('s1')).status).toBe(409)
    const ids = (JSON.parse(fs.readFileSync(soloLedgerFile(home), 'utf8')) as { ops: Array<{ id: string }> }).ops.map((o) => o.id)
    expect(ids.filter((id) => id === 'plugin-backend:mail:s1')).toHaveLength(1)
    expect(ids).not.toContain('plugin-backend:mail:s2')
  })

  it('a ledger itself takes no begin once closed, even from a route that already holds it', async () => {
    const counter = await currentSendCounter(home)
    const ledger = counter!.runtime as unknown as { beginSend(k: string, id: string): Promise<void>; close(): Promise<void> }
    const first = ledger.beginSend('plugin-fetch', 'plugin-backend:mail:c1')
    await ledger.close()
    await first
    await expect(ledger.beginSend('plugin-fetch', 'plugin-backend:mail:c2')).rejects.toThrow(/stopping/)
    await expect(ledger.beginSend('plugin-fetch', 'plugin-backend:mail:c1')).rejects.toThrow(/stopping/)
  })
})
