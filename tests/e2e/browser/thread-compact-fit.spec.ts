/**
 * The compact card above a chat always shows its newest box (experiments top_thread and
 * threads_card_boxes; 2026-12-06, measured on a copy of the user's data at 1440 x 900: a card with
 * the line that opens it whole and a row of task chips left its boxes a 24 px window, the newest box
 * 0 px in sight and its Acknowledge nowhere). The top of a chat keeps its share of the panel's body
 * for a plain card (its bar, its head's state line and one title line, the boxes, the answer row);
 * every other row grows the top by its own height (top-card-rows.ts), so no row takes the newest
 * box's window and the chat gives up exactly those rows.
 *
 * The class, "a compact card whose newest box is not visible", over one card per kind of optional row
 * (compact-fit-cases.ts ROW_CASES; tests/web/top-card-rows-guard.test.ts fails on a row of the card
 * that names no case there), each with the same newest box (his question and a long answer, taller
 * than any window here), at 1440 x 900, 1440 x 700 and 800 x 600:
 *   1. two lines of the newest answer in sight, and the top at most MIN_SHARE of the body (the card
 *      with every row at once too), light and dark;
 *   2. the newest box shows at least as much as on the plain card, and as on the base commit (BASE);
 *   3. the card stands as on the base commit, or the chat keeps what it keeps beside the plain card,
 *      less only what the top grew by;
 *   4. with the thread id line on (the developer switch), the same against the plain card;
 *   5. his own scroll of the boxes stays, and an answer streaming in fits the top at most once a
 *      frame, one pass of the levels on the plain card (numbers in stream-fits.json);
 *   6. the top takes at most MIN_SHARE of the room he sees, from where it starts to the composer
 *      (2026-12-13, his 1256 x 775 window on a copy of his data: the body's share counted the 132 px
 *      under the header, the top took 399 px and the chat kept 120 px to read), while the card stands
 *      whole there; a card that cannot (PAST_SEEN) takes what it lacks, within the body's bound.
 * Stills of every case, light and dark (1440 x 900 and 800 x 600), and the numbers of every pass
 * (1440 x 700 too), to FIT_STILLS (geometry-<pass>.json).
 * Real: the fixture server, a mock CLI session, the threads routes. Condition waits only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { ROW_CASES, type RowCase } from './compact-fit-cases'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Bakery fit ${STAMP}`
const STILLS = process.env.FIT_STILLS ?? 'test-results/compact-fit'
// Pinned on this spec's own pages only (pinPageFlags), never on the shared server: a spec running beside
// it draws its cards under its own switches (2026-12-06: top-thread-room's card took a half in one run).
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_modes', 'threads_layers', 'brief_off', 'threads_card_boxes', 'top_thread']
const START = 'snapshot-clean-turn:Started.'

type Case = RowCase
const CASES = Object.keys(ROW_CASES) as Case[]
/** The id line is a switch for every card at once: measured as its own pass. */
const STILL_CASES: Case[] = ['plain', 'line', 'chips', 'lineChips', 'title', 'all']

const ANSWER = Array.from({ length: 9 }, (_, i) => `Tray ${i + 1}: the rye loaves rise for an hour, then bake at two hundred degrees until the crust sounds hollow.`).join('\n\n')
const LONG_TITLE = 'Which flour do we order for the winter rye loaves, the spelt rolls and the seeded bread, and from which mill near the river, now that the old one has closed for good'
const made: string[] = []
const lead = { task: '', sid: '', chip: '' }

