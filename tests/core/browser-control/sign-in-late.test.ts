/**
 * A hand-off that outlives its page (src/core/browser-control/sign-in-late.ts, sign-in-ring.ts),
 * over the real routes, a real hub and a real approvals store in a temp dir, with the browser
 * faked at the hub. 2026-12-05, real use: the person's notification was held by their Focus, the
 * page's passkey request ran out after 4 minutes, the agent gave up waiting at 10, and their yes
 * an hour later (on their phone) brought an expired page up on a computer and woke nobody: "the
 * handed-over page expired with no reminder, and he could not find Take over".
 *
 * The class: an ask whose page stopped waiting before the person answered, and an answer of theirs
 * that reached nobody. Guards:
 *   - once the page's held request ran out, the card is replaced by one that says so (once), and
 *     the agent's answers and the Browser view say it;
 *   - their yes then is "ready": no dead page comes up; the task does the step again, and the tab
 *     goes to them the moment the page asks, with no second card; the yes holds a few minutes, once;
 *   - their yes after the ask's own hour (the 12-05 case) still reaches the task;
 *   - every way an ask ends is told to the task when no call of its agent's read it, or says why
 *     not; every kind of ask says how long its page waits, or why nothing runs out;
 *   - the agent is told where the person was really asked (a card only, while their Focus holds
 *     the notification) and the button they press by its name on their screen;
 *   - a tab that went to the person and was left unfinished (their yes came from a phone, away from
 *     that computer) gets one card saying where it waits, by every way a tab goes to them; the
 *     agent is told they may be away; and their Done, however late, still reaches the task.
 * Fake data only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-sign-in-late'))

/** Whether the task has a session to tell, and what it was told. */
const task = vi.hoisted(() => ({ session: true, told: [] as Array<{ outcome: string; body: string; about: string }> }))
vi.mock('../../../src/core/browser-control/sign-in-late.js', async (actual) => ({
  ...(await actual<typeof import('../../../src/core/browser-control/sign-in-late.js')>()),
  taskSession: async () => (task.session ? { sessionId: 's-late-1', taskId: 't-late-1' } : null),
  tellTask: async (_r: unknown, outcome: string, body: string, about: string) => { task.told.push({ outcome, body, about }); return task.session },
}))
/** Whether quiet mode (the person's Focus) holds a push now. */
const quiet = vi.hoisted(() => ({ on: false }))
vi.mock('../../../src/core/push/quiet-hold.js', async (actual) => ({
  ...(await actual<typeof import('../../../src/core/push/quiet-hold.js')>()),
  quietHoldsPushNow: async () => quiet.on,
}))

import express from 'express'
import { browserV1Router, _resetBrowserRoutesForTesting } from '../../../src/web/routes/browser-v1.js'
import { approvalsV1Router } from '../../../src/web/routes/approvals-v1.js'
import * as h from '../../../src/core/browser-control/hub.js'
import * as store from '../../../src/core/approvals/store.js'
import { passkeyNote } from '../../../src/core/browser-control/passkey-ask.js'
import { _resetSignInRingForTesting, _setRingDepsForTesting, _setTellAfterForTesting, doneDue, lapseDue, remindDue, signInTaken, tellIfUnheard } from '../../../src/core/browser-control/sign-in-ring.js'
import { ASK_MS, TAKEN_KEEP_MS, _resetSignInAsksForTesting, getAsk, markTaken, openAsk } from '../../../src/core/browser-control/sign-in-ask.js'
import { HOLD_MS } from '../../../packages/browser-extension/src/agent-passkey-page'
import { withTestRun } from '../../../src/core/test-run.js'
import { log } from '../../../src/logging/index.js'

const late = await vi.importActual<typeof import('../../../src/core/browser-control/sign-in-late.js')>('../../../src/core/browser-control/sign-in-late.js')
const { END_TOLD, PAGE_WAITS, PASSKEY_HOLD_MS, READY_MS, TAKEN_IDLE_MS, STILL_STARTS, TAKEN_REMINDS, _resetSignInLateForTesting, endNote, grantReady, howToAct, lapsedNote, lateWords, readyNote, stillNote, stillWords, takeReady, whereAsked } = late

const ROOT = path.resolve(__dirname, '../../..')
const A = { device: 'extension-aaaaaa', label: 'Browser A', browser: 'chrome', version: '9.9', caps: ['screenshot', 'takeover', 'input-v2', 'view-stream'] }
const AGENT = { 'x-walnut-caller-kind': 'agent' }
const EXT = { 'x-test-extension': A.device }
const TAB = 43
const HOST = 'accounts.shop.example.test'
const PAGE = `https://${HOST}/signin/passkey`
/** A time by which every open passkey ask's page has stopped waiting. */
const afterHold = () => Date.now() + PASSKEY_HOLD_MS + 11_000

let server: Server
let base = ''
let timer: ReturnType<typeof setInterval> | undefined
let seen: Array<{ action: string; args: Record<string, unknown> }> = []

async function request(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${base}${route}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: await r.json() as Record<string, any> }
}
const act = (action: string, extra: Record<string, unknown> = {}) => request('POST', '/browser/act', { action, device: A.device, tab: TAB, ...extra }, AGENT)
/** The extension: a page in the tab asked for a passkey while the person was not looking at it. */
const pageAsks = (extra: Record<string, unknown> = {}) => request('POST', '/browser/passkey', { tab: TAB, op: 'get', host: HOST, owner: 'agent', ...extra }, EXT)
const cards = async () => (await store.listApprovals({ status: 'pending' })).filter((a) => /passkey|^Take over /.test(a.what))
async function answer(id: string, decision: 'approve' | 'deny') {
  const approval = await store.getApproval(id)
  await store.answerApproval(id, { decision, digest: approval!.digest, device: { kind: 'ios-app', name: 'Test Phone' } })
}
const takeOvers = () => seen.filter((c) => c.action === 'view_takeover')
/** A time by which every tab that went to the person was left long enough to remind them. */
const afterIdle = () => Date.now() + TAKEN_IDLE_MS + 1000
const stillCards = async () => (await store.listApprovals({ status: 'pending' })).filter((a) => a.what.startsWith(STILL_STARTS))
/** Whether the person has the tab, as the fake browser reports it. */
let theirs = false
/** What the fake browser saw of an ask at the moment it was told to hand the tab back. */
let endAtHandBack: unknown = 'no hand-back'
/** The page stopped waiting: the first card is gone and the late one asks. */
async function lapsed(): Promise<{ request: string; card: string }> {
  const asked = await pageAsks()
  expect(await lapseDue(afterHold())).toEqual([asked.body.request])
  await vi.waitFor(async () => expect((await cards()).map((c) => c.what)).toEqual([`Ready to use your passkey on ${HOST} for a Walnut agent?`]))
  return { request: asked.body.request, card: (await cards())[0].id }
}

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  // The extension's token names its device; here a header stands in for the token.
  app.use((req, _res, next) => { const d = req.headers['x-test-extension']; if (typeof d === 'string') (req as unknown as { deviceName: string }).deviceName = d; next() })
  app.use((req, _res, next) => withTestRun(req.headers['x-walnut-test-run'] as string | undefined, next))
  app.use('/api/v1', browserV1Router, approvalsV1Router)
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => server.once('listening', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
}, 60_000)

