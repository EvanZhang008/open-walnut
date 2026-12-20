/**
 * The Mac is back and holds both: its own ask X, and the ask Y its command asked again on the cloud
 * companion while it was away (src/core/approvals/supersedes.ts settleOf, led-mirror-effects.ts).
 * At most one of the two stays open, and it is the one the command waits on.
 *
 * On two real stores (tests/helpers/led-handback-world.ts): X in the Mac's store, Y in the
 * companion's with its claim, the Mac's own drain of the companion's journal, its approvals routes,
 * and its relay to the companion's door.
 *
 * The class this guards: "the command's wait ends 'withdrawn' because of an ask it does not wait
 * on" (2026-12-12 review, both ran on the first build):
 *   - a Y its own command withdrew without waiting on it (it failed the command's checks) never
 *     withdraws X;
 *   - a Y whose answer was lost on the way, while the same call's copy reached the Mac (409
 *     ask_is_here): X stays and Y is withdrawn, in both orders of the 409 and Y's state;
 *   - the same by the command's next wait on X, in both orders, and never by a wait without X's token;
 *   - a Y its command did take is never withdrawn that way: the companion's store refuses, in the
 *     one write that also marks it, and X goes instead;
 * and "a step he denied runs on a later yes, or is asked once more":
 *   - he denied X (before Y's state arrived, or after): an open Y is withdrawn, whoever waits on it,
 *     and says that he denied the step (2026-12-12 review: the same command run again, which holds
 *     only Y's saved request, read that Y as "ended" and asked the step anew). Every Y withdrawn for
 *     X passes yWithdrawnForX, which holds the record's mark to the reason of the withdrawal;
 *   - he denied a Y nobody waits on: X is withdrawn as denied;
 *   - he approved X while the command waits on Y: Y stays, and X names it;
 *   - a claim that does not hold changes nothing, whatever state X is in.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { DETAIL, SID, makeWorld, until, type World } from '../../helpers/led-handback-world.js'
import { APPROVE_EXIT, runApprove, type OpCallResult } from '../../../src/core/approvals/cli-core.js'
import { saveToken, sha256Hex, supersedesProofOf } from '../../../src/core/approvals/cli-token.js'
import { askKeyHashOf } from '../../../src/core/approvals/ask-again.js'

const constantsBase = createMockConstants('walnut-led-asked-again-settle')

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
const MAC = { name: 'Test Mac', kind: 'mac-app' as const }
type MacAsk = Awaited<ReturnType<typeof macAsk>>
type Made = Awaited<ReturnType<World['ask']>>

/** The Mac's own ask X, as the command made it before the Mac went away. */
const macAsk = (o: { singleUse?: true } = {}) => w.mac.store.createApproval({ what: WHAT, detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true, requester: w.asker, ...o })
/** The same step asked again on the companion: Y, with its claim on X. `askKey`: the op id of the asking call. */
const askedAgain = (x: MacAsk, o: { askKey?: string; proof?: string; singleUse?: true } = {}) => w.ask(WHAT, { ...(o.singleUse ? {} : { plain: true as const }), ...(o.askKey ? { askKey: o.askKey } : {}), supersedes: { id: x.approval.id, proof: o.proof ?? supersedesProofOf(x.waitToken) } })
const xNow = async (x: MacAsk) => (await w.mac.store.getApproval(x.approval.id))!
const yNow = async (y: Made) => (await w.companion.store.getApproval(y.approval.id))!
const openOnMac = async () => ((await request(w.macApp).get('/api/v1/approvals')).body.approvals as Array<{ id: string }>).map((a) => a.id).sort()

