/**
 * The led asks' switch turned off while the cloud companion still keeps an ask
 * (src/core/approvals/led-asks.ts, "The switch decides new asks only").
 *
 * The bug this file guards (2026-12-20): every reader of the switch answered "off" for an ask the
 * companion had already taken too. Its command's wait, consume and cancel were refused at the
 * companion's gateway and at the Mac's door, the Mac no longer relayed the id, and the phone's list
 * and answer got 503: nobody could answer the ask, and the command waited until it ran out of time.
 *
 * The rule: off, no new ask is taken; an ask already taken is served by its owner, relayed by the
 * Mac, listed and counted, and its states are still drained, until it ends. Off with nothing held,
 * every answer is as before led asks.
 *
 * Two real stores (tests/helpers/led-handback-world.ts): the companion's and the Mac's, each in a
 * module graph of its own, the companion's doors over HTTP between them, one settings file (the
 * companion reads its copy of the Mac's). The gateway's and the routes' own rule with the switch
 * off: tests/core/approvals/approval-owner-ratchet.test.ts; a real companion server:
 * tests/e2e/led-asks-companion-e2e.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { DETAIL, makeWorld, type World } from '../../helpers/led-handback-world.js'
import { LED_RELAY_OPS } from '../../../src/core/approvals/led-relay.js'

const constantsBase = createMockConstants('walnut-led-asks-switch-off')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
/** No session is told anything here: every answer is read by its command. */
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async () => ({ id: 'msg-1' })),
}))
vi.mock('../../../src/core/leader/led-asks-tell.js', () => ({
  leadsHost: async () => false,
  deliverToLedSession: async () => 'delivered',
}))
/** The companion's "come and drain" reaches no Mac here: each case drains when it says the Mac does. */
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/web/routes/v1-control-relay.js')>()),
  callPrimaryControl: async () => ({ ok: false, failure: { kind: 'unreachable' } }),
}))
const env = vi.hoisted(() => {
  const before = process.env.WALNUT_CAPABILITIES
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  return { before }
})

const KIND = 'approval-state'
const MAC_ID = 'apr-Ab3_xYz09-Qw'
/** A led ask's shape that no store holds. */
const NOT_HELD = 'apr-C1Zz3_xYz09-QwErTy'
const CONSOLE = { name: 'Console', kind: 'web' }

let w: World