// Each test stands alone (a failed one restarts the worker, and the next seeds its own cards).
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  lead.chip = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Oven door seal ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(lead.chip)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const m = (id: string, minAgo: number, text: string, answer: string) => ({ id, at: at(minAgo), text, via: 'chat', readsNothing: true, answer: { text: answer, at: at(minAgo - 1), part: true } })
  const moved = (task: string) => ({ task, title: 'Front shop', at: at(60), by: 'node', kind: 'work', why: 'the bakery holds the ovens' })
  // Each card: the newest box last (minutes ago fall with the card's place, so the pager keeps this order).
  const card = (id: string, n: number, title: string, extra: Record<string, unknown> = {}, earlier = false) => ({
    id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200 - n), updatedAt: at(100 - n),
    messages: [
      ...(earlier ? [m(`tm-00000000c${n}01`, 150 - n, 'Is the oven hot yet?', 'Yes, it reached two hundred degrees.')] : []),
      m(`tm-00000000c${n}02`, 120 - n, 'How do the rye trays go today?', ANSWER),
    ],
    ...extra,
  })
  const threads = [
    card(ROW_CASES.plain, 1, 'Rye trays'),
    card(ROW_CASES.line, 2, 'Rye trays and the oven', {}, true),
    card(ROW_CASES.chips, 3, 'Rye trays and the seal', { tasks: [lead.chip] }),
    card(ROW_CASES.lineChips, 4, 'Rye trays, oven and seal', { tasks: [lead.chip] }, true),
    card(ROW_CASES.title, 5, LONG_TITLE),
    card(ROW_CASES.banner, 6, 'Rye trays from the front shop', { movedFrom: moved(lead.chip) }),
    card(ROW_CASES.all, 7, LONG_TITLE, { tasks: [lead.chip], movedFrom: moved(lead.chip) }, true),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)

/** The chat's top at `width` x `height`, the id line pinned `ids`. */
async function openTop(page: Page, width: number, height: number, ids: boolean): Promise<Locator> {
  await page.setViewportSize({ width, height })
  await isolateUiPrefs(page)
  // The developer switch with the flags, in the one route that answers the page's config.
  await pinPageFlags(page, ON, [], { show_hidden_lines: ids })
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const top = panelOf(page).getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 30_000 })
  return top
}

/** Page the top to `id` with its own arrows, as he would: on to the last, then back to the first. */
async function pageTo(top: Locator, id: string): Promise<void> {
  for (const dir of ['top-thread-next', 'top-thread-prev'] as const) {
    for (let i = 0; i < 12 && (await top.getAttribute('data-thread-id')) !== id; i++) {
      const step = top.getByTestId(dir)
      if (await step.isDisabled()) break
      const pos = (await top.getByTestId('top-thread-pos').textContent()) ?? ''
      await step.click()
      await expect(top.getByTestId('top-thread-pos')).not.toHaveText(pos)
    }
  }
  await expect(top).toHaveAttribute('data-thread-id', id)
}

/** The most of the panel's body the top takes, whatever the rows (SessionActionStrip MIN_SHARE). */
const MOST = 0.6
/**
 * The cards that cannot stand whole within MOST of the room he sees: they take what they lack there,
 * within the body's bound, so their two answer lines stay (SessionActionStrip useTopRoom). At
 * 800 x 600 the card with every optional row needs more than the 243 px that MOST of what he sees is:
 * it stands whole at about 272 px, short of the body's 294. With the id line on as well it cannot
 * stand whole even so, and folds within the body's bound as it did.
 */
const PAST_SEEN: Record<string, Case[]> = { '800x600': ['all'] }

interface Fit {
  boxVisible: number; boxHeight: number; win: number; ackVisible: boolean; topHeight: number; chat: number; room: string
  /** The newest answer's px in the window, its line, and the body the top is a share of. */
  answerVisible: number; answerLine: number; body: number; more: boolean; fade: string; scrollTop: number
  /** The room he sees: from where the top starts (under the header) to where the composer starts. */
  seen: number
  /** The boxes' floor (top-card-rows.ts floorBoxes), for the report. */
  floor: number
}

/**
 * While he pages the top keeps the height it had, so the chat under it never moves (top-held-height.ts): after the
 * tallest card, every card stands in that card's room. A wheel over the chat lets it go, and the top takes the
 * height of the card on show, the one the bound is about.
 */
async function turnToChat(page: Page, top: Locator): Promise<void> {
  const room = top.locator('xpath=..')
  if ((await room.getAttribute('data-held')) === null) return
  const chat = (await panelOf(page).locator('.session-history').boundingBox())!
  await page.mouse.move(chat.x + chat.width / 2, chat.y + chat.height - 40)
  await page.mouse.wheel(0, 40)
  await expect(room).not.toHaveAttribute('data-held', '')
}

