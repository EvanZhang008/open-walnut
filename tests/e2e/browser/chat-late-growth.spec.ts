/**
 * Late growth above a reader further up in a session chat never moves the line they read.
 *
 * The chat box has `overflow-anchor: none`, so whatever grows after the rows are drawn must have its
 * reader's place put back by hand. With the experiment chat_reader_anchor on, one hold does that for
 * every cause (web/src/components/sessions/reader-anchor.ts): it keeps the line in the middle of the box
 * after each commit of the chat and whenever a row changes size by itself. These tests build the ways a
 * chat grows late with no hold of their own and measure how far the line read moves (and, after a jump,
 * the target). 2026-12-12, with the experiment off: 200 px for 200 px of growth, 152 px for a picture.
 *
 *  1. Thread card rows (experiment threads_chat_cards) that come when the threads store answers late:
 *     a card above the view and one in view above the line read gain their parent line and foot.
 *  2. A picture above the reader that loads late: (a) above the view, (b) in view above the line read.
 *  3. Any late growth: a taller min-height set by the test on (a) a row above the view, (b) a row in
 *     view above the line read, (c) a row under the line read.
 *  4. A jump to a message from the outline (a pin): hidden lines (a status report) land late inside the
 *     target, between its top and the middle of the box, and its one closed line of Walnut's own lines
 *     counts one more. The target stays where the jump put it.
 *  5. Where a jump puts its target (no experiment): in the room the chat shows rows in, the box less
 *     what lies over its top. A message that fits lands in the room's middle; one taller than the
 *     room lands with its start at the room's top (2026-12-13, the user's chat: a thread's card 445 px
 *     tall, and a reply 1188 px tall jumped to showed its middle, its first 426 px behind the card).
 *  6. The box narrows and comes back (no experiment): the session's Files window opens (the chat
 *     becomes a narrow column, every reply wraps again, and what lies over its top is another
 *     height there), then closes. The line read is back where it was (2026-12-13, the user's chat:
 *     169 px off after one round, 53 px on another chat). A reader who scrolls while it is narrow
 *     stays where they went.
 *
 * Each test is written as the product should behave (the line within 1 px) and prints one LATE_GROWTH
 * line with what it measured. The chat's rows and stream are mocked (mock-session-harness.ts); the
 * thread cards need a real lead task on the test server (made here and removed after).
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { openOutline } from './outline-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { ANCHOR_ON, at, fillerRows, heightOf, openChat, pinExperiment, readingAt, report, scrollSettled, wheelToMiddle, worstDrift } from './chat-late-growth-helpers'

test.describe.configure({ timeout: 180_000 })

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)

/** The reader is further up: more than 300 px of the chat stand under the view. */
async function expectFurtherUp(hist: Locator, words: string) {
  const r = (await readingAt(hist, words))!
  expect(r.fromEnd, `the reader is further up (${r.fromEnd} px from the end)`).toBeGreaterThan(300)
  return r
}

// ─── 3. Any late growth ─────────────────────────────────────────────────────────────────────

/** Which row of the chat stands where, measured now: the last one wholly above the view, the last one wholly in view above the line read, and the first one wholly under it. */
const rowsAround = (hist: Locator, words: string) => hist.evaluate((box, want) => {
  const edge = box.getBoundingClientRect()
  const line = [...box.querySelectorAll('.session-msg p')].find((p) => p.textContent === want)!.getBoundingClientRect()
  const rows = [...box.querySelectorAll('[data-message-id]')].filter((r) => !r.parentElement?.closest('[data-message-id]'))
  const id = (r: Element | undefined) => r?.getAttribute('data-message-id') ?? null
  return {
    aboveView: id(rows.filter((r) => r.getBoundingClientRect().bottom < edge.top).at(-1)),
    inViewAbove: id(rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= edge.top && b.bottom <= line.top && b.height > 0 }).at(-1)),
    underLine: id(rows.find((r) => { const b = r.getBoundingClientRect(); return b.top >= line.bottom && b.top < edge.bottom }))
  }
}, words)

