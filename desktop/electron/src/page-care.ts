/**
 * Looks at each console window's page once a minute and does what page-rules.ts says: loads a newer
 * build at a quiet moment, gives a page that has grown too large a new process, or shows the card
 * that asks (desktop/WebContentWatchdog.swift). What it does goes to desktop.log and to the server's
 * log, so `scripts/walnut-logs.sh desktop` shows both apps.
 */
import { app, dialog, ipcMain, powerMonitor, type BrowserWindow, type WebContents } from 'electron'
import { showMemoryCard, type MemoryCard } from './notice-card'
import { bundleOf, memoryWords, PAGE_RULES, PageJudge, type PageRules, type PageSample, type Reason, type Unsaved, type Verdict } from './page-rules'
import { BACKGROUND, log } from './shell-state'
import { nativeWindow } from './titlebar'

const RELOAD_DEADLINE = 60_000

interface Host {
  port(): number | null
  /** The window shows the console, not the waiting page. */
  showsConsole(win: BrowserWindow): boolean
  unsaved(wc: WebContents, scope: 'reload'): Promise<Unsaved>
  /** Ends the page's process; the window loads the page again in a new one. */
  restart(win: BrowserWindow): void
}

const rules: PageRules = ((): PageRules => {
  // A test copy may hurry: WALNUT_DESKTOP_PAGE_RULES='{"sampleMs":500}'.
  try { return { ...PAGE_RULES, ...(BACKGROUND ? JSON.parse(process.env.WALNUT_DESKTOP_PAGE_RULES ?? '{}') as Partial<PageRules> : {}) } } catch { return PAGE_RULES }
})()

/** The page reloads by itself: a guard of its own (beforeunload) keeps it, and asks nobody. */
export const reloadsItself = new WeakSet<BrowserWindow>()

let served: string | null = null
let servedBroken = false
/** Whether the server gave any answer at the last look. */
let answers = false
const pages = new Set<PageCare>()
let timer: NodeJS.Timeout | undefined

function report(host: Host, level: 'info' | 'warn' | 'error', message: string, fields: Record<string, unknown>): void {
  const port = host.port()
  if (port === null) return
  void fetch(`http://localhost:${port}/api/browser-logs`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ entries: [{ time: new Date().toISOString(), level, message: `[webcontent] ${message}`, args: JSON.stringify(fields), subsystem: 'desktop' }] }),
  }).catch(() => { /* desktop.log has it */ })
}

/** The build the server serves now. No answer leaves the last one: a restart is not a new build. */
async function readServed(host: Host): Promise<void> {
  const port = host.port()
  if (port === null) return
  let status = 0
  try {
    const r = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(15_000), cache: 'no-store' })
    status = r.status
    answers = true
    const bundle = r.ok ? bundleOf(await r.text()) : null
    if (bundle) { served = bundle; servedBroken = false; return }
  } catch { answers = false; return }
  if (servedBroken) return
  servedBroken = true
  log('server_page_broken', { status })
  report(host, 'error', 'server is up but cannot serve the web app', { status })
}

class PageCare {
  private readonly judge = new PageJudge(rules)
  private pid = 0
  private since = Date.now()
  private bundle: string | null = null
  private last: PageSample | null = null
  private card: MemoryCard | null = null
  private look: NodeJS.Timeout | undefined
  /** One thing at a time: a look at the page, or what came of it. */
  private busy: Promise<void> | null = null
  private asking = false
  private said = ''
  private samples = 0
  private level = 'normal'
  private answer: ((v: { kb: number; hidden: boolean } | null) => void) | null = null

  constructor(readonly win: BrowserWindow, private readonly host: Host) {
    const wc = win.webContents
    wc.on('did-navigate', () => { this.bundle = null; this.since = Date.now(); reloadsItself.delete(win) })
    wc.on('did-finish-load', () => {
      if (!host.showsConsole(win)) return
      void wc.executeJavaScript(`[...document.scripts].map((s) => s.src).join(' ')`).then((src: string) => { this.bundle = bundleOf(src) }).catch(() => {})
    })
    wc.on('render-process-gone', () => this.dropCard())
    win.on('closed', () => { pages.delete(this); clearInterval(this.look); this.dropCard() })
  }

