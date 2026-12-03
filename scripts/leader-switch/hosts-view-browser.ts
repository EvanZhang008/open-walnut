/**
 * Settings > Remote Hosts on the leader, in a person's browser (hosts-view-rehearsal.ts; docs/reference/leader-switch-hosts.md):
 * the first load is the leader's address, everything after it a real click. At the Mac app's window size (1512 x 920)
 * it reads the Hosts line, the two tags and the standby row's line, opens the standby row's menu, picks "Move main Walnut
 * here...", watches the readiness check finish with the verdict the world gives (ready: "Switch to <host>..." offered,
 * never pressed here), checks again, and closes it with Escape. Then a phone (390 x 844, a caller off this machine) reads the same page with no move offered.
 *
 * The rehearsal's servers run with --dev (machine-server.ts), which serves no web app: the browser takes the built app
 * (dist/web/static: `cd web && bun x vite build`) from disk for the page and its files, and every other request (/api, the
 * event socket) goes to the leader as it would from its own address.
 *
 * Each engine LEADER_HOSTS_BROWSER_ENGINES names (chromium, webkit; default chromium) walks it: the Mac app is a
 * WKWebView. Screenshots and the recordings go to `<out>/<label>/<engine>/`; the MP4 paths are returned.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { chromium, webkit, type Browser, type BrowserContext, type BrowserType, type Page } from '@playwright/test'
import type { Checks } from './rehearsal.js'

export interface HostsBrowserWalk {
  c: Checks
  url: string
  out: string
  label: string
  /** The standby's row (its key in the leader's `hosts`). */
  otherHost: string
  expect: 'ready' | 'one-way' | 'refused'
  log(s: string): void
}

export const STATIC = path.resolve(import.meta.dirname, '../../dist/web/static')
export const DESKTOP = { width: 1512, height: 920 }
export const PHONE = { width: 390, height: 844 }

async function dismissFirstRun(p: Page): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const dlg = p.getByTestId('first-run-dialog')
    if (!(await dlg.isVisible().catch(() => false))) { await p.waitForTimeout(800); if (!(await dlg.isVisible().catch(() => false))) return }
    const key = dlg.getByRole('button', { name: /^(Not now|Skip|Close|Later|Skip for now|Skip setup|Done)$/i }).first()
    if (await key.count()) await key.click(); else await p.keyboard.press('Escape')
    await p.waitForTimeout(600)
  }
}

export class Walk {
  browser!: Browser
  context!: BrowserContext
  page!: Page
  errors: string[] = []
  failedRequests: string[] = []
  failed: string[] = []
  /** `token`: a device token the page holds, as a browser signed in with a code does (a server off this computer). */
  constructor(readonly w: Pick<HostsBrowserWalk, 'c' | 'url' | 'label'>, readonly dir: string, readonly phone: boolean, readonly engine: BrowserType = chromium, readonly token?: string) {}

