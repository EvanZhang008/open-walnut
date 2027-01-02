/**
 * The line a reader reads stands still from the first frame that shows it. After a load a long chat adds
 * its older rows above the reader in steps, and the row being read must be back in the frame that paints
 * each step, not a frame after it.
 *
 * Four chats side by side, each read at another depth. The page is loaded anew in view, or it moves
 * itself to another build behind another tab (web/src/utils/self-move.ts) and is shown at once, after
 * 3 s, and after 25 s, when every hold of its own is long over. Each painted frame is read. Then what
 * moves a chat after the last reader scroll, and what grows only once the page is in view again.
 *
 * Chromium is driven over raw CDP, so the browser itself hides the tab, as hidden-tab-moves-itself.spec.ts
 * says; the clock is put on there too. Bundle drift needs the hashed production build: PW_BUILT_SPA=1.
 */
import { chromium, expect, test } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdPanelCountLock } from './panel-count-lock'
import { PROD } from './thread-leave-stay-helpers'
import { PLACE_CHATS, PLACE_PICTURE_TURN, PLACE_TURNS, placeRow, rowsToEnd } from './place-chats-fixture'

const MIN = 60_000
/**
 * How far a painted frame may show the reader's row from where it was left. This screen has one device pixel to a CSS
 * pixel, so a box can only be scrolled by whole pixels, and a hold leaves a row up to 1 px off (the end of a
 * chat up to 2) before it moves the box.
 */
const STILL_PX = 3
/** How long the frames are read once the page is in view, and how long no chat has drawn another row by then. */
const WATCH_MS = 12_000
const QUIET_MS = 3_000
/** How long a slow picture takes to come. */
const SLOW_PICTURE_MS = 8_000

test.setTimeout(8 * MIN)
test.skip(process.env.PW_BUILT_SPA !== '1', 'Bundle drift needs the hashed production build')
// This page is answered four panels whatever the server's count is; the count is held all the same, so no file
// that names it stands outside the rule (tests/web/panel-count-lock-guard.test.ts).
holdPanelCountLock('test')

interface Stop { name: string; turn: number; which: 'ask' | 'answer'; top: number }
/** The row at the top of the box, and how far from that top it begins. */
const END: Stop = { name: 'the very end', turn: -1, which: 'ask', top: 0 }
const stopAt = (turn: number, which: 'ask' | 'answer', top: number): Stop => ({ name: `${rowsToEnd(turn, which)} rows from the end`, turn, which, top })
const PICTURE: Stop = { ...stopAt(PLACE_PICTURE_TURN, 'answer', 40), name: 'above a picture' }
/** 50 px over the end: scrolled up by the reader, and the chat still follows its end. */
const JUST_OVER_THE_END: Stop = { ...END, name: 'just over the end', top: -50 }
const STOPS = [END, stopAt(PLACE_TURNS - 1, 'ask', -10), stopAt(PLACE_TURNS - 6, 'answer', -140), stopAt(0, 'answer', -75)]

