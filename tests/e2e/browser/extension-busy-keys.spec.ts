/**
 * Every key of the extension that waits for its own answer is busy, never off (the off key standard;
 * packages/browser-extension/src/busy.ts), by real clicks with the answer held back 3 s:
 *
 *   - its words say what it does ("Filling..."), its accessible name follows its words, `aria-busy` is
 *     set, it is disabled and keeps its rest colours, the progress cursor shows, and its words stay at
 *     4.5:1 or more on the pixels;
 *   - no other key of the page is marked (only the control that started the work);
 *   - a delayed SUCCESS (the real background answers late, or the permission answer comes late) and a
 *     delayed FAILURE (the answer says no) both put the key back as it was, with the failure said.
 *
 * Entries: the popup's Connect and Connect with this code, Unlock, Allow, the key popover's Fill and
 * Unlock, the Passwords list row's Fill (the key and the row), the detail's Fill, the save bar's Save,
 * Update, Unlock, Not now, Never and Undo, the passkey window's main key, the panel's Save, Disconnect.
 * The handlers themselves are enumerated from the source by tests/web/ui-busy-handlers.test.ts.
 *
 * Pictures and numbers for a review: set OFFKEY_OUT=<dir> (and OFFKEY_SCHEME=light|dark). Fake data only.
 */
import { expect, test, chromium, type BrowserContext, type Frame, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { bunRuntime } from '../../helpers/bun-runtime'
import { openPanel, openView, passwordsView, askView, tasksView, startPanelLab, sw, type PanelLab } from './extension-panel-harness'
import { ensureVaultSetUp, vaultSession, VAULT_MASTER } from './vault-session-helper'
import { holdVaultLock } from './vault-lock'
import { pixelContrast } from './pixel-contrast'
import { startRpSite, type RpSite } from './passkey-rp-site'
import { clickThatCloses } from './closing-click'
import { reservePort } from './fixture-port'

// One lab, one vault and one shop for every test (beforeAll): serial, holding the vault lock for the file.
test.describe.configure({ mode: 'serial' })
holdVaultLock('shared', 'file')

const SCHEME = (process.env.OFFKEY_SCHEME ?? 'light') as 'light' | 'dark'
const OUT = process.env.OFFKEY_OUT ?? ''
const stamp = Date.now().toString(36)
if (OUT) fs.mkdirSync(OUT, { recursive: true })
const note = (line: string) => { if (OUT) fs.appendFileSync(path.join(OUT, `busy-${SCHEME}.txt`), `${line}\n`) }

type Mode = 'pass' | 'fail' | 'ok'
/**
 * In every page and frame of the browser: while `window.__zzBusy` is set, the background's answers are held, and
 * they come once it is cleared: by the test, never by a clock (an answer 3 s late came before the checks of the wait
 * were through on a busy machine).
 * `pass` is the real answer, `fail` says no, `ok` says yes (for a key whose real yes needs a server to pair with).
 * A permission request (Allow) gets the same: its answer is yes, or no.
 */
const HOLD_SCRIPT = () => {
  try {
    const rt = (globalThis as any).chrome?.runtime
    const cfg = () => (window as any).__zzBusy as { mode: 'pass' | 'fail' | 'ok'; only?: string[]; letGo: Array<() => void> } | undefined
    if (rt?.sendMessage) {
      const orig = rt.sendMessage.bind(rt)
      rt.sendMessage = (...a: any[]) => {
        const c = cfg()
        const type = a[0]?.type as string | undefined
        if (!c || (c.only && !c.only.includes(type ?? ''))) return orig(...a)
        if (c.mode === 'fail') return new Promise((res) => c.letGo.push(() => res({ ok: false, error: 'Walnut did not answer this time.', code: 'zz_failed' })))
        if (c.mode === 'ok') return new Promise((res) => c.letGo.push(() => res({ ok: true })))
        return new Promise((res, rej) => c.letGo.push(() => orig(...a).then(res, rej)))
      }
    }
    const perm = (globalThis as any).chrome?.permissions
    if (perm?.request) {
      const orig = perm.request.bind(perm)
      perm.request = (...a: any[]) => {
        const c = cfg()
        if (!c) return orig(...a)
        return new Promise((res) => c.letGo.push(() => res(c.mode !== 'fail')))
      }
    }
  } catch { /* a page without the extension API */ }
}

/** Holds the answers, or (null) lets go of those held: after this call's own answer, for one of them may close its page. */
const hold = (target: Page | Frame) => (c: { mode: Mode; only?: string[] } | null) => target.evaluate((v) => {
  const held = ((window as any).__zzBusy?.letGo ?? []) as Array<() => void>;
  (window as any).__zzBusy = v ? { ...v, letGo: held } : undefined
  if (!v) setTimeout(() => { for (const f of held) f() }, 0)
}, c)

interface Look { color: string; bg: string; cursor: string; opacity: string }
const lookOf = (k: Locator): Promise<Look> => k.evaluate((el) => { const cs = getComputedStyle(el); return { color: cs.color, bg: cs.backgroundColor, cursor: cs.cursor, opacity: cs.opacity } })
const settle = (k: Locator) => k.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))))

