/**
 * A press on a row of the home list shows in its first frame, on a phone and on a desktop.
 *
 * On a phone the pressed row takes a background of its own (`.todo-panel-item:active`,
 * web/src/styles/phone-pages.css). The row's stylesheet also says `transition: background 0.15s`
 * (globals.css), which never ran on a row: dnd-kit's inline `transition: transform 0ms linear`
 * stood on every sortable row of the list at rest and overrode it, so the press showed at once.
 * Since 2026-12-19 the rows no longer carry that inline style (a list keeps the array of ids it
 * hands dnd-kit: web/src/components/common/SameOrderSortableContext.tsx), and the phone's rows say
 * `transition: none` themselves. Without that the press would fade in over 0.15 s.
 *
 * On a desktop the row's own background never changes: its tint is painted on a child
 * (.todo-row-pill), under that child's own transition, which nothing here touched.
 *
 * Judged without a clock. A transition the press starts on the row fires `transitionrun` on it,
 * however late the frame comes, and the row's computed transition says whether a change of its
 * background has one. The row's background in the first frame after the press is read as well:
 * with a transition started in that frame it still reads the colour from before the press.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { presetPanelDesign } from './status-section-helpers'

const made: string[] = []
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.delete(`/api/tasks/${id}?force=true`).catch(() => undefined)
})

/** Home with a project of the spec's own open in its list: the row of that project's one task. */
async function openRow(page: Page, phone: boolean): Promise<Locator> {
  const tag = `${test.info().project.name}-${Date.now()}`
  const project = `Row press ${tag}`
  // pinned: false keeps the task in its project's list (a new task is pinned otherwise).
  const res = await page.request.post('/api/tasks', { data: { title: `Row press task ${tag}`, project, source: 'local', pinned: false } })
  expect(res.ok()).toBe(true)
  const id = ((await res.json()) as { task: { id: string } }).task.id
  made.push(id)
  await isolateUiPrefs(page)
  // By project: the task is a row of its project's list (Flat, the default, draws sections of cards).
  await presetPanelDesign(page, 'project')
  await page.goto('/')
  await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 30_000 })
  const header = page.locator('.todo-group-project-header', { has: page.locator('.todo-group-project-name', { hasText: project }) }).first()
  await expect(header).toBeVisible({ timeout: 30_000 })
  await header.scrollIntoViewIfNeeded()
  if (/to expand/.test((await header.getAttribute('title')) ?? '')) {
    // The whole heading folds on a phone (its name and chevron are pictures there).
    if (phone) await header.tap({ position: { x: 48, y: 22 } })
    else await header.getByRole('button', { name: 'Collapse/Expand' }).click()
  }
  await expect(header).not.toHaveAttribute('title', /to expand/)
  const row = page.locator(`.todo-panel-item[data-task-id="${id}"]`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  // The row as it stands all day, drawn again by a push since it was mounted: renamed through the
  // API, and waited for. (A list that handed dnd-kit a new array of ids on every draw had its
  // rows take dnd-kit's inline transition from their second draw on, not from their first.)
  const renamed = `Row press task ${tag}, renamed`
  expect((await page.request.patch(`/api/tasks/${id}`, { data: { title: renamed } })).ok()).toBe(true)
  await expect(row.locator('.todo-item-title')).toContainText(renamed, { timeout: 30_000 })
  await row.scrollIntoViewIfNeeded()
  return row
}

interface Frame { active: boolean; background: string; property: string; duration: string; delay: string }
interface Press {
  /** Before the press: the row's background, the colour a pressed row takes on a phone as the page resolves it in the row, and the row's inline style. */
  before: { background: string; pressed: string; inline: string }
  /** The row in the first frame after the press, and the transitions started on it by then. */
  down: Frame
  downRuns: string[]
  /** The same after the release. */
  up: Frame
  upRuns: string[]
}