/** The command took Y: its first wait with Y's token reached the companion's store. */
async function commandWaitsOn(y: Made) {
  await w.companion.store.waitApproval(y.approval.id, y.waitToken, 0)
  await w.journaled(y.approval.id, (v) => !!v.askerWaitedAt, 'the companion\'s ask says its command waits on it')
}
/** The Mac takes the companion's journal, and what follows the state of `y` has run. */
async function macHearsOf(y: Made) {
  expect(await w.drain()).toMatchObject({ failed: 0 })
  const mirror = await until(() => w.mac.mirrors.ledMirror(y.approval.id), `the mirror of ${y.approval.id}`)
  expect(await w.mac.effects.afterLedAskState(mirror)).toBeUndefined()
  return mirror
}
/** The command's wait on X, as it reaches the Mac's own route. */
const commandWaitsOnX = (x: MacAsk, token = x.waitToken) => request(w.macApp).post(`/api/v1/approvals/${x.approval.id}/wait`).send({ token, wait_ms: 0 })
/** The copy of the asking call that reached the Mac, from the asking session, under the call's op id. */
const copyReachesMac = (x: MacAsk, askKey: string, proof = supersedesProofOf(x.waitToken)) => request(w.macApp).post('/api/v1/approvals')
  .set('x-walnut-caller-sid', SID).set('x-walnut-op-id', askKey)
  .send({ what: WHAT, detail: DETAIL, supersedes: x.approval.id, supersedes_proof: proof })
