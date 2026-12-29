/**
 * A card or box he acknowledges, and a card the node takes away while he reads it, stay greyed in
 * place for the stay and then fade (experiment threads_ack_stays; web/src/components/org/ack-stay.ts,
 * leave-motion-stay.ts, thread-box-pictures.ts), and a write of his that did not go says why on the
 * card (thread-write-failure.tsx), with every flag production has on, page and server, on invented
 * garden cards of a project's lead on the Org page:
 *
 *  1. the incident: a card he has to read with two boxes, the node's update and his question with its
 *     answer; the node rewrites the update behind the page (its reads held); his press on the update's
 *     Acknowledge is taken (200), the box greys and stays "Acknowledged", the other box is untouched,
 *     and once the reads go the new words are a live box of their own; no failure line anywhere;
 *  2. the node then asks him on the thread while it is on screen (to read becomes to decide): what he
 *     reads and what he decides are one group, Needs you (main 0d5251e080), so the card keeps its place
 *     and its group, live, its word "Needs you", the card above still; no greyed copy and no
 *     "Moved to" line;
 *  3. a whole card's "Acknowledge all" after the node rewrote its update behind the page (no boxed
 *     card has one: drawn with threads_card_boxes off on the page) reads the words he saw, which stand
 *     as a reply of their own; the new words stay unread and are drawn live, no failure line;
 *  4. a Follow up whose send fails: his words stay in the box, with its "Not sent" line;
 *  5. the stay's end: he has the Clear all key (threads_ack_clear, on with every experiment), so no
 *     clock lets a greyed box go (main d5ae3ab7a9); at his Clear all what is greyed fades and goes;
 *  6. the card above a chat: his Acknowledge greys it in place, at the stay's end a plain fade;
 *  7. at 800 x 600, walk 1 again and a refused box press: no part of a box's foot overlaps another;
 *  8. a reload during a stay: nothing greyed, no error, the box read on the server;
 * 10. with no Clear all key, a stay's end seen two seconds late still fades what is greyed.
 * Over every walk the retired striped box (.thread-leaving-fill) is never in the page. Stills into
 * LEAVESTAY_OUT/stills, the incident's video into LEAVESTAY_OUT. Never production.
 */