/** What the newest box and its answer show of themselves, through the boxes' window and the window of the page. */
async function measureFit(page: Page, top: Locator): Promise<Fit> {
  await turnToChat(page, top)
  const card = top.getByTestId('org-thread')
  const newest = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]').last()
  // Drawn, if not in sight: a top folded to its lean level hides the boxes (they measure 0).
  await expect(newest).toBeAttached()
  // Settled: the room is fitted on the next frame after a page (useTopRoom), the answer brought up two
  // frames on (thread-card-boxes-sight.ts); two equal reads in a row.
  let last = ''
  await expect.poll(async () => {
    const seen = JSON.stringify(await top.evaluate((el) => [el.getBoundingClientRect().height, el.querySelector('.org-thread-boxes-ground')?.scrollTop]))
    const same = seen === last
    last = seen
    return same
  }, { intervals: [150, 150, 250, 400] }).toBe(true)
  return newest.evaluate((box, vh) => {
    const ground = box.closest<HTMLElement>('.org-thread-boxes-ground')!
    const g = ground.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    const winTop = Math.max(g.top, 0)
    const winBottom = Math.min(g.top + ground.clientHeight, vh)
    const answer = box.querySelector<HTMLElement>('[data-testid="org-thread-desc"]')!.getBoundingClientRect()
    const text = box.querySelector<HTMLElement>('[data-testid="org-thread-desc"] p') ?? box
    const ack = box.querySelector<HTMLElement>('[data-testid="org-thread-entry-ack"]')?.getBoundingClientRect()
    const topEl = box.closest<HTMLElement>('.session-top')!
    const body = topEl.parentElement!
    const panel = box.closest<HTMLElement>('.session-panel')!
    const chat = panel.querySelector<HTMLElement>('.session-history')!
    const composer = panel.querySelector<HTMLElement>('.session-panel-input')
    return {
      seen: (composer ?? body).getBoundingClientRect()[composer ? 'top' : 'bottom'] - topEl.getBoundingClientRect().top,
      boxVisible: Math.max(0, Math.min(b.bottom, winBottom) - Math.max(b.top, winTop)),
      boxHeight: b.height,
      win: ground.clientHeight,
      ackVisible: !!ack && ack.top >= winTop - 1 && ack.bottom <= winBottom + 1,
      topHeight: topEl.getBoundingClientRect().height,
      chat: chat.getBoundingClientRect().height,
      room: topEl.dataset.room ?? '',
      answerVisible: Math.max(0, Math.min(answer.bottom, winBottom) - Math.max(answer.top, winTop)),
      answerLine: parseFloat(getComputedStyle(text).lineHeight) || 20,
      body: body.clientHeight + Math.min(0, parseFloat(getComputedStyle(body).marginBottom) || 0),
      more: ground.dataset.more === 'true',
      fade: getComputedStyle(ground).maskImage || getComputedStyle(ground).getPropertyValue('-webkit-mask-image'),
      scrollTop: ground.scrollTop,
      floor: parseFloat(getComputedStyle(ground).minHeight) || 0,
    }
  }, page.viewportSize()!.height)
}

/** The numbers of one pass, for the report (FIT_STILLS/geometry-<pass>.json). */
const writeGeometry = (pass: string, fits: Record<string, Fit>) => {
  fs.mkdirSync(STILLS, { recursive: true })
  fs.writeFileSync(`${STILLS}/geometry-${pass}.json`, JSON.stringify(fits, null, 1))
}

/** Every case, paged to in turn, measured (and its still taken when `shot` names it). */
async function measureAll(page: Page, top: Locator, shot?: (c: Case) => string | null): Promise<Record<string, Fit>> {
  const fits: Record<string, Fit> = {}
  for (const c of CASES) {
    await pageTo(top, ROW_CASES[c])
    fits[c] = await measureFit(page, top)
    const path = shot?.(c)
    if (path) await top.screenshot({ path })
  }
  return fits
}

