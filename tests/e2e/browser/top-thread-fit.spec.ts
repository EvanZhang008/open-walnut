/**
 * The top of a chat fits the room it is given (2026-12-15, a walk on the deployed build, Chromium and
 * WebKit, both cases below):
 *
 *  A. Cards mode off, a 1280 x 720 window: the top at lean, paging to a decision with two choices
 *     showed the first whole and the second cut by the fade at the end of the block that held it.
 *     Every choice the top keeps can be brought whole into sight, inside the top and the window, and
 *     pressed there: where they need more than the room they scroll in one block of their own, and no
 *     block around it cuts or fades them. The top takes at most half of what he sees between the
 *     header and the composer. With two choices and with five, a boxed card (threads_card_boxes) and
 *     a plain one. (web/src/styles/top-thread.css, SessionActionStrip.tsx useTopRoom.)
 *  B. Cards mode on, Home in a 1180 px window with the task panel, the Ask Walnut slot and three chats:
 *     on the walk each column was 187 px, under the 280 px the row was built for, and the row ran 66 px
 *     past it with Show all out of sight. Home splits what is left evenly past its floors (globals.css
 *     "Floors"), so the window's width alone draws each column width: 280, 252, 220, 187 and 160 px,
 *     and every width from 150 to 290 px a pixel at a time. At each the row never runs past its column,
 *     stands at one level (no flip between two), shows no more at a narrower width, and keeps Show all
 *     and both paging arrows whole and pressable; at the narrowest the arrows page on and back.
 *     (web/src/components/org/top-row-fit.ts, TopThreadRow.tsx.)
 *
 * The setup is top-thread-row.spec.ts's: the chat's rows and stream are mocked
 * (mock-session-harness.ts) over a real lead task whose threads file is written before its first read.
 * TOPROW_FIT_SHOTS=<dir> writes the pictures there.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { heightOf, pagePanelCount, rowFits, widths } from './top-thread-row-helpers'
import { closeMenus, pickCards, pickMode } from './chat-cards-mode-helpers'
import { loadHome, openChatOnLoad, seedColumns } from './draft-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Top fit ${STAMP}`
const SHOTS = process.env.TOPROW_FIT_SHOTS
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['top_thread', 'threads_one_card', 'threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'chat_glass_edges']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const TWO = 'th-00000000ff01'
const FIVE = 'th-00000000ff02'
const HEDGE = 'th-00000000ff03'
const SEEDS = 'th-00000000ff04'
const LONG = `Which hedge goes along the north fence, before the spring planting and the new gate ${STAMP}`
const WHY = 'Hornbeam keeps its leaves through winter and takes hard pruning; beech is slower and dearer; privet is the cheapest and needs cutting three times a year. '
const ROWS = Array.from({ length: 16 }, (_v, n) => ({
  role: n % 2 === 0 ? 'user' : 'assistant', msgId: `tf-${n}`, timestamp: at(90 - n),
  text: n % 2 === 0 ? `TF_ASK ${n}: how do the beds stand?` : `The soil in row ${n} is damp; the seedlings stand straight. TF_LAST`,
}))

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const decision = (id: string, title: string, minAgo: number, options: Array<{ id: string; label: string; detail?: string; recommended?: boolean }>) => ({
    id, title, titled: true, state: 'needs', reply: `Pick one for the ${title.toLowerCase()}. ${WHY.repeat(4)}`, replyAt: at(minAgo), options,
    createdAt: at(minAgo + 20), updatedAt: at(minAgo),
    messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 20), text: `What do we plant for the ${title.toLowerCase()}?`, via: 'chat', sid: MOCK_SESSION_ID }],
  })
  const answered = (id: string, title: string, minAgo: number) => ({
    id, title, titled: true, state: 'answered', reply: `${title}: done for this week.`, createdAt: at(minAgo + 10), updatedAt: at(minAgo),
    messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 5), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, answer: { text: 'It is done for this week.', at: at(minAgo) } }],
  })
  const threads = [
    decision(TWO, LONG, 4, [{ id: 'hornbeam', label: 'Hornbeam', detail: 'Keeps its leaves in winter', recommended: true }, { id: 'beech', label: 'Beech', detail: 'Slower, dearer' }]),
    decision(FIVE, `Path edging for the herb bed ${STAMP}`, 6, ['Brick', 'Slate', 'Oak board', 'Steel strip', 'Box hedge'].map((label, k) => ({ id: `edge-${k}`, label, detail: `Option ${k + 1} of five`, ...(k === 0 ? { recommended: true } : {}) }))),
    answered(HEDGE, `Tomato beds: summer watering plan ${STAMP}`, 8), answered(SEEDS, `Spring seed order ${STAMP}`, 12),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function chatOnLead(page: Page, off: readonly string[] = [], ui: Record<string, unknown> = {}): Promise<void> {
  await pinPageFlags(page, dailyPageFlags(FLAGS), off, ui)
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
}

async function shot(page: Page, scope: Locator, name: string, height = 620): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = (await scope.boundingBox())!
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: box.x, y: box.y, width: Math.min(box.width, 1280), height: Math.min(height, box.height) } })
}

/**
 * Each choice the top shows, brought to the start of the block it scrolls in and read there: inside the
 * top and the window, inside every box that clips it, under no fade of a box around that block (its own
 * fade is the sign of more below), and the choice itself where a press lands on its middle and near its
 * end. Answers the faults found, none when every choice can be had whole.
 */
