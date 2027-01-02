/**
 * What it costs to fit the card above a chat (SessionActionStrip.tsx useTopRoom). A fit puts levels on the page and
 * reads each one, and every read after a write lays the page out again. A panel opened or closed, or a new task, changes
 * the width of the panel with a card, and its card is asked to fit several times, some of them with nothing changed;
 * the passes of one fit come to the same levels again.
 *
 * The class, held on a real card in a real panel:
 *   1. asked again with nothing it goes by changed (the body taller by what runs on under the composer, a state of the
 *      chat's column), the top is not fitted and stands as it stood; with less room it is, and the room given back makes it as
 *      tall as it was, at the level it had (its boxes keep to the newest answer, wherever that scrolled them);
 *   2. one fit puts a level on the page again only where it starts from something else, and lays the page out at most
 *      MOST_LAYOUTS times, on a decision taken down to its lean levels in a low window;
 *   3. what is kept from a level is never the size of other words: words made shorter in place leave the card as tall as a
 *      later fit makes it, in the frame they change.
 *   4. a fit that is needed is run, and comes to what one more fit makes: another width, longer words, an option more or less, and
 *      his caret leaving a field whose question was replaced under it.
 *   5. what is kept from a level is put back to the last digit, and a card of a chat with Threads off (its heights have fractions)
 *      stands as tall as one fitted with nothing kept.
 * What the card looks like at each level is held by thread-compact-fit.spec.ts, top-card-half.spec.ts and top-thread-*.spec.ts.
 * Real: the fixture server, a mock CLI session, the threads routes. Condition waits only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { nodeSays, removeTask, send, sessionOf } from './thread-reply-card-helpers'
import { PHONE } from './phone-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { bundleWebFixture } from './web-fixture-bundle'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Bakery cost ${STAMP}`
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_modes', 'threads_layers', 'brief_off', 'threads_card_boxes', 'top_thread', 'chat_glass_edges']
const ANSWERED = 'th-00000000fc01'
const DECISION = 'th-00000000fc02'
/** Answered, with no task's chip. */
const BARE = 'th-00000000fc03'
/** A decision whose question changes under his caret. */
const ASKED = 'th-00000000fc04'
/**
 * The most levels one fit puts on the page, and its layouts. Both are ours, chosen to catch the cost coming back, no limit of the
 * product: on this card and window a fit puts 13 or 14 levels on the page and lays it out 57 or 65 times, and one more read after a
 * write at each level would be 79. A change that needs a level or a layout more: read the new counts off the line this spec prints,
 * and set these just above them.
 */
const MOST_LEVELS = 14
const MOST_LAYOUTS = 70
const made: string[] = []
const lead = { task: '', sid: '' }

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const chip = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Oven door seal ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(chip, lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const card = (id: string, minAgo: number, title: string, extra: Record<string, unknown>) => ({
    id, title: `${title} ${STAMP}`, titled: true, createdAt: at(minAgo + 60), updatedAt: at(minAgo), tasks: [chip],
    messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 30), text: 'How do the rye trays go today?', via: 'chat', readsNothing: true, answer: { text: 'The rye loaves rise for an hour, then bake at two hundred degrees until the crust sounds hollow. '.repeat(6), at: at(minAgo + 29), part: true } }],
    ...extra,
  })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads: [
    card(ANSWERED, 20, 'Rye trays', { state: 'answered' }),
    card(BARE, 40, 'Rye rolls', { state: 'answered', tasks: [] }),
    card(DECISION, 5, 'Which mill grinds the winter rye', { state: 'needs', reply: `Pick one. ${'The mill by the river grinds fine and delivers on Mondays. '.repeat(12)}`, replyAt: at(5), options: [{ id: 'river', label: 'The river mill', recommended: true }, { id: 'hill', label: 'The hill mill' }] }),
    card(ASKED, 50, 'Which flour for the baguettes', { state: 'needs', messages: [{ id: 'tm-00000000fc04', at: at(80), text: 'Which flour?', via: 'chat', readsNothing: true }], reply: `Pick one. ${'The white flour rises high and keeps for a day. '.repeat(12)}`, replyAt: at(50), options: ['White', 'Half and half', 'Whole wheat'].map((label, i) => ({ id: `flour-${i}`, label, ...(i ? {} : { recommended: true }) })) }),
  ] }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** From now on, the levels of each fit: a fit is one run of the code, so a microtask ends it. It begins as it writes data-asks; a level is what stands as its --session-top-extra is written. */