/** Y was withdrawn in the companion's store because X stands, and the Mac's lists follow. */
async function yWithdrawnForX(y: Made, x: MacAsk, reason: RegExp) {
  const ended = await until(async () => { const r = await yNow(y); return r.status === 'canceled' ? r : null }, 'the companion\'s ask is withdrawn')
  expect(ended).toMatchObject({ status: 'canceled', supersededBy: x.approval.id, earlierStands: true })
  expect(ended.canceledReason).toMatch(reason)
  // His no travels with the record, and only his no: a run that reads this ask and never held X ends "denied" on it.
  expect(ended.deniedElsewhere).toBe(reason === DENIED_ON_MAC ? true : undefined)
  expect(ended.answer).toBeUndefined()
  // The Mac hears of it (a drain that was still running may have taken that state already).
  await until(async () => { await w.drain(); return (await w.mac.mirrors.ledMirror(y.approval.id))?.view.status === 'canceled' }, 'the Mac hears of the withdrawal')
}
const KEPT = /^Its command waits on the ask on your Mac instead \(apr-/
const DENIED_ON_MAC = /^Denied on your Mac as the same step \(apr-/
/** The op id of the asking call: every copy of the call carries it. */
const ASKING_CALL = 'oc-askedagain_0001'

describe('a new ask its command does not wait on never withdraws the ask it does wait on', () => {
  it('the command withdrew the new ask itself (it failed the command\'s checks) and goes on waiting on X: X stays, and answers', async () => {
    const x = await macAsk()
    const y = await askedAgain(x)
    // What the command does with an ask that fails its checks: withdrawn with its own token, never waited on.
    await w.companion.store.cancelApproval(y.approval.id, y.waitToken, 'not checked as single-use: the context Walnut kept differs from this run\'s')
    await w.journaled(y.approval.id, (v) => v.status === 'canceled')
    await macHearsOf(y)
    expect(await xNow(x)).toMatchObject({ status: 'pending' })
    expect((await xNow(x)).supersededBy).toBeUndefined()
    expect(await openOnMac()).toEqual([x.approval.id])
    // The command's wait on X is answered as ever: he approves it on the Mac, and this run goes on.
    expect((await commandWaitsOnX(x)).body.approval.status).toBe('pending')
    await w.mac.store.answerApproval(x.approval.id, { decision: 'approve', digest: x.approval.digest, device: MAC })
    expect((await commandWaitsOnX(x)).body).toMatchObject({ approval: { status: 'approved' }, used: true })
  })

  it('the new ask\'s answer was lost and the same call\'s copy reached the Mac first (409), then the new ask\'s state: X stays, the new ask is withdrawn', async () => {
    const x = await macAsk()
    const y = await askedAgain(x, { askKey: ASKING_CALL })
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    const copy = await copyReachesMac(x, ASKING_CALL)
    expect([copy.status, copy.body.code], JSON.stringify(copy.body)).toEqual([409, 'ask_is_here'])
    // Noted on X under the call's hash, in no view.
    expect((await xNow(x)).hereKeyHashes).toEqual([askKeyHashOf(ASKING_CALL)])
    expect(JSON.stringify((await request(w.macApp).get(`/api/v1/approvals/${x.approval.id}`)).body)).not.toContain(askKeyHashOf(ASKING_CALL))
    // The Mac hears of the new ask: by the drain's own effect, with no call of the test's.
    expect(await w.drain()).toMatchObject({ failed: 0 })
    await yWithdrawnForX(y, x, KEPT)
    expect(await xNow(x)).toMatchObject({ status: 'pending' })
    expect(await until(async () => { const open = await openOnMac(); return open.length === 1 ? open : null }, 'one ask open on the Mac')).toEqual([x.approval.id])
  })

  it('the same in the other order: the new ask\'s state first, then the copy\'s 409', async () => {
    const x = await macAsk()
    const y = await askedAgain(x, { askKey: ASKING_CALL })
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    await macHearsOf(y)
    // Nothing says yet which ask the command waits on: neither is withdrawn.
    expect(await xNow(x)).toMatchObject({ status: 'pending' })
    expect((await yNow(y)).status).toBe('pending')
    expect((await copyReachesMac(x, ASKING_CALL)).body.code).toBe('ask_is_here')
    await yWithdrawnForX(y, x, KEPT)
    expect(await xNow(x)).toMatchObject({ status: 'pending' })
    expect(await until(async () => { const open = await openOnMac(); return open.length === 1 ? open : null }, 'one ask open on the Mac')).toEqual([x.approval.id])
  })

  it('a copy that does not prove the claim gets the same 409 and notes nothing: the new ask stays', async () => {
    const x = await macAsk()
    const y = await askedAgain(x, { askKey: ASKING_CALL })
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    await macHearsOf(y)
    // A wrong proof, and the right proof from no session of the task.
    expect((await copyReachesMac(x, ASKING_CALL, crypto.randomBytes(32).toString('hex'))).body.code).toBe('ask_is_here')
    const stranger = await request(w.macApp).post('/api/v1/approvals').set('x-walnut-op-id', ASKING_CALL).send({ what: WHAT, detail: DETAIL, supersedes: x.approval.id, supersedes_proof: supersedesProofOf(x.waitToken) })
    expect(stranger.body.code).toBe('ask_is_here')
    // Another step under the right proof.
    const other = await request(w.macApp).post('/api/v1/approvals').set('x-walnut-caller-sid', SID).set('x-walnut-op-id', ASKING_CALL).send({ what: 'Rotate the marina key', detail: DETAIL, supersedes: x.approval.id, supersedes_proof: supersedesProofOf(x.waitToken) })
    expect(other.body.code).toBe('ask_is_here')
    expect((await xNow(x)).hereKeyHashes).toBeUndefined()
    const asks = w.door.asksSeen
    await macHearsOf(y)
    expect(w.door.asksSeen).toBe(asks)
    expect((await yNow(y)).status).toBe('pending')
  })

  it('no 409 at all (the lead moved on): the command\'s next wait on X withdraws the new ask, state first or wait first', async () => {
    // The new ask's state, then the wait.
    const x = await macAsk()
    const y = await askedAgain(x)
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    await macHearsOf(y)
    expect((await yNow(y)).status).toBe('pending')
    expect((await commandWaitsOnX(x)).body.approval.status).toBe('pending')
    await yWithdrawnForX(y, x, KEPT)
    expect(await xNow(x)).toMatchObject({ status: 'pending' })

    // A wait, then the new ask's state: X stays through both, and the wait after it withdraws the new ask.
    await w.wipe()
    const x2 = await macAsk()
    const y2 = await askedAgain(x2)
    await w.journaled(y2.approval.id, (v) => v.status === 'pending')
    expect((await commandWaitsOnX(x2)).body.approval.status).toBe('pending')
    await macHearsOf(y2)
    expect(await xNow(x2)).toMatchObject({ status: 'pending' })
    expect((await yNow(y2)).status).toBe('pending')
    expect((await commandWaitsOnX(x2)).body.approval.status).toBe('pending')
    await yWithdrawnForX(y2, x2, KEPT)
    expect(await xNow(x2)).toMatchObject({ status: 'pending' })
  })

  it('a wait without X\'s own token is nobody\'s command: refused, and nothing is withdrawn', async () => {
    const x = await macAsk()
    const y = await askedAgain(x)
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    await macHearsOf(y)
    const asks = w.door.asksSeen
    expect((await commandWaitsOnX(x, 'not-the-token')).status).toBe(403)
    expect((await commandWaitsOnX(x, y.waitToken)).status).toBe(403)
    // What the wait started has run: nothing was relayed.
    await w.mac.effects.askerWaitsHere(x.approval.id, 'not-the-token')
    expect(w.door.asksSeen).toBe(asks)
    expect((await yNow(y)).status).toBe('pending')
  })
})

describe('a new ask its command did take is the one that stays', () => {
  it('a wait on X that reaches the Mac late (sent before the Mac went away) withdraws nothing: the companion\'s store refuses, and X goes', async () => {
    const x = await macAsk()
    const y = await askedAgain(x)
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    // The Mac holds the new ask's first state only; the command took the ask meanwhile.
    await macHearsOf(y)
    await w.companion.store.waitApproval(y.approval.id, y.waitToken, 0)
    expect((await w.mac.mirrors.ledMirror(y.approval.id))!.view.askerWaitedAt).toBeUndefined()
    const asks = w.door.asksSeen
    expect((await commandWaitsOnX(x)).body.approval.status).toBe('pending')
    // The withdrawal was relayed and refused in the companion's store.
    await until(() => w.door.asksSeen > asks, 'the withdrawal reached the companion\'s door')
    await w.journaled(y.approval.id, (v) => !!v.askerWaitedAt)
    await macHearsOf(y)
    expect((await yNow(y)).status).toBe('pending')
    expect(await xNow(x)).toMatchObject({ status: 'canceled', supersededBy: y.approval.id })
    expect(await openOnMac()).toEqual([y.approval.id])
  })

  it('the door withdraws only an ask that names that very ask, and one its command kept to the other for only while nobody waited on it', async () => {
    const x = await macAsk()
    const other = await macAsk()
    const y = await askedAgain(x)
    const kept = (earlier: string) => w.mac.relay.relayLedAsk({ op: 'cancel', id: y.approval.id, earlier: { id: earlier, how: 'kept' }, reason: 'a test' })
    expect(await kept(other.approval.id)).toMatchObject({ status: 409, body: { code: 'not_asked_again' } })
    expect(await kept(y.approval.id)).toMatchObject({ status: 409, body: { code: 'not_asked_again' } })
    expect((await yNow(y)).status).toBe('pending')
    await commandWaitsOn(y)
    expect(await kept(x.approval.id)).toMatchObject({ status: 409, body: { code: 'asker_waits' } })
    expect((await yNow(y)).status).toBe('pending')
    // And an ask already withdrawn is never marked as waited on afterwards: one of the two holds.
    const z = await askedAgain(other)
    expect(await w.mac.relay.relayLedAsk({ op: 'cancel', id: z.approval.id, earlier: { id: other.approval.id, how: 'kept' }, reason: 'a test' })).toMatchObject({ status: 200 })
    expect((await w.companion.store.waitApproval(z.approval.id, z.waitToken, 0)).approval).toMatchObject({ status: 'canceled', earlierStands: true })
    expect((await yNow(z)).askerWaitedAt).toBeUndefined()
  })
})

describe('his answer to one of the two is his answer to the step', () => {
  const deny = (x: MacAsk) => w.mac.store.answerApproval(x.approval.id, { decision: 'deny', digest: x.approval.digest, device: MAC })

  it('he denied X on the Mac before the new ask\'s state arrived: the new ask is withdrawn, so a later yes to it cannot run the step', async () => {
    const x = await macAsk()
    await deny(x)
    const y = await askedAgain(x)
    // Its command waits on it: withdrawn all the same.
    await commandWaitsOn(y)
    expect(await w.drain()).toMatchObject({ failed: 0 })
    await yWithdrawnForX(y, x, DENIED_ON_MAC)
    expect(await xNow(x)).toMatchObject({ status: 'denied' })
    expect(await until(async () => ((await openOnMac()).length === 0 ? true : null), 'nothing open on the Mac')).toBe(true)
    // The command, back on X (cli-ask-again.ts), reads his no.
    expect((await commandWaitsOnX(x)).body.approval).toMatchObject({ status: 'denied' })
    // A yes to the withdrawn ask is refused by its store.
    await expect(w.answer(y.approval)).rejects.toMatchObject({ code: 'already_canceled' })
  })

  it('he denied X on the Mac after the new ask\'s state arrived (the Mac alive, split from the host): the same', async () => {
    const x = await macAsk()
    const y = await askedAgain(x)
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    await macHearsOf(y)
    await deny(x)
    // What the answer route starts once the store took his answer.
    await w.mac.effects.askedAgainSeenHere(x.approval.id)
    await yWithdrawnForX(y, x, DENIED_ON_MAC)
  })

  /**
   * The same command run again on the host, with only the new ask's saved request (the run that
   * asked again gave up waiting and left it): the CLI's own loop, reading the companion's store as
   * a host does (the host view). A new ask of the step, were one made, is the Mac's: it is back.
   */
  async function commandRunAgain(y: Made, singleUse: boolean) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-asked-again-rerun-'))
    try {
      saveToken({
        id: y.approval.id, waitToken: y.waitToken, what: WHAT, detail: DETAIL, detailSha256: sha256Hex(DETAIL), singleUse,
        createdAt: y.approval.createdAt, expiresAt: y.approval.expiresAt, untilBack: true, session: `s:${SID}`,
        ...(singleUse ? { envelope: y.approval.detail } : {}),
      }, dir)
      const calls: string[] = []
      const said: string[] = []
      const call = async (name: string, a: Record<string, unknown>): Promise<OpCallResult> => {
        calls.push(`${name}:${String(a.id ?? 'new')}`)
        if (name === 'approval_wait' && a.id === y.approval.id) {
          return { ok: true, result: w.companion.ledAsks.hostAnswer(await w.companion.store.waitApproval(y.approval.id, String(a.token), 0, typeof a.reader === 'string' ? a.reader : undefined)) }
        }
        if (name === 'approval_wait') return { ok: true, result: await w.mac.store.waitApproval(String(a.id), String(a.token), 0) }
        if (name === 'approval_request') {
          try { return { ok: true, result: await macAsk(singleUse ? { singleUse: true } : {}) } } catch (err) { return { ok: false, status: 409, message: err instanceof Error ? err.message : String(err) } }
        }
        return { ok: false, status: 400, message: `nothing answers ${name} here` }
      }
      // The run's own clock moves with every reading, so a run left waiting gives up after a few reads.
      let now = Date.now()
      const code = await runApprove(
        { what: WHAT, detail: DETAIL, timeoutMs: 60_000, json: false, askerSession: SID, ...(singleUse ? { singleUse: true } : {}) },
        { call, say: (l) => { said.push(l) }, out: () => undefined, sleep: async () => undefined, tokenDir: dir, now: () => (now += 20_000) },
      )
      return { code, calls, said: said.join('\n'), saved: fs.readdirSync(dir) }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  it.each([['an ordinary ask', false], ['a single-use ask', true]] as const)('he denied X on the Mac, and the same command is run again with only the new ask saved (%s): it ends "denied" and asks nothing again', async (_kind, singleUse) => {
    const x = await macAsk(singleUse ? { singleUse: true } : {})
    const y = await askedAgain(x, singleUse ? { singleUse: true } : {})
    // The run that asked again took the new ask, gave up waiting and left it open and saved.
    await commandWaitsOn(y)
    // He denies X on the Mac before the Mac hears that the command took the new ask.
    await deny(x)
    expect(await w.drain()).toMatchObject({ failed: 0 })
    await until(async () => (await yNow(y)).status === 'canceled', 'the companion\'s ask is withdrawn')
    const rerun = await commandRunAgain(y, singleUse)
    expect(rerun.calls, rerun.said).toEqual([`approval_wait:${y.approval.id}`])
    expect(rerun.code, rerun.said).toBe(APPROVE_EXIT.denied)
    expect(rerun.said).toContain('Denied: the person denied this same step, asked as another approval.')
    expect(rerun.saved).toEqual([])
    // What the host read of the withdrawn ask says his no, and nothing new is on his devices: the
    // Mac lists no open ask, its own or the companion's.
    expect(w.companion.ledAsks.hostViewOf((await w.companion.store.waitApproval(y.approval.id, y.waitToken, 0)).approval)).toMatchObject({ status: 'canceled', deniedElsewhere: true, earlierStands: true })
    await yWithdrawnForX(y, x, DENIED_ON_MAC)
    expect(await openOnMac()).toEqual([])
  })

  it('a claim that does not hold withdraws nothing for an X he denied: the claim is checked before the state', async () => {
    const x = await macAsk()
    await deny(x)
    const y = await askedAgain(x, { proof: crypto.randomBytes(32).toString('hex') })
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    const asks = w.door.asksSeen
    await macHearsOf(y)
    expect(w.door.asksSeen).toBe(asks)
    expect((await yNow(y)).status).toBe('pending')
  })

  it('he denied a new ask nobody waits on: X is withdrawn as denied, and its command ends "denied"', async () => {
    const x = await macAsk()
    const y = await askedAgain(x)
    await w.answer(y.approval, 'deny')
    await w.journaled(y.approval.id, (v) => v.status === 'denied')
    await macHearsOf(y)
    expect(await xNow(x)).toMatchObject({ status: 'canceled', supersededBy: y.approval.id, deniedElsewhere: true, canceledReason: `Denied on the cloud companion as the same step (${y.approval.id})` })
    // What the command reads on its wait on X.
    expect((await commandWaitsOnX(x)).body.approval).toMatchObject({ status: 'canceled', deniedElsewhere: true })
  })

  it('he approved X while the command waits on the new ask: nobody approves that one in his place, and X names it', async () => {
    const x = await macAsk()
    await w.mac.store.answerApproval(x.approval.id, { decision: 'approve', digest: x.approval.digest, device: MAC })
    const y = await askedAgain(x)
    await commandWaitsOn(y)
    await macHearsOf(y)
    expect((await yNow(y)).status).toBe('pending')
    expect(await xNow(x)).toMatchObject({ status: 'approved', askedAgainAs: y.approval.id })
    expect((await request(w.macApp).get(`/api/v1/approvals/${x.approval.id}`)).body.approval).toMatchObject({ status: 'approved', askedAgainAs: y.approval.id })
    expect(await openOnMac()).toEqual([y.approval.id])
  })

  it('he approved X and its command read that yes: a new ask nobody waits on is withdrawn', async () => {
    const x = await macAsk()
    await w.mac.store.answerApproval(x.approval.id, { decision: 'approve', digest: x.approval.digest, device: MAC })
    expect((await commandWaitsOnX(x)).body).toMatchObject({ approval: { status: 'approved' }, used: true })
    const y = await askedAgain(x)
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    expect(await w.drain()).toMatchObject({ failed: 0 })
    await yWithdrawnForX(y, x, KEPT)
    expect((await xNow(x)).askedAgainAs).toBeUndefined()
  })
})

describe('the experiment turned off on the Mac', () => {
  it('while the ask asked again is still open, the two are settled as with it on: the one its command waits on stays, the companion\'s is withdrawn there', async () => {
    const x = await macAsk()
    const y = await askedAgain(x, { askKey: ASKING_CALL })
    await w.journaled(y.approval.id, (v) => v.status === 'pending')
    await macHearsOf(y)
    // The switch stops new asks only: he still has both cards, so exactly one of them must stay.
    await w.setExperiment(false)
    expect((await commandWaitsOnX(x)).body.approval.status).toBe('pending')
    expect((await copyReachesMac(x, ASKING_CALL)).body.code).toBe('ask_is_here')
    await yWithdrawnForX(y, x, KEPT)
    expect(await xNow(x)).toMatchObject({ status: 'pending' })
    expect(await until(async () => { const open = await openOnMac(); return open.length === 1 ? open : null }, 'one ask open on the Mac')).toEqual([x.approval.id])
  })

  it('with no ask of the companion\'s open: a wait and a copy of the asking call reach the Mac, its own ask is served as ever, and nothing is relayed', async () => {
    const x = await macAsk()
    const y = await askedAgain(x, { askKey: ASKING_CALL })
    await w.companion.store.cancelApproval(y.approval.id, y.waitToken, 'the command withdrew it')
    await w.journaled(y.approval.id, (v) => v.status === 'canceled')
    await macHearsOf(y)
    await w.setExperiment(false)
    const asks = w.door.asksSeen
    expect((await commandWaitsOnX(x)).body.approval.status).toBe('pending')
    expect((await copyReachesMac(x, ASKING_CALL)).body.code).toBe('ask_is_here')
    await w.mac.effects.askerWaitsHere(x.approval.id, x.waitToken)
    await w.mac.effects.askedAgainSeenHere(x.approval.id)
    expect(w.door.asksSeen).toBe(asks)
    expect(await xNow(x)).toMatchObject({ status: 'pending' })
  })
})