import { fetchWholeThreads } from './threads-whole-answer'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { NEEDS, NET_ASK, STAMP, call, nodeThread } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import {
  OUT, PROD, RAIL, boxOf, boxesOf, cardSel, copyOf, endTimer, footClashes, holdReads, openCard, openLead,
  preparePage, press, resetSeen, resting, sampleFade, seen, still, untils, type View,
} from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Compost row ${STAMP}`
const lead = { task: '', sid: '' }
const top = { task: '', sid: '' }
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined

const W1440: View = { width: 1440, height: 900, theme: 'light' }
const VARIANTS: Array<[string, View]> = [['1440-light', W1440], ['1440-dark', { width: 1440, height: 900, theme: 'dark' }], ['800-light', { width: 800, height: 600, theme: 'light' }]]
const th = (n: number) => `th-${String(5100 + n).padStart(12, '0')}`
const tm = (n: number) => `tm-${String(7100 + n).padStart(12, '0')}`
/** The cards, by what they are for: the incident, the one above it, each walk's, and each still's. */
const C = { above: th(1), incident: th(2), follow: th(3), small: th(4), smallFail: th(5), reload: th(6), stale: th(7), top: th(8), moved: th(9), oneBox: th(10), late: th(11) } as const
const STILL = (v: string, k: 'boxes' | 'move' | 'follow' | 'stale') => th(20 + VARIANTS.findIndex(([n]) => n === v) * 4 + ['boxes', 'move', 'follow', 'stale'].indexOf(k))
const TOPICS = ['compost bins', 'leaf mould', 'worm bin', 'bean trench', 'nettle tea', 'comfrey patch', 'hot heap', 'bokashi bucket', 'mulch pile', 'wood chips']
const desc = (n: number, again = false) => `The ${TOPICS[n % TOPICS.length]} are turned${again ? '; the left one also needs a lid before the rain' : ' and the brown layer is topped up'}.`
const asked = (n: number) => `Is the ${TOPICS[n % TOPICS.length]} ready to spread?`
const answer = (n: number, again = false) => `${again ? 'Now yes' : 'Not yet'}: the ${TOPICS[n % TOPICS.length]} ${again ? 'went dark and crumbly this week' : 'needs two more weeks'}.`

// Each test on cards of its own: one that fails never skips the rest (its worker seeds a project anew).
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const cwd = `${fixtureRoot}/projects/walnut`
  // A task of the project with Threads of its own (the card above its chat); it makes the project's lead the one to reach.
  top.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Turn the heap ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(top.task)
  await send(request, 'patch', `/api/tasks/${top.task}`, { threads_on: true })
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const by = `task:${lead.task}`
  // Two boxes, oldest first: the node's own update (no answer says it), then his question and its answer.
  const twoBox = (id: string, n: number, minAgo: number) => ({
    id, title: `The ${TOPICS[n % TOPICS.length]} ${n} ${STAMP}`, titled: true, state: 'answered', by, reply_by: by, createdAt: at(minAgo + 30), updatedAt: at(minAgo),
    reply: desc(n), replyAt: at(minAgo + 4),
    messages: [{ id: tm(n), at: at(minAgo + 3), text: asked(n), via: 'chat', readsNothing: true, answer: { text: answer(n), at: at(minAgo + 2), part: true } }],
  })
  // The incident's card the oldest of Needs you, the card above it next: many cards above them, the top of the list out of view.
  const threads = [
    twoBox(C.incident, 2, 300), twoBox(C.above, 1, 290), twoBox(C.follow, 3, 40), twoBox(C.small, 4, 41), twoBox(C.smallFail, 5, 42), twoBox(C.reload, 6, 43), twoBox(C.stale, 7, 44), twoBox(C.moved, 9, 45), twoBox(C.late, 11, 46),
    // One box: his question's answer read (47 min ago), only the node's later update unread (40 min ago; review R1).
    (({ messages, ...t }) => ({ ...t, replyAt: at(40), updatedAt: at(40), messages: messages.map(({ readsNothing: _r, ...m }) => ({ ...m, readAt: at(47) })) }))(twoBox(C.oneBox, 10, 46)),
    ...VARIANTS.flatMap(([v], i) => (['boxes', 'move', 'follow', 'stale'] as const).map((k, j) => twoBox(STILL(v, k), 20 + i * 4 + j, 50 + i * 4 + j))),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  // The task's own card: its summary IS its answer, so both carry the same time.
  fs.writeFileSync(`${walnutHome}/org/threads/${top.task}.json`, JSON.stringify({ version: 1, taskId: top.task, threads: [{
    id: C.top, title: `The worm bin ${STAMP}`, titled: true, state: 'answered', by: `task:${top.task}`, reply_by: `task:${top.task}`, createdAt: at(40), updatedAt: at(5),
    reply: 'The worm bin is fed and the lid is back on.', replyAt: at(5),
    messages: [{ id: tm(80), at: at(9), text: 'Did the worms get the peelings?', via: 'chat', readsNothing: true, answer: { text: 'The worm bin is fed and the lid is back on.', at: at(5), part: true } }],
  }] }))
  releaseServer = await holdServerFlags(request, walnutHome, Object.fromEntries(PROD.map((f) => [f, true])))
  for (const t of [lead, top]) {
    await send(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: t.task })
    await expect.poll(async () => (t.sid = (await (await request.get(`/api/tasks/${t.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
  // Three cards in Needs you, opened by the node as it would (a card that waits on him needs its ask's context).
  for (let i = 0; i < 3; i++) await nodeThread(request, lead, 'needs')
  // The server reads the seeded cards (with threads_sqlite on, a file changed outside wins).
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === C.incident) ?? false, { timeout: 30_000 }).toBe(true)
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** The node writes on its thread (its session's caller id). */
const asNode = (request: APIRequestContext, id: string, data: Record<string, unknown>) => call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${id}`, data, lead.sid)
const toNeeds = (request: APIRequestContext, id: string) => asNode(request, id, { ...NEEDS, reply: NET_ASK })
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads/${id}`)).json()) as { thread: { state: string; replyAt?: string; messages: Array<{ id: string; readAt?: string; answer?: { readAt?: string }; replies?: Array<{ text: string; acted?: unknown }> }> } }).thread
const y = async (l: Locator) => Math.round((await l.boundingBox())!.y * 10) / 10
const pause = (page: Page, video: boolean) => (video ? page.waitForTimeout(1_000) : Promise.resolve())

/**
 * Walk 1: the node rewrites the update behind the page, his press on its box is taken; the box greys
 * and stays, the other box is untouched, the new words a live box of their own once the reads go.
 */
