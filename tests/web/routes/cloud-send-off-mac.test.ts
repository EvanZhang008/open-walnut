/**
 * A phone message for a session on another machine, the Mac with no way to take it: it goes to that
 * machine at once, whatever an earlier relay to the Mac may have left behind. The rule looks only at
 * where the session runs, so every state a send can be in is walked here for one host picked at will.
 *
 * Real here: the send route, its ledger and bank, the gate and the sweep. Stand-ins: the bridges (a
 * Mac that answers or not; a host that keeps what it was sent and says so).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-send-off-mac', { CLOUD_MODE: true }))

const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
const k = vi.hoisted(() => ({
  heardAt: 0, awake: true, linked: true,
  /** What the host answers a relay: 'never' = a Mac that sleeps was handed it. */
  relay: 'never' as 'never' | Record<string, unknown>,
  relayed: [] as string[], askedMac: [] as string[],
  /** What the Mac answers a question about one message; null: nothing. `told`: each question, in order. */
  mac: null as null | ((action: string, messageId: string) => Record<string, unknown>), told: [] as string[],
  /** The ids the host has, in order; `silent`: it answers nothing. */
  took: [] as string[], silent: false, hostGone: false,
  /** The CLI runs; when it does not, the host resumes it, or says why it cannot. */
  alive: true, resume: { pid: 7 } as Record<string, unknown>, resumeMs: 0, engine: undefined as string | undefined,
  /** What the host's process manager does not say it can do; `turn`: a turn runs that takes no words. */
  lacks: [] as string[], turn: false,
  /** The switch, and the engine requests the companion made with it. */
  direct: true, asked: [] as string[],
  seenAt: 0,
  /** The modes the last start named. */
  modes: undefined as unknown,
}))
class BridgeOfflineError extends Error {}
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  BridgeOfflineError,
  bridgeRequest: async (host: string, cmd: string, params: Record<string, any>) => {
    if (host === '__local__') {
      if (cmd === 'ping' && k.awake) { k.heardAt = Date.now(); return { ok: true } }
      throw new Error('timed out')
    }
    if (cmd === 'session.message' && k.hostGone) throw new BridgeOfflineError('no bridge')
    if (cmd === 'session.message') { k.relayed.push(String(params.messageId)); return k.relay === 'never' ? new Promise(() => {}) : k.relay }
    if (k.silent) throw new Error('timed out')
    if (params.engineDirect) k.asked.push(cmd)
    if (cmd === 'status') return { ok: true, exists: true, alive: k.alive, sendMarkers: true }
    if (cmd === 'bridgeResume') { k.modes = params.engineModes; await new Promise((r) => setTimeout(r, k.resumeMs)); k.alive = !!k.resume.pid; return k.resume }
    if (cmd === 'appendUserMarker') { k.took.push(String(params.messageId)); return { ok: true } }
    if (cmd === 'markers.find') return { ok: true, complete: true, ordered: true, found: (params.ids as string[]).filter((id) => k.took.includes(id)) }
    if (cmd === 'send' && k.turn) return { ok: false, reason: 'turn_active', notWritten: true, waits: 'passes' }
    if (cmd === 'send') { k.took.push(String(params.markers[0].messageId)); return { ok: true } }
    return { ok: true }
  },
  bridgeForHost: (host: string) => ({ connected: host !== '__local__' || k.linked }),
  bridgeHasCapability: (_host: string, name: string) => !k.lacks.includes(name),
  bridgeLastInbound: () => k.heardAt,
  bridgeHeardAt: () => k.heardAt,
  bridgeHosts: () => [],
  bridgeLinkId: () => 'link',
}))
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => ({
  ...(await orig<object>()),
  callPrimaryControl: async (action: string, _s: string, p: { messageId: string }) => {
    k.askedMac.push(p.messageId); k.told.push(`${action} ${p.messageId}`)
    return k.mac ? k.mac(action, p.messageId) : { ok: false, failure: { kind: 'bridge_offline' } }
  },
}))
vi.mock('../../../src/core/replica-takeover.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/replica-takeover.js')>()
  return { ...real, leaderExperimentOn: async (id: Parameters<typeof real.leaderExperimentOn>[0]) => (id === 'engine_direct' ? k.direct : real.leaderExperimentOn(id)) }
})
const ROW = { mode: 'plan', get engine() { return k.engine }, id: SID, host: 'some-other-box', hostLabel: 'Some Other Box', cwd: '/work', status: 'idle' }
vi.mock('../../../src/core/session-projection.js', async (orig) => ({
  ...(await orig<object>()),
  readSessionProjection: async () => ({ version: 1, exportedAt: new Date().toISOString(), sessions: [ROW] }),
}))
vi.mock('../../../src/core/leader/backup-leader.js', async (orig) => ({
  ...(await orig<object>()),
  getBackupLeader: async () => ({ status: () => ({ leading: [], primaryLastSeenAt: k.seenAt, takeoverMs: 60_000, restartingUntil: k.seenAt + 300_000 }) }),
}))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { MAC_RESTART_TAKES_MS, _resetMacHeardForTesting, macCannotTake } from '../../../src/core/leader/mac-heard.js'
import { flushOnce } from '../../../src/core/send-queue-sweep.js'
import { enqueueSessionSend, flushSendQueue, type BankOptions, listBankedSends, markRelayIntent, markSendOutcome, readSendOutcome } from '../../../src/core/send-queue.js'

