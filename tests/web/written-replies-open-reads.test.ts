/**
 * What opening a chat costs its raw read (web/src/components/sessions/written-replies.tsx,
 * experiment chat_hidden_parts), through a real session panel and its chat: SessionChatHistory's
 * render window growing a step a frame after an open, and what it tells the read of it. And what
 * the next open of the same chat shows and reads.
 *
 * 2026-12-19 (task 9bceb9f2), on a test fixture: after an open the rows kept changing for 1.1 to
 * 3.0 s, with 4 to 7 more history requests. The read followed the window a step at a time, each
 * read carrying every row below it again, and every open of the same chat read it all anew.
 * Review of the fix (F2): what an earlier chat of the session read must not hide the lines a turn
 * wrote after the last row while no chat of the session was open, nor draw what was read of a row
 * that changed since.
 *
 * Real: SessionPanel, SessionChatHistory and their hooks, on a DOM (helpers/panel-rig.ts).
 * Stand-ins: the server (helpers/panel-net.ts) with invented garden histories, the experiment
 * switched on, the engine's own lines shown.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
// The experiment on (the server's config switches it), and the engine's own lines drawn.
vi.mock('@/hooks/useExperimental', async (orig) => {
  const real = await orig<{ useExperimental: (id: string) => boolean }>()
  return { ...real, useExperimental: (id: string) => real.useExperimental(id) || id === 'chat_hidden_parts' }
})
vi.mock('@/hooks/useHiddenPartsEngine', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useHiddenPartsEngine: () => true }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet, type FakeRow } from './helpers/panel-net'
import { advance, holdTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'
import { act } from '../../web/node_modules/react/index.js'

// As the draw tests hold it (session-panel-draws.test.ts): the app's minute clock reads one date.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T09:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
await loadPanelModules()
const { WRITTEN_MARGIN_ROWS, WRITTEN_OVERLAP } = await import('../../web/src/components/sessions/written-replies-model')

/** The chat's first draw (SessionChatHistory.tsx WINDOW_FIRST_ROWS): a window that grew drew more. */
const FIRST_ROWS = 40
const TEST_MS = 240_000