/** The row itself in the next frame: whether it is pressed, its background and its computed transition. */
const nextFrame = (row: Locator) => row.evaluate((el) => new Promise<Frame>((done) => requestAnimationFrame(() => {
  const cs = getComputedStyle(el)
  done({ active: el.matches(':active'), background: cs.backgroundColor, property: cs.transitionProperty, duration: cs.transitionDuration, delay: cs.transitionDelay })
})))

/** The properties of the transitions started on the row itself since the watch began, two frames on (their events are sent as a frame starts). */
const runsOf = (row: Locator) => row.evaluate((el) => new Promise<string[]>((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const runs = (el as unknown as { __runs: string[] }).__runs
  done(runs.splice(0))
}))))

/** A press on the row, held, then released where it was pressed. */
async function press(page: Page, row: Locator): Promise<Press> {
  const before = await row.evaluate((el) => {
    const runs: string[] = []
    ;(el as unknown as { __runs: string[] }).__runs = runs
    el.addEventListener('transitionrun', (e) => { if (e.target === el) runs.push((e as TransitionEvent).propertyName) })
    const probe = document.createElement('div')
    probe.style.cssText = 'display: none; background: var(--bg-secondary)'
    el.appendChild(probe)
    const pressed = getComputedStyle(probe).backgroundColor
    probe.remove()
    return { background: getComputedStyle(el).backgroundColor, pressed, inline: el.getAttribute('style') ?? '' }
  })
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
  return { before, down, downRuns, up, upRuns }
}

/** Whether a change of the background shows at once, by a computed transition (its lists of properties, durations and delays). */
function backgroundAtOnce(f: Frame): boolean {
  const list = (s: string) => s.split(',').map((v) => v.trim())
  const seconds = (s: string) => list(s).map((v) => (v.endsWith('ms') ? parseFloat(v) / 1000 : parseFloat(v)))
  const durations = seconds(f.duration)
  const delays = seconds(f.delay)
  // Each name the transition is for, with the time it takes (a shorter list of times repeats).
  const timed = list(f.property).map((name, i) => ({ name, time: durations[i % durations.length]! + delays[i % delays.length]! }))
  return !timed.some((t) => t.time > 0 && ['all', 'background', 'background-color'].includes(t.name))
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('a pressed row has its pressed background in the first frame, and loses it in the first after the release', async ({ page }) => {
    const row = await openRow(page, true)
    const p = await press(page, row)
    console.log(`ROW-PRESS phone: ${JSON.stringify(p)}`)
    expect(p.before.pressed, 'the pressed colour is not the row\'s own at rest').not.toBe(p.before.background)
    expect(p.down.active, 'the row is pressed').toBe(true)
    expect(backgroundAtOnce(p.down), `the pressed row's background changes with no transition (its computed transition: ${p.down.property} ${p.down.duration} ${p.down.delay})`).toBe(true)
    expect(p.downRuns, 'the press starts no transition on the row').toEqual([])
    expect(p.down.background, 'the pressed colour in the first frame after the press').toBe(p.before.pressed)
    expect(p.up.active, 'the row is released').toBe(false)
    expect(p.upRuns, 'the release starts no transition on the row').toEqual([])
    expect(p.up.background, 'the row\'s own background in the first frame after the release').toBe(p.before.background)
  })
})

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('a pressed row keeps its own background: no transition starts on the row itself', async ({ page }) => {
    const row = await openRow(page, false)
    const p = await press(page, row)
    console.log(`ROW-PRESS desktop: ${JSON.stringify(p)}`)
    expect(p.down.active, 'the row is pressed').toBe(true)
    expect(p.downRuns, 'the press starts no transition on the row').toEqual([])
    expect(p.down.background, 'the row\'s own background in the first frame after the press').toBe(p.before.background)
    expect(p.upRuns, 'the release starts no transition on the row').toEqual([])
    expect(p.up.background, 'and in the first frame after the release').toBe(p.before.background)
  })
})