const WATCH_FITS = () => {
  const w = window as unknown as { __fits: string[][] }
  w.__fits = []
  let fit: string[] | null = null
  const toggle = Element.prototype.toggleAttribute
  Element.prototype.toggleAttribute = function (name: string, force?: boolean) {
    if (name === 'data-asks' && !fit) { fit = []; w.__fits.push(fit); queueMicrotask(() => { fit = null }) }
    return toggle.call(this, name, force)
  }
  const set = CSSStyleDeclaration.prototype.setProperty
  CSSStyleDeclaration.prototype.setProperty = function (name: string, value: string | null, priority?: string) {
    if (name === '--session-top-extra' && fit) {
      const top = [...document.querySelectorAll<HTMLElement>('.session-top')].find((el) => el.style === this)
      fit.push(`${top?.dataset.room}${['plain', 'tight', 'one'].filter((k) => top?.hasAttribute(`data-${k}`)).map((k) => ` ${k}`).join('')} in ${top?.style.getPropertyValue('--session-top-room')} and ${value}`)
    }
    return set.call(this, name, value, priority)
  }
}

/** The card `id` above the chat, fitted and at rest. */
async function openCard(page: Page, id: string, height = 900): Promise<Locator> {
  await page.addInitScript(WATCH_FITS)
  await page.setViewportSize({ width: 1440, height })
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON, [])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 60_000 })
  for (let i = 0; i < 4 && (await top.getAttribute('data-thread-id')) !== id; i++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', id)
  // A wheel over the chat: until then a card paged to keeps the height the one before it had (top-held-height.ts).
  await panel.locator('.session-history').dispatchEvent('wheel')
  const room = panel.getByTestId('session-top')
  let last = ''
  await expect.poll(async () => { const now = await stands(room); const same = now === last; last = now; return same }, { intervals: [300, 300, 500] }).toBe(true)
  return room
}

/** The top as it is written, and the box of every part of it. */
const stands = (room: Locator) => room.evaluate((el) => `${[el, ...el.querySelectorAll('*')].map((p) => { const r = p.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join() }).join(' ')} ${el.outerHTML}`)

/** How tall the top is, and the level it stands at. */
const tall = (room: Locator) => room.evaluate((el) => `${el.getBoundingClientRect().height} ${(el as HTMLElement).dataset.room} ${(el as HTMLElement).dataset.share}`)

/** Runs `ask` on the chat's body and answers the fits of the frames after it. */
const fitsAfter = (room: Locator, ask: string) => room.evaluate(async (el, ask) => {
  const w = window as unknown as { __fits: string[][] }
  w.__fits = []
  ;(new Function('body', ask) as (body: Element) => void)(el.parentElement!)
  for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r))
  return w.__fits
}, ask)
/** Asks for a fit and changes nothing it goes by: a state of the chat's column (SessionActionStrip watches its class). */
const ASK = "body.closest('.session-panel-chat-col').classList.toggle('fit-asked')"
/** The body longer or shorter at its end by `px`, its end running on under the composer by `under` more. */
const longer = (px: number, under: number) => `const h = body.getBoundingClientRect().height, m = parseFloat(getComputedStyle(body).marginBottom) || 0; body.style.flex = 'none'; body.style.height = (h + ${px}) + 'px'; body.style.marginBottom = (m - ${under}) + 'px'`