/** In the page before its own code, on every load: its columns, its flags, the build the server names, its clock, and the frames it paints. */
function before({ sids, flags, visitor, stillPx }: { sids: string[]; flags: string[]; visitor: Array<{ name: string; value: string }>; stillPx: number }): void {
  try {
    if (!sessionStorage.getItem('pw-seeded')) {
      sessionStorage.setItem('pw-seeded', '1')
      // The first window of a walk: nothing kept from the walk before.
      if (visitor.length) for (const k of Object.keys(localStorage)) if (k.startsWith('walnut:reading-place') || k === 'walnut.selfMove.off') localStorage.removeItem(k)
      for (const { name, value } of visitor) localStorage.setItem(name, value)
      sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(sids.map((id) => ({ id, locked: false }))))
    }
  } catch { return }
  // The chance wait of up to some minutes between hearing of a build and the move (web/src/utils/self-move.ts SPREAD_MS) is over in a moment: this clock is the real one.
  const chance = Math.random
  Math.random = () => chance() / 1_000
  const now = Date.now.bind(Date), fetched = window.fetch.bind(window)
  Date.now = () => now() + Number(sessionStorage.getItem('pw-skew') ?? 0)
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    // The rows this device keeps are drawn before the server answers, as they are when it is not busy: an answer that
    // comes first brings 40 rows and none above them, and no place over those can be reached until the rest comes.
    const sid = sessionStorage.getItem('pw-copy-first') && url.pathname.match(/^\/api\/sessions\/(pw-place-chat-\d-session)\/history$/)?.[1]
    while (sid && !boxOf(sid)?.querySelector('[data-message-id]')) await new Promise(requestAnimationFrame)
    const res = await fetched(input, init)
    // Chats whose questions are all in rows older than those a load brings: none of the rows here is one.
    if (sessionStorage.getItem('pw-questions-far') && /^\/api\/sessions\/pw-place-chat-\d-session$/.test(url.pathname)) {
      return Response.json(JSON.parse(await res.text(), (key, value) => (key === 'threadAnchors' && Array.isArray(value) ? value.map((a) => ({ ...a, msgId: `far-${a.msgId}` })) : value)))
    }
    if (url.pathname !== '/api/config' || (init?.method ?? 'GET') !== 'GET') return res
    const body = await res.json()
    const experimental = { ...body.config?.experimental, ...Object.fromEntries(flags.map((f) => [f, true])) }
    return Response.json({ ...body, config: { ...body.config, experimental, ui: { ...body.config?.ui, session_panels: '4' } }, webAssets: { bundle: sessionStorage.getItem('pw-served') }, selfMove: 'on' })
  }

  interface Look { rows: Array<{ id: string; top: number }>; line: { row: string; tag: string; words: string; nth: number; top: number } | null; atEnd: boolean }
  const boxOf = (sid: string) => document.querySelector<HTMLElement>(`.session-panel[data-session-id="${sid}"] .session-history`)
  const gapOf = (box: HTMLElement) => box.scrollHeight - box.clientHeight - box.scrollTop
  /** The lines of text in a row, of one kind. */
  const linesOf = (row: Element, tag: string, words: string) => [...row.querySelectorAll<HTMLElement>(tag)].filter((e) => (e.textContent ?? '').trim() === words)
  /** The rows on screen, by their top from the box's, and the line of text nearest its middle: the one being read. A row's top says nothing of the lines in it once the row wraps another way. */
  const look = (sid: string): Look | null => {
    const box = boxOf(sid)
    if (!box) return null
    const b = box.getBoundingClientRect(), rows: Look['rows'] = []
    for (const r of box.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const q = r.getBoundingClientRect()
      if (q.height && q.bottom > b.top && q.top < b.bottom && !r.parentElement?.closest('[data-message-id]')) rows.push({ id: r.dataset.messageId!, top: q.top - b.top })
    }
    let line: Look['line'] = null
    for (const { id } of rows) {
      const row = box.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)!
      for (const e of row.querySelectorAll<HTMLElement>('p, li')) {
        const q = e.getBoundingClientRect(), words = (e.textContent ?? '').trim(), top = q.top - b.top
        if (!q.height || words.length < 12 || top < 0 || top > b.height || (line && Math.abs(top - b.height / 2) >= Math.abs(line.top - b.height / 2))) continue
        line = { row: id, tag: e.tagName, words, nth: linesOf(row, e.tagName, words).indexOf(e), top }
      }
    }
    return { rows, line, atEnd: gapOf(box) <= 24 }
  }
  let was = JSON.parse(sessionStorage.getItem('pw-was') ?? 'null') as Record<string, Look> | null
  /** How far the line being read stands from where it stood (else its first row still drawn); null while the chat has drawn neither. */
  const off = (sid: string): number | null => {
    const box = boxOf(sid), place = was?.[sid]
    if (!box || !place) return null
    if (place.atEnd && box.querySelector('[data-message-id]') && gapOf(box) <= stillPx) return 0
    const row = place.line && box.querySelector(`[data-message-id="${CSS.escape(place.line.row)}"]`)
    const at = row && linesOf(row, place.line!.tag, place.line!.words)[place.line!.nth]?.getBoundingClientRect()
    if (at?.height) return at.top - box.getBoundingClientRect().top - place.line!.top
    for (const row of place.rows) {
      const q = box.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(row.id)}"]`)?.getBoundingClientRect()
      if (q?.height) return q.top - box.getBoundingClientRect().top - row.top
    }
    return null
  }
  const seen = sids.map(() => ({ frames: 0, off: [] as Array<{ ms: number; px: number; rows: number; over: number }>, most: 0, last: null as number | null, rows: 0, grewAt: 0, rooms: [] as string[], sides: [] as string[] }))
  const w = window as unknown as { pwLook: typeof look; pwSeen: typeof seen; pwShownAt?: number; pwSocket?: WebSocket; pwReadsHere: (moved: string[]) => void; pwScrollsToldLate?: number }
  // He went on to another place in these chats: what stands on screen now is what must stand from here on.
  w.pwReadsHere = (moved) => { for (const s of moved) { was = { ...was, [s]: look(s)! }; Object.assign(seen[sids.indexOf(s)]!, { frames: 0, off: [], most: 0, last: null }) } }
  // A busy page hears of a scroll long after it was made.
  window.addEventListener('scroll', (e) => {
    const box = e.target as Element, late = w.pwScrollsToldLate
    if (!late || !e.isTrusted || !box.classList?.contains('session-history')) return
    e.stopImmediatePropagation()
    setTimeout(() => box.dispatchEvent(new Event('scroll')), late)
  }, true)
  w.pwLook = look
  w.pwSeen = seen
  const Socket = window.WebSocket
  window.WebSocket = class extends Socket { constructor(url: string | URL, p?: string | string[]) { super(url, p); if (new URL(String(url), location.href).pathname === '/ws') w.pwSocket = this } }
  if (!was) return
  // What a frame paints: an observer made in the frame is told after its layout, last of all, before the paint.
  const frame = () => requestAnimationFrame(() => {
    const o = new ResizeObserver(() => {
      o.disconnect()
      if (document.visibilityState === 'visible') {
        w.pwShownAt ??= performance.now()
        sids.forEach((sid, i) => {
          const px = off(sid), s = seen[i]!
          if (px === null) return
          const rows = boxOf(sid)!.querySelectorAll('[data-message-id]').length
          if (rows !== s.rows) s.grewAt = performance.now()
          s.frames++; s.last = px; s.rows = rows
          const box = boxOf(sid)!, room = `${box.dataset.threadMap ?? 'no room'}${box.querySelector('.thread-map') ? ', drawn' : ''}`
          if (s.rooms.at(-1) !== room) s.rooms.push(room)
          const q = box.closest('.session-panel')!.getBoundingClientRect(), sides = `${Math.round(q.left)} to ${Math.round(q.right)}`
          if (s.sides.at(-1) !== sides) s.sides.push(sides)
          if (Math.abs(px) > Math.abs(s.most)) s.most = Math.round(px * 10) / 10
          if (Math.abs(px) > stillPx) s.off.push({ ms: Math.round(performance.now() - w.pwShownAt!), px: Math.round(px * 10) / 10, rows, over: Math.round(box.scrollTop) })
        })
      }
      frame()
    })
    o.observe(document.documentElement)
  })
  frame()
}

type Send = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<any>
let browser: ChildProcess | undefined
let socket: WebSocket | undefined
let send: Send
/** The chats' records, held back on their way to the page while a case asks for it (null: none is). */
let records: Array<() => void> | null = null
test.beforeAll(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-place-kept-'))
  // Four chats outgrow a test pod's 64 MB of shared memory, and the page dies: Playwright's own launch keeps them in files too.
  browser = spawn(chromium.executablePath(), ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=2504,1363', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const url = await new Promise<string>((resolve, reject) => {
    let out = ''
    const t = setTimeout(() => reject(new Error(`Chromium did not start: ${out.slice(-500)}`)), 30_000)
    browser!.stderr!.on('data', (d) => { out += d; const m = out.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(t); resolve(m[1]!) } })
  })
  const ws = socket = new WebSocket(url)
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j) })
  let id = 0
  const waits = new Map<number, (m: any) => void>()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data))
    if (m.method === 'Fetch.requestPaused') {
      const goOn = () => { void send('Fetch.continueRequest', { requestId: m.params.requestId }, m.sessionId).catch(() => {}) }
      if (String(m.params.request.url).includes('local-image')) setTimeout(goOn, SLOW_PICTURE_MS)
      else if (records) records.push(goOn)
      else goOn()
    }
    else if (m.id !== undefined) { waits.get(m.id)?.(m); waits.delete(m.id) }
  })
  send = async (method, params = {}, sessionId) => {
    const m = await new Promise<any>((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })) })
    if (m.error) throw new Error(`${method}: ${JSON.stringify(m.error)}`)
    return m.result
  }
})
test.afterAll(() => { socket?.close(); browser?.kill() })

const later = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIDS = [...PLACE_CHATS]
const boxAt = (i: number) => `document.querySelector('.session-panel[data-session-id="${SIDS[i]}"] .session-history')`

interface Tab { target: string; run: <T>(expression: string) => Promise<T>; wheel: (chat: number, dy: number) => Promise<void>; press: (x: number, y: number, dy?: number) => Promise<void>; key: (name: 'End') => Promise<void>; reload: () => Promise<void>; wide: (width: number) => Promise<void>; slowed: (times: number) => Promise<void>; picturesInTime: () => Promise<void>; recordsHeld: () => Promise<void> }

