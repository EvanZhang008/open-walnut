/**
 * The hand-back of led asks when the companion is not there, was restarted, or wrote behind its
 * store (src/core/approvals/led-state.ts, led-mirror-effects.ts), on two real stores with the
 * companion's real doors between them (tests/helpers/led-handback-world.ts).
 *
 * Pinned:
 *   - the count of an ask's changes is kept with the ask: it grows across a restart of the
 *     companion whose clock went back, an older snapshot written late never passes for a newer
 *     state, a state the journal lost is written again when the companion starts, and every write
 *     of the store that changes a led ask carries its count into the journal with that very state;
 *   - a pending mirror the Mac cannot refresh holds none of the Mac's own asks back: past its own
 *     end, or with the companion not answering; the person's click then reads words for a person,
 *     the card stays, and the mirror counts again once the companion answers;
 *   - the Mac tells a mirror's answer only while it is recent.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { HOST, SID, makeWorld, until, type World } from '../../helpers/led-handback-world.js'

const constantsBase = createMockConstants('walnut-led-handback-outage')
const ROOT = path.resolve(__dirname, '../../..')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
/** Every note the Mac sent into a session. */
const macTold = vi.hoisted(() => ({ sends: [] as string[] }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async (sid: string) => { macTold.sends.push(sid); return { id: `msg-${macTold.sends.length}` } }),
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
  expect(w.companion.journal.macDrains('approval-state')).toBe(true)
}, 120_000)

