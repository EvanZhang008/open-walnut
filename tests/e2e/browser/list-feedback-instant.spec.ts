/**
 * What a sortable list drags shows its own feedback in its first frame.
 *
 * On a phone, a row of the home list: its pressed background, and the mark of a row brought into
 * view (web/src/styles/phone-pages.css). On a desktop, a tier's card and a card of Watching: their
 * hover background (.todo-pinned-card:hover, .todo-focus-card:hover, globals.css).
 *
 * The stylesheet used to give these elements a transition of their background: a row 0.15 s, a
 * card 0.12 s, the mark 0.2 s. None of them ran while dnd-kit's inline `transition: transform 0ms
 * linear` stood on the element, and it stood there at rest for as long as the element's list was
 * handed a new array of the same ids: on a row of the main list from its second draw on, on a card
 * from a push until the card's next draw. Since 2026-12-19 a list keeps its array
 * (web/src/components/common/SameOrderSortableContext.tsx), nothing stands on the element at rest,
 * and a transition in the sheet would run every time. The sheet has none on these elements:
 * tests/web/sortable-rest-transitions.test.ts reads every rule, this reads the engine.
 *
 * A drag is as it was: dnd-kit's inline transition stands on the cards while their list sorts, and
 * an inline style outranks the sheet's (the last case here).
 *
 * Judged without a clock. A transition started on the element fires `transitionrun` on it however
 * late the frame comes, and its transitions under way and its computed transition are read as it
 * stands. Its background is read as well, against the one it settles on: with a transition under
 * way it is still between the two.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { isolateUiPrefs, selectSection } from './todo-panel-helpers'
import { presetPanelDesign, statusSectionRows } from './status-section-helpers'

const made: string[] = []
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/api/focus/tasks/${id}`).catch(() => undefined)
    await request.delete(`/api/tasks/${id}?force=true`).catch(() => undefined)
  }
})

/** A few letters, so no title here is cut off in its row: a cut-off row widens under a resting pointer (web/src/utils/truncation-peek-row.ts). */
const stamp = () => Date.now().toString(36)

async function make(page: Page, title: string, project: string): Promise<string> {
  // pinned: false keeps the task in its project's list (a new task is pinned otherwise).
  const res = await page.request.post('/api/tasks', { data: { title, project, source: 'local', pinned: false } })
  expect(res.ok(), await res.text()).toBe(true)
  const id = ((await res.json()) as { task: { id: string } }).task.id
  made.push(id)
  return id
}

/** Home, By project: tiers, Watching, and each project's rows in its list (Flat draws sections of cards and no project list). */
async function openHome(page: Page): Promise<void> {
  await isolateUiPrefs(page)
  await presetPanelDesign(page, 'project')
  await page.goto('/')
  await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 30_000 })
  await installReader(page)
}

/** The element as it stands all day, drawn again by a push since it was mounted: its task renamed through the API, and the new title waited for. */
async function drawnAgain(page: Page, id: string, el: Locator, title: string): Promise<void> {
  expect((await page.request.patch(`/api/tasks/${id}`, { data: { title } })).ok()).toBe(true)
  await expect(el).toContainText(title, { timeout: 30_000 })
  await el.scrollIntoViewIfNeeded()
}