/** Home with the four chats beside each other, all drawn. */
async function openHome(baseURL: string, visitor: Array<{ name: string; value: string }>, slowPictures = false): Promise<Tab> {
  const { targetId: target } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await send('Target.attachToTarget', { targetId: target, flatten: true })
  const run = async <T>(expression: string): Promise<T> => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    return r.result.value as T
  }
  await send('Page.enable', {}, sessionId)
  if (slowPictures) await send('Fetch.enable', { patterns: [{ urlPattern: '*local-image*' }] }, sessionId)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${before.toString()})(${JSON.stringify({ sids: SIDS, flags: PROD, visitor, stillPx: STILL_PX })})` }, sessionId)
  await send('Page.navigate', { url: `${baseURL}/` }, sessionId)
  await expect.poll(() => run<boolean>(`${JSON.stringify(SIDS)}.every((s) => (window.pwLook?.(s)?.rows.length ?? 0) > 0)`).catch(() => false), { timeout: 2 * MIN, message: 'the four chats are drawn' }).toBe(true)
  return {
    target, run,
    wheel: async (chat, dy) => {
      const at = await run<{ x: number; y: number }>(`(() => { const r = ${boxAt(chat)}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: dy }, sessionId)
    },
    // Down at a point, `dy` px along in steps, and up.
    press: async (x, y, dy = 0) => {
      const mouse = (type: string, at: number, buttons: number) => send('Input.dispatchMouseEvent', { type, x, y: at, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 }, sessionId)
      await mouse('mousePressed', y, 1)
      for (let i = 1; dy && i <= 8; i++) { await mouse('mouseMoved', y + (dy * i) / 8, 1); await later(60) }
      await mouse('mouseReleased', y + dy, 0)
    },
    key: async (name) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: 35 }, sessionId) },
    reload: async () => { await send('Page.reload', {}, sessionId) },
    wide: async (width) => { await send('Emulation.setDeviceMetricsOverride', { width, height: 1_363, deviceScaleFactor: 1, mobile: false }, sessionId) },
    slowed: async (rate) => { await send('Emulation.setCPUThrottlingRate', { rate }, sessionId) },
    picturesInTime: async () => { await send('Fetch.disable', {}, sessionId) },
    recordsHeld: async () => { records = []; await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/sessions/pw-place-chat-?-session' }] }, sessionId) },
  }
}

/** Scrolls a chat to a stop with the wheel, as a reader does. */
async function readAt(tab: Tab, chat: number, stop: Stop): Promise<void> {
  if (stop.turn < 0) {
    await tab.wheel(chat, -300)
    await later(500)
    await expect.poll(async () => { await tab.wheel(chat, 60_000); return tab.run<boolean>(`window.pwLook('${SIDS[chat]}').atEnd`) }, { timeout: MIN, intervals: [700] }).toBe(true)
    if (stop.top) { await tab.wheel(chat, stop.top); await later(900) }
    return
  }
  const row = placeRow(chat, stop.turn, stop.which)
  let still = 0
  await expect.poll(async () => {
    const by = await tab.run<number | null>(`(() => { const b = ${boxAt(chat)}, r = b.querySelector('[data-message-id="${row}"]'); return r ? r.getBoundingClientRect().top - b.getBoundingClientRect().top - (${stop.top}) : null })()`)
    if (by !== null && Math.abs(by) < 3) return ++still
    still = 0
    const earlier = by === null && await tab.run<boolean>(`(() => { const b = ${boxAt(chat)}, k = b.querySelector('.session-show-earlier-btn'); if (b.scrollTop < 40 && k) { k.click(); return true } return false })()`)
    if (!earlier) await tab.wheel(chat, by ?? -4_000)
    return still
  }, { timeout: 2 * MIN, intervals: [450], message: `chat ${chat + 1} is read ${stop.name}` }).toBeGreaterThanOrEqual(2)
}

/** Scrolls a chat with the wheel to `px` over its end, as it stands now. */
async function readOverEnd(tab: Tab, chat: number, px: number): Promise<void> {
  await readAt(tab, chat, END)
  await later(900)
  await expect.poll(async () => {
    const gap = await tab.run<number>(`(() => { const b = ${boxAt(chat)}; return Math.round(b.scrollHeight - b.clientHeight - b.scrollTop) || 0 })()`)
    if (Math.abs(gap - px) >= 3) await tab.wheel(chat, gap - px)
    return Math.abs(gap - px)
  }, { timeout: MIN, intervals: [500], message: `chat ${chat + 1} is read ${px} px over its end` }).toBeLessThan(3)
}

/** This device has not shown these chats' question maps before: the room a map takes is not known until the chat's record comes. */
const mapsNotSeen = (tab: Tab) => tab.run(`localStorage.removeItem('walnut:thread-map-seen.v1')`)
const rowsDrawn = (tab: Tab) => expect.poll(() => tab.run<boolean>(`!window.firstPage && ${JSON.stringify(SIDS)}.every((s) => (window.pwLook?.(s)?.rows.length ?? 0) > 0)`).catch(() => false), { timeout: 2 * MIN, message: 'every chat has rows' }).toBe(true)
const letRecordsGo = () => { for (const goOn of records!.splice(0)) goOn(); records = null }
const mapsDrawn = (tab: Tab) => expect.poll(() => tab.run<boolean>(`document.querySelectorAll('.session-panel .session-history .thread-map').length === ${SIDS.length} && window.pwSeen.every((s) => performance.now() - s.grewAt > ${QUIET_MS})`), { timeout: 2 * MIN, message: 'every chat has its map and all its rows' }).toBe(true)
/** How far each chat's line stands now from where it was read, and how far each box is from its chat's end. */
const offNow = (tab: Tab) => tab.run<Array<number | null>>('window.pwSeen.map((s) => s.last === null ? null : Math.round(s.last * 10) / 10 || 0)')
const gapsNow = (tab: Tab) => tab.run<number[]>(`${JSON.stringify(SIDS)}.map((s) => { const b = document.querySelector('.session-panel[data-session-id="' + s + '"] .session-history'); return Math.round(b.scrollHeight - b.clientHeight - b.scrollTop) || 0 })`)

/** In the page: a chat's box, and the line across its middle, a table's or a block of code's too. */
const ACROSS = `const boxOf = (s) => document.querySelector('.session-panel[data-session-id="' + s + '"] .session-history'), BLOCKS = 'p, li, td, th, pre';
  const across = (box) => {
    const b = box.getBoundingClientRect(), style = getComputedStyle(box), middle = (b.top + parseFloat(style.paddingTop) + b.bottom - parseFloat(style.paddingBottom)) / 2;
    return [...box.querySelectorAll(BLOCKS)].find((e) => { const q = e.getBoundingClientRect(); return q.height > 0 && q.bottom > middle && !e.querySelector(BLOCKS) });
  }; `

/** Every chat has all its rows: none grew for four seconds. */
async function allRows(tab: Tab): Promise<void> {
  const tall = () => tab.run<string>(`${JSON.stringify(SIDS)}.map((s) => document.querySelector('.session-panel[data-session-id="' + s + '"] .session-history').scrollHeight).join()`)
  let was = '', still = 0
  await expect.poll(async () => { const now = await tall(); still = now === was ? still + 1 : 0; was = now; return still }, { timeout: 2 * MIN, intervals: [500], message: 'every chat has all its rows' }).toBeGreaterThanOrEqual(8)
}

