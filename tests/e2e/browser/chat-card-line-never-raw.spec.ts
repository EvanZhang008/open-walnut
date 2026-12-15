/**
 * A thread's card line never shows in the chat as a raw tag, at any frame (2026-12-14, the owner: in any mode, with
 * chat_hidden_parts on or off; the card, or the thread, is where it shows). QA's two shapes, streamed token by token:
 *  A. a reply naming a thread id Walnut never gave (`th-1`): its opening and its state line were drawn raw in the
 *     hidden-mark colour to the end. Now its words are plain words; its card lines are inside one closed fold line (hidden parts on) or nowhere.
 *  B. a reply with no opening line whose card line streams in: the half line was drawn in the hidden-mark colour for
 *     about 2 s, then the words jumped into a card. Now the line is held, and with cards on the words are in their
 *     card from the moment the line names its thread (chat-cards-held.ts, src/lib/card-held-line.ts).
 * Every animation frame of the chat is sampled for the tag's text. Chat cards on and off, chat_hidden_parts on and
 * off. The setup is chat-thread-card-live-tail.spec.ts's (mock-session-harness.ts over a real lead task whose threads
 * file is written before its first read). Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { closeMenus, pickCards, pickMode } from './chat-cards-mode-helpers'
import { CARD_TAG_NAME } from '../../../src/lib/card-tag'
import { ABOUT_TAG_NAME } from '../../../src/core/org/message-about'
import { parseSessionMessages } from '../../../src/core/history-parse'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card line never raw ${STAMP}`
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_card_stream']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const BEDS = 'th-00000000bd01'
const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
const WORDS = 'RL_BODY The tomato beds are dug and edged.\n\nThe mulch goes on next week.'
const SHAPES = {
  // A: the id Walnut never gave, on the opening and on the state line.
  madeUp: [tag('open="th-1"'), WORDS, tag('thread="th-1" state="answered" title="Tomato beds"')].join('\n'),
  // B: no opening; the end line names a thread the chat holds.
  streamed: [WORDS, '', tag(`thread="${BEDS}" state="answered" title="Tomato beds" summary="Beds dug, mulch next week"`)].join('\n'),
  // 2026-12-14 amendment, QA's shape A: one thread, its opening, a working line, a tasks line, then a second working
  // line for the same thread with a title and apart. The card is the first line's; no tag line is drawn.
  twice: [tag(`open="${BEDS}"`), WORDS, tag(`thread="${BEDS}" state="working"`), `<${ABOUT_TAG_NAME} tasks="garden-01"/>`, tag(`thread="${BEDS}" state="working" title="Tomato beds" apart="the hose"`)].join('\n'),
} as const
type Shape = keyof typeof SHAPES

/** The reply's row as the real history parser stores it, from the transcript line the CLI writes. */
function parsedRow(reply: string, msgId: string): { text: string; hidden?: string } {
  const base = { sessionId: 'rl-session', cwd: '/garden', isSidechain: false, timestamp: at(28) }
  const jsonl = [
    { ...base, type: 'user', uuid: 'u-1', parentUuid: null, message: { role: 'user', content: 'are the beds dug?' } },
    { ...base, type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', message: { id: msgId, role: 'assistant', model: 'mock-model', content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' } },
  ].map((l) => JSON.stringify(l)).join('\n')
  const row = parseSessionMessages(jsonl).find((m) => m.role === 'assistant')
  // The tasks line stays in a saved row's text until the chat reads it (history-parse.ts markMessageAbout, stripTurnMarker).
  if (!row || row.text.includes(`<${CARD_TAG_NAME}`)) throw new Error('the parse kept no reply row, or kept a card line in its text')
  return row
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const thread = { id: BEDS, title: `Tomato beds ${STAMP}`, titled: true, state: 'answered', createdAt: at(31), updatedAt: at(28), messages: [{ id: `tm-${BEDS.slice(3)}`, at: at(30), text: 'How are the beds?', via: 'chat', sid: MOCK_SESSION_ID }] }
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads: [thread] }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** Starts sampling the chat at every animation frame: any frame with the tag's text, and how the words were drawn. */
async function sampleFrames(hist: Locator): Promise<void> {
  await hist.evaluate((el, name) => {
    const w = window as unknown as { __rl: { raw: string[]; kinds: string[]; stop: boolean; delta: number; firstCard: number } }
    w.__rl = { raw: [], kinds: [], stop: false, delta: -1, firstCard: -1 }
    const half = new RegExp(`<${name.split('').map((c) => `(?:${c.replace(/-/g, '\\-')}`).join('')}${')?'.repeat(name.length)}\\s*$`)
    const tick = () => {
      if (w.__rl.stop) return
      const text = el.textContent ?? ''
      if (text.includes(name)) w.__rl.raw.push(text.slice(Math.max(0, text.indexOf(name) - 40), text.indexOf(name) + 60))
      // A row ending in a half tag ("<walnut-ca") while it streams.
      for (const row of Array.from(el.querySelectorAll('.session-msg'))) if (half.test(row.textContent ?? '')) w.__rl.raw.push(`half: ${(row.textContent ?? '').slice(-60)}`)
      const kinds: string[] = []
      for (const n of Array.from(el.querySelectorAll('.markdown-body'))) {
        if (!(n.textContent ?? '').includes('RL_BODY') || n.querySelector('.markdown-body')) continue
        kinds.push(n.closest('[data-testid="chat-thread-card"]') ? 'card' : 'plain')
      }
      const k = kinds.join(',')
      if (k && w.__rl.kinds[w.__rl.kinds.length - 1] !== k) w.__rl.kinds.push(k)
      // The delta the words were first drawn in their card at (the test sets `delta` before each one it sends).
      if (k.includes('card') && w.__rl.firstCard < 0) w.__rl.firstCard = w.__rl.delta
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, CARD_TAG_NAME)
}
const sampled = (page: Page) => page.evaluate(() => { const w = window as unknown as { __rl: { raw: string[]; kinds: string[]; stop: boolean; delta: number; firstCard: number } }; w.__rl.stop = true; return w.__rl })

/** The reply's tokens as a CLI streams them: a few characters each. */
const tokens = (text: string) => text.match(/[\s\S]{1,4}/gu) ?? []

for (const shape of ['madeUp', 'streamed', 'twice'] as Shape[]) {
  for (const cards of [true, false]) {
    for (const hidden of [true, false]) {
      test(`${shape}, cards ${cards ? 'on' : 'off'}, chat_hidden_parts ${hidden ? 'on' : 'off'}: no frame shows the card line`, async ({ page }) => {
        const REPLY = SHAPES[shape]
        await pinPageFlags(page, hidden ? [...FLAGS, 'chat_hidden_parts'] : FLAGS, hidden ? ['top_thread'] : ['top_thread', 'chat_hidden_parts'])
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        const ask = { role: 'user', text: `RL_ASK are the beds dug? ${STAMP}`, timestamp: at(30), msgId: 'rl-u1' }
        const history: Array<Record<string, unknown>> = [ask]
        await mockSession(page, history, 'running', undefined, { taskId: lead.task, project: PROJECT })
        // The raw read (written-replies.tsx): each reply as the session wrote it.
        await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
          const url = new URL(route.request().url())
          if (url.searchParams.get('raw') !== '1') return route.fallback()
          const messages = history.map((r) => (r.msgId === 'rl-1' ? { ...r, rawText: REPLY } : r))
          await route.fulfill({ json: { messages, cursor: history.length, delta: false } })
        })
        const hist = await open(page)
        await waitForWs(page)
        await expect(hist).toContainText('RL_ASK', { timeout: 60_000 })
        // The mode is kept per task: each test picks its own ("On" draws the reply's words plain).
        const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
        if (cards) await pickCards(page, panel)
        else { await pickMode(page, panel, 'on'); await closeMenus(page) }

        await sampleFrames(hist)
        const deltas = tokens(REPLY)
        for (const [i, delta] of deltas.entries()) {
          await page.evaluate((n) => { (window as unknown as { __rl: { delta: number } }).__rl.delta = n }, i)
          await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: 'rl-1' })
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
        }
        await expect(hist).toContainText('The mulch goes on next week', { timeout: 15_000 })
        // The turn ends; history now holds the reply as the parser stores it.
        const parsed = parsedRow(REPLY, 'rl-1')
        history.push({ role: 'assistant', text: parsed.text, ...(parsed.hidden ? { hidden: parsed.hidden } : {}), timestamp: at(28), msgId: 'rl-1' })
        await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: '', isError: false })
        await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 })
        await expect(hist.locator('[data-message-id="rl-1"]').first()).toBeVisible({ timeout: 15_000 })
        await page.waitForTimeout(1500)
        const seen = await sampled(page)
        fs.writeFileSync(test.info().outputPath('frames.json'), JSON.stringify(seen, null, 2))

        expect(seen.raw, 'a frame showed the card line').toEqual([])
        await expect(hist).not.toContainText(CARD_TAG_NAME)
        // The final draw, as today: the made-up id's words plain; the thread's words its card with cards on.
        const final = cards && (shape === 'streamed' || shape === 'twice') ? 'card' : 'plain'
        expect(seen.kinds[seen.kinds.length - 1]).toBe(final)
        // With cards on the words are drawn plain only until the line names its thread, then in their card for good.
        if (final === 'card') expect(seen.kinds.slice(seen.kinds.indexOf('card'))).toEqual(['card'])
        // ...and that is while the line still streams, not once it closed (review rawline r1 L6: main drew the card
        // only after the last delta, which closes the line): the first frame of the card came before the last delta.
        if (final === 'card') expect(seen.firstCard, `first card frame at delta ${seen.firstCard} of ${deltas.length}`).toBeGreaterThanOrEqual(0)
        if (final === 'card') expect(seen.firstCard).toBeLessThan(deltas.length - 1)
        else expect(seen.kinds).toEqual(['plain'])
        test.info().annotations.push({ type: 'kinds', description: seen.kinds.join(' > ') })
        expect(errors).toEqual([])
      })
    }
  }
}