async function shoot(page: Page, key: Locator, name: string, state: string, pad = 14, keepPointer = false) {
  if (!keepPointer) await page.mouse.move(2, 2)
  await settle(key)
  await page.waitForTimeout(80)
  const c = await pixelContrast(key)
  note(`${name} ${state} ${SCHEME}: ${c.ratio.toFixed(2)}:1 words ${c.words} on ${c.fill}`)
  if (OUT) {
    const box = (await key.boundingBox())!
    const vp = page.viewportSize()
    const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad }
    if (vp) { clip.width = Math.min(clip.width, vp.width - clip.x); clip.height = Math.min(clip.height, vp.height - clip.y) }
    await page.screenshot({ path: path.join(OUT, `${name}-${state}-${SCHEME}-after.png`), clip })
  }
  return c
}

interface Run {
  /** Picture and number name. */
  name: string
  /** The page whose pixels are measured. */
  page: Page
  key: Locator
  rest: RegExp
  busy: RegExp
  /** The accessible name while busy, when the key has a name of its own (an aria-label). */
  busyName?: RegExp
  /** The frame or page that owns the key, where the held answer is set. */
  owner: Page | Frame
  mode: Mode
  only?: string[]
  click: () => Promise<void>
  /** Where the failure is said once the key is back (fail), or what shows the work was done (pass and ok). */
  after?: () => Promise<void>
  /** The key is gone when the work succeeds (the view redraws or the window closes). */
  leaves?: boolean
  pad?: number
  /** A key that shows only while the pointer is on its row. */
  keepPointer?: boolean
  /** A quiet key (its words rest below 4.5:1 in the extension's older look): busy must read as it rests, never worse. */
  quiet?: boolean
}

async function exercise(o: Run): Promise<void> {
  const { key } = o
  await expect(key).toHaveText(o.rest)
  await expect(key).not.toHaveAttribute('aria-busy', 'true')
  const restName = await key.evaluate((el) => el.getAttribute('aria-label'))
  if (o.keepPointer) await key.hover()
  const restLook = await lookOf(key)
  const rest = await shoot(o.page, key, o.name, 'rest', o.pad, o.keepPointer)
  await hold(o.owner)({ mode: o.mode, only: o.only })
  await o.click()
  await expect(key).toHaveAttribute('aria-busy', 'true', { timeout: 5000 })
  await expect(key).toHaveText(o.busy)
  await expect(key).toBeDisabled()
  await settle(key)
  // Words, name and state say the same thing, and only this key says it.
  const name = await key.evaluate((el) => el.getAttribute('aria-label') ?? el.textContent)
  if (restName !== null) expect(name, `${o.name}: the name follows the words`).toMatch(o.busyName ?? o.busy)
  expect(await key.evaluate((el) => el.ownerDocument.querySelectorAll('[aria-busy="true"]').length), `${o.name}: only this key is busy`).toBe(1)
  const busyLook = await lookOf(key)
  expect(busyLook.color, `${o.name}: busy keeps its words colour`).toBe(restLook.color)
  expect(busyLook.bg, `${o.name}: busy keeps its fill`).toBe(restLook.bg)
  expect(busyLook.opacity, `${o.name}: never faded`).toBe('1')
  expect(busyLook.cursor, `${o.name}: the progress cursor`).toBe('progress')
  // The pointer leaves for the busy picture: a key that waits stays shown without it.
  const busy = await shoot(o.page, key, o.name, 'busy', o.pad, false)
  if (o.quiet) expect(busy.ratio, `${o.name}: busy reads as it rests`).toBeCloseTo(rest.ratio, 1)
  else {
    expect(busy.ratio, `${o.name}: busy words`).toBeGreaterThanOrEqual(4.5)
    expect(rest.ratio, `${o.name}: rest words`).toBeGreaterThanOrEqual(4.5)
  }
  note(`${o.name} (${o.mode}): busy words "${await key.textContent()}", name "${name}", aria-busy true, colours as at rest`)
  await hold(o.owner)(null)
  if (!o.leaves || o.mode === 'fail') {
    await expect(key).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 })
    await expect(key).toHaveText(o.rest)
    await expect(key).toBeEnabled()
    if (restName !== null) expect(await key.getAttribute('aria-label')).toBe(restName)
    note(`${o.name} (${o.mode}): back to "${await key.textContent()}" when the answer came`)
  }
  await o.after?.()
}

