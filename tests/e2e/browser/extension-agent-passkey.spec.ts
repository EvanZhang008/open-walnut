/**
 * A page in an agent's tab asks for a passkey, with the real extension in Chromium and a real site
 * that checks every answer itself (passkey-rp-site.ts). 2026-12-03, the user, after a task told him
 * to press Touch ID while the sign-in page sat in the agent's window behind his: "I didn't get any
 * prompt to do touch id". The browser puts a passkey prompt on the tab that asked, behind his window.
 *
 * A real task session (the mock CLI) opens the site in the agent window and clicks "Sign in with a
 * passkey", as its agent would. Then, with no further step of the agent's:
 *   - the request is held: the site hears nothing, and the page shows no error;
 *   - the task's Browser view asks the person ("This page asks for your passkey"), and Walnut's
 *     approval card asks them on every console page;
 *   - the agent's next step in that tab answers with the hand-off and the ask to wait on;
 *   - Approve on the card (the person's click) brings the tab up, the held request goes to the
 *     browser, and the site signs them in; Done hands the tab back and the agent's wait ends;
 *   - Take over in the Browser view does the same, and withdraws the card;
 *   - Deny tells the agent the person did not sign in.
 * The person's passkey is played by the browser's virtual authenticator in that tab (no real key,
 * no real Touch ID). The site is pay.localhost (a secure context on http). Every click is real
 * mouse input.
 *
 * A page that asks by itself as it loads (`?auto`): the extension puts its passkey watch into an
 * agent's page as the load begins, and a page can ask before the watch is in, which Walnut cannot
 * hold and only records (docs/reference/browser-control.md, "A passkey request that was not held
 * leaves a record"). What Walnut promises is that a request made once the watch is in is held, so
 * the site keeps the `?auto` page's sign-in challenge until this spec has seen the watch in that
 * page (`autoPageAsks`), as a site that is slow with its challenge would; the page asks the moment
 * the challenge arrives. The other half, a page that asked first, is the late record's own tests:
 * tests/core/browser-control/extension-agent-passkey.test.ts and sign-in-late.test.ts. This spec
 * does not bet on which of the two a busy machine gives (2026-12-14: main was red on it).
 *
 * That race is a site's FIRST load in a tab only. Once the watch was in a page of the site in an
 * agent's tab, the tab keeps a note of it, and the next page of that site there (a reload, a move
 * within the site) has the hold before its own scripts (page-open-early.ts). So the redo of the
 * lapsed step is not gated: its page carries its challenge (`first`) and asks in its first script,
 * the earliest a page can, and must still be held. A tab the person opened themselves on the same
 * site has no note and is checked to be exactly as the browser made it (against the same page in
 * a browser with no extension: its listeners and the window's keys).
 *
 * Walnut Passwords' own passkeys ("Save and use passkeys", on in the product, off for the cases
 * above) put a second wrapper into every page at its start (passkey-page.ts). The last two cases
 * turn it on, with Passwords unlocked in the extension: in the agent's tab the agent's hold still
 * sees the request first (the person is asked before Walnut's wrapper hears of it), and after
 * their yes the request goes through Walnut's wrapper, which keeps no passkey for this site and
 * leaves it to the browser's own prompt, once; in a tab the person opened themselves only
 * Walnut's wrapper is there, and their own sign-in asks nobody.
 */
import { expect, test, chromium, type BrowserContext, type CDPSession, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bunRuntime } from '../../helpers/bun-runtime'
import { holdApprovalsLock } from './approvals-lock'
import { loadHome, seedColumns } from './draft-helpers'
import { WATCH_NOTE } from '../../../packages/browser-extension/src/agent-passkey-page'
import { ANSWER_EVENT, REQUEST_EVENT } from '../../../packages/browser-extension/src/passkey-wire'
import { startRpSite, type RpSite } from './passkey-rp-site'
import { startProofVideo } from './proof-video'
import { holdVaultLock } from './vault-lock'
import { VAULT_MASTER, vaultSession } from './vault-session-helper'

test.describe.configure({ mode: 'serial' })
// The last two cases unlock the fixture's Passwords vault in the extension (the vault lock comes first).
holdVaultLock('shared', 'file')
// The site setting (Allow any site) and the approval cards are the whole fixture server's.
holdApprovalsLock('file')

const SHOTS = path.join(process.env.WALNUT_TASK_DIR ?? os.tmpdir(), 'shots', 'agent-passkey')
const RP = 'pay.localhost'

let ctx: BrowserContext
let extId = ''
let base = ''
let device = ''
let taskId = ''
let sid = ''
let agentTab = 0
let site: RpSite
let userName = ''

const sw = () => ctx.serviceWorkers()[0]

/** What the task's agent sends (the `browser` op's route), as its session. */
async function act(page: Page, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, any> }> {
  const r = await page.request.post(`${base}/api/v1/browser/act`, { data: { device, ...body }, headers: { 'x-walnut-caller-sid': sid }, timeout: 80_000 })
  return { status: r.status(), body: await r.json() }
}

/** A real mouse click in the middle of the element. */
async function press(page: Page, loc: Locator): Promise<void> {
  await expect(loc).toBeVisible()
  const b = (await loc.boundingBox())!
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
}

async function startSession(page: Page, message: string, task: string): Promise<void> {
  await page.evaluate(async ({ message, task }) => {
    const ws = new WebSocket(`${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`)
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('ws failed')) })
    ws.send(JSON.stringify({ type: 'req', id: 'pw-agent-passkey-start', method: 'session:start', payload: { taskId: task, message, project: 'Walnut' } }))
    await new Promise<void>((resolve) => {
      ws.onmessage = (ev) => { try { const m = JSON.parse(ev.data as string); if (m.type === 'res' && m.id === 'pw-agent-passkey-start') resolve() } catch { /* not ours */ } }
      setTimeout(resolve, 5000)
    })
    ws.close()
  }, { message, task })
}

const chip = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"] [data-testid="session-browser-chip"]`)
const popover = (page: Page) => page.getByTestId('session-browser-popover')
const card = (page: Page) => popover(page).getByTestId('session-browser-card')
const column = (page: Page) => page.locator('.main-page-session-column').filter({ has: page.locator(`.session-panel[data-session-id="${sid}"]`) })
const hand = (page: Page) => card(page).getByTestId('session-browser-hand')

/** The agent's tab as a Playwright page (its address is the site's). */
const tabPage = (): Page => ctx.pages().filter((p) => p.url().startsWith(site.url())).at(-1)!

/**
 * What a page's own scripts can find of what was put into the page before them: every listener on
 * the window, the document, navigator and navigator.credentials (as the console's
 * getEventListeners names them in the page's world), and every key of the window.
 */
async function asMade(p: Page): Promise<{ window: string[]; document: string[]; navigator: string[]; credentials: string[]; keys: string[] }> {
  const cdp = await p.context().newCDPSession(p)
  try {
    const r = await cdp.send('Runtime.evaluate', { includeCommandLineAPI: true, returnByValue: true, expression: `(() => {
      const on = (t) => Object.entries(getEventListeners(t)).flatMap(([type, ls]) => ls.map((l) => type + (l.useCapture ? ' (capture)' : ''))).sort()
      return {
        window: on(window), document: on(document), navigator: on(navigator), credentials: on(navigator.credentials),
        keys: Reflect.ownKeys(window).map((k) => (typeof k === 'symbol' ? 'Symbol(' + String(k.description) + ')' : k)).sort(),
      }
    })()` })
    if (r.exceptionDetails) throw new Error(`asMade: ${r.exceptionDetails.text}`)
    return r.result.value
  } finally { await cdp.detach().catch(() => undefined) }
}