/** A phone's Home with a project of the spec's own open in its list: the row of that project's one task. */
async function openRow(page: Page): Promise<Locator> {
  const n = stamp()
  const project = `Row ${n}`
  const id = await make(page, `Task ${n}`, project)
  await openHome(page)
  const header = page.locator('.todo-group-project-header', { has: page.locator('.todo-group-project-name', { hasText: project }) }).first()
  await expect(header).toBeVisible({ timeout: 30_000 })
  await header.scrollIntoViewIfNeeded()
  // The whole heading folds on a phone (its name and chevron are pictures there).
  if (/to expand/.test((await header.getAttribute('title')) ?? '')) await header.tap({ position: { x: 48, y: 22 } })
  await expect(header).not.toHaveAttribute('title', /to expand/)
  const row = page.locator(`.todo-panel-item[data-task-id="${id}"]`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await drawnAgain(page, id, row, `Task ${n} again`)
  return row
}

/** A computed transition: its lists of properties, durations and delays. */
interface Timing { property: string; duration: string; delay: string }
/** The element itself as it stands: its states, its background, its transitions under way, its inline transition. */
interface Frame extends Timing { hovered: boolean; active: boolean; widened: boolean; background: string; running: string[]; inline: string }

/** The properties a computed transition changes over time (a shorter list of times repeats). */
function timed(t: Timing): string[] {
  const list = (s: string) => s.split(',').map((v) => v.trim())
  const seconds = (s: string) => list(s).map((v) => (v.endsWith('ms') ? parseFloat(v) / 1000 : parseFloat(v)))
  const durations = seconds(t.duration)
  const delays = seconds(t.delay)
  return list(t.property).filter((_, i) => durations[i % durations.length]! + delays[i % delays.length]! > 0)
}

/** The page's own reader of an element as it stands (put there by openHome). */
type Reader = { __frameOf: (node: Element) => Frame }
const installReader = (page: Page) => page.evaluate(() => {
  (window as unknown as Reader).__frameOf = (node) => {
    const cs = getComputedStyle(node)
    return {
      hovered: node.matches(':hover'), active: node.matches(':active'), widened: node.hasAttribute('data-peek-expanded'),
      background: cs.backgroundColor,
      running: node.getAnimations().flatMap((a) => (a instanceof CSSTransition ? [a.transitionProperty] : [])),
      property: cs.transitionProperty, duration: cs.transitionDuration, delay: cs.transitionDelay,
      inline: (node as HTMLElement).style.transition,
    }
  }
})

/** The element in the next frame. */
const nextFrame = (el: Locator) => el.evaluate((node) => new Promise<Frame>((done) => requestAnimationFrame(() => {
  done((window as unknown as Reader).__frameOf(node))
})))

/** From now on the transitions started on the element itself are kept. */
const watchRuns = (el: Locator) => el.evaluate((node) => {
  const runs: string[] = []
  ;(node as unknown as { __runs: string[] }).__runs = runs
  node.addEventListener('transitionrun', (e) => { if (e.target === node) runs.push((e as TransitionEvent).propertyName) })
})

/** Those kept so far, two frames on (their events are sent as a frame starts), and forgotten. */
const runsOf = (el: Locator) => el.evaluate((node) => new Promise<string[]>((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
  done((node as unknown as { __runs: string[] }).__runs.splice(0))
}))))

/** The background the element settles on as it stands: its transitions under way taken to their end. */
const settled = (el: Locator) => el.evaluate((node) => {
  for (const a of node.getAnimations()) if (a instanceof CSSTransition) a.finish()
  return getComputedStyle(node).backgroundColor
})