afterAll(async () => {
  if (env.before === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.before
  await w?.close()
})

beforeEach(async () => {
  await w.wipe()
  w.mac.relay._resetLedOwnerReachForTesting()
  macTold.sends.length = 0
})

const mirror = (id: string) => w.mac.mirrors.ledMirror(id)
const hears = async () => { expect(await w.drain()).toMatchObject({ failed: 0 }) }
const owned = (id: string) => w.companion.store.getApproval(id)
/** The Mac's own single-use ask of another task's step. */
const macSingleUse = (what: string, task = 'docs') => w.mac.store.createApproval({
  what, detail: 'make publish', detailRole: 'technical', outsideSwitch: true, untilBack: true, singleUse: true,
  requester: { host: HOST, taskId: `t-acme-${task}`, sessionId: `s-acme-${task}`, identity: 'verified' },
})
const macPlain = (what: string, task: string) => w.mac.store.createApproval({ what, requester: { host: HOST, taskId: `t-acme-${task}`, sessionId: `s-acme-${task}` }, untilBack: true, detailRole: 'technical' })
/** The companion's led-asks file as it is on disk. */
const ledFile = () => JSON.parse(fs.readFileSync(w.companion.ledAsks.ledAsksFile(), 'utf8')) as { version: 1; approvals: Array<Record<string, any>> }

describe('the count of an ask\'s changes is kept with the ask', () => {
  it('the companion restarts with its clock 60 s behind: the answer given after it still reaches the Mac\'s mirror', async () => {
    const y = (await w.ask('Push the release')).approval
    await hears()
    const before = (await mirror(y.id))!
    expect(before.view.status).toBe('pending')
    expect(before.rev).toBe((await owned(y.id))!.stateRev)
    await w.restartCompanion()
    const real = Date.now.bind(Date)
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() - 60_000)
    try {
      await w.answer(y)
      await w.journaled(y.id, (v) => v.status === 'approved')
    } finally {
      clock.mockRestore()
    }
    const rec = (await owned(y.id))!
    // Behind the clock the first state was counted on, and still a higher count.
    expect(rec.stateRev).toBe(before.rev + 1)
    expect(w.stateRecords().filter((r) => r.askId === y.id).map((r) => [r.stateRev, r.view.status])).toEqual([[before.rev + 1, 'approved']])
    expect(await w.drain()).toMatchObject({ failed: 0, skipped: 0 })
    expect(await mirror(y.id)).toMatchObject({ rev: before.rev + 1, view: { status: 'approved' } })
    expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'pending' })).map((a) => a.id)).not.toContain(y.id)
  })

  it('an older snapshot written after a newer state never passes for it: every ask is written again under its own stored count', async () => {
    const y = (await w.ask('Push the release')).approval
    await w.journaled(y.id, (v) => v.status === 'pending')
    // What a rewrite of every ask read just before the answer landed.
    const stale = fs.readFileSync(w.companion.ledAsks.ledAsksFile(), 'utf8')
    await w.answer(y)
    await w.journaled(y.id, (v) => v.status === 'approved')
    const answered = fs.readFileSync(w.companion.ledAsks.ledAsksFile(), 'utf8')
    fs.writeFileSync(w.companion.ledAsks.ledAsksFile(), stale)
    expect(await w.companion.ledState.journalEveryLedAsk()).toBe(1)
    fs.writeFileSync(w.companion.ledAsks.ledAsksFile(), answered)
    const counts = w.stateRecords().filter((r) => r.askId === y.id).map((r) => [r.view.status, r.stateRev])
    const pendingRev = counts.find(([s]) => s === 'pending')![1] as number
    const approvedRev = counts.find(([s]) => s === 'approved')![1] as number
    expect(pendingRev).toBeLessThan(approvedRev)
    await hears()
    expect((await mirror(y.id))?.view.status).toBe('approved')
    // Written again as it is now: the same count, so the Mac changes nothing.
    await w.companion.ledState.journalEveryLedAsk()
    expect(w.stateRecords().filter((r) => r.askId === y.id).map((r) => [r.view.status, r.stateRev])).toEqual([['approved', approvedRev]])
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 0, skipped: 1 })
    expect(await mirror(y.id)).toMatchObject({ rev: approvedRev, view: { status: 'approved' } })
  })

  it('the store\'s write landed and the journal\'s append was lost with the process: the state is written again when the companion starts', async () => {
    const y = (await w.ask('Push the release')).approval
    await hears()
    // The write of his yes as the store makes it, on disk, and no journal record of it.
    const file = ledFile()
    const rec = file.approvals.find((a) => a.id === y.id)!
    Object.assign(rec, { status: 'approved', answer: { decision: 'approve', at: new Date().toISOString(), mode: 'tap', device: { name: 'Test iPhone', kind: 'iphone' } }, stateRev: rec.stateRev + 1 })
    fs.writeFileSync(w.companion.ledAsks.ledAsksFile(), JSON.stringify(file))
    await w.restartCompanion()
    expect(w.stateRecords()).toEqual([])
    await hears()
    expect((await mirror(y.id))?.view.status, 'the Mac cannot know yet').toBe('pending')
    // What the start of a box that keeps led asks runs (src/web/server.ts).
    w.companion.ledState.rejournalLedAsksOnStart(0)
    await w.journaled(y.id, (v) => v.status === 'approved', 'the start wrote the lost state again')
    await hears()
    expect(await mirror(y.id)).toMatchObject({ rev: rec.stateRev, view: { status: 'approved' } })
    // The start hook is called where the companion's journal starts, and only a box that keeps led asks runs it.
    const server = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
    expect(server).toMatch(/companionJournalDueHandle = startCompanionJournalDue\(\)\n[\s\S]{0,400}rejournalLedAsksOnStart\(\)/)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/approvals/led-state.ts'), 'utf8')).toMatch(/export function rejournalLedAsksOnStart\([^)]*\): void \{\n  if \(!ledAsksBox\(\)\) return/)
  })

  it('every write of the store that changes a led ask counts it, and the journal carries that write\'s state under that count', async () => {
    const seen = new Map<string, number>()
    /** After one change of `id`: a higher count on the record, and a journal record of exactly that state and count. */
    const counted = async (id: string, what: string) => {
      const rec = (await owned(id))!
      expect(rec.stateRev, `${what}: the record carries a count`).toEqual(expect.any(Number))
      expect(rec.stateRev!, `${what}: the count grew`).toBeGreaterThan(seen.get(id) ?? 0)
      seen.set(id, rec.stateRev!)
      const state = await until(() => w.stateRecords().find((r) => r.askId === id && r.stateRev === rec.stateRev), `${what}: its state is in the journal under its count`)
      expect(state.view, what).toEqual(w.companion.store.viewOf(rec))
      // Never in a view: no client reads the count.
      expect('stateRev' in state.view, what).toBe(false)
    }
    // Made, answered, read by its command, told.
    const plain = await w.ask('Send the weekly note', { plain: true })
    await counted(plain.approval.id, 'made')
    await w.companion.store.setApprovalSummary(plain.approval.id, 'A summary written later')
    // (The asker said its own why: the summary is not kept, and nothing changes.)
    await w.answer(plain.approval)
    await counted(plain.approval.id, 'answered')
    expect(await w.companion.store.markAskerTold(plain.approval.id)).toBe(true)
    await counted(plain.approval.id, 'told')
    await w.companion.store.releaseAskerTold(plain.approval.id)
    await counted(plain.approval.id, 'the telling given back')
    expect((await w.companion.store.waitApproval(plain.approval.id, plain.waitToken, 0)).used).toBe(true)
    await counted(plain.approval.id, 'read and used by its command')
    // Single use: answered, spent.
    const once = await w.ask('Push the release')
    await counted(once.approval.id, 'made (single use)')
    await w.answer(once.approval)
    await counted(once.approval.id, 'answered (single use)')
    await w.companionConsume(once.approval, once.waitToken)
    await counted(once.approval.id, 'spent')
    // Withdrawn by its asker; read after it ended.
    const gone = await w.ask('Tag the build', { plain: true, taskId: 't-acme-tag', sessionId: 's-acme-tag' })
    await counted(gone.approval.id, 'made (to withdraw)')
    await w.companion.store.cancelApproval(gone.approval.id, gone.waitToken, 'the script was stopped')
    await counted(gone.approval.id, 'withdrawn')
    await w.companion.store.noteAskerRead(gone.approval.id)
    await counted(gone.approval.id, 'its end read')
    // Its task finished.
    const done = await w.ask('Upload the notes', { plain: true, taskId: 't-acme-up', sessionId: 's-acme-up' })
    await counted(done.approval.id, 'made (task to finish)')
    expect(await w.companion.store.withdrawTaskAsks('t-acme-up', 'Its task finished')).toBe(1)
    await counted(done.approval.id, 'withdrawn with its task')
    // Replaced by its task's newer single-use ask.
    await w.wipe()
    seen.clear()
    const older = await w.ask('Push the release (first try)')
    await counted(older.approval.id, 'made (to replace)')
    const newer = await w.ask('Push the release (second try)')
    expect((await owned(older.approval.id))?.status).toBe('canceled')
    await counted(older.approval.id, 'replaced by a newer ask of its task')
    await counted(newer.approval.id, 'made (the newer one)')
    // Run out on its clock.
    const clocked = await w.companion.store.createApproval({
      what: 'A step on a clock', detail: 'x', detailRole: 'technical', outsideSwitch: true, untilBack: false, timeoutMs: 1,
      requester: { host: HOST, taskId: 't-acme-clock', sessionId: 's-acme-clock', identity: 'verified' }, led: { host: HOST, epoch: 2 },
    })
    await counted(clocked.approval.id, 'made (on a clock)')
    const real = Date.now.bind(Date)
    const late = vi.spyOn(Date, 'now').mockImplementation(() => real() + 25 * 60 * 60_000)
    try { expect(await w.companion.store.sweepExpired()).toBeGreaterThan(0) } finally { late.mockRestore() }
    expect((await owned(clocked.approval.id))?.status).toBe('expired')
    await counted(clocked.approval.id, 'run out')
  })
})

