/**
 * The Mac is back: an ask of its own that a command asked again on the cloud companion while it was
 * away ends withdrawn here, bound to the companion's ask (src/core/approvals/supersedes.ts
 * settleAskedAgain, called from led-mirror-effects.ts when the companion's state arrives).
 *
 * On two real stores (tests/helpers/led-handback-world.ts): the Mac's ask X is made in the Mac's
 * store, the companion's ask Y in the companion's with its claim, and the Mac's own drain of the
 * companion's journal carries the claim over.
 *
 *   - the good claim of a Y its command waits on withdraws X, names Y on it, and leaves one ask
 *     open on his devices (which of the two stays when nobody waits on Y, and what his answer to
 *     one of them does to the other: led-asked-again-settle.test.ts);
 *   - each forged claim withdraws nothing: a wrong proof, another task, another session of a host's
 *     word, another step, another kind of ask, an ask of another task named with X's own proof;
 *   - an X he answered before the claim arrived is never undone;
 *   - a Y already answered and spent still ends the X nobody waits on;
 *   - the proof crosses in the journal record, in no view and in no list;
 *   - the Mac came back as the command asked again: it makes no second ask of the step;
 *   - with the experiment off the Mac takes no state of the companion's, so X stays as it is.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { DETAIL, HOST, makeWorld, until, type World } from '../../helpers/led-handback-world.js'
import { supersedesProofOf } from '../../../src/core/approvals/cli-token.js'
import { ownerOfApprovalId } from '../../../src/core/approvals/approval-owner.js'

const constantsBase = createMockConstants('walnut-led-supersedes-handback')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async () => ({ id: 'msg-1' })),
}))
vi.mock('../../../src/core/leader/led-asks-tell.js', () => ({
  leadsHost: async () => false,
  deliverToLedSession: async () => 'not_delivered',
}))
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/web/routes/v1-control-relay.js')>()),
  callPrimaryControl: async () => ({ ok: false, failure: { kind: 'unreachable' } }),
}))
const env = vi.hoisted(() => {
  const before = process.env.WALNUT_CAPABILITIES
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  return { before }
})

let w: World

beforeAll(async () => {
  w = await makeWorld({
    constants: constantsBase,
    graph: (cloud) => { vi.resetModules(); vi.doMock('../../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: cloud })) },
    setBridge: (cfg) => { bridgeCfg = cfg },
  })
  await w.drain()
}, 120_000)

afterAll(async () => {
  if (env.before === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.before
  await w?.close()
})

beforeEach(async () => { await w.wipe() })

const WHAT = 'Push the marina release'
type Asker = { host: string; taskId: string; sessionId: string; identity: 'verified' }
/** The Mac's own ask X, as the command made it before the Mac went away. */
const macAsk = (o: { what?: string; singleUse?: true; requester?: Asker } = {}) => w.mac.store.createApproval({
  what: o.what ?? WHAT, detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true,
  ...(o.singleUse ? { singleUse: true } : {}), requester: o.requester ?? w.asker,
})
const macRecord = async (id: string) => (await w.mac.store.getApproval(id))!
const open = async () => ((await request(w.macApp).get('/api/v1/approvals')).body.approvals as Array<Record<string, any>>).map((a) => a.id)
/** The command took the companion's ask: its first wait with that ask's token reached the companion's store, which marks it. */
async function commandWaitsOn(made: { approval: { id: string }; waitToken: string }) {
  await w.companion.store.waitApproval(made.approval.id, made.waitToken, 0)
  await w.journaled(made.approval.id, (v) => !!v.askerWaitedAt, 'the companion\'s ask says its command waits on it')
}
/** The Mac takes the companion's journal, and what follows a state of `id` has run (it never holds the drain). */
async function macHearsOf(id: string) {
  expect(await w.drain()).toMatchObject({ failed: 0 })
  const mirror = await until(() => w.mac.mirrors.ledMirror(id), `the mirror of ${id}`)
  expect(await w.mac.effects.afterLedAskState(mirror)).toBeUndefined()
  return mirror
}

