/**
 * Home, hidden behind another page, comes back as it was left: each chat column where its reader
 * was, the same row at the top of the box.
 *
 * In either engine nothing of hidden Home is read while it is away (useScrollAnchor,
 * SessionChatHistory). That must cost nothing he sees: the boxes keep their
 * scroll places, in both engines (the Mac app is WebKit).
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerConfig, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { wheelSeenByPage } from './wheel-seen'

test.use({ viewport: { width: 1600, height: 900 } })

const SID = HEAVY_HOME_SESSIONS[0]
const BOX = `.main-page-session-column[data-column-id="${SID}"] .session-history`

/** The box's scroll place and the message row at its top edge. */
const placeOf = (page: Page) => page.locator(BOX).evaluate((box) => {
  const top = box.getBoundingClientRect().top
  const row = [...box.querySelectorAll<HTMLElement>('[data-msg-index]')].find((r) => r.getBoundingClientRect().bottom > top + 1)
  return { scrollTop: Math.round(box.scrollTop), row: row?.dataset.msgIndex ?? null, offset: row ? Math.round(row.getBoundingClientRect().top - top) : null }
})

/** Every scroll write inside Home that asks to move its box farther than the box's whole content
 *  is tall: a place read in one place on the page and put back in another (hidden Home is moved
 *  about 100,000 px off the window, utils/home-away.ts). No such write is right. Installed before
 *  the page loads; read with farScrollWrites. It sees scrollTop writes only (not scrollTo, scrollBy
 *  or scrollIntoView), and a chat shorter than Home's move (this fixture's are about 19,000 px). */
async function watchFarScrollWrites(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const far: string[] = []
    ;(window as unknown as { __farScrollWrites: string[] }).__farScrollWrites = far
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get() { return desc.get!.call(this) },
      set(v: number) {
        const from = desc.get!.call(this) as number
        if ((this as Element).closest?.('.main-page-wrapper') && Math.abs(v - from) > (this as Element).scrollHeight) {
          far.push(`${(this as Element).className}: ${Math.round(from)} -> ${Math.round(v)} (content ${(this as Element).scrollHeight}) ${(new Error().stack ?? '').split('\n').slice(2, 5).join(' < ')}`)
        }
        desc.set!.call(this, v)
      },
    })
  })
}
const farScrollWrites = (page: Page) => page.evaluate(() => (window as unknown as { __farScrollWrites?: string[] }).__farScrollWrites ?? [])

/** Read once the chat's window stops growing: a step a frame adds rows above the reader while the
 *  box is still (SessionChatHistory), and after a scroll up it goes on for seconds in WebKit. Each
 *  step holds the reader's row where it was and moves scrollTop by the rows it added (2026-12-11 on
 *  a dev host, with no page switch at all: 9,524 to 13,134 in 1.5 s, row 329 at -1175 both times),
 *  so a place read before it ends is not the place the chat comes back to, whatever the switch did. */
async function grown(page: Page): Promise<void> {
  const size = () => page.locator(BOX).evaluate((box) => `${box.querySelectorAll('[data-msg-index]').length}:${box.scrollHeight}`)
  await expect.poll(async () => {
    const a = await size()
    await page.waitForTimeout(1_500)
    return (await size()) === a
  }, { timeout: 60_000, intervals: [0], message: 'the chat\'s window stopped growing' }).toBe(true)
}

test('a Home chat scrolled up keeps its place and its top row through a visit to Org', async ({ page }) => {
  test.setTimeout(150_000)
  await watchFarScrollWrites(page)
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  const box = page.locator(BOX)
  // Its window fully drawn first (it grows a step a frame), then read from part way up, as a person does.
  await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
  await page.waitForTimeout(2_000)
  await box.hover()
  for (let i = 0; i < 6; i++) { await wheelSeenByPage(page, 0, -900); await page.waitForTimeout(150) }
  await page.waitForTimeout(800)
  await grown(page)
  const before = await placeOf(page)
  expect(before.row, 'a row is at the top of the box').not.toBeNull()
  expect(before.scrollTop, 'the reader is part way up').toBeGreaterThan(1_000)

  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(box).toBeInViewport({ timeout: 30_000 })
  await page.waitForTimeout(800)

  const after = await placeOf(page)
  expect(after, `before: ${JSON.stringify(before)}`).toEqual(before)
  expect(await farScrollWrites(page)).toEqual([])
})