  async open(): Promise<void> {
    fs.mkdirSync(this.dir, { recursive: true })
    const v = this.phone ? PHONE : DESKTOP
    this.browser = await this.engine.launch({ headless: true })
    this.context = await this.browser.newContext({
      viewport: v, recordVideo: { dir: path.join(this.dir, 'video'), size: v },
      ...(this.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2, extraHTTPHeaders: { 'x-walnut-origin': 'remote-http' } } : {}),
    })
    if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no built web app at ${STATIC} (cd web && bun x vite build)`)
    const origin = new URL(this.w.url).origin
    await this.context.route((u) => u.origin === origin, async (route) => {
      const rel = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '')
      const file = path.resolve(STATIC, rel)
      if (rel && file.startsWith(STATIC + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file })
      if (route.request().isNavigationRequest()) return route.fulfill({ path: path.join(STATIC, 'index.html') })
      return route.continue()
    })
    // web/src/api/device-token.ts: the token in localStorage, one that does not renew.
    if (this.token) await this.context.addInitScript((t) => { localStorage.setItem('walnut.deviceToken', t); localStorage.setItem('walnut.deviceTokenUntil', 'never') }, this.token)
    this.page = await this.context.newPage()
    this.page.on('pageerror', (e) => this.errors.push(e.message))
    this.page.on('response', (r) => { if (r.status() >= 500 && r.url().includes('/api/leader-hosts')) this.failedRequests.push(`${r.status()} ${r.url()}`) })
    await this.page.goto(this.w.url)
  }

  async shot(name: string): Promise<string> {
    const file = path.join(this.dir, `${name}.png`)
    await this.page.screenshot({ path: file })
    return file
  }

  async step(name: string, fn: () => Promise<string | void>): Promise<boolean> {
    try {
      const detail = await fn()
      return this.w.c.add(`${this.w.label}: ${this.engine.name()}${this.phone ? ' (phone)' : ''}: ${name}`, true, detail ?? '')
    } catch (err) {
      const file = await this.shot(`fail-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 60)}`).catch(() => '')
      this.failed.push(name)
      return this.w.c.add(`${this.w.label}: ${this.engine.name()}${this.phone ? ' (phone)' : ''}: ${name}`, false, `${err instanceof Error ? err.message.split('\n')[0] : String(err)}${file ? ` (${file})` : ''}`)
    }
  }

  private press(l: ReturnType<Page['locator']>): Promise<void> {
    return this.phone ? l.tap() : l.click()
  }

  /**
   * Settings, then Remote Hosts, by clicks; the Overview folded so the Hosts list is in view. `ownRow` false: a server
   * where the leader is away lists no row of the main Walnut (phone-away-browser.ts).
   */
  async toRemoteHosts(ownRow = true): Promise<void> {
    const p = this.page
    await p.locator('#root').waitFor({ state: 'attached', timeout: 120_000 })
    await p.waitForTimeout(2_000)
    await dismissFirstRun(p)
    if (this.phone) {
      const menu = p.getByRole('button', { name: 'Menu', exact: true })
      if (!(await menu.isVisible().catch(() => false))) { await p.getByRole('button', { name: 'Back' }).first().tap(); await p.waitForTimeout(700) }
      await menu.tap()
      await p.waitForTimeout(600)
      await p.getByRole('link', { name: 'Settings' }).first().tap()
    } else {
      await p.getByTestId('sidebar-core-app-settings').click()
    }
    // Settings opens on the pane last seen (the page's view memory, kept by the server): Remote Hosts may be open already.
    const list = p.getByTestId('remote-hosts-list')
    await p.waitForTimeout(1_500)
    if (!(await list.isVisible().catch(() => false))) await this.press(p.locator('.settings-nav-item', { hasText: 'Remote Hosts' }).first())
    await list.waitFor({ state: 'visible', timeout: 60_000 })
    // The Overview folded by its own toggle on a window (the person's choice, kept), so the Hosts list is in view; a
    // phone scrolls to the list instead.
    const fold = p.getByTestId('host-fleet-toggle')
    if (!this.phone && await fold.isVisible().catch(() => false)) { await fold.click(); await p.waitForTimeout(500) }
    // The list's own row for this machine comes with the fleet's first read.
    if (ownRow) await p.getByTestId('remote-hosts-list').getByText('Your main Walnut', { exact: true }).first().waitFor({ state: 'visible', timeout: 60_000 })
  }

  /** A notice the rehearsal world raises (its companion runs no sessions) closed, so the page shows whole. */
  async closeNotices(): Promise<void> {
    const close = this.page.locator('[role="alert"], [role="status"]').getByRole('button', { name: /^(Close|Dismiss)/ })
    for (let i = 0; i < 3 && await close.first().isVisible().catch(() => false); i++) { await close.first().click().catch(() => {}); await this.page.waitForTimeout(300) }
  }

  row(alias: string) { return this.page.locator(`[data-host-alias="${alias}"]`).first() }

  async close(name: string): Promise<string | null> {
    const video = this.page?.video()
    await this.context?.close()
    await this.browser?.close()
    const webm = video ? await video.path().catch(() => null) : null
    if (!webm || !fs.existsSync(webm)) return null
    const mp4 = path.join(this.dir, `${name}.mp4`)
    try {
      // Never synchronous: this process carries every link between the machines (remote-world.ts, its proxies), and a
      // blocked loop forwards nothing. 2026-12-02: a 20 to 27 s ffmpeg under load left A's links to B's and H's
      // daemons silent past their keepalive (8 beats of the rehearsal's 1 s), and B's daemon closed the copy link held
      // for A's switch stop, so its final batch could not finish and the switch rolled back.
      await promisify(execFile)('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4])
      return mp4
    } catch {
      return webm
    }
  }
}

const HEAD_WORDS: Record<HostsBrowserWalk['expect'], RegExp> = {
  ready: /^Checked .+\. Ready: /,
  'one-way': /^Checked .+\. Moving is not offered here yet: your main Walnut could not move back to /,
  refused: /^Checked .+\. Not ready: /,
}

async function desktop(w: HostsBrowserWalk, dir: string, engine: BrowserType): Promise<string | null> {
  const k = new Walk(w, dir, false, engine)
  let mp4: string | null = null
  try {
    await k.open()
    const p = k.page
    await k.step('Settings > Remote Hosts opens by clicks, with the Hosts line', async () => {
      await k.toRemoteHosts()
      await k.closeNotices()
      const line = p.getByTestId('rh-leader-hosts-state')
      await line.waitFor({ state: 'visible', timeout: 30_000 })
      await k.shot('01-hosts')
      return (await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
    })
    await k.step('this machine\'s row says Your main Walnut; the standby\'s row says Standby copy and how far behind', async () => {
      const list = p.getByTestId('remote-hosts-list')
      await list.getByText('Your main Walnut', { exact: true }).first().waitFor({ state: 'visible', timeout: 15_000 })
      const other = k.row(w.otherHost)
      await other.getByText('Standby copy', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
      const state = await other.getByTestId('rh-row-leader-state').innerText({ timeout: 15_000 })
      if (!/standby copy .+ behind|standby copy/.test(state)) throw new Error(`row state: ${state}`)
      return state
    })
    await k.step('the standby row\'s menu offers "Move main Walnut here..." and the check opens under the row', async () => {
      await k.row(w.otherHost).getByTestId('rh-row-more').click()
      const item = p.getByRole('menuitem', { name: 'Move main Walnut here...' })
      await item.waitFor({ state: 'visible', timeout: 10_000 })
      await k.shot('02-menu')
      await item.click()
      await p.getByTestId('rh-leader-panel').waitFor({ state: 'visible', timeout: 10_000 })
      await k.shot('03-checking')
    })
    await k.step(`the readiness check finishes and says ${w.expect}`, async () => {
      const head = p.getByTestId('rh-leader-head')
      await p.waitForFunction(() => /^Checked /.test(document.querySelector('[data-testid="rh-leader-head"]')?.textContent ?? ''), null, { timeout: 600_000 })
      const text = (await head.innerText()).trim()
      if (!HEAD_WORDS[w.expect].test(text)) throw new Error(`head: ${text}`)
      const rows = await p.locator('[data-testid^="rh-leader-row-"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-testid')!.slice('rh-leader-row-'.length)}=${e.getAttribute('data-check-state')}`))
      // Ready: the server's gate offers the start from here (window-switch.ts), and the command line note is gone.
      const cli = await p.getByTestId('rh-leader-cli').count()
      const key = await p.getByTestId('rh-leader-switch').count()
      if (cli !== 0 || (w.expect === 'ready' ? key !== 1 : key !== 0)) throw new Error(`on ${w.expect}: the switch key shown ${key} times, the command line note ${cli}`)
      if (w.expect === 'one-way' && !rows.includes('way-back=not-yet')) throw new Error(`rows: ${rows.join(' ')}`)
      await p.getByTestId('rh-leader-panel').scrollIntoViewIfNeeded()
      await k.shot('04-checked')
      return `${text} [${rows.join(' ')}]`
    })
    await k.step('Check again runs the check once more and ends on the same verdict', async () => {
      const before = await p.getByTestId('rh-leader-head').innerText()
      await p.getByTestId('rh-leader-check').click()
      await p.waitForFunction(() => /^Checking/.test(document.querySelector('[data-testid="rh-leader-head"]')?.textContent ?? ''), null, { timeout: 15_000 }).catch(() => {})
      await p.waitForFunction(() => /^Checked /.test(document.querySelector('[data-testid="rh-leader-head"]')?.textContent ?? ''), null, { timeout: 600_000 })
      const after = (await p.getByTestId('rh-leader-head').innerText()).trim()
      if (!HEAD_WORDS[w.expect].test(after)) throw new Error(`head again: ${after}`)
      return `${before.slice(0, 20)}... then ${after.slice(0, 40)}...`
    })
    await k.step('the focus stays in the check after Check again, and Escape closes it, the focus back on the row\'s More', async () => {
      const inPanel = await p.evaluate(() => !!document.activeElement?.closest('[data-testid="rh-leader-panel"]'))
      if (!inPanel) throw new Error(`the focus left the panel: ${await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`)
      await p.keyboard.press('Escape')
      await p.getByTestId('rh-leader-panel').waitFor({ state: 'detached', timeout: 10_000 })
      await p.waitForFunction((alias) => document.activeElement?.closest(`[data-host-alias="${alias}"]`) !== null && document.activeElement?.getAttribute('data-testid') === 'rh-row-more', w.otherHost, { timeout: 5_000 })
      await k.shot('05-closed')
    })
    await k.step('the menu opens the check again; Close closes it', async () => {
      await k.row(w.otherHost).getByTestId('rh-row-more').click()
      await p.getByRole('menuitem', { name: 'Move main Walnut here...' }).click()
      await p.getByTestId('rh-leader-panel').waitFor({ state: 'visible', timeout: 10_000 })
      await p.waitForFunction(() => /^Checked /.test(document.querySelector('[data-testid="rh-leader-head"]')?.textContent ?? ''), null, { timeout: 600_000 })
      await p.getByTestId('rh-leader-close').click()
      await p.getByTestId('rh-leader-panel').waitFor({ state: 'detached', timeout: 10_000 })
    })
    await k.step('no page error and no failed read of /api/leader-hosts', async () => {
      if (k.errors.length || k.failedRequests.length) throw new Error(JSON.stringify({ errors: k.errors, failed: k.failedRequests }).slice(0, 400))
    })
  } finally {
    mp4 = await k.close('hosts-desktop').catch(() => null)
    if (mp4) w.log(`${w.label}: recording ${mp4}`)
  }
  return mp4
}