describe('a pending mirror the Mac cannot refresh holds none of the Mac\'s own asks back', () => {
  it('the companion is down: his click reads words for a person and the card stays; another task\'s single-use ask goes through and the held sweep lets a held one go; the mirror counts again once the companion answers', async () => {
    const y = (await w.ask('Push the release')).approval
    await hears()
    await expect(macSingleUse('Publish the docs', 'before')).rejects.toMatchObject({ status: 409, code: 'biometric_pending' })
    const held = { id: 'held-1', what: 'Publish the docs', requester: { host: HOST, taskId: 't-acme-held', sessionId: 's-acme-held' }, reason: 'biometric_pending', state: 'held', heldAt: new Date().toISOString(), until: new Date(Date.now() + 3_600_000).toISOString(), releases: 0 } as never
    expect((await w.mac.store.heldSweepDeps(async () => true).verdict())(held)).toBe('wait')

    w.companionDown()
    const deny = await request(w.macApp).post(`/api/v1/approvals/${y.id}/answer`).send({ decision: 'deny', digest: y.digest, device: { name: 'Console', kind: 'web' } })
    expect(deny.status).toBe(503)
    expect(deny.body).toMatchObject({ code: 'owner_unreachable', notRun: true })
    // Words for a person: what happened, that nothing was decided, what to do. Never the command's words.
    expect(deny.body.error).toBe('The cloud companion keeps this approval, and it cannot be reached right now. Nothing was decided. Try again in a little while.')
    expect(deny.body.error).not.toMatch(/Do not make a new ask|read this one again/)
    // A session's or a host's command keeps the command's words.
    const wait = await request(w.macApp).post(`/api/v1/approvals/${y.id}/wait`).send({ token: 'x', wait_ms: 0 })
    expect(wait.status).toBe(503)
    expect(wait.body.error).toMatch(/Do not make a new ask: read this one again in a moment\./)
    // Nothing decided it: the mirror is as the companion last said, and the card is still in his lists.
    expect((await mirror(y.id))?.view.status).toBe('pending')
    expect((await mirror(y.id))?.lost).toBeUndefined()
    expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'pending' })).map((a) => a.id)).toContain(y.id)
    expect((await request(w.macApp).get('/api/v1/approvals')).body.approvals.map((a: { id: string }) => a.id)).toContain(y.id)
    // The Mac's own asks go on: the fence, the held sweep, and the caps count it no more.
    expect((await w.mac.effects.mirrorsOnHisDevices()).map((r) => r.id)).not.toContain(y.id)
    expect((await w.mac.store.heldSweepDeps(async () => true).verdict())(held)).toBe('go')
    const z = (await macSingleUse('Publish the docs')).approval
    expect(z.status).toBe('pending')
    await w.mac.store.cancelInternal(z.id, 'the test is done with it')

    // The companion answers again: the next contact that goes through counts the mirror again.
    w.companionUp()
    await hears()
    expect((await w.mac.effects.mirrorsOnHisDevices()).map((r) => r.id)).toContain(y.id)
    await expect(macSingleUse('Publish the docs', 'after')).rejects.toMatchObject({ status: 409, code: 'biometric_pending', message: expect.stringContaining(y.id) })
    expect((await w.mac.store.heldSweepDeps(async () => true).verdict())(held)).toBe('wait')
    // And he can answer it now.
    const yes = await request(w.macApp).post(`/api/v1/approvals/${y.id}/answer`).send({ decision: 'approve', digest: y.digest, device: { name: 'Console', kind: 'web' } })
    expect(yes.status, JSON.stringify(yes.body)).toBe(200)
    expect((await owned(y.id))?.status).toBe('approved')
  })

  it('nobody clicked and no command waits: the Mac asks the companion itself before it counts an open mirror, once its knowledge is old', async () => {
    const y = (await w.ask('Push the release')).approval
    await hears()
    w.companionDown()
    // The drain a moment ago went through: still counted, and nothing is asked.
    const asked = w.door.asksSeen
    await expect(macSingleUse('Publish the docs', 'fresh')).rejects.toMatchObject({ code: 'biometric_pending' })
    // A restart of the Mac, or a minute later: it knows nothing, asks, and gets no answer.
    w.mac.relay._resetLedOwnerReachForTesting()
    const z = (await macSingleUse('Publish the docs')).approval
    expect(z.status).toBe('pending')
    expect(w.mac.relay.ledOwnerReach().unreachable).toBe(true)
    await w.mac.store.cancelInternal(z.id, 'the test is done with it')
    expect(w.door.asksSeen, 'nothing reached the companion').toBe(asked)
    // The same question, answered: counted.
    w.companionUp()
    w.mac.relay._resetLedOwnerReachForTesting()
    await expect(macSingleUse('Publish the docs', 'again')).rejects.toMatchObject({ code: 'biometric_pending', message: expect.stringContaining(y.id) })
    expect(w.door.asksSeen).toBe(asked + 1)
    expect(w.mac.relay.ledOwnerReach()).toMatchObject({ unreachable: false })
    // Known for a minute: not asked again for the next ask.
    await expect(macSingleUse('Publish the docs', 'once more')).rejects.toMatchObject({ code: 'biometric_pending' })
    expect(w.door.asksSeen).toBe(asked + 1)
    expect(w.mac.effects.REACH_KNOWN_MS).toBe(60_000)
    expect(w.mac.effects.REACH_ASK_MS).toBeLessThanOrEqual(3_000)
  })

  it('the caps count it no more either, and a plain ask never waits on a mirror the Mac can hear of', async () => {
    for (let i = 0; i < 5; i++) await w.ask(`Chore ${i}`, { plain: true, taskId: 't-acme-loop', sessionId: 's-acme-loop' })
    await hears()
    await expect(macPlain('One more chore', 'loop')).rejects.toMatchObject({ status: 429, code: 'too_many_pending' })
    w.companionDown()
    expect((await w.mac.relay.relayLedAsk({ op: 'get', id: (await w.mac.mirrors.listLedMirrors())[0]!.id })).body.code).toBe('owner_unreachable')
    expect((await macPlain('One more chore', 'loop')).approval.status).toBe('pending')
  })

  it('past its own end: counted as expired, as the store counts its own, and its view is not touched', async () => {
    const y = (await w.ask('Push the release')).approval
    await hears()
    const view = (await mirror(y.id))!.view
    const afterEnd = Date.parse(view.expiresAt) + 1
    expect((await w.mac.effects.mirrorsOnHisDevices()).find((r) => r.id === y.id)?.status).toBe('pending')
    expect((await w.mac.effects.mirrorsOnHisDevices(afterEnd)).find((r) => r.id === y.id)?.status).toBe('expired')
    expect((await mirror(y.id))!.view).toEqual(view)
    expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'pending' })).map((a) => a.id)).toContain(y.id)
  })

  it('the experiment off and the companion\'s ask ended: no mirror is counted and nothing is asked of the companion', async () => {
    const y = (await w.ask('Push the release')).approval
    await w.answer(y, 'deny')
    await hears()
    await w.setExperiment(false)
    w.mac.relay._resetLedOwnerReachForTesting()
    const asked = w.door.asksSeen
    expect(await w.mac.effects.mirrorsOnHisDevices()).toEqual([])
    expect((await macSingleUse('Publish the docs')).approval.status).toBe('pending')
    expect(w.door.asksSeen).toBe(asked)
    expect(w.mac.relay.ledOwnerReach().knownMsAgo).toBeNull()
  })
})