function choiceFaults(top: Locator): Promise<string[]> {
  return top.evaluate((root) => {
    const faults: string[] = []
    const room = root.closest('.session-top') as HTMLElement
    const roomBox = room.getBoundingClientRect()
    const options = [...root.querySelectorAll<HTMLElement>('[data-testid="org-answer-option"]')].filter((o) => o.getClientRects().length > 0)
    for (const o of options) {
      const block = o.closest<HTMLElement>('.org-answer-options')
      if (block) block.scrollTop += o.getBoundingClientRect().top - block.getBoundingClientRect().top
      const r = o.getBoundingClientRect()
      // A room lower than one choice shows as much of it as there is: its start, to press.
      const end = block ? Math.min(r.bottom, Math.max(block.getBoundingClientRect().bottom, r.top + 20)) : r.bottom
      const name = (o.textContent ?? '').trim().slice(0, 20)
      if (r.top < roomBox.top - 1 || r.bottom > roomBox.bottom + 1) faults.push(`${name}: outside the top (${Math.round(r.top)}..${Math.round(r.bottom)} in ${Math.round(roomBox.top)}..${Math.round(roomBox.bottom)})`)
      if (r.bottom > window.innerHeight + 1) faults.push(`${name}: below the window`)
      for (let el = o.parentElement; el && el !== room.parentElement; el = el.parentElement) {
        const cs = getComputedStyle(el)
        const mask = cs.maskImage || (cs as unknown as { webkitMaskImage?: string }).webkitMaskImage || 'none'
        if (mask !== 'none' && el !== block) faults.push(`${name}: under the fade of ${el.className}`)
        if (cs.overflowY !== 'visible') {
          const b = el.getBoundingClientRect()
          if (r.top < b.top - 1 || (el === block && r.height > b.height ? end : r.bottom) > b.bottom + 1) faults.push(`${name}: cut by ${el.className} (${Math.round(r.bottom)} > ${Math.round(b.bottom)})`)
        }
      }
      for (const y of [r.top + Math.min(r.height / 2, (end - r.top) / 2), end - 3]) {
        const hit = document.elementFromPoint(r.left + r.width / 2, y)
        if (!hit || !o.contains(hit)) faults.push(`${name}: a press at ${Math.round(y)} lands on ${hit?.className ?? 'nothing'}`)
      }
    }
    return faults
  })
}