async function incident(page: Page, request: APIRequestContext, id: string, n: number, video = false): Promise<{ card: Locator; greyedTop: number }> {
  const card = await openCard(page, id)
  await expect(boxesOf(card)).toHaveCount(2)
  expect(await boxesOf(card).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ackId)), 'the update first, then his question').toEqual(['description', tm(n)])
  const update = boxOf(card, 'description')
  const question = boxOf(card, tm(n))
  await pause(page, video)
  const reads = await holdReads(page, lead.task)
  await asNode(request, id, { reply: desc(n, true), state: 'answered' })
  // The page heard the change and asked again: its reads are held, so it still draws the update he sees.
  await expect.poll(reads.held, { timeout: 15_000 }).toBeGreaterThan(0)
  await expect(update).toContainText(desc(n))
  // His key wholly in the list's view before its place is read: a click scrolls a key the view cuts into view
  // first (800 x 600: its top 3 px above the view's edge since 2026-12-20, the card's one field after the boxes),
  // and that scroll is the click's, not the box moving.
  await update.getByTestId('org-thread-entry-ack').scrollIntoViewIfNeeded()
  const pressedTop = await y(update)
  expect(await press(page, update.getByTestId('org-thread-entry-ack'), id), 'his press on the box is taken').toBe(200)
  const greyed = card.locator('[data-ack-stay-box]')
  await expect(greyed).toHaveCount(1)
  await expect(greyed).toContainText(desc(n))
  await expect(greyed.getByTestId('thread-ack-stay-label')).toHaveText('Acknowledged')
  await expect(question).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(question.getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(card).not.toHaveAttribute('data-ack-stay', '')
  await pause(page, video)
  await reads.release()
  // The new words: a live box of their own, with its own Acknowledge; the greyed one stays as he saw it.
  const fresh = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]:not([data-ack-stay-box])', { hasText: desc(n, true) })
  await expect(fresh).toHaveCount(1, { timeout: 15_000 })
  await expect(fresh.getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(greyed).toHaveCount(1)
  await expect(greyed).toContainText(desc(n))
  await expect(question.getByTestId('org-thread-entry-ack')).toBeVisible()
  await framesDrawn(page, 6)
  const greyedTop = await y(greyed)
  expect.soft(Math.abs(greyedTop - pressedTop), `the greyed box stays where he pressed it (it stood at ${pressedTop}, now at ${greyedTop})`).toBeLessThanOrEqual(1)
  if (Math.abs(greyedTop - pressedTop) > 1) await still(page, card, `incident-greyed-box-moved-after-read-${page.viewportSize()!.width}`)
  const order = await boxesOf(card).evaluateAll((els) => els.map((e) => `${(e as HTMLElement).dataset.entry}/${(e as HTMLElement).dataset.ackId}${e.hasAttribute('data-ack-stay-box') ? ' (greyed)' : ''}`))
  console.log('leavestay incident boxes after the read', JSON.stringify(order))
  const s = await seen(page)
  expect(s.writeFailed, 'no failure line').toBe(0)
  expect(s.listError, 'no list-wide error').toBe(0)
  await expect(page.getByTestId('org-thread-write-failed')).toHaveCount(0)
  await pause(page, video)
  return { card, greyedTop }
}

/**
 * Walk 2: the node asks him on a card he reads while it is on screen (to read becomes to decide). Both are
 * the one group Needs you, so nothing moves: the card keeps its place and its group, live, with its new
 * word; no greyed copy stays behind and no "Moved to" line is drawn. Returns the card.
 */
