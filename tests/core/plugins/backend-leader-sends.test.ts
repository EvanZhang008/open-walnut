/**
 * The leader's routes for a placed plugin's outward sends (plugins/backend-leader-sends.ts):
 * send/begin counts a send once under a plugin-namespaced op id, send/report records how it ended,
 * and with nothing that can count it (a copy of the data, a trial) nothing is counted and the words say nothing was sent.
 * Driven through the backend door's own answer function (answerBackendLeader), with a fake permit
 * runtime that keeps what a real one keeps: an op id begun is known afterwards.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { answerBackendLeader } from '../../../src/core/plugins/backend-leader-door.js'
import { installBackendLeaderSends, leaderCountsSends, leaderSendGate, type SendPermit } from '../../../src/core/plugins/backend-leader-sends.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'
import { closeAccountDoors, doorRefusal } from '../../../src/core/leader/switch/doors.js'
import { BACKEND_LEADER_PREFIX } from '../../../src/lib/plugin-backend-names.js'

const HOST = { hostKey: 'host-a', machineId: 'machine-a' }

interface Fake { permit: SendPermit | null; begun: string[]; reports: Array<[string, string]>; states: Map<string, string>; mayAct: boolean }

function fake(): Fake {
  const f: Fake = { permit: null, begun: [], reports: [], states: new Map(), mayAct: true }
  f.permit = {
    trial: false,
    runtime: {
      async beginSend(_kind, opId) {
        if (!f.mayAct) throw Object.assign(new Error(`write permission not held for ${opId}: no live permission`), { name: 'PermitNotHeld' })
        const known = f.states.get(opId)
        if (known) throw doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
        f.states.set(opId, 'sending')
        f.begun.push(opId)
      },
      reportSend(opId, outcome) { f.reports.push([opId, outcome]); f.states.set(opId, outcome) },
      sendStatus(opId) { return (f.states.get(opId) ?? 'free') as never },
    },
  }
  return f
}

let f: Fake
let remove: () => void

function ask(route: string, body: Record<string, unknown>, from: typeof HOST | null = HOST) {
  return answerBackendLeader(from ?? undefined, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
}

beforeEach(() => {
  f = fake()
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'acme' ? 'host-a' : null) })
  remove = installBackendLeaderSends({ permit: async () => f.permit })
})
afterEach(() => { remove(); setPluginBackendAnswers(null); closeAccountDoors(null) })

describe('send/begin', () => {
  it('counts a send once under an op id named by its plugin', async () => {
    const a = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'issue-create:t1' })
    expect(a).toEqual({ status: 200, json: { ok: true } })
    expect(f.begun).toEqual(['plugin-backend:acme:issue-create:t1'])
  })

  it('refuses a repeat of the same id as counted already, with its state, and counts nothing again', async () => {
    await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })
    const again = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })
    expect(again.status).toBe(409)
    expect(again.json).toMatchObject({ ok: false, known: 'sending', refused: 'known' })
    expect((again.json as { message: string }).message).toMatch(/never sent again.*Nothing was sent now/)
    expect(f.begun).toHaveLength(1)
  })

  it('keeps the plugins apart: the same send id of another plugin is another op', async () => {
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: () => 'host-a' })
    await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })
    const other = await ask('send/begin', { pluginId: 'beta', kind: 'plugin-fetch', opId: 'k1' })
    expect(other.status).toBe(200)
    expect(f.begun).toEqual(['plugin-backend:acme:k1', 'plugin-backend:beta:k1'])
  })

  it('says a send from that machine cannot be counted once when nothing can count it (a copy of the data), and counts nothing', async () => {
    f.permit = null
    closeAccountDoors('a copy of the data')
    const a = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })
    expect(a.status).toBe(503)
    expect((a.json as { message: string }).message).toMatch(/a test copy of your data.*cannot count a send from another machine\. Nothing was sent\.$/)
    expect(f.begun).toEqual([])
  })

  it('treats a trial like no permit', async () => {
    f.permit!.trial = true
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })).status).toBe(503)
    expect(f.begun).toEqual([])
  })

  it('a permit that holds no permission now refuses, and a later try may pass', async () => {
    f.mayAct = false
    const a = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })
    expect(a.status).toBe(503)
    expect(a.json).toMatchObject({ ok: false, refused: 'permit' })
    expect((a.json as { message: string }).message).toMatch(/Nothing was sent/)
    f.mayAct = true
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })).status).toBe(200)
  })

  it('counts only account doors and a printable, bounded send id', async () => {
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'cron-fire', opId: 'k1' })).status).toBe(400)
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'nope', opId: 'k1' })).status).toBe(400)
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch' })).status).toBe(400)
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'x'.repeat(201) })).status).toBe(400)
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'a\nb' })).status).toBe(400)
    expect(f.begun).toEqual([])
  })

  it('answers 403 and counts nothing for a host the plugin is not held on, and for a plugin held nowhere', async () => {
    const wrongHost = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' }, { hostKey: 'host-b', machineId: 'machine-b' })
    expect(wrongHost.status).toBe(403)
    const nowhere = await ask('send/begin', { pluginId: 'beta', kind: 'plugin-fetch', opId: 'k1' })
    expect(nowhere.status).toBe(403)
    const noLink = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' }, null)
    expect(noLink.status).toBe(403)
    expect(f.begun).toEqual([])
  })
})

describe('send/report', () => {
  it('records the outcome under the namespaced op id', async () => {
    await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })
    const a = await ask('send/report', { pluginId: 'acme', opId: 'k1', outcome: 'sent' })
    expect(a).toEqual({ status: 200, json: { ok: true } })
    expect(f.reports).toEqual([['plugin-backend:acme:k1', 'sent']])
    const again = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'k1' })
    expect(again.json).toMatchObject({ known: 'sent' })
  })

  it('takes only the three outcomes, and refuses a wrong host', async () => {
    expect((await ask('send/report', { pluginId: 'acme', opId: 'k1', outcome: 'maybe' })).status).toBe(400)
    expect((await ask('send/report', { pluginId: 'acme', opId: 'k1', outcome: 'sent' }, { hostKey: 'host-b', machineId: null })).status).toBe(403)
    expect(f.reports).toEqual([])
  })

  it('says so when there is no permit to record it', async () => {
    f.permit = null
    expect((await ask('send/report', { pluginId: 'acme', opId: 'k1', outcome: 'sent' })).status).toBe(503)
  })
})

// Review round 3, N2: a placement asks the send routes' own permit function before it is accepted.
describe('leaderCountsSends: the placement asks the question the send routes answer', () => {
  it('is true exactly when send/begin would count a send, and false with no permit or a trial', async () => {
    const live = fake()
    expect(await leaderCountsSends({ permit: async () => live.permit })).toBe(true)
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'q1' })).status).toBe(200)
    expect(await leaderCountsSends({ permit: async () => null })).toBe(false)
    expect(await leaderCountsSends({ permit: async () => ({ ...live.permit!, trial: true }) })).toBe(false)
    // The same answer the route gives for the same permit.
    remove()
    remove = installBackendLeaderSends({ permit: async () => null })
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'q2' })).status).toBe(503)
  })
})

// Review round 4, M1: the placement asks the gate a send really passes, and says which way it is shut.
describe('leaderSendGate: why a send from another machine cannot be counted now', () => {
  it('nothing that can count (a server on a copy of the data): isolated, never "set up the leader switch"', async () => {
    closeAccountDoors('a copy of the data')
    expect(await leaderSendGate({ permit: async () => null })).toEqual({ open: false, why: 'isolated' })
  })

  it('a trial: the move is not finished', async () => {
    const f = fake()
    expect(await leaderSendGate({ permit: async () => ({ ...f.permit!, trial: true }) })).toEqual({ open: false, why: 'trial' })
  })

  it('a permit whose doors are shut (it waits for the witnesses): waiting, though a runtime exists', async () => {
    const f = fake()
    expect(await leaderSendGate({ permit: async () => ({ ...f.permit!, open: () => false }) })).toEqual({ open: false, why: 'waiting' })
    expect(await leaderCountsSends({ permit: async () => ({ ...f.permit!, open: () => false }) })).toBe(false)
  })

  it('a permit whose doors are open: open, and exactly then send/begin counts a send', async () => {
    const f = fake()
    expect(await leaderSendGate({ permit: async () => ({ ...f.permit!, open: () => true }) })).toEqual({ open: true })
    expect((await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'gate-1' })).status).toBe(200)
  })

  it('send/begin answers with the reason in words, so a replica that is refused can say it', async () => {
    closeAccountDoors('a copy of the data')
    remove(); remove = installBackendLeaderSends({ permit: async () => null })
    const none = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'gate-2' })
    expect(none.status).toBe(503)
    expect(none.json).toMatchObject({ refused: 'no-permit', gate: 'isolated' })
    remove(); remove = installBackendLeaderSends({ permit: async () => ({ ...f.permit!, open: () => false }) })
    const shut = await ask('send/begin', { pluginId: 'acme', kind: 'plugin-fetch', opId: 'gate-3' })
    expect(shut.status).toBe(503)
    expect(shut.json).toMatchObject({ gate: 'waiting', message: expect.stringContaining('Waiting for Walnut to reach the machines that confirm it can send') })
    expect(f.begun).not.toContain('plugin-backend:acme:gate-3')
  })
})