let lab: PanelLab
let rp: RpSite
let shop: http.Server
let shopPort = 0
let itemId = ''
const loginTitle = `Docs ${stamp}`
const shopUrl = (p: string) => `http://shop.example.test:${shopPort}${p}`

async function lockExtension() {
  await sw(lab).evaluate(async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.open('walnut', 1)
      req.onsuccess = () => { const tx = req.result.transaction('kv', 'readwrite'); tx.objectStore('kv').delete('vaultSession'); tx.oncomplete = () => { req.result.close(); resolve() }; tx.onerror = () => resolve() }
      req.onerror = () => resolve()
    })
    await chrome.storage.session.remove('vaultSession').catch(() => undefined)
  })
}

async function unlockInPopup() {
  const p = await lab.ctx.newPage()
  await p.goto(`chrome-extension://${lab.extId}/popup.html`)
  const pw = p.getByLabel('Master password')
  const list = p.getByLabel('Search Walnut')
  await expect(pw.or(list)).toBeVisible({ timeout: 30_000 })
  if (await pw.isVisible()) {
    await pw.fill(VAULT_MASTER)
    await p.getByTestId('popup-unlock').click()
    await expect(list).toBeVisible({ timeout: 60_000 })
  }
  await p.close()
}

async function apiItems(): Promise<Array<{ id: string; title: string; username?: string }>> {
  const s = await vaultSession(lab.doc, lab.base, { password: VAULT_MASTER })
  const r = await lab.doc.request.get(`${lab.base}/api/v1/vault/items`, { headers: { 'x-walnut-vault-session': s } })
  return (await r.json()).items
}

async function deleteItems(match: (t: string) => boolean) {
  const s = await vaultSession(lab.doc, lab.base, { password: VAULT_MASTER })
  for (const i of await apiItems()) if (match(i.title)) await lab.doc.request.delete(`${lab.base}/api/v1/vault/items/${i.id}`, { headers: { 'x-walnut-vault-session': s } }).catch(() => undefined)
}