/** Whether `tab` is in front of its window, and that window is the focused one (the person's view). */
async function frontOf(tab: number): Promise<{ active: boolean; focused: boolean }> {
  return sw().evaluate(async (id: number) => {
    const t = await chrome.tabs.get(id)
    const w = await chrome.windows.getLastFocused()
    return { active: t.active, focused: w.id === t.windowId }
  }, tab)
}

/** The person's passkey for the site, as the browser's own authenticator in that tab would hold it. */
async function personPasskey(page: Page): Promise<CDPSession> {
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const id = crypto.randomBytes(16)
  userName = `evan-test-${Date.now().toString(36)}`
  const userId = crypto.createHash('sha256').update(`user:${userName}`).digest().subarray(0, 16)
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: {
    credentialId: id.toString('base64'), isResidentCredential: true, rpId: RP, userHandle: userId.toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), signCount: 0,
  } })
  // The site knows the key from an earlier registration.
  site.creds.set(id.toString('base64url'), { id: id.toString('base64url'), key: publicKey, counter: 0, userId: userId.toString('base64url'), userName })
  return cdp
}

const pending = async (page: Page): Promise<Array<{ id: string; what: string; status: string }>> => {
  const r = await page.request.get(`${base}/api/v1/approvals?status=pending`)
  const b = await r.json() as { approvals?: Array<{ id: string; what: string; status: string }> }
  return (b.approvals ?? []).filter((a) => a.what.includes(`the ${RP} tab to use your passkey`))
}
const status = (p: Page) => p.locator('#status')

/**
 * The `?auto` page now at `inUrl` asks for its passkey: the site holds its sign-in challenge until
 * the extension's passkey watch is in that page (the mark agent-passkey-page.ts leaves in the
 * page's own world, live for an agent's tab; its relay goes in before it), then gives it, and the
 * page asks at once. Exactly one page waits: none is left over from an earlier case.
 */
async function autoPageAsks(p: Page, inUrl: string): Promise<void> {
  await expect.poll(async () => p.url().includes(inUrl) && await p.evaluate(() => {
    const w = window as unknown as Record<symbol, unknown>
    return w[Symbol.for('walnut.passkey-watch')] === true && Number(w[Symbol.for('walnut.passkey-live')] ?? 0) > Date.now()
  }).catch(() => false), { timeout: 20_000, message: `the passkey watch is in the agent's page (${inUrl})` }).toBe(true)
  await expect.poll(() => site.heldChallenges(), { timeout: 20_000, message: 'the page waits for its sign-in challenge' }).toBe(1)
  site.releaseChallenges()
}
/** What the site heard of a sign-in: a passkey it checked, or one it refused. */
const authLog = () => site.log.filter((l) => /signed in|refused/.test(l))

test.beforeAll(async ({ browser }, info) => {
  test.setTimeout(240_000)
  base = String(info.project.use.baseURL ?? 'http://localhost:3457')
  fs.mkdirSync(SHOTS, { recursive: true })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ext-'))
  execFileSync(bunRuntime(), ['scripts/build-extension.mjs', '--out', dir, '--no-zip'], { stdio: 'pipe' })
  site = await startRpSite(RP, { holdAutoChallenge: true })
  ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ext-agent-pk-')), {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1100, height: 760 },
    args: [`--disable-extensions-except=${path.join(dir, 'chrome')}`, `--load-extension=${path.join(dir, 'chrome')}`, '--host-resolver-rules=MAP *.localhost 127.0.0.1'],
  })
  let worker = ctx.serviceWorkers()[0]
  if (!worker) worker = await ctx.waitForEvent('serviceworker')
  worker.on('console', (m) => { if (m.type() === 'error') console.log(`[background error] ${m.text()}`) })
  extId = new URL(worker.url()).host
  // Walnut's own passkeys are another matter (extension-passkeys.spec.ts): off here, so the site's
  // request is the browser's alone once the person has the tab.
  await worker.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings')
    await chrome.storage.local.set({ settings: { ...(settings ?? {}), passkeys: false } })
    // The person's passkey is played by a virtual authenticator, which Chrome keeps for a tab only
    // until any debugger session leaves it: the extension stays off the debugger here (page events
    // for input, no live pictures), as with both of its switches off.
    await chrome.storage.local.set({ realInput: false, realInputBy: 'person', livePictures: false })
  })

  // Connect this browser to Walnut and turn agents on, in the popup (as the person does).
  const api = await browser.newContext()
  const before = new Set(((await (await api.request.get(`${base}/api/v1/browser/status`)).json()).browsers as Array<{ device: string }>).map((b) => b.device))
  const p = await ctx.newPage()
  await p.goto(`chrome-extension://${extId}/popup.html`)
  await press(p, p.locator('#server'))
  await p.keyboard.press('Control+a')
  await p.keyboard.type(base)
  const opened = ctx.waitForEvent('page')
  await press(p, p.getByTestId('popup-connect'))
  const connect = await opened
  await connect.waitForLoadState('domcontentloaded')
  await expect(connect.getByRole('heading', { name: 'Connect this browser to Walnut?' })).toBeVisible({ timeout: 60_000 })
  await expect(connect.getByTestId('connect-extension-agents')).toBeChecked()
  await press(connect, connect.getByTestId('connect-extension-go'))
  await expect(connect.getByTestId('connect-extension-done')).toBeVisible({ timeout: 20_000 })
  await connect.close()
  await p.close()
  await expect.poll(async () => {
    const list = ((await (await api.request.get(`${base}/api/v1/browser/status`)).json()).browsers as Array<{ device: string }>).filter((b) => !before.has(b.device))
    device = list[0]?.device ?? ''
    return device
  }, { timeout: 20_000 }).not.toBe('')
  expect((await api.request.put(`${base}/api/v1/browser/settings`, { data: { mode: 'any' } })).ok()).toBe(true)
  const created = await api.request.post(`${base}/api/tasks`, { data: { title: `Tidy the saved passwords (${info.project.name})`, source: 'local', project: 'Walnut' } })
  const body = await created.json() as { task?: { id: string }; id?: string }
  taskId = body.task?.id ?? body.id ?? ''
  expect(taskId).not.toBe('')
  await api.close()
})

test.afterAll(async () => {
  await ctx?.close()
  await site?.close()
})

/** The agent's click on the site's "Sign in with a passkey", and the ask Walnut makes for it. */
async function agentAsksForPasskey(page: Page): Promise<string> {
  const before = authLog().length
  const clicked = await act(page, { action: 'click', tab: agentTab, text: 'Sign in with a passkey' })
  expect(clicked.status, JSON.stringify(clicked.body)).toBe(200)
  // The agent reads the page, as it does after a click: the answer hands the step to the person.
  let off: Record<string, any> | undefined
  await expect.poll(async () => {
    const r = await act(page, { action: 'snapshot', tab: agentTab })
    off = r.body.hand_off
    return off?.why
  }, { timeout: 20_000 }).toBe('passkey_needs_person')
  expect(off).toMatchObject({ site: RP, next: 'request_sign_in', request: expect.stringMatching(/^si-/) })
  expect(off!.note).toMatch(/do not tell them to press Touch ID now/)
  // Held: the site heard no sign-in, and the page shows no error.
  expect(authLog().length).toBe(before)
  await expect(status(tabPage())).toHaveText('Signed out.')
  // Never brought forward by itself: the agent's tab is not the one the person looks at.
  const front = await frontOf(agentTab)
  expect(front.active && front.focused).toBe(false)
  return off!.request as string
}