describe('the Mac is back: its ask that was asked again on the companion', () => {
  it('ends withdrawn, bound to the companion\'s ask, and one ask is open on his devices', async () => {
    const x = await macAsk()
    expect(ownerOfApprovalId(x.approval.id)).toBe('mac')
    const made = await w.ask(WHAT, { plain: true, supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } })
    const y = made.approval
    expect(y.supersedes).toBe(x.approval.id)
    await commandWaitsOn(made)
    // Before the Mac hears of it, its own ask is the one it lists.
    expect(await open()).toEqual([x.approval.id])
    expect(await w.drain()).toMatchObject({ failed: 0 })
    // By the drain's own effect, with no call of the test's.
    const ended = await until(async () => { const r = await macRecord(x.approval.id); return r.status === 'canceled' ? r : null }, 'the Mac\'s ask is withdrawn')
    expect(ended).toMatchObject({ status: 'canceled', supersededBy: y.id, canceledReason: `Asked again by its own command while your Mac was away (${y.id})` })
    expect(ended.answer).toBeUndefined()
    // He never has both open, and what is open is the companion's.
    expect(await open()).toEqual([y.id])
    // The companion's ask is not touched by it.
    expect((await w.companion.store.getApproval(y.id))!.status).toBe('pending')
    // The same state again (a drain that repeats, a companion that writes every ask again) changes nothing more.
    await macHearsOf(y.id)
    expect((await macRecord(x.approval.id)).canceledAt).toBe(ended.canceledAt)
  })

  it('a single-use ask the same way: the context inside each ask\'s own envelope is the step', async () => {
    const x = await macAsk({ singleUse: true })
    const made = await w.ask(WHAT, { supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } })
    const y = made.approval
    await commandWaitsOn(made)
    await macHearsOf(y.id)
    expect(await macRecord(x.approval.id)).toMatchObject({ status: 'canceled', supersededBy: y.id })
    expect(await open()).toEqual([y.id])
  })

  it('a companion\'s ask he already answered, and its command spent, still ends the Mac\'s ask nobody waits on', async () => {
    const x = await macAsk({ singleUse: true })
    const made = await w.ask(WHAT, { supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } })
    await w.answer(made.approval)
    // As the command does: it reads the answer by its wait, then spends it.
    await commandWaitsOn(made)
    expect((await w.companionConsume(made.approval, made.waitToken)).used).toBe(true)
    await w.journaled(made.approval.id, (v) => !!v.consumedAt)
    await macHearsOf(made.approval.id)
    expect(await macRecord(x.approval.id)).toMatchObject({ status: 'canceled', supersededBy: made.approval.id })
    expect(await open()).toEqual([])
  })

  it('an ask of the Mac\'s he answered before the claim arrived is never undone', async () => {
    const x = await macAsk()
    await w.mac.store.answerApproval(x.approval.id, { decision: 'approve', digest: x.approval.digest, device: { name: 'Test Mac', kind: 'mac-app' } })
    const y = (await w.ask(WHAT, { plain: true, supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } })).approval
    await w.journaled(y.id, (v) => v.status === 'pending')
    await macHearsOf(y.id)
    expect(await macRecord(x.approval.id)).toMatchObject({ status: 'approved' })
    expect((await macRecord(x.approval.id)).supersededBy).toBeUndefined()
    // Nobody approves the companion's ask in his place.
    expect((await w.companion.store.getApproval(y.id))!.status).toBe('pending')
  })
})

describe('a forged claim withdraws nothing', () => {
  const OTHER_TASK = 't-acme-docs'
  const forged: Array<[string, (x: Awaited<ReturnType<typeof macAsk>>) => Parameters<World['ask']>]> = [
    ['a proof that is not made from the ask\'s token', (x) => [WHAT, { plain: true, supersedes: { id: x.approval.id, proof: crypto.randomBytes(32).toString('hex') } }]],
    ['the hash a store keeps of the token, in place of the proof', (x) => [WHAT, { plain: true, supersedes: { id: x.approval.id, proof: crypto.createHash('sha256').update(x.waitToken).digest('hex') } }]],
    ['another task, with the right proof', (x) => [WHAT, { plain: true, taskId: OTHER_TASK, supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } }]],
    ['another session of the task that only its host named, with the right proof', (x) => [WHAT, { plain: true, sessionId: 'sess-named-by-its-host', hostWord: true, supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } }]],
    ['another step, with the right proof', (x) => ['Rotate the marina key', { plain: true, supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } }]],
    ['a single-use ask for a plain one, with the right proof', (x) => [WHAT, { supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } }]],
  ]
  it.each(forged)('%s', async (_name, claimOf) => {
    const x = await macAsk()
    const made = await w.ask(...claimOf(x))
    const y = made.approval
    // Its command waits on it: a claim that held would withdraw the Mac's ask now.
    await commandWaitsOn(made)
    const mirror = await macHearsOf(y.id)
    // The claim did arrive: it was read, and refused.
    expect(mirror.supersedes?.id).toBe(x.approval.id)
    const still = await macRecord(x.approval.id)
    expect(still.status).toBe('pending')
    expect(still.supersededBy).toBeUndefined()
    expect((await open()).sort()).toEqual([x.approval.id, y.id].sort())
  })

  it('an ask of another task, named with the proof of the asker\'s own ask', async () => {
    const mine = await macAsk()
    const theirs = await macAsk({ requester: { host: HOST, taskId: 't-acme-docs', sessionId: 's-acme-docs', identity: 'verified' } })
    const made = await w.ask(WHAT, { plain: true, supersedes: { id: theirs.approval.id, proof: supersedesProofOf(mine.waitToken) } })
    await commandWaitsOn(made)
    await macHearsOf(made.approval.id)
    expect((await macRecord(theirs.approval.id)).status).toBe('pending')
    expect((await macRecord(mine.approval.id)).status).toBe('pending')
  })
})

