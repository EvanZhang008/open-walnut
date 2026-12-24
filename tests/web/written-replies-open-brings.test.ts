/**
 * An open brings its replies as written itself: the chat's reader of them
 * (web/src/components/sessions/written-replies.tsx) asks for no rows the open's own reads held, and
 * what those reads brought for the model alone is in no history cache (web/src/cache/written-answers.ts).
 *
 * 2026-12-24 (task 9bceb9f2): an open of a long transcript was done long after its content was on
 * screen. The time went to an older page the reader asked
 * for by itself. The chat's whole read holds the end of a long transcript and one more window of older
 * turns; the reader's tail read held the end only, so it paged back for rows the chat already had.
 *
 * Real: SessionPanel, SessionChatHistory and their hooks, on a DOM (helpers/panel-rig.ts).
 * Stand-ins: the server (helpers/panel-net.ts longAnswer) with invented garden histories, the
 * experiment switched on, and the browser's stores, whose writes are kept to be read here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/hooks/useExperimental', async (orig) => {
  const real = await orig<{ useExperimental: (id: string) => boolean; experimentalOn: (id: string) => boolean }>()
  return {
    ...real,
    useExperimental: (id: string) => real.useExperimental(id) || id === 'chat_hidden_parts',
    experimentalOn: (id: string) => real.experimentalOn(id as never) || id === 'chat_hidden_parts',
  }
})
/** Everything the page writes to a browser store: the store, the key, the record. */
const written = vi.hoisted(() => [] as Array<[string, string, unknown]>)
vi.mock('@/cache/keyed-idb-store', async (orig) => {
  const real = await orig<typeof import('../../web/src/cache/keyed-idb-store')>()
  return {
    ...real,
    createKeyedIdbStore: (opts: Parameters<typeof real.createKeyedIdbStore>[0]) => {
      const store = real.createKeyedIdbStore(opts)
      return { ...store, put: async (key: string, record: unknown) => { written.push([opts.dbName, key, structuredClone(record)]) } }
    },
  }
})

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet, type FakeRow } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T09:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
await loadPanelModules()
const { getHistoryCache } = await import('../../web/src/cache/session-cache')
const { flushHistoryWrites } = await import('../../web/src/cache/history-idb')

const TEST_MS = 240_000
const ROWS_PER_TURN = 8
const T0 = Date.parse('2026-04-01T08:00:00.000Z')
const at = (turn: number, k: number) => new Date(T0 + turn * 60_000 + k * 1000).toISOString()
/** What only the raw fields say: a note for the model, and a line of a reply its row does not show. */
const NOTE_WORDS = 'Water bed 3 first'
const LINE_WORDS = 'ONLY-AS-WRITTEN'
const NOTE = { who: 'walnut', kind: 'note', text: `[Walnut note for you only: the user never sees it] ${NOTE_WORDS}.` }

/** Thirty turns, each a question and seven steps of its answer, every reply with a line its row does not show; the notes stand beside the answers of turns 22 and 28. */
function garden(sid: string): FakeRow[] {
  const rows: FakeRow[] = Array.from({ length: 30 }, (_, t) => [
    { role: 'user', msgId: `${sid}-ask-${t}`, timestamp: at(t, 0), text: `What does bed ${t} need?` },
    ...Array.from({ length: ROWS_PER_TURN - 1 }, (_, k) => {
      const text = `Bed ${t}, step ${k}: pull the weeds by hand.`
      return { role: 'assistant', msgId: `${sid}-re-${t}-${k}`, timestamp: at(t, k + 1), text, rawText: `${text}\n${LINE_WORDS}` }
    }),
  ]).flat()
  for (const t of [22, 28]) rows[t * ROWS_PER_TURN + ROWS_PER_TURN - 1]!.asides = [NOTE]
  return rows
}
const plain = (rows: FakeRow[]) => rows.map(({ rawText: _w, asides: _a, ...row }) => row)

let rig: PanelRig

