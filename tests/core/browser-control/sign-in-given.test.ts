/**
 * A tab goes back to the agent by itself once the person's passkey is given
 * (src/core/browser-control/sign-in-given.ts, experiment `passkey_given_hands_back`), over the
 * real routes, a real hub and a real approvals store in a temp dir, with the browser faked at the hub.
 *
 * 2026-12-21, real use: in two hand-offs of one task the person gave a passkey Walnut keeps within
 * 8 s of getting the tab and never pressed Done. The first cost 5 minutes until the reminder; the
 * second left the agent waiting for hours.
 *
 * The class: a tab that waits on a Done after the thing it was handed over for is finished, where
 * Walnut can tell. Guards:
 *   - the extension's word that the passkey was given is noted only on the open passkey ask of a
 *     tab the person has, for the task Walnut holds the tab for;
 *   - left alone, the tab goes back and the agent is told nobody pressed Done; a tab they used
 *     since stays theirs, is never asked for again, and their Done and the one reminder work as before;
 *   - with the experiment off nothing changes;
 *   - every place the extension hands a passkey answer of Walnut's to a page tells the agent side
 *     (a new one that does not fails here).
 * Fake data only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-sign-in-given'))

/** What the task was told when no call of its agent's was waiting. */
const task = vi.hoisted(() => ({ told: [] as Array<{ outcome: string; body: string }> }))
vi.mock('../../../src/core/browser-control/sign-in-late.js', async (actual) => ({
  ...(await actual<typeof import('../../../src/core/browser-control/sign-in-late.js')>()),
  taskSession: async () => ({ sessionId: 's-given-1', taskId: 't-given-1' }),
  tellTask: async (_r: unknown, outcome: string, body: string) => { task.told.push({ outcome, body }); return true },
}))
/** The experiment's switch. */
const flag = vi.hoisted(() => ({ on: true }))
vi.mock('../../../src/core/config-manager.js', async (actual) => {
  const real = await actual<typeof import('../../../src/core/config-manager.js')>()
  return { ...real, getConfig: async () => { const c = await real.getConfig(); return { ...c, experimental: { ...(c.experimental ?? {}), passkey_given_hands_back: flag.on } } } }
})

import express from 'express'
import { browserV1Router, _resetBrowserRoutesForTesting } from '../../../src/web/routes/browser-v1.js'
import { approvalsV1Router } from '../../../src/web/routes/approvals-v1.js'
import * as h from '../../../src/core/browser-control/hub.js'
import * as store from '../../../src/core/approvals/store.js'
import { _resetSignInRingForTesting, _setTellAfterForTesting, givenDueNow, remindDue, tellIfUnheard } from '../../../src/core/browser-control/sign-in-ring.js'
import { _resetSignInAsksForTesting, getAsk, markTaken, openAsk } from '../../../src/core/browser-control/sign-in-ask.js'
import { GIVEN_QUIET_MS, _setGivenQuietForTesting } from '../../../src/core/browser-control/sign-in-given.js'
import { AUTO_STEP, endWords } from '../../../src/core/browser-control/sign-in-end-words.js'
import { EXPERIMENTAL_FEATURES, effectiveExperimentalFlags, keepsOwnSwitch } from '../../../src/core/experimental.js'
import { withTestRun } from '../../../src/core/test-run.js'
import { log } from '../../../src/logging/index.js'

const late = await vi.importActual<typeof import('../../../src/core/browser-control/sign-in-late.js')>('../../../src/core/browser-control/sign-in-late.js')
const { TAKEN_IDLE_MS, STILL_STARTS, _resetSignInLateForTesting } = late

const ROOT = path.resolve(__dirname, '../../..')
const A = { device: 'extension-aaaaaa', label: 'Browser A', browser: 'chrome', version: '9.9', caps: ['screenshot', 'takeover', 'input-v2', 'view-stream'] }
const AGENT = { 'x-walnut-caller-kind': 'agent' }
const EXT = { 'x-test-extension': A.device }
const TAB = 47
const HOST = 'accounts.shop.example.test'
const PAGE = `https://${HOST}/signin/passkey`

let server: Server
let base = ''
let timer: ReturnType<typeof setInterval> | undefined
let seen: Array<{ action: string; args: Record<string, unknown> }> = []
/** Whether the person has the tab, as the fake browser reports it. */
let theirs = false
/** What the fake browser does with Walnut's "take it back if they left it alone": they left it alone, they used it, or it does not answer. */
let browser: 'quiet' | 'used' | 'silent' | 'lost' = 'quiet'