test('a passkey request in the agent\'s tab waits for the person: the Browser view and an approval ask, Approve brings the prompt up, Done lets the agent go on', async ({ page }) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await startSession(page, 'hello from the agent passkey spec', taskId)
  await expect.poll(async () => {
    const r = await page.request.get(`/api/sessions/task/${taskId}`)
    const s = r.ok() ? ((await r.json()) as { sessions?: Array<{ claudeSessionId: string }> }).sessions ?? [] : []
    sid = s[0]?.claudeSessionId ?? ''
    return sid
  }, { timeout: 60_000 }).not.toBe('')
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(column(page)).toBeVisible({ timeout: 30_000 })

  // The person is in a window of their own; the agent opens the site in its window behind it.
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  const opened = await act(page, { action: 'open', url: site.url() })
  expect(opened.status, JSON.stringify(opened.body)).toBe(200)
  agentTab = opened.body.tab
  expect(opened.body.window).toBe('agent')
  await mine.bringToFront()
  await personPasskey(tabPage())
  expect((await pending(page))).toHaveLength(0)
  // With PROOF_VIDEO_DIR: Walnut as the person sees it, and the agent's tab, each as a video.
  const proof = await startProofVideo(page)
  const tabProof = await startProofVideo(tabPage())
  // The caption sits clear of what the video is about: Walnut's card (bottom left) and the tab's pill (bottom right).
  for (const [p, top] of [[page, 96], [tabPage(), 300]] as const) {
    if (proof.on) await p.evaluate((t) => { const c = document.getElementById('proof-caption'); if (c) { c.style.bottom = 'auto'; c.style.top = `${t}px` } }, top).catch(() => undefined)
  }
  await proof.caption('Walnut. A task\'s agent has a sign-in page open in a tab behind your window')
  await tabProof.caption('The agent\'s tab, behind your window')
  await proof.hold(1500)

  const request = await agentAsksForPasskey(page)
  await tabProof.caption('The agent clicked "Sign in with a passkey". The request is held: no error, no prompt you cannot see')

  // The card asks on every console page, with no step of the agent's.
  const asked = await pending(page)
  expect(asked).toHaveLength(1)
  const approve = page.getByTestId('approval-approve').first()
  await expect(approve).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('approval-what').first()).toContainText(`Take over the ${RP} tab to use your passkey`)
  await page.screenshot({ path: path.join(SHOTS, 'card-asks.png') })
  await proof.caption('Walnut asks you by itself: this card (and a notification). The agent did nothing for it')
  await proof.hold(3000)
  // The agent waits on the same ask.
  const waiting = await act(page, { action: 'request_sign_in', tab: agentTab, request })
  expect(waiting.status).toBe(202)
  expect(waiting.body).toMatchObject({ code: 'sign_in_waiting', kind: 'passkey', request })

  // The person's yes: the tab comes up, the held request goes to the browser, the site signs them in.
  // The card settles into the corner as it appears: Playwright's own click waits for it to stand still (a real mouse click).
  await proof.caption('You press Approve')
  await approve.click()
  await expect(status(tabPage())).toHaveText(`Signed in as ${userName} with a passkey. The site checked the signature.`, { timeout: 20_000 })
  expect(await frontOf(agentTab)).toEqual({ active: true, focused: true })
  await tabProof.caption('The tab came up in front, the held request went to the browser, and the passkey signed you in (a test key stands in for Touch ID)')
  await proof.caption('The tab is yours now, in front of you')
  await proof.hold(3000)
  await tabPage().screenshot({ path: path.join(SHOTS, 'signed-in-tab.png') })
  // The task's Browser view says who has the tab, and what is left to do.
  await expect(chip(page)).toBeVisible({ timeout: 20_000 })
  await press(page, chip(page))
  await expect(hand(page)).toContainText(`You have this tab in your browser. Use your passkey on ${RP} there`, { timeout: 20_000 })
  await proof.caption('The task\'s Browser view says the same. Done hands the tab back')
  await proof.hold(2500)
  // The agent stays out while they have it.
  expect((await act(page, { action: 'snapshot', tab: agentTab })).body.code).toBe('person_driving')
  expect(await pending(page)).toHaveLength(0)

  // Done: the agent's wait ends, and its next step reads the signed-in page with no hand-off.
  const held = act(page, { action: 'request_sign_in', tab: agentTab, request, wait_ms: 20_000 })
  await press(page, hand(page).getByRole('button', { name: 'Done' }))
  expect((await held).body).toMatchObject({ done: true, signIn: 'done' })
  const after = await act(page, { action: 'text', tab: agentTab })
  expect(after.status, JSON.stringify(after.body)).toBe(200)
  expect(after.body.hand_off).toBeUndefined()
  expect(after.body.text).toContain(`Signed in as ${userName}`)
  await page.screenshot({ path: path.join(SHOTS, 'done.png') })
  await proof.caption('Done: the agent goes on, signed in')
  await tabProof.caption('The agent has the tab again')
  await proof.hold(2500)
  await proof.stop('agent-passkey-walnut')
  await tabProof.stop('agent-passkey-tab')
  await mine.close()
})

test('Take over in the Browser view does the same and withdraws the card; Deny tells the agent no', async ({ page }) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(column(page)).toBeVisible({ timeout: 30_000 })
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  await mine.bringToFront()

  // Signed out again; the agent asks for the passkey once more.
  expect((await act(page, { action: 'click', tab: agentTab, text: 'Sign out' })).status).toBe(200)
  await expect(status(tabPage())).toHaveText('Signed out.')
  const request = await agentAsksForPasskey(page)
  const [card1] = await pending(page)
  expect(card1).toBeTruthy()

  // The Browser view asks over the picture; Take over there is the same step, by the person's click.
  await press(page, chip(page))
  await expect(hand(page)).toContainText(`This page asks for your passkey on ${RP} (Touch ID, a security key or your phone). Take over: the tab comes up in your browser and the passkey prompt shows.`, { timeout: 20_000 })
  await page.screenshot({ path: path.join(SHOTS, 'view-asks.png') })
  await press(page, hand(page).getByRole('button', { name: 'Take over to sign in' }))
  await expect(status(tabPage())).toHaveText(`Signed in as ${userName} with a passkey. The site checked the signature.`, { timeout: 20_000 })
  // The card asked for that very step: withdrawn, never left asking.
  await expect.poll(async () => (await pending(page)).length, { timeout: 20_000 }).toBe(0)
  const now = await (await page.request.get(`${base}/api/v1/approvals/${card1.id}`)).json() as { approval?: { status: string; canceledReason?: string } }
  expect(now.approval).toMatchObject({ status: 'canceled', canceledReason: 'You took the tab over' })
  await press(page, hand(page).getByRole('button', { name: 'Done' }))
  expect((await act(page, { action: 'request_sign_in', tab: agentTab, request, wait_ms: 20_000 })).body).toMatchObject({ done: true, signIn: 'done' })

  // The view is closed again (an open popover takes the first click outside it).
  await press(page, card(page).getByTestId('session-browser-hide'))
  await expect(popover(page)).toHaveCount(0)

  // Once more, and this time the person says no.
  await mine.bringToFront()
  expect((await act(page, { action: 'click', tab: agentTab, text: 'Sign out' })).status).toBe(200)
  const again = await agentAsksForPasskey(page)
  const deny = page.getByRole('button', { name: 'Deny' }).first()
  await deny.click()
  await expect.poll(async () => (await act(page, { action: 'request_sign_in', tab: agentTab, request: again })).body.signIn, { timeout: 20_000 }).toBe('stopped')
  expect((await act(page, { action: 'snapshot', tab: agentTab })).body.hand_off).toBeUndefined()
  await mine.close()
})

