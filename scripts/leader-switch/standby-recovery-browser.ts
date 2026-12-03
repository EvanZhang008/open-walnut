/**
 * The standby page of the old leader's home by clicks (standby-recovery-rehearsal.ts), at the Mac app's window size,
 * recorded: a switch stopped after the old home's server stopped for it, the page leading with its view and its key,
 * the key pressed, the page following the switch until this home stands handed over. The page is the standby's own
 * (core/leader/switch/standby-page.ts), not the web app: nothing is routed to the built SPA here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { chromium, webkit, type BrowserType } from '@playwright/test'
import type { Checks } from './rehearsal.js'
import { DESKTOP, Walk } from './hosts-view-browser.js'

function engine(): BrowserType {
  return (process.env.LEADER_HOSTS_BROWSER_ENGINES || 'chromium').split(',')[0]!.trim() === 'webkit' ? webkit : chromium
}

class StandbyWalk extends Walk {
  override async open(): Promise<void> {
    fs.mkdirSync(this.dir, { recursive: true })
    this.browser = await this.engine.launch({ headless: true })
    this.context = await this.browser.newContext({ viewport: DESKTOP, recordVideo: { dir: path.join(this.dir, 'video'), size: DESKTOP } })
    this.page = await this.context.newPage()
    this.page.on('pageerror', (e) => this.errors.push(e.message))
    this.page.on('response', (r) => { if (r.status() >= 500) this.failedRequests.push(`${r.status()} ${r.url()}`) })
    // What the Mac app opens once its server is gone: the address it had, where the standby answers now.
    await this.page.goto(this.w.url)
  }
}

export interface StandbyKeyWalk {
  c: Checks
  url: string
  out: string
  label: string
  /** The key to press, and the view's title it comes under. */
  key: 'Recheck and resume' | 'Finish the switch'
  title: RegExp
  /** Once the key was taken: the command's pid (the rehearsal's own checks and the target's resume beside the walk). */
  onPressed(pid: number | null): Promise<void>
  log(s: string): void
}

/** The walk; the command's pid once the key was taken, else null. */
export async function standbyKeyByClicks(w: StandbyKeyWalk): Promise<number | null> {
  const k = new StandbyWalk({ c: w.c, url: w.url, label: w.label }, path.join(w.out, w.label, engine().name()), false, engine())
  let pid: number | null = null
  let mp4: string | null = null
  try {
    await k.open()
    const p = k.page
    await k.step(`the standby page leads with the stopped switch: its words, its steps and "${w.key}", no cancel`, async () => {
      const rec = p.locator('section.rec')
      await rec.waitFor({ state: 'visible', timeout: 60_000 })
      const title = (await rec.locator('h2').innerText()).trim()
      if (!w.title.test(title)) throw new Error(`title: ${title}`)
      await p.getByRole('button', { name: w.key, exact: true }).waitFor({ state: 'visible', timeout: 5_000 })
      if (await p.getByRole('button', { name: 'Request cancellation' }).count()) throw new Error('a cancel key past the handover')
      if (/which leads now/.test(await p.locator('body').innerText())) throw new Error('"which leads now" before the hand-off')
      await k.shot('r1-stopped')
      return `${title} | ${(await rec.locator('ul.steps').innerText().catch(() => '')).replace(/\n/g, ' / ')}`
    })
    await k.step(`"${w.key}" starts the command on this computer: the page says so, then follows the job`, async () => {
      const posted = p.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/leader-hosts/switch/resume', { timeout: 30_000 })
      await p.getByRole('button', { name: w.key, exact: true }).click()
      const r = await posted
      if (r.status() !== 202) throw new Error(`press ${r.status()} ${await r.text()}`)
      pid = ((await r.json()) as { pid?: number | null }).pid ?? null
      // Asked, then the job's step; a finish that only hands off can be over before the next poll (the view gone).
      await p.waitForFunction(() => { const r = document.querySelector('section.rec'); return !r || ['asked', 'running'].includes(r.getAttribute('data-phase') ?? '') }, null, { timeout: 30_000 })
      await k.shot('r2-pressed')
      const said = (await p.locator('section.rec h2').innerText().catch(() => 'the switch ended before the next look')).trim()
      void w.onPressed(pid)
      return `pid ${pid}: ${said}`
    })
    await k.step('the page follows the switch to its end: this computer handed over, naming the machine that leads now, or its Walnut took the port', async () => {
      await p.waitForFunction(() => /which leads now/.test(document.body?.innerText ?? '') || document.title !== 'Walnut: standby', null, { timeout: 600_000 })
      // The port may be between its owners for a moment (the standby let it go, this home's Walnut not up yet) and the
      // page loading again: looked at until it settles, for at most 2 minutes. The server is asked outside the page, so
      // a reload does not break the look; any other page, an error page included, is a failure.
      const until = Date.now() + 120_000
      let seen = ''
      for (;;) {
        await p.waitForLoadState('load').catch(() => undefined)
        const body = await p.locator('body').innerText().catch(() => '')
        const said = body.split('\n').filter(Boolean).slice(0, 3).join(' | ')
        if (/which leads now/.test(body)) { await k.shot('r3-handed-over'); return said }
        const title = await p.title().catch(() => '')
        const r = await p.request.get(new URL('/api/config', w.url).href, { timeout: 5_000, failOnStatusCode: false }).catch(() => null)
        const j = r ? await r.json().catch(() => null) as { standby?: boolean } | null : null
        if (title !== 'Walnut: standby' && r?.status() === 200 && j && j.standby !== true) {
          await k.shot('r3-handed-over')
          // The rehearsal builds no web app: this home's server answers its page with its own 404.
          return `this machine's Walnut server took the port (GET /api/config ${r.status()}); its page: ${said}`
        }
        seen = `title ${JSON.stringify(title)}; GET /api/config ${r ? r.status() : 'no answer'}${j?.standby ? ' (the standby)' : ''}; page: ${said}`
        if (Date.now() > until) throw new Error(`the page left the standby, but neither the handed-over standby nor a Walnut server answers here: ${seen}`)
        await p.waitForTimeout(1_000)
      }
    })
    await k.step('no page error and no failed request', async () => {
      if (k.errors.length || k.failedRequests.length) throw new Error(JSON.stringify({ errors: k.errors, failed: k.failedRequests }).slice(0, 400))
    })
  } finally {
    mp4 = await k.close('standby-recovery-desktop').catch(() => null)
    if (mp4) w.log(`${w.label}: recording ${mp4}`)
  }
  return pid
}