test.beforeAll(async ({}, info) => {
  test.setTimeout(300_000)
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ext-busy-'))
  execFileSync(bunRuntime(), ['scripts/build-extension.mjs', '--out', extDir, '--no-zip'], { stdio: 'pipe' })
  process.env.PW_EXTENSION_DIR = extDir
  lab = await startPanelLab(String(info.project.use.baseURL ?? 'http://localhost:3457'), 'busy-keys')
  await lab.ctx.addInitScript(HOLD_SCRIPT)
  await ensureVaultSetUp(lab.doc.request, lab.base, { password: VAULT_MASTER })
  const s = await vaultSession(lab.doc, lab.base, { password: VAULT_MASTER })
  const r = await lab.doc.request.post(`${lab.base}/api/v1/vault/items`, {
    headers: { 'x-walnut-vault-session': s },
    data: { item: { type: 'login', title: loginTitle, username: 'reader@example.test', password: `fake-${stamp}`, urls: [lab.site('docs.example.test', '')] } },
  })
  expect(r.ok(), await r.text()).toBe(true)
  itemId = (await r.json()).item.id
  // A shop whose sign-in the save bar offers to keep; its username is the one the Update bar finds saved.
  const known = await lab.doc.request.post(`${lab.base}/api/v1/vault/items`, {
    headers: { 'x-walnut-vault-session': s },
    data: { item: { type: 'login', title: `Shop ${stamp}`, username: `known-${stamp}`, password: `old-${stamp}`, urls: [shopUrl('/')] } },
  })
  expect(known.ok(), await known.text()).toBe(true)
  rp = await startRpSite('shop.localhost')
  shop = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html><head><title>Sign in to Shop ${stamp}</title></head><body><form method="post" action="/welcome">
      <input name="email" id="user" autocomplete="username"><input name="password" type="password" id="pass" autocomplete="current-password">
      <button type="submit" id="go">Sign in</button></form></body></html>`)
  })
  shopPort = await reservePort()
  await new Promise<void>((r2) => shop.listen(shopPort, '127.0.0.1', () => r2()))
})

test.afterAll(async () => {
  if (lab) await deleteItems((t) => t === loginTitle || t.startsWith(`Shop ${stamp}`) || t.includes(stamp)).catch(() => undefined)
  await lab?.close()
  await rp?.close()
  shop?.close()
})

for (const mode of ['pass', 'fail'] as const) {
  test(`popup, not connected yet: Connect with this code and Connect (${mode})`, async () => {
    test.setTimeout(180_000)
    const ctx2: BrowserContext = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ext-busy-profile-')), {
      channel: 'chromium', headless: true, viewport: { width: 380, height: 640 },
      args: [`--disable-extensions-except=${path.join(process.env.PW_EXTENSION_DIR!, 'chrome')}`, `--load-extension=${path.join(process.env.PW_EXTENSION_DIR!, 'chrome')}`],
    })
    try {
      await ctx2.addInitScript(HOLD_SCRIPT)
      let worker = ctx2.serviceWorkers()[0]
      if (!worker) worker = await ctx2.waitForEvent('serviceworker')
      const id = new URL(worker.url()).host
      const p = await ctx2.newPage()
      p.setDefaultTimeout(15_000)
      await p.emulateMedia({ colorScheme: SCHEME })
      await p.goto(`chrome-extension://${id}/popup.html`)
      await p.locator('#server').fill('http://127.0.0.1:9')
      await p.locator('details summary').click()
      await p.locator('#code').fill('ABCD-EFGH')
      // By structure, not by role: after a yes the view is drawn again with its details folded, and a folded key has no role.
      const code = p.locator('details button.btn')
      // Pass: the pairing is answered late (a yes, as a server that knew the code would say); fail: it says no.
      await exercise({ name: 'popup-connect-code', page: p, owner: p, key: code, rest: /^Connect with this code$/, busy: /^Connecting…$/, mode: mode === 'pass' ? 'ok' : 'fail', only: ['pair-code'], click: () => code.click(), after: mode === 'fail' ? async () => { await expect(p.getByRole('alert').or(p.locator('.err')).filter({ hasText: /\S/ }).first()).toBeVisible() } : undefined })
      const connect = p.getByTestId('popup-connect')
      // Connect opens Walnut's own page and the popup closes itself: busy shows, then (pass) the popup is gone.
      await exercise({ name: 'popup-connect', page: p, owner: p, key: connect, rest: /^Connect$/, busy: /^Connecting…$/, mode: mode === 'pass' ? 'pass' : 'fail', only: ['start-connect'], click: () => connect.click(), leaves: true })
    } finally { await ctx2.close() }
  })
}

for (const mode of ['pass', 'fail'] as const) {
  test(`popup Unlock and the grant page's Allow (${mode})`, async () => {
    test.setTimeout(180_000)
    await lockExtension()
    const p = await lab.ctx.newPage()
    p.setDefaultTimeout(20_000)
    await p.setViewportSize({ width: 380, height: 640 })
    await p.emulateMedia({ colorScheme: SCHEME })
    await p.goto(`chrome-extension://${lab.extId}/popup.html`)
    await p.getByLabel('Master password').fill(VAULT_MASTER)
    const go = p.getByTestId('popup-unlock')
    await exercise({ name: 'popup-unlock', page: p, owner: p, key: go, rest: /^Unlock$/, busy: /^(Unlocking|Checking)…$/, mode, only: ['unlock'], click: () => go.click(), leaves: true,
      after: mode === 'fail' ? async () => { await expect(p.getByRole('alert').or(p.locator('.err')).filter({ hasText: /\S/ }).first()).toBeVisible() } : undefined })
    if (mode === 'fail') {
      // A real unlock follows, so the next tests run unlocked.
      await go.click()
    }
    await expect(p.getByLabel('Search Walnut')).toBeVisible({ timeout: 60_000 })
    await p.close()
    const g = await lab.ctx.newPage()
    g.setDefaultTimeout(20_000)
    await g.setViewportSize({ width: 700, height: 500 })
    await g.emulateMedia({ colorScheme: SCHEME })
    await g.goto(`chrome-extension://${lab.extId}/grant.html`)
    const allow = g.getByTestId('grant-allow')
    await exercise({ name: 'grant-allow', page: g, owner: g, key: allow, rest: /^Allow$/, busy: /^Allowing…$/, mode, click: () => allow.click(), leaves: mode === 'pass' })
    await g.close()
  })
}

