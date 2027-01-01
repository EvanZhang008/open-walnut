/**
 * The move of hidden-page-moves-itself.spec.ts in a tab the browser itself hides: another tab is in
 * front of it, so it draws no frame and its timers run late. A list there fills only once the reader is
 * back, after its own hold is over, and it must still stand at the card he read (2026-12-24: it came
 * back at its top; 2026-12-28, a review: a page that only says it is hidden goes on drawing).
 *
 * Chromium is driven over raw CDP: Playwright turns focus emulation on for every page it drives, so
 * through it a tab never counts as hidden (extension-awake.spec.ts). Ten minutes are not waited for:
 * once hidden, the page's clock is put eleven minutes on, and only then does the server name another
 * build, which the page asks about each minute. Made-up threads and a made-up chat.
 */
import { chromium, expect, test } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PLACE_SESSION } from './threads-fixture'
import { ALL_FLAGS, cleanPlaces, paneScope, panelOf, seedPlaces, type Seeded } from './thread-place-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const MIN = 60_000

test.setTimeout(10 * MIN)
test.skip(process.env.PW_BUILT_SPA !== '1', 'Bundle drift needs the hashed production build')

let s: Seeded | undefined
let browser: ChildProcess | undefined
let ws: WebSocket | undefined
test.beforeAll(async ({ request }) => { test.setTimeout(10 * MIN); s = await seedPlaces(request, STAMP) })
test.afterAll(async ({ request }) => { ws?.close(); browser?.kill(); await cleanPlaces(request, s) })

/** In the page before its own code, on every load: its columns, its flags, the build the server names, its clock. */
function before({ sids, flags, visitor }: { sids: string[]; flags: string[]; visitor: Array<{ name: string; value: string }> }): void {
  try {
    if (!sessionStorage.getItem('pw-seeded')) {
      sessionStorage.setItem('pw-seeded', '1')
      for (const { name, value } of visitor) localStorage.setItem(name, value)
      sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(sids.map((id) => ({ id, locked: false }))))
    }
  } catch { return }
  const now = Date.now.bind(Date), fetched = window.fetch.bind(window)
  Date.now = () => now() + Number(sessionStorage.getItem('pw-skew') ?? 0)
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    // The switch every window asks for before it moves (web/src/utils/self-move.ts SELF_MOVE_SWITCH_KEY), on for this browser alone.
    if (url.pathname === '/api/ui-prefs' && url.searchParams.get('key') === 'open-walnut-self-move') return Response.json({ prefs: { 'open-walnut-self-move': { v: 'on', ts: 1 } } })
    const res = await fetched(input, init)
    if (url.pathname !== '/api/config' || (init?.method ?? 'GET') !== 'GET') return res
    const body = await res.json()
    const experimental = { ...body.config?.experimental, ...Object.fromEntries(flags.map((f) => [f, true])) }
    return Response.json({ ...body, config: { ...body.config, experimental }, webAssets: { bundle: sessionStorage.getItem('pw-served') } })
  }
}

/** The first row of each box he reads, by its id and its top from the box's: the list's card whose head shows, the chat's first row. */
function places({ list, root, chat }: { list: string; root: string; chat: string }) {
  const at = (sel: string, rows: string, head: boolean) => {
    const box = document.querySelector<HTMLElement>(sel)
    if (!box) return null
    const edge = box.getBoundingClientRect().top
    const row = Array.from(document.querySelectorAll<HTMLElement>(rows)).find((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && (head ? r.top >= edge + 60 : r.bottom > edge + 1) })
    return row ? { id: row.dataset.threadId ?? row.dataset.messageId ?? '', top: Math.round(row.getBoundingClientRect().top - edge), scroll: Math.round(box.scrollTop) } : null
  }
  return {
    list: at(list, `${root} li.org-thread[data-thread-id]:not([data-copy])`, true), chat: at(chat, `${chat} [data-message-id]`, false),
    soon: document.querySelectorAll(`${root} .is-soon`).length, hidden: document.visibilityState === 'hidden',
    first: (window as unknown as { firstPage?: boolean }).firstPage === true, off: localStorage.getItem('walnut.selfMove.off'),
  }
}
type Places = ReturnType<typeof places>