async function request(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${base}${route}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: await r.json() as Record<string, any> }
}
const act = (action: string, extra: Record<string, unknown> = {}) => request('POST', '/browser/act', { action, device: A.device, tab: TAB, ...extra }, AGENT)
const pageAsks = () => request('POST', '/browser/passkey', { tab: TAB, op: 'get', host: HOST, owner: 'agent' }, EXT)
/** The extension: a passkey Walnut keeps was given to the page in this tab. */
const given = (extra: Record<string, unknown> = {}) => request('POST', '/browser/passkey-given', { tab: TAB, op: 'get', ...extra }, EXT)
const cards = async () => (await store.listApprovals({ status: 'pending' })).filter((a) => /passkey|^Take over /.test(a.what))
const stillCards = async () => (await store.listApprovals({ status: 'pending' })).filter((a) => a.what.startsWith(STILL_STARTS))
async function answer(id: string, decision: 'approve' | 'deny') {
  const approval = await store.getApproval(id)
  await store.answerApproval(id, { decision, digest: approval!.digest, device: { kind: 'ios-app', name: 'Test Phone' } })
}
const handBacks = () => seen.filter((c) => c.action === 'view_handback')
const afterQuiet = () => Date.now() + GIVEN_QUIET_MS + 1000

/** The page asked, their yes on the card brought the tab to them, and they gave their passkey there. */
async function givenInTheirTab(): Promise<string> {
  const asked = await pageAsks()
  await answer((await cards())[0].id, 'approve')
  await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.takenAt).toBeGreaterThan(0))
  expect((await given()).body).toEqual({ ok: true, noted: true, handsBack: true })
  return asked.body.request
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
  _setGivenQuietForTesting()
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
  _setGivenQuietForTesting()
  // No timer tells the task behind a test's back: each test asks for the tell itself (tellIfUnheard).
  _setTellAfterForTesting(60 * 60_000)
  task.told = []
  flag.on = true
  seen = []
  theirs = false
  browser = 'quiet'
  await h.poll(A, 0)
  h.ownTab(A.device, TAB, 'agent', { url: PAGE, title: 'Sign in' })
  timer = setInterval(async () => {
    for (const cmd of await h.poll(A, 0)) {
      seen.push({ action: cmd.action, args: cmd.args })
      if (cmd.action === 'tabs') h.answer(A.device, cmd.id, true, { tabs: [{ id: TAB, owner: 'agent', url: PAGE, ...(theirs ? { driving: true } : {}) }] })
      else if (cmd.action === 'view_takeover') { theirs = true; h.answer(A.device, cmd.id, true, { tab: cmd.args.tab, driving: true }) }
      else if (cmd.action === 'view_handback') {
        if (cmd.args.if_quiet === true && browser === 'silent') h.answer(A.device, cmd.id, false, undefined, { message: 'The browser is asleep', code: 'browser_timeout' })
        // The browser did it, and its answer never arrived.
        else if (cmd.args.if_quiet === true && browser === 'lost') { theirs = false; h.answer(A.device, cmd.id, false, undefined, { message: 'No answer in time', code: 'browser_timeout' }) }
        else if (cmd.args.if_quiet === true && browser === 'used') h.answer(A.device, cmd.id, true, { tab: cmd.args.tab, handedBack: false, used: true })
        else { const had = theirs; theirs = false; h.answer(A.device, cmd.id, true, { tab: cmd.args.tab, handedBack: had }) }
      } else h.answer(A.device, cmd.id, true, { tab: TAB, url: PAGE, title: 'Sign in' })
    }
  }, 10)
})