for (const where of ['aboveView', 'inViewAbove', 'underLine'] as const) {
  test(`late growth: a taller min-height on a row ${where === 'aboveView' ? 'above the view' : where === 'inViewAbove' ? 'in view above the line read' : 'under the line read'} leaves the line read still`, async ({ page }, info) => {
    await pinExperiment(page, false)
    const rows = fillerRows(10)
    const { hist, errors } = await openChat(page, rows, { first: 'LG_ASK 0' })
    await expect(hist).toContainText('LG_FILL 19.5', { timeout: 30_000 })
    const words = 'LG_FILL 9.3 a line of an older answer.'
    await wheelToMiddle(page, hist, words)
    const before = await expectFurtherUp(hist, words)
    const target = (await rowsAround(hist, words))[where]
    expect(target, `a row ${where} exists`).not.toBeNull()
    const sel = `[data-message-id="${target}"]`
    const tall = await heightOf(hist, sel)
    // The row grows by 200 px, as anything drawn late would grow it.
    await hist.evaluate((box, s) => { const el = box.querySelector(s) as HTMLElement; el.style.minHeight = `${el.getBoundingClientRect().height + 200}px` }, sel)
    await expect.poll(() => heightOf(hist, sel)).toBeGreaterThanOrEqual(tall + 199)
    const { worst, signed, final, seen } = await worstDrift(page, hist, words, before.line)
    const after = (await readingAt(hist, words))!
    report(`3-${where}`, { run: info.repeatEachIndex, row: target, grew: Math.round((await heightOf(hist, sel)) - tall), moved: final, worst: signed, scrollTopDelta: after.scrollTop - before.scrollTop, scrollHeightDelta: after.scrollHeight - before.scrollHeight, fromEnd: before.fromEnd })
    expect(worst, seen).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })
}

// ─── 2. A picture that loads late ───────────────────────────────────────────────────────────────

const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#4a78aa"/></svg>'

for (const where of ['aboveView', 'inViewAbove'] as const) {
  test(`late picture: one ${where === 'aboveView' ? 'above the view' : 'in view above the line read'} loads late and the line read stays`, async ({ page }, info) => {
    await pinExperiment(page, false)
    const rows = fillerRows(8)
    const url = `/api/images/lg-late-${where}-${info.repeatEachIndex}.png`
    // Above the view: in an answer far above. In view: after the first paragraph of the answer read.
    const host = where === 'aboveView' ? 'lg-f3' : 'lg-f9'
    const row = rows.find((r) => r.msgId === host)!
    const paras = (row.text as string).split('\n\n')
    row.text = [paras[0], `![Late chart](${url})`, ...paras.slice(1)].join('\n\n')
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    await page.route(`**${url}`, async (route) => { await gate; await route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }) })
    try {
      const { hist, errors } = await openChat(page, rows, { first: 'LG_ASK 0' })
      await expect(hist).toContainText('LG_FILL 15.5', { timeout: 30_000 })
      const image = hist.getByRole('img', { name: 'Late chart' })
      await expect(image).toBeAttached()
      const words = 'LG_FILL 9.4 a line of an older answer.'
      await wheelToMiddle(page, hist, words)
      const before = await expectFurtherUp(hist, words)
      const imgBox = await image.evaluate((el, box) => { const r = el.getBoundingClientRect(); const e = (box as Element).getBoundingClientRect(); return { top: r.top - e.top, height: r.height } }, (await hist.elementHandle())!)
      // Where the picture stands before it loads: above the view, or in view above the line read.
      if (where === 'aboveView') expect(imgBox.top + imgBox.height).toBeLessThan(0)
      else { expect(imgBox.top).toBeGreaterThanOrEqual(0); expect(imgBox.top).toBeLessThan(before.line) }
      release()
      await expect.poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(240)
      await expect.poll(() => image.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(imgBox.height + 50)
      const { worst, signed, final, seen } = await worstDrift(page, hist, words, before.line)
      const after = (await readingAt(hist, words))!
      const grew = Math.round((await image.evaluate((el) => el.getBoundingClientRect().height)) - imgBox.height)
      report(`2-${where}`, { run: info.repeatEachIndex, grew, moved: final, worst: signed, scrollTopDelta: after.scrollTop - before.scrollTop, scrollHeightDelta: after.scrollHeight - before.scrollHeight, fromEnd: before.fromEnd })
      expect(worst, seen).toBeLessThanOrEqual(1)
      expect(errors).toEqual([])
    } finally {
      release()
    }
  })
}

