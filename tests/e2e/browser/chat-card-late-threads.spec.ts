/**
 * The chat is drawn before its threads are read, and nothing folds under his eyes when they come
 * (web/src/components/sessions/card-rows.ts; 2026-12-26 review). A long turn's older cards, all of them over, stand open
 * until the page knows it. Then the ones out of his sight go into the turn's fold and the line he reads stays at its pixel;
 * the ones he sees stay until the chat is opened again (tests/web/kept-cards.test.ts). Over is: he acknowledged them, or the thread is gone (a closed one is
 * deleted after a week), which only the server can say, as a thread of another task is not in the chat's list either.
 * The chat's rows are mocked over a real lead task; its threads and where they are come from the real server.
 */
import { LIGHT_RUN } from './card-look-run'
import { expect, test, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Late threads ${STAMP}`
const KEPT = 'th-00000000ce01', GONE = 'th-00000000ce02'
const COUNT = 16
const NOW = Date.now(), at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const minOf = (i: number) => 100 - i * 5
const words = (i: number) => `Bed ${i + 1} is dug. The soil is dry a hand deep, so it gets water tonight, and the bulbs go in once it is damp again. The fork stands by the shed.`
const look = (id: string, i: number) => ({ name: 'Bash', toolUseId: `${id}-t${i}`, input: { command: `look at bed ${i + 1}` }, result: 'dug' })
/** One turn that says how each bed stands, a card each. Its words and the call they lead to are one message, as the engine writes them: words that lead to none never fold. */
const rowsOf = (id: string) => [
  { role: 'user', text: 'How are the beds?', timestamp: at(110), msgId: `${id}-u` },
  { role: 'assistant', text: '', timestamp: at(minOf(0) + 1), msgId: `${id}-s`, tools: [look(id, 0)] },
  ...Array.from({ length: COUNT }, (_, i) => {
    const line = `<walnut-card thread="${id}" state="answered" latest="News of bed ${i + 1}"/>`
    return { role: 'assistant', text: words(i), hidden: `${cardOpenLine(id)}\n${line}`, timestamp: at(minOf(i)), msgId: `${id}-${i}`, rawText: `${cardOpenLine(id)}\n${words(i)}\n${line}`, ...(i + 1 < COUNT ? { tools: [look(id, i + 1)] } : {}) }
  }),
]
const made: string[] = []
let lead = ''
let release: RestoreServerFlags | null = null

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const replies = Array.from({ length: COUNT }, (_, i) => ({ id: `rp-0000000ce1${String(i).padStart(2, '0')}`, name: `A${i + 1}`, kind: 'answer', text: words(i), at: at(minOf(i)), filedAt: at(minOf(i)), placed: true, from: 'answer', acted: { at: at(5), how: 'ack' } }))
  writeLeadThreads(walnutHome, lead, [{
    id: KEPT, title: 'The beds', titled: true, state: 'answered', tno: 1, by: 'agent', createdAt: at(110), updatedAt: at(5),
    messages: [{ id: 'tm-00000000ce01', at: at(110), text: 'How are the beds?', via: 'chat', by: 'human', readsNothing: true, req: 1, round: 'A', sid: MOCK_SESSION_ID, replies }],
  }])
})
test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id).catch(() => {})
  if (release) await release(request)
})

/** The beds whose card is whole and out of the fold, top first: where its words start, and whether any of its row is in the chat's box. */
/** In the lighter look each card is by itself: whether the card is in the box, not the row it stands in. */
const cardsOf = (page: Page) => page.locator('.session-history').first().evaluate((box, alone) => {
  const view = box.getBoundingClientRect()
  return [...box.querySelectorAll<HTMLElement>('[data-testid="chat-thread-card"]')].filter((c) => c.offsetHeight && !c.matches('[data-handled="shut"]')).map((c) => {
    const row = (alone ? c : c.closest('[data-message-id]')!).getBoundingClientRect()
    const said = c.querySelector('[data-testid="chat-thread-card-words"]')!.getBoundingClientRect()
    return { bed: Number(/Bed (\d+) is dug\. /.exec(c.textContent ?? '')?.[1]), seen: row.bottom > view.top && row.top < view.bottom, reads: said.top > view.top && said.bottom < view.bottom, top: Math.round(said.top) }
  })
}, LIGHT_RUN)

for (const [name, id] of [['he is through with them', KEPT], ['their thread is gone', GONE]] as const) test(`${name}: the cards he sees stay as the threads come, the others fold, and the line he reads does not move`, async ({ page }, info) => {
  test.setTimeout(240_000)
  await pinPageFlags(page, { ...LIVE_THREADS_FLAGS })
  await mockSession(page, rowsOf(id), 'idle', undefined, { taskId: lead, project: PROJECT })
  const hist = await open(page)
  await waitForWs(page)
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))

  // Opened again, with the read of its threads held back.
  let come: () => void = () => {}
  const held = new Promise<void>((done) => { come = done })
  const reads = `**/api/v1/tasks/${lead}/threads**`
  await page.route(reads, async (route) => { await held; await route.continue().catch(() => {}) })
  await page.reload()
  await expect.poll(async () => (await cardsOf(page)).length, { timeout: 60_000, message: 'every card stands open while nothing is known' }).toBe(COUNT)
  await hist.hover()
  await page.mouse.wheel(0, -900)
  await expect.poll(async () => (await cardsOf(page)).at(-1)!.seen, { message: 'he reads in the middle of the turn' }).toBe(false)
  let was = await cardsOf(page)
  await expect.poll(async () => { const now = await cardsOf(page), still = JSON.stringify(now) === JSON.stringify(was); was = now; return still }, { intervals: [400] }).toBe(true)
  const seen = was.filter((c) => c.seen).map((c) => c.bed), inSight = was.filter((c) => c.reads).map((c) => c.bed)
  expect(seen.length).toBeGreaterThan(1)
  await page.screenshot({ path: info.outputPath('1-before.png') })
  // Every frame from here on: where the lines in the middle of the box stand, a card's title and its words each a line. The keeper
  // holds one of them (reader-anchor.ts): a card that gets its own lines once its thread is read pushes only what is under it.
  await hist.evaluate((box) => {
    const w = window as unknown as { __tops: Array<{ of: string; tops: number[] }> }
    const view = box.getBoundingClientRect(), middle = (view.top + view.bottom) / 2
    const lines = () => [...box.querySelectorAll('[data-testid="chat-thread-card"]')].flatMap((c) => ['title', 'words'].map((part) => ({ of: `${/Bed \d+/.exec(c.textContent ?? '')?.[0]} ${part}`, top: Math.round(c.querySelector(`[data-testid="chat-thread-card-${part}"]`)?.getBoundingClientRect().top ?? Number.NaN) })))
    w.__tops = lines().filter((l) => Math.abs(l.top - middle) < 200).map((l) => ({ of: l.of, tops: [l.top] }))
    // After each frame is drawn: what a row over it changed is put right within the frame.
    const drawn = new MessageChannel(), next = () => requestAnimationFrame(() => drawn.port2.postMessage(0))
    drawn.port1.onmessage = () => look()
    const look = () => {
      const now = new Map(lines().map((l) => [l.of, l.top]))
      for (const l of w.__tops) { const top = now.get(l.of) ?? Number.NaN; if (!Object.is(l.tops.at(-1), top)) l.tops.push(top) }
      next()
    }
    look()
  })
  come()
  // In the lighter look a card takes the words it answers once its thread is read: one he had no more than an edge of is out of his sight by
  // then, and is one row as the turn's newest is. Of a thread that is gone nothing says he is through with it, and the newest stays as it is.
  await expect.poll(async () => (await cardsOf(page)).map((c) => c.bed), { timeout: 60_000, message: 'the cards he sees, and the turn\'s newest' }).toEqual(LIGHT_RUN && id === KEPT ? inSight : [...seen, COUNT])
  const tops = await page.evaluate(() => (window as unknown as { __tops: Array<{ of: string; tops: number[] }> }).__tops)
  expect(tops.length).toBeGreaterThan(1)
  expect(Math.min(...tops.map((l) => Math.max(...l.tops) - Math.min(...l.tops))), `the line he reads stays: ${JSON.stringify(tops)}`).toBeLessThanOrEqual(1)
  await page.screenshot({ path: info.outputPath('2-after.png') })
})
