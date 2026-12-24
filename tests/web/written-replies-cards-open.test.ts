/**
 * The first open, on a page, of a chat that draws its replies as thread cards (experiment
 * threads_chat_cards alone, the way it is used most): whether it draws them is known only once the
 * session's record names its task, which may come after the chat's whole read. That read must bring the
 * replies as written all the same, or the open goes the slow way: a read of its own, then an older page.
 *
 * 2026-12-24 (task 9bceb9f2): the slow opens of long transcripts were all such first opens. A chat known
 * to be drawn plain brings nothing (tests/web/api/session-history-written.test.ts).
 *
 * Real: SessionPanel, SessionChatHistory and their hooks, the experiments read from the server's config,
 * the chat's choice from where the page keeps it. Stand-in: the server (helpers/panel-net.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet, type FakeRow } from './helpers/panel-net'
import { advance, holdTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'
import { act } from '../../web/node_modules/react/index.js'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T09:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
await loadPanelModules()
const { CHAT_CARDS_NAME, CHAT_CARDS_PAGE } = await import('../../web/src/components/sessions/chat-cards-mode')
const { viewKey, writeView } = await import('../../web/src/utils/view-memory')
const { keptWrittenRead } = await import('../../web/src/cache/written-replies-kept')

const TEST_MS = 240_000
const ROWS_PER_TURN = 8
const T0 = Date.parse('2026-04-01T08:00:00.000Z')
const at = (turn: number, k: number) => new Date(T0 + turn * 60_000 + k * 1000).toISOString()
/** Thirty turns; each reply ends with a card line its row does not show. */
const garden = (sid: string): FakeRow[] => Array.from({ length: 30 }, (_, t) => [
  { role: 'user', msgId: `${sid}-ask-${t}`, timestamp: at(t, 0), text: `What does bed ${t} need?` },
  ...Array.from({ length: ROWS_PER_TURN - 1 }, (_, k) => {
    const text = `Bed ${t}, step ${k}: pull the weeds by hand.`
    return { role: 'assistant', msgId: `${sid}-re-${t}-${k}`, timestamp: at(t, k + 1), text, rawText: `${text}\n<walnut-card thread="th-garden" state="working" latest="bed ${t}"/>` }
  }),
]).flat()

let rig: PanelRig
/** The history reads of a session since `from` that no open of a chat sends itself. */
const extra = (sid: string, from: number) => net.fetched.slice(from)
  .filter((u) => u.includes(`/api/sessions/${sid}/history?`))
  .map((u) => new URLSearchParams(u.split('?')[1] ?? ''))
  .filter((q) => q.has('before') || (q.get('raw') === '1' && q.get('written') !== '1'))
  .map(String)
const wholeReads = (sid: string, from: number) => net.fetched.slice(from)
  .filter((u) => u.includes(`/api/sessions/${sid}/history?`) && u.includes('loadingOk=1') && !u.includes('before=') && !u.includes('turns=0'))
/** What the chat's reader holds of its replies as written: how many. */
const writtenHeld = (sid: string) => keptWrittenRead<{ held: { byId: ReadonlyMap<string, string> } }>(sid)?.held.byId.size ?? 0

/** Opens a long chat whose record is answered only once `release` is called. */
async function openWithLateRecord(sid: string, o: { cards: boolean }) {
  const s = addSession(sid, sid)
  net.histories.set(sid, garden(sid))
  net.long.set(sid, { tail: 3 * ROWS_PER_TURN, older: 7 * ROWS_PER_TURN })
  if (o.cards) expect(writeView(viewKey(CHAT_CARDS_PAGE, CHAT_CARDS_NAME), s.taskId, 'cards')).toBe(true)
  let release!: () => void
  const gate = new Promise<void>((ok) => { release = ok })
  net.hold = (url) => (new RegExp(`/api/sessions/${sid}(\\?|$)`).test(url) ? gate : undefined)
  const from = net.fetched.length
  await rig.setColumnsNow([sid])
  await act(async () => { await advance(2_000) })
  expect(wholeReads(sid, from), 'the whole read went out before the record was in').toHaveLength(1)
  await act(async () => { release(); await advance(0) })
  await rig.rest()
  return extra(sid, from)
}

beforeAll(async () => {
  resetNet()
  net.experimental = { threads: true, threads_chat_cards: true, chat_hidden_parts: false }
  rig = await mountPanelRig({ columns: [] })
}, TEST_MS)
beforeEach(() => { net.hold = null })
afterAll(async () => {
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

describe("a page's first open of a chat, with only thread cards on", () => {
  it('a chat that draws cards, its record later than its whole read: no read of its own, no older page, and its replies are read', async () => {
    const reads = await openWithLateRecord('sess-cards', { cards: true })
    expect(writtenHeld('sess-cards'), 'the reader took what the open brought').toBeGreaterThan(50)
    expect(reads).toEqual([])
    await rig.setColumns([])
  }, TEST_MS)

  it('a chat drawn plain: nothing is read of it, and its next open brings nothing', async () => {
    expect(await openWithLateRecord('sess-plain', { cards: false })).toEqual([])
    expect(writtenHeld('sess-plain')).toBe(0)
    await rig.setColumns([])
    const from = net.fetched.length
    await rig.setColumns(['sess-plain'])
    expect(net.fetched.slice(from).filter((u) => u.includes('/api/sessions/sess-plain/history?') && u.includes('raw=1'))).toEqual([])
    await rig.setColumns([])
  }, TEST_MS)
})
