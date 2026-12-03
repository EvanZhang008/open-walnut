/**
 * A leader with no leader switch (the solo send ledger, leader/switch/local-sends.ts) counts its own sends of a plugin it
 * once held for another machine in the same ledger, under the same op ids (plugins/outward-send.ts), so a send that machine
 * made is never made again here when the leader takes the plugin over: the machine began the send and sent it, then the
 * network cut off its report (a one-way cut, or the machine died after sending), and the leader's own copy of the plugin
 * tries the same write from its own state. Real routes, the real solo ledger over real files in a temp home; no permit.
 * Fake plugin names only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-solo-own-sends'))

const fs = await import('node:fs')
const { answerBackendLeader } = await import('../../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../../src/core/plugins/backend-elsewhere.js')
const { noteBackendHeld, backendRecordFile, _forgetBackendRecordForTesting } = await import('../../../src/core/plugins/backend-record.js')
const { _forgetSoloSendLedgersForTest, currentSendCounter } = await import('../../../src/core/leader/switch/boot.js')
const { soloLedgerFile } = await import('../../../src/core/leader/switch/local-sends.js')
const { _resetServerRoleForTesting } = await import('../../../src/core/server-role.js')
const outward = await import('../../../src/core/plugins/outward-send.js')
const { BACKEND_LEADER_PREFIX } = await import('../../../src/lib/plugin-backend-names.js')
const { WALNUT_HOME } = await import('../../../src/constants.js')

const HOST = { hostKey: 'host-a', machineId: 'machine-a' }
/** What the machine asks the leader over the backend door (replica/leader-sends.ts does the same). */
const ask = (route: string, body: Record<string, unknown>) => answerBackendLeader(HOST, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
const state = async (opId: string) => ((await ask('send/status', { pluginId: 'acme', opId })).json as { state: string }).state
/** The leader's own copy of the plugin makes the write (its sync, from its own state). */
const leaderPush = (sendId: string, sent: string[]) =>
  outward.withOutwardSend(sendId, async () => { sent.push(sendId); return 'ok' }, { pluginId: 'acme', outcomeBy: 'result' })

let removeRoutes: () => void

/** Wait for the ledger's writes this process queued (the file is written after each change). */
async function settled(): Promise<void> {
  const counter = await currentSendCounter()
  await (counter!.runtime as unknown as { settled(): Promise<void> }).settled()
}

beforeEach(() => {
  _resetServerRoleForTesting()
  _forgetSoloSendLedgersForTest()
  fs.rmSync(backendRecordFile(), { force: true }); _forgetBackendRecordForTesting()
  fs.rmSync(soloLedgerFile(WALNUT_HOME), { force: true })
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'acme' ? 'host-a' : null) })
  removeRoutes = installBackendLeaderSends()
})
afterEach(async () => {
  removeRoutes()
  setPluginBackendAnswers(null)
  _forgetSoloSendLedgersForTest()
  fs.rmSync(backendRecordFile(), { force: true }); _forgetBackendRecordForTesting()
  fs.rmSync(soloLedgerFile(WALNUT_HOME), { force: true })
})

describe('a solo leader takes over a plugin it held for another machine', () => {
  it('the machine sent a write and its report was lost in the cut: the leader\'s own copy never makes it again', async () => {
    noteBackendHeld('acme', 'host-a')
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'acme-create:t1' })).status).toBe(200)
    // The machine sent it; its report never came. The leader takes the plugin over and its copy tries the same write.
    const sent: string[] = []
    await expect(leaderPush('acme-create:t1', sent)).rejects.toThrow(/never sent again/)
    expect(sent).toEqual([])
    expect(await state('acme-create:t1')).toBe('sending')
  })

  it('after the leader restarts too, the write is unknown and the leader\'s copy still never makes it', async () => {
    noteBackendHeld('acme', 'host-a')
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'acme-create:t2' })).status).toBe(200)
    await settled()
    _forgetSoloSendLedgersForTest()
    const sent: string[] = []
    await expect(leaderPush('acme-create:t2', sent)).rejects.toThrow(/never sent again/)
    expect(sent).toEqual([])
  })

  it('a write the leader made is counted: the machine, placed again, never makes it', async () => {
    noteBackendHeld('acme', 'host-a')
    const sent: string[] = []
    await leaderPush('acme-create:t3', sent)
    expect(sent).toEqual(['acme-create:t3'])
    expect(await state('acme-create:t3')).toBe('sent')
    await settled()
    const file = JSON.parse(fs.readFileSync(soloLedgerFile(WALNUT_HOME), 'utf8')) as unknown
    expect(JSON.stringify(file)).toContain('"host":"__local__"')
    const again = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'acme-create:t3' })
    expect(again.status).toBe(409)
    expect(again.json).toMatchObject({ known: 'sent', refused: 'known' })
  })

  it('a write the machine reported as not sent may go from the leader under the next attempt', async () => {
    noteBackendHeld('acme', 'host-a')
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'acme-create:t4' })).status).toBe(200)
    expect((await ask('send/report', { pluginId: 'acme', opId: 'acme-create:t4', outcome: 'not-sent' })).status).toBe(200)
    const sent: string[] = []
    await leaderPush('acme-create:t4', sent)
    expect(sent).toEqual(['acme-create:t4'])
    expect(await state('acme-create:t4#2')).toBe('sent')
  })
})