// ─── 1. Thread card rows that land late ─────────────────────────────────────────────────────────

test.describe('thread cards', () => {
  const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
  const PROJECT = `Late cards ${STAMP}`
  const made: string[] = []
  const lead = { task: '' }
  const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']
  const T = { parent: 'th-00000000ef01', a: 'th-00000000ef02', b: 'th-00000000ef03' }
  const now = Date.now()
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  const A_AT = ago(40)
  const B_AT = ago(20)
  const filed = (iso: string) => new Date(Date.parse(iso) + 1_300).toISOString()
  const PART_A = 'LG_PART_A The first bed is planted.'
  const PART_B = 'LG_PART_B The second bed is watered.'
  const AFTER = Array.from({ length: 8 }, (_, n) => `LG_AFTER ${n} a line after the card.`)
  const END_CA = `<walnut-card thread="${T.a}" state="answered" latest="Planted"/>`
  const END_CB = `<walnut-card thread="${T.b}" state="answered" latest="Watered"/>`
  const WRITTEN = {
    'lg-c1': [cardOpenLine(T.a), PART_A, END_CA].join('\n'),
    'lg-c2': [cardOpenLine(T.b), PART_B, END_CB, '', AFTER.join('\n\n')].join('\n'),
  }
  const stamp = (rows: Array<Record<string, unknown>>, base: number) => rows.map((r, i) => ({ ...r, timestamp: ago(base - i * 0.01) }))
  const ROWS = [
    ...stamp(fillerRows(4), 60),
    { role: 'user', text: `LG_CARD_ASK one ${STAMP}`, timestamp: ago(41), msgId: 'lg-cu1' },
    { role: 'assistant', text: PART_A, hidden: [cardOpenLine(T.a), END_CA].join('\n'), timestamp: A_AT, msgId: 'lg-c1', wrote: [{ id: T.a, title: `First bed ${STAMP}`, turnAt: filed(A_AT) }] },
    ...stamp(fillerRows(2, 8), 35),
    { role: 'user', text: `LG_CARD_ASK two ${STAMP}`, timestamp: ago(21), msgId: 'lg-cu2' },
    { role: 'assistant', text: [PART_B, ...AFTER].join('\n\n'), hidden: [cardOpenLine(T.b), END_CB].join('\n'), timestamp: B_AT, msgId: 'lg-c2', wrote: [{ id: T.b, title: `Second bed ${STAMP}`, turnAt: filed(B_AT) }] },
    ...stamp(fillerRows(3, 12), 15),
  ]
  const thread = (id: string, title: string, rowAt: string, row: string, part: string) => ({
    id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: ago(45), updatedAt: filed(rowAt),
    branchOf: { id: T.parent, by: 'node', at: ago(45), via: 'said' },
    messages: [{ id: `tm-${id.slice(3)}`, at: ago(45), text: 'How is the bed?', via: 'chat', sid: MOCK_SESSION_ID, answer: { at: filed(rowAt), text: part, part: true, sid: MOCK_SESSION_ID } }],
    turnWrites: [{ sid: MOCK_SESSION_ID, at: filed(rowAt), row }],
  })
  const THREADS = [
    { id: T.parent, title: `Planting ${STAMP}`, titled: true, state: 'working', createdAt: ago(90), updatedAt: ago(90), messages: [{ id: 'tm-00000000ef11', at: ago(90), text: 'Plan the planting.', via: 'chat' }] },
    thread(T.a, 'First bed', A_AT, 'lg-c1', PART_A),
    thread(T.b, 'Second bed', B_AT, 'lg-c2', PART_B),
  ]

  test.beforeAll(async ({ request }) => {
    test.setTimeout(300_000)
    if (TEST_PORT === 3456) throw new Error('This spec writes tasks: run it on a test server, never production')
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
    lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
    made.push(lead.task)
  })

  test.afterAll(async ({ request }) => {
    for (const id of made) await removeTask(request, id)
  })

  /** The lead's threads list, answered only once `gate` is open; every read of it counted. */
  async function holdThreads(page: Page) {
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const reads = { n: 0, answered: 0 }
    await page.route((url) => url.pathname === `/api/v1/tasks/${lead.task}/threads`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      reads.n++
      await gate
      reads.answered++
      await route.fulfill({ json: { threads: THREADS } })
    })
    return { open, reads }
  }

  test('thread cards: rows a card gains when the threads store answers late leave the line read still', async ({ page }, info) => {
    await pinPageFlags(page, { ...Object.fromEntries(FLAGS.map((f) => [f, true])), chat_reader_anchor: ANCHOR_ON }, ['top_thread', 'chat_hidden_parts'])
    const store = await holdThreads(page)
    const { hist, errors, panel } = await openChat(page, ROWS, { written: WRITTEN, record: { taskId: lead.task, project: PROJECT }, first: 'LG_CARD_ASK' })
    await pickCards(page, panel)
    const card = (id: string) => `[data-testid="chat-thread-card"][data-thread-id="${id}"]`
    const row = (id: string) => `[data-message-id="${id}"]`
    await expect(hist).toContainText(AFTER[7]!, { timeout: 30_000 })
    await expect.poll(() => store.reads.n, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(store.reads.answered).toBe(0)
    const words = AFTER[3]!
    await wheelToMiddle(page, hist, words)
    const before = await expectFurtherUp(hist, words)
    // The first reply with a card stands above the view, the second one's part in view above the line read.
    const place = (sel: string) => hist.evaluate((box, s) => { const r = box.querySelector(s)!.getBoundingClientRect(); const e = box.getBoundingClientRect(); return { top: r.top - e.top, bottom: r.bottom - e.top } }, sel)
    expect((await place(row('lg-c1'))).bottom).toBeLessThan(0)
    const partB = (await readingAt(hist, PART_B))!
    expect(partB.line).toBeGreaterThanOrEqual(0)
    expect(partB.line).toBeLessThan(before.line)
    const ha = await heightOf(hist, row('lg-c1'))
    const above = () => hist.evaluate((box, w) => {
      const line = [...box.querySelectorAll('.session-msg p')].find((p) => p.textContent === w)!.getBoundingClientRect()
      return Math.round(line.top - box.querySelector('[data-message-id="lg-c2"]')!.getBoundingClientRect().top)
    }, words)
    const aboveBefore = await above()
    // The store answers now: each card draws what it reads from it (its title, parent line and foot).
    store.open()
    await expect(hist.locator(card(T.b)).getByTestId('chat-thread-card-title')).toHaveText(`Second bed ${STAMP}`, { timeout: 15_000 })
    await expect(hist.locator(card(T.a))).toHaveCount(1)
    // What landed between the top of the reply read and its line read, and in the reply above the view.
    await expect.poll(async () => (await above()) - aboveBefore, { timeout: 15_000 }).toBeGreaterThan(10)
    const { worst, signed, final, seen } = await worstDrift(page, hist, words, before.line)
    const after = (await readingAt(hist, words))!
    const grewA = Math.round((await heightOf(hist, row('lg-c1'))) - ha)
    const grewB = (await above()) - aboveBefore
    report('1-cards', { run: info.repeatEachIndex, grewA, grewB, moved: final, worst: signed, scrollTopDelta: after.scrollTop - before.scrollTop, scrollHeightDelta: after.scrollHeight - before.scrollHeight, fromEnd: before.fromEnd })
    expect(worst, seen).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })
})

