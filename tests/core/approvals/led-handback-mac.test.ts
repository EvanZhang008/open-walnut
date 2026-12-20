/**
 * What the Mac does with the mirrors of the asks the cloud companion keeps
 * (src/core/approvals/led-mirrors.ts), on two real stores (tests/helpers/led-handback-world.ts):
 *
 *   - its lists hold both boxes' asks: the console's and the phone's `GET /api/v1/approvals`, and
 *     the list the Needs you line reads; a caller on a host gets a mirror as the host view;
 *   - a mirror never rings: its changes reach the screens, never the push channel;
 *   - the fence and the caps count a mirror: one single-use ask on his devices at a time across
 *     both boxes, and a task's own cap;
 *   - the asking session hears an answer nothing read once, never twice: from the companion
 *     through the host while it leads it, else from the Mac, and the companion's store decides
 *     which; the companion gives its telling back only when its note was not written for certain;
 *   - with the experiment off the Mac is as before on every one of these surfaces, the mirrors
 *     stay on disk, and they are back when it is turned on again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { DEVICE, HOST, SID, TASK_TITLE, makeWorld, until, type World } from '../../helpers/led-handback-world.js'

const constantsBase = createMockConstants('walnut-led-handback-mac')
const ROOT = path.resolve(__dirname, '../../..')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
/** Every note the Mac sent into a session. */
const macTold = vi.hoisted(() => ({ sends: [] as Array<{ sid: string; text: string; opts: Record<string, unknown> }> }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async (sid: string, text: string, opts: Record<string, unknown>) => { macTold.sends.push({ sid, text, opts }); return { id: `msg-${macTold.sends.length}` } }),
}))
/** The companion's lead of the asking host, and every note it handed to the host's Walnut server. */
const lead = vi.hoisted(() => ({ leads: false, delivers: 'delivered' as 'delivered' | 'not_delivered' | 'unknown', sent: [] as Array<{ host: string; sid: string; text: string; messageId: string }> }))
vi.mock('../../../src/core/leader/led-asks-tell.js', () => ({
  leadsHost: async () => lead.leads,
  deliverToLedSession: async (host: string, sid: string, text: string, messageId: string) => { lead.sent.push({ host, sid, text, messageId }); return lead.delivers },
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
  macTold.sends.length = 0
  lead.sent.length = 0
  Object.assign(lead, { leads: false, delivers: 'delivered' })
})

const mirror = (id: string) => w.mac.mirrors.ledMirror(id)
const hears = async () => { expect(await w.drain()).toMatchObject({ failed: 0 }) }
const listed = async (headers: Record<string, string> = {}) => {
  const res = await request(w.macApp).get('/api/v1/approvals').set(headers)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body.approvals as Array<Record<string, any>>
}
/** The Mac's own single-use ask of another task's step. */
const macSingleUse = (what: string, task = 'docs') => w.mac.store.createApproval({
  what, detail: 'make publish', detailRole: 'technical', outsideSwitch: true, untilBack: true, singleUse: true,
  requester: { host: HOST, taskId: `t-acme-${task}`, sessionId: `s-acme-${task}`, identity: 'verified' },
})
const macPlain = (what: string, task: string) => w.mac.store.createApproval({ what, requester: { host: HOST, taskId: `t-acme-${task}`, sessionId: `s-acme-${task}` }, untilBack: true, detailRole: 'technical' })

describe('the Mac\'s lists hold both boxes\' asks', () => {
  it('the list route and the Needs you list show a mirror beside the Mac\'s own ask, newest first; a host caller gets the mirror as the host view', async () => {
    const z = (await macPlain('Send the weekly note', 'notes')).approval
    await new Promise((r) => setTimeout(r, 5))
    const y = (await w.ask('Push the release')).approval
    expect((await listed()).map((a) => a.id), 'not before the Mac hears of it').toEqual([z.id])
    await hears()
    const both = await listed()
    expect(both.map((a) => a.id)).toEqual([y.id, z.id])
    // The person reads the whole ask, as on the companion.
    expect(both[0]).toMatchObject({ owner: 'companion', status: 'pending', what: 'Push the release', requester: { taskTitle: TASK_TITLE }, context: { why: 'The checks passed.' } })
    expect(both[0]!.waitTokenHash).toBeUndefined()
    expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'pending' })).map((a) => a.id)).toEqual([y.id, z.id])
    // A caller on a host: never the task's title, the asker context or a summary of an ask the companion keeps.
    const fromHost = await listed({ 'x-walnut-origin': `host:${HOST}` })
    const led = fromHost.find((a) => a.id === y.id)!
    expect(Object.keys(led.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    expect(led.context).toBeUndefined()
    expect(led.owner).toBeUndefined()
    // Decided: off the pending list, in the history.
    await w.answer(y, 'deny')
    await hears()
    expect((await listed()).map((a) => a.id)).toEqual([z.id])
    const all = (await request(w.macApp).get('/api/v1/approvals?status=all')).body.approvals as Array<Record<string, any>>
    expect(all.find((a) => a.id === y.id)).toMatchObject({ status: 'denied', answer: { decision: 'deny', device: DEVICE } })
  })

  it('every list the person reads on the Mac goes through the one merged list', () => {
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    expect(read('src/core/user-status-sync.ts')).toMatch(/approvalItemsByTask\(await listApprovalsWithMirrors\(\{ status: 'pending' \}\)\)/)
    const route = read('src/web/routes/approvals-v1.ts')
    expect(route).toContain("const { listApprovalsWithMirrors: listApprovals } = await import('../../core/approvals/approval-lists.js')")
    expect(route).not.toMatch(/import \{[^}]*\blistApprovals\b[^}]*\} from '\.\.\/\.\.\/core\/approvals\/store\.js'/)
  })
})

