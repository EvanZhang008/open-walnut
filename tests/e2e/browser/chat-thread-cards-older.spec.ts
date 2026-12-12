/**
 * Thread cards on replies that "Load earlier turns" brought (experiment threads_chat_cards;
 * web/src/components/sessions/written-replies.tsx). 2026-12-11, measured on a real long chat: after
 * older pages brought 41 and 74 rows, 1 and 0 more cards drew, though those replies were written
 * with the same card lines. A long transcript's history is windowed: the first read (and the raw
 * tail read of the replies as written) holds only the last turns, and the rows above come a page at
 * a time (`?before=`). The chat's written replies now read those rows with the same page read and
 * `raw=1`, so the older reply draws its card with its words, and no card tag shows.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read; the history route answers windowed, and its older page reaches
 * the start. Cards are a Threads mode of the + menu ("On, as cards"), picked once the chat is open.
 */
import fs from 'node:fs'
import { expect, test, type Route } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Chat cards older ${STAMP}`
const SHOTS = process.env.CHAT_CARDS_SHOTS ?? 'test-results/chat-cards-shots'
const made: string[] = []
const lead = { task: '' }
const T_ID = 'th-00000000cd02'
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const OLD_ASK = `CO_OLD_ASK where do the tomatoes go? ${STAMP}`
const PART = 'CO_TOMATO The seedlings go in the south bed, two feet apart.'
const AFTER = 'CO_AFTER The hose needs a new washer too.'
const END = `<walnut-card thread="${T_ID}" state="answered" latest="South bed, two feet apart"/>`
/** The older reply as written: its thread's part between its card lines, then words of its own. */
const WRITTEN = [cardOpenLine(T_ID), PART, END, '', AFTER].join('\n')
const OLDER = [
  { role: 'user', text: OLD_ASK, timestamp: at(90), msgId: 'co-u0' },
  { role: 'assistant', text: `${PART}\n\n${AFTER}`, hidden: [cardOpenLine(T_ID), END].join('\n'), timestamp: at(89), msgId: 'co-0' },
]
/** The first window: newer turns with plain replies. */
const NEWEST = Array.from({ length: 4 }, (_, k) => [
  { role: 'user', text: `CO_NEW_ASK ${k} how are the beans?`, timestamp: at(40 - k * 5), msgId: `co-u${k + 1}` },
  { role: 'assistant', text: `CO_NEW_REPLY ${k} The beans are up.`, timestamp: at(39 - k * 5), msgId: `co-${k + 1}` },
]).flat()
const WRITTEN_BY_ID: Record<string, string> = { 'co-0': WRITTEN }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  // A project with open work has a lead to contact.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const threads = [{
    id: T_ID, title: `Tomato seedlings ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(89),
    messages: [{ id: 'tm-00000000cd21', at: at(90), text: OLD_ASK, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: at(89), text: PART, part: true, sid: MOCK_SESSION_ID } }],
  }]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** Rows as a read serves them: with `raw=1`, each reply also as written. */
const served = (rows: Array<{ msgId?: string }>, raw: boolean) => rows.map((r) => ({ ...r, ...(raw && r.msgId && WRITTEN_BY_ID[r.msgId] ? { rawText: WRITTEN_BY_ID[r.msgId] } : {}) }))

test('a reply an older page brought draws its card with its words, and no card tag shows', async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, NEWEST, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  const rawPages: string[] = []
  // A windowed history: every read holds the newest turns only; the page before them holds the older ones and reaches the start.
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route: Route) => {
    const url = new URL(route.request().url())
    const raw = url.searchParams.get('raw') === '1'
    if (url.searchParams.get('since') !== null) return route.fulfill({ json: { messages: [], cursor: NEWEST.length, delta: true } })
    if (url.searchParams.get('before') !== null) {
      if (raw) rawPages.push(url.searchParams.get('before')!)
      return route.fulfill({ json: { messages: served(OLDER, raw), reachedStart: true } })
    }
    return route.fulfill({ json: { messages: served(NEWEST, raw), cursor: NEWEST.length, delta: false, windowed: true } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CO_NEW_REPLY 3', { timeout: 60_000 })
  // Cards are a Threads mode of the + menu, plain until picked.
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
  await expect(hist).not.toContainText('CO_TOMATO')

  const earlier = hist.locator('.session-show-earlier-btn', { hasText: 'Load earlier turns' }).first()
  // Through the DOM: the timeline opens parked at its bottom and holds it against a scroll with no
  // input, so a bare click waits while the button stays outside the scrollport (browser-spec-ratchets).
  await expect(earlier).toBeAttached()
  await earlier.evaluate((el) => (el as HTMLElement).click())
  const row = hist.locator('.session-msg', { hasText: 'CO_AFTER' })
  await expect(row).toBeVisible({ timeout: 30_000 })
  const card = row.locator(`[data-testid="chat-thread-card"][data-thread-id="${T_ID}"]`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('chat-thread-card-words')).toContainText('two feet apart')
  await expect(row).toContainText('CO_AFTER')
  await expect(hist).not.toContainText('<walnut-card')
  // The older rows were read as written by the chat's own page read, with raw=1, before the first of the newest rows.
  expect(rawPages).toEqual([NEWEST[0]!.timestamp])
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = await row.boundingBox()
  if (box) await page.screenshot({ path: `${SHOTS}/older-reply-card.png`, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(1280, box.width + 16), height: box.height + 16 } })
  expect(errors).toEqual([])
})