// A switch while the chat's window still grows: the steps that commit while Home is away hold the
// reader's row by its place in the box, so a box of hidden Home must measure what it does on show.
// Drawn at no size (scale(0)) every box there measured 0: 2026-12-11 in WebKit, every experiment
// on, row 361 at -331 came back as row 345 at -618. With the experiments off or all on (in WebKit
// the Mac app's own passes run too: this engine names itself as the Mac app).
for (const every of [false, true]) {
  test(`a Home chat keeps its top row through visits to Org made while its window grows, measured true while away${every ? ', every experiment on' : ''}`, async ({ page, browserName }) => {
    test.setTimeout(240_000)
    if (every) await answerConfig(page, { experimental: { every_experiment: true } })
    await watchFarScrollWrites(page)
    await serveProductionBundle(page)
    await isolateUiPrefs(page)
    await seedColumns(page, [SID])
    await loadHome(page)
    await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
    const box = page.locator(BOX)
    await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
    type At = { row: string | null; offset: number | null }
    const places: Array<{ before: At; away: At; back: At; rows: [number, number] }> = []
    for (let round = 0; round < 3; round++) {
      await box.hover()
      for (let i = 0; i < 3; i++) { await wheelSeenByPage(page, 0, -900); await page.waitForTimeout(120) }
      // Once the wheel has landed, which on a busy host can take a few hundred ms (the row at the
      // top stays put over 600 ms; a growth step moves only scrollTop): steps are under way still,
      // each after the 150 ms quiet that follows a scroll.
      let before = await placeOf(page)
      let still = 0
      await expect.poll(async () => {
        await page.waitForTimeout(200)
        const now = await placeOf(page)
        still = now.row === before.row && now.offset === before.offset ? still + 1 : 0
        before = now
        return still >= 3
      }, { timeout: 20_000, intervals: [0], message: 'the wheel landed' }).toBe(true)
      const growing = await box.evaluate((el) => el.querySelectorAll('[data-msg-index]').length)
      await page.getByTestId('sidebar-org').click()
      await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(1)
      // Read in hidden Home: its row at its place, as on show.
      const away = await placeOf(page)
      await page.waitForTimeout(800)
      await page.locator('.sidebar-home-group a[href="/"]').click()
      await expect(box).toBeInViewport({ timeout: 30_000 })
      // The steps go on once Home shows, each holding the row: read where they end.
      await grown(page)
      const back = await placeOf(page)
      const grew = await box.evaluate((el) => el.querySelectorAll('[data-msg-index]').length)
      places.push({ before: { row: before.row, offset: before.offset }, away: { row: away.row, offset: away.offset }, back: { row: back.row, offset: back.offset }, rows: [growing, grew] })
    }
    // The switch met a growing window at least once: rows came after it. In WebKit the steps go on
    // for seconds after a scroll, so a switch always meets them; in Chromium they can be done by the
    // time the wheel has landed on a loaded host, and the rounds then check the measures alone.
    const grewAcross = places.some((p) => p.rows[1] > p.rows[0])
    if (browserName === 'webkit') expect(grewAcross, JSON.stringify(places)).toBe(true)
    else if (!grewAcross) test.info().annotations.push({ type: 'growth', description: `no switch met a growing window: ${JSON.stringify(places)}` })
    for (const p of places) {
      expect(p.away, `measured in hidden Home: ${JSON.stringify(places)}`).toEqual(p.before)
      expect(p.back, JSON.stringify(places)).toEqual(p.before)
    }
    expect(await farScrollWrites(page)).toEqual([])
  })
}