async function nodeMoves(page: Page, request: APIRequestContext, id: string, video = false): Promise<Locator> {
  const card = page.locator(cardSel(id))
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  const above = await card.evaluate((el) => {
    const list = Array.from(el.closest('[data-testid="org-thread-group"]')!.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])'))
    return list[list.indexOf(el as HTMLElement) - 1]?.dataset.threadId ?? null
  })
  const aboveCard = above ? page.locator(cardSel(above)) : null
  // The list's view: its own scroller (useThreadsHold.ts: scrollBoxOf the list's root), never a box inside the card that scrolls.
  const view = await card.evaluate((el) => {
    let box: HTMLElement = el.closest<HTMLElement>('[data-testid="org-threads"]')!.parentElement!
    while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
    const v = box.getBoundingClientRect()
    return { top: v.top, bottom: v.bottom }
  })
  const groupOf = () => card.evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? '')
  const group = await groupOf()
  const before = { own: await y(card), above: aboveCard ? await y(aboveCard) : null }
  // The words across the middle of his view are what he reads: they stand still. A card longer or shorter over them grows upward (2026-12-29).
  const read = await card.evaluate((el, mid) => {
    const all = [...el.querySelectorAll('p')].filter((p) => p.getClientRects().length && p.textContent!.trim())
    return all.sort((a, b) => Math.abs(a.getBoundingClientRect().top - mid) - Math.abs(b.getBoundingClientRect().top - mid))[0]!.textContent!
  }, (view.top + view.bottom) / 2)
  const words = card.locator('p').filter({ hasText: read, visible: true }).first(), stood = await y(words)
  await toNeeds(request, id)
  // The page drew the node's write: the card's own word asks him to decide.
  await expect(card.getByTestId('org-thread-state').first()).toHaveText('Needs you', { timeout: 15_000 })
  await framesDrawn(page, 10)
  // One group for what he reads and what he decides: the card is where it was, live, and nothing says it moved.
  await expect(card, 'the card is still drawn').toHaveCount(1)
  expect(await groupOf(), 'in the group it was drawn in').toBe(group)
  await expect(card, 'live: the node\'s ask greys nothing').not.toHaveAttribute('data-ack-stay', '')
  await expect(copyOf(page, id), 'no greyed copy: it left no place').toHaveCount(0)
  await expect(page.locator(`${RAIL} [data-testid="org-thread-move-note"][data-moved-id="${id}"]`), 'no "Moved to" line').toHaveCount(0)
  await expect(page.locator(`${RAIL} [data-testid="thread-stay-went"]`), 'no line saying where it went').toHaveCount(0)
  const after = { own: await y(card), above: aboveCard ? await y(aboveCard) : null }
  console.log('leavestay node ask tops', JSON.stringify({ above, before, after, words: (await y(words)) - stood }))
  expect.soft(Math.abs((await y(words)) - stood), 'the words he reads stay where they were').toBeLessThanOrEqual(1)
  if (before.above !== null) expect.soft(Math.abs((after.above! - before.above) - (after.own - before.own)), 'the card above stands by it as before').toBeLessThanOrEqual(1)
  await pause(page, video)
  return card
}

/**
 * Walk 5: the stay's end. He has the Clear all key, so no clock lets what is greyed go: the page's clock
 * moves past every stay's end and it is greyed still. His Clear all lets it go: it fades and goes, nothing striped.
 */
async function stayEnds(page: Page): Promise<void> {
  expect((await untils(page)).length).toBeGreaterThan(0)
  const greyed = page.locator(`${RAIL} :is([data-ack-stay], [data-ack-stay-box])`)
  const had = await greyed.count()
  expect(had, 'something greyed in the list').toBeGreaterThan(0)
  expect(await endTimer(page)).toBeGreaterThan(0)
  await framesDrawn(page, 10)
  expect(await greyed.count(), 'no clock lets a greyed box or card go').toBe(had)
  const fading = sampleFade(page, 2_000)
  await page.locator(`${RAIL} [data-testid="thread-ack-stay-clear"]`).first().click()
  // A card under his pointer keeps its section: the pointer leaves the list.
  await page.mouse.move(5, 5)
  const f = await fading
  console.log('leavestay fade', JSON.stringify(f))
  expect(f.opacityAnimations, 'what his Hide all lets go fades').toBeGreaterThan(0)
  // Read from the fade itself (fadedTo), not from how many frames a loaded page drew of it.
  expect(f.fadedTo, `what leaves fades out: ${JSON.stringify({ drawn: f.drawn, fades: f.fades })}`).toBeLessThan(0.6)
  await expect(page.locator('[data-testid="thread-leaving"], [data-testid="thread-entry-leaving"], [data-ack-stay], [data-ack-stay-box]')).toHaveCount(0, { timeout: 15_000 })
  expect((await seen(page)).fill, 'no striped box').toBe(0)
}

test('walks 1, 2 and 5, recorded: his press on a box the node rewrote is taken and stays; the node\'s ask on the card moves nothing; then what is greyed fades at his Hide all', async ({ browser, request }) => {
  // Its own context, recorded (a video option in the file would record every test).
  const { baseURL } = test.info().project.use as { baseURL?: string }
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, recordVideo: { dir: `${OUT}/video-raw` } })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await preparePage(page, W1440)
    await openLead(page, PROJECT, C.incident)
    await incident(page, request, C.incident, 2, true)
    await still(page, page.locator(cardSel(C.incident)), 'box-acked-beside-live-incident-1440-light')
    // Walk 2 on the incident's card (a box of it greyed), then on a card with nothing greyed.
    await nodeMoves(page, request, C.incident, true)
    console.log('leavestay after the node\'s ask on the incident card, the stays on the page:', JSON.stringify(await untils(page)))
    await openCard(page, C.moved)
    await nodeMoves(page, request, C.moved, true)
    // The node's ask rewrote the incident's update, which is news on the box he greyed there: that grey
    // is over. Walk 5 ends a stay of his own press: the update's box of the card above, greyed in place.
    const aboveCard = await openCard(page, C.above)
    expect(await press(page, boxOf(aboveCard, 'description').getByTestId('org-thread-entry-ack'), C.above), 'his press on the box of the card above').toBe(200)
    await expect(aboveCard.locator('[data-ack-stay-box]')).toHaveCount(1)
    await pause(page, true)
    await stayEnds(page)
    await page.waitForTimeout(1_000)
    expect((await seen(page)).fill).toBe(0)
    expect(errors).toEqual([])
  } finally {
    const video = page.video()
    await context.close()
    if (video) {
      const webm = `${OUT}/incident-walk.webm`
      await video.saveAs(webm)
      try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', `${OUT}/incident-walk.mp4`]) } catch (e) { console.log('leavestay ffmpeg failed', String(e)) }
    }
  }
})