describe('the extension says a passkey Walnut keeps was given', () => {
  it('is noted on the open passkey ask of a tab the person has', async () => {
    const id = await givenInTheirTab()
    const a = getAsk(id)!
    expect(a.givenAt).toBeGreaterThanOrEqual(a.takenAt!)
  })

  it('is not noted with no ask, on an ask whose tab never went to them, on a sign-in that is no passkey, or in another tab', async () => {
    const no = { ok: true, noted: false, handsBack: false }
    expect((await given()).body).toEqual(no)
    const asked = await pageAsks()
    expect((await given()).body).toEqual(no)
    expect(getAsk(asked.body.request)?.givenAt).toBeUndefined()
    expect((await given({ tab: TAB + 1 })).body).toEqual(no)
    _resetSignInAsksForTesting()
    const plain = await act('request_sign_in', { text: 'a code goes to your phone' })
    markTaken(A.device, TAB, 'agent')
    expect((await given()).body).toEqual(no)
    expect(getAsk(plain.body.request)?.givenAt).toBeUndefined()
  })

  it('a new passkey being made is noted and left to their Done: a site often shows more after it', async () => {
    const asked = await pageAsks()
    markTaken(A.device, TAB, 'agent')
    h.noteTab(A.device, TAB, { driving: true })
    expect((await given({ op: 'create' })).body).toEqual({ ok: true, noted: true, handsBack: false })
    expect(getAsk(asked.body.request)?.givenAt).toBeUndefined()
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(0)
  })

  it('is taken from the extension only, for the task Walnut holds the tab for', async () => {
    await pageAsks()
    markTaken(A.device, TAB, 'agent')
    // An agent cannot say it (no extension's token).
    expect((await request('POST', '/browser/passkey-given', { tab: TAB, op: 'get' }, AGENT)).status).toBeGreaterThanOrEqual(400)
    // A task the request names is not read.
    expect((await given({ owner: 'task:someone-else' })).body).toEqual({ ok: true, noted: true, handsBack: true })
    expect(openAsk(A.device, TAB, 'agent')?.givenAt).toBeGreaterThan(0)
  })
})

describe('left alone after the passkey, the tab goes back by itself', () => {
  it('not before its seconds; then the browser is asked to take it back if they left it alone, and the ask ends as done, said as nobody\'s Done', async () => {
    const id = await givenInTheirTab()
    const info = vi.spyOn(log.web, 'info')
    expect(await givenDueNow(Date.now() + GIVEN_QUIET_MS - 5000)).toEqual([])
    expect(handBacks()).toHaveLength(0)

    expect(await givenDueNow(afterQuiet())).toEqual([id])
    expect(handBacks().map((c) => c.args)).toEqual([{ tab: TAB, owner: 'agent', if_quiet: true }])
    expect(getAsk(id)).toMatchObject({ auto: true, end: { why: 'done' } })
    expect(info.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([
      'browser view hand back',
      'browser sign-in ask: the passkey was given and the tab left alone, it went back to the agent by itself',
    ]))
    expect(info.mock.calls.find((c) => c[0] === 'browser view hand back')?.[1]).toMatchObject({ by: 'walnut', from: 'passkey_given' })
    expect(info.mock.calls.find((c) => c[0] === 'browser sign-in ask: ended')?.[1]).toMatchObject({ why: 'done', auto: true })
    info.mockRestore()

    // The agent's waiting call: the tab is its own again, and it is told to look before it carries on.
    const wait = await act('request_sign_in', { request: id })
    expect(wait.body).toMatchObject({ signIn: 'done', done: true })
    expect(wait.body.note).toBe(endWords('done', { tab: TAB, site: HOST, auto: true }))
    expect(wait.body.note).toMatch(/^Walnut took tab 47 back for you by itself: the person gave their passkey on accounts\.shop\.example\.test and did nothing in the tab after it\. They did not press Done/)
    expect(wait.body.note.endsWith(AUTO_STEP)).toBe(true)
    // Its next step in the tab is not refused, and no reminder follows.
    expect((await act('snapshot')).status).toBe(200)
    expect(await remindDue(Date.now() + TAKEN_IDLE_MS + 1000)).toEqual([])
    expect(await stillCards()).toHaveLength(0)
    // Once.
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(1)
  })

  it('an agent that was not waiting is told the same by its task', async () => {
    const id = await givenInTheirTab()
    await givenDueNow(afterQuiet())
    expect(await tellIfUnheard(id)).toBe(true)
    expect(task.told).toHaveLength(1)
    expect(task.told[0].outcome).toBe('done')
    expect(task.told[0].body).toMatch(/^Walnut took tab 47 back for you by itself/)
    expect(task.told[0].body.endsWith(AUTO_STEP)).toBe(true)
  })

  it('a Done of theirs is still said as their Done', async () => {
    const id = await givenInTheirTab()
    expect((await request('POST', '/browser/handback', { tab: TAB }, EXT)).body).toMatchObject({ handedBack: true })
    expect(getAsk(id)).toMatchObject({ end: { why: 'done' } })
    expect(getAsk(id)?.auto).toBeUndefined()
    expect((await act('request_sign_in', { request: id })).body.note).toMatch(/^The person said they are finished/)
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(0)
  })
})