const app = express()
app.use(express.json())
app.use('/api/v1', sessionStreamV1Router)
const send = (messageId: string, text = 'hello') => request(app).post(`/api/v1/sessions/${SID}/messages`).send({ text, messageId })
/** Held messages are ordered by the millisecond they came in. */
const aMsLater = () => { const t = Date.now(); return vi.waitUntil(() => Date.now() > t, { interval: 1 }) }
const bank = (messageId: string, o: BankOptions = {}) => enqueueSessionSend(SID, ROW.host, 'held words', messageId, null, o)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetMacHeardForTesting(50)
  k.relayed.length = 0; k.askedMac.length = 0; k.took.length = 0; k.told.length = 0; k.mac = null
  k.awake = false; k.linked = true; k.relay = 'never'; k.silent = false; k.hostGone = false; k.alive = true; k.resume = { pid: 7 }; k.resumeMs = 0; k.engine = undefined; k.lacks = []; k.turn = false; k.direct = true; k.asked.length = 0
  k.heardAt = Date.now() - 10_000; k.seenAt = Date.now() - 2_000
})

describe('the Mac leaves a ping unanswered', () => {
  it('a first send goes to the session\'s machine; the Mac is handed nothing and asked nothing', async () => {
    const r = await send('qm-mobile-a1')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toEqual({ messageId: 'qm-mobile-a1' })
    expect(k.took).toEqual(['qm-mobile-a1'])
    expect([k.relayed, k.askedMac]).toEqual([[], []])
  })

  it('an earlier message was handed to the Mac and never showed up on the machine: this one still goes', async () => {
    await markRelayIntent(SID, 'qm-mobile-b0')
    await markSendOutcome(SID, 'qm-mobile-b0', 'relayed')
    await send('qm-mobile-b1')
    expect(k.took).toEqual(['qm-mobile-b1'])
    expect(await listBankedSends()).toEqual([])
  })

  it('a relay of this very message may have reached the Mac: the machine does not have it, so it goes', async () => {
    await markRelayIntent(SID, 'qm-mobile-c1')
    await markSendOutcome(SID, 'qm-mobile-c1', 'maybe-relayed')
    await send('qm-mobile-c1')
    expect(k.took).toEqual(['qm-mobile-c1'])
    expect((await readSendOutcome(SID, 'qm-mobile-c1'))?.state).toBe('delivered-direct')
  })

  it('the Mac delivered it just before it went: the machine says so, and it is not sent again', async () => {
    await markRelayIntent(SID, 'qm-mobile-d1')
    await markSendOutcome(SID, 'qm-mobile-d1', 'maybe-relayed')
    k.took.push('qm-mobile-d1')
    const r = await send('qm-mobile-d1')
    expect(r.status).toBe(202)
    expect(k.took).toEqual(['qm-mobile-d1'])
  })

  it('held messages go in the order they were sent, the ones a relay may have carried too', async () => {
    await markRelayIntent(SID, 'qm-mobile-e1')
    await markSendOutcome(SID, 'qm-mobile-e1', 'maybe-relayed')
    await bank('qm-mobile-e1')
    await aMsLater()
    await bank('qm-mobile-e2', { provablyUnsent: true })
    await flushOnce()
    expect(k.took).toEqual(['qm-mobile-e1', 'qm-mobile-e2'])
    expect([k.relayed, k.askedMac, await listBankedSends()]).toEqual([[], [], []])
  })

  it('a stopped session is started with the words', async () => {
    k.alive = false
    expect((await send('qm-mobile-j1')).body).toEqual({ messageId: 'qm-mobile-j1' })
    expect(k.took).toEqual(['qm-mobile-j1'])
  })

  it('its session takes longer to start than the phone waits for an answer: held, and nobody is said to be waited for', async () => {
    k.alive = false; k.resumeMs = 9_500
    await markRelayIntent(SID, 'qm-mobile-j3')
    await markSendOutcome(SID, 'qm-mobile-j3', 'maybe-relayed')
    const r = await send('qm-mobile-j3')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toEqual({ messageId: 'qm-mobile-j3', queued: true })
    await vi.waitFor(() => expect(k.took).toEqual(['qm-mobile-j3']), { timeout: 10_000 })
  }, 30_000)

  it('the machine cannot start the session now: held and tried again, never told as failed', async () => {
    k.alive = false; k.resume = { error: 'its folder is gone' }
    const r = await send('qm-mobile-j2')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toMatchObject({ queued: true, waitingForName: ROW.host, heldNote: `${ROW.host} could not take it yet. Walnut keeps trying.` })
    k.resume = { pid: 7 }
    await vi.waitFor(() => expect(k.took).toEqual(['qm-mobile-j2']), { timeout: 15_000 })
  }, 30_000)

  it.each(['codex', 'goose'])('a session of %s goes there like any other, and once, also started again with the words', async (engine) => {
    k.engine = engine
    expect((await send('qm-mobile-e1')).body).toEqual({ messageId: 'qm-mobile-e1' })
    await send('qm-mobile-e1')
    k.alive = false
    expect((await send('qm-mobile-e2')).body).toEqual({ messageId: 'qm-mobile-e2' })
    expect([k.took, k.relayed, k.askedMac]).toEqual([['qm-mobile-e1', 'qm-mobile-e2'], [], []])
  })

  it('its turn runs and takes no words: held, and sent once when the turn is over', async () => {
    k.engine = 'goose'; k.turn = true
    const r = await send('qm-mobile-e3')
    expect([r.status, r.body.queued]).toEqual([202, true])
    await flushOnce()
    expect(k.took).toEqual([])
    k.turn = false
    await vi.waitFor(async () => { await flushSendQueue(ROW.host); expect(k.took).toEqual(['qm-mobile-e3']) }, { timeout: 15_000 })
    expect(await listBankedSends()).toEqual([])
  }, 30_000)

  it('the host has it from before, though it stopped since: delivered, never told as a dead session', async () => {
    k.engine = 'goose'; k.alive = false; k.resume = { ok: true, duplicate: true, pid: null }
    expect((await send('qm-mobile-e4')).body).toEqual({ messageId: 'qm-mobile-e4' })
    expect(await listBankedSends()).toEqual([])
  })

  it.each(['budget_paused', 'worker_adopting', 'turn_active', 'no_start_kept'])('a stopped session that does not take it now (%s): held, and sent when it does', async (reason) => {
    k.engine = 'goose'; k.alive = false; k.resume = { ok: false, reason, notWritten: true, error: 'not now' }
    const r = await send('qm-mobile-e5')
    expect([r.status, r.body.queued]).toEqual([202, true])
    k.resume = { pid: 7 }
    await vi.waitFor(async () => { await flushSendQueue(ROW.host); expect(k.took).toEqual(['qm-mobile-e5']) }, { timeout: 15_000 })
  }, 30_000)

  it('a turn runs that takes no words: the phone reads that, not that the machine could not take them', async () => {
    k.engine = 'goose'; k.turn = true
    expect((await send('qm-mobile-t1')).body).toMatchObject({ queued: true, waitingForName: ROW.host, heldNote: 'A turn is running in this session. Your message goes in when it ends.' })
    k.turn = false
    await flushSendQueue(ROW.host)
    expect(k.took).toEqual(['qm-mobile-t1'])
  }, 30_000)

  it('its start may have taken the words: asked about, never sent again', async () => {
    k.engine = 'goose'; k.alive = false; k.resume = { ok: false, reason: 'failed', written: 'line', error: 'no answer' }
    const { deliverDirectToHost } = await import('../../../src/core/sessions/direct-host-send.js')
    expect(await deliverDirectToHost({ host: ROW.host, sessionId: SID, text: 'hello', card: undefined, messageId: 'qm-mobile-e6', stopFence: null })).toMatchObject({ ok: false, kind: 'transport', ambiguous: true })
  })

  it('the switch off: a session of another engine is not sent past the Mac, and nothing is asked of the host as for one', async () => {
    const { mayPassMac } = await import('../../../src/core/send-direct-gate.js')
    k.engine = 'codex'; k.direct = false
    expect(await mayPassMac(SID, ROW.host)).toBe(false)
    const { deliverDirectToHost } = await import('../../../src/core/sessions/direct-host-send.js')
    // Running or stopped, its machine is asked nothing: it would say "session not found", which is not so.
    for (const alive of [true, false]) {
      k.alive = alive
      const out = await deliverDirectToHost({ host: ROW.host, sessionId: SID, text: 'hello', card: undefined, messageId: 'qm-mobile-e7', stopFence: null })
      expect(out).toMatchObject({ ok: false, kind: 'transport', ambiguous: false, notSent: true, sessionOnly: true })
    }
    expect([k.asked, k.took]).toEqual([[], []])
    k.alive = true
    k.direct = true
    await deliverDirectToHost({ host: ROW.host, sessionId: SID, text: 'hello', card: undefined, messageId: 'qm-mobile-e8', stopFence: null })
    expect(k.asked).toEqual(['status', 'send'])
  })

  it('the switch off, its machine with no Mac behind it: the words are kept for the Mac, and the phone is told so', async () => {
    k.engine = 'codex'; k.direct = false; k.alive = false; k.relay = { ok: false, error: 'no primary server connected' } as never; k.linked = false
    k.resume = { ok: false, error: `bridgeResume: session not found: ${SID}` }
    const r = await send('qm-mobile-e9')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toMatchObject({ queued: true, waitingForName: 'your Mac', heldNote: "Your Mac isn't connected right now." })
    expect((await listBankedSends()).map((op) => op.messageId)).toEqual(['qm-mobile-e9'])
    expect(k.took).toEqual([])
    // Kept, not lost: it goes in as soon as somebody may give it.
    k.direct = true; k.resume = { pid: 7 }
    await vi.waitFor(async () => { await flushSendQueue(ROW.host); expect(k.took).toEqual(['qm-mobile-e9']) }, { timeout: 15_000 })
  }, 30_000)

  it('an older process manager there cannot give another engine its words: not sent past the Mac', async () => {
    const { mayPassMac } = await import('../../../src/core/send-direct-gate.js')
    k.engine = 'codex'
    expect(await mayPassMac(SID, ROW.host)).toBe(true)
    k.lacks = ['engine-direct-v1']
    expect(await mayPassMac(SID, ROW.host)).toBe(false)
    k.engine = undefined
    expect(await mayPassMac(SID, ROW.host)).toBe(true)
  })

  it('the machine itself does not answer: held, and the phone is told it waits for that machine, not the Mac', async () => {
    k.silent = true
    const r = await send('qm-mobile-f1')
    expect(r.body).toMatchObject({ queued: true, waitingForName: ROW.host })
    k.silent = false
    await vi.waitFor(() => expect(k.took).toEqual(['qm-mobile-f1']), { timeout: 15_000 })
  }, 30_000)
})