// ─── 4. A jump to a message, then hidden lines land late inside the target ────────────────────────

const OPEN_A = cardOpenLine('th-00000000ee01')
const END_A = '<walnut-card thread="th-00000000ee01" state="answered" latest="the first part"/>'
const OPEN_B = cardOpenLine('th-00000000ee02')
const END_B = '<walnut-card thread="th-00000000ee02" state="working"/>'
/** A status report: hidden lines that stay marks where they were written, drawn once the raw read answers. */
const REPORT = ['FOR_USER_STATE: working', 'FOR_USER_NOW: LG the second bed is next', 'FOR_USER_ASK: none']
const ACK = '<walnut-turn status="agent-ack"/>'

// Card lines are Walnut's own: with hidden parts shown they go into the reply's ONE closed line at its
// end, wherever they were written (hidden-card-lines-model.ts replyDrawn), and that line is there
// before the raw read answers. What still lands late between the target's top and the middle is a
// hidden line that is no line of Walnut's own (the status report, drawn as marks where written); the
// closed line's count grows late too, by a turn-end line only the reply as written holds.
test('after a jump to a message from the outline, hidden lines that land late between its top and the middle leave the target where the jump put it', async ({ page }, info) => {
  await pinExperiment(page, true)
  const said = Array.from({ length: 10 }, (_, n) => `LG_T ${n} the target answer, line ${n}.`)
  const rows = [
    ...fillerRows(6),
    { role: 'user', text: 'LG_TARGET_ASK where is it?', timestamp: at(40), msgId: 'lg-tu' },
    { role: 'assistant', timestamp: at(41), msgId: 'lg-target', text: said.join('\n\n'), hidden: [...REPORT, END_A, OPEN_B, END_B].join('\n') },
    ...fillerRows(6, 12).map((r) => ({ ...r, timestamp: at(50 + Number(String(r.msgId).slice(4))) })),
  ]
  // As written: the report and two card lines after its second paragraph (above the middle once the
  // jump centres it), a card line and the turn-end line at its end.
  const written = { 'lg-target': [said[0], '', said[1], ...REPORT, END_A, '', OPEN_B, said.slice(2).join('\n\n'), END_B, ACK].join('\n') }
  let land!: () => void
  const hold = { wait: new Promise<void>((done) => { land = done }) }
  const pin = { msgId: 'lg-target', label: 'LG_T target', role: 'assistant', timestamp: at(41), pinnedAt: at(60) }
  const { hist, errors, rawReads, panel } = await openChat(page, rows, { written, hold, record: { pinnedMessages: [pin] }, first: 'LG_ASK' })
  await expect(hist).toContainText('LG_FILL 23.5', { timeout: 30_000 })
  await expect.poll(() => rawReads.length, { timeout: 30_000 }).toBeGreaterThan(0)
  // The jump, as a person makes it: the outline's row of the pin.
  const toc = panel.locator('.session-toc')
  await expect(toc.locator('.session-toc-tick')).toHaveCount(1, { timeout: 30_000 })
  const outline = await openOutline(toc)
  await outline.locator('.session-toc-row').first().click()
  await scrollSettled(hist)
  // The pointer leaves the outline (it closes), without a wheel or a press in the chat.
  const box = (await hist.boundingBox())!
  await page.mouse.move(box.x + box.width + 300, box.y + 20)
  await scrollSettled(hist)
  const top = said[0]
  const before = await expectFurtherUp(hist, top)
  const middle = (await readingAt(hist))!
  // The target is in the upper half: its first line above the middle, the middle line inside it.
  expect(before.line).toBeGreaterThanOrEqual(0)
  expect(before.line).toBeLessThan(before.boxHeight / 2)
  expect(middle.row).toBe('lg-target')
  const rowTop = () => hist.evaluate((el) => Math.round((el.querySelector('[data-message-id="lg-target"] .session-msg')!.getBoundingClientRect().top - el.getBoundingClientRect().top) * 10) / 10)
  const rowBefore = await rowTop()
  const marksAbove = () => hist.evaluate((el, w) => {
    const p = [...el.querySelectorAll('.session-msg p')].find((x) => x.textContent === w)!.getBoundingClientRect()
    return [...el.querySelectorAll('[data-message-id="lg-target"] [data-testid="hidden-mark"]')].filter((m) => { const r = m.getBoundingClientRect(); return r.height > 0 && r.bottom <= p.top + 1 }).reduce((s, m) => s + m.getBoundingClientRect().height, 0)
  }, middle.text)
  const marksBefore = await marksAbove()
  // The reply's one closed line is there already, with the card lines the row was served with; no mark yet.
  const target = hist.locator('[data-message-id="lg-target"]')
  const closedLabel = target.getByTestId('hidden-thread-fold').locator('.tool-run-label')
  await expect(target.getByTestId('hidden-thread-run')).toHaveCount(1)
  await expect(closedLabel).toHaveText('Walnut hid 3 thread lines')
  await expect(target.getByTestId('hidden-mark')).toHaveCount(0)
  land()
  await expect.poll(() => target.getByTestId('hidden-mark').count(), { timeout: 15_000 }).toBe(REPORT.length)
  await expect(target.getByTestId('hidden-mark')).toHaveText(REPORT)
  // The report's lines landed between the target's top and the middle line.
  await expect.poll(marksAbove, { timeout: 15_000 }).toBeGreaterThan(marksBefore + 10)
  // The closed line stays one, at the reply's end, and now counts the turn-end line too.
  await expect(closedLabel).toHaveText('Walnut hid 3 thread lines and 1 turn-end line', { timeout: 15_000 })
  await expect(target.getByTestId('hidden-thread-run')).toHaveCount(1)
  const { worst, signed, final, seen } = await worstDrift(page, hist, top, before.line)
  const mid = await worstDrift(page, hist, middle.text, (await readingAt(hist, middle.text))!.line)
  const after = (await readingAt(hist, top))!
  report('4-jump', { run: info.repeatEachIndex, grewBetween: Math.round(await marksAbove() - marksBefore), targetMoved: final, targetWorst: signed, rowTopMoved: Math.round(((await rowTop()) - rowBefore) * 10) / 10, middleLine: middle.text, middleMovedAfter: mid.final, scrollTopDelta: after.scrollTop - before.scrollTop, fromEnd: before.fromEnd, targetLineAtJump: before.line })
  expect(worst, seen).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})