for (const [name, id] of [['an answered card', ANSWERED], ['a decision', DECISION]] as const) {
  test(`${name}: asked again with the room and the card unchanged, the top is not fitted`, async ({ page }) => {
    const room = await openCard(page, id)
    // One fit may still write something on the card the one before had not (the marks of what runs on below its end): the next takes it in.
    for (let i = 0; i < 3; i++) await fitsAfter(room, ASK)
    // The mark of a question that just came goes by itself (just-came.ts), and changes nothing a fit goes by.
    await expect(room.locator('[data-just-came]')).toHaveCount(0)
    for (const came of [true, false]) expect(await fitsAfter(room, `body.querySelector('.session-top .top-thread').toggleAttribute('data-just-came', ${came}); ${ASK}`), `its mark ${came ? 'comes' : 'goes'}`).toEqual([])
    const before = await stands(room)
    expect(await fitsAfter(room, longer(20, 20)), 'a longer body with the same room above the composer').toEqual([])
    expect(await fitsAfter(room, ASK), 'a state of the column that moves nothing').toEqual([])
    expect(await stands(room), 'the top stands as it stood').toBe(before)
    // Less room is fitted; the room given back makes it as tall as it was.
    const held = await tall(room)
    expect((await fitsAfter(room, longer(-160, 0))).length, 'less room is a fit').toBeGreaterThan(0)
    expect((await fitsAfter(room, longer(160, 0))).length, 'the room given back is a fit').toBeGreaterThan(0)
    await expect.poll(() => tall(room)).toBe(held)
  })
}

