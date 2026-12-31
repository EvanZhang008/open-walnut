/**
 * What the lighter cards fold, count and line up (threads_light_card), at 1510, 390 and 320 px, made-up garden threads:
 *  1. By conversation the bar says what the List says: as many as the page has Acknowledge keys for, with a closed card whose
 *     answers he handled long ago asking for nothing.
 *  2. What he is through with is folded: neighbours of one thread are one line, "3 handled Requests", a press opens it to a line
 *     each, and nothing over it moves.
 *  3. His words with a picture: shut, no strip of it, "1 picture" beside More; open, the picture whole.
 *  4. "1 to 2 Choose", on the card a jump brought him to, starts where the card's words do; a phone, with no keys, has none.
 *  5. The foot of a narrow card: its keys are as tall as each other; what does not fit starts at the right edge, under the first row,
 *     and Acknowledge does not move as he opens what is handled.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { looksThrough, key, moved } from './thread-light-helpers'
import { cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { setScroll, shot } from './thread-look-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { ago, cardBase, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear', 'threads_fold_by_state', 'threads_light_card'])]
const WIDTHS = [1510, 390, 320] as const
type Width = (typeof WIDTHS)[number]
const CARDS = ['garden', 'beds', 'old', 'stain', 'photo'] as const
type Card = (typeof CARDS)[number]
const ID = (w: Width, c: Card) => `th-0fa${WIDTHS.indexOf(w)}${CARDS.indexOf(c)}0000000`
const UNREAD = { garden: 3, beds: 12, photo: 2 } as const, READS = 17
const LONG = 'The gate at the end of the path drags on the stone when it rains, and the post it hangs on leans to the left by a hand or so since the storm in the autumn. Please look at the post first and say what it needs before the frost comes.'
const lead = {} as Record<Width, string>, project = (w: Width) => `Fold plan ${w} ${STAMP}`
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
test.setTimeout(180_000)

/** One Request of card `c`: his message with one answer, handled or not. */
const asked = (w: Width, c: Card, n: number, min: number, done: boolean, more: object = {}) => {
  const code = `${WIDTHS.indexOf(w)}${CARDS.indexOf(c)}`, text = `Job ${n} is done, and the tools are back in the shed.`
  return { id: `tm-0fa${code}00000${n.toString(16)}0`, at: ago(min), text: `Please do job ${n}.`, asks: `Job ${n} of the ${c}`, via: 'chat', readsNothing: true, req: n, round: 'A', ...(done && c !== 'old' ? { readAt: ago(min - 2) } : {}),
    replies: [{ id: `rp-0fa${code}00000${n.toString(16)}`, name: 'A1', at: ago(min - 1), filedAt: ago(min - 1), kind: 'answer', from: 'answer', placed: true, text, ...(done ? { acted: { how: 'ack', at: ago(min - 2) } } : {}) }], answer: { text, at: ago(min - 1) }, ...more }
}
/** The card that asks him: the question under his message, as a write records it. */
const stain = (w: Width) => {
  const says = 'Two tins are on the shelf.', ask = 'Which one goes on the shed?', askId = `ask-${ID(w, 'stain')}`, options = ['Green', 'Black'], mine = asked(w, 'stain', 1, 34, true)
  const question = { ...mine.replies[0], at: ago(30), filedAt: ago(30), kind: 'ask', from: 'ask', text: says, ask, askId, options, acted: undefined }
  return { ...cardBase(STAMP, ID(w, 'stain'), 'Shed stain', 'needs', 30), reply: says, replyAt: ago(30), needsAt: ago(30), ask, askId, options: options.map((label, i) => ({ id: `o${i + 1}`, label })), messages: [{ ...mine, readAt: undefined, answer: undefined, replies: [question] }] }
}
const cards = (w: Width) => {
  const base = (c: Card, title: string, state: string, min: number) => cardBase(STAMP, ID(w, c), title, state, min)
  const run = (c: Card, done: number, unread: number, from: number) => Array.from({ length: done + unread }, (_, i) => asked(w, c, i + 1, from - i, i < done))
  return [
    { ...base('garden', 'Garden jobs', 'answered', 40), messages: run('garden', 10, 3, 60) },
    { ...base('beds', 'Bed jobs', 'answered', 70), messages: run('beds', 4, 12, 90) },
    // As an older store kept it: closed by the agent, each answer acknowledged, no message marked read.
    { ...base('old', 'Path jobs', 'answered', 100), messages: run('old', 3, 0, 110), closed: { at: ago(100), how: 'done', by: 'node' }, reply: 'Job 3 is done, and the tools are back in the shed.', replyAt: ago(107) },
    stain(w),
    { ...base('photo', 'Leaning gate', 'answered', 20), messages: [asked(w, 'photo', 1, 26, false, { text: LONG, images: ['/tmp/made-up/gate.png'] }), asked(w, 'photo', 2, 22, false, { text: 'And this hinge?', images: ['/tmp/made-up/hinge.png', '/tmp/made-up/bolt.png'] })] },
  ]
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome: home } = await discoverBrowserFixture(port)
  undo.push(await holdServerFlags(request, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true, threads_sweep: true }), await holdSweepMoment(request, home))
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  if (process.env.LOOK_SHOTS) fs.mkdirSync(process.env.LOOK_SHOTS, { recursive: true })
  for (const w of WIDTHS) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Folds ${w} ${STAMP}`, project: project(w), source: 'local' })).task.id)
    lead[w] = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project(w) })).task.id
    made.push(lead[w])
    fs.writeFileSync(`${home}/org/threads/${lead[w]}.json`, JSON.stringify({ version: 1, taskId: lead[w], threads: cards(w) }))
    await expect.poll(async () => (await threadsOf(request, lead[w])).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(CARDS.length)
  }
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id); for (const f of undo) await f(request) })

const theme = (process.env.LOOK_THEME ?? 'light') as 'light' | 'dark'
async function open(page: Page, w: Width, conversation = false): Promise<void> {
  // His pictures: a made-up one for each.
  await page.route('**/api/local-image?**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#7a9a6a"/><rect x="120" y="40" width="80" height="140" fill="#6b4a2f"/></svg>' }))
  const narrow = w < 500
  await preparePage(page, narrow ? { width: 1256, height: 775, theme } : { width: w, height: 1000, theme }, FLAGS)
  await openLead(page, project(w), ID(w, 'garden'))
  if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
  if (conversation) {
    await at(page, 'org-threads-view-time').click()
    if (narrow) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
    await expect(at(page, 'thread-time-item').first()).toBeVisible()
  }
  await framesDrawn(page, 10)
}
const edge = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: r.height } })
const ackKey = (page: Page) => at(page, 'thread-sweep-ack')

for (const w of WIDTHS) {
  const narrow = w < 500
  test(`${w}: By conversation counts the keys it has, as the List does, and folds what he handled`, async ({ page }) => {
    await open(page, w)
    await expect(ackKey(page)).toContainText(`${READS} to acknowledge`)
    await at(page, 'org-threads-view-time').click()
    if (narrow) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
    await expect(ackKey(page)).toContainText(`${READS} to acknowledge`)
    await expect.poll(async () => { await setScroll(page, 1e6); return at(page, 'thread-time-list').locator('[data-needs-him]:not([data-each="decide"])').count() }, { message: 'a key for each', timeout: 20_000 }).toBe(READS)
    await expect(at(page, 'thread-time-item').and(page.locator('.is-line, .is-read')), 'nothing he is through with stands among them').toHaveCount(0)
    const done = at(page, 'thread-time-rest-done'), under = at(page, 'thread-time-list-rest')
    await expect(done).toHaveText('Done\u00b717')
    await expect(under).toHaveCount(0)
    await done.click()
    const lines = under.getByTestId('thread-time-handled-key')
    await expect(lines).toHaveText([/^10 handled RequestsGarden jobs/, /^4 handled RequestsBed jobs/, /^3 handled RequestsPath jobs/])
    await expect(under.getByTestId('thread-time-item')).toHaveCount(0)
    const old = lines.nth(2)
    await old.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    await shot(page, under, `folds-${w}-lines`)
    expect(await moved(page, [lines.nth(0), lines.nth(1), old], async () => { await old.click(); await expect(under.getByTestId('thread-time-line')).toHaveCount(3) })).toEqual([0, 0, 0])
    await expect(under.getByTestId('thread-time-line')).toHaveText([/^Request 3 Job 3 of the old/, /^Request 2 Job 2 of the old/, /^Request 1 Job 1 of the old/])
    await under.getByTestId('thread-time-line').first().click()
    await expect(under).toContainText('Job 3 is done')
    await expect(under.getByTestId('thread-time-item').first(), 'handled, it says so').toContainText('Acknowledged')
    await expect(under).not.toContainText('Needs you')
    await under.getByText('Acknowledged').first().scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    await shot(page, under, `folds-${w}-open`)
    await old.click()
    await expect(under.getByTestId('thread-time-item')).toHaveCount(0)
  })

  test(`${w}: a picture of his is counted while his words are shut, and whole when they are open`, async ({ page }) => {
    await open(page, w)
    const card = page.locator(cardSel(ID(w, 'photo'))), long = card.locator('.org-request-mine').first(), short = card.locator('.org-request-mine').nth(1)
    await card.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    for (const [mine, says] of [[long, '1 picture'], [short, '2 pictures']] as const) {
      await expect(mine.locator('.org-request-pictures')).toHaveText(says)
      await expect(mine.locator('img').filter({ visible: true })).toHaveCount(0)
      expect([32, 52], 'one line or two, and no room under them').toContain(Math.round((await edge(mine)).h))
      const [count, more, words] = await Promise.all([edge(mine.locator('.org-request-pictures')), edge(mine.getByTestId('org-request-more')), edge(mine)])
      expect([count.right <= more.left, more.right <= words.right, count.left >= words.left]).toEqual([true, true, true])
    }
    // Nothing of the short words is under the count: they end before it, or it has the line under them.
    const words = await short.locator('.org-request-mine-words').evaluate((el) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), r = document.createRange(), at: Array<{ right: number; bottom: number }> = []
      while (walk.nextNode()) { r.selectNodeContents(walk.currentNode); at.push(...[...r.getClientRects()].filter((x) => x.width > 0).map((x) => ({ right: x.right, bottom: x.bottom }))) }
      return at
    }), over = await edge(short.locator('.org-request-more'))
    expect(words.length).toBeGreaterThan(1)
    expect(words.filter((x) => x.bottom > over.top + 4 && x.right > over.left)).toEqual([])
    await shot(page, card, `folds-${w}-picture`)
    await long.getByTestId('org-request-more').click()
    const img = long.locator('img')
    await expect(img).toHaveCount(1)
    await img.scrollIntoViewIfNeeded()
    await expect.poll(async () => (await edge(img)).h, { message: 'the picture has loaded' }).toBeGreaterThan(80)
    const [i, m] = await Promise.all([edge(img), edge(long)])
    expect([i.top >= m.top, i.bottom <= m.bottom, i.right <= m.right]).toEqual([true, true, true])
    await expect(long.locator('.org-request-pictures')).toHaveCount(0)
    await shot(page, card, `folds-${w}-picture-open`)
  })

  for (const conversation of [false, true]) test(`${w}: what the number keys do stands in line with the words, and a phone has no such line${conversation ? ', By conversation' : ''}`, async ({ page }) => {
    await open(page, w, conversation)
    await at(page, 'thread-sweep-decide').click()
    const card = conversation ? at(page, 'thread-time-item').and(page.locator(`[data-thread-id="${ID(w, 'stain')}"]`)) : page.locator(cardSel(ID(w, 'stain'))), line = card.getByTestId('thread-sweep-pick')
    await expect(card).toHaveAttribute('data-sweep-at', 'pick')
    await framesDrawn(page, 8)
    if (narrow) await expect(line).toBeHidden()
    else {
      await expect(line).toBeVisible()
      const box = await edge(line.locator('kbd').first()), words = await edge(card.locator('.org-request-name').first())
      expect(Math.abs(box.left - words.left), 'one left edge').toBeLessThanOrEqual(1)
      expect((await edge(card)).bottom - box.bottom, 'clear of the card\'s edge').toBeGreaterThanOrEqual(8)
    }
    await shot(page, card, `folds-${w}-choose${conversation ? '-conversation' : ''}`)
  })

  test(`${w}: the foot is one row, or its second starts at the right edge; Acknowledge stays as he opens what is handled`, async ({ page }) => {
    await open(page, w)
    for (const [c, handled] of [['garden', 10], ['beds', 4]] as const) {
      const card = page.locator(cardSel(ID(w, c))), foot = card.getByTestId('org-thread-light-foot')
      const reply = key(foot, 'Reply to thread\u2026'), line = foot.getByTestId('org-thread-handled'), ack = key(foot, `Acknowledge all ${UNREAD[c]}`)
      await looksThrough(card)
      await foot.scrollIntoViewIfNeeded()
      await framesDrawn(page, 8)
      await expect(line).toContainText(`${handled} handled`)
      const check = async (all: Locator | null) => {
        const [f, r, l, a] = await Promise.all([edge(foot), edge(reply), edge(line), edge(ack)]), x = all ? await edge(all) : null, right = f.right - parseFloat(await foot.evaluate((e) => getComputedStyle(e).paddingRight))
        const row = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2
        expect([Math.abs(row(l) - row(r)) <= 1, r.right <= l.left], 'the two at the left share the first row').toEqual([true, true])
        expect(new Set([r, l, a, ...(x && narrow ? [x] : [])].map((b) => Math.round(b.h))).size, `one height: ${JSON.stringify([r.h, l.h, a.h, x?.h])}`).toBe(1)
        expect(Math.abs(a.right - right), 'Acknowledge ends at the right edge').toBeLessThanOrEqual(2)
        if (row(a) > row(l) + 1) expect(a.top, 'its row is under the first').toBeGreaterThanOrEqual(l.bottom)
        else expect(a.left, 'beside the first two').toBeGreaterThanOrEqual(l.right)
        if (x) { const same = Math.abs(row(x) - row(a)) <= 1; expect(same ? x.right <= a.left : x.top >= a.bottom && Math.abs(x.right - right) <= 14, `Expand all is before it or under it, at the right: ${JSON.stringify([x, a])}`).toBe(true); expect(x.left).toBeGreaterThanOrEqual(f.left) }
      }
      await check(null)
      await shot(page, foot, `folds-${w}-foot-${c}`)
      const shut = await edge(line)
      expect(await moved(page, [reply, ack], async () => { await line.click(); await expect(foot.getByTestId('org-request-all')).toBeVisible() }), 'nothing he pressed beside moves').toEqual([0, 0])
      // Open, the line says "Collapse" at its end: it gets wider there, and nothing else of it moves.
      const wide = await edge(line)
      expect([wide.left - shut.left, wide.top - shut.top, wide.h - shut.h], 'the line stays where he pressed it').toEqual([0, 0, 0])
      await check(foot.getByTestId('org-request-all'))
      await shot(page, foot, `folds-${w}-foot-${c}-open`)
      await line.click()
    }
  })
}