describe('a mirror never rings', () => {
  it('a mirror\'s change reaches the screens and not the push channel; the Mac\'s own ask reaches both', async () => {
    const pushes: string[] = []
    const screens: string[] = []
    const { bus } = w.mac.bus
    bus.subscribe('approvals', (e) => { pushes.push((e.data as { id: string }).id) })
    bus.subscribe('web-ui', (e) => { if (e.name === 'approval:changed') screens.push((e.data as { id: string }).id) })
    try {
      const y = (await w.ask('Push the release')).approval
      await hears()
      await w.answer(y)
      await hears()
      const z = (await macPlain('Send the weekly note', 'notes')).approval
      await until(() => pushes.includes(z.id) && screens.includes(z.id), 'the Mac\'s own ask is announced to both')
      expect(screens.filter((id) => id === y.id).length, 'made and answered').toBe(2)
      expect(pushes).not.toContain(y.id)
    } finally {
      bus.unsubscribe('approvals')
      bus.unsubscribe('web-ui')
    }
  })
})

describe('the fence and the caps count a mirror', () => {
  it('a single-use ask the companion keeps is on his devices: the Mac\'s single-use ask of another task waits behind it, and goes through once it ended', async () => {
    const y = (await w.ask('Push the release')).approval
    // Before the Mac hears of it, it cannot count it.
    const early = (await macSingleUse('Publish the docs', 'early')).approval
    await w.mac.store.cancelInternal(early.id, 'the test is done with it')
    await hears()
    await expect(macSingleUse('Publish the docs')).rejects.toMatchObject({ status: 409, code: 'biometric_pending' })
    // A plain ask is no single-use ask: asked as always.
    expect((await macPlain('Send the weekly note', 'notes')).approval.status).toBe('pending')
    await w.answer(y)
    await hears()
    expect((await macSingleUse('Publish the docs')).approval.status).toBe('pending')
  })

  it('a task\'s asks on the companion count toward its cap on the Mac', async () => {
    for (let i = 0; i < 5; i++) await w.ask(`Chore ${i}`, { plain: true, taskId: 't-acme-loop', sessionId: 's-acme-loop' })
    await hears()
    await expect(macPlain('One more chore', 'loop')).rejects.toMatchObject({ status: 429, code: 'too_many_pending' })
    expect((await macPlain('Another task\'s chore', 'other')).approval.status).toBe('pending')
  })

  it('a mirror lost with the companion\'s data counts no more', async () => {
    const y = (await w.ask('Push the release')).approval
    await hears()
    await expect(macSingleUse('Publish the docs')).rejects.toMatchObject({ code: 'biometric_pending' })
    await fsp.rm(w.companion.ledAsks.ledAsksFile(), { force: true })
    expect((await request(w.macApp).get(`/api/v1/approvals/${y.id}`)).status).toBe(410)
    await until(() => mirror(y.id).then((m) => !!m?.lost), 'the mirror is marked lost')
    expect((await macSingleUse('Publish the docs')).approval.status).toBe('pending')
  })
})