it('the link to the Mac still looks up and is dead: two words sent then both arrive, in order, though nothing says yet that the Mac is away', async () => {
  k.linked = false; k.seenAt = Date.now() - 1_000
  expect(await macCannotTake(), 'neither its heartbeat nor its bridge says so').toBe(false)
  const [first, second] = await Promise.all([send('qm-mobile-k1'), vi.waitUntil(() => k.relayed.includes('qm-mobile-k1'), { timeout: 15_000 }).then(() => send('qm-mobile-k2'))])
  expect([first.status, second.status]).toEqual([202, 202])
  await vi.waitFor(() => expect(k.took).toEqual(['qm-mobile-k1', 'qm-mobile-k2']), { timeout: 10_000 })
  expect(await listBankedSends()).toEqual([])
}, 30_000)

it('the same, the session slow to start: the word held behind it does not go to the dead link either', async () => {
  k.linked = false; k.seenAt = Date.now() - 1_000; k.alive = false; k.resumeMs = 10_000
  const first = send('qm-mobile-l1').then((r) => r) // a request leaves only once it is waited for
  await vi.waitUntil(() => k.relayed.includes('qm-mobile-l1'), { timeout: 15_000 })
  const r = await Promise.all([first, send('qm-mobile-l2')])
  expect(r.map((x) => x.status)).toEqual([202, 202])
  await vi.waitFor(() => expect(k.took).toEqual(['qm-mobile-l1', 'qm-mobile-l2']), { timeout: 20_000 })
  expect(k.relayed, 'only the first ever met the dead link').toEqual(['qm-mobile-l1'])
}, 40_000)