test('one fit puts few levels on the page and lays it out a few times for each', async ({ page, browserName }) => {
  const room = await openCard(page, DECISION, 640)
  await expect(room, 'the decision takes the levels down to lean').toHaveAttribute('data-room', 'lean')
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
  await cdp?.send('Performance.enable')
  const layouts = async () => (cdp ? (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount')!.value : 0)
  const seen: Array<{ levels: string[]; layouts: number }> = []
  for (let i = 0; i < 6; i++) {
    const from = await layouts()
    // A row's height less or more: every fit has a room of its own, and nothing else on the page changes.
    const fits = await fitsAfter(room, longer(i % 2 ? 24 : -24, 0))
    expect(fits, 'a new room is one fit').toHaveLength(1)
    seen.push({ levels: fits[0]!, layouts: (await layouts()) - from })
  }
  console.log(`[top-fit-cost] ${JSON.stringify(seen.map((s) => ({ levels: s.levels.length, layouts: s.layouts })))} ${seen[0]!.levels.join('; ')}`)
  for (const { levels } of seen) expect(levels.length, `levels put on the page: ${levels.join('; ')}`).toBeLessThanOrEqual(MOST_LEVELS)
  // The count is Chromium's own (CDP). The fewest of six: another part of the page may lay it out in one of them.
  if (cdp) expect(Math.min(...seen.map((s) => s.layouts)), 'layouts of a fit').toBeLessThanOrEqual(MOST_LAYOUTS)
})

for (const [name, id, rows] of [['with a chip', ANSWERED, 1], ['with none', BARE, 0]] as const) {
  test(`an answer made shorter in place, on a card ${name}: the card is as tall as a later fit makes it, in the same frame`, async ({ page }) => {
    // Tall enough for all of it in a third: the card is as tall as its words make it.
    const room = await openCard(page, id, 1400)
    await expect(room.locator('.org-thread-tasks').filter({ visible: true })).toHaveCount(rows)
    await expect(room, 'the first size holds it').toHaveAttribute('data-room', 'full')
    await expect(room).toHaveAttribute('data-share', '3')
    const words = room.locator('.org-thread-desc .org-thread-summary').last()
    const [lines, tall, over] = await words.evaluate((el) => [el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight), el.closest('.session-top')!.getBoundingClientRect().height, el.closest('.org-thread-boxes-ground')!.scrollHeight - el.closest('.org-thread-boxes-ground')!.clientHeight])
    expect(over, 'nothing of it scrolls').toBeLessThanOrEqual(1)
    expect(lines, 'more lines than a block keeps').toBeGreaterThan(3)
    const short = await words.evaluate(async (el) => {
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let longest = texts.nextNode() as Text
      for (let t = longest; t; t = texts.nextNode() as Text) if (t.data.length > longest.data.length) longest = t
      longest.data = 'The rye loaves are out.'
      // The top hears of it and asks for the next frame; then that frame, after its fit.
      await Promise.resolve()
      await new Promise((done) => requestAnimationFrame(done))
      return el.closest('.session-top')!.getBoundingClientRect().height
    })
    expect(short, 'the card gives the room of the lines back').toBeLessThan(tall)
    await fitsAfter(room, longer(-160, 0))
    expect(await fitsAfter(room, longer(160, 0)), 'the same room is fitted once more').toHaveLength(1)
    expect(short, 'as tall as a later fit makes it').toBe(await room.evaluate((el) => el.getBoundingClientRect().height))
  })
}

/** Each part of the card that a fit sizes, as tall as it stands. */
const parts = (room: Locator) => room.evaluate((el) => [el, ...el.querySelectorAll('.top-thread-list > .org-thread, .org-thread-boxes-ground, .org-thread-desc, .org-answer-options')].map((p) => p.getBoundingClientRect().height).join(' '))

const CHANGES = {
  'a narrower panel': "body.style.marginRight = '420px'",
  'longer words': "const t = document.createTreeWalker(body.querySelector('.session-top .top-thread-list'), NodeFilter.SHOW_TEXT); let long = t.nextNode(); for (let n = long; n; n = t.nextNode()) if (n.data.length > long.data.length) long = n; long.data += ' The mill on the hill grinds coarse and delivers on Fridays.'.repeat(9)",
  'an option more': "const all = body.querySelectorAll('.session-top [data-testid=\"org-answer-option\"]'); all[0].parentElement.append(all[all.length - 1].cloneNode(true))",
  'an option less': "const all = body.querySelectorAll('.session-top [data-testid=\"org-answer-option\"]'); all[all.length - 1].remove()",
}
for (const [what, change] of Object.entries(CHANGES)) {
  test(`${what}: the card is fitted, and stands as one more fit makes it`, async ({ page }) => {
    const room = await openCard(page, DECISION)
    for (let i = 0; i < 3; i++) await fitsAfter(room, ASK)
    const before = await parts(room)
    expect((await fitsAfter(room, change)).length, 'a change is a fit').toBeGreaterThan(0)
    const now = [await tall(room), await parts(room)]
    expect(now[1], 'the change is seen').not.toBe(before)
    // A room of its own, and the same room again: fitted from the start, twice.
    expect((await fitsAfter(room, longer(-160, 0))).length).toBeGreaterThan(0)
    expect((await fitsAfter(room, longer(160, 0))).length).toBeGreaterThan(0)
    expect([await tall(room), await parts(room)], 'as one more fit makes it').toEqual(now)
  })
}

test('the question he is on stays at its level as another takes its place; as he leaves it, the new one is fitted at a level of its own at once, and stays so', async ({ page, request }) => {
  const room = await openCard(page, ASKED), composer = page.locator(`.session-panel[data-session-id="${lead.sid}"] .chat-input-textarea:not(.session-top *)`)
  await expect(room, 'the old question takes the levels down to lean').toHaveAttribute('data-room', 'lean')
  await room.locator('.top-thread-list textarea').filter({ visible: true }).first().focus()
  await nodeSays(request, lead.task, ASKED, { decision: 'new', ask: 'Which day suits the oven?', reply: 'Both are free.', options: ['Monday', 'Friday'] })
  // His caret is in it: it stands where it stood and says what became of it (top-stays.ts).
  await expect(room).toContainText('Replaced by a newer question')
  await expect(room).not.toContainText('Which day suits the oven?')
  await expect(room, 'the one he is on keeps its level').toHaveAttribute('data-room', 'lean')
  // He goes on to the chat, caret and pointer: another question is another card to fit, never at the level the old one was squeezed to.
  await composer.hover()
  await composer.focus()
  await expect(room).toContainText('Which day suits the oven?')
  await expect(room, 'the new question shows its rows').toHaveAttribute('data-room', 'snug')
  for (let i = 0; i < 4; i++) await fitsAfter(room, ASK)
  await expect(room).toHaveAttribute('data-room', 'snug')
  await composer.evaluate((el) => (el as HTMLElement).blur())
  await fitsAfter(room, ASK)
  await expect(room, 'his caret nowhere changes nothing of it').toHaveAttribute('data-room', 'snug')
  await fitsAfter(room, longer(-160, 0))
  await fitsAfter(room, longer(160, 0))
  await expect(room, 'as one more fit makes it').toHaveAttribute('data-room', 'snug')
})

test('what a level wrote is put back to the last digit', async ({ page }) => {
  const heights = [116.3125, 338.015625, 204.296875, 1204.140625, 99.984375, 84]
  await page.setContent(`<div class="session-top"><div class="top-thread-list"><div class="org-thread">${heights.map(() => '<div class="org-thread-summary"><div style="height: 2000px"></div></div>').join('')}</div></div></div>`)
  await page.addScriptTag({ content: await bundleWebFixture({ contents: "import { writtenOn } from './src/components/actions/top-written'; (window as any).writtenOn = writtenOn", sourcefile: 'top-written-fixture.tsx' }) })
  const got = await page.evaluate((heights) => {
    const top = document.querySelector<HTMLElement>('.session-top')!, card = top.querySelector<HTMLElement>('.org-thread')!
    const parts = [...top.querySelectorAll<HTMLElement>('.org-thread-summary')]
    const { exact, read, write } = (window as unknown as { writtenOn: (top: HTMLElement) => { exact: boolean; read: () => unknown; write: (w: unknown, over: unknown) => void } }).writtenOn(top)
    const stand = () => [...parts.map((p) => p.getBoundingClientRect().height), card.style.getPropertyValue('--one-end')]
    const put = (px: (h: number) => string, end: string) => { parts.forEach((p, i) => { p.style.minHeight = p.style.maxHeight = px(heights[i]!) }); card.style.setProperty('--one-end', end) }
    put((h) => `${h}px`, `${-heights[1]!}px`)
    const drawn = stand(), first = read()
    put((h) => `${h / 2}px`, '1px')
    write(first, read())
    return { exact, drawn, back: stand(), kept: (first as { css: string[][] }).css.filter((c) => c[1]).map((c) => c[1]), again: JSON.stringify(read()) === JSON.stringify(first) }
  }, heights)
  expect(got.exact, 'this browser says a length by its number').toBe(true)
  expect(got.kept).toEqual(heights.map((h) => `${h}px`))
  expect(got.drawn, 'drawn as written').toEqual([...heights, `${-heights[1]!}px`])
  expect(got.back, 'put back').toEqual(got.drawn)
  expect(got.again).toBe(true)
})

/** No level of a fit is taken from what an earlier one kept (SessionActionStrip `known`, a map by "level grow added ..."): each is put on the page, as before anything was kept. */
const KEEP_NOTHING = () => {
  const w = window as unknown as { __refused: number }
  w.__refused = 0
  const get = Map.prototype.get
  Map.prototype.get = function (key: unknown) {
    const found = get.call(this, key)
    if (found === undefined || typeof key !== 'string' || !/^\d+ (true|false) -?[\d.]+ /.test(key)) return found
    w.__refused++
    return undefined
  }
}

test.describe('a chat with Threads off, its report asking with a tick list', () => {
  const ask = { task: '', sid: '' }
  let release: RestoreServerFlags | undefined
  test.beforeAll(async ({ request }) => {
    test.setTimeout(300_000)
    const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
    release = await holdServerFlags(request, walnutHome, { ask_threads: true, action_needed_everywhere: true, letters_as_threads: false, top_thread: true, task_threads: true })
    ask.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Front bed ${STAMP}`, project: PROJECT, source: 'local' })).task.id
    made.push(ask.task)
    await send(request, 'patch', `/api/tasks/${ask.task}`, { threads_on: false })
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `snapshot-clean-turn:${'The tide is out and the boats lie still. '.repeat(20)}`, taskId: ask.task })
    ask.sid = await sessionOf(request, ask.task, 90_000)
    const read = async () => (await (await request.get(`/api/tasks/${ask.task}`)).json()).task as { status_report?: { state?: string }; user_status?: { actions?: Array<{ kind: string; threadId?: string }> } }
    await expect.poll(async () => (await read()).status_report?.state ?? '', { timeout: 90_000 }).not.toBe('')
    await send(request, 'patch', `/api/tasks/${ask.task}`, { phase: 'NEED_ACTION' })
    await send(request, 'put', `/api/v1/tasks/${ask.task}/report`, {
      state: 'needs', ask: 'Which bulbs go in the front bed?', ask_more: 'Hornbeam keeps its leaves through winter and takes hard pruning; beech is slower and dearer; privet is the cheapest. '.repeat(4), ask_kind: 'multi',
      ask_options: ['Snowdrops', 'Crocuses', 'Daffodils', 'Tulips', 'Alliums'].map((label, i) => ({ label, detail: `Bulb ${i + 1}, in the shed` })), user_kind: 'user_own', user_kind_why: 'It is a choice for the garden.',
    })
    await expect.poll(async () => ((await read()).user_status?.actions ?? []).some((a) => a.kind === 'ask' && !!a.threadId), { timeout: 60_000 }).toBe(true)
  })
  test.afterAll(async ({ request }) => { await release?.(request) })

  for (const at of ['phone', 'one panel'] as const) {
    test(`${at}: at rest after each change of the window and of the composer, every part is as tall as with nothing kept`, async ({ browser, baseURL }) => {
      const walk = async (keep: boolean) => {
        const phone = at === 'phone'
        const context = await browser.newContext({ baseURL: baseURL!, serviceWorkers: 'block', ...(phone ? { viewport: PHONE.viewport, screen: PHONE.screen, deviceScaleFactor: PHONE.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent } : { viewport: { width: 1256, height: 775 } }) })
        const page = await context.newPage()
        if (!keep) await page.addInitScript(KEEP_NOTHING)
        await isolateUiPrefs(page)
        await pinPageFlags(page, { ...dailyPageFlags(ON), letters_as_threads: false })
        if (!phone) await seedColumns(page, [ask.sid])
        await loadHome(page)
        const panel = page.locator(`.session-panel[data-session-id="${ask.sid}"]`).first(), room = panel.getByTestId('session-top')
        if (phone) await expect(async () => { await page.evaluate((id) => window.dispatchEvent(new CustomEvent('main:open-session', { detail: { sessionId: id } })), ask.sid); await expect(room).toBeVisible({ timeout: 3_000 }) }).toPass({ timeout: 60_000 })
        await expect(room).toContainText('Which bulbs go in the front bed?', { timeout: 60_000 })
        const read = () => room.evaluate((el) => `${(el as HTMLElement).dataset.room}/${(el as HTMLElement).dataset.share} ${[el, ...el.querySelectorAll('*')].map((p) => p.getBoundingClientRect().height).join(' ')}`)
        const rests: Record<string, string> = {}
        const rest = async (name: string) => {
          let last = ''
          await expect.poll(async () => { const now = await read(), same = now === last; last = now; return same }, { intervals: [500, 500, 500] }).toBe(true)
          rests[name] = last
        }
        const box = panel.locator('.session-panel-input textarea.chat-input-textarea').first()
        await rest('opened')
        for (const [width, height] of phone ? [[390, 844], [390, 520], [390, 844]] as const : [[1440, 900], [1728, 1000], [1440, 900]] as const) {
          await page.setViewportSize({ width, height })
          await rest(`${width}x${height}, step ${Object.keys(rests).length}`)
        }
        await box.fill('one\ntwo\nthree\nfour')
        await rest('four lines in the composer')
        await box.fill('')
        await rest('the composer empty')
        const refused = keep ? 0 : await page.evaluate(() => (window as unknown as { __refused: number }).__refused)
        await context.close()
        return { rests, refused }
      }
      const kept = await walk(true), none = await walk(false)
      expect(none.refused, 'levels that would have been taken from what was kept').toBeGreaterThan(0)
      console.log(`[top-fit-cost] ${at}: ${none.refused} levels put on again; ${Object.entries(kept.rests).map(([k, v]) => `${k} ${v.split(' ').slice(0, 2).join(' ')}`).join('; ')}`)
      expect(kept.rests).toEqual(none.rests)
    })
  }
})