async function phone(w: HostsBrowserWalk, dir: string, engine: BrowserType): Promise<string | null> {
  const k = new Walk(w, dir, true, engine)
  let mp4: string | null = null
  try {
    await k.open()
    const p = k.page
    await k.step('a phone reads the same page, read only, told where to move it', async () => {
      await k.toRemoteHosts()
      await k.closeNotices()
      await p.getByTestId('remote-hosts-list').scrollIntoViewIfNeeded()
      // The Hosts line; its help line, where the state has one, says where to move it from (never the window's "Move it
      // from a host's ··· menu").
      await p.getByTestId('rh-leader-hosts-state').waitFor({ state: 'visible', timeout: 30_000 })
      const help = p.getByTestId('rh-leader-hosts-help')
      const text = (await help.isVisible().catch(() => false)) ? await help.innerText() : ''
      if (text && !/To move it, open Remote Hosts in Walnut on /.test(text)) throw new Error(`help: ${text}`)
      // The phone is not "this computer": the line names the main Walnut's machine.
      const said = await p.getByTestId('rh-leader-hosts').innerText()
      if (/\bthis (computer|Mac)\b/i.test(said)) throw new Error(`the phone's line says this computer: ${said}`)
      await k.row(w.otherHost).getByText('Standby copy', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
      await k.row(w.otherHost).scrollIntoViewIfNeeded()
      await k.shot('06-phone')
      return `${(await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')}`
    })
    await k.step('the phone\'s row menu offers no move', async () => {
      const more = k.row(w.otherHost).getByTestId('rh-row-more')
      if (!(await more.count())) return 'no menu on the row'
      await more.tap()
      await p.getByRole('menu').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {})
      const items = await p.getByRole('menuitem').allInnerTexts()
      await k.shot('07-phone-menu')
      if (items.some((t) => /Move main Walnut here/.test(t))) throw new Error(`items: ${items.join(' | ')}`)
      await p.keyboard.press('Escape')
      return items.join(' | ')
    })
  } finally {
    mp4 = await k.close('hosts-phone').catch(() => null)
    if (mp4) w.log(`${w.label}: recording ${mp4}`)
  }
  return mp4
}

export async function hostsViewBrowser(w: HostsBrowserWalk): Promise<string[]> {
  const names = (process.env.LEADER_HOSTS_BROWSER_ENGINES || 'chromium').split(',').map((x) => x.trim())
  const out: string[] = []
  for (const name of names) {
    const engine = name === 'webkit' ? webkit : chromium
    const dir = path.join(w.out, w.label, engine.name())
    for (const walk of [desktop, phone]) {
      const mp4 = await walk(w, dir, engine)
      if (mp4) out.push(mp4)
    }
  }
  return out
}