it('a dead link is remembered only until the Mac is heard again', async () => {
  k.linked = false; k.seenAt = Date.now() - 1_000
  expect(await macCannotTake({ relayUnanswered: true })).toBe(true)
  expect(await macCannotTake(), 'for the sends after it too').toBe(true)
  k.heardAt = Date.now()
  expect(await macCannotTake(), 'it was back, and its bridge blinks again').toBe(false)
})

it('the machine has no bridge: the held word stays held, and nothing is left unhandled', async () => {
  k.awake = true; k.hostGone = true
  const loose: unknown[] = []
  const note = (err: unknown) => { loose.push(err) }
  process.on('unhandledRejection', note)
  await bank('qm-mobile-n1', { provablyUnsent: true })
  await flushOnce()
  await new Promise((r) => setTimeout(r, 20))
  process.off('unhandledRejection', note)
  expect([loose, k.took, (await listBankedSends()).map((b) => b.messageId)]).toEqual([[], [], ['qm-mobile-n1']])
})

it('a held word that is the first to meet the dead link is not left on it', async () => {
  k.linked = false; k.seenAt = Date.now() - 1_000
  await bank('qm-mobile-m1', { provablyUnsent: true })
  await flushOnce()
  expect([k.relayed, k.took]).toEqual([['qm-mobile-m1'], ['qm-mobile-m1']])
}, 20_000)