test('what needs no person is left to the browser: the passive offer on page load asks nobody', async ({ page }) => {
  test.setTimeout(120_000)
  // The agent's step puts the watch into the page; the page then makes a sign-in field's passive
  // passkey offer (conditional), as many sign-in pages do while loading.
  expect((await act(page, { action: 'snapshot', tab: agentTab })).status).toBe(200)
  const made = await tabPage().evaluate((rp) => {
    const w = window as unknown as Record<symbol, unknown>
    const watched = w[Symbol.for('walnut.passkey-watch')] === true && Number(w[Symbol.for('walnut.passkey-live')]) > Date.now()
    void navigator.credentials.get({ mediation: 'conditional', publicKey: { challenge: new Uint8Array(16), rpId: rp } }).catch(() => undefined)
    return watched
  }, RP)
  expect(made, 'the watch is live in the agent\'s tab').toBe(true)
  await page.waitForTimeout(2000)
  expect(await pending(page)).toHaveLength(0)
  expect((await act(page, { action: 'snapshot', tab: agentTab })).body.hand_off).toBeUndefined()
})

test('a tab the person opened themselves on the same site is as the browser made it: no hold, no note, the browser\'s own functions, no listener and no key added', async ({ page }) => {
  test.setTimeout(120_000)
  // The agent's own tab on this site is watched, and has the tab's note for the early hold.
  expect((await act(page, { action: 'snapshot', tab: agentTab })).status).toBe(200)
  await expect.poll(async () => Number(await tabPage().evaluate((note) => sessionStorage.getItem(note), WATCH_NOTE)), { timeout: 20_000, message: 'the agent\'s tab has its note for the origin' }).toBeGreaterThan(0)
  const agents = tabPage()
  // The person's own tab on the same site: the early script runs there too (it is in every page) and finds no note.
  const own = await ctx.newPage()
  await own.goto(site.url())
  const read = () => own.evaluate((note) => {
    const w = window as unknown as Record<symbol, unknown>
    const cc = navigator.credentials
    const print = (f: unknown) => Function.prototype.toString.call(f)
    return {
      // A wrapped function prints with no name; the browser's own prints its name.
      get: print(cc.get), create: print(cc.create),
      onCredentials: Object.getOwnPropertyNames(cc),
      watch: [w[Symbol.for('walnut.passkey-watch')], w[Symbol.for('walnut.passkey-live')], w[Symbol.for('walnut.passkey-top')], w[Symbol.for('walnut.passkey-unheard')], w[Symbol.for('walnut.passkey-early')]].map((v) => typeof v),
      note: sessionStorage.getItem(note),
    }
  }, WATCH_NOTE)
  const untouched = {
    get: 'function get() { [native code] }', create: 'function create() { [native code] }',
    onCredentials: [], watch: ['undefined', 'undefined', 'undefined', 'undefined', 'undefined'], note: null,
  }
  expect(await read()).toEqual(untouched)
  // The same page in a browser with no extension at all: what the browser and the site make by themselves.
  const plain = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-plain-')), {
    channel: 'chromium', headless: true, viewport: { width: 1100, height: 760 }, args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'],
  })
  let made: Awaited<ReturnType<typeof asMade>>
  try {
    const bare = await plain.newPage()
    await bare.goto(site.url())
    made = await asMade(bare)
  } finally { await plain.close() }
  // The person's own tab differs from it by the early script's three click and submit listeners on
  // the window (there before this hold, page-open-early.ts) and by nothing else: no listener on
  // the document, navigator or navigator.credentials, and not one key on the window.
  const EARLY = ['auxclick (capture)', 'click (capture)', 'submit (capture)']
  const theirs = { ...made, window: [...made.window, ...EARLY].sort() }
  expect(await asMade(own)).toEqual(theirs)
  // The agent's tab is where the hold's marks are (so the reading above would show them).
  const marks = await agents.evaluate(() => Reflect.ownKeys(window).filter((k) => typeof k === 'symbol').map((k) => String((k as symbol).description)))
  expect(marks).toEqual(expect.arrayContaining(['walnut.passkey-watch', 'walnut.passkey-live', 'walnut.passkey-top', 'walnut.passkey-unheard', 'walnut.passkey-early']))
  expect(made.keys.filter((k) => /passkey/i.test(k))).toEqual([])
  // And after a reload of that tab, with the agent's tab still on the site.
  await own.reload()
  expect(await read()).toEqual(untouched)
  expect(await asMade(own)).toEqual(theirs)
  await own.close()
})

test('a page that asks for its passkey by itself as it loads, once its challenge is there, is held from the agent\'s open on: the person is asked with no step of the agent\'s in the page', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  await mine.bringToFront()
  expect(await pending(page)).toHaveLength(0)
  const before = authLog().length

  // The agent opens the sign-in address itself; its page asks by itself, the moment its challenge arrives.
  const opened = await act(page, { action: 'open', url: `${site.url()}?auto=1` })
  expect(opened.status, JSON.stringify(opened.body)).toBe(200)
  const tab = opened.body.tab as number
  expect(tab).not.toBe(agentTab)
  const autoPage = ctx.pages().filter((p) => p.url().includes('auto=1')).at(-1)!
  await autoPageAsks(autoPage, 'auto=1')
  let off: Record<string, any> | undefined
  await expect.poll(async () => {
    off = (await act(page, { action: 'snapshot', tab })).body.hand_off
    return off?.why
  }, { timeout: 20_000 }).toBe('passkey_needs_person')
  expect(off).toMatchObject({ site: RP, next: 'request_sign_in' })
  // Held: the site heard no sign-in, the page shows no error, and the person has their card.
  expect(authLog().length).toBe(before)
  await expect(status(autoPage)).toHaveText('Signed out.')
  await expect.poll(async () => (await pending(page)).length, { timeout: 20_000 }).toBe(1)

  // Their yes: the tab comes up and the held request signs them in.
  await personPasskey(autoPage)
  await page.getByTestId('approval-approve').first().click()
  await expect(status(autoPage)).toHaveText(`Signed in as ${userName} with a passkey. The site checked the signature.`, { timeout: 20_000 })
  expect(await frontOf(tab)).toEqual({ active: true, focused: true })
  // The tab is theirs now: they close it themselves.
  await autoPage.close()
  await mine.close()
})

