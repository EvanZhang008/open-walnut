/**
 * A reply that holds a thread-status list he asked for (experiment threads_list_hidden; src/lib/thread-list-lines.ts)
 * streams into a lead's chat inside a made-up wrapper tag (`<garden-status>`), between a thread card's opening and
 * end lines. With chat cards on and off, and hidden parts on and off, the row's height is sampled on every frame
 * from the first token to 15 s after the turn's end:
 *   - the row never gets shorter by more than 2 px, while it streams or after the turn ends (QA 2026-12-15: rows
 *     shrank 38 to 76 px some seconds after the turn; review listkept r1 H2: a shrink while streaming is a take-back
 *     of what it drew);
 *   - no frame of the row shows a `|` field list, a thread id or a `known` field, and the wrapper tag never shows
 *     as text;
 *   - the kept list reads as words; with cards on the reply draws as its card.
 * QA's shape on production (2026-12-15, cards mode): two thread cards, then an agent's own status list with no
 * wrapper and no lead-in, which goes whole in plain mode; under the cards it showed as `answered | ... | known`
 * lines, and the row's height jumped for seconds after the turn ended (319 -> 423 -> 367 -> 346 px).
 *
 * The chat's rows and stream are mocked (mock-session-harness.ts) over a real lead task, whose threads file is
 * written before its first read; the saved row is what the server's split serves (splitInternalLines, list
 * switch on). Invented garden data only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, setMockStream, waitForStream, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'
import { splitInternalLines } from '../../../src/lib/internal-lines'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `List kept ${STAMP}`
const SHOTS = process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/listkept-proof` : 'test-results/listkept-shots'
const made: string[] = []
const lead = { task: '' }
const T = 'th-00000000af01'
const T2 = 'th-00000000af02'
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_list_hidden']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const ASK = `LK_ASK how is the trellis, and where do the threads stand? ${STAMP}`
const ROWS = [{ role: 'user', text: ASK, timestamp: at(5), msgId: 'lk-u1' }]
/** The reply as the session writes it: a card's part holding a list he asked for, in a made-up wrapper. */
const WRITTEN = [
  `<walnut-card open="${T}"/>`,
  'LK_WORDS The trellis wood is cut and stacked by the shed, ready for Saturday.',
  '',
  'Here is where they stand:',
  '',
  '<garden-status>',
  '- th-00000000af11: answered | the trellis wood is cut | known',
  '- Rain barrel (th-00000000af12): waiting | the lid is on order | unknown',
  '- th-00000000af13: working | unknown',
  '</garden-status>',
  `<walnut-card thread="${T}" state="answered" latest="Trellis wood cut"/>`,
].join('\n')
/** QA's shape: two cards, then the agent's own status list, unwrapped, with no lead-in (it goes whole). */
const WRITTEN_QA = [
  `<walnut-card open="${T}"/>`,
  'LK_WORDS Water the tomatoes every two to three days, more often when the fruit sets.',
  `<walnut-card thread="${T}" state="answered" latest="Watering every two to three days"/>`,
  `<walnut-card open="${T2}"/>`,
  'This week: thin the seedlings, update the bed notes, and check the leaves for spots.',
  `<walnut-card thread="${T2}" state="answered" latest="Three things this week"/>`,
  '',
  `${T}: answered | Tomato watering, answered every two to three days | known`,
  `${T2}: answered | Garden notes (three things this week) | known`,
].join('\n')

/**
 * Review listkept r1 H1: a title-first list after the reply's own words, with no lead-in, goes whole; while it
 * streamed, its titles showed and were taken back.
 */
const WRITTEN_H1 = [
  `<walnut-card open="${T}"/>`,
  'LK_WORDS I fixed the pump by the shed, and it holds pressure now.',
  '',
  '- Hose reel (th-00000000af14): waiting | the bracket | unknown',
  '- Seed tray (th-00000000af15): done | ordered | known',
  '',
  'Also, the tomato beds are dug and watered.',
  `<walnut-card thread="${T}" state="answered" latest="Pump fixed"/>`,
].join('\n')