afterAll(async () => {
  if (timer) clearInterval(timer)
  _setTellAfterForTesting()
  h._resetBrowserHubForTesting()
  await new Promise<void>((r) => server.close(() => r()))
})

beforeEach(async () => {
  if (timer) clearInterval(timer)
  for (const a of await store.listApprovals({ status: 'pending' })) await store.cancelInternal(a.id, 'test reset')
  h._resetBrowserHubForTesting()
  _resetBrowserRoutesForTesting()
  _resetSignInAsksForTesting()
  _resetSignInRingForTesting()
  _resetSignInLateForTesting()
  // No timer tells the task behind a test's back: each test asks for the tell itself (tellIfUnheard).
  _setTellAfterForTesting(60 * 60_000)
  task.session = true
  task.told = []
  quiet.on = false
  seen = []
  theirs = false
  endAtHandBack = 'no hand-back'
  await h.poll(A, 0)
  h.ownTab(A.device, TAB, 'agent', { url: PAGE, title: 'Sign in' })
  timer = setInterval(async () => {
    for (const cmd of await h.poll(A, 0)) {
      seen.push({ action: cmd.action, args: cmd.args })
      if (cmd.action === 'tabs') h.answer(A.device, cmd.id, true, { tabs: [{ id: TAB, owner: 'agent', url: PAGE, ...(theirs ? { driving: true } : {}) }] })
      else if (cmd.action === 'view_takeover') { theirs = true; h.answer(A.device, cmd.id, true, { tab: cmd.args.tab, driving: true }) }
      else if (cmd.action === 'view_handback') { theirs = false; endAtHandBack = openAsk(A.device, TAB, 'agent') ? 'open' : 'ended'; h.answer(A.device, cmd.id, true, { tab: cmd.args.tab, driving: false }) }
      else h.answer(A.device, cmd.id, true, { tab: TAB, url: PAGE, title: 'Sign in' })
    }
  }, 10)
})