for (const mode of ['pass', 'fail'] as const) {
  test(`the key popover's Fill, the Passwords row (key and row) and the detail's Fill (${mode})`, async () => {
    test.setTimeout(240_000)
    await unlockInPopup()
    await lab.doc.goto(lab.site('docs.example.test', '/login'))
    const { panel } = await openPanel(lab, 'ask')
    panel.setDefaultTimeout(20_000)
    await panel.setViewportSize({ width: 400, height: 760 })
    await panel.emulateMedia({ colorScheme: SCHEME })
    const v = askView(panel)
    await v.getByTestId('ext-ask-key').click()
    const pop = panel.getByTestId('key-pop')
    await expect(pop).toHaveAttribute('data-shows', 'unlocked', { timeout: 30_000 })
    const fill = pop.getByTestId('key-pop-row').filter({ hasText: loginTitle }).getByTestId('key-pop-fill')
    const filled = async () => { await expect.poll(() => lab.doc.locator('#pass').inputValue(), { timeout: 20_000 }).toBe(`fake-${stamp}`); await lab.doc.reload() }
    const failed = async () => { await expect(pop.getByText('Walnut did not answer this time.')).toBeVisible() }
    await exercise({ name: 'keypop-fill', page: panel, owner: panel, key: fill, rest: /^Fill$/, busy: /^Filling…$/, busyName: /^Filling .*…$/, mode, only: ['fill-tab'], click: () => fill.click(), leaves: true, after: mode === 'pass' ? filled : failed })
    if (mode === 'fail') await panel.keyboard.press('Escape')
    // The Passwords list: the row's own Fill key, then a press on the row itself, then the detail's Fill.
    await openView(panel, 'passwords')
    const pv = passwordsView(panel)
    const row = pv.getByTestId('popup-item').filter({ hasText: loginTitle })
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.hover()
    const pill = row.getByTestId('popup-fill')
    const pwFrame = await passwordsFrame(panel)
    await exercise({ name: 'popup-fill', page: panel, owner: pwFrame, key: pill, rest: /^Fill$/, busy: /^Filling…$/, mode, only: ['fill-tab'], click: () => pill.click(), leaves: false, keepPointer: true, after: mode === 'pass' ? filled : undefined })
    // The row itself: the row's Fill key is the one that shows the wait.
    await row.hover()
    await hold(pwFrame)({ mode, only: ['fill-tab'] })
    await row.locator('.row-title').click()
    await expect(pill).toHaveAttribute('aria-busy', 'true')
    await expect(pill).toHaveText('Filling…')
    expect(await pv.locator('[aria-busy="true"]').count()).toBe(1)
    // The wait is still said when the pointer leaves the row and focus moves away: a key that waits stays shown.
    await panel.mouse.move(2, 2)
    await pwFrame.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await expect(row.locator(':focus-within')).toHaveCount(0)
    await expect(row.locator('.fill-pill')).toBeVisible()
    await expect(pill).toHaveText('Filling…')
    await expect(pill).toHaveAttribute('aria-busy', 'true')
    note(`popup-fill row press (${mode}): pointer left and focus moved, the busy key stays shown`)
    await hold(pwFrame)(null)
    await expect(pill).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 })
    await expect(pill).toHaveText('Fill')
    if (mode === 'pass') await filled()
    note(`popup-fill row press (${mode}): the row's Fill key said Filling…, aria-busy, and was back at Fill`)
    // The detail's Fill.
    await row.getByTestId('popup-open-item').click()
    const dfill = pv.getByTestId('detail-fill')
    await expect(dfill).toBeVisible()
    await exercise({ name: 'detail-fill', page: panel, owner: pwFrame, key: dfill, rest: /^Fill$/, busy: /^Filling…$/, busyName: /^Filling .*…$/, mode, only: ['fill-tab'], click: () => dfill.click(), after: mode === 'pass' ? filled : undefined })
    await panel.close()
  })
}

/** The frame of the Passwords view. */
async function passwordsFrame(panel: Page): Promise<Frame> {
  const frame = await (await panel.locator('iframe.panel-frame-passwords').elementHandle())!.contentFrame()
  return frame!
}

