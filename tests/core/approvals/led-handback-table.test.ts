/**
 * The hand-back of a led ask, row by row: an ask the cloud companion made while it led a host
 * stays the companion's when the Mac leads that host again (src/core/approvals/led-asks.ts).
 *
 * The two rules under guard, in every interleaving of the Mac leaving and coming back:
 *   - one approval lets one run through: it is spent at most once, in the one store that holds it;
 *   - no yes is lost silently: an answer the asker does not get ends in a definite answer it can
 *     act on (used, lost, ask again) or in "not now, read again", never in a second ask's yes.
 *
 * Two real stores (tests/helpers/led-handback-world.ts): the companion's and the Mac's, each in a
 * module graph of its own, with the companion's doors over HTTP between them. Y is an ask the
 * companion keeps. "The command" is the asker's `walnut approve`: its wait and its consume go to
 * whoever leads its host, the companion's store directly or the Mac's routes, which relay.
 * The route's own checks before a consume is relayed (the caller seen inside its session) are
 * tests/core/approvals/approval-owner-ratchet.test.ts; here the relay from there on is real.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { DETAIL, DEVICE, HOST, SID, TASK_TITLE, makeWorld, until, type World } from '../../helpers/led-handback-world.js'
import { ownerOfApprovalId } from '../../../src/core/approvals/approval-owner.js'

const constantsBase = createMockConstants('walnut-led-handback-table')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
/** No session is told anything in these rows: every answer is read by its command. */
const told = vi.hoisted(() => ({ sends: [] as string[] }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async (sid: string) => { told.sends.push(sid); return { id: `msg-${told.sends.length}` } }),
}))
vi.mock('../../../src/core/leader/led-asks-tell.js', () => ({
  leadsHost: async () => false,
  deliverToLedSession: async (_host: string, sid: string) => { told.sends.push(sid); return 'delivered' },
}))
/** The companion's "come and drain" reaches no Mac here: each row drains when it says the Mac does. */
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
  // The Mac drains once with nothing waiting: the companion learns that it takes the led asks' kind.
  await w.drain()
  expect(w.companion.journal.macDrains('approval-state')).toBe(true)
}, 120_000)