/** The most the top may take: MOST of the body, and of the room he sees. */
const bound = (f: Fit) => Math.min(f.body, f.seen) * MOST
/** The top stands at the most it may take: the rows past it give way, its two answer lines stay. */
const atBound = (f: Fit) => f.topHeight >= bound(f) - 2

/**
 * Two lines of the newest answer in sight, and the top within the most it may take: MOST of the
 * body, and of the room he sees unless the card cannot stand whole there (`past`).
 */
function expectAnswerAndBound(c: string, f: Fit, past = false): void {
  expect.soft(f.answerVisible, `${c}: at least two lines of the newest answer in sight`).toBeGreaterThanOrEqual(2 * f.answerLine - 1)
  expect.soft(f.topHeight, `${c}: the top takes at most ${MOST} of the body, the chat keeps the rest`).toBeLessThanOrEqual(f.body * MOST + 1)
  if (!past) expect.soft(f.topHeight, `${c}: the top takes at most ${MOST} of the room he sees (${Math.round(f.seen)} px)`).toBeLessThanOrEqual(f.seen * MOST + 1)
  else expect.soft(f.topHeight, `${c}: a card that cannot stand whole in ${MOST} of the room he sees takes more than that`).toBeGreaterThan(f.seen * MOST + 1)
}

/**
 * The newest box's visible height (px) and the top's height on the base commit, each seeded card at
 * each size: measured on 8b5d14d436 (trunk before this fix) in Chromium on the Linux dev host. No card
 * shows less of its newest box than there (2026-12-06: at 800 x 600 the chips, title and banner cards
 * spill to a half and showed 64 to 74 px; the share grown by their rows alone left them 18). The card
 * with every row fell to its lean level there, its boxes hidden (0).
 */
const BASE: Record<string, Record<Case, { box: number; top: number }>> = {
  '1440x900': { plain: { box: 118, top: 263 }, line: { box: 86, top: 263 }, chips: { box: 88, top: 263 }, lineChips: { box: 56, top: 263 }, title: { box: 100, top: 263 }, banner: { box: 92, top: 263 }, all: { box: 12, top: 263 } },
  '1440x700': { plain: { box: 51, top: 196 }, line: { box: 19, top: 196 }, chips: { box: 21, top: 196 }, lineChips: { box: 0, top: 196 }, title: { box: 33, top: 196 }, banner: { box: 25, top: 196 }, all: { box: 44, top: 295 } },
  '800x600': { plain: { box: 18, top: 163 }, line: { box: 0, top: 163 }, chips: { box: 70, top: 245 }, lineChips: { box: 38, top: 245 }, title: { box: 64, top: 245 }, banner: { box: 74, top: 245 }, all: { box: 0, top: 116 } },
}