/** Each chat's place is written down for the next load as it stands on screen now. */
const placesWritten = (tab: Tab) => expect.poll(() => tab.run<number>(`${JSON.stringify(SIDS)}.filter((s) => {
  const box = document.querySelector('.session-panel[data-session-id="' + s + '"] .session-history'), top = box.getBoundingClientRect().top;
  return Object.values(JSON.parse(localStorage.getItem('walnut:reading-place.v1:' + s) ?? '{}')).some((p) => p.rows.length > 0 && p.rows.every((r) => {
    const row = box.querySelector('[data-message-id="' + r.id + '"]');
    return row && Math.abs(row.getBoundingClientRect().top - top - r.top) < 1;
  }));
}).length`), { timeout: MIN, message: 'every place is written' }).toBe(SIDS.length)

/** What stands on screen now is what must stand there after the load. */
const leaves = (tab: Tab) => tab.run(`(() => { sessionStorage.setItem('pw-was', JSON.stringify(Object.fromEntries(${JSON.stringify(SIDS)}.map((s) => [s, window.pwLook(s)])))); window.firstPage = true })()`)

/** Behind another tab the page moves itself to another build, and is shown `shownAfter` ms after it began anew. */
async function movesItself(tab: Tab, shownAfter: number): Promise<void> {
  const other = await send('Target.createTarget', { url: 'about:blank' })
  await send('Target.activateTarget', { targetId: other.targetId })
  await expect.poll(() => tab.run<string>('document.visibilityState'), { timeout: 20_000, message: 'the browser itself counts the tab as hidden' }).toBe('hidden')
  await tab.run(`(() => { sessionStorage.setItem('pw-skew', '${11 * MIN}'); sessionStorage.setItem('pw-served', 'another-build') })()`)
  await expect.poll(() => tab.run<boolean>('window.firstPage === true').catch(() => true), { timeout: 5 * MIN, intervals: [100], message: 'the hidden tab moved itself' }).toBe(false)
  await later(shownAfter)
  await send('Target.activateTarget', { targetId: tab.target })
  await send('Target.closeTarget', { targetId: other.targetId })
}

/** Every frame painted since the page is in view showed each chat's row where the reader left it. */
async function stoodStill(tab: Tab, stops: Stop[]): Promise<void> {
  await expect.poll(() => tab.run<boolean>(`!window.firstPage && performance.now() - (window.pwShownAt ?? Infinity) > ${WATCH_MS} && window.pwSeen.every((s) => s.frames > 0 && performance.now() - s.grewAt > ${QUIET_MS})`).catch(() => false), { timeout: 2 * MIN, message: 'every chat has drawn its rows in view' }).toBe(true)
  const seen = await tab.run<Array<{ frames: number; off: Array<{ ms: number; px: number; rows: number; over: number }>; most: number; last: number | null; rows: number }>>('window.pwSeen')
  const said = seen.map((s, i) => `${stops[i]!.name}: ${s.frames} frames, ${s.off.length} off${s.off.length ? `, ${s.off.slice(0, 6).map((o) => `${o.px} px at ${o.ms} ms (${o.rows} rows, ${o.over} px over the view)`).join(', ')}` : ''}, at most ${s.most} px, last ${s.last}, ${s.rows} rows`)
  console.log(said.join('\n'))
  for (const [i, s] of seen.entries()) {
    expect.soft(s.frames, `${stops[i]!.name}: the reader's row was drawn`).toBeGreaterThan(0)
    expect.soft(s.off, `${stops[i]!.name}: every painted frame shows it where it was left`).toEqual([])
  }
}

/** The four chats' transcripts, in the order of SIDS. */
async function transcripts(): Promise<string[]> {
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  const dirs = [fixtureRoot, walnutHome, path.dirname(walnutHome)].map((root) => path.join(root, '.claude', 'projects')).filter((d) => fs.existsSync(d))
    .flatMap((d) => fs.readdirSync(d).map((name) => path.join(d, name)))
  return SIDS.map((sessionId) => {
    const file = dirs.map((d) => path.join(d, `${sessionId}.jsonl`)).find((f) => fs.existsSync(f))
    if (!file) throw new Error(`no transcript of ${sessionId}`)
    return file
  })
}

/**
 * Each case leaves the four chats as it found them: some add turns, and the server keeps the chats for the whole run.
 * A chat shows its last ten turns. Ten short ones added by the rounds before (`--repeat-each`, a retry) leave it 5,900 px
 * tall with no question loaded, where it cannot be scrolled 4,800 px over its end and has no map.
 */
let asFound: Array<{ file: string; bytes: number }> = []
test.beforeEach(async () => { asFound = (await transcripts()).map((file) => ({ file, bytes: fs.statSync(file).size })) })
test.afterEach(() => { for (const { file, bytes } of asFound) if (fs.statSync(file).size > bytes) fs.truncateSync(file, bytes) })

/** Each chat gets a turn at the end of its transcript, with `steps` calls before its answer. */
async function addTurn(steps = 0): Promise<void> {
  const turn = Date.now().toString(16).padStart(12, '0').slice(-12)
  for (const [i, file] of (await transcripts()).entries()) {
    const sessionId = SIDS[i]!
    const uuid = (k: number) => `0e5fc${i}${k.toString(16).padStart(2, '0')}-0000-4aaa-8bbb-${turn}`
    const line = (k: number, type: string, content: unknown) => `${JSON.stringify({ uuid: uuid(k), parentUuid: k ? uuid(k - 1) : null, sessionId, timestamp: new Date().toISOString(), type, message: { role: type, content } })}\n`
    const text = Array.from({ length: 8 }, (_, k) => `Late page ${k} is read after the older ones, and keeps its own slot until the next flush.`).join('\n\n')
    const calls = Array.from({ length: steps }, (_, k) => line(2 * k + 1, 'assistant', [{ type: 'tool_use', id: `toolu_late_${i}_${turn}_${k}`, name: 'Bash', input: { command: `count page ${k}` } }])
      + line(2 * k + 2, 'user', [{ type: 'tool_result', tool_use_id: `toolu_late_${i}_${turn}_${k}`, content: `page ${k} counted` }])).join('')
    fs.appendFileSync(file, line(0, 'user', 'And the pages that came late?') + calls + line(2 * steps + 1, 'assistant', [{ type: 'text', text }]))
  }
}

/** The turn is there, and the page is told of it. */
async function turnComes(tab: Tab, steps = 0): Promise<void> {
  await addTurn(steps)
  await tab.run(`(() => { for (const sessionId of ${JSON.stringify(SIDS)}) window.pwSocket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'session:batch-completed', data: { sessionId, messageIds: [] }, seq: Date.now() }) })) })()`)
}

