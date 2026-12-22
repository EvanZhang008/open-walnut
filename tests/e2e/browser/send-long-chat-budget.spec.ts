/**
 * The send budget in a long chat (client-budgets.ts `send`: Enter to the server's answer drawn).
 * On the Mac, 14 of 23 sends in a 620-row chat missed its 200 ms (2026-11-29): each send drew the
 * bubble, then the answer, and each of the two frames restyled the whole chat, 1,850 elements,
 * 40 to 60 ms, forced inside React's commit by the composer's controls row measuring itself on
 * every draw of its panel. Two causes, each guarded on its own as well:
 *  - seven `> * + *` rules (tests/web/css-has-invalidation-ratchet.test.ts): any insertion
 *    restyled the subtree of the parent it went into;
 *  - ComposerControlsBar measured on draws that changed nothing on it
 *    (tests/web/composer-row-measures-on-change.test.ts).
 *
 * Here, on the production bundle (production-bundle.ts) in a synthesized 620-row chat of tool
 * calls and long markdown (never a real transcript): over 20 sends, no message row draws again
 * (React's commits, read through the DevTools hook, which the production build calls too), and a
 * send restyles a small part of the chat (Chrome's trace: UpdateLayoutTree's element counts).
 * The times, Enter to the answer drawn and Enter to the bubble drawn, are logged (median, p95):
 * a loaded machine makes them its own, so the budget is judged on the counts. Chromium only.
 */
import { expect, type Page } from '@playwright/test'
import { beforeAnySend } from './sent-row-time'
import { test } from './fixture-lease'
import { open } from './composer-send-harness'
import { serveProductionBundle } from './production-bundle'
import { installEventStart, startNote, type EventStartFrom } from './event-start'

const ROWS = 620
/** Timed sends; every fifth send after them is traced instead (the trace's own cost stays out of the times). */
const SENDS = 20
const TRACED = 5
const READY = 'That is the whole of step'

function longMarkdown(i: number): string {
  return [
    `## Step ${i}: what changed`,
    '',
    `The reader for part ${i} keeps its place in the list, and the writer flushes once per batch.`,
    '',
    ...Array.from({ length: 6 }, (_, k) => `- Item ${k + 1} of step ${i}: the queue holds **${k * 3 + i}** rows and \`flush()\` runs after each.`),
    '',
    '| field | before | after |',
    '|---|---|---|',
    ...Array.from({ length: 4 }, (_, k) => `| f${k} | ${i * k} ms | ${i + k} ms |`),
    '',
    '```ts',
    `export function step${i}(rows: number[]): number {`,
    '  let sum = 0',
    '  for (const r of rows) sum += r',
    '  return sum',
    '}',
    '```',
    '',
    `${READY} ${i}. The next one reads the same file again with a wider window and checks the totals against the log.`,
  ].join('\n')
}

/** A long chat as the CLI's history reads: a question, three steps of tool calls, a long answer, again. */
function longChat(n: number): unknown[] {
  const rows: unknown[] = []
  const t0 = Date.parse('2026-11-01T00:00:00.000Z')
  for (let i = 0; rows.length < n; i++) {
    const at = (k: number) => new Date(t0 + (rows.length + k) * 1000).toISOString()
    rows.push({ role: 'user', text: `Please look at part ${i} of the storage notes and fix what is off.`, timestamp: beforeAnySend(at(0)), msgId: `u-${i}` })
    for (let s = 0; s < 3 && rows.length < n; s++) {
      rows.push({
        role: 'assistant', text: s === 0 ? `Reading part ${i} first.` : '', timestamp: at(1), msgId: `a-${i}-${s}`,
        tools: [
          { name: 'Bash', input: { command: `grep -n "part ${i}" notes/storage.md` }, toolUseId: `t-${i}-${s}-0`, result: `${i}:part ${i}\n${i + 1}:the reader` },
          { name: 'Read', input: { file_path: `/repo/notes/part-${i}.md` }, toolUseId: `t-${i}-${s}-1`, result: 'line one\nline two\nline three' },
        ],
      })
    }
    if (rows.length < n) rows.push({ role: 'assistant', text: longMarkdown(i), timestamp: at(2), msgId: `a-${i}-end` })
  }
  return rows.slice(0, n)
}

/**
 * Before the page loads: the DevTools hook, counting the message rows (`[data-message-id]`) that
 * drew a component in each commit while `__countOn`; the Enter's time; and the harness's answer
 * to the send (composer-send-harness.ts) with the frame after it drawn, as client-budgets.ts ends
 * the measure (a frame, then a task).
 */