// ─── 5. Where a jump puts its target ────────────────────────────────────────────────────────

for (const anchorOn of [false, true]) {
  test(`a jump from the outline puts a message taller than the room at the room's top, and one that fits in its middle (reader anchor ${anchorOn ? 'on' : 'off'})`, async ({ page }, info) => {
    await pinExperiment(page, false, { chat_reader_anchor: anchorOn })
    const tall = Array.from({ length: 40 }, (_, n) => `LG_TALL ${n} a long answer, paragraph ${n}.`)
    const rows = [
      ...fillerRows(6),
      { role: 'user', text: 'LG_TALL_ASK say it all', timestamp: at(40), msgId: 'lg-tall-u' },
      { role: 'assistant', timestamp: at(41), msgId: 'lg-tall', text: tall.join('\n\n') },
      { role: 'user', text: 'LG_SHORT_ASK and in short?', timestamp: at(42), msgId: 'lg-short-u' },
      { role: 'assistant', timestamp: at(43), msgId: 'lg-short', text: 'LG_SHORT one line.' },
      ...fillerRows(6, 12).map((r) => ({ ...r, timestamp: at(50 + Number(String(r.msgId).slice(4))) })),
    ]
    const pins = [
      { msgId: 'lg-tall', label: 'LG_PIN_TALL', role: 'assistant', timestamp: at(41), pinnedAt: at(60) },
      { msgId: 'lg-short', label: 'LG_PIN_SHORT', role: 'assistant', timestamp: at(43), pinnedAt: at(61) },
    ]
    const { hist, errors, panel } = await openChat(page, rows, { record: { pinnedMessages: pins }, first: 'LG_ASK' })
    await expect(hist).toContainText('LG_FILL 23.5', { timeout: 30_000 })
    // A thread's card floats under the header and the chat runs on under it: the box's padding and
    // scroll padding clear it (chat-reading.css), here 380 px of them.
    await page.addStyleTag({ content: '.session-panel-body .session-history { padding-top: 380px !important; scroll-padding-top: 380px !important; }' })
    await expect.poll(() => hist.evaluate((el) => getComputedStyle(el).scrollPaddingTop)).toBe('380px')
    const geometry = (id: string) => hist.evaluate((el, msg) => {
      const cs = getComputedStyle(el)
      const edge = el.getBoundingClientRect()
      const room = { top: edge.top + parseFloat(cs.scrollPaddingTop), bottom: edge.bottom - (parseFloat(cs.scrollPaddingBottom) || 0) }
      const r = el.querySelector(`[data-message-id="${msg}"]`)!.getBoundingClientRect()
      return { roomTop: Math.round(room.top - edge.top), roomH: Math.round(room.bottom - room.top), top: Math.round(r.top - room.top), h: Math.round(r.height), centreOff: Math.round((r.top + r.bottom) / 2 - (room.top + room.bottom) / 2) }
    }, id)
    const toc = panel.locator('.session-toc')
    await expect(toc.locator('.session-toc-tick')).toHaveCount(2, { timeout: 30_000 })
    const jump = async (label: string) => {
      // The way in is tried again from outside the outline: its panel was seen closed again with
      // the pointer still where this test left it, and the click then waited out the whole test
      // (2026-12-13, WebKit on a Linux dev host, 4 runs of 6; what closed it was not found, 8 runs
      // with a recorder on never showed it). What is measured here is where the jump lands.
      await expect(async () => {
        const outline = await openOutline(toc)
        await outline.locator('.session-toc-row', { hasText: label }).first().click({ timeout: 5_000 })
      }).toPass({ timeout: 60_000 })
      await scrollSettled(hist)
      const box = (await hist.boundingBox())!
      await page.mouse.move(box.x + box.width + 300, box.y + 20)
      await scrollSettled(hist)
    }
    await jump('LG_PIN_TALL')
    const t = await geometry('lg-tall')
    expect(t.roomTop, 'the card covers the box\'s top').toBe(380)
    expect(t.h, 'the message is taller than the room').toBeGreaterThan(t.roomH)
    // Its start stands at the room's top, in view: never above it, behind the card.
    expect(t.top, JSON.stringify(t)).toBeGreaterThanOrEqual(-1)
    expect(t.top, JSON.stringify(t)).toBeLessThanOrEqual(12)
    await jump('LG_PIN_SHORT')
    const s = await geometry('lg-short')
    expect(s.h).toBeLessThan(s.roomH)
    expect(Math.abs(s.centreOff), JSON.stringify(s)).toBeLessThanOrEqual(2)
    report('5-jump-room', { run: info.repeatEachIndex, anchorOn, tall: t, short: s })
    expect(errors).toEqual([])
  })
}