  heard(v: unknown): void {
    const { kb, hidden } = (v ?? {}) as { kb?: unknown; hidden?: unknown }
    this.answer?.({ kb: typeof kb === 'number' ? kb : 0, hidden: hidden === true })
  }

  /** The page's own count (macOS's footprint, which also has what was compressed), and whether it is off screen. */
  private probe(): Promise<{ kb: number; hidden: boolean } | null> {
    return new Promise((resolve) => {
      const done = (v: { kb: number; hidden: boolean } | null): void => { clearTimeout(timer); this.answer = null; resolve(v) }
      const timer = setTimeout(() => done(null), 3000)
      this.answer = done
      this.win.webContents.send('walnutProbe')
    })
  }

  private get gone(): boolean { return this.win.isDestroyed() || this.win.webContents.isCrashed() }

  private once(work: () => Promise<void>): Promise<void> {
    return this.busy = work().catch((err: Error) => log('webcontent_care_failed', { error: err.message })).finally(() => { this.busy = null })
  }

  sample(full: boolean): void {
    if (this.busy || this.gone || this.win.webContents.isLoading() || !this.host.showsConsole(this.win)) return
    void this.once(async () => {
      const wc = this.win.webContents
      const heard = await this.probe()
      if (this.gone) return
      const pid = wc.getOSProcessId()
      if (pid !== this.pid) { this.pid = pid; this.since = Date.now(); this.judge.newProcess(); this.dropCard() }
      const resident = app.getAppMetrics().find((m) => m.pid === pid)?.memory.workingSetSize ?? 0
      const now = Date.now()
      this.last = {
        mb: Math.max(heard?.kb ?? 0, resident) / 1024,
        ageMs: now - this.since,
        idleMs: powerMonitor.getSystemIdleTime() * 1000,
        // A page that does not answer may be the one looked at.
        visible: !this.win.isMinimized() && !(heard?.hidden ?? false),
        stale: !!this.bundle && !!served && this.bundle !== served,
      }
      if (full) { this.judge.sampled(now); this.note(this.last) }
      const verdict = this.judge.verdict(this.last, now)
      if (verdict.act === 'go') await this.go(verdict.reason)
      else this.wait(verdict)
    })
  }

  private fields(more: Record<string, unknown> = {}): Record<string, unknown> {
    const s = this.last
    return { pid: this.pid, footprintMB: Math.round(s?.mb ?? 0), ageMin: Math.round((s?.ageMs ?? 0) / 60_000), idleSec: Math.round((s?.idleMs ?? 0) / 1000), visible: s?.visible, ...(this.bundle ? { bundle: this.bundle } : {}), ...(s?.stale ? { servedBundle: served } : {}), ...more }
  }

  private note(s: PageSample): void {
    const level = s.mb >= rules.recycleMB ? 'critical' : s.mb >= rules.warnMB ? 'high' : 'normal'
    if (level === this.level && ++this.samples < 5) return
    this.level = level
    this.samples = 0
    log('webcontent_sample', this.fields({ level }))
    report(this.host, level === 'normal' ? 'info' : level === 'high' ? 'warn' : 'error', `page process footprint ${Math.round(s.mb)}MB (${level})`, this.fields({ level }))
  }

  private wait(v: Verdict): void {
    const key = v.act === 'wait' ? `${v.reason}:${v.why}` : ''
    if (v.act === 'wait' && key !== this.said) log('webcontent_recycle_suppressed', this.fields({ reason: v.reason, why: v.why }))
    this.said = key
    if (!this.judge.wantsLook(v)) { clearInterval(this.look); this.look = undefined }
    else this.look ??= setInterval(() => this.sample(false), rules.pauseCheckMs)
    const mb = this.last?.mb ?? 0
    if (!this.judge.card(mb, v, Date.now())) return this.dropCard()
    const status = `Using ${memoryWords(mb)} of memory`
    if (this.card) return this.card.update(status)
    this.card = showMemoryCard(this.win, status, (button) => void this.pressed(button))
    log('webcontent_notice_shown', this.fields())
    report(this.host, 'warn', `page memory notice shown (${Math.round(mb)}MB)`, this.fields())
  }