describe('the asking session hears an answer nothing read, once', () => {
  const noteOf = (text: string, id: string) => {
    expect(text).toContain('Approved')
    expect(text).toContain(id)
    expect(text).toContain('Walnut: approvals')
  }

  it('while the companion leads the host it tells the session through the host; the Mac, hearing of it later, tells nothing', async () => {
    lead.leads = true
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('told')
    expect(lead.sent).toHaveLength(1)
    // The note's id is one the host takes as given, and the same on every try: a resend is written once.
    expect(lead.sent[0]).toMatchObject({ host: HOST, sid: SID, messageId: w.companion.ledState.toldMessageId(y.id) })
    expect(lead.sent[0]!.messageId).toMatch(/^qm-[A-Za-z0-9-]{1,64}$/)
    noteOf(lead.sent[0]!.text, y.id)
    // Once: a second timer, or a restart's re-arm, sends nothing.
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('read')
    await hears()
    expect((await mirror(y.id))?.view.askerToldAt).toBeTruthy()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    expect(lead.sent).toHaveLength(1)
    expect(macTold.sends).toEqual([])
  })

  it('the Mac leads the host again: the companion sends nothing, and the Mac tells the session when it hears the decision, once', async () => {
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('not_leading')
    expect((await w.companion.store.getApproval(y.id))?.askerToldAt).toBeUndefined()
    await hears()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('told')
    expect(macTold.sends).toHaveLength(1)
    expect(macTold.sends[0]).toMatchObject({ sid: SID, opts: { source: 'walnut-notify', taskId: w.taskId, endsWait: true } })
    noteOf(macTold.sends[0]!.text, y.id)
    // The telling is the companion's store's: a second try on either box gets none, before and after the Mac hears of the mark.
    expect((await w.companion.store.getApproval(y.id))?.askerToldAt).toBeTruthy()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    lead.leads = true
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('read')
    await hears()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    expect(macTold.sends).toHaveLength(1)
    expect(lead.sent).toEqual([])
  })

  it('the companion took the telling and its note was not written for certain (the host refused the lead): it gives the telling back, and the Mac tells', async () => {
    lead.leads = true
    lead.delivers = 'not_delivered'
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('none')
    expect(lead.sent).toHaveLength(1)
    expect((await w.companion.store.getApproval(y.id))?.askerToldAt).toBeUndefined()
    await hears()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('told')
    expect(macTold.sends.map((s) => s.sid)).toEqual([SID])
  })

  it('the companion\'s note was handed over and its answer never came: the note may be in the session, so the telling is kept and the Mac sends no second one', async () => {
    lead.leads = true
    lead.delivers = 'unknown'
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('unknown')
    expect(lead.sent).toHaveLength(1)
    // The telling stays taken on the companion's store.
    expect((await w.companion.store.getApproval(y.id))?.askerToldAt).toBeTruthy()
    // Before the Mac hears of the mark, and after: it gets no telling and sends nothing.
    expect(await w.mac.relay.relayLedAsk({ op: 'tell', id: y.id })).toMatchObject({ status: 200, body: { first: false } })
    await hears()
    expect((await mirror(y.id))?.view.askerToldAt).toBeTruthy()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    // The companion does not try again either: one note at most.
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('read')
    expect(lead.sent).toHaveLength(1)
    expect(macTold.sends).toEqual([])
  })

  it('the command read the answer itself: nobody tells the session, on a mirror that already says so or one that does not yet', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release')
    await hears()
    await w.answer(y)
    await hears()
    // Read through the Mac's relay after the Mac's last drain: the mirror still says unread.
    expect((await request(w.macApp).post(`/api/v1/approvals/${y.id}/wait`).send({ token: waitToken, wait_ms: 0 })).body.approval.status).toBe('approved')
    expect((await mirror(y.id))?.view.readAt).toBeUndefined()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    lead.leads = true
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('read')
    await hears()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    expect(macTold.sends).toEqual([])
    expect(lead.sent).toEqual([])
  })

  it('the companion is not reached: the Mac sends nothing and asks again later; an ask lost with the companion\'s data is never told as approved', async () => {
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    await hears()
    w.companionDown()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('later')
    expect(macTold.sends).toEqual([])
    w.companionUp()
    await fsp.rm(w.companion.ledAsks.ledAsksFile(), { force: true })
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('none')
    expect(macTold.sends).toEqual([])
  })

  it('an ask taken on its host\'s word, whose session the Mac does not hold yet: tried again later with nothing taken, and the named session is told once the Mac holds it', async () => {
    // Started on the host while the Mac was away: the Mac has no record of it when the ask's answer arrives.
    const NAMED = '11111111-2222-4333-8444-555555555529'
    // Its own task (a task has one active session at a time, and w.taskId has SID).
    const namedTask = (await w.mac.tasks.addTask({ title: 'Survey the marina berths', project: 'Acme' })).task.id
    const y = (await w.ask('Push the release', { sessionId: NAMED, taskId: namedTask, hostWord: true })).approval
    await w.answer(y)
    await hears()
    expect((await mirror(y.id))?.view.requester).toMatchObject({ sessionId: NAMED, hostWord: true })
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('later')
    // Nobody else of the task is told meanwhile, and the telling is still the companion's store's to give.
    expect(macTold.sends).toEqual([])
    expect((await w.companion.store.getApproval(y.id))?.askerToldAt).toBeUndefined()
    // The Mac takes the session from its host, under the task and on the host the ask names.
    await w.mac.sessions.createSessionRecord(NAMED, namedTask, 'Acme', '/tmp', { title: 'Survey the marina berths', host: HOST })
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('told')
    expect(macTold.sends.map((s) => s.sid)).toEqual([NAMED])
    expect(macTold.sends[0]!.opts).toMatchObject({ taskId: namedTask })
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    // A session the Mac holds under another task is not the one the host named: nobody, and no later try.
    const z = (await w.ask('Push the release notes', { sessionId: SID, taskId: namedTask, hostWord: true })).approval
    await w.answer(z)
    await hears()
    expect(await w.mac.effects.tellMirrorAsker(z.id)).toBe('none')
    expect(macTold.sends).toHaveLength(1)
  })

  it('an ask still open, or withdrawn by its asker, has no telling to give', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release')
    expect(await w.mac.relay.relayLedAsk({ op: 'tell', id: y.id })).toMatchObject({ status: 200, body: { first: false } })
    await w.companion.store.cancelApproval(y.id, waitToken, 'the script was stopped')
    expect(await w.mac.relay.relayLedAsk({ op: 'tell', id: y.id })).toMatchObject({ status: 200, body: { first: false } })
    await hears()
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('none')
    expect(await w.companion.ledState.tellLedAsker(y.id)).toBe('none')
    expect(macTold.sends).toEqual([])
  })
})