/** The page drew the card before the node rewrote both its entries: its reads serve the older version (older words, older times) until `fresh`. */
async function servedStale(page: Page, id: string): Promise<{ fresh: () => Promise<void> }> {
  let stale = true
  const match = (u: URL) => u.pathname.startsWith(`/api/v1/tasks/${lead.task}/threads`)
  const older = (iso?: string) => (iso ? new Date(Date.parse(iso) - 60_000).toISOString() : iso)
  const handler = async (route: import('@playwright/test').Route) => {
    if (!stale || route.request().method() !== 'GET') return route.fallback()
    const res = await fetchWholeThreads(route).catch(() => null)
    if (!res) return route.fallback()
    const body = (await res.json().catch(() => ({}))) as { threads?: Array<Record<string, unknown>>; thread?: Record<string, unknown> }
    const n = Number(id.slice(-4)) - 5100
    for (const t of [...(body.threads ?? []), ...(body.thread ? [body.thread] : [])]) {
      if (t.id !== id) continue
      t.reply = desc(n)
      t.replyAt = older(t.replyAt as string)
      const m = (t.messages as Array<{ answer?: { text: string; at: string } }>)[0]!
      if (m.answer) m.answer = { ...m.answer, text: answer(n), at: older(m.answer.at)! }
    }
    await route.fulfill({ response: res, json: body }).catch(() => undefined)
  }
  await page.route(match, handler)
  return { fresh: async () => { stale = false; await page.unroute(match, handler) } }
}

/**
 * Walk 3 (and its stills): "Acknowledge all" on a card whose update the node rewrote since the page drew it. The words
 * he saw stand as a reply of their own since the rewrite, so his press reads those; the new words stay his to read, drawn.
 */
async function ackAllStale(page: Page, request: APIRequestContext, id: string, v: View, still?: string): Promise<void> {
  const n = Number(id.slice(-4)) - 5100
  // The server holds the newer version of both entries; the page draws the older one.
  await asNode(request, id, { reply: desc(n, true), state: 'answered' })
  const readIs = async (words: string) => (await stored(request, id)).messages.flatMap((m) => m.replies ?? []).filter((r) => r.text === words).map((r) => !!r.acted)
  expect([await readIs(desc(n)), await readIs(desc(n, true))], 'both unread before his press').toEqual([[false], [false]])
  await preparePage(page, v, PROD.filter((f) => f !== 'threads_card_boxes' && f !== 'threads_box_input'), ['threads_card_boxes', 'threads_box_input'])
  const stale = await servedStale(page, id)
  await openLead(page, PROJECT, id)
  const card = await openCard(page, id)
  await expect(card).toContainText(desc(n))
  const all = card.getByTestId('org-thread-ack')
  await expect(all).toHaveText(/Acknowledge all/)
  await resetSeen(page)
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id))
  await all.click()
  const res = await answered
  await stale.fresh()
  expect(res.status(), 'his press is taken').toBe(200)
  expect([await readIs(desc(n)), await readIs(desc(n, true))], 'the words he saw are read, the new ones are not').toEqual([[true], [false]])
  expect((await stored(request, id)).state, 'the card is still his to read').toBe('answered')
  // The page draws the new words, live, with their Acknowledge; no failure line anywhere.
  await expect(card).toContainText(desc(n, true), { timeout: 15_000 })
  await expect(card).not.toHaveAttribute('data-ack-stay', '')
  await expect(card.getByTestId('org-thread-ack')).toBeVisible()
  await expect(card.getByTestId('org-thread-ack')).toBeEnabled()
  await expect(card.getByTestId('org-thread-write-failed')).toHaveCount(0)
  const s = await seen(page)
  expect(s.listError, 'no list-wide error').toBe(0)
  expect(s.fill).toBe(0)
  await expect(page.getByTestId('org-threads-error')).toHaveCount(0)
  if (still) await stillOf(page, card, still)
}
const stillOf = (page: Page, card: Locator, name: string) => card.evaluate((el) => el.scrollIntoView({ block: 'center' })).then(() => still(page, card, name))