for (const mode of ['pass', 'fail'] as const) {
  test(`the key popover's Unlock (${mode})`, async () => {
    test.setTimeout(180_000)
    await lockExtension()
    const { panel } = await openPanel(lab, 'ask')
    panel.setDefaultTimeout(20_000)
    await panel.setViewportSize({ width: 400, height: 760 })
    await panel.emulateMedia({ colorScheme: SCHEME })
    await askView(panel).getByTestId('ext-ask-key').click()
    const pop = panel.getByTestId('key-pop')
    await expect(pop).toHaveAttribute('data-shows', 'locked', { timeout: 30_000 })
    await pop.locator('#key-pw').fill(VAULT_MASTER)
    const go = pop.getByTestId('key-pop-unlock-row').getByRole('button', { name: /^Unlock$|^Unlocking…$|^Checking…$/ })
    await exercise({ name: 'keypop-unlock', page: panel, owner: panel, key: go, rest: /^Unlock$/, busy: /^(Unlocking|Checking)…$/, mode, only: ['unlock'], click: () => go.click(), leaves: true })
    // The unlock goes on in the service worker once its answer is let go: over before the panel closes, or it unlocks again what the next test locked.
    if (mode === 'pass') await expect(pop).toHaveAttribute('data-shows', 'unlocked', { timeout: 60_000 })
    await panel.close()
    if (mode === 'fail') await unlockInPopup()
  })
}

/** A sign-in on the shop page: the save bar's frame, once it is up and its buttons act. */
async function signInOnShop(user: string, pass: string): Promise<{ page: Page; bar: Frame }> {
  const page = await lab.ctx.newPage()
  await page.emulateMedia({ colorScheme: SCHEME })
  await page.goto(shopUrl('/login'))
  await page.locator('#user').fill(user)
  await page.locator('#pass').fill(pass)
  await page.locator('#go').click()
  let bar: Frame | undefined
  await expect.poll(() => { bar = page.frames().find((f) => f.url().includes('/savebar.html') && !f.isDetached()); return !!bar }, { timeout: 20_000, message: `no save bar after signing in as ${user}` }).toBe(true)
  await page.waitForTimeout(900)
  return { page, bar: bar! }
}

for (const mode of ['pass', 'fail'] as const) {
  test(`the save bar: Save, Update, Not now, Never and Undo (${mode})`, async () => {
    test.setTimeout(300_000)
    await unlockInPopup()
    // Save: a username the vault does not know yet.
    let s = await signInOnShop(`new-${stamp}-${mode}`, `pw-${stamp}`)
    const save = s.bar.getByTestId('savebar-save')
    await exercise({ name: 'savebar-save', page: s.page, owner: s.bar, key: save, rest: /^Save$/, busy: /^Saving…$/, mode, only: ['savebar-action'], click: () => save.click(), leaves: mode === 'pass' })
    if (mode === 'pass') await expect(s.bar.getByText(/Saved to Walnut/)).toBeVisible({ timeout: 15_000 })
    await s.page.close()
    // Update: the saved username with another password.
    s = await signInOnShop(`known-${stamp}`, `newer-${stamp}-${mode}`)
    const update = s.bar.getByTestId('savebar-update')
    await exercise({ name: 'savebar-update', page: s.page, owner: s.bar, key: update, rest: /^Update$/, busy: /^Updating…$/, mode, only: ['savebar-action'], click: () => update.click(), leaves: mode === 'pass' })
    await s.page.close()
    // Never for this site, then its Undo.
    s = await signInOnShop(`never-${stamp}-${mode}`, `pw-${stamp}`)
    const never = s.bar.getByRole('button', { name: /^Never for this site$|^Turning off for this site…$/ })
    await exercise({ name: 'savebar-never', page: s.page, owner: s.bar, key: never, rest: /^Never for this site$/, busy: /^Turning off for this site…$/, mode, only: ['savebar-action'], click: () => never.click(), leaves: mode === 'pass', pad: 20, quiet: true })
    if (mode === 'pass') {
      // The bar's own closing timer is stretched, so the Undo stays up while it is pressed.
      await s.bar.evaluate(() => { const st = window.setTimeout.bind(window); (window as any).setTimeout = (f: TimerHandler, ms?: number, ...a: unknown[]) => st(f, (ms ?? 0) >= 5000 ? 10 * 60_000 : ms, ...a) }).catch(() => undefined)
      const undo = s.bar.getByTestId('savebar-undo')
      await expect(undo).toBeVisible({ timeout: 10_000 })
      for (const m of ['pass', 'fail'] as const) {
        if (m === 'fail') {
          // The failed Undo keeps its key: ask again for a bar that offers it.
          await s.page.close()
          await sw(lab).evaluate(() => chrome.storage.local.remove('neverSave'))
          s = await signInOnShop(`never2-${stamp}`, `pw-${stamp}`)
          await s.bar.getByRole('button', { name: /^Never for this site$/ }).click()
          await s.bar.evaluate(() => { const st = window.setTimeout.bind(window); (window as any).setTimeout = (f: TimerHandler, ms?: number, ...a: unknown[]) => st(f, (ms ?? 0) >= 5000 ? 10 * 60_000 : ms, ...a) }).catch(() => undefined)
        }
        const u = s.bar.getByTestId('savebar-undo')
        await expect(u).toBeVisible({ timeout: 10_000 })
        await exercise({ name: 'savebar-undo', page: s.page, owner: s.bar, key: u, rest: /^Undo$/, busy: /^Undoing…$/, mode: m, only: ['savebar-action'], click: () => u.click(), leaves: m === 'pass' })
      }
    }
    await sw(lab).evaluate(() => chrome.storage.local.remove('neverSave'))
    await s.page.close()
    // Not now.
    s = await signInOnShop(`later-${stamp}-${mode}`, `pw-${stamp}`)
    const later = s.bar.getByRole('button', { name: /^Not now$|^Closing…$/ })
    await exercise({ name: 'savebar-later', page: s.page, owner: s.bar, key: later, rest: /^Not now$/, busy: /^Closing…$/, mode, only: ['savebar-action'], click: () => later.click(), leaves: mode === 'pass', quiet: true })
    await s.page.close()
  })
}