interface Shape { name: string; written: string; streamedTo: string; reads: string[]; cardIds: string[]; never?: string[] }
const SHAPES: Shape[] = [
  { name: 'a kept list in a made-up wrapper', written: WRITTEN, streamedTo: 'the lid is on order', reads: ['Rain barrel: the lid is on order', 'the trellis wood is cut'], cardIds: [T] },
  { name: 'QA: an unwrapped status list after two cards', written: WRITTEN_QA, streamedTo: 'check the leaves for spots', reads: ['more often when the fruit sets', 'check the leaves for spots'], cardIds: [T, T2] },
  { name: 'H1: a title-first list after the reply\'s own words', written: WRITTEN_H1, streamedTo: 'dug and watered', reads: ['it holds pressure now', 'Also, the tomato beds are dug and watered.'], cardIds: [T], never: ['Hose reel', 'Seed tray'] },
]

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  // A project with open work has a lead to contact.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Trellis ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const threads = [{
    id: T, title: `Trellis ${STAMP}`, titled: true, state: 'answered', createdAt: at(5), updatedAt: at(4),
    messages: [{ id: 'tm-00000000af21', at: at(5), text: ASK, via: 'chat', sid: MOCK_SESSION_ID }],
  }, {
    id: T2, title: `Garden notes ${STAMP}`, titled: true, state: 'answered', createdAt: at(5), updatedAt: at(4),
    messages: [{ id: 'tm-00000000af22', at: at(5), text: ASK, via: 'chat', sid: MOCK_SESSION_ID }],
  }]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** The chat over the mocked rows, the raw read answering the reply as written; the session is the lead's. */