test('an agent\'s own request_sign_in rings the person too: the card asks, Approve brings the tab up, Done lets the agent go on', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(column(page)).toBeVisible({ timeout: 30_000 })
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  await mine.bringToFront()
  const rings = async () => ((await (await page.request.get(`${base}/api/v1/approvals?status=pending`)).json()) as { approvals?: Array<{ id: string; what: string }> }).approvals?.filter((a) => a.what.startsWith('Take over ')) ?? []
  expect(await rings()).toHaveLength(0)
  const proof = await startProofVideo(page)
  if (proof.on) await page.evaluate(() => { const c = document.getElementById('proof-caption'); if (c) { c.style.bottom = 'auto'; c.style.top = '96px' } }).catch(() => undefined)
  await proof.caption('The agent meets a sign-in only you can do (a code to your phone) in its tab behind your window')
  await proof.hold(1500)

  // The agent asks, as it does for a code to the person's phone.
  const asked = await act(page, { action: 'request_sign_in', tab: agentTab, text: 'the code texted to your phone' })
  expect(asked.status, JSON.stringify(asked.body)).toBe(202)
  expect(asked.body).toMatchObject({ code: 'sign_in_waiting' })
  expect(asked.body.kind).toBeUndefined()
  const request = asked.body.request as string
  // The card asks on every console page, not only in that task's Browser view.
  const approve = page.getByTestId('approval-approve').first()
  await expect(approve).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('approval-what').first()).toContainText(`Take over the ${RP} tab to sign in`)
  expect(await rings()).toHaveLength(1)
  await proof.caption('Walnut rings you: this card (and a notification), with the agent\'s line')
  await proof.hold(3000)
  expect(await frontOf(agentTab)).not.toEqual({ active: true, focused: true })

  // Their yes brings the tab up; the agent stays out while they have it.
  await proof.caption('You press Approve: the tab comes up in your browser')
  await approve.click()
  await expect.poll(() => frontOf(agentTab), { timeout: 20_000 }).toEqual({ active: true, focused: true })
  expect((await act(page, { action: 'snapshot', tab: agentTab })).body.code).toBe('person_driving')
  await expect.poll(async () => (await rings()).length, { timeout: 20_000 }).toBe(0)
  await expect(chip(page)).toBeVisible({ timeout: 20_000 })
  await press(page, chip(page))
  await expect(hand(page).getByRole('button', { name: 'Done' })).toBeVisible({ timeout: 20_000 })
  await proof.caption('You sign in there, then press Done: the agent goes on')
  await proof.hold(2500)
  const held = act(page, { action: 'request_sign_in', tab: agentTab, request, wait_ms: 20_000 })
  await press(page, hand(page).getByRole('button', { name: 'Done' }))
  expect((await held).body).toMatchObject({ done: true, signIn: 'done' })
  await proof.hold(1500)
  await proof.stop('agent-sign-in-walnut')
  await mine.close()
})

/** The cards that ask the person to say when they are ready: the page stopped waiting for their passkey. */
const lateCards = async (page: Page): Promise<Array<{ id: string; what: string }>> =>
  ((await (await page.request.get(`${base}/api/v1/approvals?status=pending`)).json()) as { approvals?: Array<{ id: string; what: string }> }).approvals?.filter((a) => a.what.startsWith(`Ready to use your passkey on ${RP}`)) ?? []