  private dropCard(): void { this.card?.remove(); this.card = null }

  private async go(reason: Reason, asked = false): Promise<void> {
    const wc = this.win.webContents
    if (!asked) {
      // Never under an open file chooser or question, nor for the waiting page of a server that is away.
      if (nativeWindow?.sheet(this.win.getNativeWindowHandle())) return this.wait({ act: 'wait', reason, why: 'sheet_open' })
      if (!answers) return this.wait({ act: 'wait', reason, why: 'server_away' })
      const verdict = this.judge.answered(await this.host.unsaved(wc, 'reload'), reason, Date.now())
      if (this.gone) return
      if (verdict.act !== 'go') return this.wait(verdict)
      // The answer took a while: a window back on screen waits again.
      if (reason === 'footprint' && !(await this.probe())?.hidden && !this.win.isMinimized()) return
      if (this.gone) return
    }
    this.said = ''
    clearInterval(this.look)
    this.look = undefined
    this.dropCard()
    const how = reason === 'stale_bundle' ? 'reload' : 'new_process'
    log('webcontent_recycled', this.fields({ reason, how, asked }))
    report(this.host, 'warn', `page process recycled (${reason})`, this.fields({ reason, how, asked }))
    if (how === 'new_process') {
      this.judge.swapped(Date.now(), !asked)
      return this.host.restart(this.win)
    }
    this.judge.reloaded()
    this.since = Date.now()
    reloadsItself.add(this.win)
    wc.reload()
    // A page can hang on its way out: then it gets a new process.
    setTimeout(() => {
      if (this.win.isDestroyed()) return
      if (reloadsItself.delete(this.win) && wc.isLoading()) this.host.restart(this.win)
    }, RELOAD_DEADLINE)
  }

  private async pressed(button: 'reload' | 'later'): Promise<void> {
    if (button === 'later') {
      this.judge.cardPutOff()
      this.dropCard()
      return log('webcontent_notice_dismissed', this.fields())
    }
    // A press during a look waits for its end, and one press is enough.
    if (this.asking) return
    this.asking = true
    while (this.busy) await this.busy
    await this.once(async () => {
      if (this.gone) return
      const wc = this.win.webContents
      if (await this.host.unsaved(wc, 'reload') !== false && !this.gone) {
        const items: string[] = await Promise.race([
          wc.executeJavaScript(`(window.__walnutDesktop?.listUnsavedWork?.('reload') ?? []).map((i) => [i.what, i.where].filter(Boolean).join(' \\u00b7 '))`).catch(() => []),
          new Promise<string[]>((r) => setTimeout(() => r([]), 3000)),
        ])
        if (this.gone) return
        const named = items.filter(Boolean).slice(0, 5).map((i) => `\u2022 ${i}`).join('\n') || 'This page did not say what it holds, and may have text a reload would lose.'
        const r = await dialog.showMessageBox(this.win, { type: 'warning', message: 'Reload this page and lose what is not saved?', detail: `${named}\n\nSave or send it first, then press Reload Page again.`, buttons: ['Keep Working', 'Reload Anyway'], defaultId: 0, cancelId: 0 })
        if (r.response !== 1 || this.gone) return
      }
      await this.go((this.last?.mb ?? 0) >= rules.forceMB ? 'footprint_forced' : 'footprint', true)
    })
    this.asking = false
  }
}

export function careForPage(win: BrowserWindow, host: Host): void {
  if (!timer) {
    ipcMain.on('walnutProbe', (e, v: unknown) => { for (const p of pages) if (!p.win.isDestroyed() && p.win.webContents === e.sender && e.senderFrame?.parent === null) p.heard(v) })
    timer = setInterval(() => void readServed(host).then(() => { for (const p of pages) p.sample(true) }), rules.sampleMs)
  }
  pages.add(new PageCare(win, host))
}