describe('a tab they are using after the passkey stays theirs', () => {
  it('the browser says they used it: the ask stays open, the tab is never asked for again, and the reminder and their Done work as before', async () => {
    browser = 'used'
    const id = await givenInTheirTab()
    const info = vi.spyOn(log.web, 'info')
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(1)
    expect(openAsk(A.device, TAB, 'agent')).toMatchObject({ id, kept: true })
    expect(info.mock.calls.map((c) => c[0])).toContain('browser sign-in ask: the person used the tab after their passkey was given, it stays theirs until their Done')
    info.mockRestore()
    // Never a second try, however long they take.
    browser = 'quiet'
    expect(await givenDueNow(Date.now() + 10 * GIVEN_QUIET_MS)).toEqual([])
    expect(handBacks()).toHaveLength(1)
    // The agent's waiting call still waits on them.
    expect((await act('request_sign_in', { request: id })).body).toMatchObject({ code: 'sign_in_waiting', request: id, driving: true })
    // The one reminder comes as before, and their yes on it is their Done.
    expect(await remindDue(Date.now() + TAKEN_IDLE_MS + 1000)).toEqual([id])
    await answer((await stillCards())[0].id, 'approve')
    await vi.waitFor(() => expect(getAsk(id)).toMatchObject({ end: { why: 'done' } }))
    expect(getAsk(id)?.auto).toBeUndefined()
  })

  it('a tab that went to them anew after the passkey starts over: the earlier passkey is behind them', async () => {
    const id = await givenInTheirTab()
    markTaken(A.device, TAB, 'agent', Date.now() + 1000)
    expect(getAsk(id)?.givenAt).toBeUndefined()
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(0)
  })
})

describe('what does not take the tab back', () => {
  it('the experiment off: the extension is told Walnut takes nothing back (so it listens to nothing), and the reminder comes as before', async () => {
    flag.on = false
    const asked = await pageAsks()
    await answer((await cards())[0].id, 'approve')
    await vi.waitFor(() => expect(openAsk(A.device, TAB, 'agent')?.takenAt).toBeGreaterThan(0))
    expect((await given()).body).toEqual({ ok: true, noted: true, handsBack: false })
    const id = asked.body.request
    expect(getAsk(id)?.givenAt).toBeUndefined()
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(0)
    expect(await remindDue(Date.now() + TAKEN_IDLE_MS + 1000)).toEqual([id])
  })

  it('the experiment turned off after the passkey: nothing is taken back', async () => {
    const id = await givenInTheirTab()
    flag.on = false
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(0)
    expect(openAsk(A.device, TAB, 'agent')?.id).toBe(id)
  })

  it('a browser that does not answer: the ask stays open and it is asked again at the next look', async () => {
    browser = 'silent'
    const id = await givenInTheirTab()
    const warn = vi.spyOn(log.web, 'warn')
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(openAsk(A.device, TAB, 'agent')).toMatchObject({ id })
    expect(openAsk(A.device, TAB, 'agent')?.kept).toBeUndefined()
    const said = 'browser sign-in ask: the tab was not taken back after the passkey was given, tried again at each look'
    expect(warn.mock.calls.filter((c) => c[0] === said)).toHaveLength(1)
    // Said once, however many looks get no answer.
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(warn.mock.calls.filter((c) => c[0] === said)).toHaveLength(1)
    warn.mockRestore()
    browser = 'quiet'
    expect(await givenDueNow(afterQuiet())).toEqual([id])
    expect(handBacks()).toHaveLength(3)
  })

  // Review 2026-12-21: the browser took the tab back, its answer was lost on the way (a timeout at
  // the hub), and the next look heard "they do not have it": the ask stayed open and the agent
  // waited on a tab that was its own.
  it('an answer lost on the way: the browser took the tab back all the same, and the next look ends the ask', async () => {
    browser = 'lost'
    const id = await givenInTheirTab()
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(openAsk(A.device, TAB, 'agent')?.id).toBe(id)
    // The hub still has the tab as theirs: the look comes again, and the browser says it is not.
    h.noteTab(A.device, TAB, { driving: true })
    browser = 'quiet'
    expect(await givenDueNow(afterQuiet())).toEqual([id])
    expect(getAsk(id)).toMatchObject({ auto: true, end: { why: 'done' } })
    expect((await act('request_sign_in', { request: id })).body.note).toMatch(/^Walnut took tab 47 back for you by itself/)
  })

  it('the browser says they do not have the tab, with no try of Walnut\'s before: nothing is ended here, and it is not asked again', async () => {
    const id = await givenInTheirTab()
    theirs = false
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(1)
    expect(openAsk(A.device, TAB, 'agent')).toMatchObject({ id })
    expect(getAsk(id)?.auto).toBeUndefined()
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(1)
  })

  it('a tab that went to them anew while the browser was asked: what the browser did stands, and the ask ends', async () => {
    const id = await givenInTheirTab()
    const look = givenDueNow(afterQuiet())
    markTaken(A.device, TAB, 'agent')
    expect(await look).toEqual([id])
    expect(getAsk(id)).toMatchObject({ auto: true, end: { why: 'done' } })
  })

  it('a tab that is not theirs any more is left alone', async () => {
    await givenInTheirTab()
    h.noteTab(A.device, TAB, { driving: false })
    expect(await givenDueNow(afterQuiet())).toEqual([])
    expect(handBacks()).toHaveLength(0)
  })
})