/**
 * The Mac's bridge is gone and it reads as away, yet the session's machine still holds a dead link to
 * it: a relay there is never answered. The words used to wait for the Mac from then on.
 */
describe('the Mac is away and the machine still has a dead link to it', () => {
  beforeEach(() => { k.linked = false; k.seenAt = Date.now() - 600_000 })

  it('the words are never handed to that link', async () => {
    const r = await send('qm-mobile-i1')
    expect(r.body).toEqual({ messageId: 'qm-mobile-i1' })
    expect([k.relayed, k.took]).toEqual([[], ['qm-mobile-i1']])
  })

  it('words handed to it earlier, and held for the Mac since, go with the next pass, the later ones behind them', async () => {
    await markRelayIntent(SID, 'qm-mobile-i2')
    await markSendOutcome(SID, 'qm-mobile-i2', 'maybe-relayed')
    await bank('qm-mobile-i2')
    await aMsLater()
    await bank('qm-mobile-i3', { provablyUnsent: true })
    await flushOnce()
    expect(k.took).toEqual(['qm-mobile-i2', 'qm-mobile-i3'])
    expect([k.askedMac, await listBankedSends()]).toEqual([[], []])
  })
})

it('the Mac falls asleep with the relay out: the machine takes the words within the phone\'s deadline', async () => {
  k.heardAt = Date.now()
  const r = await send('qm-mobile-g1')
  expect(r.body).toEqual({ messageId: 'qm-mobile-g1' })
  expect(k.relayed).toEqual(['qm-mobile-g1'])
  expect(k.took).toEqual(['qm-mobile-g1'])
}, 20_000)