const visitorOf = (state: unknown) => (state && typeof state === 'object' ? (state as { origins: Array<{ localStorage: Array<{ name: string; value: string }> }> }).origins.flatMap((o) => o.localStorage) : [])

for (const [name, shownAfter] of [['loaded anew in view', null], ['moved by itself and shown at once', 0], ['moved by itself and shown after 3 s', 3_000], ['moved by itself and shown after 25 s', 25_000]] as const) {
  test(`${name}, no painted frame shows the reader's line elsewhere`, async ({ baseURL, storageState }) => {
    const tab = await openHome(baseURL!, visitorOf(storageState))
    for (const [i, stop] of STOPS.entries()) await readAt(tab, i, stop)
    await later(2_500)
    await leaves(tab)
    if (shownAfter === null) await tab.reload()
    else await movesItself(tab, shownAfter)
    await stoodStill(tab, STOPS)
    await send('Target.closeTarget', { targetId: tab.target })
  })
}

// A chat loaded anew draws its last rows first, and the ones above them a step a frame. These go from inside those first
// rows (about 5,900 px here) to above them: near their edge the line is drawn, with less than a screen of rows over it.
test('at every distance from the end, across the edge of the rows drawn first, every painted frame shows the line being read where it was', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  await tab.run(`sessionStorage.setItem('pw-copy-first', '1')`)
  for (let from = 4_200; from < 6_000; from += 600) {
    const stops = SIDS.map((_, i) => ({ ...END, name: `${from + i * 150} px over the end` }))
    for (const i of stops.keys()) await readOverEnd(tab, i, from + i * 150)
    await placesWritten(tab)
    await leaves(tab)
    await tab.reload()
    await stoodStill(tab, stops)
  }
  await send('Target.closeTarget', { targetId: tab.target })
})

// A load brings the last 400 rows of each chat, this row among the first of them: what filled the view above it is on the server.
test('read where the rows a load brings begin, a chat is back at the line once the older rows over it came', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  for (const i of SIDS.keys()) await readAt(tab, i, stopAt(2, 'ask', 500 + i * 150))
  await placesWritten(tab)
  await leaves(tab)
  await tab.reload()
  await rowsDrawn(tab)
  await expect.poll(async () => (await offNow(tab)).every((px) => px !== null && Math.abs(px) <= STILL_PX), { timeout: MIN, message: 'every line is back where it was read' }).toBe(true)
  await allRows(tab)
  expect((await offNow(tab)).filter((px) => Math.abs(px ?? Infinity) > STILL_PX), 'and stays there').toEqual([])
  await send('Target.closeTarget', { targetId: tab.target })
})

// With an added turn as its last screen a chat hardly grows with its map, and is never too short: this one reads the chats as they are made.
test('read just over the end, a chat whose threads come seconds after its rows stands where it was read before they come and after', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  for (const i of SIDS.keys()) await readAt(tab, i, JUST_OVER_THE_END)
  await later(2_500)
  expect((await gapsNow(tab)).map((px) => px > 30), 'each is read a little over its end').toEqual([true, true, true, true])
  await leaves(tab)
  await mapsNotSeen(tab)
  await tab.recordsHeld()
  await tab.reload()
  // Its record brings a chat's threads, and with them the map beside its rows, which wraps them taller: until then the chat is shorter, and the top of the reader's row cannot stand where it stood.
  await rowsDrawn(tab)
  // Longer than a place is held for content that lands late (HOLD_LATE_MAX_MS), shorter than one waits for its rows (PENDING_MS).
  await later(12_000)
  expect(await tab.run<number>(`document.querySelectorAll('.session-panel .session-history .thread-map').length`), 'no map yet').toBe(0)
  const stands = async (when: string) => {
    const off = await offNow(tab)
    console.log(`${when}: ${(await gapsNow(tab)).join(', ')} px from the end, the line being read ${off.join(', ')} px off`)
    for (const [i, px] of off.entries()) expect.soft(Math.abs(px ?? Infinity), `${when}, chat ${i + 1}: the line being read stands where it was left`).toBeLessThanOrEqual(STILL_PX)
  }
  await stands('before its threads came')
  letRecordsGo()
  await mapsDrawn(tab)
  await stands('after its threads came')
  await send('Target.closeTarget', { targetId: tab.target })
})

test('its record seconds late, every painted frame of a chat loaded anew shows the line being read where it was', async ({ baseURL, storageState }) => {
  const over = [0, 50, 1_000, 2_700]
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  for (const [i, px] of over.entries()) await readOverEnd(tab, i, px)
  await later(2_500)
  await leaves(tab)
  await tab.recordsHeld()
  await tab.reload()
  await rowsDrawn(tab)
  await later(5_000)
  letRecordsGo()
  await mapsDrawn(tab)
  await stoodStill(tab, over.map((px) => ({ ...END, name: `${px} px over the end` })))
  await send('Target.closeTarget', { targetId: tab.target })
})

test('a map this device has not seen wraps the rows anew: a line kept from before the load stands, and one he scrolled to during it', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  for (const [i, px] of [50, 50, 1_000, 1_000].entries()) await readOverEnd(tab, i, px)
  await later(2_500)
  await leaves(tab)
  await mapsNotSeen(tab)
  await tab.recordsHeld()
  await tab.reload()
  await rowsDrawn(tab)
  // In the first two he goes on: up 300 px, back to the end, and up 50 px. The line under his eyes is not the one he passed on the way.
  for (const i of [0, 1]) await readOverEnd(tab, i, 50)
  await later(1_000)
  await tab.run(`window.pwReadsHere(${JSON.stringify(SIDS.slice(0, 2))})`)
  letRecordsGo()
  await mapsDrawn(tab)
  const off = await offNow(tab)
  console.log(`the line being read: ${off.join(', ')} px off; ${(await gapsNow(tab)).join(', ')} px from the end`)
  for (const [i, px] of off.entries()) expect.soft(Math.abs(px ?? Infinity), `chat ${i + 1}: ${i < 2 ? 'scrolled to during the load' : 'kept from before it'}`).toBeLessThanOrEqual(STILL_PX)
  await send('Target.closeTarget', { targetId: tab.target })
})

test('a long chat whose questions are all in rows not loaded is drawn without a map\'s room, and its text is wrapped once', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  await tab.run(`sessionStorage.setItem('pw-questions-far', '1')`)
  const rooms: string[][][] = []
  // It is remembered with a map: its questions were among its last rows until now. The first load finds they are not.
  for (let load = 0; load < 2; load++) {
    await leaves(tab)
    await tab.reload()
    await rowsDrawn(tab)
    await expect.poll(() => tab.run<boolean>(`window.pwSeen.every((s) => s.frames > 0 && performance.now() - s.grewAt > ${QUIET_MS})`), { timeout: 2 * MIN, message: 'every chat has its rows' }).toBe(true)
    rooms.push(await tab.run<string[][]>('window.pwSeen.map((s) => s.rooms)'))
  }
  console.log(`the room beside the rows, load by load: ${JSON.stringify(rooms)}`)
  expect(rooms[1]).toEqual(SIDS.map(() => ['no room']))
  await send('Target.closeTarget', { targetId: tab.target })
})