beforeAll(async () => {
  w = await makeWorld({
    constants: constantsBase,
    graph: (cloud) => { vi.resetModules(); vi.doMock('../../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: cloud })) },
    setBridge: (cfg) => { bridgeCfg = cfg },
  })
  await w.drain()
  expect(w.companion.journal.macDrains(KIND)).toBe(true)
}, 120_000)

afterAll(async () => {
  if (env.before === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.before
  await w?.close()
})

beforeEach(async () => {
  await w.wipe()
})

type Ask = Awaited<ReturnType<World['ask']>>
const drained = () => w.mac.kinds.drainedV2Kinds(w.mac.drain.COMPANION_HANDOVER_HOST)
const macGet = (id: string) => request(w.macApp).get(`/api/v1/approvals/${id}`)
const macPost = (id: string, op: string, body: Record<string, unknown>) => request(w.macApp).post(`/api/v1/approvals/${id}/${op}`).send(body)
const macList = async () => ((await request(w.macApp).get('/api/v1/approvals')).body.approvals as Array<{ id: string }>).map((a) => a.id)
const hears = async () => { expect(await w.drain()).toMatchObject({ failed: 0 }) }

/** An ask the companion took while the switch was on, which the Mac has heard of; then the switch is turned off. */
async function takenThenOff(what: string, opts: { plain?: true } = {}): Promise<Ask> {
  const made = await w.ask(what, opts)
  await hears()
  expect((await w.mac.mirrors.ledMirror(made.approval.id))?.view.status).toBe('pending')
  await w.setExperiment(false)
  return made
}

describe('off, with an ask the companion already took', () => {
  it('the companion takes no new ask, and still serves the one it holds: its id, its list, the Mac\'s door', async () => {
    const { approval: y } = await takenThenOff('Push the release')
    const c = w.companion.ledAsks
    expect(await c.takesLedAsks()).toBe(false)
    expect(await c.servesLedAsk(y.id)).toBe(true)
    expect(await c.listsLedAsks()).toBe(true)
    expect(await c.holdsUnfinishedLedAsk()).toBe(true)
    // Only the ask it holds: an id of its shape it never made, and an id of the Mac's, are not served.
    expect(await c.servesLedAsk(NOT_HELD)).toBe(false)
    expect(await c.servesLedAsk(MAC_ID)).toBe(false)
    expect(await c.servesLedAsk(undefined)).toBe(false)
  })

  it('the Mac still drains the ask\'s states and says it takes no new one; the companion writes them and takes nothing', async () => {
    await takenThenOff('Push the release')
    expect(await w.mac.mirrors.keepsLedMirrors()).toBe(true)
    const kinds = await drained()
    expect(kinds).toContain(KIND)
    expect(kinds).toContain(w.companion.ledAsks.LED_ASKS_CLOSING)
    // A host's journal is never told the name: only the companion reads it.
    expect(await w.mac.kinds.drainedV2Kinds('some-host')).not.toContain(w.companion.ledAsks.LED_ASKS_CLOSING)
    await hears()
    expect(w.companion.journal.macDrains(KIND)).toBe(true)
    expect(w.companion.journal.macDrains(w.companion.ledAsks.LED_ASKS_CLOSING)).toBe(true)
    expect(w.companion.ledState.macTakesLedAsksBack(), 'no new ask for a Mac whose switch is off').toBe(false)
  })

  it('every call of the Mac\'s routes on that ask is relayed and answered by the companion\'s store: read, list, wait, answer, consume', async () => {
    const { approval: y, waitToken } = await takenThenOff('Push the release')
    const seen = w.door.asksSeen
    const got = await macGet(y.id)
    expect(got.status, JSON.stringify(got.body)).toBe(200)
    expect(got.body.approval).toMatchObject({ id: y.id, status: 'pending', owner: 'companion' })
    expect(await macList(), 'still in his list on the Mac').toEqual([y.id])
    const waiting = await macPost(y.id, 'wait', { token: waitToken, wait_ms: 0 })
    expect(waiting.status, JSON.stringify(waiting.body)).toBe(200)
    expect(waiting.body.approval.status).toBe('pending')
    // He answers in the Mac's console: relayed, decided in the companion's store.
    const yes = await macPost(y.id, 'answer', { decision: 'approve', digest: y.digest, device: CONSOLE })
    expect(yes.status, JSON.stringify(yes.body)).toBe(200)
    expect((await w.companion.store.getApproval(y.id))?.status).toBe('approved')
    expect(await w.mac.store.getApproval(y.id), 'the Mac\'s store never holds a led ask').toBeUndefined()
    const read = await macPost(y.id, 'wait', { token: waitToken, wait_ms: 0 })
    expect(read.body.approval.status).toBe('approved')
    // The command spends the yes once, through the Mac's relay.
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
    expect(w.door.asksSeen).toBeGreaterThan(seen)
  })

  it('its command can still withdraw it through the Mac, and the phone\'s answer on the companion is heard by the Mac', async () => {
    const gone = await takenThenOff('Rotate the staging key', { plain: true })
    const out = await macPost(gone.approval.id, 'cancel', { token: gone.waitToken })
    expect(out.status, JSON.stringify(out.body)).toBe(200)
    expect((await w.companion.store.getApproval(gone.approval.id))?.status).toBe('canceled')

    await w.setExperiment(true)
    const { approval: y } = await takenThenOff('Push the release')
    await w.answer(y, 'deny')
    await hears()
    expect((await w.mac.mirrors.ledMirror(y.id))?.view.status).toBe('denied')
  })

  it('his yes is still drained until its command took it; once it is over the Mac stops draining the kind and the companion stays off; the ended ask is still read by its id', async () => {
    const { approval: y, waitToken } = await takenThenOff('Push the release')
    await w.answer(y)
    await hears()
    expect((await w.mac.mirrors.ledMirror(y.id))?.view.status).toBe('approved')
    // Nothing waits for him any more: the Mac lists and counts no mirror.
    expect(await w.mac.mirrors.keepsLedMirrors()).toBe(false)
    expect(await macList()).toEqual([])
    expect(await w.companion.ledAsks.listsLedAsks(), 'nothing waits for him: the list is the Mac\'s alone again').toBe(false)
    // His yes is not taken yet, and the companion says so: the Mac still drains the kind, with "no new ask".
    expect(await w.companion.ledAsks.holdsUnfinishedLedAsk()).toBe(true)
    expect(await drained()).toEqual(expect.arrayContaining([KIND, w.companion.ledAsks.LED_ASKS_CLOSING]))
    // Its command reads and spends it through the Mac, by the ask's id, and the Mac hears that it is spent.
    expect((await macPost(y.id, 'wait', { token: waitToken, wait_ms: 0 })).body.approval.status).toBe('approved')
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
    await w.journaled(y.id, (v) => !!v.consumedAt, 'the spent state is in the journal')
    await hears()
    expect((await w.mac.mirrors.ledMirror(y.id))?.view.consumedAt).toEqual(expect.any(String))
    // Over: the companion holds nothing unfinished, and the Mac names nothing of led asks.
    expect(await w.companion.ledAsks.holdsUnfinishedLedAsk()).toBe(false)
    const kinds = await drained()
    expect(kinds).not.toContain(KIND)
    expect(kinds).not.toContain(w.companion.ledAsks.LED_ASKS_CLOSING)
    await hears()
    expect(w.companion.journal.macDrains(KIND)).toBe(false)
    expect(w.companion.ledState.macTakesLedAsksBack()).toBe(false)
    expect(await w.companion.ledAsks.servesLedAsk(y.id)).toBe(true)
    expect((await macGet(y.id)).body.approval).toMatchObject({ id: y.id, status: 'approved' })

    // Turned on again: the Mac names the kind with no "no new" beside it, and the companion takes asks again.
    await w.setExperiment(true)
    await hears()
    expect(w.companion.ledState.macTakesLedAsksBack()).toBe(true)
  })

  it('every op a route relays reaches the door with the switch off: a new one is red here until it does', async () => {
    const { approval: y, waitToken } = await takenThenOff('Push the release', { plain: true })
    const calls: Record<(typeof LED_RELAY_OPS)[number], Record<string, unknown>> = {
      get: {}, wait: { token: waitToken, wait_ms: 0 },
      answer: { decision: 'approve', digest: y.digest, device: CONSOLE },
      consume: { token: waitToken, digest: y.digest, detail: DETAIL, requester: w.asker },
      cancel: { token: waitToken },
    }
    expect(Object.keys(calls).sort()).toEqual([...LED_RELAY_OPS].sort())
    for (const op of LED_RELAY_OPS) {
      const out = await w.mac.relay.relayLedAsk({ op, id: y.id, ...calls[op] } as Parameters<typeof w.mac.relay.relayLedAsk>[0])
      // The companion's store answered, whatever it said of this call: never "the owner is not reached", never "lost".
      expect(out.body.code, `${op}: ${JSON.stringify(out.body)}`).not.toBe('owner_unreachable')
      expect(out.status, `${op}: ${JSON.stringify(out.body)}`).not.toBe(410)
    }
  })
})

describe('what the companion says it still holds', () => {
  const held = () => w.companion.ledAsks.holdsUnfinishedLedAsk()

  it('a single-use yes until it is spent, any other yes until its command read it, his no never', async () => {
    expect(await held()).toBe(false)
    const once = await w.ask('Push the release')
    expect(await held()).toBe(true)
    await w.answer(once.approval)
    // Read by its command, not spent yet: the yes is still there to be taken.
    await w.companion.store.waitApproval(once.approval.id, once.waitToken, 0)
    expect(await held()).toBe(true)
    expect((await w.companionConsume(once.approval, once.waitToken)).used).toBe(true)
    expect(await held()).toBe(false)

    const plain = await w.ask('Send the weekly note', { plain: true })
    await w.answer(plain.approval)
    expect(await held()).toBe(true)
    expect((await w.companion.store.waitApproval(plain.approval.id, plain.waitToken, 0)).used).toBe(true)
    expect(await held()).toBe(false)

    const no = await w.ask('Rotate the staging key', { plain: true })
    await w.answer(no.approval, 'deny')
    expect(await held()).toBe(false)
  })

  it('an ask past its own end that the store has not ended yet is still held, and no longer listed: the Mac names the kind until the "expired" state is written', async () => {
    const fsp = await import('node:fs/promises')
    const { approval: y } = await w.ask('Push the release')
    const file = w.companion.ledAsks.ledAsksFile()
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as { approvals: Array<{ id: string; expiresAt: string }> }
    raw.approvals.find((a) => a.id === y.id)!.expiresAt = new Date(Date.now() - 1_000).toISOString()
    await fsp.writeFile(file, JSON.stringify(raw))
    await w.setExperiment(false)
    expect(await held()).toBe(true)
    expect(await w.companion.ledAsks.listsLedAsks()).toBe(false)
    // Never for ever: an end the store has not written hours later is told by its state record, when it is written.
    raw.approvals.find((a) => a.id === y.id)!.expiresAt = new Date(Date.now() - 2 * 3_600_000).toISOString()
    await fsp.writeFile(file, JSON.stringify(raw))
    expect(await held()).toBe(false)
  })

  it('a state still in the journal counts too: the answer that carries a last state never says "nothing held"', async () => {
    const { approval: y } = await w.ask('Push the release')
    await w.answer(y, 'deny')
    expect(await held(), 'no ask is unfinished').toBe(false)
    expect(w.stateRecords().length).toBeGreaterThan(0)
    const first = await w.companion.journal.drainCompanionJournal(['task-fields'])
    expect(first.holds, 'states wait for a Mac that did not name the kind').toEqual([KIND])
    const handed = await w.companion.journal.drainCompanionJournal([KIND])
    expect(handed.records.map((r) => r.kind)).toEqual([KIND, KIND])
    expect(handed.holds, 'handed out, not acked yet').toEqual([KIND])
    await w.companion.journal.ackCompanionJournal(handed.records.map((r) => r.seq))
    expect((await w.companion.journal.drainCompanionJournal([KIND])).holds).toEqual([])
  })
})

describe('off, with nothing held: every answer as before led asks', () => {
  it('the companion serves nothing and its door is not there; the Mac relays nothing and names no kind', async () => {
    await w.setExperiment(false)
    const c = w.companion.ledAsks
    expect(await c.takesLedAsks()).toBe(false)
    expect(await c.servesLedAsk(NOT_HELD)).toBe(false)
    expect(await c.listsLedAsks()).toBe(false)
    expect(await c.holdsUnfinishedLedAsk()).toBe(false)
    expect(await w.mac.mirrors.keepsLedMirrors()).toBe(false)
    expect(await w.mac.mirrors.holdsLedMirror(NOT_HELD)).toBe(false)
    const kinds = await drained()
    expect(kinds).not.toContain(KIND)
    expect(kinds).not.toContain(c.LED_ASKS_CLOSING)
    // A led ask's id is unknown to the Mac's store, as any unknown id, and nothing leaves the Mac.
    const seen = w.door.asksSeen
    const unknown = await macGet(MAC_ID)
    const led = await macGet(NOT_HELD)
    expect(led.status).toBe(unknown.status)
    expect(led.body).toEqual(unknown.body)
    expect(w.door.asksSeen).toBe(seen)
    // The door itself is there for the Mac on a box with the capability, and the store answers:
    // it has no such ask, which the relay tells as lost, never as "wait, nothing ran".
    expect(await w.mac.relay.relayLedAsk({ op: 'get', id: NOT_HELD })).toMatchObject({ status: 410, body: { code: 'ask_lost' } })
  })
})

describe('off, with an ask the Mac never heard of', () => {
  it('the companion says in its drain answer that it still holds one: the Mac names the kind in that same drain, hears of the ask, and relays it', async () => {
    // Taken while the Mac was away; the switch is turned off before the Mac's first drain. This is
    // also the Mac that turned it off and went away at once, with the companion's copy of the
    // settings still on: the companion took the ask with the switch on, and nothing it does for the
    // Mac's return (its drain answer, its door, its store) reads the switch (the guard test's
    // "the Mac's return" case), so its copy being behind changes none of the steps below.
    const { approval: y, waitToken } = await w.ask('Push the release')
    await w.setExperiment(false)
    expect(await w.mac.mirrors.ledMirror(y.id)).toBeUndefined()
    expect(await drained(), 'nothing says yet that an ask is open').not.toContain(KIND)
    await hears()
    // One drain: its first answer said "held", its next round named the kind, and the ask's state came with it.
    expect((await w.mac.mirrors.ledMirror(y.id))?.view.status).toBe('pending')
    const kinds = await drained()
    expect(kinds).toContain(KIND)
    expect(kinds).toContain(w.companion.ledAsks.LED_ASKS_CLOSING)
    expect(w.companion.ledState.macTakesLedAsksBack()).toBe(false)
    expect(await macList()).toEqual([y.id])
    expect((await macPost(y.id, 'wait', { token: waitToken, wait_ms: 0 })).body.approval.status).toBe('pending')
    // It ends: the companion holds none, and the Mac stops naming the kind.
    await w.answer(y, 'deny')
    await hears()
    expect((await w.mac.mirrors.ledMirror(y.id))?.view.status).toBe('denied')
    expect(await drained()).not.toContain(KIND)
  })

  it('the companion\'s data is gone while the Mac still mirrors the ask: its command hears a definite "lost", never "wait"', async () => {
    const { approval: y, waitToken } = await takenThenOff('Push the release')
    await (await import('node:fs/promises')).rm(w.companion.ledAsks.ledAsksFile(), { force: true })
    const out = await macPost(y.id, 'wait', { token: waitToken, wait_ms: 0 })
    expect([out.status, out.body.code], JSON.stringify(out.body)).toEqual([410, 'ask_lost'])
  })
})