async function instrument(page: Page): Promise<void> {
  await installEventStart(page)
  await page.addInitScript(() => {
    const w = window as any
    w.__rowsDrawn = 0
    const rowOf = (f: any): string | null => {
      let n = f
      while (n && n.tag !== 5) n = n.child
      let el: Element | null = n?.stateNode instanceof Element ? n.stateNode : null
      if (!el) { let p = f.return; while (p && p.tag !== 5) p = p.return; el = p?.stateNode instanceof Element ? p.stateNode : null }
      return el?.closest('[data-message-id]')?.getAttribute('data-message-id') ?? null
    }
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true, isDisabled: false, renderers: new Map(),
      inject(r: unknown) { const id = this.renderers.size + 1; this.renderers.set(id, r); return id },
      checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {},
      onCommitFiberRoot(_id: number, root: any) {
        if (!w.__countOn) return
        const rows = new Set<string>()
        const stack: any[] = [root.current]
        while (stack.length) {
          const f = stack.pop()
          // A component that ran this commit: function, class, forwardRef, memo (PerformedWork, or new).
          const comp = f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 14 || f.tag === 15
          if (comp && (f.alternate === null || (f.flags & 1))) { const r = rowOf(f); if (r) rows.add(r) }
          // Only a fiber whose children were worked on this commit has new children.
          if (f.child && (!f.alternate || f.child !== f.alternate.child)) for (let c = f.child; c; c = c.sibling) stack.push(c)
        }
        w.__rowsDrawn += rows.size
      },
    }
    const ch = new MessageChannel()
    const q: Array<() => void> = []
    ch.port1.onmessage = () => { q.shift()?.() }
    w.__afterPaint = (cb: (t: number) => void) => requestAnimationFrame(() => { q.push(() => cb(performance.now())); ch.port2.postMessage(0) })
    const orig = EventTarget.prototype.dispatchEvent
    EventTarget.prototype.dispatchEvent = function (this: EventTarget, e: Event) {
      const isAck = e.type === 'message' && typeof (e as MessageEvent).data === 'string' && (e as MessageEvent).data.includes('"messageId":"qm-file')
      const out = orig.call(this, e)
      if (isAck) w.__afterPaint((t: number) => { w.__ackPainted = t })
      return out
    }
    // Enter's time (event-start.ts): from the listener where the event's is on another clock.
    window.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const s = w.__walnutEventStart(e); w.__enterAt = s.t0; w.__enterFrom = s.from } }, true)
  })
}

const quantile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!) }

test.describe('a send in a long chat', () => {
  test.setTimeout(300_000)

  test('draws no message row again and restyles a small part of the chat', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chrome\'s trace and the DevTools hook: Chromium only')
    await instrument(page)
    await serveProductionBundle(page)
    await open(page, longChat(ROWS), READY)
    const input = page.locator('.session-panel-input .chat-input-textarea').first()
    const browser = page.context().browser()!
    const historyElements = await page.evaluate(() => document.querySelectorAll('.session-history *').length)
    const sends: Array<{ ack: number; bubble: number; rows: number; from: EventStartFrom; restyled?: number }> = []
    for (let i = 0; i < SENDS + TRACED + 2; i++) {
      const words = `measure send number ${i} now`
      await input.fill(words)
      await page.evaluate((words) => {
        const w = window as any
        w.__ackPainted = w.__bubblePainted = undefined
        w.__rowsDrawn = 0
        w.__countOn = true
        const hist = document.querySelector('.session-history')!
        const mo = new MutationObserver(() => {
          if (!hist.textContent?.includes(words)) return
          mo.disconnect()
          w.__afterPaint((t: number) => { w.__bubblePainted = t })
        })
        mo.observe(hist, { childList: true, subtree: true, characterData: true })
      }, words)
      // Two sends warm up; then every fifth is traced.
      const traced = i >= 2 && (i - 2) % 5 === 4
      if (traced) await browser.startTracing(page, { categories: ['devtools.timeline'] })
      await input.press('Enter')
      await page.waitForFunction(() => (window as any).__ackPainted !== undefined && (window as any).__bubblePainted !== undefined, null, { timeout: 30_000 })
      // Two more frames: what the answer started after its own frame is still this send's.
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
      const s = await page.evaluate(() => {
        const w = window as any
        w.__countOn = false
        return { ack: Math.round(w.__ackPainted - w.__enterAt), bubble: Math.round(w.__bubblePainted - w.__enterAt), rows: w.__rowsDrawn as number, from: w.__enterFrom as EventStartFrom }
      })
      let restyled: number | undefined
      if (traced) {
        const { traceEvents } = JSON.parse((await browser.stopTracing()).toString('utf8')) as {
          traceEvents: Array<{ name: string; ph: string; pid: number; tid: number; args?: { elementCount?: number; name?: string } }>
        }
        const mains = new Set(traceEvents.filter((e) => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`))
        restyled = traceEvents.filter((e) => e.name === 'UpdateLayoutTree' && e.ph === 'X' && mains.has(`${e.pid}:${e.tid}`))
          .reduce((n, e) => n + (e.args?.elementCount ?? 0), 0)
      }
      if (i >= 2) sends.push({ ...s, ...(restyled !== undefined ? { restyled } : {}) })
    }
    const timed = sends.filter((s) => s.restyled === undefined)
    const acks = timed.map((s) => s.ack)
    const bubbles = timed.map((s) => s.bubble)
    const restyles = sends.flatMap((s) => (s.restyled !== undefined ? [s.restyled] : []))
    const report = {
      n: timed.length, historyElements,
      ack: { p50: quantile(acks, 0.5), p95: quantile(acks, 0.95), all: acks },
      bubble: { p50: quantile(bubbles, 0.5), p95: quantile(bubbles, 0.95), all: bubbles },
      restyled: restyles, rowsDrawn: sends.map((s) => s.rows),
    }
    console.log('send budget in a long chat', JSON.stringify(report) + startNote(timed.map((s) => s.from)))
    expect(historyElements, 'the chat is long').toBeGreaterThan(800)
    expect(sends.every((s) => s.rows === 0), `a send drew message rows again: ${JSON.stringify(report.rowsDrawn)}`).toBe(true)
    // The bubble, the composer and their frames restyle tens of elements; the old rules restyled the chat.
    expect(Math.max(...restyles), `elements restyled per send ${JSON.stringify(restyles)}, the chat holds ${historyElements}`).toBeLessThan(historyElements / 4)
  })
})