// A release pass (release-offscreen-layers.ts; this engine names itself as the Mac app, where the
// pass runs) takes rows out for a frame and puts them back, holding the reader's row. One that took
// its rows while Home was away and put them back once it showed moved the box by the whole distance
// Home is moved off the window, to its end: 2026-12-12 in WebKit, row 361 at -1201 came back as row
// 377 at -1259, the box's bottom, in about one run in twenty of the test above (the frames after a
// click to Home wait for its show to commit, 540 ms there). Here the page's frames are held from the
// moment the pass takes its rows out while Home is away, and let go as Home shows (before any
// scroll, which would end the pass with its place left alone), so that order comes every time.
test('a release pass that takes its rows out while Home is away puts them back after it shows, and the reader keeps their row', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'the release pass runs only in the Mac app\'s engine')
  test.setTimeout(240_000)
  await page.addInitScript((box) => {
    const w = window as unknown as { __framesHeld: boolean; __passAway: number; __letGo: number; __outBefore: number; __outAfter: number; __threw: string[] }
    const raf = window.requestAnimationFrame.bind(window)
    const caf = window.cancelAnimationFrame.bind(window)
    type Frame = { id: number; cb: FrameRequestCallback }
    const held: Frame[] = []
    // A frame cancelled while it waits never runs, as with the browser's own.
    const cancelled = new Set<number>()
    w.__framesHeld = false
    w.__passAway = 0
    w.__letGo = 0
    w.__outBefore = -1
    w.__outAfter = -1
    w.__threw = []
    // While the held frames are let go, the frames they ask for are taken too and come right after
    // them, one deep (the pass's second frame, which puts its rows back); the frame after that comes
    // as frames do. Never run inside the request itself: the app's own frame census wraps each one.
    let letting = 0
    let nextSoon = -1
    const soon: Frame[] = []
    window.requestAnimationFrame = (cb) => {
      if (letting === 1) { const id = nextSoon--; soon.push({ id, cb }); return id }
      const id = raf((t) => { if (w.__framesHeld) held.push({ id, cb }); else cb(t) })
      return id
    }
    window.cancelAnimationFrame = (id) => { cancelled.add(id); if (id > 0) caf(id) }
    const run = ({ id, cb }: Frame) => {
      if (cancelled.has(id)) return
      try { cb(performance.now()) } catch (e) { w.__threw.push(String((e as Error)?.stack ?? e).split('\n').slice(0, 3).join(' < ')) }
    }
    const outNow = () => document.querySelector(box)?.querySelectorAll('[data-layer-release]').length ?? -1
    const letGo = () => {
      // No scroll event comes inside this microtask: rows out now are put back by the pass's own frame.
      w.__outBefore = outNow()
      w.__framesHeld = false
      w.__letGo++
      letting = 1
      for (const f of held.splice(0)) run(f)
      letting = 2
      for (const f of soon.splice(0)) run(f)
      letting = 0
      w.__outAfter = outNow()
    }
    new MutationObserver((records) => {
      const wrapper = document.querySelector('.main-page-wrapper-hidden')
      if (w.__framesHeld || !wrapper) return
      if (!records.some((r) => (r.target as Element).hasAttribute('data-layer-release') && !!(r.target as Element).closest(box))) return
      w.__framesHeld = true
      w.__passAway++
      // Let go as Home shows: in the commit that shows it, before a frame (and its scroll events) comes.
      const shown = new MutationObserver(() => { if (!wrapper.classList.contains('main-page-wrapper-hidden')) { shown.disconnect(); letGo() } })
      shown.observe(wrapper, { attributes: true, attributeFilter: ['class'] })
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-layer-release'] })
  }, BOX)
  await watchFarScrollWrites(page)
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  const box = page.locator(BOX)
  await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
  const caught = () => page.evaluate(() => (window as unknown as { __passAway: number }).__passAway)
  const home = page.locator('.sidebar-home-group a[href="/"]')
  let checked = 0
  let letGoSeen = 0
  for (let round = 0; round < 5 && checked === 0; round++) {
    await box.hover()
    for (let i = 0; i < 3; i++) { await wheelSeenByPage(page, 0, -900); await page.waitForTimeout(120) }
    // Once the wheel has landed (as above): the steps are under way, and the rows they draw ask
    // for a pass 1.5 s later, which comes while Home is away.
    let before = await placeOf(page)
    let still = 0
    await expect.poll(async () => {
      await page.waitForTimeout(200)
      const now = await placeOf(page)
      still = now.row === before.row && now.offset === before.offset ? still + 1 : 0
      before = now
      return still >= 3
    }, { timeout: 20_000, intervals: [0], message: 'the wheel landed' }).toBe(true)
    await page.getByTestId('sidebar-org').click()
    await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
    await expect.poll(caught, { timeout: 8_000 }).toBeGreaterThan(0).catch(() => undefined)
    await home.click()
    await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(0)
    // Whether a pass took its rows while Home was away, and its frames went as Home showed: read
    // once Home shows, so a pass that took them after the wait above counts too.
    const gone = await page.evaluate(() => { const w = window as unknown as { __letGo: number; __outBefore: number; __outAfter: number; __threw: string[] }; return { letGo: w.__letGo, outBefore: w.__outBefore, outAfter: w.__outAfter, threw: w.__threw } })
    await expect(box).toBeInViewport({ timeout: 30_000 })
    await grown(page)
    // Not this round's to check: no pass took rows while Home was away, or its rows were back
    // before Home showed (a scroll of the box while away ends a pass with its place left alone: a
    // growth step that commits there, on a loaded host).
    const fresh = gone.letGo > letGoSeen
    letGoSeen = gone.letGo
    if (!fresh || gone.outBefore === 0) continue
    // Its own frame put its rows back as Home showed.
    expect({ outAfter: gone.outAfter, threw: gone.threw }).toEqual({ outAfter: 0, threw: [] })
    const back = await placeOf(page)
    expect({ row: back.row, offset: back.offset }, `before: ${JSON.stringify(before)}, back: ${JSON.stringify(back)}`).toEqual({ row: before.row, offset: before.offset })
    checked++
  }
  expect(checked, 'a release pass took its rows out while Home was away and put them back once Home showed').toBeGreaterThan(0)
  expect(await farScrollWrites(page)).toEqual([])
})

