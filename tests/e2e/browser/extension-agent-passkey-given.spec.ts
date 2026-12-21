/**
 * A tab goes back to the agent by itself once the person's passkey is given (experiment
 * `passkey_given_hands_back`; src/core/browser-control/sign-in-given.ts), with the real extension
 * in Chromium, a real site that checks passkeys, and Walnut Passwords' own passkey for it.
 *
 * 2026-12-21, real use: in two hand-offs of one task the person gave a passkey Walnut keeps within
 * 8 s of getting the tab and never pressed Done. The first cost 5 minutes until the reminder; the
 * second left the agent waiting for hours.
 *
 * The cases:
 *   1. The agent's page asks for a passkey, the person says yes on Walnut's card, the tab comes up,
 *      Walnut's own passkey window signs them in with the passkey Walnut keeps, and they do nothing
 *      more in the tab: 20 seconds later the tab is the agent's again with no Done, the agent's
 *      waiting call says so in words of its own, and its next step reads the signed-in page.
 *   2. The same, but they click and type in the tab after the passkey: the tab stays theirs, the
 *      agent stays out, and their Done gives it back as before.
 *
 * No Touch ID and no browser prompt anywhere: the passkey is confirmed with the fixture vault's
 * master password in Walnut's own window. Fake data only.
 */
import { expect, test, chromium, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bunRuntime } from '../../helpers/bun-runtime'
import { holdApprovalsLock } from './approvals-lock'
import { startRpSite, type RpSite } from './passkey-rp-site'
import { startProofVideo } from './proof-video'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { holdVaultLock } from './vault-lock'
import { VAULT_MASTER, vaultSession } from './vault-session-helper'

test.describe.configure({ mode: 'serial' })
// The fixture's Passwords vault is unlocked in the extension (the vault lock comes first).
holdVaultLock('shared', 'file')
// The site setting (Allow any site), the experiment's switch and the approval cards are the whole fixture server's.
holdApprovalsLock('file')

const SHOTS = path.join(process.env.WALNUT_TASK_DIR ?? os.tmpdir(), 'shots', 'agent-passkey-given')
const RP = 'given.localhost'
const account = `given-test-${Date.now().toString(36)}`
/** How long the tab is left alone after the passkey (GIVEN_QUIET_MS in src/core/browser-control/sign-in-given.ts; its unit test pins the experiment's words to it). */
const GIVEN_QUIET_MS = 20_000
/** The server looks every 15 s for a tab left alone since its passkey (sign-in-ring.ts): the quiet time, one look, and room. */
const BACK_WITHIN_MS = GIVEN_QUIET_MS + 15_000 + 25_000

let ctx: BrowserContext
let extId = ''
let base = ''
let device = ''
let taskId = ''
let sid = ''
let agentTab = 0
let site: RpSite
/** Puts the experiment's switch back as the fixture server had it. */
let restoreFlags: RestoreServerFlags | undefined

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
    ws.send(JSON.stringify({ type: 'req', id: 'pw-passkey-given-start', method: 'session:start', payload: { taskId: task, message, project: 'Walnut' } }))
    await new Promise<void>((resolve) => {
      ws.onmessage = (ev) => { try { const m = JSON.parse(ev.data as string); if (m.type === 'res' && m.id === 'pw-passkey-given-start') resolve() } catch { /* not ours */ } }
      setTimeout(resolve, 5000)
    })
    ws.close()
  }, { message, task })
}

/** The agent's tab as a Playwright page (its address is the site's, with the mark the agent opened it with). */
const tabPage = (): Page => ctx.pages().filter((p) => p.url().startsWith(site.url()) && p.url().includes('agent=1')).at(-1)!
const status = (p: Page) => p.locator('#status')
const pending = async (page: Page): Promise<Array<{ id: string; what: string }>> => {
  const r = await page.request.get(`${base}/api/v1/approvals?status=pending`)
  const b = await r.json() as { approvals?: Array<{ id: string; what: string }> }
  return (b.approvals ?? []).filter((a) => a.what.includes(`the ${RP} tab to use your passkey`))
}