it('a Mac that announced it goes is waited for only as long as a restart takes', async () => {
  k.linked = false
  expect(await macCannotTake({ hostHasNoMac: true })).toBe(false)
  k.seenAt = Date.now() - MAC_RESTART_TAKES_MS - 1
  expect(await macCannotTake({ hostHasNoMac: true })).toBe(true)
  expect(await macCannotTake(), 'only once the session\'s machine says no Mac is linked to it').toBe(false)
})

it('the Mac was shut down this moment, and the machine says so: the words go at once, no answer of the Mac is waited for', async () => {
  k.linked = false; k.seenAt = Date.now() - 1_000
  k.relay = { ok: false, error: 'session.message: no primary server connected' }
  await send('qm-mobile-o1')
  expect([k.took, k.askedMac]).toEqual([['qm-mobile-o1'], []])
})

it('a Mac that answers keeps its queue: the words go through it, never past it', async () => {
  k.awake = true
  k.relay = { ok: true, result: {} }
  await send('qm-mobile-h1')
  expect(k.relayed).toEqual(['qm-mobile-h1'])
  expect(k.took).toEqual([])
})

/**
 * The guard of the class. A road that hands a phone's words to the Mac, or holds them for it, asks
 * first whether the Mac can take them at all; a new one that does not turns this red.
 */