describe('the page stopped waiting before the person answered', () => {
  it('not before its few minutes; then the card is replaced by one that says so, once', async () => {
    const asked = await pageAsks()
    const [first] = await cards()
    expect(first.what).toBe(`Take over the ${HOST} tab to use your passkey for a Walnut agent`)
    expect(await lapseDue(Date.now() + PASSKEY_HOLD_MS - 5000)).toEqual([])
    expect(openAsk(A.device, TAB, 'agent')?.lapsed).toBeUndefined()

    expect(await lapseDue(afterHold())).toEqual([asked.body.request])
    expect(openAsk(A.device, TAB, 'agent')?.lapsed).toBeGreaterThan(0)
    await vi.waitFor(async () => expect(await cards()).toHaveLength(1))
    const [card] = await cards()
    expect(card.id).not.toBe(first.id)
    expect(card.what).toBe(`Ready to use your passkey on ${HOST} for a Walnut agent?`)
    expect(card.detail).toMatch(/The page waited 4 minutes and stopped, so nothing you press there works now/)
    expect(card.detail).toMatch(/Approve when you are at the computer with Browser A: the task asks the page again, and within a minute the tab comes up there with the passkey prompt\. You are not asked a second time/)
    expect(card).toMatchObject({ outsideSwitch: true, detailRole: 'summary' })
    // The card that promised "Approve and the prompt shows" is gone, with why.
    expect(await store.getApproval(first.id)).toMatchObject({ status: 'canceled', canceledReason: 'The page stopped waiting for your passkey' })
    // Once: the one reminder of that ask.
    expect(await lapseDue(afterHold())).toEqual([])
    expect(await cards()).toHaveLength(1)
  })

  it('the agent is told on every step, and its waiting call says what the person presses now', async () => {
    const { request: id } = await lapsed()
    const step = await act('snapshot')
    expect(step.body.hand_off).toMatchObject({ why: 'passkey_needs_person', request: id, note: lapsedNote(HOST, { rung: true }) })
    expect(step.body.hand_off.note).toMatch(/its request ran out/)
    expect(step.body.hand_off.note).toMatch(/Do not tell them to press Touch ID/)
    const wait = await act('request_sign_in', { request: id })
    expect(wait.status).toBe(202)
    expect(wait.body).toMatchObject({ code: 'sign_in_waiting', request: id, kind: 'passkey', lapsed: true, rung: true })
    expect(wait.body.how).toMatch(/^press Approve on Walnut's card that starts "Ready to use your passkey" when they are at their computer/)
    expect(wait.body.error).toBe(lapsedNote(HOST, { rung: true }))
  })

  it('a tab the person has is not lapsed: they are using it', async () => {
    await pageAsks()
    h.noteTab(A.device, TAB, { driving: true })
    expect(await lapseDue(afterHold())).toEqual([])
    expect(openAsk(A.device, TAB, 'agent')?.lapsed).toBeUndefined()
  })

  it('the page asked again by itself: its request is held again, the reminder stays the one card, and their yes is the take-over', async () => {
    const { request: id, card } = await lapsed()
    expect((await pageAsks()).body).toMatchObject({ asked: true, request: id })
    expect(openAsk(A.device, TAB, 'agent')?.lapsed).toBeUndefined()
    expect((await cards()).map((c) => c.id)).toEqual([card])
    await answer(card, 'approve')
    await vi.waitFor(() => expect(takeOvers()).toHaveLength(1))
    expect(openAsk(A.device, TAB, 'agent')?.id).toBe(id)
    // It runs out a second time: no second reminder.
    h.noteTab(A.device, TAB, { driving: false })
    await lapseDue(afterHold())
    expect(await cards()).toHaveLength(0)
  })
})

describe('their yes after the page stopped waiting is "ready"', () => {
  it('no dead page comes up: the ask ends as ready, the agent does the step again, and the tab goes to them as the page asks, with no second card', async () => {
    const { request: id, card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(getAsk(id)?.end?.why).toBe('ready'))
    expect(takeOvers()).toHaveLength(0)
    expect(await cards()).toHaveLength(0)
    // The agent's waiting call reads it, with what to do now.
    const read = await act('request_sign_in', { request: id })
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body).toMatchObject({ signIn: 'ready', ready: true, note: readyNote({ site: HOST }) })
    expect(read.body.note).toMatch(/Do the step that asks for the passkey again now/)
    // Read by the agent itself: its task is not told a second time.
    await vi.waitFor(() => expect(getAsk(id)?.heard).toBe(true))
    expect(await tellIfUnheard(id)).toBe(false)
    expect(task.told).toEqual([])
    expect((await act('snapshot')).body.hand_off).toBeUndefined()

    // The agent did the step again: the page asks, and the tab goes to them at once.
    const again = await pageAsks()
    expect(again.body).toMatchObject({ ok: true, asked: true })
    expect(again.body.request).not.toBe(id)
    expect(takeOvers()).toHaveLength(1)
    expect(takeOvers()[0].args).toMatchObject({ tab: TAB, owner: 'agent' })
    expect(h.viewOf('agent').tabs[0]?.driving).toBe(true)
    expect(await cards()).toHaveLength(0)
    // The agent waits for their Done on the new ask: told they have the tab, and no card is made for it.
    const wait = await act('request_sign_in', { text: 'your passkey' })
    expect(wait.body).toMatchObject({ code: 'sign_in_waiting', request: again.body.request, driving: true })
    expect(wait.body.error).toMatch(/they have the tab in front of them in their browser now/)
    expect(await cards()).toHaveLength(0)
    expect((await request('POST', '/browser/handback', { tab: TAB }, EXT)).body).toMatchObject({ handedBack: true })
    expect((await act('request_sign_in', { request: again.body.request })).body).toMatchObject({ done: true, signIn: 'done' })
  })

  it('the yes is used once: the next passkey step asks them again', async () => {
    const { card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')).toBeUndefined())
    await pageAsks()
    expect(takeOvers()).toHaveLength(1)
    await request('POST', '/browser/handback', { tab: TAB }, EXT)
    // Another tab of the task's asks later: a card, no take-over by itself.
    h.ownTab(A.device, 44, 'agent', { url: PAGE })
    expect((await pageAsks({ tab: 44 })).body).toMatchObject({ asked: true })
    expect(takeOvers()).toHaveLength(1)
    await vi.waitFor(async () => expect((await cards()).map((c) => c.what)).toEqual([`Take over the ${HOST} tab to use your passkey for a Walnut agent`]))
  })

  it('the yes holds a few minutes, for that task, in that browser, on the site the card named', () => {
    const t0 = 1_000_000
    grantReady('task:a', 'dev-1', 'example.test', t0)
    expect(takeReady('task:b', 'dev-1', 'example.test', t0)).toBe(false)
    expect(takeReady('task:a', 'dev-2', 'example.test', t0)).toBe(false)
    // Another site's page, or one whose address was not read, is not brought up by it, and does not use it up.
    expect(takeReady('task:a', 'dev-1', 'other.test', t0)).toBe(false)
    expect(takeReady('task:a', 'dev-1', undefined, t0)).toBe(false)
    expect(takeReady('task:a', 'dev-1', 'example.test', t0 + READY_MS - 1)).toBe(true)
    expect(takeReady('task:a', 'dev-1', 'example.test', t0 + READY_MS - 1)).toBe(false)
    grantReady('task:a', 'dev-1', 'example.test', t0)
    expect(takeReady('task:a', 'dev-1', 'example.test', t0 + READY_MS + 1)).toBe(false)
    expect(READY_MS).toBeLessThanOrEqual(10 * 60_000)
  })

  it('a page of another site that asks for a passkey in those minutes is not brought to them: it rings as any other, and the yes stays for the site it was given for', async () => {
    const { card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')).toBeUndefined())
    // A page the agent was led to, which asks by itself.
    h.ownTab(A.device, 46, 'agent', { url: 'https://login.elsewhere.test/' })
    expect((await pageAsks({ tab: 46, host: 'login.elsewhere.test' })).body).toMatchObject({ asked: true })
    expect(takeOvers()).toHaveLength(0)
    await vi.waitFor(async () => expect((await cards()).map((c) => c.what)).toEqual(['Take over the login.elsewhere.test tab to use your passkey for a Walnut agent']))
    // The site their yes was for still goes to them (another host of the same site too).
    expect((await pageAsks({ host: 'signin.shop.example.test' })).body).toMatchObject({ asked: true })
    expect(takeOvers()).toHaveLength(1)
    expect(takeOvers()[0].args).toMatchObject({ tab: TAB })
  })

  it('a client older than "ready" reads what to do too: the answer carries the note as a hand_off', async () => {
    const { request: id, card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(getAsk(id)?.end?.why).toBe('ready'))
    const read = await act('request_sign_in', { request: id })
    expect(read.body.hand_off).toEqual({ why: 'person_ready', note: readyNote({ site: HOST }) })
    expect(read.body.note).toMatch(/the old one is over, do not wait on it again/)
    // Heard once the answer went out whole.
    await vi.waitFor(() => expect(getAsk(id)?.heard).toBe(true))
  })

  it('the reminder could not be made (the store in trouble): the agent is not told of a card that is not there', async () => {
    const asked = await pageAsks()
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.rung).toBe(true))
    // Who asks cannot be read as the reminder is made.
    const was = _setRingDepsForTesting(undefined)!
    _setRingDepsForTesting({ ...was, requester: async () => { throw new Error('the task store is away') } })
    try {
      expect(await lapseDue(afterHold())).toEqual([asked.body.request])
    } finally { _setRingDepsForTesting(was) }
    // The first card is withdrawn, and none replaced it.
    await vi.waitFor(async () => expect(await cards()).toHaveLength(0))
    expect(openAsk(A.device, TAB, 'agent')).toMatchObject({ lapsed: expect.any(Number) })
    expect(openAsk(A.device, TAB, 'agent')?.rung).toBeUndefined()
    const wait = await act('request_sign_in', { request: asked.body.request })
    expect(wait.body).toMatchObject({ lapsed: true, rung: false })
    expect(wait.body.error).toBe(lapsedNote(HOST, { rung: false }))
    expect(wait.body.how).toMatch(/Browser view .* press Take over, then press the page's "Try again"$/)
  })

  it('nobody was waiting (the agent gave up): the task is told, and woken, with what to do', async () => {
    const { request: id, card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(getAsk(id)?.end?.why).toBe('ready'))
    expect(await tellIfUnheard(id)).toBe(true)
    expect(task.told).toEqual([{ outcome: 'ready', body: readyNote({ site: HOST }), about: `the person is ready for the passkey step (${HOST})` }])
    // Told once.
    expect(await tellIfUnheard(id)).toBe(false)
  })

  it('the unread end is told by itself a moment later', async () => {
    _setTellAfterForTesting(30)
    const { request: id, card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(task.told.map((t) => t.outcome)).toEqual(['ready']))
    expect(getAsk(id)?.heard).toBe(true)
  })

  it('their yes after the ask\'s own hour (2026-12-05: 71 minutes later, on their phone) still reaches the task, and the tab goes to them as the page asks', async () => {
    const { card } = await lapsed()
    // The ask went with its hour; the card stays until they answer.
    _resetSignInAsksForTesting()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(task.told).toEqual([{ outcome: 'ready', body: readyNote({ site: HOST }), about: `the person is ready for the passkey step (${HOST})` }]))
    expect(takeOvers()).toHaveLength(0)
    expect((await pageAsks()).body).toMatchObject({ asked: true })
    expect(takeOvers()).toHaveLength(1)
    expect(await cards()).toHaveLength(0)
  })

  it('no session of the task\'s is there to do the step again: the tab comes up as before', async () => {
    task.session = false
    const { request: id, card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(takeOvers()).toHaveLength(1))
    expect(openAsk(A.device, TAB, 'agent')?.id).toBe(id)
  })

  it('no on the late card ends the ask as stopped', async () => {
    const { request: id, card } = await lapsed()
    await answer(card, 'deny')
    await vi.waitFor(() => expect(getAsk(id)?.end?.why).toBe('stopped'))
    expect(takeOvers()).toHaveLength(0)
  })
})