describe('the same action is the same send on both machines', () => {
  it('an op call asked again under its call id after the takeover is the send the machine began, never made again here', async () => {
    noteBackendHeld('acme', 'host-a')
    // The machine ran the call the leader forwarded under its call id (replica/backend-door.ts) and began its send.
    const there = outward.withActionId(outward.opCallActionId('c-1'), () => outward.actionSendId('acme-event'))
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: there })).status).toBe(200)
    // The answer was lost in the cut; the agent asks again with the same call id, and the leader runs it itself now.
    const sent: string[] = []
    await expect(outward.inActionUnlessOne(outward.opCallActionId('c-1'), () => leaderPush(outward.actionSendId('acme-event'), sent))).rejects.toThrow(/never sent again/)
    expect(sent).toEqual([])
    // Another call is another action.
    await outward.inActionUnlessOne(outward.opCallActionId('c-2'), () => leaderPush(outward.actionSendId('acme-event'), sent))
    expect(sent).toHaveLength(1)
  })

  it('only a plugin the leader once placed elsewhere runs as its call\'s action: every other one keeps a new id per send', () => {
    expect(outward.placedActionId('acme', 'call:c-3')).toBeUndefined()
    noteBackendHeld('acme', 'host-a')
    expect(outward.placedActionId('acme', 'call:c-3')).toBe('call:c-3')
    expect(outward.placedActionId('acme', undefined)).toBeUndefined()
  })

  it('a route write keeps its client op id as its action, as the machine\'s door does', () => {
    expect(outward.routeWriteActionId('POST', 'w_1')).toBe('op:w_1')
    expect(outward.routeWriteActionId('get', 'w_1')).toBeUndefined()
    expect(outward.routeWriteActionId('POST', 'bad id!')).toBeUndefined()
    const a = outward.withActionId('op:w_1', () => outward.actionSendId('acme-route'))
    expect(outward.inActionUnlessOne('op:w_1', () => outward.actionSendId('acme-route'))).toBe(a)
    // Inside an action already (the machine's door set it), the inner one keeps it.
    expect(outward.withActionId('op:w_1', () => outward.inActionUnlessOne('op:other', () => outward.actionSendId('acme-route')))).toBe(a)
  })

  it('the leader runs a plugin\'s op and its route writes inside their action (source)', async () => {
    const path = await import('node:path')
    const root = path.resolve(import.meta.dirname, '../../..')
    const api = fs.readFileSync(path.join(root, 'src/core/plugins/server-api.ts'), 'utf8')
    expect(api).toMatch(/inActionUnlessOne\(placedActionId\(pluginId, opCallActionId\(caller\?\.callId\)\), async \(\) => structuredOpResult\(await spec\.handler\(/)
    const routes = fs.readFileSync(path.join(root, 'src/web/plugin-route-dispatcher.ts'), 'utf8')
    expect(routes).toMatch(/inActionUnlessOne\(action, \(\) => router\(req, res,/)
  })
})

describe('a write an installed plugin makes with walnut.http.fetch on the leader', () => {
  it('is counted once the leader held the plugin for another machine, and only under a send id it names', () => {
    expect(outward.leaderCountsOwnWrite('acme', 'k1')).toBe(false)
    noteBackendHeld('acme', 'host-a')
    expect(outward.leaderCountsOwnWrite('acme', 'k1')).toBe(true)
    // No send id: the machine refused it, so nothing here can repeat one made there.
    expect(outward.leaderCountsOwnWrite('acme', undefined)).toBe(false)
    expect(outward.leaderCountsOwnWrite('other', 'k1')).toBe(false)
  })
})

describe('as before', () => {
  it('a plugin the leader never held for another machine sends with no count, and no ledger file is written', async () => {
    const sent: string[] = []
    await leaderPush('acme-create:t5', sent)
    await leaderPush('acme-create:t5', sent)
    expect(sent).toEqual(['acme-create:t5', 'acme-create:t5'])
    expect(fs.existsSync(soloLedgerFile(WALNUT_HOME))).toBe(false)
  })
})

/**
 * The class: a send the leader makes itself for a plugin another machine may also have run. Each code path that begins a
 * counted send directly (not through withOutwardSend, which counts in the same counter as the machine) is named here with
 * why the leader's own copy cannot make a send twice there; a new one fails until it is.
 */
const DIRECT_BEGINS: Record<string, string> = {
  'src/core/plugins/outward-send.ts': 'withOutwardSend itself: on a solo leader it counts in leaderSendCounter, the routes\' own counter',
  'src/core/cron/timer.ts': 'a routine\'s fire, the leader\'s own work: no plugin placed on another machine makes it',
  'src/core/cron/trigger-apply.ts': 'a trigger\'s fire, the leader\'s own work (a daemon\'s fire delivered into a task): no plugin placed on another machine makes it',
  'src/integrations/mail/sends.ts': 'a mail send keeps one op id on every machine (pluginSendOpId), counted by the permit; on a solo leader the machine runs mail with its own data (replica/plugin-backends.ts own mode starts empty, carryPluginData is only for the machine that led before), so the leader holds no row of a mail sent there',
}

describe('every direct begin of a counted send is classified (source)', () => {
  it('names each file that calls beginOutwardSend, and no other', async () => {
    const path = await import('node:path')
    const root = path.resolve(import.meta.dirname, '../../..')
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.name.endsWith('.ts')) {
          const code = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
          if (/\bbeginOutwardSend\(/.test(code)) found.push(path.relative(root, p).split(path.sep).join('/'))
        }
      }
    }
    walk(path.join(root, 'src'))
    expect(found.filter((f) => f !== 'src/core/leader/switch/doors.ts').sort()).toEqual(Object.keys(DIRECT_BEGINS).sort())
  })
})