// ─── 6. The box narrows and comes back ──────────────────────────────────────────────────────

/**
 * The page drew since: a change of the box's size is seen, and a line put back, only in a frame.
 * 2026-12-13, WebKit on a Linux dev host: after the Files window first opened the page drew no
 * frame for over 2 s (its timers ran, it was visible and focused), the test read the place in
 * between and saw the line 412 px off; the first frame after put it back, 0 px off.
 */
const drawn = (hist: Locator) => hist.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

/** Replies of long paragraphs: each wraps to more lines in a narrow column. */
const wideLine = (i: number, n: number) => `LG_WIDE ${i}.${n} ` + Array.from({ length: 28 }, (_w, k) => `word${k}`).join(' ') + '.'
/**
 * A chat of long replies whose top cover is taller in the narrow column of the Files window, and
 * settles there a moment after the column narrowed (its card wraps again, the composer too): the
 * box changes height once more, with the first resize's hold still in flight.
 */
async function wideChat(page: Page, anchorOn: boolean) {
  await pinExperiment(page, false, { chat_reader_anchor: anchorOn })
  const rows = Array.from({ length: 24 }, (_r, i) => (i % 2 === 0
    ? { role: 'user', text: `LG_ASK ${i}`, timestamp: at(i), msgId: `lg-w${i}` }
    : { role: 'assistant', timestamp: at(i), msgId: `lg-w${i}`, text: Array.from({ length: 5 }, (_l, n) => wideLine(i, n)).join('\n\n') }))
  const chat = await openChat(page, rows, { first: 'LG_ASK' })
  await expect(chat.hist).toContainText('LG_WIDE 23.4', { timeout: 30_000 })
  await page.addStyleTag({ content: `
    .session-panel-body .session-history { padding-top: 200px !important; scroll-padding-top: 200px !important; }
    .open-walnut-fullscreen .session-panel-body .session-history { padding-top: 260px !important; scroll-padding-top: 260px !important; }
    .lg-settled .open-walnut-fullscreen .session-panel-body .session-history { padding-top: 340px !important; scroll-padding-top: 340px !important; margin-bottom: 36px !important; }` })
  await expect.poll(() => chat.hist.evaluate((el) => getComputedStyle(el).scrollPaddingTop)).toBe('200px')
  await chat.hist.evaluate((el) => {
    const wide = el.clientWidth
    // A task after the frame that narrowed the box, before the next frame: as a commit of the page is.
    new ResizeObserver(() => { if (el.clientWidth < wide - 60) setTimeout(() => document.documentElement.classList.add('lg-settled'), 0); else document.documentElement.classList.remove('lg-settled') }).observe(el)
  })
  const width = await chat.hist.evaluate((el) => el.clientWidth)
  /** The Files window opens: the chat is its narrow column, settled. */
  const narrow = async () => {
    await chat.panel.locator('.session-header-tool').filter({ hasText: 'Files' }).first().click()
    await expect.poll(() => chat.hist.evaluate((el) => el.clientWidth), { timeout: 15_000 }).toBeLessThan(width - 60)
    await drawn(chat.hist)
    await expect.poll(() => chat.hist.evaluate((el) => getComputedStyle(el).scrollPaddingTop)).toBe('340px')
    await scrollSettled(chat.hist)
  }
  /** It closes: the chat is as wide as it was, settled. */
  const back = async () => {
    await page.keyboard.press('Escape')
    await expect.poll(() => chat.hist.evaluate((el) => el.clientWidth), { timeout: 15_000 }).toBe(width)
    await drawn(chat.hist)
    await scrollSettled(chat.hist)
    await page.waitForTimeout(1000)
  }
  return { ...chat, width, narrow, back }
}