describe('the Mac tells a mirror\'s answer only while it is recent', () => {
  it('an answer older than the limit of the Mac\'s own asks is never told, and its telling is not even taken; a recent one is told once', async () => {
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    await hears()
    expect(w.mac.tellAsker.REARM_WITHIN_MS).toBe(30 * 60_000)
    const real = Date.now.bind(Date)
    const asked = w.door.asksSeen
    const later = vi.spyOn(Date, 'now').mockImplementation(() => real() + w.mac.tellAsker.REARM_WITHIN_MS + 60_000)
    try {
      expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('none')
    } finally {
      later.mockRestore()
    }
    expect(w.door.asksSeen, 'the telling was not taken from the companion\'s store').toBe(asked)
    expect((await owned(y.id))?.askerToldAt).toBeUndefined()
    expect(macTold.sends).toEqual([])
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('told')
    expect(macTold.sends).toEqual([SID])
  })

  it('a state that arrives long after its answer arms no telling: the experiment off for weeks and on again', async () => {
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    // The answer is weeks old by the time the Mac hears of it.
    const file = path.join(w.HOME, 'approvals', 'led-mirrors.json')
    await hears()
    const mirrors = JSON.parse(await fsp.readFile(file, 'utf8')) as { mirrors: Array<{ id: string; view: { answer: { at: string } } }> }
    mirrors.mirrors.find((m) => m.id === y.id)!.view.answer.at = new Date(Date.now() - 21 * 24 * 60 * 60_000).toISOString()
    await fsp.writeFile(file, JSON.stringify(mirrors))
    w.mac.effects._resetMirrorEffectsForTesting({ grace: 0, retry: [] })
    const asked = w.door.asksSeen
    await w.mac.effects.rearmMirrorNotices()
    await new Promise((r) => setTimeout(r, 80))
    expect(w.door.asksSeen).toBe(asked)
    expect(macTold.sends).toEqual([])
  })
})