const said = (t: Timing) => `its computed transition: ${t.property} ${t.duration} ${t.delay}`

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('a pressed row has its pressed background in the first frame, and loses it in the first after the release', async ({ page }) => {
    const row = await openRow(page)
    await watchRuns(row)
    // The colour a pressed row takes, as the page resolves it in the row.
    const pressed = await row.evaluate((el) => {
      const probe = document.createElement('div')
      probe.style.cssText = 'display: none; background: var(--bg-secondary)'
      el.appendChild(probe)
      const value = getComputedStyle(probe).backgroundColor
      probe.remove()
      return value
    })
    const rest = await nextFrame(row)
    const at = (await row.boundingBox())!
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    expect(await runsOf(row), 'the pointer over the row starts no transition on the row itself').toEqual([])
    await page.mouse.down()
    const down = await nextFrame(row)
    const downRuns = await runsOf(row)
    // The click the release makes is kept from the page: the row opens nothing.
    await page.evaluate(() => window.addEventListener('click', (e) => { e.stopImmediatePropagation(); e.preventDefault() }, { capture: true, once: true }))
    await page.mouse.up()
    const up = await nextFrame(row)
    const upRuns = await runsOf(row)
    console.log(`LIST-FEEDBACK phone press: ${JSON.stringify({ pressed, rest, down, downRuns, up, upRuns })}`)
    expect.soft(pressed, 'the pressed colour is not the row\'s own at rest').not.toBe(rest.background)
    expect.soft(rest.inline, 'no inline transition stands on the row at rest').toBe('')
    expect.soft(down.active, 'the row is pressed').toBe(true)
    expect.soft(timed(down), `nothing of the pressed row changes over time (${said(down)})`).toEqual([])
    expect.soft(downRuns, 'the press starts no transition on the row').toEqual([])
    expect.soft(down.running, 'and none is under way in the first frame').toEqual([])
    expect.soft(down.background, 'the pressed colour in the first frame after the press').toBe(pressed)
    expect.soft(up.active, 'the row is released').toBe(false)
    expect.soft(upRuns, 'the release starts no transition on the row').toEqual([])
    expect.soft(up.background, 'the row\'s own background in the first frame after the release').toBe(rest.background)
  })

  test('a row brought into view has its mark as the mark is put on it, and loses it as it is taken off', async ({ page }) => {
    const row = await openRow(page)
    await watchRuns(row)
    // The mark as the page puts it on a row a "Needs you" pill brought into view: a class on the row,
    // from outside React, for a second (web/src/components/tasks/PhoneRowExtras.tsx revealRow; the
    // pill's own way there is phone-home.spec.ts C68). Read in the same task, before any frame: a
    // transition started by the class leaves the row on the background it had.
    const on = await row.evaluate((el) => {
      const frame = (window as unknown as Reader).__frameOf
      const probe = document.createElement('div')
      probe.style.cssText = 'display: none; background: var(--accent-subtle)'
      el.appendChild(probe)
      const mark = getComputedStyle(probe).backgroundColor
      probe.remove()
      const rest = frame(el)
      el.classList.add('phone-row-highlight')
      return { mark, rest, marked: frame(el) }
    })
    const onRuns = await runsOf(row)
    const off = await row.evaluate((el) => {
      el.classList.remove('phone-row-highlight')
      return (window as unknown as Reader).__frameOf(el)
    })
    const offRuns = await runsOf(row)
    console.log(`LIST-FEEDBACK phone mark: ${JSON.stringify({ ...on, onRuns, off, offRuns })}`)
    expect.soft(on.mark, 'the mark\'s colour is not the row\'s own at rest').not.toBe(on.rest.background)
    expect.soft(on.rest.inline, 'no inline transition stands on the row at rest').toBe('')
    expect.soft(timed(on.marked), `nothing of the marked row changes over time (${said(on.marked)})`).toEqual([])
    expect.soft(on.marked.running, 'the mark starts no transition on the row').toEqual([])
    expect.soft(onRuns, 'and none was started by the frames after').toEqual([])
    expect.soft(on.marked.background, 'the mark\'s colour as the mark is put on').toBe(on.mark)
    expect.soft(off.running, 'the mark taken off starts none').toEqual([])
    expect.soft(offRuns, 'nor in the frames after').toEqual([])
    expect.soft(off.background, 'the row\'s own background as the mark is taken off').toBe(on.rest.background)
  })
})

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })
  /** A place of the window off the list and its cards. */
  const OFF = { x: 1200, y: 780 }

  test('a tier\'s card and a card of Watching take their hover background in the first frame, and lose it in the first after', async ({ page }) => {
    const n = stamp()
    const project = `Fb ${n}`
    const satellite = await make(page, `Sat ${n}`, project)
    const focus = await make(page, `Foc ${n}`, project)
    const watched = await make(page, `Wat ${n}`, project)
    for (const [id, tier] of [[satellite, 'satellite'], [focus, 'focus']] as const) {
      expect((await page.request.post(`/api/focus/tasks/${id}`)).ok(), `task ${id} pinned`).toBe(true)
      expect((await page.request.put(`/api/focus/tasks/${id}/tier`, { data: { tier } })).ok(), `task ${id} in ${tier}`).toBe(true)
    }
    expect((await page.request.patch(`/api/tasks/${watched}`, { data: { watched_at: new Date().toISOString() } })).ok()).toBe(true)
    await openHome(page)
    await selectSection(page, 'All')
    const tiers = page.locator('.todo-pinned-section:not(.todo-pinned-section-recent)')
    const cards: Array<{ what: string; id: string; title: string; card: Locator }> = [
      { what: 'a Satellite card', id: satellite, title: 'Sat', card: tiers.locator(`.todo-pinned-card[data-task-id="${satellite}"]`) },
      { what: 'a Focus card', id: focus, title: 'Foc', card: tiers.locator(`.todo-focus-card[data-task-id="${focus}"]`) },
      // One the list drags (status-card-draggable): Watching's are, the other sections' are not.
      { what: 'a card of Watching', id: watched, title: 'Wat', card: statusSectionRows(page, 'watching').locator(`.status-section-card.status-card-draggable[data-task-id="${watched}"]`) },
    ]
    for (const { what, id, title, card } of cards) {
      await expect(card, what).toBeVisible({ timeout: 30_000 })
      await drawnAgain(page, id, card, `${title} ${n} again`)
      // The pointer off every card, then over this one, then off it again.
      await page.mouse.move(OFF.x, OFF.y)
      await watchRuns(card)
      const rest = await nextFrame(card)
      await card.hover()
      const over = await nextFrame(card)
      const overSettled = await settled(card)
      const overRuns = await runsOf(card)
      await page.mouse.move(OFF.x, OFF.y)
      const away = await nextFrame(card)
      const awayRuns = await runsOf(card)
      console.log(`LIST-FEEDBACK desktop hover, ${what}: ${JSON.stringify({ rest, over, overSettled, overRuns, away, awayRuns })}`)
      expect.soft(rest.hovered, `${what}: the pointer starts off it`).toBe(false)
      expect.soft(rest.inline, `${what}: no inline transition stands on it at rest`).toBe('')
      expect.soft(timed(rest), `${what}: nothing of it changes over time (${said(rest)})`).toEqual([])
      expect.soft(over.hovered, `${what}: the pointer is over it`).toBe(true)
      expect.soft(over.widened, `${what}: as it stands, not widened for a cut-off text`).toBe(false)
      expect.soft(overSettled, `${what}: under the pointer it settles on a background of its own`).not.toBe(rest.background)
      expect.soft(overRuns, `${what}: the pointer over it starts no transition on it`).toEqual([])
      expect.soft(over.running, `${what}: and none is under way in the first frame`).toEqual([])
      expect.soft(over.background, `${what}: the background it settles on, in the first frame`).toBe(overSettled)
      expect.soft(away.hovered, `${what}: the pointer is off it`).toBe(false)
      expect.soft(awayRuns, `${what}: the pointer leaving starts no transition on it`).toEqual([])
      expect.soft(away.running, `${what}: and none is under way in the first frame after`).toEqual([])
      expect.soft(away.background, `${what}: its own background in the first frame after`).toBe(rest.background)
    }
  })

  test('a drag glides as before: while one card of Watching is dragged, the next has dnd-kit\'s transition of its transform', async ({ page }) => {
    const n = stamp()
    const project = `Fb ${n}`
    const first = await make(page, `One ${n}`, project)
    const second = await make(page, `Two ${n}`, project)
    const hourAgo = Date.now() - 3600_000
    for (const [i, id] of [first, second].entries()) {
      expect((await page.request.patch(`/api/tasks/${id}`, { data: { watched_at: new Date(hourAgo + i * 60_000).toISOString() } })).ok()).toBe(true)
    }
    await openHome(page)
    await selectSection(page, 'All')
    const card = (id: string) => statusSectionRows(page, 'watching').locator(`.status-section-card.status-card-draggable[data-task-id="${id}"]`)
    const inline = (id: string) => card(id).evaluate((el) => (el as HTMLElement).style.transition)
    await expect(card(first)).toBeVisible({ timeout: 30_000 })
    await expect(card(second)).toBeVisible({ timeout: 30_000 })
    expect(await inline(second), 'no inline transition stands on a card at rest').toBe('')
    // What dnd-kit writes on the elements of a list that sorts (its defaultTransition), as this
    // engine gives an inline transition back: Chromium leaves the default easing out.
    const glide = await page.evaluate(() => { const probe = document.createElement('div'); probe.style.transition = 'transform 200ms ease'; return probe.style.transition })
    expect(glide, 'the engine takes dnd-kit\'s transition').toMatch(/^transform /)
    // A real pointer drag of the first card, held (as watching-reorder.spec.ts drags): pressed on its
    // title and moved past the 5 px a drag starts at.
    const at = (await card(first).locator('.todo-pinned-title').boundingBox())!
    await page.mouse.move(at.x + 20, at.y + at.height / 2)
    await page.mouse.down()
    await page.mouse.move(at.x + 20, at.y + at.height / 2 + 8, { steps: 4 })
    // While the list sorts, dnd-kit's transition stands on every card but the one dragged, and the
    // engine goes by it: the sheet has no transition on a card, and none that outranks an inline one.
    await expect.poll(() => inline(second), { message: 'dnd-kit\'s transition on the card next to the one dragged', timeout: 15_000 }).toBe(glide)
    const during = await nextFrame(card(second))
    await page.mouse.up()
    console.log(`LIST-FEEDBACK desktop drag: ${JSON.stringify(during)}`)
    expect.soft(timed(during), `the card's transform, and nothing else of it, changes over time (${said(during)})`).toEqual(['transform'])
    // Dropped where it was: no transition is left standing.
    await expect.poll(() => inline(second), { message: 'the card next to the one dropped, at rest again', timeout: 15_000 }).toBe('')
  })
})