describe('the experiment off on the Mac', () => {
  it('with no led ask open, the lists, the fence and the caps ignore the mirrors, which stay on disk and are back when it is on again; an id with no mirror is unknown as before', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release')
    const chores: string[] = []
    for (let i = 0; i < 5; i++) chores.push((await w.ask(`Chore ${i}`, { plain: true, taskId: 't-acme-loop', sessionId: 's-acme-loop' })).approval.id)
    // Answered and spent: nothing of it is left for its command to take.
    await w.answer(y)
    expect((await w.companionConsume(y, waitToken)).used).toBe(true)
    for (const id of chores) await w.companion.store.cancelInternal(id, 'the test is done with it')
    await hears()
    const file = path.join(w.HOME, 'approvals', 'led-mirrors.json')
    const onDisk = fs.readFileSync(file, 'utf8')
    expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'all' })).length).toBe(6)

    await w.setExperiment(false)
    expect(await w.mac.mirrors.keepsLedMirrors()).toBe(false)
    expect(await listed()).toEqual([])
    expect(await w.mac.lists.listApprovalsWithMirrors({ status: 'all' })).toEqual([])
    expect(await w.mac.mirrors.ledMirrorRows()).toEqual([])
    // A led ask's id this Mac holds no mirror of is unknown here, as any unknown id, and nothing is relayed.
    const seen = w.door.asksSeen
    const unknown = await request(w.macApp).get('/api/v1/approvals/apr-Ab3_xYz09-Qw')
    const led = await request(w.macApp).get('/api/v1/approvals/apr-C1Zz3_xYz09-QwErTy')
    expect(led.status).toBe(unknown.status)
    expect(led.body).toEqual(unknown.body)
    expect(w.door.asksSeen).toBe(seen)
    // The caps and the fence count the Mac's own asks alone.
    expect((await macPlain('One more chore', 'loop')).approval.status).toBe('pending')
    expect(fs.readFileSync(file, 'utf8'), 'the mirrors are left as they are').toBe(onDisk)
    // The drain no longer names the kind: nothing new is taken, nothing more is written.
    await hears()
    expect(w.companion.journal.macDrains('approval-state')).toBe(false)

    await w.setExperiment(true)
    expect((await w.mac.lists.listApprovalsWithMirrors({ status: 'all' })).length).toBe(7)
    expect((await mirror(y.id))?.view.status).toBe('approved')
  })

  it('an ask the companion took before it was turned off is still his to answer: its id is relayed, and its answer nothing read is told once', async () => {
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    await hears()
    await w.setExperiment(false)
    const seen = w.door.asksSeen
    const led = await request(w.macApp).get(`/api/v1/approvals/${y.id}`)
    expect(led.status, JSON.stringify(led.body)).toBe(200)
    expect(led.body.approval).toMatchObject({ id: y.id, status: 'approved', owner: 'companion' })
    expect(w.door.asksSeen).toBe(seen + 1)
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('told')
    expect(macTold.sends.map((s) => s.sid)).toEqual([SID])
    expect(await w.mac.effects.tellMirrorAsker(y.id)).toBe('read')
    expect(macTold.sends.map((s) => s.sid)).toEqual([SID])
  })

  it('off, a single-use ask the companion still keeps is on his devices until it ends: it holds the next one back as with it on, and no longer once it ended', async () => {
    const y = (await w.ask('Push the release')).approval
    await hears()
    await w.setExperiment(false)
    expect(await w.mac.mirrors.keepsLedMirrors()).toBe(true)
    expect((await listed()).map((a) => a.id)).toEqual([y.id])
    await expect(macSingleUse('Publish the docs')).rejects.toMatchObject({ code: 'biometric_pending', message: expect.stringContaining(y.id) })
    // He answers it on his phone; the Mac still drains its states, so it hears the end.
    await w.answer(y, 'deny')
    await hears()
    expect((await mirror(y.id))?.view.status).toBe('denied')
    expect(await w.mac.mirrors.keepsLedMirrors()).toBe(false)
    expect(await listed()).toEqual([])
    expect((await macSingleUse('Publish the docs')).approval.status).toBe('pending')
  })
})