test('the save bar: the save target stays fixed while a request is out, and the key says the right action after a failure', async () => {
  test.setTimeout(240_000)
  await unlockInPopup()
  // A saved login of this site: the bar offers to update it, and the target choice lists it and "A new login".
  const { page, bar } = await signInOnShop(`known-${stamp}`, `latest-${stamp}`)
  const target = bar.getByTestId('savebar-target')
  const update = bar.getByTestId('savebar-update')
  await expect(update).toHaveText('Update')
  await hold(bar)({ mode: 'fail', only: ['savebar-action'] })
  await update.click()
  await expect(update).toHaveAttribute('aria-busy', 'true', { timeout: 5000 })
  await expect(update).toHaveText('Updating…')
  // Nothing can change the request's target meanwhile, so the key's words stay those of the request.
  await expect(target).toBeDisabled()
  await expect(target).toHaveValue(/.+/)
  await expect(target.selectOption('__new__', { timeout: 800 })).rejects.toThrow()
  await expect(update).toHaveText('Updating…')
  await hold(bar)(null)
  await expect(update).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 })
  // The failure leaves the key with the action of the target as it stands now.
  await expect(bar.getByText('Walnut did not answer this time.')).toBeVisible()
  await expect(target).toBeEnabled()
  await expect(bar.getByTestId('savebar-update')).toHaveText('Update')
  await target.selectOption('__new__')
  await expect(bar.getByTestId('savebar-save')).toHaveText('Save')
  await target.selectOption({ index: 0 })
  await expect(bar.getByTestId('savebar-update')).toHaveText('Update')
  note('savebar target: disabled during the wait, enabled after the failure, the key says Update / Save for the current target')
  await page.close()
})

test('the save bar: Unlock, when the vault is locked as the login is sent (pass and fail)', async () => {
  test.setTimeout(240_000)
  for (const mode of ['pass', 'fail'] as const) {
    await lockExtension()
    const { page, bar } = await signInOnShop(`locked-${stamp}-${mode}`, `pw-${stamp}`)
    const unlock = bar.getByRole('button', { name: /^Unlock$|^Unlocking…$/ })
    await exercise({ name: 'savebar-unlock', page, owner: bar, key: unlock, rest: /^Unlock$/, busy: /^Unlocking…$/, mode, only: ['savebar-action'], click: () => unlock.click() })
    for (const extra of lab.ctx.pages()) if (extra !== lab.doc && !extra.isClosed() && extra !== page) await extra.close().catch(() => undefined)
    await page.close()
  }
  await unlockInPopup()
})