/** The history reads of a session since `from`, by what they are. */
function reads(sid: string, from: number) {
  const all = net.fetched.slice(from).filter((u) => u.includes(`/api/sessions/${sid}/history?`)).map((u) => new URLSearchParams(u.split('?')[1] ?? ''))
  return {
    pages: all.filter((q) => q.has('before')),
    /** The reader's own reads of the end of the chat. */
    tails: all.filter((q) => q.get('raw') === '1' && q.get('written') !== '1' && !q.has('before')),
  }
}
const panelOf = (sid: string) => rig.panel(`home:${sid}`)!
/** The rows with a note drawn beside them, and all notes drawn. */
const notes = (sid: string) => panelOf(sid).querySelectorAll('[data-testid="hidden-aside"][data-kind="note"]').length
async function openLong(sid: string, long: { tail: number; older: number; screen?: FakeRow[] }) {
  addSession(sid, sid)
  net.histories.set(sid, garden(sid))
  net.long.set(sid, long)
  const from = net.fetched.length
  await rig.setColumns([sid])
  return reads(sid, from)
}

beforeAll(async () => {
  resetNet()
  rig = await mountPanelRig({ columns: [] })
}, TEST_MS)

afterAll(async () => {
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

describe("an open's own reads bring the replies as written", () => {
  it('a long transcript whose whole read adds a window of older turns: no older page, no tail read of its own', async () => {
    const sid = 'sess-window'
    // The end of the file holds three turns; the chat asks for ten and gets seven more from the window before.
    const asked = await openLong(sid, { tail: 3 * ROWS_PER_TURN, older: 7 * ROWS_PER_TURN })
    expect(notes(sid), 'the note in the last rows and the one in the older window, each beside its row').toBe(2)
    expect(asked.pages.map(String), 'no older page').toEqual([])
    expect(asked.tails.map(String), 'no read of its own').toEqual([])
    await rig.setColumns([])
  }, TEST_MS)

  it('a saved first screen with rows older than the whole read holds: no older page for them', async () => {
    const sid = 'sess-screen'
    const asked = await openLong(sid, { tail: 3 * ROWS_PER_TURN, older: 0, screen: garden(sid).slice(-10 * ROWS_PER_TURN) })
    expect(notes(sid)).toBe(2)
    expect(asked.pages.map(String), 'no older page').toEqual([])
    expect(asked.tails.map(String), 'no read of its own').toEqual([])
    await rig.setColumns([])
  }, TEST_MS)

  it('a first screen saved while hidden parts were off says nothing of them: its older rows are read as before, and every note stands beside its row', async () => {
    const sid = 'sess-screen-old'
    const screen = garden(sid).slice(-10 * ROWS_PER_TURN).map(({ asides: _a, ...row }) => row)
    const asked = await openLong(sid, { tail: 3 * ROWS_PER_TURN, older: 0, screen })
    expect(asked.pages.length, 'the rows only the old copy held are asked for').toBeGreaterThan(0)
    expect(asked.tails.map(String), 'at once by a page: a tail read holds no row the whole read did not').toEqual([])
    expect(notes(sid)).toBe(2)
    await rig.setColumns([])
  }, TEST_MS)
})

describe('what is written for the model alone enters no history cache', () => {
  it.each(['sess-window', 'sess-screen', 'sess-screen-old'])('%s: the rows in memory and in the browser are the rows any read brings', async (sid) => {
    const held = getHistoryCache(sid)
    expect(held?.messages.length, 'the open kept its rows in memory').toBeGreaterThan(0)
    const byId = new Map(plain(net.histories.get(sid)!).map((r) => [r.msgId, r]))
    expect(held!.messages).toEqual(held!.messages.map((m) => byId.get(m.msgId!)))
    flushHistoryWrites()
    await Promise.resolve()
    const stored = written.filter(([, key]) => key === sid)
    expect(stored.length, 'and in the browser store').toBeGreaterThan(0)
    for (const [db, , record] of stored) {
      const text = JSON.stringify(record)
      for (const words of [NOTE_WORDS, LINE_WORDS, '"asides"', '"rawText"']) expect(text, `${db} holds ${words}`).not.toContain(words)
    }
  }, TEST_MS)

  it('no other browser store holds them either', () => {
    const all = JSON.stringify(written)
    for (const words of [NOTE_WORDS, LINE_WORDS]) expect(all).not.toContain(words)
  })
})