describe('the experiment and the extension side', () => {
  it('is an experiment that is off by default, keeps its own switch, and says what it does not cover', () => {
    const f = EXPERIMENTAL_FEATURES.find((x) => x.id === 'passkey_given_hands_back')!
    expect(f.default).toBe(false)
    // It gives a tab back to an agent without the person's Done: "Every experiment on" never turns it on.
    expect(keepsOwnSwitch('passkey_given_hands_back')).toBe(true)
    expect(effectiveExperimentalFlags({ every_experiment: true }).passkey_given_hands_back).not.toBe(true)
    expect(f.description).toMatch(/Not covered: a passkey the browser itself gives \(Touch ID in Chrome, a security key, your phone\), and a new passkey being saved/)
    expect(f.description).toMatch(/the extension notes that you pressed or scrolled, never what/)
    expect(f.description).toContain(`${GIVEN_QUIET_MS / 1000} seconds`)
  })

  // The class guard: Walnut hears of a given passkey only where the extension hands Walnut's
  // answer to the page. A second place that builds such an answer (a new window, a new kind of
  // request) and does not tell the agent side leaves its tab waiting on a Done again.
  it('every place the extension answers a page with a passkey of Walnut\'s tells the agent side', () => {
    const dir = path.join(ROOT, 'packages/browser-extension/src')
    const built = /kind: '(?:created|asserted)'/g
    // Every file of the extension: an answer built anywhere else (a new window, a new kind of request) is found here.
    const where = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => ({ f: f.split(path.sep).join('/'), n: (fs.readFileSync(path.join(dir, f), 'utf8').match(built) ?? []).length }))
      .filter((x) => x.n > 0)
      .sort((x, y) => x.f.localeCompare(y.f))
    // passkey-wire.ts names the two kinds in its type and passkey-page.ts in a type of what it reads; bg-passkey.ts alone builds them.
    expect(where).toEqual([{ f: 'bg-passkey.ts', n: 2 }, { f: 'passkey-page.ts', n: 1 }, { f: 'passkey-wire.ts', n: 2 }])
    const src = fs.readFileSync(path.join(dir, 'bg-passkey.ts'), 'utf8')
    const block = src.slice(src.indexOf("case 'passkey-approve':"), src.indexOf("case 'passkey-leave':"))
    expect(block.match(built)).toHaveLength(2)
    expect(block).toMatch(/end\(p, answer, \{ keepWindow: true \}\)\n\s*\/\/[^\n]*\n\s*void passkeyGiven\(p\.tabId, p\.op\)/)
    // The kinds a page is answered with: a new one is decided here.
    const wire = fs.readFileSync(path.join(dir, 'passkey-wire.ts'), 'utf8')
    const kinds = [...new Set([...wire.matchAll(/kind: '([a-z]+)'/g)].map((m) => m[1]))].sort()
    expect(kinds).toEqual(['asserted', 'created', 'error', 'leave'])
  })
})