// 2026-12-05, real use: the notification was held by the person's Focus, the page's request ran out
// after 4 minutes, the agent gave up waiting, and their Approve an hour later brought an expired
// page up and woke nobody. With PASSKEY_REAL_WAIT=1 the page's own 4 minutes pass for real (a proof
// run: the extension lets the request go, and Walnut's own timer notices); else the fixture says
// they passed.
test('the page stopped waiting before the person came: the card says so, their Approve wakes the task, the agent does the step again, and the tab comes up with the prompt', async ({ page }) => {
  const real = process.env.PASSKEY_REAL_WAIT === '1'
  test.setTimeout(real ? 780_000 : 300_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(column(page)).toBeVisible({ timeout: 30_000 })
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  await mine.bringToFront()
  expect(await pending(page)).toHaveLength(0)
  expect(await lateCards(page)).toHaveLength(0)

  // A verify page that asks for the passkey by itself as it loads; the agent opens it in its window behind theirs.
  const opened = await act(page, { action: 'open', url: `${site.url()}?auto=1&verify=1` })
  expect(opened.status, JSON.stringify(opened.body)).toBe(200)
  const tab = opened.body.tab as number
  const verify = (): Page => ctx.pages().filter((p) => p.url().includes('verify=1')).at(-1)!
  await autoPageAsks(verify(), 'verify=1')
  let off: Record<string, any> | undefined
  await expect.poll(async () => {
    off = (await act(page, { action: 'snapshot', tab })).body.hand_off
    return off?.why
  }, { timeout: 20_000 }).toBe('passkey_needs_person')
  const request = off!.request as string
  await expect.poll(async () => (await pending(page)).length, { timeout: 20_000 }).toBe(1)
  const top = async (p: Page, px: number) => { await p.evaluate((t) => { const c = document.getElementById('proof-caption'); if (c) { c.style.bottom = 'auto'; c.style.top = `${t}px` } }, px).catch(() => undefined) }
  const first = await startProofVideo(page)
  if (first.on) await top(page, 96)
  await first.caption('A task\'s agent opened a verify page that asks for your passkey, in a tab behind your window. Walnut asks you with this card')
  await expect(page.getByTestId('approval-what').first()).toContainText(`Take over the ${RP} tab to use your passkey`)
  await first.hold(3000)
  // The agent waits, and is told what you press by its name on your screen (never "a button named Take over").
  const waiting = await act(page, { action: 'request_sign_in', tab, request })
  expect(waiting.status).toBe(202)
  expect(waiting.body.how).toMatch(/^press Approve on Walnut's card that starts "Take over"/)
  expect(waiting.body.lapsed).toBeUndefined()
  await first.caption('You do not come: you are away, or your Focus held the notification. The page waits 4 minutes')
  await first.hold(3000)
  await first.stop('agent-passkey-late-1-walnut')

  // The page's few minutes pass with the tab not taken.
  if (real) {
    await expect.poll(async () => (await lateCards(page)).length, { timeout: 330_000, intervals: [5000] }).toBe(1)
  } else {
    const r = await page.request.post(`${base}/api/test/host-fixture`, { data: { action: 'passkey-lapse' } })
    expect(((await r.json()) as { lapsed?: string[] }).lapsed).toContain(request)
    await expect.poll(async () => (await lateCards(page)).length, { timeout: 20_000 }).toBe(1)
  }
  // The card that promised "Approve and the prompt shows" is gone: one card, and it says what is so now.
  expect(await pending(page)).toHaveLength(0)
  const proof = await startProofVideo(page)
  const tabProof = await startProofVideo(verify())
  if (proof.on) { await top(page, 96); await top(verify(), 300) }
  await proof.caption('4 minutes later. The page stopped waiting, so Walnut replaced the card: it asks you to say when you are at the computer')
  await tabProof.caption('The agent\'s tab, still behind your window. Its passkey request ran out')
  await expect(page.getByTestId('approval-what').first()).toContainText(`Ready to use your passkey on ${RP}`, { timeout: 20_000 })
  await page.screenshot({ path: path.join(SHOTS, 'late-card.png') })
  await proof.hold(4000)
  // The agent's steps and its wait say it; the Browser view too.
  expect((await act(page, { action: 'snapshot', tab })).body.hand_off.note).toMatch(/its request ran out/)
  const lapsedWait = await act(page, { action: 'request_sign_in', tab, request })
  expect(lapsedWait.body).toMatchObject({ code: 'sign_in_waiting', lapsed: true })
  expect(lapsedWait.body.how).toMatch(/^press Approve on Walnut's card that starts "Ready to use your passkey"/)
  await press(page, chip(page))
  await expect(hand(page)).toContainText(`This page asked for your passkey on ${RP} and stopped waiting. Take over, then press the page's Try again.`, { timeout: 20_000 })
  await proof.caption('The task\'s Browser view says the same')
  await proof.hold(2500)
  await press(page, card(page).getByTestId('session-browser-hide'))
  await expect(popover(page)).toHaveCount(0)

  // The person's passkey is there from now (the test key answers with no person, so before this
  // the page's request, let go by the browser after its minutes, had nothing to answer it).
  await personPasskey(verify())
  // Their yes, long after the agent gave up waiting: no dead page comes up, and the task is woken.
  await proof.caption('Later you are back and press Approve. The agent gave up waiting long ago')
  await page.getByTestId('approval-approve').first().click()
  await expect.poll(async () => (await lateCards(page)).length, { timeout: 20_000 }).toBe(0)
  expect(await frontOf(tab)).not.toEqual({ active: true, focused: true })
  await proof.caption('No expired page is put in front of you. Walnut wakes the task instead: "the person is ready, do the step again"')
  await expect.poll(async () => JSON.stringify(await (await page.request.get(`/api/v1/sessions/${sid}/history?tail=50`)).json()).includes('The person said they are ready now'), { timeout: 60_000 }).toBe(true)
  await proof.hold(2500)

  // The agent does the step again; the tab goes to them the moment the page asks, with no second card.
  const before = authLog().length
  await proof.caption('The agent loads the verify page again')
  // Not held by the site this time: the page carries its challenge (`first`) and asks in its first
  // script, the earliest a page can. The tab is the agent's and the site was watched in it, so the
  // hold is there before that script (the tab's note, page-open-early.ts): nothing is left to a race.
  const again = await act(page, { action: 'navigate', tab, url: `${site.url()}?auto=1&verify=1&again=1&first=1` })
  expect(again.status, JSON.stringify(again.body)).toBeLessThan(500)
  await expect(status(verify())).toHaveText(`Signed in as ${userName} with a passkey. The site checked the signature.`, { timeout: 30_000 })
  expect(await frontOf(tab)).toEqual({ active: true, focused: true })
  expect(authLog().length).toBe(before + 1)
  expect(await pending(page)).toHaveLength(0)
  expect(await lateCards(page)).toHaveLength(0)
  await tabProof.caption('The page asked again, and this time the tab came up in front of you at once: the passkey prompt showed and signed you in (a test key stands in for Touch ID)')
  await proof.caption('The tab is in front of you with the prompt. You were not asked a second time')
  await proof.hold(3500)
  await verify().screenshot({ path: path.join(SHOTS, 'late-signed-in.png') })

  // Done hands the tab back, and the agent goes on.
  await press(page, chip(page))
  await expect(hand(page)).toContainText('You have this tab in your browser', { timeout: 20_000 })
  // The agent waits on the ask made as the tab went to them: told they have it, and no card is made.
  const theirs = await act(page, { action: 'request_sign_in', tab })
  expect(theirs.status, JSON.stringify(theirs.body)).toBe(202)
  expect(theirs.body).toMatchObject({ code: 'sign_in_waiting', driving: true })
  expect(await pending(page)).toHaveLength(0)
  // Named by its request, the wait reads their Done whichever of the two reaches Walnut first.
  const held = act(page, { action: 'request_sign_in', tab, request: theirs.body.request, wait_ms: 20_000 })
  await press(page, hand(page).getByRole('button', { name: 'Done' }))
  expect((await held).body).toMatchObject({ done: true, signIn: 'done' })
  await proof.caption('Done: the agent goes on, signed in')
  await proof.hold(2500)
  await proof.stop('agent-passkey-late-2-walnut')
  await tabProof.stop('agent-passkey-late-2-tab')
  await verify().close().catch(() => undefined)
  await mine.close()
})

/** The cards that remind the person of a tab that went to them and waits, unfinished, at their computer. */
const stillCards = async (page: Page): Promise<Array<{ id: string; what: string }>> =>
  ((await (await page.request.get(`${base}/api/v1/approvals?status=pending`)).json()) as { approvals?: Array<{ id: string; what: string }> }).approvals?.filter((a) => a.what.startsWith('Finished ')) ?? []

// The person's yes can come from their phone, far from the computer: the tab comes up there with
// nobody in front of it, it is theirs (so nothing lapses), and before this nothing more reached
// them. Five minutes with nothing finished: one card says where the tab waits; its Approve brings
// the tab to the front again; and their Done, with no call of the agent's waiting, wakes the task.
test('their Approve came from a phone, away from the computer: the tab left there gets one reminder, and their yes on it is their Done', async ({ page }) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(column(page)).toBeVisible({ timeout: 30_000 })
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  await mine.bringToFront()
  expect(await pending(page)).toHaveLength(0)
  expect(await stillCards(page)).toHaveLength(0)

  // The agent opens the site in its window behind theirs and clicks the sign-in that asks for the passkey.
  const opened = await act(page, { action: 'open', url: `${site.url()}?away=1` })
  expect(opened.status, JSON.stringify(opened.body)).toBe(200)
  const tab = opened.body.tab as number
  const away = (): Page => ctx.pages().filter((p) => p.url().includes('away=1')).at(-1)!
  const clicked = await act(page, { action: 'click', tab, text: 'Sign in with a passkey' })
  expect(clicked.status, JSON.stringify(clicked.body)).toBe(200)
  let off: Record<string, any> | undefined
  await expect.poll(async () => {
    off = (await act(page, { action: 'snapshot', tab })).body.hand_off
    return off?.why
  }, { timeout: 20_000 }).toBe('passkey_needs_person')
  const request = off!.request as string
  await expect.poll(async () => (await pending(page)).length, { timeout: 20_000 }).toBe(1)
  const top = async (p: Page, px: number) => { await p.evaluate((t) => { const c = document.getElementById('proof-caption'); if (c) { c.style.bottom = 'auto'; c.style.top = `${t}px` } }, px).catch(() => undefined) }
  const proof = await startProofVideo(page)
  const tabProof = await startProofVideo(away())
  if (proof.on) { await top(page, 96); await top(away(), 300) }
  await proof.caption('A task\'s agent is at a step that asks for your passkey, in a tab behind your window. Walnut asks you with this card, on your phone too')
  await tabProof.caption('The agent\'s tab, behind your window')
  await expect(page.getByTestId('approval-what').first()).toContainText(`Take over the ${RP} tab to use your passkey`)
  await proof.hold(3000)

  // Their yes from the phone: the answer route, as the phone app calls it. Nobody is at the computer.
  const before = authLog().length
  const [first] = await pending(page)
  await proof.caption('You tap Approve on your phone, away from the computer (sent here as the phone app sends it)')
  const yes = await page.request.post(`${base}/api/v1/approvals/${first.id}/answer`, { data: { decision: 'approve', device: { kind: 'ios-app', name: 'Test Phone' } } })
  expect(yes.ok(), await yes.text()).toBe(true)
  await expect.poll(() => frontOf(tab), { timeout: 20_000 }).toEqual({ active: true, focused: true })
  await tabProof.caption('The tab came up on the computer, with its passkey prompt. Nobody is there to answer it')
  await proof.caption('The tab is yours now, so nothing expires, and the agent waits for your Done. Before this fix nothing more reached you')
  await proof.hold(3500)
  expect(authLog().length).toBe(before)
  // The browser's word that the tab is theirs reaches Walnut a moment after the tab came up.
  let waiting = await act(page, { action: 'request_sign_in', tab, request })
  await expect.poll(async () => {
    waiting = await act(page, { action: 'request_sign_in', tab, request })
    return waiting.body.driving
  }, { timeout: 20_000 }).toBe(true)
  expect(waiting.status, JSON.stringify(waiting.body)).toBe(202)
  expect(waiting.body).toMatchObject({ code: 'sign_in_waiting', driving: true })
  expect(waiting.body.still).toBeUndefined()
  expect(await stillCards(page)).toHaveLength(0)

  // Five minutes with nothing finished there (the fixture says they passed).
  const r = await page.request.post(`${base}/api/test/host-fixture`, { data: { action: 'sign-in-idle' } })
  expect(((await r.json()) as { reminded?: string[] }).reminded).toContain(request)
  await expect.poll(async () => (await stillCards(page)).length, { timeout: 20_000 }).toBe(1)
  await expect(page.getByTestId('approval-what').first()).toContainText(`Finished with your passkey on ${RP}? Approve, and`, { timeout: 20_000 })
  await proof.caption('5 minutes later, Done was not pressed there. Walnut asks you once whether you finished: Approve on this card is your Done')
  await page.screenshot({ path: path.join(SHOTS, 'still-card.png') })
  await proof.hold(4500)
  // The agent is told they may be away, and to leave the tab alone.
  const told = await act(page, { action: 'request_sign_in', tab, request })
  expect(told.body).toMatchObject({ code: 'sign_in_waiting', driving: true, still: true })
  expect(told.body.error).toMatch(/they may not be at that computer/)
  expect((await act(page, { action: 'snapshot', tab })).body.code).toBe('person_driving')
  // Once: more minutes make no second card.
  await page.request.post(`${base}/api/test/host-fixture`, { data: { action: 'sign-in-idle' } })
  expect(await stillCards(page)).toHaveLength(1)

  // Back at the computer: the prompt that came up with nobody there is long gone, so they load the
  // page again (its "Try again") and use their passkey (a test key stands in for Touch ID).
  await away().reload()
  await personPasskey(away())
  if (tabProof.on) await top(away(), 300)
  await tabProof.caption('Later you are back at the computer. The old prompt is gone: you try again on the page and use your passkey (a test key stands in for Touch ID)')
  await away().locator('#signin').click()
  await expect(status(away())).toHaveText(`Signed in as ${userName} with a passkey. The site checked the signature.`, { timeout: 30_000 })
  await away().screenshot({ path: path.join(SHOTS, 'still-signed-in.png') })
  await tabProof.hold(2500)

  // They never press Done in the tab (2026-12-09 and 12-13, real use). Their yes on the card is that
  // Done: the agent has the tab back, and, as it gave up waiting long ago, Walnut wakes its task.
  await proof.caption('You are finished and press Approve on the card. That is your Done: the agent gets the tab back and its task is told')
  await page.getByTestId('approval-approve').first().click()
  await expect.poll(async () => JSON.stringify(await (await page.request.get(`/api/v1/sessions/${sid}/history?tail=50`)).json()).includes(`gave tab ${tab} back (Done on the tab, or Approve on Walnut's reminder): the tab is yours again`), { timeout: 60_000 }).toBe(true)
  await expect.poll(async () => (await act(page, { action: 'snapshot', tab })).status, { timeout: 20_000 }).toBe(200)
  await expect.poll(async () => (await stillCards(page)).length, { timeout: 20_000 }).toBe(0)
  // Nothing asks again: no second card, however long the tab sits.
  await page.request.post(`${base}/api/test/host-fixture`, { data: { action: 'sign-in-idle' } })
  expect(await stillCards(page)).toHaveLength(0)
  expect(await pending(page)).toHaveLength(0)
  await proof.caption('The task was told and goes on, signed in. No second card comes')
  await proof.hold(2500)
  await proof.stop('agent-passkey-away-walnut')
  await tabProof.stop('agent-passkey-away-tab')
  await away().close().catch(() => undefined)
  await mine.close()
})

/** "Save and use passkeys" (Walnut Passwords' own passkeys), as the extension's setting; its two page scripts follow it. */
async function walnutPasskeys(on: boolean): Promise<void> {
  await sw().evaluate(async (to: boolean) => {
    const { settings } = await chrome.storage.local.get('settings')
    await chrome.storage.local.set({ settings: { ...(settings ?? {}), passkeys: to } })
  }, on)
  await expect.poll(() => sw().evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).filter((x) => x.id.startsWith('walnut-passkey')).length), { timeout: 10_000 }).toBe(on ? 2 : 0)
}