for (const boxed of [true, false]) {
  test(`cards mode off, 1280 x 720, ${boxed ? 'a boxed card' : 'a plain card'}: at most half of what he sees, and every choice it keeps can be had whole, with two and with five`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await chatOnLead(page, boxed ? [] : ['threads_card_boxes'])
    const hist = await open(page)
    await waitForWs(page)
    await expect(hist).toContainText('TF_LAST', { timeout: 60_000 })
    const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
    await pickMode(page, panel, 'on')
    await closeMenus(page)
    const top = panel.getByTestId('top-thread')
    // The shared fixture may keep the top folded from another spec: Show brings the card back.
    const show = top.getByTestId('top-thread-show')
    if (await show.isVisible().catch(() => false)) await show.click()
    await expect(top).toHaveAttribute('data-form', 'card', { timeout: 30_000 })
    const room = panel.getByTestId('session-top')
    const levels: string[] = []
    for (const [id, count] of [[TWO, 2], [FIVE, 5]] as const) {
      await page.setViewportSize({ width: 1280, height: 720 })
      for (let i = 0; i < 4 && (await top.getAttribute('data-thread-id')) !== id; i++) await top.getByTestId('top-thread-next').click()
      await expect(top).toHaveAttribute('data-thread-id', id)
      // He turns to the chat: until then a card he paged to keeps the room the one before it had (top-held-height.ts).
      await hist.dispatchEvent('wheel')
      const card = top.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
      // 720 first (the walk's window), then shorter windows, which fold the top by levels (lean, min).
      for (const height of [720, 660, 600, 540]) {
        await page.setViewportSize({ width: 1280, height })
        await page.waitForTimeout(400)
        const level = (await room.getAttribute('data-room')) ?? ''
        const { took, seen } = await room.evaluate((el) => {
          const own = el.closest('.session-panel')!
          const t = el.getBoundingClientRect(), header = own.querySelector(':scope > .session-panel-header'), composer = own.querySelector('.session-panel-input')
          return { took: t.height, seen: (composer?.getBoundingClientRect().top ?? el.parentElement!.getBoundingClientRect().bottom) - Math.max(el.parentElement!.getBoundingClientRect().top, header?.getBoundingClientRect().bottom ?? 0) }
        })
        console.log(`[top-fit] ${boxed ? 'boxed' : 'plain'} ${count} choices at 1280x${height}: room ${level}, the top ${Math.round(took)} of ${Math.round(seen)} px he sees`)
        levels.push(level)
        expect(took, `at 1280 x ${height}, ${level}: at most half of what he sees`).toBeLessThanOrEqual(seen / 2 + 1)
        // Nothing of the top runs past it over the chat, at any level.
        expect(await room.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
        // The box he types in stays in sight.
        const field = card.locator('textarea').first()
        await expect(field).toBeVisible()
        await expect(field).toBeInViewport()
        if (height === 720) {
          // The levels that keep the choices (full, snug, lean) keep them all.
          expect(level).toMatch(/^(full|snug|lean)$/)
          await shot(page, panel, `card-${boxed ? 'boxed' : 'plain'}-${count}-choices-1280x720`, 560)
        }
        if (/^(full|snug|lean)$/.test(level)) {
          await expect(card.getByTestId('org-answer-option')).toHaveCount(count)
          for (const o of await card.getByTestId('org-answer-option').all()) await expect(o).toBeVisible()
        }
        // Whatever the level shows of them can be had whole: never cut by a box around their block, or out of reach.
        expect(await choiceFaults(top), `at 1280 x ${height}, ${level}`).toEqual([])
        if (/^(min|box)$/.test(level)) {
          // The level hides the choices: the bar's key stays over the card, pressable, and is how
          // he reaches them.
          const whole = top.getByTestId('top-thread-whole')
          await expect(whole).toBeVisible()
          await pressable(whole)
          await shot(page, panel, `card-${boxed ? 'boxed' : 'plain'}-${count}-choices-1280x${height}-${level}`, 400)
        }
      }
    }
    console.log(`[top-fit] ${boxed ? 'boxed' : 'plain'} levels seen: ${levels.join(' ')}`)
    expect(errors).toEqual([])
  })
}

/** The width of Home's columns now: the Ask Walnut slot's first (its box, shown or empty), then the chats. */
const columnsOf = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.main-page-chat:not(.collapsed), .main-page-session-column')]
  .map((el) => Math.round(el.getBoundingClientRect().width)))

/** A press on the middle of `key` lands on it. */
async function pressable(key: Locator): Promise<void> {
  expect(await key.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return !!hit && el.contains(hit)
  }), 'a press on its middle lands on it').toBe(true)
}