describe('the person\'s answer always reaches the task', () => {
  it('every way an ask ends is told to the task when unread, or says why not', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/browser-control/sign-in-ask.ts'), 'utf8')
    const ends = [.../export type SignInEnd = ([^\n]+)/.exec(src)![1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
    expect(ends.length).toBeGreaterThanOrEqual(4)
    expect(Object.keys(END_TOLD).sort()).toEqual([...ends].sort())
    for (const [end, told] of Object.entries(END_TOLD)) expect(told === true || (typeof told === 'string' && told.length > 30), end).toBe(true)
    // The person's own answers are the ones told.
    expect(Object.entries(END_TOLD).filter(([, t]) => t === true).map(([e]) => e).sort()).toEqual(['done', 'ready', 'stopped'])
    const ask = { id: 'si-1', owner: 'agent', device: 'd', tab: 7, site: 'example.test', at: 1 }
    for (const end of ends) {
      const note = endNote({ ...ask, end: { why: end as 'done', at: 2 } })
      if (END_TOLD[end as 'done'] === true) expect(note?.body, end).toMatch(/\S{3}/)
      else expect(note, end).toBeNull()
    }
  })

  it('every kind of ask says how long its page waits, or why nothing runs out', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/browser-control/sign-in-ask.ts'), 'utf8')
    const kinds = [.../\n  kind\?: ([^\n]+)/.exec(src)![1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
    expect(kinds).toContain('passkey')
    expect(Object.keys(PAGE_WAITS).sort()).toEqual([...kinds, 'sign-in'].sort())
    for (const [kind, wait] of Object.entries(PAGE_WAITS)) expect(typeof wait === 'number' ? wait > 0 : wait.length > 30, kind).toBe(true)
    // What Walnut says the page waits is what the extension holds its request.
    expect(PASSKEY_HOLD_MS).toBe(HOLD_MS)
    expect(PAGE_WAITS.passkey).toBe(HOLD_MS)
  })

  it('Done that no call was waiting on is told to the task; one the agent read is not', async () => {
    const asked = await pageAsks()
    const [card] = await cards()
    await answer(card.id, 'approve')
    await vi.waitFor(() => expect(takeOvers()).toHaveLength(1))
    await request('POST', '/browser/handback', { tab: TAB }, EXT)
    expect(await tellIfUnheard(asked.body.request)).toBe(true)
    expect(task.told).toHaveLength(1)
    expect(task.told[0]).toMatchObject({ outcome: 'done', about: `the person is finished (${HOST})` })
    // True for Done on the tab and for their yes on the reminder alike, and the agent looks before it goes on.
    expect(task.told[0].body).toMatch(new RegExp(`said they are finished on ${HOST.replace(/\./g, '\\.')} and gave tab ${TAB} back \\(Done on the tab, or Approve on Walnut's reminder\\): the tab is yours again`))
    expect(task.told[0].body).toMatch(/Take a snapshot to see where the page is now, then carry on/)

    // The next one, read by the agent's own call.
    const next = await pageAsks()
    h.noteTab(A.device, TAB, { driving: true })
    await request('POST', '/browser/handback', { tab: TAB }, EXT)
    expect((await act('request_sign_in', { request: next.body.request })).body).toMatchObject({ done: true })
    await vi.waitFor(() => expect(getAsk(next.body.request)?.heard).toBe(true))
    expect(await tellIfUnheard(next.body.request)).toBe(false)
    expect(task.told).toHaveLength(1)
  })

  it('a no that nobody was waiting on is told too; a tab that closed is not', async () => {
    const asked = await pageAsks()
    await answer((await cards())[0].id, 'deny')
    await vi.waitFor(() => expect(getAsk(asked.body.request)?.end?.why).toBe('stopped'))
    expect(await tellIfUnheard(asked.body.request)).toBe(true)
    expect(task.told[0]).toMatchObject({ outcome: 'stopped' })
    h.ownTab(A.device, 45, 'agent', { url: PAGE })
    const other = await pageAsks({ tab: 45 })
    h.releaseTab(A.device, 45, 'closed')
    expect(getAsk(other.body.request)?.end?.why).toBe('gone')
    expect(await tellIfUnheard(other.body.request)).toBe(false)
    expect(task.told).toHaveLength(1)
  })
})

describe('the agent is told where the person was really asked', () => {
  it('their Focus holds the notification: the answer says the card is all they got, never a notification', async () => {
    quiet.on = true
    const asked = await pageAsks()
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')).toMatchObject({ rung: true, quiet: true }))
    const wait = await act('request_sign_in', { request: asked.body.request })
    expect(wait.body).toMatchObject({ rung: true, quiet: true })
    expect(wait.body.error).toMatch(/a card in Walnut only \(bottom left of its window, and under Needs you\): their Focus or quiet mode is on, so no notification went to their phone or desktop/)
    expect(wait.body.error).not.toMatch(/a notification on their devices/)
    const step = await act('snapshot')
    expect(step.body.hand_off.note).toBe(passkeyNote(HOST, { rung: true, quiet: true }))
    expect(step.body.hand_off.note).toMatch(/no notification went to their phone or desktop/)
  })

  it('with no Focus the answer names the card and the notification, and the button by its name', async () => {
    const asked = await pageAsks()
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.rung).toBe(true))
    const wait = await act('request_sign_in', { request: asked.body.request })
    expect(wait.body.quiet).toBeUndefined()
    expect(wait.body.error).toMatch(/a card in Walnut, bottom left of its window and under Needs you, and a notification on their devices/)
    expect(wait.body.how).toBe(howToAct({ rung: true }))
    expect(wait.body.how).toMatch(/press Approve on Walnut's card that starts "Take over"/)
    expect(wait.body.how).toMatch(/never send them to look for a button named Take over/)
  })

  it('a sign-in asked for on a tab the person already has makes no card', async () => {
    h.noteTab(A.device, TAB, { driving: true })
    const wait = await act('request_sign_in', { text: 'a code goes to your phone' })
    expect(wait.status).toBe(202)
    expect(wait.body).toMatchObject({ driving: true, rung: false })
    expect(wait.body.how).toMatch(/^finish in the tab that is in front of them, then press Done/)
    expect(await cards()).toHaveLength(0)
  })

  it('the words say only what is so', () => {
    expect(whereAsked({ rung: false })).toMatch(/Browser view only .* no card and no notification/)
    expect(whereAsked({ rung: true, quiet: true })).not.toMatch(/notification on their devices/)
    expect(howToAct({ rung: false })).toMatch(/Browser view .* press Take over$/)
    // Lapsed with no card made (it rang too often): the Browser view is the way, never a card that is not there.
    expect(lapsedNote('example.test', { rung: false })).toMatch(/Walnut sent them no card for it this time/)
    expect(lapsedNote('example.test', { rung: false })).not.toMatch(/replaced their card/)
    const card = lateWords({ site: 'example.test', taskTitle: 'Tidy the passwords', browser: 'Chrome on the Mac' })
    expect(card.what).toBe('Ready to use your passkey on example.test for "Tidy the passwords"?')
    expect(card.detail.split('\n')).toHaveLength(3)
    expect(card.detail).toMatch(/Deny, and the task is told you did not sign in\./)
  })
})

describe('a tab that went to the person and was left unfinished', () => {
  /** The page asked, and their yes on the first card (from a phone) brought the tab up on the computer. */
  async function takenByCard(): Promise<string> {
    const asked = await pageAsks()
    await answer((await cards())[0].id, 'approve')
    await vi.waitFor(() => expect(takeOvers()).toHaveLength(1))
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.takenAt).toBeGreaterThan(0))
    return asked.body.request
  }

  it('their yes came from a phone: nothing lapses, and after its minutes one card says where the tab waits', async () => {
    const id = await takenByCard()
    expect(await cards()).toHaveLength(0)
    // The tab is theirs: its page never "stopped waiting", so before this nothing more reached them.
    expect(await lapseDue(afterHold())).toEqual([])
    expect(await remindDue(Date.now() + TAKEN_IDLE_MS - 5000)).toEqual([])
    expect(await stillCards()).toHaveLength(0)

    expect(await remindDue(afterIdle())).toEqual([id])
    const [card] = await stillCards()
    expect(card.what).toBe(`Finished with your passkey on ${HOST}? Approve, and a Walnut agent carries on`)
    expect(card.detail).toMatch(new RegExp(`The ${HOST.replace(/\./g, '\\.')} tab came up in Browser A 5 minutes ago \\(you said yes, or took it over\\), and Done was not pressed there since`))
    // 2026-12-09 and 12-13, real use: they had finished and never pressed Done. The card's yes is that Done.
    expect(card.detail).toMatch(/Approve when you are finished there: it is your Done\. The task gets the tab back and carries on\./)
    expect(card.detail).toMatch(/Not finished\? Leave this card, press the page's "Try again" if no passkey prompt shows, and use your passkey in that tab on that computer, then press Done on the tab's pill or Approve here\. You are not reminded again\./)
    expect(card.detail).toMatch(/Deny, and the task is told you did not sign in and gets the tab back\./)
    expect(card).toMatchObject({ outsideSwitch: true, detailRole: 'summary' })
    expect(openAsk(A.device, TAB, 'agent')).toMatchObject({ id, rung: true })
    expect(openAsk(A.device, TAB, 'agent')?.still).toBeGreaterThan(0)
    expect(openAsk(A.device, TAB, 'agent')?.reminded).toBe(true)
    // Once.
    expect(await remindDue(afterIdle())).toEqual([])
    expect(await stillCards()).toHaveLength(1)
  })

  it('the yes on the late card too (2026-12-05: on their phone, away): the tab that then went to them is reminded of', async () => {
    const { card } = await lapsed()
    await answer(card, 'approve')
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')).toBeUndefined())
    // The task does the step again, the page asks, and the tab goes to them: nobody is there.
    const again = await pageAsks()
    expect(takeOvers().map((c) => c.args)).toEqual([{ tab: TAB, owner: 'agent' }])
    expect(await remindDue(afterIdle())).toEqual([again.body.request])
    expect((await stillCards()).map((c) => c.what)).toEqual([`Finished with your passkey on ${HOST}? Approve, and a Walnut agent carries on`])
  })

  it('a sign-in the agent asked for, taken from the Browser view or by its card: the same reminder', async () => {
    const asked = await act('request_sign_in', { text: 'a code goes to your phone' })
    await answer((await cards())[0].id, 'approve')
    await vi.waitFor(() => expect(takeOvers()).toHaveLength(1))
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.takenAt).toBeGreaterThan(0))
    expect(await remindDue(afterIdle())).toEqual([asked.body.request])
    const [card] = await stillCards()
    expect(card.what).toBe(`Finished signing in on ${HOST}? Approve, and a Walnut agent carries on`)
    expect(card.detail).toMatch(/Not finished\? Leave this card, sign in on the page in that tab on that computer/)
  })

  it('the agent is told they may be away, to leave the tab alone, and that Done reaches it however late', async () => {
    const id = await takenByCard()
    const before = await act('request_sign_in', { request: id })
    expect(before.body).toMatchObject({ driving: true })
    expect(before.body.still).toBeUndefined()
    await remindDue(afterIdle())
    await vi.waitFor(async () => expect(await stillCards()).toHaveLength(1))
    const wait = await act('request_sign_in', { request: id })
    expect(wait.status).toBe(202)
    expect(wait.body).toMatchObject({ code: 'sign_in_waiting', request: id, driving: true, still: true, rung: true, untilBack: true })
    expect(wait.body.error).toMatch(/they have not pressed Done: they may not be at that computer \(a yes on Walnut's card can come from their phone\), or they signed in and left the tab/)
    expect(wait.body.error).toMatch(/Walnut asked them once, with a card, whether they finished there \(and a notification\): its Approve is their Done\./)
    expect(wait.body.error).toMatch(/Do not act in this tab \(it is theirs until Done\) and make no second request/)
    expect(wait.body.how).toBe('finish in the tab on the computer it is on, then press Done on the tab\'s pill or in this task\'s Browser view, or Approve on Walnut\'s card that starts "Finished" (the same as Done)')
    // The ask is kept for days from the moment the tab went to them, not its first hour.
    expect(Date.parse(wait.body.expiresAt) - Date.now()).toBeGreaterThan(TAKEN_KEEP_MS - 60_000)
    quiet.on = true
    expect(stillNote({ site: HOST, takenAt: Date.now() - 3 * 60 * 60_000, quiet: true })).toMatch(/went to the person 3 hours ago on .* \(in Walnut only: their Focus or quiet mode holds the notification\)/)
  })

  it('Approve on the reminder is their Done: the agent gets the tab back, the task is told, and nothing asks again', async () => {
    // 2026-12-13, real use: they had finished and pressed Approve; it only brought the tab up again,
    // and a second card followed five minutes later ("done already right why u keep aksing").
    const id = await takenByCard()
    await remindDue(afterIdle())
    const [card] = await stillCards()
    await answer(card.id, 'approve')
    await vi.waitFor(() => expect(getAsk(id)?.end?.why).toBe('done'))
    // No second take-over: the tab is not brought up again.
    expect(takeOvers()).toHaveLength(1)
    await vi.waitFor(() => expect(seen.filter((c) => c.action === 'view_handback').map((c) => c.args)).toEqual([{ tab: TAB, owner: 'agent' }]))
    await vi.waitFor(() => expect(h.viewOf('agent').tabs.find((t) => t.tab === TAB)?.driving).toBe(false))
    // The tab was the agent's again before it heard the answer: its next step there is not refused as theirs.
    expect(endAtHandBack).toBe('open')
    expect(await tellIfUnheard(id)).toBe(true)
    expect(task.told[0]).toMatchObject({ outcome: 'done' })
    expect(await stillCards()).toHaveLength(0)
    expect(await remindDue(afterIdle())).toEqual([])
    expect(await cards()).toHaveLength(0)
  })

  it('their yes on the reminder while the browser does not answer: never "done" with the tab still theirs; kept, and done once the browser takes the tab back', async () => {
    // The computer asleep, their yes from a phone. Told "the tab is yours again" the agent would be
    // refused there as theirs and ask them again: the loop this card ended.
    const id = await takenByCard()
    await remindDue(afterIdle())
    const was = _setRingDepsForTesting(undefined)!
    _setRingDepsForTesting({ ...was, handBack: async () => { throw new Error('the browser does not answer') } })
    try {
      await answer((await stillCards())[0].id, 'approve')
      await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.doneSaid).toBeGreaterThan(0))
      expect(getAsk(id)?.end).toBeUndefined()
      expect(h.viewOf('agent').tabs.find((t) => t.tab === TAB)?.driving).toBe(true)
      expect(await doneDue()).toEqual([])
      expect(getAsk(id)?.end).toBeUndefined()
      expect(task.told).toEqual([])
      // Nothing asks them meanwhile.
      expect(await remindDue(Date.now() + 3 * TAKEN_IDLE_MS)).toEqual([])
      expect(await cards()).toHaveLength(0)
    } finally { _setRingDepsForTesting(was) }
    // The browser is back: the tab goes to the agent, then the ask ends.
    expect(await doneDue()).toEqual([id])
    expect(getAsk(id)?.end?.why).toBe('done')
    expect(endAtHandBack).toBe('open')
    expect(h.viewOf('agent').tabs.find((t) => t.tab === TAB)?.driving).toBe(false)
    expect(await tellIfUnheard(id)).toBe(true)
    expect(task.told[0]).toMatchObject({ outcome: 'done' })
    expect(await doneDue()).toEqual([])
  })

  it('a Done said on the reminder is not for a tab they took anew', async () => {
    const id = await takenByCard()
    await remindDue(afterIdle())
    const was = _setRingDepsForTesting(undefined)!
    _setRingDepsForTesting({ ...was, handBack: async () => { throw new Error('the browser does not answer') } })
    try {
      await answer((await stillCards())[0].id, 'approve')
      await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.doneSaid).toBeGreaterThan(0))
    } finally { _setRingDepsForTesting(was) }
    expect(markTaken(A.device, TAB, 'agent', Date.now() + 1000)?.id).toBe(id)
    expect(await doneDue()).toEqual([])
    expect(getAsk(id)?.end).toBeUndefined()
  })

  it('one reminder for an ask, however often the tab goes to them again', async () => {
    const id = await takenByCard()
    await remindDue(afterIdle())
    expect(await stillCards()).toHaveLength(1)
    // The tab goes to them once more, as their Take over in the Browser view does it (routes/
    // browser-view-v1.ts: the tab's cards are withdrawn, the take-over is marked), and is left again.
    signInTaken(A.device, TAB, 'agent')
    expect(markTaken(A.device, TAB, 'agent', Date.now() + 1000)?.id).toBe(id)
    await vi.waitFor(async () => expect(await stillCards()).toHaveLength(0))
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.still).toBeUndefined())
    expect(openAsk(A.device, TAB, 'agent')).toMatchObject({ id, reminded: true })
    expect(await remindDue(Date.now() + 3 * TAKEN_IDLE_MS)).toEqual([])
    expect(await stillCards()).toHaveLength(0)
    // And the route does exactly those two things, in the one place every take-over passes.
    const view = fs.readFileSync(path.join(ROOT, 'src/web/routes/browser-view-v1.ts'), 'utf8')
    expect(view).toMatch(/markTaken\(at\.device, at\.tab, at\.owner\)/)
    expect(view).toMatch(/signInTaken\(known\.device, tab, owner\)/)
    // Their Done still ends it.
    await request('POST', '/browser/handback', { tab: TAB }, EXT)
    expect(getAsk(id)?.end?.why).toBe('done')
  })

  it('Deny on the reminder gives the tab back to the agent and tells the task', async () => {
    const id = await takenByCard()
    await remindDue(afterIdle())
    await answer((await stillCards())[0].id, 'deny')
    await vi.waitFor(() => expect(getAsk(id)?.end?.why).toBe('stopped'))
    await vi.waitFor(() => expect(seen.filter((c) => c.action === 'view_handback').map((c) => c.args)).toEqual([{ tab: TAB, owner: 'agent' }]))
    await vi.waitFor(() => expect(h.viewOf('agent').tabs.find((t) => t.tab === TAB)?.driving).toBe(false))
    // The tab was the agent's again before it heard the no: its next step there is not refused as theirs.
    expect(endAtHandBack).toBe('open')
    expect(await tellIfUnheard(id)).toBe(true)
    expect(task.told[0]).toMatchObject({ outcome: 'stopped' })
  })

  it('they took the tab first and the agent asked after: the same clock, the same reminder, the same late Done', async () => {
    // 2026-12-09 by another route: Take over in the Browser view with no ask open, then the agent asks.
    h.noteTab(A.device, TAB, { driving: true })
    const asked = await act('request_sign_in', { text: 'a code goes to your phone' })
    expect(asked.body).toMatchObject({ driving: true, rung: false })
    const id = asked.body.request
    expect(openAsk(A.device, TAB, 'agent')?.takenAt).toBeGreaterThan(0)
    expect(await remindDue(afterIdle())).toEqual([id])
    await vi.waitFor(async () => expect(await stillCards()).toHaveLength(1))
    getAsk(id)!.at -= 3 * ASK_MS
    expect(openAsk(A.device, TAB, 'agent')?.id).toBe(id)
    await request('POST', '/browser/handback', { tab: TAB }, EXT)
    expect(getAsk(id)?.end?.why).toBe('done')
  })

  it('the tab went to them anew while the reminder was being made: no stale card, and the new time gets its own', async () => {
    const id = await takenByCard()
    const was = _setRingDepsForTesting(undefined)!
    // Their Take over in the Browser view lands while the reminder reads who asks.
    _setRingDepsForTesting({ ...was, requester: async (owner) => { await request('POST', '/browser/view/takeover', { task: 'agent', tab: TAB }); getAsk(id)!.takenAt = Date.now() + 1; return was.requester(owner) } })
    try {
      await remindDue(afterIdle())
    } finally { _setRingDepsForTesting(was) }
    expect(await stillCards()).toHaveLength(0)
    expect(openAsk(A.device, TAB, 'agent')?.still).toBeUndefined()
    expect(await remindDue(Date.now() + 2 * TAKEN_IDLE_MS)).toEqual([id])
    await vi.waitFor(async () => expect(await stillCards()).toHaveLength(1))
  })

  it('the reminder ran out unanswered: the agent is not told of a card that is gone', async () => {
    const id = await takenByCard()
    await remindDue(afterIdle())
    const [card] = await stillCards()
    await store.cancelInternal(card.id, 'ran out')
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.still).toBeUndefined())
    const wait = await act('request_sign_in', { request: id })
    expect(wait.body).toMatchObject({ driving: true, rung: false })
    expect(wait.body.still).toBeUndefined()
    expect(wait.body.how).toMatch(/^finish in the tab that is in front of them/)
  })

  it('the browser says the tab is no longer theirs, with no Done: the ask is not kept for days', async () => {
    const id = await takenByCard()
    const ask = getAsk(id)!
    // A report from the moment of the take-over itself does not count.
    await h.poll({ ...A, tabs: [{ id: TAB, owner: 'agent', url: PAGE }] }, 0)
    expect(getAsk(id)?.takenAt).toBeGreaterThan(0)
    ask.takenAt! -= 2 * 60_000
    await h.poll({ ...A, tabs: [{ id: TAB, owner: 'agent', url: PAGE }] }, 0)
    expect(getAsk(id)?.takenAt).toBeUndefined()
    expect(await remindDue(afterIdle())).toEqual([])
    ask.at -= ASK_MS + 1000
    expect(openAsk(A.device, TAB, 'agent')).toBeUndefined()
  })

  it('their Done, hours later, still ends the ask, takes the reminder away and reaches the task', async () => {
    const id = await takenByCard()
    await remindDue(afterIdle())
    const [card] = await stillCards()
    // The ask's own hour is long past (they came back to the computer in the evening).
    const ask = getAsk(id)!
    ask.at -= 5 * ASK_MS
    ask.takenAt! -= 5 * ASK_MS - 60_000
    expect(openAsk(A.device, TAB, 'agent')?.id).toBe(id)
    await request('POST', '/browser/handback', { tab: TAB }, EXT)
    expect(getAsk(id)?.end?.why).toBe('done')
    await vi.waitFor(async () => expect(await store.getApproval(card.id)).toMatchObject({ status: 'canceled', canceledReason: 'You signed in' }))
    expect(await tellIfUnheard(id)).toBe(true)
    expect(task.told[0]).toMatchObject({ outcome: 'done', about: `the person is finished (${HOST})` })
  })

  it('an ask they never took is still gone after its hour; one they took, after its days', async () => {
    const asked = await pageAsks()
    getAsk(asked.body.request)!.at -= ASK_MS + 1000
    expect(openAsk(A.device, TAB, 'agent')).toBeUndefined()
    const id = await takenByCard()
    const ask = getAsk(id)!
    ask.at -= TAKEN_KEEP_MS + 1000
    ask.takenAt! -= TAKEN_KEEP_MS + 1000
    expect(openAsk(A.device, TAB, 'agent')).toBeUndefined()
  })

  it('a tab they handed back, or finished in, is not reminded of', async () => {
    const id = await takenByCard()
    await request('POST', '/browser/handback', { tab: TAB }, EXT)
    expect(getAsk(id)?.end?.why).toBe('done')
    expect(await remindDue(afterIdle())).toEqual([])
    expect(await stillCards()).toHaveLength(0)
  })

  it('every way a tab goes to the person starts that clock, in the one place the browser is told', () => {
    const view = fs.readFileSync(path.join(ROOT, 'src/web/routes/browser-view-v1.ts'), 'utf8')
    const ways = [.../from: ('[a-z]+'(?: \| '[a-z]+')+)\) => \{/.exec(view)![1].matchAll(/'([a-z]+)'/g)].map((m) => m[1])
    expect(ways.sort()).toEqual(Object.keys(TAKEN_REMINDS).sort())
    for (const [way, reminds] of Object.entries(TAKEN_REMINDS)) expect(reminds === true || reminds.length > 30, way).toBe(true)
    // The one function that sends the take-over marks the ask taken; nothing else in src/ sends it.
    const fn = view.slice(view.indexOf('const takeOver = async'), view.indexOf('r.post(\'/browser/view/takeover\''))
    expect(fn).toMatch(/'view_takeover'/)
    expect(fn).toMatch(/if \(TAKEN_REMINDS\[from\] === true\) markTaken\(at\.device, at\.tab, at\.owner\)/)
    const senders: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name)
        if (e.isDirectory()) walk(f)
        else if (/\.ts$/.test(e.name) && /send\([^)]*'view_takeover'/.test(fs.readFileSync(f, 'utf8'))) senders.push(path.relative(ROOT, f))
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(senders).toEqual(['src/web/routes/browser-view-v1.ts'])
    expect(view.match(/'view_takeover'/g)).toHaveLength(1)
  })

  it('a passkey watch that went in late is kept on record: the one trace of a request that was not held', async () => {
    // The extension says so as the watch goes in (agent-passkey.ts); a slipped request itself shows nowhere.
    const said = vi.spyOn(log.web, 'info')
    const lines = () => said.mock.calls.filter((c) => String(c[0]).startsWith('browser passkey watch: put in after the page\'s scripts began')).map((c) => c[1])
    try {
      const post = (body: Record<string, unknown>) => request('POST', '/browser/passkey-watch', { late: true, ...body }, EXT).then((r) => r.body)
      expect(await post({ tab: TAB, at: 'load', ms: 412.4 })).toEqual({ ok: true, noted: true, signIn: true })
      expect(lines()).toEqual([{ device: A.device, owner: 'agent', tab: TAB, site: HOST, at: 'load', signIn: true, ms: 412 }])
      // Once a minute for a tab on a site: an agent that goes through many pages there fills no log.
      expect(await post({ tab: TAB, at: 'step' })).toEqual({ ok: true, noted: true, signIn: true, again: true })
      expect(lines()).toHaveLength(1)
      // A request that did go to the browser unheld while the hold was in: its own line, said as
      // such with when the page made it, never folded into the "could have" line of that minute.
      expect(await post({ tab: TAB, at: 'step', ms: 3100, unheld: true })).toEqual({ ok: true, noted: true, signIn: true })
      expect(lines().at(-1)).toEqual({ device: A.device, owner: 'agent', tab: TAB, site: HOST, at: 'step', signIn: true, ms: 3100, unheld: true })
      expect(await post({ tab: TAB, at: 'step', ms: 3200, unheld: true })).toEqual({ ok: true, noted: true, signIn: true, again: true })
      expect(lines()).toHaveLength(2)
      // An address that only holds such a word inside another is no sign-in step.
      h.ownTab(A.device, 46, 'agent', { url: 'https://news.example.test/authors/lessons' })
      expect(await post({ tab: 46, at: 'step' })).toEqual({ ok: true, noted: true, signIn: false })
      // A tab's first load, before Walnut read the answer of its open: the browser says whose tab it is and its address.
      expect(await post({ tab: 47, at: 'open', owner: 'task:t-1', url: 'https://accounts.example.test/v3/start?x=1' })).toEqual({ ok: true, noted: true, signIn: true })
      expect(lines().at(-1)).toEqual({ device: A.device, owner: 'task:t-1', tab: 47, site: 'accounts.example.test', at: 'open', signIn: true })
      // Nothing to record: a blank tab, no task's tab, a way the watch never goes in, a tab the person has.
      expect(await post({ tab: 48, at: 'open', owner: 'task:t-1', url: 'about:blank' })).toEqual({ ok: true, noted: false })
      expect(await post({ tab: 999, at: 'load' })).toEqual({ ok: true, noted: false })
      expect(await post({ tab: 999, at: 'load', owner: 'somebody else', url: PAGE })).toEqual({ ok: true, noted: false })
      expect(await post({ tab: 45, at: 'elsewhere', owner: 'task:t-1', url: PAGE })).toEqual({ ok: true, noted: false })
      h.ownTab(A.device, 49, 'agent', { url: PAGE })
      h.noteTab(A.device, 49, { driving: true })
      expect(await post({ tab: 49, at: 'load' })).toEqual({ ok: true, noted: false })
      expect(lines()).toHaveLength(4)
    } finally {
      said.mockRestore()
    }
  })

  it('each way the person can be left waiting with no card says so in a log line of its own', () => {
    // The watch on real hand-offs reads these lines: their words are pinned where they are written.
    const ring = fs.readFileSync(path.join(ROOT, 'src/core/browser-control/sign-in-ring.ts'), 'utf8')
    for (const line of [
      'browser sign-in ask: rang often enough, the Browser view still asks',
      'browser sign-in ask: the approval was not made',
      'browser sign-in ask: the reminder was not made',
      'browser sign-in ask: the reminder of a tab left with the person was not made',
    ]) expect(ring).toContain(`'${line}'`)
  })

  it('the card names no button that is not on it, and says what Approve and Deny do', () => {
    const card = stillWords({ site: 'example.test', taskTitle: 'Tidy the passwords', browser: 'Chrome on the Mac', kind: 'passkey', sinceMs: 2 * 60 * 60_000 })
    expect(card.what).toBe('Finished with your passkey on example.test? Approve, and "Tidy the passwords" carries on')
    expect(card.what.startsWith(STILL_STARTS)).toBe(true)
    expect(card.detail.split('\n')).toHaveLength(4)
    // What each button does is said, and nothing sends them to a button the card does not have.
    expect(card.detail).toMatch(/\nApprove when you are finished there: it is your Done\./)
    expect(card.detail).toMatch(/\nDeny, and the task is told you did not sign in and gets the tab back\.$/)
    expect(card.detail).not.toMatch(/to the front/)
    expect(card.detail).toMatch(/came up in Chrome on the Mac 2 hours ago/)
    expect(card.detail).not.toMatch(/Take over/)
    expect(stillWords({ sinceMs: 60_000 }).detail).toMatch(/^A tab came up in the browser on your computer 1 minute ago/)
  })
})