/** Passwords unlocked in the extension, as the person does in its popup: Walnut can then say which passkeys it keeps for a site. */
async function unlockPasswords(page: Page): Promise<void> {
  // The fixture's vault set up (or unlocked) first, as every vault spec does.
  await vaultSession(page, base)
  const p = await ctx.newPage()
  await p.goto(`chrome-extension://${extId}/popup.html`)
  const password = p.getByLabel('Master password')
  const open = p.getByLabel('Search Walnut')
  await expect(password.or(open).first()).toBeVisible({ timeout: 30_000 })
  if (await password.isVisible()) {
    await password.fill(VAULT_MASTER)
    await press(p, p.getByTestId('popup-unlock'))
    await expect(open).toBeVisible({ timeout: 30_000 })
  }
  await p.close()
}

/** Walnut's own passkey window (passkey.html), open now. */
const walnutWindows = () => ctx.pages().filter((p) => p.url().includes('/passkey.html')).map((p) => p.url())

// Walnut's own wrapper is in the page from its start too (registered for every page while the
// setting is on), so two wrappers stack in an agent's tab. The agent's hold must stay on top: the
// person is asked first, and only their yes lets the request on to Walnut's wrapper.
test('with Walnut\'s own passkeys on, a reload in the agent\'s tab is still held by the agent\'s hold first: the person is asked before Walnut\'s wrapper hears of it, and the browser\'s prompt signs them in once', async ({ page }) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await unlockPasswords(page)
  await walnutPasskeys(true)
  // Every Walnut window opened from here on, however briefly.
  const opened: string[] = []
  const onPage = (p: Page) => { if (p.url().includes('/passkey.html')) opened.push(p.url()) }
  ctx.on('page', onPage)
  try {
    const mine = await ctx.newPage()
    await mine.goto('about:blank')
    await mine.bringToFront()
    expect(await pending(page)).toHaveLength(0)

    // The agent opens a page of the site in its window behind theirs. Both are in it: Walnut's own
    // wrapper and the agent's watch, which leaves the tab's note for the site.
    const first = await act(page, { action: 'open', url: `${site.url()}?stack=1` })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    const tab = first.body.tab as number
    const stack = (): Page => ctx.pages().filter((p) => p.url().includes('stack=1')).at(-1)!
    expect((await act(page, { action: 'snapshot', tab })).status).toBe(200)
    const inPage = () => stack().evaluate((note) => {
      const w = window as unknown as Record<symbol, unknown>
      return {
        walnut: w[Symbol.for('walnut.passkeys')] === true,
        watch: w[Symbol.for('walnut.passkey-watch')] === true && Number(w[Symbol.for('walnut.passkey-live')] ?? 0) > Date.now(),
        note: Number(sessionStorage.getItem(note)) > 0,
      }
    }, WATCH_NOTE).catch(() => null)
    await expect.poll(inPage, { timeout: 20_000, message: 'Walnut\'s wrapper, the agent\'s watch and the tab\'s note are in the agent\'s page' }).toEqual({ walnut: true, watch: true, note: true })
    await personPasskey(stack())
    // What the next page's two askers say, in the order they say it: the agent's hold to its relay,
    // Walnut's wrapper to its bridge, and the bridge's answer.
    await stack().addInitScript(({ asked, answered }) => {
      const seen: Array<Record<string, unknown>> = [];
      (window as unknown as Record<string, unknown>).__passkeySeen = seen
      const read = (e: Event): Record<string, any> => { try { return JSON.parse(String((e as CustomEvent).detail)) } catch { return {} } }
      document.addEventListener('walnut-agent-passkey', (e) => { seen.push({ who: 'agent', op: read(e).op }) })
      document.addEventListener(asked, (e) => { seen.push({ who: 'walnut', op: read(e).op }) })
      document.addEventListener(answered, (e) => { const a = read(e).answer; if (a) seen.push({ who: 'walnut-answer', kind: a.kind, why: a.why }) })
    }, { asked: REQUEST_EVENT, answered: ANSWER_EVENT })
    const seen = () => stack().evaluate(() => ((window as unknown as Record<string, unknown>).__passkeySeen ?? []) as Array<Record<string, unknown>>)

    // The agent loads a page of the site that carries its challenge and asks in its first script
    // (`first`), the earliest a page can: only a hold that is there before the page's scripts takes it.
    const before = authLog().length
    const again = await act(page, { action: 'navigate', tab, url: `${site.url()}?auto=1&stack=1&first=1` })
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(500)
    let off: Record<string, any> | undefined
    await expect.poll(async () => {
      off = (await act(page, { action: 'snapshot', tab })).body.hand_off
      return off?.why
    }, { timeout: 20_000 }).toBe('passkey_needs_person')
    expect(off).toMatchObject({ site: RP, next: 'request_sign_in' })
    // Held by the agent's hold: the site heard no sign-in, the page shows no error (Walnut's wrapper,
    // asked in a tab the person is not looking at, would have refused it as not focused), the tab is
    // not brought up, and the person has their card.
    expect(authLog().length).toBe(before)
    await expect(status(stack())).toHaveText('Signed out.')
    expect(await frontOf(tab)).not.toEqual({ active: true, focused: true })
    await expect.poll(async () => (await pending(page)).length, { timeout: 20_000 }).toBe(1)
    expect(await inPage()).toMatchObject({ walnut: true, watch: true })
    // Only the agent's hold has asked so far; Walnut's wrapper has heard nothing, and no Walnut window opened.
    const held = await seen()
    expect(held.filter((e) => e.who === 'agent').length, JSON.stringify(held)).toBeGreaterThan(0)
    expect(held.filter((e) => e.who !== 'agent'), JSON.stringify(held)).toEqual([])
    expect(held.every((e) => e.op === 'get'), JSON.stringify(held)).toBe(true)
    expect(opened).toEqual([])
    expect(walnutWindows()).toEqual([])

    // Their yes: the tab comes up and the request goes on, through Walnut's wrapper. Walnut keeps no
    // passkey for this site, so it leaves the request to the browser's own prompt (the test key
    // stands in for Touch ID), with no window of its own, and the site signs them in.
    await page.getByTestId('approval-approve').first().click()
    await expect(status(stack())).toHaveText(`Signed in as ${userName} with a passkey. The site checked the signature.`, { timeout: 30_000 })
    expect(await frontOf(tab)).toEqual({ active: true, focused: true })
    const after = await seen()
    const walnut = after.findIndex((e) => e.who === 'walnut')
    expect(after.filter((e) => e.who === 'walnut'), JSON.stringify(after)).toEqual([{ who: 'walnut', op: 'get' }])
    expect(after.filter((e) => e.who === 'walnut-answer'), JSON.stringify(after)).toEqual([{ who: 'walnut-answer', kind: 'leave', why: 'none-here' }])
    // The agent's hold asked before Walnut's wrapper did, and not again after it.
    expect(after.slice(0, walnut).every((e) => e.who === 'agent'), JSON.stringify(after)).toBe(true)
    expect(after.slice(walnut).some((e) => e.who === 'agent'), JSON.stringify(after)).toBe(false)
    // Answered once: one sign-in at the site, none refused, no second card, no Walnut window at any time.
    expect(authLog().length).toBe(before + 1)
    expect(await pending(page)).toHaveLength(0)
    // The tab is theirs now: they close it themselves.
    await stack().close()
    await mine.close()
    expect(authLog().length).toBe(before + 1)
    expect(opened).toEqual([])
    expect(walnutWindows()).toEqual([])
  } finally {
    ctx.off('page', onPage)
    await walnutPasskeys(false)
  }
})