/** Walnut's own passkey window: the passkey Walnut keeps for the account, confirmed with the master password. */
async function confirmInWalnutWindow(w: Page, title: string): Promise<void> {
  await expect(w.getByTestId('passkey-title')).toHaveText(title, { timeout: 15_000 })
  // An earlier run's passkey for this site may still be in the fixture's vault: this run's account is picked.
  const choice = w.getByTestId('passkey-choice').filter({ hasText: account })
  if (await choice.count()) await choice.first().click()
  await expect(w.getByTestId('passkey-account').or(w.getByTestId('passkey-list')).first()).toContainText(account)
  await w.getByTestId('passkey-password').fill(VAULT_MASTER)
  await w.getByTestId('passkey-confirm').click()
}

/**
 * The agent clicks the site's "Sign in with a passkey" in its tab behind the person's window, the
 * person says yes on Walnut's card, the tab comes up, and Walnut's own window signs them in with
 * the passkey Walnut keeps. The ask's request id.
 */
async function handedOverAndSignedIn(page: Page, say: (walnut: string, tab: string) => Promise<void>): Promise<{ request: string; confirmedAt: number }> {
  const clicked = await act(page, { action: 'click', tab: agentTab, text: 'Sign in with a passkey' })
  expect(clicked.status, JSON.stringify(clicked.body)).toBe(200)
  let off: Record<string, any> | undefined
  await expect.poll(async () => {
    off = (await act(page, { action: 'snapshot', tab: agentTab })).body.hand_off
    return off?.why
  }, { timeout: 20_000 }).toBe('passkey_needs_person')
  const request = off!.request as string
  await expect(status(tabPage())).toHaveText('Signed out.')
  await expect.poll(async () => (await pending(page)).length, { timeout: 20_000 }).toBe(1)
  const approve = page.getByTestId('approval-approve').first()
  await expect(approve).toBeVisible({ timeout: 20_000 })
  await say('Walnut asks you: a page in the agent\'s tab wants your passkey', 'The agent clicked "Sign in with a passkey". The request is held until you have the tab')

  const walnutWindow = ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/passkey.html'), timeout: 30_000 })
  await approve.click()
  const w = await walnutWindow
  await say('You pressed Approve: the tab came up, and Walnut\'s own passkey window opened', 'The tab is yours now. Walnut keeps your passkey for this site')
  // The clock of "left alone" starts no earlier than their confirmation.
  const confirmedAt = Date.now()
  await confirmInWalnutWindow(w, `Sign in to ${RP}`)
  await expect(status(tabPage())).toHaveText(`Signed in as ${account} with a passkey. The site checked the signature.`, { timeout: 30_000 })
  // The agent stays out while they have it.
  expect((await act(page, { action: 'snapshot', tab: agentTab })).body.code).toBe('person_driving')
  return { request, confirmedAt }
}