test('walk 3: a whole card\'s Acknowledge all after the node rewrote its update reads what he saw; the new words stay unread, drawn live with their Acknowledge', async ({ page, request }) => {
  await ackAllStale(page, request, C.stale, W1440)
})

/** A box's Follow up whose send the socket refuses (the box's send rides the page's socket). */
async function failingSends(page: Page): Promise<{ fail: (on: boolean) => void }> {
  let failing = false
  await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      let frame: { type?: string; method?: string; id?: string; payload?: Record<string, unknown> } = {}
      try { frame = JSON.parse(String(message)) } catch { /* not JSON */ }
      if (failing && frame.type === 'req' && frame.method === 'session:send') {
        socket.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'Internal server error.' }))
        return
      }
      server.send(message)
    })
    server.onMessage((message) => socket.send(message))
  })
  return { fail: (on) => { failing = on } }
}

async function followFails(page: Page, id: string, words: string): Promise<Locator> {
  const card = await openCard(page, id)
  // His question's box, the card's newest: the card's one field files a Follow up under it (thread-card-field.tsx).
  const first = boxOf(card, tm(Number(id.slice(-4)) - 5100))
  const own = card.locator('.org-thread-follow.is-card-field')
  await expect(own).toHaveAttribute('data-files-under', (await first.getAttribute('data-entry'))!)
  const field = own.getByTestId('org-thread-follow-input')
  await field.click()
  await page.keyboard.type(words)
  await page.keyboard.press('Enter')
  await expect(own.getByTestId('org-thread-follow-failed')).toContainText('Not sent')
  await expect(field).toHaveValue(words)
  await expect(first).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(first.getByTestId('org-thread-entry-ack')).toBeVisible()
  return card
}

test('walk 4: a Follow up whose send fails keeps his words in the box, with its Not sent line', async ({ page }) => {
  const sends = await failingSends(page)
  await preparePage(page, W1440)
  await openLead(page, PROJECT, C.follow)
  sends.fail(true)
  await followFails(page, C.follow, 'Can the bins take grass cuttings?')
  const s = await seen(page)
  expect(s.listError).toBe(0)
  expect(s.writeFailed, 'his words say it in their own line, never the card\'s failure line').toBe(0)
  expect(s.fill).toBe(0)
})