test('with Walnut\'s own passkeys on, a tab the person opened themselves has Walnut\'s wrapper and nothing of the agent\'s hold, and their own sign-in there asks nobody', async ({ page }) => {
  test.setTimeout(180_000)
  await unlockPasswords(page)
  await walnutPasskeys(true)
  try {
    // The agent's own tab on this site is watched, and has the tab's note for the early hold.
    expect((await act(page, { action: 'snapshot', tab: agentTab })).status).toBe(200)
    await expect.poll(async () => Number(await tabPage().evaluate((note) => sessionStorage.getItem(note), WATCH_NOTE)), { timeout: 20_000, message: 'the agent\'s tab has its note for the origin' }).toBeGreaterThan(0)
    // The person's own tab on the same site: Walnut's wrapper is there (the setting is theirs), and
    // of the agent's hold nothing: no note, no watch, none of its marks.
    const own = await ctx.newPage()
    await own.goto(site.url())
    const read = () => own.evaluate((note) => {
      const w = window as unknown as Record<symbol, unknown>
      return {
        walnut: w[Symbol.for('walnut.passkeys')] === true,
        hold: [w[Symbol.for('walnut.passkey-watch')], w[Symbol.for('walnut.passkey-live')], w[Symbol.for('walnut.passkey-top')], w[Symbol.for('walnut.passkey-unheard')], w[Symbol.for('walnut.passkey-early')]].map((v) => typeof v),
        note: sessionStorage.getItem(note),
      }
    }, WATCH_NOTE)
    const theirs = { walnut: true, hold: ['undefined', 'undefined', 'undefined', 'undefined', 'undefined'], note: null }
    expect(await read()).toEqual(theirs)
    // And after a reload of that tab, with the agent's tab still on the site.
    await own.reload()
    expect(await read()).toEqual(theirs)
    // Their own sign-in there is Walnut's wrapper's alone, as before this hold existed: Walnut keeps
    // no passkey for the site and leaves it to the browser's prompt. Nobody is asked to take a tab over.
    await own.bringToFront()
    await personPasskey(own)
    const before = authLog().length
    await own.locator('#signin').click()
    await expect(status(own)).toHaveText(`Signed in as ${userName} with a passkey. The site checked the signature.`, { timeout: 30_000 })
    expect(authLog().length).toBe(before + 1)
    expect(await pending(page)).toHaveLength(0)
    expect(walnutWindows()).toEqual([])
    expect(await read()).toEqual(theirs)
    await own.close()
  } finally {
    await walnutPasskeys(false)
  }
})
