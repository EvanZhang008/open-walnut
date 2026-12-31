/**
 * An open draws the rows near the reader and rests (older-rows-rest.ts): the rest of the turn window
 * comes as the reader scrolls up to it, and is never something they notice.
 *
 *  - The open is over: its "current" row (session-open-latency.ts) is written with rows still owed.
 *  - Open and still: a few heights of the chat stand above what is on screen, not the whole window,
 *    and nothing more is drawn while nobody scrolls. Drawing it all at every open was most of the
 *    time until the chat's rows stood still, and hundreds of rows nobody had asked to see.
 *  - Scrolling up without a stop, faster than a hand wheels (240 px a frame is 14,000 px a second):
 *    every row of the window goes by. In no frame is the box at its top with rows still owed, bare
 *    of words, or moved against the wheel.
 *  - Stopping near the end of what is drawn: the rows that come above move the line on screen by
 *    nothing, in any painted frame.
 *  - What went by the drawn rows alone still reaches all of them: one press of Home or Cmd+Up
 *    is at the window's first row, and the find bar over no chat in particular finds a word there.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockSession, open } from './mock-session-harness'
import { findChord } from './find-chord'
import { at, pinExperiment } from './chat-late-growth-helpers'

type Row = Record<string, unknown>
const TURNS = 10
const SAID = 34
/** Ten turns, each a question, a step and long answers: some 350 rows, all of them the window's. */
function rows(): Row[] {
  const out: Row[] = []
  let n = 0
  const words = (k: number) => Array.from({ length: 1 + (k % 4) }, (_, i) => `RA ${k}.${i} the bed by the fence gets its water before noon, and the netting stays on until the last week of the month.`).join('\n\n')
  for (let t = 0; t < TURNS; t++) {
    out.push({ role: 'user', text: `RA_ASK ${t} which bed is next?`, msgId: `u${++n}`, timestamp: at(n) })
    for (let k = 0; k < SAID; k++) out.push({ role: 'assistant', text: words(++n), msgId: `a${n}`, timestamp: at(n) })
  }
  return out
}
const ALL = TURNS * (SAID + 1)

async function opened(page: Page): Promise<Locator> {
  const current = page.waitForEvent('console', { predicate: (m) => m.text().includes('[session-open] current '), timeout: 90_000 })
  await pinExperiment(page, true, { chat_render_window_bound: true })
  await mockSession(page, rows(), 'idle')
  const hist = await open(page)
  await expect(hist).toContainText(`RA_ASK ${TURNS - 1}`, { timeout: 60_000 })
  await still(hist)
  // The open is over for the page too: what it owes above keeps nothing waiting.
  await current
  return hist
}
/** The window's first question, drawn as its own row (the prompt card above the rows shows its words too). */
const oldest = (hist: Locator) => hist.locator('.session-msg-user:not(.session-initial-prompt)').filter({ hasText: 'RA_ASK 0 ' })
const drawn = (hist: Locator) => hist.evaluate((b) => b.querySelectorAll('p').length)
/** The box's content has kept its height and its row count for 40 frames. */
const still = (hist: Locator) => hist.evaluate((b) => new Promise<void>((done) => {
  let was = '', same = 0
  const on = () => { const is = `${b.scrollHeight} ${b.querySelectorAll('p').length}`; same = is === was ? same + 1 : 0; was = is; if (same < 40) requestAnimationFrame(on); else done() }
  on()
}))
const over = async (page: Page, hist: Locator) => { const b = (await hist.boundingBox())!; await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2) }

test('an open draws a few heights above what is on screen, and no more while nobody scrolls', async ({ page }) => {
  test.setTimeout(180_000)
  const hist = await opened(page)
  const is = await hist.evaluate((b) => ({ above: b.scrollTop / b.clientHeight, end: b.scrollHeight - b.scrollTop - b.clientHeight }))
  expect(is.end, 'at the newest message').toBeLessThanOrEqual(2)
  expect(is.above, 'heights of the box ready above it').toBeGreaterThan(2.5)
  await expect(oldest(hist), 'the oldest turns wait').toHaveCount(0)
  const count = await drawn(hist)
  await still(hist)
  expect(await drawn(hist)).toBe(count)
})