test('cards mode on, Home at 1180 px with the Ask Walnut slot and three chats: the row fits its column at every width', async ({ page }) => {
  // The walk resizes the window about 160 times; WebKit on a busy host took 3.7 min for the sweep
  // alone and ran past a 7 min limit once (2026-12-16), Chromium about 1 min for the whole case.
  test.setTimeout(900_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1180, height: 800 })
  // Three chat columns beside the slot: the fixture's own count is two, and the third one stood out of the row.
  // Without the message box's keys to talk and to save for later: under about 180 px they run past the column by themselves.
  await chatOnLead(page, ['voice_conversation', 'chat_save_for_later'], pagePanelCount('3'))
  const sides = ['pw-side-a', 'pw-side-b']
  for (const side of sides) {
    await page.route(`**/api/sessions/${side}/history**`, (route) => route.fulfill({ json: { messages: [], cursor: 0, delta: false } }))
    await page.route(`**/api/sessions/${side}`, (route) => route.fulfill({ json: { session: { claudeSessionId: side, project: 'Walnut', process_status: 'idle', mode: 'bypass', startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: new Date().toISOString(), messageCount: 0, title: `Side ${side}` } } }))
  }
  // This chat in the first of them, the Ask Walnut slot open beside them (it keeps its own floor).
  await seedColumns(page, [MOCK_SESSION_ID, ...sides])
  await openChatOnLoad(page)
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await expect(panel).toBeVisible({ timeout: 60_000 })
  await expect(panel.locator('.session-history')).toContainText('TF_LAST', { timeout: 60_000 })
  await pickCards(page, panel)
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
  const row = top.getByTestId('top-thread-row')
  await expect(row.getByTestId('top-thread-pos')).toHaveText('1 / 4')
  const rowHeight = await heightOf(row)
  // The walk's layout, drawn by Home itself: the slot at its floor, the three chats splitting the rest
  // evenly, each under the 280 px floor (2026-12-15 run: [280, 187, 187, 187]).
  await expect.poll(async () => (await columnsOf(page)).length, { timeout: 30_000 }).toBe(4)
  const columns = await columnsOf(page)
  console.log(`[top-fit] 1180 px Home: columns ${JSON.stringify(columns)}`)
  const chats = await page.evaluate(() => [...document.querySelectorAll('.main-page-session-column')].map((el) => Math.round(el.getBoundingClientRect().width)))
  expect(chats).toHaveLength(3)
  expect(Math.max(...chats), 'Home draws its three chat columns under the 280 px floor at 1180 px').toBeLessThan(280)
  const own = async () => Math.round((await panel.boundingBox())!.width)
  expect(Math.abs((await own()) - chats[0]!)).toBeLessThanOrEqual(2)
  // The column's width once Home has laid out the window it was given (two frames, then the same reading twice).
  const settled = async (): Promise<number> => {
    let last = -1
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      const now = await own()
      if (now === last) return now
      last = now
    }
    return last
  }
  // The window at which this chat's column is `px` wide. Home splits the window by shares, so the
  // task panel grows with it and the column is not a fixed sum (2026-12-16 run: a window sized for
  // 280 px gave 257). Found by measuring: a secant step on what each window gave.
  const windowFor = async (px: number): Promise<number> => {
    let w = Math.round(1180 + 4 * (px - chats[0]!))
    let before: { w: number; o: number } | null = null
    for (let i = 0; ; i++) {
      await page.setViewportSize({ width: w, height: 800 })
      const o = await settled()
      if (Math.abs(o - px) <= 1 || i === 7) return w
      const measured = before && before.o !== o ? (w - before.w) / (o - before.o) : 0
      const slope = measured > 0 ? measured : 4
      before = { w, o }
      w = Math.min(2400, Math.max(800, Math.round(w + (px - o) * slope)))
    }
  }
  const column = async (px: number): Promise<number> => {
    await windowFor(px)
    await expect.poll(async () => Math.abs((await own()) - px), { timeout: 10_000 }).toBeLessThanOrEqual(3)
    return own()
  }
  const check = async (label: string) => {
    console.log(`[top-fit] ${label}: ${JSON.stringify(await widths(row))}`)
    await rowFits(row, panel)
    await pressable(row.getByTestId('top-thread-whole'))
    await pressable(row.getByTestId('top-thread-next'))
    expect(await heightOf(row)).toBe(rowHeight)
    // No sideways scroll anywhere in the column.
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the column does not scroll sideways').toBe(true)
  }
  // The pictures take the whole column: its header, the row, the chat under it and the reply box.
  await check(`1180 px window, column ${chats[0]}`)
  await shot(page, panel, `row-${chats[0]}-at-1180`, 800)
  for (const px of [280, 252, 220, 187, 160]) {
    const w = await column(px)
    await page.waitForTimeout(200)
    await check(`column ${w}`)
    await shot(page, panel, `row-${px}`, 800)
  }
  // Every width a pixel at a time, across each level's edge: one level, held over frames (a level that
  // changed what it measures would flip back and forth), never more shown at a narrower width. The
  // windows run between the ones measured for 290 and 150 px, in 140 steps: about a column pixel each.
  const seen: Array<{ px: number; fit: string }> = []
  const wide = await windowFor(290)
  const narrow = await windowFor(150)
  const steps = 140
  for (let k = 0; k <= steps; k++) {
    await page.setViewportSize({ width: Math.round(wide - (k * (wide - narrow)) / steps), height: 800 })
    const w = await own()
    const fits = await row.evaluate((el) => new Promise<string[]>((done) => {
      const out: string[] = []
      let n = 0
      const frame = () => { out.push(el.getAttribute('data-fit') ?? ''); if (++n < 6) requestAnimationFrame(frame); else done(out) }
      requestAnimationFrame(frame)
    }))
    // The first frame may still be the width before: the level it settles on holds from then on.
    expect(new Set(fits.slice(1)).size, `one level at ${w} px: ${fits.join(' ')}`).toBe(1)
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= el.closest('.session-panel')!.getBoundingClientRect().right + 1), `nothing past the column at ${w} px`).toBe(true)
    seen.push({ px: w, fit: fits[fits.length - 1]! })
  }
  const order = ['full', 'key-short', 'no-count', 'no-words', 'no-pos', 'no-key', 'no-title']
  for (let k = 1; k < seen.length; k++) {
    if (seen[k]!.px < seen[k - 1]!.px) expect(order.indexOf(seen[k]!.fit), `${seen[k]!.px} px shows no more than ${seen[k - 1]!.px} px`).toBeGreaterThanOrEqual(order.indexOf(seen[k - 1]!.fit))
  }
  console.log(`[top-fit] levels by width: ${seen.filter((x, k) => k === 0 || x.fit !== seen[k - 1]!.fit).map((x) => `${x.px}:${x.fit}`).join(' ')}`)
  // At the narrowest both arrows page: on through every thread, and back.
  await column(160)
  await expect(row).toHaveAttribute('data-fit', /^(no-pos|no-key|no-title)$/)
  const next = row.getByTestId('top-thread-next')
  const prev = row.getByTestId('top-thread-prev')
  await expect(prev).toBeVisible()
  await expect(prev).toBeDisabled()
  await expect(next).toHaveAttribute('aria-label', 'Next thread (1 / 4)')
  await next.click()
  await expect(top).toHaveAttribute('data-thread-id', FIVE)
  await expect(next).toHaveAttribute('aria-label', 'Next thread (2 / 4)')
  await next.click()
  await next.click()
  await expect(next).toBeDisabled()
  await prev.click()
  await expect(prev).toHaveAttribute('aria-label', 'Previous thread (3 / 4)')
  // A key that lost its words says them in the family's tooltip.
  await prev.hover()
  await expect(page.getByTestId('hover-tip')).toHaveText('Previous thread (3 / 4)')
  // Show all opens the thread on show whole, from the narrowest row too.
  const onShow = (await top.getAttribute('data-thread-id'))!
  await row.getByTestId('top-thread-whole').click()
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${onShow}"]`).first()).toBeVisible({ timeout: 30_000 })
  expect(errors).toEqual([])
})