for (const [width, height] of [[1440, 900], [1440, 700], [800, 600]] as const) {
  test(`every compact card shows two lines of its newest answer at ${width} x ${height}: no optional row takes its window`, async ({ page }) => {
    const top = await openTop(page, width, height, false)
    const stills = height !== 700
    const fits = await measureAll(page, top, (c) => (stills && STILL_CASES.includes(c) ? `${STILLS}/${c}-${width}x${height}-light.png` : null))
    writeGeometry(`${width}x${height}`, fits)
    const plain = fits.plain!
    expect(plain.boxVisible, 'the plain card shows its newest box').toBeGreaterThan(0)
    const base = BASE[`${width}x${height}`]!
    const past = PAST_SEEN[`${width}x${height}`] ?? []
    for (const c of CASES) {
      const f = fits[c]!
      expectAnswerAndBound(c, f, past.includes(c))
      // Past the room he sees it takes what it lacks and no more: whole, and short of the body's bound.
      if (past.includes(c)) {
        expect.soft(f.room, `${c}: past the room he sees the card still stands whole`).toBe('full')
        expect.soft(f.topHeight, `${c}: it takes what it lacks there, never the whole of the body's bound`).toBeLessThan(f.body * MOST - 3)
      }
      // Less than there only by what the room he sees takes from the top it had there (a card past
      // that room is held by the body's bound alone).
      const most = past.includes(c) ? f.body * MOST : bound(f)
      expect.soft(f.boxVisible, `${c}: the newest box shows at least what it showed on the base commit`).toBeGreaterThanOrEqual(base[c].box - 1 - Math.max(0, base[c].top - most))
      // Every card short of the bound shows at least the plain card's box (at the bound, its two lines).
      if (!atBound(f)) expect.soft(f.boxVisible, `${c}: the newest box shows at least what it shows on the plain card`).toBeGreaterThanOrEqual(plain.boxVisible - 1)
      // The card stands as on the base commit, or the chat gives up what the top grew by beside the plain
      // card, nothing more (its own rounding aside), or the top stands at the most it may take.
      const asBefore = Math.abs(f.topHeight - base[c].top) <= 1
      const rowsOnly = Math.abs(f.chat + (f.topHeight - plain.topHeight) - plain.chat) <= 2
      expect.soft(asBefore || rowsOnly || atBound(f), `${c}: the top stands as before, or the chat loses only the rows the top grew by`).toBe(true)
    }
    // A box cut at the window's end fades there, as the folded description does (no Show all of its own).
    if (plain.boxHeight > plain.win + 4) {
      expect(plain.more, 'more below the window: the boxes say so').toBe(true)
      expect(plain.fade, 'and fade at their end').toContain('gradient')
    }
    // Paging back and forth between cards of different heights: each card stands as it stood.
    await pageTo(top, ROW_CASES.lineChips)
    const again = await measureFit(page, top)
    expect(Math.abs(again.topHeight - fits.lineChips!.topHeight)).toBeLessThanOrEqual(1)
    // Dark: the same cards, the same two lines.
    if (!stills) return
    await page.emulateMedia({ colorScheme: 'dark' })
    for (const c of STILL_CASES) {
      await pageTo(top, ROW_CASES[c])
      expectAnswerAndBound(`${c} (dark)`, await measureFit(page, top), past.includes(c))
      await top.screenshot({ path: `${STILLS}/${c}-${width}x${height}-dark.png` })
    }
  })
}

// His own window too (1256 x 775): the size the room he sees was measured at.
for (const [width, height] of [[1440, 900], [1440, 700], [800, 600], [1256, 775]] as const) {
  test(`with the thread id line on at ${width} x ${height}, every compact card keeps two lines of its answer within the bound`, async ({ page }) => {
    // The plain card without the id line first, then every card with it (the id line is one switch for all).
    await pageTo(await openTop(page, width, height, false), ROW_CASES.plain)
    const plain = await measureFit(page, panelOf(page).getByTestId('top-thread'))
    const top = await openTop(page, width, height, true)
    await pageTo(top, ROW_CASES.plain)
    await expect(top.getByTestId('org-thread-id')).toBeVisible()
    const fits = await measureAll(page, top, (c) => (c === 'all' ? `${STILLS}/all-ids-${width}x${height}-light.png` : null))
    writeGeometry(`${width}x${height}-ids`, { plainWithoutIds: plain, ...fits })
    const past = PAST_SEEN[`${width}x${height}`] ?? []
    for (const c of CASES) {
      expectAnswerAndBound(`${c} with its id line`, fits[c]!, past.includes(c))
      if (!atBound(fits[c]!)) expect.soft(fits[c]!.boxVisible, `${c} with its id line`).toBeGreaterThanOrEqual(plain.boxVisible - 1)
    }
  })
}

test('his own scroll of the boxes stays: a fit after it never brings the answer back', async ({ page }) => {
  const top = await openTop(page, 1440, 700, false)
  await pageTo(top, ROW_CASES.plain)
  const brought = await measureFit(page, top)
  expect(brought.scrollTop, 'the answer was brought to the window\'s top').toBeGreaterThan(0)
  // He scrolls the boxes back up to his question, with the wheel over them.
  const ground = top.locator('.org-thread-boxes-ground')
  const at = (await ground.boundingBox())!
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  await page.mouse.wheel(0, -400)
  await expect.poll(() => ground.evaluate((el) => el.scrollTop)).toBe(0)
  // The window resizes (a fit): his scroll stays.
  await page.setViewportSize({ width: 1440, height: 710 })
  await page.setViewportSize({ width: 1440, height: 700 })
  // Three frames on: the fit ran (useTopRoom), and the answer's two frames passed.
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))
  expect(await ground.evaluate((el) => el.scrollTop)).toBe(0)
})