describe('the Mac came back as the command asked again', () => {
  it('an ask made again for one the Mac holds makes no second ask (409 ask_is_here): the command waits on the ask it has', async () => {
    const x = await macAsk()
    const again = { what: WHAT, detail: DETAIL, supersedes: x.approval.id, supersedes_proof: supersedesProofOf(x.waitToken) }
    const res = await request(w.macApp).post('/api/v1/approvals').send(again)
    expect([res.status, res.body.code], JSON.stringify(res.body)).toEqual([409, 'ask_is_here'])
    expect(await open()).toEqual([x.approval.id])
    expect((await macRecord(x.approval.id)).status).toBe('pending')
    // The same once he answered it: the command reads that answer by its wait, and nothing new is asked.
    await w.mac.store.answerApproval(x.approval.id, { decision: 'approve', digest: x.approval.digest, device: { name: 'Test Mac', kind: 'mac-app' } })
    expect((await request(w.macApp).post('/api/v1/approvals').send(again)).body.code).toBe('ask_is_here')
    expect((await w.mac.store.listApprovals({ status: 'all' })).map((a) => a.id)).toEqual([x.approval.id])
    // A claim that is not whole is the asker's own bad request, and asks nothing either.
    const bad = await request(w.macApp).post('/api/v1/approvals').send({ what: WHAT, supersedes: x.approval.id })
    expect([bad.status, bad.body.code]).toEqual([400, 'bad_request'])
    expect((await w.mac.store.listApprovals({ status: 'all' })).map((a) => a.id)).toEqual([x.approval.id])
  })
})

describe('what crosses, and when nothing does', () => {
  it('the proof rides the journal record beside the view: in no view, no list and no mirror\'s view', async () => {
    const x = await macAsk()
    const proof = supersedesProofOf(x.waitToken)
    const made = await w.ask(WHAT, { plain: true, supersedes: { id: x.approval.id, proof } })
    expect(JSON.stringify(made)).not.toContain(proof)
    const rec = await w.journaled(made.approval.id, (v) => v.status === 'pending') as unknown as Record<string, any>
    expect(rec.supersedesProof).toBe(proof)
    expect(rec.view.supersedes).toBe(x.approval.id)
    expect(JSON.stringify(rec.view)).not.toContain(proof)
    const mirror = await macHearsOf(made.approval.id)
    expect(mirror.supersedes).toEqual({ id: x.approval.id, proof })
    expect(JSON.stringify(mirror.view)).not.toContain(proof)
    const lists = await request(w.macApp).get('/api/v1/approvals?status=all')
    expect(JSON.stringify(lists.body)).not.toContain(proof)
    // The token and the hash the Mac keeps of it never left the Mac.
    expect(JSON.stringify(rec)).not.toContain(x.waitToken)
    expect(JSON.stringify(rec)).not.toContain(crypto.createHash('sha256').update(x.waitToken).digest('hex'))
  })

  it('with the experiment off the Mac takes no state of the companion\'s: its own ask stays as it is', async () => {
    const x = await macAsk()
    const made = await w.ask(WHAT, { plain: true, supersedes: { id: x.approval.id, proof: supersedesProofOf(x.waitToken) } })
    const y = made.approval
    await commandWaitsOn(made)
    await w.setExperiment(false)
    await w.drain()
    expect(await w.mac.mirrors.ledMirror(y.id)).toBeUndefined()
    expect((await macRecord(x.approval.id)).status).toBe('pending')
    expect(await open()).toEqual([x.approval.id])
    // On again: the state is taken, and the ask is withdrawn then.
    await w.setExperiment(true)
    await macHearsOf(y.id)
    expect(await macRecord(x.approval.id)).toMatchObject({ status: 'canceled', supersededBy: y.id })
  })
})