for (const tick of [120, 240]) test(`scrolling up without a stop, ${tick} px a frame: every row goes by, never the top of a part, a bare box or a step back`, async ({ page }) => {
  test.setTimeout(240_000)
  const hist = await opened(page)
  await over(page, hist)
  await hist.evaluate((b) => {
    const w = window as unknown as { __ra: { frames: number; bare: number; back: number; wall: number; seen: Set<string>; stop: boolean } }
    const s = w.__ra = { frames: 0, bare: 0, back: 0, wall: 0, seen: new Set<string>(), stop: false }
    let line: HTMLElement | null = null, was = 0
    const speck = document.body.appendChild(document.createElement('i'))
    speck.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden'
    // Read where a frame ends: a ResizeObserver made last runs after the chat's own.
    const ro = new ResizeObserver(() => {
      if (s.stop) { ro.disconnect(); speck.remove(); return }
      s.frames++
      const r = b.getBoundingClientRect()
      const inView = [...b.querySelectorAll('p')].filter((p) => { const q = p.getBoundingClientRect(); return q.bottom > r.top + 90 && q.top < r.bottom - 90 })
      if (!inView.length) s.bare++
      for (const p of inView) s.seen.add(/^RA(_ASK)? [\d.]+/.exec(p.textContent ?? '')?.[0] ?? '')
      // The wheel only goes up, so a line on screen only goes down.
      if (line?.isConnected) s.back = Math.max(s.back, was - line.getBoundingClientRect().top)
      if (b.scrollTop <= 0 && b.querySelector('.session-show-earlier-btn')) s.wall++
      line = inView[Math.floor(inView.length / 2)] ?? null
      was = line?.getBoundingClientRect().top ?? 0
      requestAnimationFrame(() => { speck.style.width = `${1 + (s.frames % 2)}px` })
    })
    ro.observe(speck)
  })
  const first = async () => await oldest(hist).count() > 0 && hist.evaluate((b) => b.scrollTop <= 0)
  for (let i = 0; i < 4_000 && !(i % 20 === 0 && await first()); i++) {
    await page.mouse.wheel(0, -tick)
    // A tick a frame, on a slow machine too: the speed is the page's own, not the runner's.
    await hist.evaluate(() => new Promise(requestAnimationFrame))
  }
  expect(await first(), 'the first turn is reached').toBe(true)
  const s = await page.evaluate(() => { const s = (window as unknown as { __ra: { frames: number; bare: number; back: number; wall: number; seen: Set<string>; stop: boolean } }).__ra; s.stop = true; return { ...s, seen: s.seen.size } })
  console.log(`[rests above] ${tick} ${JSON.stringify(s)}`)
  expect(s.bare, 'frames with no words in the box').toBe(0)
  expect(Math.round(s.back), 'px a line went against the wheel').toBeLessThanOrEqual(1)
  expect(s.wall, 'frames at the top with rows still owed').toBe(0)
  expect(await drawn(hist)).toBeGreaterThan(ALL)
})

test('he stops near the end of what is drawn: the rows that come above move nothing he looks at', async ({ page }) => {
  test.setTimeout(240_000)
  const hist = await opened(page)
  await over(page, hist)
  const before = await drawn(hist)
  await hist.evaluate((b) => {
    const w = window as unknown as { __ra: { far: number; stop: boolean } }
    const s = w.__ra = { far: 0, stop: false }
    let line: HTMLElement | null = null, was = 0, top = -1, quiet = 0
    const speck = document.body.appendChild(document.createElement('i'))
    speck.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden'
    let since = 0
    b.addEventListener('wheel', () => { since = 0; line = null }, { passive: true })
    let n = 0
    const ro = new ResizeObserver(() => {
      if (s.stop) { ro.disconnect(); speck.remove(); return }
      // The last tick's scroll has come to rest: from here on nothing is his doing.
      since++; quiet = b.scrollTop === top ? quiet + 1 : 0; top = b.scrollTop
      if (!line && since > 6 && quiet >= 2) {
        const r = b.getBoundingClientRect()
        line = [...b.querySelectorAll('p')].find((p) => p.getBoundingClientRect().bottom > r.top + r.height / 2) ?? null
        was = line?.getBoundingClientRect().top ?? 0
      } else if (line) s.far = Math.max(s.far, line.isConnected ? Math.abs(line.getBoundingClientRect().top - was) : 9999)
      requestAnimationFrame(() => { speck.style.width = `${1 + (n++ % 2)}px` })
    })
    ro.observe(speck)
  })
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -240)
    await still(hist)
  }
  expect(await drawn(hist), 'rows came while he read').toBeGreaterThan(before)
  expect(Math.round((await page.evaluate(() => (window as unknown as { __ra: { far: number } }).__ra)).far), 'px the line he read was painted elsewhere').toBeLessThanOrEqual(1)
})

for (const key of ['Home', 'Meta+ArrowUp']) test(`one press of ${key} is at the window's first row`, async ({ page }) => {
  test.setTimeout(180_000)
  const hist = await opened(page)
  await over(page, hist)
  // The box he last touched takes the key.
  await page.mouse.wheel(0, -60)
  await still(hist)
  await page.keyboard.press(key)
  await expect(oldest(hist)).toBeInViewport({ timeout: 10_000 })
  await still(hist)
  await expect(oldest(hist)).toBeInViewport()
  expect(await hist.evaluate((b) => b.scrollTop)).toBe(0)
  await expect(hist.locator('.session-show-earlier-btn')).toHaveCount(0)
})

test('the find bar, opened with no press in the chat, finds a word of a row that was not drawn', async ({ page }) => {
  test.setTimeout(180_000)
  const hist = await opened(page)
  await expect(oldest(hist)).toHaveCount(0)
  await findChord(page)
  await expect(page.locator('.page-find')).toBeVisible()
  await page.keyboard.type('RA_ASK 1 which')
  await expect(page.locator('.page-find .fv-search-count')).toHaveText('1 match', { timeout: 20_000 })
  expect(await hist.evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight), 'typing moves nothing').toBeLessThanOrEqual(2)
})