test.beforeAll(async ({ browser, request }, info) => {
  test.setTimeout(240_000)
  base = String(info.project.use.baseURL ?? 'http://localhost:3457')
  // The experiment keeps its own switch (off by default): held on for this file, and put back after it.
  restoreFlags = await holdServerFlags(request, (await discoverBrowserFixture(Number(new URL(base).port))).walnutHome, { passkey_given_hands_back: true })
  fs.mkdirSync(SHOTS, { recursive: true })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ext-'))
  execFileSync(bunRuntime(), ['scripts/build-extension.mjs', '--out', dir, '--no-zip'], { stdio: 'pipe' })
  site = await startRpSite(RP)
  ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ext-agent-pk-given-')), {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1100, height: 760 },
    args: [`--disable-extensions-except=${path.join(dir, 'chrome')}`, `--load-extension=${path.join(dir, 'chrome')}`, '--host-resolver-rules=MAP *.localhost 127.0.0.1'],
  })
  let worker = ctx.serviceWorkers()[0]
  if (!worker) worker = await ctx.waitForEvent('serviceworker')
  worker.on('console', (m) => { if (m.type() === 'error') console.log(`[background error] ${m.text()}`) })
  extId = new URL(worker.url()).host

  // Connect this browser to Walnut and turn agents on, in the popup (as the person does).
  const api = await browser.newContext()
  const before = new Set(((await (await api.request.get(`${base}/api/v1/browser/status`)).json()).browsers as Array<{ device: string }>).map((b) => b.device))
  const p = await ctx.newPage()
  // The fixture's vault set up (or unlocked) first, as every vault spec does.
  await vaultSession(p, base)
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
  const created = await api.request.post(`${base}/api/tasks`, { data: { title: `Check the order history (${info.project.name})`, source: 'local', project: 'Walnut' } })
  const body = await created.json() as { task?: { id: string }; id?: string }
  taskId = body.task?.id ?? body.id ?? ''
  expect(taskId).not.toBe('')
  await api.close()

  // Passwords unlocked in the extension, as the person does in its popup.
  const un = await ctx.newPage()
  await un.goto(`chrome-extension://${extId}/popup.html`)
  const password = un.getByLabel('Master password')
  const search = un.getByLabel('Search Walnut')
  await expect(password.or(search).first()).toBeVisible({ timeout: 30_000 })
  if (await password.isVisible()) {
    // 2026-12-21, run beside another passkey spec: one press of Unlock did nothing (the popup still
    // showed the filled password 30 s later, no error; why is not known). So the press is Playwright's
    // own click, which waits for the button to stand still, and it is made again until the popup opens.
    await expect(async () => {
      if (await password.isVisible()) {
        await password.fill(VAULT_MASTER)
        await un.getByTestId('popup-unlock').click()
      }
      await expect(search).toBeVisible({ timeout: 20_000 })
    }).toPass({ timeout: 90_000 })
  }
  await un.close()

  // The person made a passkey for the site earlier, in a tab of their own, and Walnut keeps it.
  const own = await ctx.newPage()
  await own.goto(site.url())
  await expect.poll(() => own.evaluate(() => (window as unknown as Record<symbol, unknown>)[Symbol.for('walnut.passkeys')] ?? null), { timeout: 20_000 }).toBe(true)
  await own.locator('#name').fill(account)
  const saving = ctx.waitForEvent('page', { predicate: (x) => x.url().includes('/passkey.html'), timeout: 15_000 })
  await own.locator('#register').click()
  const w = await saving
  await expect(w.getByTestId('passkey-title')).toHaveText(`Save a passkey for ${RP}`, { timeout: 15_000 })
  await w.getByTestId('passkey-password').fill(VAULT_MASTER)
  await w.getByTestId('passkey-confirm').click()
  await expect(own.locator('#status')).toHaveText(`Passkey created for ${account}. The site checked it.`, { timeout: 30_000 })
  await own.close()
})

test.afterAll(async ({ request }) => {
  await restoreFlags?.(request)
  await ctx?.close()
  await site?.close()
})