for (const anchorOn of [false, true]) {
  test(`the Files window opened and closed leaves the line read where it was (reader anchor ${anchorOn ? 'on' : 'off'})`, async ({ page }, info) => {
    const { hist, errors, width, narrow, back } = await wideChat(page, anchorOn)
    const words = wideLine(13, 2)
    await wheelToMiddle(page, hist, words)
    const before = await expectFurtherUp(hist, words)
    await narrow()
    const inside = await hist.evaluate((el) => ({ width: el.clientWidth, scrollTop: el.scrollTop }))
    await back()
    const after = (await readingAt(hist, words))!
    report('6-files-round', { run: info.repeatEachIndex, anchorOn, width, narrow: inside.width, lineBefore: before.line, lineAfter: after.line, moved: Math.round((after.line - before.line) * 10) / 10, scrollTopDelta: after.scrollTop - before.scrollTop })
    expect(Math.abs(after.line - before.line), `the line read moved ${after.line - before.line} px`).toBeLessThanOrEqual(1)
    // A second round from there: the same.
    await narrow()
    await back()
    const again = (await readingAt(hist, words))!
    expect(Math.abs(again.line - before.line), `after a second round the line read moved ${again.line - before.line} px`).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })

  test(`a reader who scrolls in the narrow column of the Files window stays where they went once it closes (reader anchor ${anchorOn ? 'on' : 'off'})`, async ({ page }, info) => {
    const { hist, errors, narrow, back } = await wideChat(page, anchorOn)
    const words = wideLine(13, 2)
    await wheelToMiddle(page, hist, words)
    const before = await expectFurtherUp(hist, words)
    await narrow()
    // Up the chat with a real wheel, in the narrow column: the place they stop at is theirs.
    const box = (await hist.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75)
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -500); await page.waitForTimeout(150) }
    await scrollSettled(hist)
    const went = (await readingAt(hist))!
    expect(went.text, 'another line stands in the middle now').not.toBe(words)
    await back()
    const after = (await readingAt(hist, words))!
    const there = (await readingAt(hist, went.text))!
    report('6-files-let-go', { run: info.repeatEachIndex, anchorOn, lineBefore: before.line, lineAfter: after.line, went: went.text.slice(0, 16), wentAt: there.line, boxHeight: there.boxHeight })
    // Not taken back to the line read before the window opened, and the line they went to is in view.
    expect(after.line - before.line, `the old line stands ${after.line - before.line} px lower than it did`).toBeGreaterThan(200)
    expect(there.line, 'the line they went to is in view').toBeGreaterThanOrEqual(0)
    expect(there.line, 'the line they went to is in view').toBeLessThan(there.boxHeight)
    expect(errors).toEqual([])
  })
}