const T0 = Date.parse('2026-04-01T08:00:00.000Z')
const at = (turn: number, k: number) => new Date(T0 + turn * 60_000 + k * 1000).toISOString()
/** `turns` turns of a garden chat, each a question and seven steps of its answer: ten turns (the chat's window) are 80 rows. */
function garden(sid: string, turns: number): FakeRow[] {
  return Array.from({ length: turns }, (_, t) => [
    { role: 'user', msgId: `${sid}-ask-${t}`, timestamp: at(t, 0), text: `What does bed ${t} need?` },
    ...Array.from({ length: 7 }, (_, k) => {
      const text = `Bed ${t}, step ${k}: pull the weeds by hand.`
      return { role: 'assistant', msgId: `${sid}-re-${t}-${k}`, timestamp: at(t, k + 1), text, rawText: text }
    }),
  ]).flat()
}
/** The answer of the turn before the last (its steps above it fold under it): drawn in the open's first draw, and not the last row. */
const answerBefore = (rows: FakeRow[]) => rows[rows.length - 9]!
/** A note Walnut wrote for the model beside a row; the line a turn's end writes after the last row. */
const NOTE = { who: 'walnut', kind: 'note', text: '[Walnut note for you only: the user never sees it] Water bed 3 first.' }
const DURATION = { who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":136000}', after: true }

let rig: PanelRig

/** The tails of the raw reads of a session's tail (not its older pages) sent since `from` (net.fetched). */
const rawReads = (sid: string, from: number) => net.fetched.slice(from)
  .filter((u) => u.includes(`/api/sessions/${sid}/history?`))
  .map((u) => new URLSearchParams(u.split('?')[1] ?? ''))
  .filter((q) => q.get('raw') === '1' && !q.has('before'))
  .map((q) => Number(q.get('tail')))
const panelOf = (sid: string) => rig.panel(`home:${sid}`)!
/** How many rows from the end the chat draws: from its oldest drawn row on. */
function drawnRows(sid: string, rows: FakeRow[]): number {
  const ids = new Set([...panelOf(sid).querySelectorAll('[data-message-id]')].map((el) => el.getAttribute('data-message-id')))
  const oldest = rows.findIndex((r) => ids.has(r.msgId))
  return oldest < 0 ? 0 : rows.length - oldest
}
const asides = (sid: string, kind: string) => panelOf(sid).querySelectorAll(`[data-testid="hidden-aside"][data-kind="${kind}"]`).length
const rowText = (sid: string, msgId: string) => panelOf(sid).querySelector(`[data-message-id="${msgId}"]`)?.textContent ?? ''
/** A chat of the session on Home, from its first draw until it is at rest; and gone again. */
const open = (sid: string) => rig.setColumns([sid])
const close = () => rig.setColumns([])

beforeAll(async () => {
  resetNet()
  rig = await mountPanelRig({ columns: [] })
}, TEST_MS)

afterAll(async () => {
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

describe("the chat's raw read, at an open of the chat and at the next one", () => {
  it('one open reads the rows its window draws once it has grown, in one read', async () => {
    const sid = 'sess-garden-tomato'
    addSession(sid, 'tomato')
    const rows = garden(sid, 30)
    net.histories.set(sid, rows)
    const from = net.fetched.length
    await open(sid)
    const drawn = drawnRows(sid, rows)
    expect(drawn, 'the window grew a step at a time past its first draw').toBeGreaterThan(FIRST_ROWS)
    const reads = rawReads(sid, from)
    expect(reads, 'one read for the open').toHaveLength(1)
    expect(reads[0], 'it covers every row drawn').toBeGreaterThanOrEqual(drawn)
    expect(reads[0], 'and no more than the margin above them and the overlap').toBeLessThanOrEqual(drawn + WRITTEN_MARGIN_ROWS + WRITTEN_OVERLAP)
    await close()
  }, TEST_MS)

  it('the next open of the chat draws what was read at once, and reads again only its last rows', async () => {
    const sid = 'sess-garden-bean'
    addSession(sid, 'bean')
    const rows = garden(sid, 30)
    answerBefore(rows).asides = [NOTE]
    net.histories.set(sid, rows)
    await open(sid)
    expect(asides(sid, 'note'), 'the note read beside its row').toBe(1)
    await close()
    const from = net.fetched.length
    await rig.setColumnsNow([sid])
    expect(asides(sid, 'note'), "drawn in the open's first draw, before any read").toBe(1)
    await rig.rest()
    expect(asides(sid, 'note')).toBe(1)
    const reads = rawReads(sid, from)
    expect(reads, 'one read: the last row, for the lines after it').toHaveLength(1)
    expect(reads[0]).toBeLessThanOrEqual(1 + WRITTEN_OVERLAP)
    await close()
  }, TEST_MS)

  it("a turn that ended while no chat of it was open: the next open draws the lines it wrote after the last row", async () => {
    const sid = 'sess-garden-kale'
    addSession(sid, 'kale')
    const rows = garden(sid, 30)
    net.histories.set(sid, rows)
    await open(sid)
    expect(asides(sid, DURATION.kind)).toBe(0)
    await close()
    // Written after the last row, with no row changing.
    rows[rows.length - 1]!.asides = [DURATION]
    await open(sid)
    expect(asides(sid, DURATION.kind), "the turn's end line after the last row").toBe(1)
    await close()
  }, TEST_MS)

  it('a row changed in place while no chat of it was open: the next open draws nothing of what was read of it, and reads it again', async () => {
    const sid = 'sess-garden-leek'
    addSession(sid, 'leek')
    const rows = garden(sid, 30)
    const row = answerBefore(rows)
    row.asides = [NOTE]
    net.histories.set(sid, rows)
    await open(sid)
    expect(asides(sid, 'note')).toBe(1)
    await close()
    // Its words rewritten, and the note beside it gone.
    row.text = `${row.text} Then water it twice.`
    row.rawText = row.text
    delete row.asides
    const from = net.fetched.length
    await rig.setColumnsNow([sid])
    // The chat's own read has just brought the row as it is now; the raw read has not answered yet.
    for (let ms = 0; ms < 100 && !rowText(sid, row.msgId).includes('Then water it twice.'); ms++) await act(async () => { await advance(1) })
    expect(rowText(sid, row.msgId), "the chat's own read landed").toContain('Then water it twice.')
    expect(asides(sid, 'note'), 'nothing drawn of what was read of the row before it changed').toBe(0)
    await rig.rest()
    expect(asides(sid, 'note')).toBe(0)
    const reads = rawReads(sid, from)
    expect(reads).toHaveLength(1)
    expect(reads[0], 'the read covers the changed row').toBeGreaterThanOrEqual(9)
    await close()
  }, TEST_MS)
})