afterAll(async () => {
  if (env.before === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.before
  await w?.close()
})

beforeEach(async () => {
  await w.wipe()
  told.sends.length = 0
})

type Ask = Awaited<ReturnType<World['ask']>>['approval']

/** The command's wait through the Mac's route (relayed for a led ask). */
const macWait = (id: string, token: string, wait_ms = 0) => request(w.macApp).post(`/api/v1/approvals/${id}/wait`).send({ token, wait_ms })
const mirror = (id: string) => w.mac.mirrors.ledMirror(id)
/** The one store that holds Y: the companion's record of it, and nothing of it in the Mac's own store. */
async function heldByCompanionOnly(y: Ask) {
  expect(await w.mac.store.getApproval(y.id), 'the Mac\'s store holds no record of a led ask').toBeUndefined()
  const rec = await w.companion.store.getApproval(y.id)
  expect(rec?.owner).toBe('companion')
  return rec!
}
/** The Mac drains: its mirror of Y is what the companion's record says. */
async function macHears(y: Ask) {
  expect(await w.drain()).toMatchObject({ failed: 0 })
  const rec = await w.companion.store.getApproval(y.id)
  const m = await mirror(y.id)
  expect(m?.view).toEqual(w.companion.store.viewOf(rec!))
  expect(w.stateRecords(), 'every state the Mac took left the journal').toEqual([])
  return m!
}

describe('design 5.5: the interleavings of an ask the companion keeps', () => {
  it('1. he approves on the phone while the companion leads and the command consumes: both at the companion\'s store, spent once', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 1)')
    expect(ownerOfApprovalId(y.id)).toBe('companion')
    await w.answer(y)
    expect((await w.companion.store.waitApproval(y.id, waitToken, 0)).approval.status).toBe('approved')
    expect((await w.companionConsume(y, waitToken)).used).toBe(true)
    await expect(w.companionConsume(y, waitToken)).rejects.toMatchObject({ status: 409, code: 'approval_used' })
    // The Mac comes back and hears of it: spent. Its relay cannot spend it again.
    const m = await macHears(y)
    expect(m.view).toMatchObject({ status: 'approved', consumedAt: expect.any(String) })
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
    await heldByCompanionOnly(y)
  })

  it('2. the yes is given on the companion and not consumed when the Mac claims the host: the wait and the consume are relayed, spent once on the companion', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 2)')
    await w.answer(y)
    const read = await macWait(y.id, waitToken)
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body).toMatchObject({ used: false, approval: { id: y.id, status: 'approved' } })
    // What a host gets through the Mac is the host view, as from the companion itself.
    expect(Object.keys(read.body.approval.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    expect(read.body.approval.context).toBeUndefined()
    expect(JSON.stringify(read.body)).not.toContain(TASK_TITLE)
    const used = await w.macConsume(y, waitToken)
    expect(used).toMatchObject({ status: 200, body: { used: true, approval: { id: y.id, status: 'approved' } } })
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
    expect((await heldByCompanionOnly(y)).consumedAt).toBeTruthy()
    expect((await macHears(y)).view.consumedAt).toBeTruthy()
  })

  it('3. he approves after the Mac claimed the host: the answer is the companion\'s, the relayed wait sees it, and the mirror follows only by the next state', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 3)')
    expect((await macHears(y)).view.status).toBe('pending')
    // The command waits through the Mac while he taps on his phone.
    const waiting = macWait(y.id, waitToken, 8_000).then((r) => r)
    await new Promise((r) => setTimeout(r, 150))
    await w.answer(y)
    const read = await waiting
    expect(read.body).toMatchObject({ used: false, approval: { status: 'approved', answer: { device: DEVICE } } })
    // The Mac decided nothing: its mirror still says what the companion last wrote for it.
    expect((await mirror(y.id))?.view.status).toBe('pending')
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
    expect((await macHears(y)).view).toMatchObject({ status: 'approved', consumedAt: expect.any(String) })
    await heldByCompanionOnly(y)
  })

  it('3b. he answers in the Mac\'s console: the click is relayed and decided on the companion; the Mac writes nothing of it', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 3b)')
    await macHears(y)
    const before = await mirror(y.id)
    const click = await request(w.macApp).post(`/api/v1/approvals/${y.id}/answer`).send({ decision: 'approve', digest: y.digest, device: { name: 'Console', kind: 'web' } })
    expect(click.status, JSON.stringify(click.body)).toBe(200)
    expect(click.body.approval).toMatchObject({ id: y.id, status: 'approved', answer: { device: { name: 'Console', kind: 'web' } } })
    expect((await heldByCompanionOnly(y)).answer).toMatchObject({ decision: 'approve', device: { name: 'Console', kind: 'web' } })
    expect(await mirror(y.id), 'a click changes no mirror').toEqual(before)
    expect((await macHears(y)).view.status).toBe('approved')
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
  })

  it('4. a consume reaches the companion while the Mac claims the host: its own id, it runs it, once', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 4)')
    await w.answer(y)
    // No lead is asked of an id this box made (the owner ratchet's gateway cases): the store spends it.
    expect((await w.companionConsume(y, waitToken)).used).toBe(true)
    // The same command, sent again through the Mac that leads now: used, definite.
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
    expect((await macHears(y)).view.consumedAt).toBeTruthy()
  })

  it('5. the consume ran and its answer was lost on the way: the record and the mirror say used, and the yes is lost loudly, never spent again', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 5)')
    await w.answer(y)
    w.door.loseAnswer = true
    const lost = await w.macConsume(y, waitToken)
    w.door.loseAnswer = false
    // It may have run: never "nothing ran". The command does not send a consume again (cli-core.ts: exit 3, ask again).
    expect(lost).toMatchObject({ status: 503, body: { code: 'owner_unreachable' } })
    expect(lost.body.notRun).toBeUndefined()
    expect((await heldByCompanionOnly(y)).consumedAt).toBeTruthy()
    // Whoever sends it again is told it was used: one run at most went through.
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
    await expect(w.companionConsume(y, waitToken)).rejects.toMatchObject({ status: 409, code: 'approval_used' })
    expect((await macHears(y)).view.consumedAt).toBeTruthy()
  })

  it('6. the Mac relays while the companion is down: 503 owner_unreachable with notRun, nothing spent; the same command spends it once the companion answers', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 6)')
    await w.answer(y)
    w.companionDown()
    for (const out of [await w.macConsume(y, waitToken), await macWait(y.id, waitToken).then((r) => ({ status: r.status, body: r.body }))]) {
      expect(out).toMatchObject({ status: 503, body: { code: 'owner_unreachable', notRun: true } })
      expect(String(out.body.error)).toContain('Do not make a new ask')
    }
    expect((await heldByCompanionOnly(y)).consumedAt).toBeUndefined()
    w.companionUp()
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
  })

  it('7. a wait is in flight at the companion when the Mac claims the host: the companion answers it, and the next one goes through the Mac', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 7)')
    const inFlight = w.companion.store.waitApproval(y.id, waitToken, 8_000)
    await new Promise((r) => setTimeout(r, 50))
    await w.answer(y)
    expect((await inFlight).approval.status).toBe('approved')
    expect((await macWait(y.id, waitToken)).body.approval.status).toBe('approved')
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
    expect((await heldByCompanionOnly(y)).consumedAt).toBeTruthy()
  })

  it('8. the Mac returns and goes away again: Y never moved, and an ask the Mac made in between is the Mac\'s', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 8)')
    await macHears(y)
    const z = (await w.mac.store.createApproval({ what: 'Send the weekly note', requester: { host: HOST, taskId: 't-acme-notes', sessionId: 's-acme-notes' }, untilBack: true, detailRole: 'technical' })).approval
    expect(ownerOfApprovalId(z.id)).toBe('mac')
    // Away again: each ask is where it was made, and only there.
    await heldByCompanionOnly(y)
    expect(await w.companion.store.getApproval(z.id)).toBeUndefined()
    expect((await w.mac.store.getApproval(z.id))?.status).toBe('pending')
    await w.answer(y)
    expect((await w.companionConsume(y, waitToken)).used).toBe(true)
    // Back once more: the mirror follows, the Mac's own ask is untouched.
    expect((await macHears(y)).view.consumedAt).toBeTruthy()
    expect((await w.mac.store.getApproval(z.id))?.status).toBe('pending')
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
  })

  it('9. the drain of the states stops halfway: the mirrors lag, authority is untouched, and the next drain repeats without changing anything twice', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 9)')
    await w.answer(y)
    expect(w.stateRecords().map((r) => r.view.status)).toEqual(['pending', 'approved'])
    // Stopped before anything was handed out: no mirror yet, and the command still reads the answer.
    w.door.failJournalFrom = w.door.journalSeen + 1
    const none = await w.drain()
    expect(none === null || none.pending === true).toBe(true)
    expect(await mirror(y.id)).toBeUndefined()
    expect((await macWait(y.id, waitToken)).body.approval.status).toBe('approved')
    // Handed out and applied, and the ack never arrived: the records stay on the companion.
    const handed = w.stateRecords().length
    w.door.failJournalFrom = w.door.journalSeen + 2
    const half = await w.drain()
    expect(half === null || half.pending === true).toBe(true)
    const first = await mirror(y.id)
    expect(first?.view.status).toBe('approved')
    expect(w.stateRecords()).toHaveLength(handed)
    // The next drain hands the same records again: the mirror is not written again, and they leave.
    w.door.failJournalFrom = Infinity
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 0 })
    expect(await mirror(y.id)).toEqual(first)
    expect(w.stateRecords()).toEqual([])
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
  })

  it('10. the companion restarts: its store and its journal are on disk, a wait reads the answer again and the consume stays spent once', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 10)')
    await w.answer(y)
    await w.restartCompanion()
    expect((await macWait(y.id, waitToken)).body.approval.status).toBe('approved')
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 200, body: { used: true } })
    await w.restartCompanion()
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 409, body: { code: 'approval_used' } })
    await expect(w.companionConsume(y, waitToken)).rejects.toMatchObject({ status: 409, code: 'approval_used' })
    // What it wrote before each restart reaches the Mac after it, and the newest state is the mirror.
    expect((await macHears(y)).view).toMatchObject({ status: 'approved', consumedAt: expect.any(String) })
  })

  it('11. the companion loses its disk: the relay answers a definite ask_lost that names the ask, nothing is ever spent, and the mirror ends as lost', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release (row 11)')
    await w.answer(y)
    await macHears(y)
    await fsp.rm(w.companion.ledAsks.ledAsksFile(), { force: true })
    await w.restartCompanion()
    const read = await macWait(y.id, waitToken)
    expect(read.status).toBe(410)
    expect(read.body.code).toBe('ask_lost')
    expect(read.body.error).toContain(y.id)
    expect(read.body.error).toContain('not approved')
    expect(await w.macConsume(y, waitToken)).toMatchObject({ status: 410, body: { code: 'ask_lost' } })
    // An ask he had not answered yet goes off his list, shown as withdrawn with the reason; a decided one keeps what he decided.
    expect((await mirror(y.id))?.view.status).toBe('approved')
    const open = (await w.ask('Publish the docs (row 11)')).approval
    await macHears(open)
    await fsp.rm(w.companion.ledAsks.ledAsksFile(), { force: true })
    expect((await request(w.macApp).get(`/api/v1/approvals/${open.id}`)).status).toBe(410)
    const lost = await until(() => mirror(open.id).then((m) => (m?.lost ? m : null)), 'the mirror is marked lost')
    expect(lost.view.status, 'the view stays as the companion last said it').toBe('pending')
    const all = await w.mac.lists.listApprovalsWithMirrors({ status: 'all' })
    expect(all.find((a) => a.id === open.id)).toMatchObject({ status: 'canceled', canceledReason: 'Lost with the cloud companion\'s data' })
    expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'pending' })).map((a) => a.id)).not.toContain(open.id)
  })

  describe('12. the companion took the request, its answer was lost, and the same call reached the Mac', () => {
    const KEY = 'call-0001|POST|/api/v1/approvals|1'
    const sameAsk = (what: string) => w.mac.store.createApproval({
      what, detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true, singleUse: true,
      requester: { host: HOST, taskId: w.taskId, sessionId: SID, taskTitle: TASK_TITLE, identity: 'verified' },
      context: { why: 'The checks passed.', whyFrom: 'asker', summary: 'The checks passed.' },
      askKey: KEY,
    })
    /** The companion withdrew Y on the Mac's relayed call, and wrote that state for the Mac (its store's file changes a moment before). */
    const canceledOnCompanion = async (y: Ask) => {
      await w.journaled(y.id, (v) => v.status === 'canceled', 'the companion withdrew its copy')
      return (await w.companion.store.getApproval(y.id))!
    }

    it('the Mac asked first, then hears of Y: it relays a withdrawal of Y, bound to the asking write; Z is spent once and Y never', async () => {
      const { approval: y, waitToken: yToken } = await w.ask('Push the release (row 12)', { askKey: KEY })
      // The Mac holds no ask key of the companion's: the copy of the call makes an ask of its own.
      const { approval: z, waitToken: zToken } = await sameAsk('Push the release (row 12)')
      expect(ownerOfApprovalId(z.id)).toBe('mac')
      expect((await w.companion.store.getApproval(y.id))?.status).toBe('pending')
      await w.drain()
      const gone = await canceledOnCompanion(y)
      expect(gone.canceledReason).toBe(`Asked again on the Mac (${z.id})`)
      expect((await macHears(y)).view.status).toBe('canceled')
      // Z is the one ask on his devices, and the one that lets the step run.
      expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'pending' })).map((a) => a.id)).toEqual([z.id])
      await w.mac.store.answerApproval(z.id, { decision: 'approve', digest: z.digest, device: DEVICE })
      const use = () => w.mac.store.consumeApproval(z.id, { token: zToken, digest: z.digest, detail: DETAIL, requester: w.asker })
      expect((await use()).used).toBe(true)
      await expect(use()).rejects.toMatchObject({ status: 409, code: 'approval_used' })
      expect((await w.macConsume(y, yToken)).status).not.toBe(200)
      expect((await w.companion.store.getApproval(y.id))?.consumedAt).toBeUndefined()
    })

    it('the Mac heard of Y first, then the copy of the call arrives: Y does not stand in the way of its own step, and is withdrawn as Z is made', async () => {
      const { approval: y } = await w.ask('Push the release (row 12b)', { askKey: KEY })
      await macHears(y)
      // (Any other single-use step is held behind Y meanwhile: led-handback-mac.test.ts.)
      const { approval: z } = await sameAsk('Push the release (row 12b)')
      expect(z.status).toBe('pending')
      expect((await canceledOnCompanion(y)).canceledReason).toBe(`Asked again on the Mac (${z.id})`)
    })

    it('a withdrawal is bound: another write\'s hash, or the same hash from another asker, withdraws nothing', async () => {
      const { approval: y } = await w.ask('Push the release (row 12c)', { askKey: KEY })
      const wrong = await w.mac.relay.relayLedAsk({ op: 'cancel', id: y.id, duplicateOf: { id: 'apr-Ab3_xYz09-Qw', askKeyHash: 'f'.repeat(64) } })
      expect(wrong).toMatchObject({ status: 409, body: { code: 'not_duplicate' } })
      // The Mac holds an ask under the same key from another session: not a copy of Y's asking write.
      await w.mac.store.createApproval({ what: 'Push the release (row 12c)', requester: { host: HOST, taskId: 't-acme-other', sessionId: 's-acme-other' }, untilBack: true, detailRole: 'technical', askKey: KEY })
      const seen = w.door.asksSeen
      await macHears(y)
      await new Promise((r) => setTimeout(r, 300))
      expect(w.door.asksSeen, 'nothing was relayed').toBe(seen)
      expect((await w.companion.store.getApproval(y.id))?.status).toBe('pending')
    })
  })

  it('no session was told anything in these rows: every answer was read by its command or is still to be read', () => {
    expect(told.sends).toEqual([])
  })
})