/** The review column takes its room from a full-screen chat, and only an open one has the chat draw the older rows its cards stand beside. */
for (const [name, shownAfter] of [['shown at once', 0], ['shown after 9 s', 9_000]] as const) {
  test(`a full-screen chat whose questions are all in rows over those a load brings has the room of its review column in every painted frame, ${name}`, async ({ baseURL, storageState }) => {
    const tab = await openHome(baseURL!, visitorOf(storageState))
    const panel = `document.querySelector('.session-panel[data-session-id="${SIDS[0]}"]')`, column = () => tab.run<string | null>(`${boxAt(0)}.getAttribute('data-review-sidebar')`)
    const near = stopAt(PLACE_TURNS - 1, 'ask', -10)
    for (const chat of [1, 2, 3]) await readAt(tab, chat, END)
    const press = async (full: boolean) => {
      await tab.run(`${panel}.querySelector('button[aria-label="${full ? 'Expand session to full screen' : 'Collapse session'}"]')?.click()`)
      await expect.poll(() => tab.run<boolean>(`${panel}.classList.contains('open-walnut-fullscreen')`)).toBe(full)
    }
    await press(true)
    // The passage a question was asked about, then on to the last rows.
    await readAt(tab, 0, stopAt(8, 'answer', 40))
    await expect.poll(column, { timeout: 30_000, message: 'the cards are beside the text' }).toBe('open')
    await readAt(tab, 0, near)
    await allRows(tab)
    await readAt(tab, 0, near)
    await placesWritten(tab)
    expect(await column()).toBe('open')
    const sides = await tab.run<string>(`(() => { const q = ${panel}.getBoundingClientRect(); return Math.round(q.left) + ' to ' + Math.round(q.right) })()`)
    await leaves(tab)
    await movesItself(tab, shownAfter)
    await stoodStill(tab, [near, END, END, END])
    expect(await tab.run<string[]>('window.pwSeen[0].sides'), 'the sheet is as wide as he left it, in every painted frame').toEqual([sides])
    expect(await column()).toBe('open')
    // The next case is not to begin in it.
    await press(false)
  })
}

test('a chat left with a card over it, which comes after its rows, is loaded anew with the line being read where it stood on the screen', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  for (const [i, px] of [50, 1_000, 2_700, 2_700].entries()) await readOverEnd(tab, i, px)
  // What a card over a chat does to its box: lower by the card's height. The page loaded anew has none yet.
  await tab.run(`${JSON.stringify(SIDS)}.forEach((s) => { const box = document.querySelector('.session-panel[data-session-id="' + s + '"] .session-history'), card = document.createElement('div'); card.style.cssText = 'flex: none; height: 126px'; box.before(card) })`)
  await later(1_500)
  /** Each line being read, and how high it stands on the screen. */
  const lines = await tab.run<Array<{ row: string; tag: string; words: string; nth: number; y: number; boxTop: number }>>(`(() => { ${ACROSS} return ${JSON.stringify(SIDS)}.map((s) => {
    const box = boxOf(s), line = across(box), row = line.closest('[data-message-id]')
    return { row: row.dataset.messageId, tag: line.tagName, words: line.textContent, nth: [...row.querySelectorAll(line.tagName)].filter((e) => e.textContent === line.textContent).indexOf(line), y: line.getBoundingClientRect().top, boxTop: box.getBoundingClientRect().top }
  }) })()`)
  await leaves(tab)
  await tab.reload()
  await rowsDrawn(tab)
  await mapsDrawn(tab)
  const now = await tab.run<Array<{ y: number; boxTop: number } | null>>(`(() => { ${ACROSS} return ${JSON.stringify(lines)}.map(({ row, tag, words, nth }, i) => {
    const box = boxOf(${JSON.stringify(SIDS)}[i])
    const line = [...(box.querySelector('[data-message-id="' + row + '"]')?.querySelectorAll(tag) ?? [])].filter((e) => e.textContent === words)[nth]
    return line ? { y: line.getBoundingClientRect().top, boxTop: box.getBoundingClientRect().top } : null
  }) })()`)
  console.log(`a card less over the chats: the boxes ${now.map((n, i) => Math.round((n?.boxTop ?? NaN) - lines[i]!.boxTop)).join(', ')} px, the line being read ${now.map((n, i) => Math.round((n?.y ?? NaN) - lines[i]!.y)).join(', ')} px off`)
  for (const [i, line] of lines.entries()) {
    expect(now[i]!.boxTop - line.boxTop, `chat ${i + 1}: its box stands the card's height up`).toBeCloseTo(-126, 0)
    expect.soft(Math.abs(now[i]!.y - line.y), `chat ${i + 1}: the line being read stands on the screen`).toBeLessThanOrEqual(STILL_PX)
  }
  await send('Target.closeTarget', { targetId: tab.target })
})

test('the map kept open beside the chats leaves the line being read in each where it was', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  // Each chat wide enough to hold the map beside its text.
  await tab.wide(3_600)
  await allRows(tab)
  for (const [i, px] of [50, 50, 1_000, 2_700].entries()) await readOverEnd(tab, i, px)
  await later(1_000)
  await leaves(tab)
  await tab.reload()
  await rowsDrawn(tab)
  await mapsDrawn(tab)
  // The line across the middle of each chat. The other cases watch the paragraph nearest the middle, which can stand
  // under it: the rows between the two wrap into more lines beside the map.
  await tab.run(`(() => { ${ACROSS} window.pwAcross = ${JSON.stringify(SIDS)}.map((s) => { const box = boxOf(s), line = across(box); return { box, line, top: line.getBoundingClientRect().top - box.getBoundingClientRect().top } }) })()`)
  const room = () => tab.run<string[]>(`${JSON.stringify(SIDS)}.map((s) => document.querySelector('.session-panel[data-session-id="' + s + '"] .session-history').dataset.threadMap)`)
  expect(await room()).toEqual(SIDS.map(() => 'rail'))
  try {
    await tab.run(`document.querySelector('.session-panel .thread-map-rail').click()`)
    await expect.poll(() => tab.run<boolean>(`(() => { const b = document.querySelector('.thread-map-keep'); b?.click(); return !!b })()`), { message: 'the map can be kept open' }).toBe(true)
    await expect.poll(async () => (await room()).filter((r) => r === 'panel').length, { message: 'the map stands beside every chat' }).toBe(SIDS.length)
    await later(1_500)
    const off = await tab.run<Array<number | null>>(`window.pwAcross.map(({ box, line, top }) => (line.isConnected ? Math.round((line.getBoundingClientRect().top - box.getBoundingClientRect().top - top) * 10) / 10 || 0 : null))`)
    console.log(`the map kept open: ${(await room()).join(', ')}; the line being read ${off.join(', ')} px off`)
    for (const [i, px] of off.entries()) expect.soft(Math.abs(px ?? Infinity), `chat ${i + 1}: the line being read stands`).toBeLessThanOrEqual(STILL_PX)
  } finally {
    await tab.run(`localStorage.removeItem('walnut:thread-map.v1')`)
    await send('Target.closeTarget', { targetId: tab.target })
  }
})