/** How hidden Home looks to the engine and to the reader while another page shows. */
const awayState = (page: Page) => page.evaluate((box) => {
  const wrapper = document.querySelector<HTMLElement>('.main-page-wrapper')!
  const el = document.querySelector<HTMLElement>(box)!
  const ws = getComputedStyle(wrapper)
  // Every point of the window lands on the page in front, never on Home.
  const hits = [[0.5, 0.5], [0.25, 0.3], [0.75, 0.7]].map(([x, y]) => document.elementFromPoint(innerWidth * x!, innerHeight * y!))
  const bs = getComputedStyle(el)
  return {
    wrapperVisibility: ws.visibility, wrapperOpacity: ws.opacity, inert: wrapper.inert,
    boxVisibility: bs.visibility, boxOverflow: bs.overflowY, boxOverflows: el.scrollHeight > el.clientHeight,
    sameBox: (el as HTMLElement & { keptMark?: number }).keptMark === 1,
    homeHit: hits.some((h) => !!h && wrapper.contains(h)),
  }
}, BOX)

// Hidden Home keeps its scroll boxes in every engine, with the experiment stable_chat_scrollers on
// (which hid it see-through and inert before) or off. WebKit here names itself as the Mac app does
// (the Desktop Safari device), so the Mac app's own passes run too.
for (const keep of [true, false]) {
test(`hidden Home keeps its scroll boxes through a visit to Org, unseen and out of reach, stable_chat_scrollers ${keep ? 'on' : 'off'}`, async ({ page }) => {
  test.setTimeout(150_000)
  await answerConfig(page, { experimental: { stable_chat_scrollers: keep } })
  await watchFarScrollWrites(page)
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  const box = page.locator(BOX)
  await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
  await page.waitForTimeout(2_000)
  await box.hover()
  for (let i = 0; i < 6; i++) { await wheelSeenByPage(page, 0, -900); await page.waitForTimeout(150) }
  await page.waitForTimeout(800)
  await grown(page)
  const before = await placeOf(page)
  expect(before.scrollTop, 'the reader is part way up').toBeGreaterThan(1_000)
  // A mark only the same element keeps.
  await box.evaluate((el) => { (el as HTMLElement & { keptMark?: number }).keptMark = 1 })

  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  const away = await awayState(page)
  // Hidden by no inherited property (utils/home-away.ts): visible to the engine, out of the window.
  expect(away, 'Home behind Org: out of the window, its box still the same scroll box').toEqual({
    wrapperVisibility: 'visible', wrapperOpacity: '1', inert: false,
    boxVisibility: 'visible', boxOverflow: 'auto', boxOverflows: true, sameBox: true, homeHit: false,
  })
  // The keyboard never lands in hidden Home.
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('.main-page-wrapper')), `Tab ${i + 1}`).toBe(false)
  }

  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(box).toBeInViewport({ timeout: 30_000 })
  await page.waitForTimeout(800)
  const back = await page.evaluate((sel) => {
    const wrapper = document.querySelector<HTMLElement>('.main-page-wrapper')!
    return { inert: wrapper.inert, opacity: getComputedStyle(wrapper).opacity, sameBox: (document.querySelector(sel) as HTMLElement & { keptMark?: number }).keptMark === 1 }
  }, BOX)
  expect(back).toEqual({ inert: false, opacity: '1', sameBox: true })
  expect(await placeOf(page), `before: ${JSON.stringify(before)}`).toEqual(before)
  expect(await farScrollWrites(page)).toEqual([])
})
}