/** Each fit of the top (useTopRoom) from now on: the frame it ran in and its level steps (one `--session-top-room` set a step). */
const COUNT_FITS = () => {
  const w = window as unknown as { __fits: { on: boolean; frame: number; fits: Array<{ frame: number; steps: number }>; from: number; to: number } }
  const f = (w.__fits = { on: false, frame: 0, fits: [], from: 0, to: 0 })
  const tick = () => { f.frame++; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  const set = CSSStyleDeclaration.prototype.setProperty
  let fit: { frame: number; steps: number } | null = null
  CSSStyleDeclaration.prototype.setProperty = function (name: string, value: string | null, priority?: string) {
    if (f.on && name === '--session-top-room') {
      // One fit is one run of the code: its steps end with the task (a microtask closes it).
      if (!fit) { fit = { frame: f.frame, steps: 0 }; f.fits.push(fit); queueMicrotask(() => { fit = null }) }
      fit.steps++
    }
    return set.call(this, name, value, priority)
  }
}

/** The level steps of one pass that ends at the top's level now (SessionActionStrip ROOM_LEVELS). */
const STEPS_TO = { 'full/3': 1, 'full/2': 2, 'snug/2': 3, 'lean/2': 4, 'min/3': 5, 'box/3': 6 } as Record<string, number>

test('an answer streaming into the card fits the top at most once a frame, one pass on the plain card', async ({ page }) => {
  await page.addInitScript(COUNT_FITS)
  const top = await openTop(page, 1440, 900, false)
  await pageTo(top, ROW_CASES.plain)
  await measureFit(page, top)
  // The seeded newest answer streams on: a word every 5 ms for 3 s, appended where the words being
  // written are appended, each a mutation of the top (faster than the mock CLI's 20 ms a chunk, and
  // the card stays above the chat: a follow-up sent from it takes it away while it is answered).
  const seen = await top.evaluate(async (el) => {
    const f = (window as unknown as { __fits: { on: boolean; frame: number; fits: Array<{ frame: number; steps: number }> } }).__fits
    const boxes = el.querySelectorAll('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
    const words = Array.from(boxes[boxes.length - 1]!.querySelectorAll('[data-testid="org-thread-desc"] p')).pop()!
    const from = performance.now()
    const frame = f.frame
    f.on = true
    let added = 0
    await new Promise<void>((done) => {
      const each = setInterval(() => {
        words.append(document.createTextNode(' rye'))
        added++
        if (performance.now() - from >= 3000) { clearInterval(each); done() }
      }, 5)
    })
    // The fit of the last word's frame.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    f.on = false
    const t = el.closest<HTMLElement>('.session-top')!
    return { fits: f.fits, frames: f.frame - frame, seconds: (performance.now() - from) / 1000, added, level: `${t.dataset.room}/${t.dataset.share}` }
  })
  const perFrame = new Map<number, number>()
  for (const fit of seen.fits) perFrame.set(fit.frame, (perFrame.get(fit.frame) ?? 0) + 1)
  const per = (n: number) => Math.round(n / seen.seconds)
  const report = { wordsPerSecond: per(seen.added), framesPerSecond: per(seen.frames), fitsPerSecond: per(seen.fits.length), mostInOneFrame: Math.max(0, ...perFrame.values()), mostSteps: Math.max(0, ...seen.fits.map((f) => f.steps)), level: seen.level }
  fs.mkdirSync(STILLS, { recursive: true })
  fs.writeFileSync(`${STILLS}/stream-fits.json`, JSON.stringify(report, null, 1))
  expect(seen.fits.length, 'the top was fitted while the answer streamed').toBeGreaterThan(0)
  expect(report.mostInOneFrame, 'at most one fit an animation frame').toBeLessThanOrEqual(1)
  // The plain card has no optional row: each fit is one pass of the levels, no second.
  expect(report.mostSteps, `one pass to ${seen.level}`).toBeLessThanOrEqual(STEPS_TO[seen.level] ?? 6)
})
