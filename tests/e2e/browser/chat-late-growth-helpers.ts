/**
 * What chat-late-growth.spec.ts measures with: the chat over mocked rows (mock-session-harness.ts), the
 * reader wheeled to a line in the middle of the box, and how far that line (or any line named by its
 * words) moves while something above it grows late. The approach is chat-hidden-parts.spec.ts's
 * (readingAt, wheelToMiddle, worstDrift), copied here so this spec reads alone.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { pinHiddenLines } from './hidden-lines-helpers'

export const at = (n: number) => new Date(Date.UTC(2026, 11, 12, 9, 0, n)).toISOString()

/** A long chat of filler turns: `turns` asks and answers, each answer six paragraphs. */
export function fillerRows(turns: number, from = 0): Array<Record<string, unknown>> {
  return Array.from({ length: turns * 2 }, (_, k) => {
    const i = from + k
    return i % 2 === 0
      ? { role: 'user', text: `LG_ASK ${i}`, timestamp: at(i), msgId: `lg-f${i}` }
      : { role: 'assistant', timestamp: at(i), msgId: `lg-f${i}`, text: Array.from({ length: 6 }, (_l, n) => `LG_FILL ${i}.${n} a line of an older answer.`).join('\n\n') }
  })
}

/** The reader's anchor is on in every test here. PW_READER_ANCHOR=0 runs them with it off: how far each case moves the line without it. */
export const ANCHOR_ON = process.env.PW_READER_ANCHOR !== '0'

/** The page's experiments: the reader's anchor on (`chat_reader_anchor`), `chat_hidden_parts` as asked, and the rest given; config writes go nowhere. */
export async function pinExperiment(page: Page, hiddenParts: boolean, more: Record<string, boolean> = {}) {
  await pinHiddenLines(page, true)
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json() as { config: { experimental?: Record<string, boolean>; ui?: Record<string, unknown> } }
    body.config.experimental = { ...(body.config.experimental ?? {}), chat_hidden_parts: hiddenParts, chat_reader_anchor: ANCHOR_ON, ...more }
    const ui = { ...(body.config.ui ?? {}) }
    delete ui.hidden_parts_engine
    body.config.ui = ui
    await route.fulfill({ response: res, json: body })
  })
}

/** The chat over `rows`; its saved first screen answers at once with none of them as written, the raw read each reply as `written`, after `hold.wait`. */
export async function openChat(page: Page, rows: unknown[], opts: { written?: Record<string, string>; hold?: { wait?: Promise<void> }; record?: Record<string, unknown>; first: string }) {
  const errors: string[] = []
  const rawReads: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, opts.record ?? {})
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1' || url.searchParams.get('source') === 'streams') return route.fallback()
    rawReads.push(url.search)
    await opts.hold?.wait
    const tail = Number(url.searchParams.get('tail') ?? rows.length)
    const written = opts.written ?? {}
    const messages = (rows as { msgId?: string }[]).slice(-tail).map((r) => ({ ...r, ...(r.msgId && written[r.msgId] ? { rawText: written[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText(opts.first, { timeout: 60_000 })
  return { hist, errors, rawReads, panel: page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`) }
}

/**
 * Where the reader stands: the paragraph with `words` (else the first that reaches under the middle),
 * its top under the box's top, how far it is from the middle, and the box's scroll.
 */
export const readingAt = (hist: Locator, words?: string) => hist.evaluate((box, want) => {
  const edge = box.getBoundingClientRect()
  const middle = edge.top + edge.height / 2
  const lines = [...box.querySelectorAll('.session-msg p')]
  const line = want ? lines.find((p) => p.textContent === want) : lines.find((p) => p.getBoundingClientRect().bottom > middle)
  if (!line) return null
  const r = line.getBoundingClientRect()
  return {
    text: line.textContent ?? '', line: Math.round((r.top - edge.top) * 10) / 10, fromMiddle: Math.round(r.top + r.height / 2 - middle),
    row: line.closest('[data-message-id]')?.getAttribute('data-message-id') ?? '',
    scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, fromEnd: box.scrollHeight - box.scrollTop - box.clientHeight,
    boxHeight: edge.height,
  }
}, words)

/** The reader wheels until the paragraph with `words` is the line in the middle of the chat, the chat still. */
export async function wheelToMiddle(page: Page, hist: Locator, words: string) {
  const box = (await hist.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const scrolled = () => hist.evaluate((el) => el.scrollTop)
  let last = -1
  let stillFor = 0
  await expect.poll(async () => {
    const now = await scrolled()
    stillFor = now === last ? stillFor + 1 : 0
    last = now
    if (stillFor < 3) return 'moving'
    const want = await readingAt(hist, words)
    const off = want?.fromMiddle
    if (off !== undefined && Math.abs(off) <= 6 && (await readingAt(hist))?.line === want!.line) return 'there'
    stillFor = 0
    await page.mouse.wheel(0, off === undefined ? -300 : off)
    return 'wheeled'
  }, { timeout: 90_000, intervals: [150] }).toBe('there')
}

/** The box's scroll stands still for three looks in a row (a smooth jump has ended). */
export async function scrollSettled(hist: Locator) {
  let last = -1
  let still = 0
  await expect.poll(async () => {
    const now = await hist.evaluate((el) => el.scrollTop)
    still = now === last ? still + 1 : 0
    last = now
    return still >= 3
  }, { timeout: 15_000, intervals: [150] }).toBe(true)
}

/** The line with `words`, sampled for 1.5 s: how far it ever stood from `was`, where it ended, and each change seen. */
export async function worstDrift(page: Page, hist: Locator, words: string, was: number) {
  let worst = 0
  let signed = 0
  let end = was
  const seen: string[] = [`was ${was}`]
  for (let i = 0; i < 30; i++) {
    const now = (await readingAt(hist, words))!
    if (Math.abs(now.line - was) > worst) { worst = Math.abs(now.line - was); signed = Math.round((now.line - was) * 10) / 10 }
    end = now.line
    const row = `${i}: line ${now.line} scrollTop ${now.scrollTop} height ${now.scrollHeight}`
    if (seen.at(-1)!.slice(seen.at(-1)!.indexOf(':')) !== row.slice(row.indexOf(':'))) seen.push(row)
    await page.waitForTimeout(50)
  }
  return { worst: Math.round(worst * 10) / 10, signed, final: Math.round((end - was) * 10) / 10, seen: seen.join('; ') }
}

/** One measured case, printed as one line the report is built from. */
export function report(name: string, data: Record<string, unknown>) {
  console.log(`LATE_GROWTH ${JSON.stringify({ case: name, ...data })}`)
}

/** An element's height, by a selector inside the chat (0 when it is not drawn). */
export const heightOf = (hist: Locator, selector: string) => hist.evaluate((box, sel) => {
  const el = box.querySelector(sel)
  return el ? Math.round(el.getBoundingClientRect().height * 10) / 10 : 0
}, selector)