test('walk 6: the card above a chat greys in place on his Acknowledge, stays past its clock, and leaves at his Hide all', async ({ page }) => {
  await preparePage(page, W1440)
  await seedColumns(page, [top.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${top.sid}"]`)
  const strip = panel.getByTestId('session-top')
  await expect(strip).toBeVisible({ timeout: 30_000 })
  const card = strip.locator(`[data-testid="org-thread"][data-thread-id="${C.top}"]`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  const ack = card.getByTestId('org-thread-entry-ack').or(card.getByTestId('org-thread-ack')).first()
  const cardTop = await y(card)
  const cardH = (await card.boundingBox())!.height
  expect(await press(page, ack, C.top)).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await expect(card.getByTestId('thread-ack-stay-label')).toHaveText('Acknowledged')
  expect(Math.abs((await y(card)) - cardTop), 'greyed in place').toBeLessThanOrEqual(1)
  // Only a look over it: its height as it was (2026-12-08, the user: the grey only an overlay).
  expect(Math.abs((await card.boundingBox())!.height - cardH), `its height (${cardH} px at his click)`).toBeLessThanOrEqual(1)
  fs.mkdirSync(`${OUT}/stills`, { recursive: true })
  await still(page, strip, 'top-card-acked-1440-light')
  // Where he has the Clear all key no clock ends a stay (2026-12-23, the page stays still): past its end the
  // card is greyed where it was; his Clear all lets it go.
  expect(await endTimer(page)).toBeGreaterThan(0)
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await expect(card).toHaveAttribute('data-ack-stay', '')
  expect(Math.abs((await y(card)) - cardTop), 'still in place past the end').toBeLessThanOrEqual(1)
  await card.getByTestId('thread-ack-stay-clear').click()
  await expect(strip.locator('[data-ack-stay], [data-ack-stay-box]')).toHaveCount(0, { timeout: 15_000 })
})

test('walk 7: at 800 x 600, walk 1 again and a refused box press: no part of a box\'s foot overlaps another', async ({ page, request }) => {
  await preparePage(page, { width: 800, height: 600, theme: 'light' })
  await openLead(page, PROJECT, C.small)
  const { card } = await incident(page, request, C.small, 4)
  for (const b of await boxesOf(card).all()) {
    const f = await footClashes(b)
    console.log('leavestay 800 foot', JSON.stringify(f))
    expect(f.clashes, `foot of ${await b.getAttribute('data-entry')} (${f.parts.join(', ')})`).toEqual([])
  }
  await still(page, card, 'box-acked-beside-live-800x600')
  // A box press the server refuses (its write answered 500): the box is live again, the line in its foot.
  await page.route((u) => u.pathname === `/api/v1/tasks/${lead.task}/threads/${C.smallFail}`, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Internal server error.' }) }) : r.fallback()))
  const other = await openCard(page, C.smallFail)
  const box = boxOf(other, 'description')
  expect(await press(page, box.getByTestId('org-thread-entry-ack'), C.smallFail)).toBe(500)
  await expect(box.getByTestId('org-thread-write-failed')).toHaveText('Not saved. Try again.')
  await expect(box).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(box.getByTestId('org-thread-entry-ack')).toBeVisible()
  const f = await footClashes(box)
  console.log('leavestay 800 refused foot', JSON.stringify(f))
  expect(f.parts).toContain('failure')
  expect(f.clashes).toEqual([])
  expect((await seen(page)).listError).toBe(0)
  await still(page, other, 'box-refused-800x600')
  expect((await seen(page)).fill).toBe(0)
})

// 2026-12-08 review R1, the incident's own shape on a card with ONE box: the page greyed the whole
// card on a guess from its stale row, then put it back live with no word (the server read nothing).
// Red on a page fault, 2026-12-26: at the server's answer the greyed box is gone, its new words drawn in its place (ack-stay-draw.ts settleStays reads them as news).
test('walk 9: a card with one box, its update rewritten behind the page: his press greys that box only, the new words a live box, nothing put back', async ({ page, request }) => {
  await preparePage(page, W1440)
  await openLead(page, PROJECT, C.oneBox)
  const card = await openCard(page, C.oneBox)
  await expect(boxesOf(card)).toHaveCount(1)
  const update = boxOf(card, 'description')
  const reads = await holdReads(page, lead.task)
  await asNode(request, C.oneBox, { reply: desc(10, true), state: 'answered' })
  await expect.poll(reads.held, { timeout: 15_000 }).toBeGreaterThan(0)
  await expect(update).toContainText(desc(10))
  const was = (await update.boundingBox())!
  expect(await press(page, update.getByTestId('org-thread-entry-ack'), C.oneBox), 'his press is taken').toBe(200)
  const greyed = card.locator('[data-ack-stay-box]')
  await expect(greyed).toHaveCount(1)
  await expect(greyed.getByTestId('thread-ack-stay-label')).toHaveText('Acknowledged')
  await expect(card, 'never the card greyed whole on a guess').not.toHaveAttribute('data-ack-stay', '')
  // The server's answer already carries the node's new words (a live box of their own below it): the
  // box he pressed keeps its own height and place, the grey only a look over it.
  const grey = (await greyed.boundingBox())!
  console.log('leavestay one-box greyed box', JSON.stringify({ was, grey }))
  expect(Math.abs(grey.height - was.height), 'the greyed box keeps its height').toBeLessThanOrEqual(1)
  expect(Math.abs(grey.y - was.y), 'the greyed box keeps its place').toBeLessThanOrEqual(1)
  await reads.release()
  const fresh = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]:not([data-ack-stay-box])', { hasText: desc(10, true) })
  await expect(fresh).toHaveCount(1, { timeout: 15_000 })
  await expect(fresh.getByTestId('org-thread-entry-ack')).toBeVisible()
  await framesDrawn(page, 30)
  await expect(greyed, 'the box he pressed stays greyed as he saw it').toHaveCount(1)
  await expect(greyed).toContainText(desc(10))
  await expect(card).not.toHaveAttribute('data-ack-stay', '')
  await expect(page.getByTestId('org-thread-write-failed')).toHaveCount(0)
  expect((await stored(request, C.oneBox)).state, 'the card is still his to read').toBe('answered')
})

// 2026-12-08 review M2: a page whose main thread held past the stay's end (a loaded machine: two
// seconds) dropped the greyed card with no fade (stay-clock.ts LATE_MS was one second). Only a stay
// with no Clear all key ends by its clock (settleStays), so this page has the key off.
test('walk 10: with no Hide all key, the stay\'s end seen two seconds late on a busy page: the greyed card still fades, never a jump to gone', async ({ page }) => {
  await preparePage(page, W1440, PROD, ['threads_ack_clear'])
  await openLead(page, PROJECT, C.late)
  const card = await openCard(page, C.late)
  for (const ack of ['description', tm(11)]) expect(await press(page, boxOf(card, ack).getByTestId('org-thread-entry-ack'), C.late), 'his press is taken').toBe(200)
  await expect(card, 'greyed whole: nothing on it waits for him').toHaveAttribute('data-ack-stay', '')
  await expect(page.getByTestId('thread-ack-stay-clear'), 'no Hide all key').toHaveCount(0)
  const fading = sampleFade(page, 3_000)
  expect(await endTimer(page, 'last', 2_000)).toBeGreaterThan(0)
  const f = await fading
  console.log('leavestay late end fade', JSON.stringify(f))
  expect(f.opacityAnimations, 'it fades').toBeGreaterThan(0)
  // Its fade played to its end with the copy still in the page, not whole then gone (frames drawn: f.mid).
  expect(f.ranOut, 'its fade ran out before the copy went').toBeGreaterThan(0)
  expect(f.fadedTo).toBeLessThan(0.2)
  await expect(page.locator('[data-ack-stay], [data-ack-stay-box], [data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  await expect(card, 'it left the list').toHaveCount(0)
})

// 2026-12-08 review M2: a page whose main thread held past the stay's end (a loaded machine: two
// seconds) dropped the greyed card with no fade (stay-clock.ts LATE_MS was one second).
test('walk 8: a reload during a stay: nothing greyed, no error, the box read on the server', async ({ page, request }) => {
  await preparePage(page, W1440)
  await openLead(page, PROJECT, C.reload)
  const card = await openCard(page, C.reload)
  expect(await press(page, boxOf(card, tm(6)).getByTestId('org-thread-entry-ack'), C.reload)).toBe(200)
  await expect(card.locator('[data-ack-stay-box]')).toHaveCount(1)
  await page.reload()
  await expect(page.locator(cardSel(C.reload))).toHaveCount(1, { timeout: 30_000 })
  await resting(page, page.getByTestId('org-rail'))
  const again = await openCard(page, C.reload)
  await expect(page.locator('[data-ack-stay], [data-ack-stay-box], [data-testid="thread-leaving"]')).toHaveCount(0)
  await expect(page.getByTestId('org-threads-error')).toHaveCount(0)
  expect(await boxesOf(again).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ackId))).toEqual(['description'])
  const m = (await stored(request, C.reload)).messages.find((x) => x.id === tm(6))!
  expect(!!(m.readAt || m.answer?.readAt), 'read on the server').toBe(true)
  expect((await seen(page)).fill).toBe(0)
})

for (const [name, v] of VARIANTS) {
  test(`stills at ${name}: a box acknowledged, a card acknowledged whole, a node's ask, a failed Follow up, an Acknowledge all after a rewrite`, async ({ page, context, request }) => {
    const sends = await failingSends(page)
    await preparePage(page, v)
    await openLead(page, PROJECT, STILL(name, 'boxes'))
    const n = Number(STILL(name, 'boxes').slice(-4)) - 5100
    const card = await openCard(page, STILL(name, 'boxes'))
    expect(await press(page, boxOf(card, 'description').getByTestId('org-thread-entry-ack'), STILL(name, 'boxes'))).toBe(200)
    await expect(card.locator('[data-ack-stay-box]')).toHaveCount(1)
    await stillOf(page, card, `box-acked-beside-live-${name}`)
    expect(await press(page, boxOf(card, tm(n)).getByTestId('org-thread-entry-ack'), STILL(name, 'boxes'))).toBe(200)
    await expect(card).toHaveAttribute('data-ack-stay', '')
    await stillOf(page, card, `card-acked-whole-${name}`)
    const read = (await (await openCard(page, STILL(name, 'move'))).boundingBox())!
    // His pointer rests on the card he reads: left on the card above, that one would be the row he reads, and hold.
    await page.mouse.move(read.x + read.width / 2, Math.min(v.height, read.y + read.height) / 2 + 60)
    const asked = await nodeMoves(page, request, STILL(name, 'move'))
    await asked.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await still(page, page.getByTestId('org-rail'), `after-node-move-${name}`)
    sends.fail(true)
    const followed = await followFails(page, STILL(name, 'follow'), 'Can the heap take wood ash?')
    await stillOf(page, followed, `follow-up-failed-${name}`)
    expect((await seen(page)).fill).toBe(0)
    const second = await context.newPage()
    await ackAllStale(second, request, STILL(name, 'stale'), v, `ack-all-stale-${name}`)
    await second.close()
  })
}