for (const mode of ['pass', 'fail'] as const) {
  test(`the passkey window's main key (${mode})`, async () => {
    test.setTimeout(180_000)
    await unlockInPopup()
    const page = await lab.ctx.newPage()
    await page.goto(rp.url())
    await page.locator('#name').fill(`busy-${stamp}-${mode}`)
    const opened = lab.ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/passkey.html'), timeout: 20_000 })
    await page.locator('#register').click()
    const w = await opened
    w.setDefaultTimeout(20_000)
    await w.setViewportSize({ width: 420, height: 560 })
    await w.emulateMedia({ colorScheme: SCHEME })
    await expect(w.getByTestId('passkey-title')).toBeVisible({ timeout: 15_000 })
    await w.getByTestId('passkey-password').fill(mode === 'pass' ? VAULT_MASTER : 'not the master password')
    const main = w.getByTestId('passkey-confirm')
    // Pass: the right password, answered late (the window then closes); fail: a wrong one, the key is back with the error.
    await exercise({ name: 'passkey-main', page: w, owner: w, key: main, rest: /^Save passkey$/, busy: /^Checking…$/, mode: 'pass', only: ['passkey-begin', 'passkey-approve'], click: () => main.click(), leaves: mode === 'pass',
      after: mode === 'fail' ? async () => { await expect(w.getByTestId('passkey-error')).toBeVisible({ timeout: 15_000 }); await clickThatCloses(w, 'passkey-cancel') } : async () => { await expect(w.getByTestId('passkey-done')).toBeVisible({ timeout: 20_000 }) } })
    await page.close()
  })
}

for (const mode of ['pass', 'fail'] as const) {
  test(`the panel's Save this page as a task (${mode})`, async () => {
    test.setTimeout(180_000)
    await lab.doc.goto(lab.site('docs.example.test', '/notes'))
    const { panel } = await openPanel(lab, 'tasks')
    panel.setDefaultTimeout(20_000)
    await panel.setViewportSize({ width: 400, height: 760 })
    await panel.emulateMedia({ colorScheme: SCHEME })
    const t = tasksView(panel)
    const save = t.getByTestId('ext-tasks-save-page')
    await expect(save).toBeEnabled({ timeout: 30_000 })
    let made = ''
    let release = false
    await lab.ctx.route('**/api/tasks', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await new Promise<void>((res) => { const t0 = setInterval(() => { if (release) { clearInterval(t0); res() } }, 100) })
      if (mode === 'fail') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Walnut did not answer this time.' }) })
      const resp = await route.fetch()
      try { made = (await resp.json()).task?.id ?? '' } catch { /* not a task answer */ }
      await route.fulfill({ response: resp })
    })
    await settle(save)
    const restLook = await lookOf(save)
    const rest = await shoot(panel, save, 'panel-save', 'rest')
    await save.click()
    await expect(save).toHaveAttribute('aria-busy', 'true', { timeout: 10_000 })
    await expect(save).toHaveText('Saving…')
    await settle(save)
    const busyLook = await lookOf(save)
    expect(busyLook.color).toBe(restLook.color)
    expect(busyLook.bg).toBe(restLook.bg)
    expect(busyLook.opacity).toBe('1')
    const busy = await shoot(panel, save, 'panel-save', 'busy')
    expect(busy.ratio).toBeGreaterThanOrEqual(4.5)
    expect(rest.ratio).toBeGreaterThanOrEqual(4.5)
    note(`panel-save (${mode}): busy words "Saving…", aria-busy true, colours as at rest`)
    release = true
    if (mode === 'pass') await expect(save).toHaveText('Saved as a task', { timeout: 20_000 })
    else { await expect(save).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 }); await expect(save).not.toHaveText('Saving…') }
    await lab.ctx.unroute('**/api/tasks')
    if (made) await lab.doc.request.delete(`${lab.base}/api/tasks/${made}`).catch(() => undefined)
    await panel.close()
  })
}

test('popup Disconnect confirm (last: it disconnects this browser)', async () => {
  test.setTimeout(180_000)
  await unlockInPopup()
  const p = await lab.ctx.newPage()
  p.setDefaultTimeout(20_000)
  await p.setViewportSize({ width: 380, height: 640 })
  await p.emulateMedia({ colorScheme: SCHEME })
  await p.goto(`chrome-extension://${lab.extId}/popup.html`)
  await p.getByRole('button', { name: 'Settings' }).click()
  await p.getByTestId('popup-disconnect').scrollIntoViewIfNeeded()
  await p.getByTestId('popup-disconnect').click()
  const yes = p.getByTestId('popup-disconnect-confirm')
  await exercise({ name: 'popup-disconnect-yes', page: p, owner: p, key: yes, rest: /^Disconnect$/, busy: /^Disconnecting…$/, mode: 'pass', only: ['disconnect'], click: () => yes.click(), leaves: true, after: async () => { await expect(p.getByTestId('popup-connect')).toBeVisible({ timeout: 20_000 }) } })
  await p.close()
})