it('every road that relays a phone message to the Mac, or holds one for it, asks whether the Mac can take it', async () => {
  const src = path.resolve(import.meta.dirname, '../../../src')
  const roads: string[] = []
  for (const dir of ['core', 'web/routes']) {
    for (const f of await fs.readdir(path.join(src, dir), { recursive: true })) {
      if (!f.endsWith('.ts') || f === 'send-wait.ts') continue // send-wait.ts: the words, no road
      const text = (await fs.readFile(path.join(src, dir, f), 'utf-8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      if (/,\s*'session\.message',/.test(text) || /heldBy: [^,;\n]*'mac/.test(text) || /askMacToWithdraw\(op/.test(text)) {
        roads.push(`${dir}/${f}`)
        expect(text, `${dir}/${f} waits for the Mac without asking macCannotTake (core/leader/mac-heard.ts)`).toMatch(/macCannotTake\(/)
      }
    }
  }
  expect(roads.sort()).toEqual(['core/send-direct-gate.ts', 'core/send-queue-sweep.ts', 'web/routes/cloud-send-direct.ts', 'web/routes/cloud-session-send.ts'])
})

/**
 * The session's machine wrote nothing and says that only the Mac can start the session (engine-direct.ts
 * REFUSAL_WAITS): the words are the Mac's as soon as it answers, whatever it said of their id before.
 */
describe('only the Mac can start the session', () => {
  const NOT_HERE = { ok: false, reason: 'no_start_kept', notWritten: true, waits: 'primary', error: 'not known here' }
  /** The ids the Mac refuses a relay of, since it gave them back. */
  let fenced: Set<string>
  beforeEach(() => {
    k.engine = 'goose'; k.alive = false; k.resume = NOT_HERE; fenced = new Set()
    k.mac = (action, id) => {
      if (action === 'message.withdraw') { fenced.add(id); return { ok: true, result: { state: 'not-received' } } }
      fenced.delete(id)
      return { ok: true, result: { state: 'open' } }
    }
  })
  /** A pass of the host's own drain: never beside one of its clock's. */
  const pass = () => flushSendQueue(ROW.host)
  const macIsBack = () => { k.awake = true; k.heardAt = Date.now(); k.relay = { ok: true } }

  it('the phone reads that; with the Mac back the words are relayed to it, and those behind them follow in order', async () => {
    const r = await send('qm-mobile-p1')
    expect(r.body).toEqual({ messageId: 'qm-mobile-p1', queued: true, waitingFor: '', waitingForName: 'your Mac', heldNote: "Only your Mac can start this session again, and it isn't connected right now." })
    await aMsLater()
    await send('qm-mobile-p2')
    await pass()
    expect([k.took, k.relayed]).toEqual([[], []])
    macIsBack()
    await pass()
    expect([k.relayed, k.took, await listBankedSends()]).toEqual([['qm-mobile-p1', 'qm-mobile-p2'], [], []])
    expect(k.told, 'an id the Mac never gave back needs no word').toEqual([])
    for (const id of ['qm-mobile-p1', 'qm-mobile-p2']) expect((await readSendOutcome(SID, id))?.state).toBe('relayed')
  })

  it('the Mac gave the words back while its link to that machine was down: it is asked to take them again before they are relayed', async () => {
    macIsBack(); k.relay = { ok: false, error: 'no primary server connected' }
    const r = await send('qm-mobile-p3')
    expect(r.body).toMatchObject({ queued: true, waitingFor: '', heldNote: 'Only your Mac can start this session again.' })
    expect(k.told[0]).toBe('message.withdraw qm-mobile-p3')
    // Its link to that machine is still down: the words are not asked back from it again, and stay the Mac's.
    await pass(); await pass()
    expect([k.told, [...fenced]]).toEqual([['message.withdraw qm-mobile-p3', 'message.retake qm-mobile-p3'], []])
    expect((await readSendOutcome(SID, 'qm-mobile-p3'))?.state).toBe('maybe-relayed')
    k.relay = { ok: true }; k.relayed.length = 0
    await pass()
    expect([k.relayed, k.took, await listBankedSends()]).toEqual([['qm-mobile-p3'], [], []])
  })

  it('relay-only on disk before the Mac is asked, so an answer that is lost never leaves both ways open', async () => {
    macIsBack()
    await markSendOutcome(SID, 'qm-mobile-p4', 'withdrawn')
    await bank('qm-mobile-p4', { provablyUnsent: true, heldBy: 'mac-starts' })
    const { giveBackToMac } = await import('../../../src/core/send-direct-gate.js')
    k.mac = () => ({ ok: false, failure: { kind: 'bridge_offline' } })
    expect(await giveBackToMac({ sessionId: SID, messageId: 'qm-mobile-p4' })).toBe('unreachable')
    expect((await readSendOutcome(SID, 'qm-mobile-p4'))?.state).toBe('maybe-relayed')
    // The Mac lifted nothing and says so once more: the row finds its way all the same.
    k.relay = { ok: false, errorKind: 'withdrawn', error: 'given back' }
    k.mac = () => { k.relay = { ok: true }; return { ok: true, result: { state: 'open' } } }
    await pass(); await pass()
    expect([k.relayed.at(-1), k.took, await listBankedSends()]).toEqual(['qm-mobile-p4', [], []])
  })

  it('a Mac that does not know the question: the words stay the machine\'s, as before', async () => {
    macIsBack()
    k.mac = () => ({ ok: false, failure: { kind: 'error', status: 400, code: 'bad_request', message: 'Unknown control action' } })
    await markSendOutcome(SID, 'qm-mobile-p5', 'withdrawn')
    await bank('qm-mobile-p5', { provablyUnsent: true, heldBy: 'mac-starts' })
    k.resume = { pid: 7 }
    await pass()
    expect([k.relayed, k.took]).toEqual([[], ['qm-mobile-p5']])
  })

  it('the machine is told the mode the session is in by the Mac\'s own list', async () => {
    await send('qm-mobile-p6')
    expect(k.modes).toEqual({ [SID]: 'plan' })
  })
})