async function openChat(page: Page, rows: unknown[], written: string) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = (rows as Array<{ msgId?: string }>).map((r) => ({ ...r, ...(r.msgId === 'lk-1' ? { rawText: written } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('LK_ASK', { timeout: 60_000 })
  return { hist, errors, panel: page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`) }
}

interface Sample { t: number; h: number; bad: string[]; text: string }

/**
 * Samples the reply's row on every frame (its height, its words, and what of a raw list line or of `never` it
 * shows) until `stop`.
 */
async function startSampling(page: Page, never: string[]): Promise<void> {
  await page.evaluate((never) => {
    const w = window as unknown as { __lk: { samples: Sample[]; end: number | null; stop: boolean } }
    w.__lk = { samples: [], end: null, stop: false }
    const tick = () => {
      if (w.__lk.stop) return
      const rows = Array.from(document.querySelectorAll('.session-panel .session-history .session-msg')).filter((el) => (el.textContent ?? '').includes('LK_WORDS'))
      const row = rows[rows.length - 1] as HTMLElement | undefined
      if (row) {
        const text = row.innerText
        const bad = ['|', 'th-', '<garden-status', '</garden-status', ...never].filter((s) => text.includes(s))
        if (/(?<![A-Za-z])(?:un)?known(?![A-Za-z])/u.test(text)) bad.push('known')
        w.__lk.samples.push({ t: performance.now(), h: row.getBoundingClientRect().height, bad, text })
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, never)
}

const reply = (hist: Locator) => hist.locator('.session-msg', { hasText: 'LK_WORDS' }).last()

// QA's shape is a cards-mode report: it runs with cards on.
const RUNS = SHAPES.flatMap((shape) => [true, false].filter((c) => c || shape.cardIds.length === 1).flatMap((cards) => [false, true].map((hiddenParts) => ({ shape, cards, hiddenParts }))))
for (const { shape, cards, hiddenParts } of RUNS) {
  {
    const { written } = shape
    const saved = splitInternalLines(written, true)
    test(`${shape.name}: the row never shrinks after the turn and shows no field list (cards ${cards ? 'on' : 'off'}, hidden parts ${hiddenParts ? 'on' : 'off'})`, async ({ page }) => {
      const on = hiddenParts ? [...FLAGS, 'chat_hidden_parts'] : FLAGS
      const off = hiddenParts ? ['top_thread'] : ['top_thread', 'chat_hidden_parts']
      await pinPageFlags(page, on, off, { show_hidden_lines: hiddenParts })
      const rows: unknown[] = [...ROWS]
      const { hist, errors, panel } = await openChat(page, rows, written)
      await pickMode(page, panel, cards ? 'cards' : 'on')
      await closeMenus(page)
      await waitForStream(page)
      await startSampling(page, shape.never ?? [])

      // The reply streams in, a few characters a token.
      for (let i = 0; i < written.length; i += 6) {
        await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: written.slice(i, i + 6), msgId: 'lk-1' })
        await page.waitForTimeout(20)
      }
      const row = reply(hist)
      await expect(row).toContainText(shape.streamedTo, { timeout: 30_000 })

      // The turn ends: the saved row, as the server's split serves it, takes over.
      rows.push({ role: 'assistant', text: saved.text, hidden: saved.hidden, timestamp: new Date().toISOString(), msgId: 'lk-1' })
      await page.evaluate(() => { (window as unknown as { __lk: { end: number } }).__lk.end = performance.now() })
      await setMockStream(page, { blocks: [], isStreaming: false })
      await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false })
      await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 })
      await expect(hist.locator('[data-msg-index]', { hasText: 'LK_WORDS' })).toHaveCount(1, { timeout: 30_000 })
      await page.waitForTimeout(15_000)
      const { samples, end } = await page.evaluate(() => {
        const w = window as unknown as { __lk: { samples: Sample[]; end: number; stop: boolean } }
        w.__lk.stop = true
        return w.__lk
      })

      // No frame showed a raw list line, a field list or the wrapper tag.
      const raw = samples.filter((s) => s.bad.length > 0)
      expect(raw.map((s) => `${Math.round(s.t - end)} ms: ${s.bad.join(',')}`).slice(0, 5)).toEqual([])
      // After the turn's end the row never gets shorter by more than 2 px than it was at its tallest since.
      const before = samples.filter((s) => s.t < end)
      const after = samples.filter((s) => s.t >= end)
      expect(after.length).toBeGreaterThan(100)
      let tallest = before.length ? before[before.length - 1].h : 0
      const shrinks: string[] = []
      for (const s of after) {
        if (s.h < tallest - 2) shrinks.push(`${Math.round(s.t - end)} ms after the end: ${s.h.toFixed(1)} px, was ${tallest.toFixed(1)} px`)
        tallest = Math.max(tallest, s.h)
      }
      // While it streams: the row never got shorter either (a take-back of what it drew), and each time it did,
      // what it read before and after.
      const midStream: string[] = []
      const tail = (t: string) => JSON.stringify(t.replace(/\s+/gu, ' ').slice(-90))
      for (let k = 1; k < before.length; k++) {
        if (before[k].h < before[k - 1].h - 2) midStream.push(`${Math.round(before[k].t - end)} ms: ${before[k - 1].h.toFixed(1)} -> ${before[k].h.toFixed(1)} px, ${tail(before[k - 1].text)} -> ${tail(before[k].text)}`)
      }
      console.log(`LISTKEPT ${shape.name} cards=${cards} hiddenParts=${hiddenParts}: ${samples.length} frames, height at the end ${tallest.toFixed(1)} px; mid-stream shrinks: ${midStream.length ? midStream.join('; ') : 'none'}; after the end: ${shrinks.length ? shrinks.join('; ') : 'none'}`)
      expect(midStream).toEqual([])
      expect(shrinks).toEqual([])

      // What the row reads as: the list as words, the card when cards are on.
      for (const words of shape.reads) await expect(row).toContainText(words)
      for (const id of shape.cardIds) await expect(row.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)).toHaveCount(cards ? 1 : 0)
      fs.mkdirSync(SHOTS, { recursive: true })
      const box = await row.boundingBox()
      if (box) await page.screenshot({ path: `${SHOTS}/row-${shape.cardIds.length > 1 ? 'qa-' : shape.never ? 'h1-' : ''}cards-${cards ? 'on' : 'off'}-hidden-${hiddenParts ? 'on' : 'off'}.png`, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(1264, box.width + 16), height: box.height + 16 } })
      expect(errors).toEqual([])
    })
  }
}