test('behind another tab it moves itself, and shown again the list and the chat stand where he left them', async ({ baseURL, storageState }) => {
  // The visitor every other spec is: one who was here before (playwright.config.ts).
  const visitor = typeof storageState === 'object' ? storageState.origins.flatMap((o) => o.localStorage) : []
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-hidden-tab-'))
  browser = spawn(chromium.executablePath(), ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const url = await new Promise<string>((resolve, reject) => {
    let out = ''
    const t = setTimeout(() => reject(new Error(`Chromium did not start: ${out.slice(-500)}`)), 30_000)
    browser!.stderr!.on('data', (d) => { out += d; const m = out.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(t); resolve(m[1]!) } })
  })
  ws = new WebSocket(url)
  await new Promise((r, j) => { ws!.addEventListener('open', r); ws!.addEventListener('error', j) })
  interface Answer { id?: number; method?: string; params?: { args?: Array<{ value?: unknown; description?: string }> }; result?: any; error?: unknown }
  let id = 0
  const waits = new Map<number, (m: Answer) => void>()
  const lines: string[] = []
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as Answer
    if (m.id !== undefined) { waits.get(m.id)?.(m); waits.delete(m.id) }
    else if (m.method === 'Runtime.consoleAPICalled') lines.push((m.params?.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '))
  })
  const send = async (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> => {
    const m = await new Promise<Answer>((r) => { const i = ++id; waits.set(i, r); ws!.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })) })
    if (m.error) throw new Error(`${method}: ${JSON.stringify(m.error)}`)
    return m.result
  }

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const run = async <T>(expression: string): Promise<T> => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    return r.result.value as T
  }
  const pane = paneScope(s!.pane.sid)
  const chat = `${panelOf(PLACE_SESSION)} .session-history`
  // A page on its way to the next answers nothing: asked again.
  const look = (): Promise<Places | null> => run<Places>(`(${places.toString()})(${JSON.stringify({ list: pane.box, root: pane.root, chat })})`).catch(() => null)
  const wheel = async (sel: string, dy: number) => {
    const at = await run<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: dy }, sessionId)
  }

  await send('Page.enable', {}, sessionId)
  await send('Runtime.enable', {}, sessionId)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${before.toString()})(${JSON.stringify({ sids: [s!.pane.sid, PLACE_SESSION], flags: ALL_FLAGS, visitor })})` }, sessionId)
  await send('Page.navigate', { url: `${baseURL}/` }, sessionId)

  // The chat first: opened, the Threads pane lies over it.
  await expect.poll(async () => (await look())?.chat?.scroll ?? 0, { timeout: MIN }).toBeGreaterThan(1_000)
  const end = (await look())!.chat!.scroll
  await wheel(chat, -900)
  await expect.poll(async () => (await look())?.chat?.scroll ?? end, { timeout: 20_000 }).toBeLessThan(end - 500)
  const chip = `${panelOf(s!.pane.sid)} [data-testid="session-threads-chip"]`
  // The key is drawn a moment after the chat: wait for it before pressing.
  await expect.poll(() => run<boolean>(`!!document.querySelector(${JSON.stringify(chip)})`), { timeout: 30_000 }).toBe(true)
  await run(`(() => { const c = document.querySelector(${JSON.stringify(chip)}); if (c.getAttribute('aria-pressed') !== 'true') c.click() })()`)
  await expect.poll(async () => { const l = await look(); return !!l?.list && l.soon === 0 }, { timeout: MIN }).toBe(true)
  await wheel(pane.box, 3_000)
  await expect.poll(async () => (await look())?.list?.scroll ?? 0, { timeout: 20_000 }).toBeGreaterThan(1_000)
  // At rest: two looks a second apart that read the same.
  let was = (await look())!
  await expect.poll(async () => { const now = (await look())!; const same = JSON.stringify(now) === JSON.stringify(was); was = now; return same }, { timeout: 30_000, intervals: [1_000] }).toBe(true)
  await run('void (window.firstPage = true)')

  const other = await send('Target.createTarget', { url: 'about:blank' })
  await send('Target.activateTarget', { targetId: other.targetId })
  await expect.poll(async () => (await look())?.hidden, { timeout: 20_000, message: 'the browser itself counts the tab as hidden' }).toBe(true)
  await run(`(() => { sessionStorage.setItem('pw-skew', '${11 * MIN}'); sessionStorage.setItem('pw-served', 'another-build') })()`)
  await expect.poll(async () => (await look())?.first, { timeout: 5 * MIN, intervals: [1_000], message: `the hidden tab moved itself: ${lines.slice(-3).join(' | ')}` }).toBe(false)
  // Longer than any hold of the list or the chat, still hidden: they end before he is back.
  await new Promise((r) => setTimeout(r, 30_000))
  expect((await look())?.hidden).toBe(true)
  expect(lines.filter((l) => l.includes('moved to a newer build by itself')), 'hidden, it judges nothing').toEqual([])

  await send('Target.activateTarget', { targetId })
  await expect.poll(async () => (await look())?.hidden, { timeout: 20_000 }).toBe(false)
  await expect.poll(() => lines.filter((l) => l.includes('moved to a newer build by itself')).join('\n'), { timeout: 20_000 }).toContain('everything stands where it stood')
  const now = (await look())!
  expect(now.soon, 'the list has filled').toBe(0)
  expect(now.list!.id).toBe(was.list!.id)
  expect(Math.abs(now.list!.top - was.list!.top)).toBeLessThanOrEqual(1)
  expect(now.chat!.id).toBe(was.chat!.id)
  expect(Math.abs(now.chat!.top - was.chat!.top)).toBeLessThanOrEqual(4)
  expect(now.off).toBeNull()
})