test('the person gives the passkey Walnut keeps and leaves the tab alone: the tab goes back to the agent by itself, and the agent is told nobody pressed Done', async ({ page }) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await startSession(page, 'hello from the passkey given spec', taskId)
  await expect.poll(async () => {
    const r = await page.request.get(`/api/sessions/task/${taskId}`)
    const s = r.ok() ? ((await r.json()) as { sessions?: Array<{ claudeSessionId: string }> }).sessions ?? [] : []
    sid = s[0]?.claudeSessionId ?? ''
    return sid
  }, { timeout: 60_000 }).not.toBe('')

  // The person is in a window of their own; the agent opens the site in its window behind it.
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  const opened = await act(page, { action: 'open', url: `${site.url()}?agent=1` })
  expect(opened.status, JSON.stringify(opened.body)).toBe(200)
  agentTab = opened.body.tab
  await mine.bringToFront()
  expect(await pending(page)).toHaveLength(0)

  // With PROOF_VIDEO_DIR: Walnut as the person sees it, and the agent's tab, each as a video.
  const proof = await startProofVideo(page)
  const tabProof = await startProofVideo(tabPage())
  // The caption sits clear of what the video is about: Walnut's card (bottom left), the site's status line and the tab's pill (bottom right).
  for (const [p, top] of [[page, 96], [tabPage(), 430]] as const) {
    if (proof.on) await p.evaluate((t) => { const c = document.getElementById('proof-caption'); if (c) { c.style.bottom = 'auto'; c.style.top = `${t}px` } }, top).catch(() => undefined)
  }
  const say = async (walnut: string, tab: string) => { await proof.caption(walnut); await tabProof.caption(tab); await proof.hold(2500) }
  await say('Walnut. A task\'s agent has a sign-in page open in a tab behind your window', 'The agent\'s tab, behind your window')

  const { request, confirmedAt } = await handedOverAndSignedIn(page, say)
  await tabPage().screenshot({ path: path.join(SHOTS, 'signed-in-theirs.png') })
  await say('Your passkey is given and the site signed you in. You do not press Done', 'Signed in. You leave the tab alone: no key, no click, no scroll')

  // Nothing more from the person. The agent waits on the ask; within the minute its call answers.
  let ended: Record<string, any> | undefined
  await expect.poll(async () => {
    const r = await act(page, { action: 'request_sign_in', tab: agentTab, request, wait_ms: 10_000 })
    if (r.status === 200) ended = r.body
    return r.status
  }, { timeout: BACK_WITHIN_MS, intervals: [500], message: 'the tab goes back to the agent by itself' }).toBe(200)
  const took = Date.now() - confirmedAt
  // The tab says why its pill changed (a line in a closed shadow root: kept as a picture).
  await tabPage().screenshot({ path: path.join(SHOTS, 'back-says-why.png') })
  // Never at once: they get their quiet time first.
  expect(took).toBeGreaterThanOrEqual(GIVEN_QUIET_MS)
  expect(ended).toMatchObject({ done: true, signIn: 'done' })
  expect(ended!.note).toMatch(new RegExp(`^Walnut took tab ${agentTab} back for you by itself: the person gave their passkey on ${RP.replace('.', '\\.')} and did nothing in the tab after it\\. They did not press Done`))
  expect(ended!.note).toMatch(/Take a snapshot to see whether the page is past the sign-in\./)

  // The agent's next step reads the signed-in page, with no hand-off and no refusal.
  const after = await act(page, { action: 'text', tab: agentTab })
  expect(after.status, JSON.stringify(after.body)).toBe(200)
  expect(after.body.hand_off).toBeUndefined()
  expect(after.body.text).toContain(`Signed in as ${account}`)
  // No card is left, and none comes.
  expect(await pending(page)).toHaveLength(0)
  await say(`${Math.round(took / 1000)} seconds after your passkey the tab went back to the agent by itself. No Done, no reminder card`, 'The agent has the tab again, signed in')
  await tabPage().screenshot({ path: path.join(SHOTS, 'back-with-agent.png') })
  await page.screenshot({ path: path.join(SHOTS, 'walnut-after.png') })
  await proof.stop('passkey-given-walnut')
  await tabProof.stop('passkey-given-tab')
  await mine.close()
})

test('the person clicks and types in the tab after the passkey: it stays theirs, the agent stays out, and their Done gives it back', async ({ page }) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const mine = await ctx.newPage()
  await mine.goto('about:blank')
  await mine.bringToFront()
  // The agent signs out on the site and asks again.
  expect((await act(page, { action: 'click', tab: agentTab, text: 'Sign out' })).status).toBe(200)
  await expect(status(tabPage())).toHaveText('Signed out.', { timeout: 15_000 })

  const { request } = await handedOverAndSignedIn(page, async () => undefined)
  // They carry on in the tab themselves: a click in the page and a few keys, as a person makes them.
  const t = tabPage()
  await t.bringToFront()
  await press(t, t.locator('#name'))
  await t.keyboard.type(' again')
  const usedAt = Date.now()

  // Past the quiet time and two of the server's looks, the tab is still theirs.
  await expect.poll(async () => {
    const r = await act(page, { action: 'request_sign_in', tab: agentTab, request, wait_ms: 5000 })
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toMatchObject({ code: 'sign_in_waiting', driving: true })
    return Date.now() - usedAt
  }, { timeout: BACK_WITHIN_MS + 30_000, intervals: [1000] }).toBeGreaterThan(GIVEN_QUIET_MS + 2 * 15_000 + 5000)
  expect((await act(page, { action: 'snapshot', tab: agentTab })).body.code).toBe('person_driving')
  await t.screenshot({ path: path.join(SHOTS, 'used-stays-theirs.png') })

  // Their Done (here the Browser view's own request, as the person): the agent's wait ends as their Done.
  const done = await page.request.post(`${base}/api/v1/browser/view/handback`, { data: { task: taskId, tab: agentTab, device } })
  expect(done.ok(), await done.text()).toBe(true)
  const ended = await act(page, { action: 'request_sign_in', tab: agentTab, request, wait_ms: 10_000 })
  expect(ended.body).toMatchObject({ done: true, signIn: 'done' })
  expect(ended.body.note).toMatch(/^The person said they are finished/)
  await mine.close()
})