test('what comes only once the page is in view again leaves the reader\'s line where it was', async ({ baseURL, storageState }) => {
  const stops = [PICTURE, JUST_OVER_THE_END, PICTURE, JUST_OVER_THE_END]
  const tab = await openHome(baseURL!, visitorOf(storageState))
  for (const [i, stop] of stops.entries()) await readAt(tab, i, stop)
  await later(2_500)
  await leaves(tab)
  await movesItself(tab, 25_000)
  await stoodStill(tab, stops)
  await send('Target.closeTarget', { targetId: tab.target })
})

/** Another client sends each chat a message; its answer streams in, five paragraphs of it. */
async function answersStream(baseURL: string, tag: string): Promise<void> {
  const ws = new WebSocket(`${baseURL.replace(/^http/, 'ws')}/ws`)
  await new Promise((open, no) => { ws.addEventListener('open', open); ws.addEventListener('error', no) })
  const text = Array.from({ length: 5 }, (_, k) => `${tag} part ${k}: the late page is read after the older ones, and keeps its own slot until the next flush of the queue is done.`).join('\n\n')
  await Promise.all(SIDS.map((sessionId) => new Promise<void>((answered) => {
    const id = `${tag}-${sessionId}`
    ws.addEventListener('message', (e) => { if (String(e.data).includes(id)) answered() })
    ws.send(JSON.stringify({ type: 'req', id, method: 'session:send', payload: { sessionId, message: `MOCK_PERSIST_TURNS chunk-delay:40 stream-partial-say:${Buffer.from(text).toString('base64url')}` } }))
  })))
  ws.close()
}

/** What each chat shows in every frame painted from now on, `from` the page being shown again. */
const watchFrames = (tab: Tab, tag: string) => tab.run(`(() => { ${ACROSS}
  const chats = ${JSON.stringify(SIDS)}.map((s) => { const box = boxOf(s), line = across(box); return { box, line, top: line.getBoundingClientRect().top - box.getBoundingClientRect().top } })
  const seen = window.pwBack = []
  let on = false
  document.addEventListener('visibilitychange', () => { on = document.visibilityState === 'visible' }, { capture: true })
  const painted = new ResizeObserver(() => { painted.disconnect(); if (on && seen.length < 40) seen.push(chats.map(({ box, line, top }) => ({ gap: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop) || 0, top: Math.round(box.scrollTop), full: box.scrollHeight, has: box.textContent.includes('${tag} part 4'), off: line.isConnected ? Math.round(line.getBoundingClientRect().top - box.getBoundingClientRect().top - top) || 0 : null }))) })
  const frame = () => { requestAnimationFrame(frame); painted.observe(document.documentElement) }
  requestAnimationFrame(frame)
})()`)

// Hidden, a page draws none of what streams in, and draws it all as it shows again.
for (const times of [1, 3]) {
  test(`answers that streamed in while the page was hidden are there in its first frame, at the end for who reads the end (processor slowed ${times}x)`, async ({ baseURL, storageState }) => {
    const tab = await openHome(baseURL!, visitorOf(storageState))
    await allRows(tab)
    for (const [round, at] of [[0, 0, 0, 0], [0, 50, 1_000, 2_700]].entries()) {
      for (const [i, px] of at.entries()) { if (px) await readOverEnd(tab, i, px); else await readAt(tab, i, END) }
      await later(1_500)
      const tag = `Back ${times}-${round}`
      await watchFrames(tab, tag)
      await tab.slowed(times)
      const { targetId: other } = await send('Target.createTarget', { url: 'about:blank' })
      await send('Target.activateTarget', { targetId: other })
      await expect.poll(() => tab.run<string>('document.visibilityState'), { message: 'the page is hidden' }).toBe('hidden')
      await answersStream(baseURL!, tag)
      // The answer is five paragraphs, a word every 40 ms, and the turn then ends.
      await later(12_000)
      await send('Target.activateTarget', { targetId: tab.target })
      await send('Target.closeTarget', { targetId: other })
      await expect.poll(() => tab.run<number>('window.pwBack.length'), { timeout: MIN, message: 'the page is painted again' }).toBeGreaterThanOrEqual(20)
      await tab.slowed(1)
      const frames = await tab.run<Array<Array<{ gap: number; top: number; full: number; has: boolean; off: number | null }>>>('window.pwBack')
      for (const [i, px] of at.entries()) {
        const all = frames.map((f) => f[i]!), last = all.at(-1)!
        // At the end: where its last frame has it, the answer drawn. Above it: the line stands.
        const wrong = all.filter((f) => (px ? f.off !== null && Math.abs(f.off) > STILL_PX : !f.has || f.gap > STILL_PX))
        console.log(`slowed ${times}x, ${px} px over the end: ${all.length} frames, ${wrong.length} wrong; the first ${JSON.stringify(all[0])}, the last ${JSON.stringify(last)}`)
        expect.soft(last.has, `${px} px over the end: the answer is drawn`).toBe(true)
        expect.soft(wrong, `${px} px over the end: every painted frame is right`).toEqual([])
      }
    }
    await send('Target.closeTarget', { targetId: tab.target })
  })
}

test('read in two windows, each comes back to its own place', async ({ baseURL, storageState }) => {
  const stops = [...STOPS.slice(1), STOPS[1]!]
  const tab = await openHome(baseURL!, visitorOf(storageState))
  for (const [i, stop] of stops.entries()) await readAt(tab, i, stop)
  const twin = await openHome(baseURL!, [])
  await later(5_000)
  for (const i of stops.keys()) await twin.wheel(i, -700)
  await later(1_500)
  await send('Target.closeTarget', { targetId: twin.target })
  await send('Target.activateTarget', { targetId: tab.target })
  await later(1_000)
  await leaves(tab)
  await tab.reload()
  await stoodStill(tab, stops)
  await send('Target.closeTarget', { targetId: tab.target })
})

// From here on some cases add a turn to every chat; it is taken off again after each (asFound).
test('what moved the chat after the last reader scroll is in the place the page keeps', async ({ baseURL, storageState }) => {
  const stops = [JUST_OVER_THE_END, PICTURE, JUST_OVER_THE_END, PICTURE]
  const tab = await openHome(baseURL!, visitorOf(storageState), true)
  for (const [i, stop] of stops.entries()) await readAt(tab, i, stop)
  await turnComes(tab)
  await later(SLOW_PICTURE_MS + 4_000)
  await tab.picturesInTime()
  await leaves(tab)
  await tab.reload()
  await stoodStill(tab, stops)
  await send('Target.closeTarget', { targetId: tab.target })
})

// Read 50 px over the end and loaded anew, a chat follows its end again by the reader's own way down and by nothing else. The wheel
// tells the chat of itself; a drag of its scrollbar and a key on the page it hears of by its scrolls alone (down-by-hand.ts).
test('taken to its end by the scrollbar, a key or the wheel, a chat follows its end again', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  // A part of a pixel past its end rounds to -0, which the browser's protocol sends as no number.
  const gap = (i: number) => tab.run<number>(`(() => { const b = ${boxAt(i)}; return Math.round(b.scrollHeight - b.clientHeight - b.scrollTop) || 0 })()`)
  const gaps = async () => [await gap(0), await gap(1), await gap(2), await gap(3)]
  // Every row is there before the reading: what comes above a chat just scrolled up counts for the way down (follow-resume.ts `leftAt`).
  await allRows(tab)
  for (const i of SIDS.keys()) await readAt(tab, i, JUST_OVER_THE_END)
  await later(2_500)
  expect((await gaps()).map((px) => px > 30), 'each is read a little over its end').toEqual([true, true, true, true])
  await leaves(tab)
  await tab.reload()
  await expect.poll(() => tab.run<boolean>(`!window.firstPage && window.pwSeen.every((s) => s.frames > 0 && performance.now() - s.grewAt > ${QUIET_MS})`).catch(() => false), { timeout: 2 * MIN, message: 'every chat has drawn its rows' }).toBe(true)
  await later(2_000)
  expect((await gaps()).map((px) => px > 30), 'and stands there after the load').toEqual([true, true, true, true])

  // The composer lies over the foot of the chat, and in a chat this long over all of the scrollbar's thumb at the end. The
  // column's divider lies over the scrollbar's outer half.
  await tab.run(`document.head.insertAdjacentHTML('beforeend', '<style>.session-panel-input, .session-panel-input * { pointer-events: none !important }</style>')`)
  const bar = await tab.run<{ x: number; y: number }>(`(() => {
    const b = ${boxAt(0)}, r = b.getBoundingClientRect(), wide = b.offsetWidth - b.clientWidth
    const thumb = Math.max(20, b.clientHeight * b.clientHeight / b.scrollHeight)
    return { x: r.right - wide + 1, y: r.top + b.scrollTop / (b.scrollHeight - b.clientHeight) * (b.clientHeight - thumb) + thumb / 2 }
  })()`)
  await tab.press(bar.x, bar.y, 40)
  await expect.poll(() => gap(0), { message: 'the scrollbar took it to its end' }).toBeLessThanOrEqual(2)

  // A click on its words leaves the focus on the page, and the page's key scrolls the box clicked last.
  const words = await tab.run<{ x: number; y: number }>(`(() => { const b = ${boxAt(1)}.getBoundingClientRect(); for (const p of ${boxAt(1)}.querySelectorAll('p')) { const r = p.getBoundingClientRect(); if (r.top > b.top + 200 && r.bottom < b.bottom - 300 && !p.querySelector('a, button, code')) return { x: r.left + 12, y: r.top + 8 } } return null })()`)
  await tab.press(words.x, words.y)
  expect(await tab.run<string>('document.activeElement.tagName')).toBe('BODY')
  await tab.key('End')
  await expect.poll(() => gap(1), { message: 'the key took it to its end' }).toBeLessThanOrEqual(2)

  await tab.wheel(2, 400)
  await expect.poll(() => gap(2), { message: 'the wheel took it to its end' }).toBeLessThanOrEqual(2)

  await later(1_000)
  await turnComes(tab)
  await expect.poll(() => gap(3), { timeout: 30_000, message: 'the turn is drawn under the chat left where it was' }).toBeGreaterThan(200)
  await later(3_000)
  const ends = (await gaps()).slice(0, 3)
  console.log(`after the turn: ${ends.join(', ')} px from the end, the chat left alone ${await gap(3)}`)
  expect(ends.map((px) => px <= 2), 'by the scrollbar, the key, the wheel').toEqual([true, true, true])
  await send('Target.closeTarget', { targetId: tab.target })
})

test('read a little over its end, a chat whose earlier rows are drawn on a busy page is not taken to its end', async ({ baseURL, storageState }) => {
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  await leaves(tab)
  await mapsNotSeen(tab)
  await tab.recordsHeld()
  await tab.reload()
  await rowsDrawn(tab)
  for (const i of SIDS.keys()) await readOverEnd(tab, i, 50)
  await later(1_000)
  await tab.run(`(() => { window.pwReadsHere(${JSON.stringify(SIDS)}); window.pwScrollsToldLate = 400 })()`)
  letRecordsGo()
  await mapsDrawn(tab)
  const off = await offNow(tab), gaps = await gapsNow(tab)
  console.log(`after its rows came: ${off.join(', ')} px off, ${gaps.join(', ')} px from the end`)
  for (const [i, px] of off.entries()) expect.soft(Math.abs(px ?? Infinity), `chat ${i + 1}: the line being read stands`).toBeLessThanOrEqual(STILL_PX)
  await turnComes(tab)
  await expect.poll(async () => Math.min(...await gapsNow(tab)), { timeout: 30_000, message: 'the turn is drawn under every chat, and none follows it' }).toBeGreaterThan(200)
  await later(3_000)
  for (const [i, px] of (await offNow(tab)).entries()) expect.soft(Math.abs(px ?? Infinity), `chat ${i + 1}: and after a turn came`).toBeLessThanOrEqual(STILL_PX)
  await send('Target.closeTarget', { targetId: tab.target })
})

// Last: the turn stays in these chats. Its calls draw as one shut line, so the rows a load draws first hold little but the answer.
test('the answer of a turn of a hundred steps, read with what was asked in view over it, stands still in every painted frame of a load', async ({ baseURL, storageState }) => {
  const stops = [100, 250, 400, 550].map((px) => ({ ...END, name: `${px} px over the end`, top: px }))
  const tab = await openHome(baseURL!, visitorOf(storageState))
  await allRows(tab)
  const ends = () => tab.run<string[]>(`${JSON.stringify(SIDS)}.map((s) => [...document.querySelectorAll('.session-panel[data-session-id="' + s + '"] .session-history [data-message-id]')].at(-1).dataset.messageId)`)
  const before = await ends()
  await turnComes(tab, 100)
  await expect.poll(async () => (await ends()).filter((id, i) => id !== before[i]).length, { timeout: MIN, message: 'every chat has the new answer' }).toBe(SIDS.length)
  await allRows(tab)
  for (const [i, stop] of stops.entries()) await readOverEnd(tab, i, stop.top)
  await placesWritten(tab)
  await tab.run(`sessionStorage.setItem('pw-copy-first', '1')`)
  await leaves(tab)
  await tab.reload()
  await stoodStill(tab, stops)
  await send('Target.closeTarget', { targetId: tab.target })
})
