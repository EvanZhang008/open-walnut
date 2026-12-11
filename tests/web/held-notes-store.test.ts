/**
 * The chat's held-notes store (web/src/hooks/useHeldNotes.ts): one store per session shared by
 * every mounted chat, kept current by `session:held-notes-changed` for that exact session, a
 * reconnect, and nothing else. Reads are coalesced, one at a time, and only the newest answer of
 * the store asked is taken: a session switch never takes a late answer.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const handlers = new Map<string, Set<(d: unknown) => void>>()
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/api/ws', () => ({
  wsClient: {
    onEvent: (n: string, cb: (d: unknown) => void) => { if (!handlers.has(n)) handlers.set(n, new Set()); handlers.get(n)!.add(cb) },
    offEvent: (n: string, cb: (d: unknown) => void) => { handlers.get(n)?.delete(cb) },
  },
}))

import { ApiError } from '../../web/src/api/api-error'
import { COALESCE_MS, HELD_NOTES_EVENT, _resetHeldNotesStore, _setHeldNotesFetcher, useHeldNotes } from '../../web/src/hooks/useHeldNotes'
import type { HeldNote } from '../../web/src/api/held-notes'

const note = (title: string): HeldNote => ({ key: 'quiet-note:x', mid: title, title, from: 'CRON', by: 'script', at: '2026-12-10T04:22:00.000Z' })
const fire = async (name: string, data: unknown) => { await act(async () => { for (const cb of handlers.get(name) ?? []) cb(data) }) }

let host: HTMLElement
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
const seen: Record<string, string[]> = {}
const Probe = ({ sid, tag }: { sid: string | null; tag: string }) => {
  const v = useHeldNotes(sid)
  seen[tag] = v.unavailable ? [`unavailable:${v.unavailable}`] : v.notes.map((n) => n.title)
  return null
}
const render = async (...probes: Array<{ sid: string | null; tag: string }>) => {
  await act(async () => { root!.render(probes.map((p) => createElement(Probe, { key: p.tag, ...p }))) })
}
const settle = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

/** A reader whose answers the test releases by hand, in any order. */
function manualFetcher() {
  const calls: Array<{ sid: string; resolve: (n: HeldNote[]) => void }> = []
  _setHeldNotesFetcher((sid) => new Promise((resolve) => { calls.push({ sid, resolve }) }))
  return calls
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  host.remove()
  _resetHeldNotesStore()
  vi.useRealTimers()
  for (const k of Object.keys(seen)) delete seen[k]
})

describe('useHeldNotes', () => {
  it('two chats of one session make one read, and both show its answer', async () => {
    const calls = manualFetcher()
    await render({ sid: 's1', tag: 'a' }, { sid: 's1', tag: 'b' })
    expect(calls).toHaveLength(1)
    await act(async () => { calls[0].resolve([note('one')]) })
    expect(seen.a).toEqual(['one'])
    expect(seen.b).toEqual(['one'])
  })

  it('reads again only on its own session\'s event, coalesced, one read at a time', async () => {
    const calls = manualFetcher()
    await render({ sid: 's1', tag: 'a' })
    await act(async () => { calls[0].resolve([]) })
    await fire(HELD_NOTES_EVENT, { sessionId: 's2' })
    await fire(HELD_NOTES_EVENT, { sessionId: 's1-other' })
    await settle(COALESCE_MS * 2)
    expect(calls).toHaveLength(1)
    await fire(HELD_NOTES_EVENT, { sessionId: 's1' })
    await fire(HELD_NOTES_EVENT, { sessionId: 's1' })
    await settle(COALESCE_MS)
    expect(calls).toHaveLength(2)
    // An event while that read is out: one more read once it answers, never two at once.
    await fire(HELD_NOTES_EVENT, { sessionId: 's1' })
    await settle(COALESCE_MS)
    expect(calls).toHaveLength(2)
    await act(async () => { calls[1].resolve([note('two')]) })
    expect(calls).toHaveLength(3)
    await act(async () => { calls[2].resolve([note('two'), note('three')]) })
    expect(seen.a).toEqual(['two', 'three'])
    await fire('_ws:reconnected', undefined)
    await settle(COALESCE_MS)
    expect(calls).toHaveLength(4)
  })

  it('a session switch never takes the old read\'s late answer', async () => {
    const calls = manualFetcher()
    await render({ sid: 's1', tag: 'a' })
    await render({ sid: 's2', tag: 'a' })
    await render({ sid: 's1', tag: 'a' })
    // s1's first read (its store gone), s2's, and s1's new one.
    expect(calls.map((c) => c.sid)).toEqual(['s1', 's2', 's1'])
    await act(async () => { calls[2].resolve([note('new')]) })
    expect(seen.a).toEqual(['new'])
    await act(async () => { calls[0].resolve([note('stale')]) })
    await act(async () => { calls[1].resolve([note('other session')]) })
    expect(seen.a).toEqual(['new'])
  })

  it('a read that fails, times out, or needs the leader, says so and drops the last answer; the next answer brings it back', async () => {
    const answers: Array<() => Promise<HeldNote[]>> = [
      async () => [note('one')],
      async () => { throw new ApiError(503, 'needs', { error: { code: 'needs_leader', why: 'held_notes_need_leader' } }) },
      async () => { throw new ApiError(503, 'store', { error: { code: 'held_notes_unavailable', why: 'store_unread' } }) },
      // Past the server's deadline: a retry may answer, so it reads as a failed read (with Retry).
      async () => { throw new ApiError(503, 'late', { error: { code: 'held_notes_unavailable', why: 'timeout' } }) },
      async () => { throw new Error('socket closed') },
      async () => [],
    ]
    _setHeldNotesFetcher(() => answers.shift()!())
    await render({ sid: 's1', tag: 'a' })
    await settle()
    expect(seen.a).toEqual(['one'])
    for (const want of [['unavailable:leader'], ['unavailable:unread'], ['unavailable:failed'], ['unavailable:failed'], []]) {
      await fire(HELD_NOTES_EVENT, { sessionId: 's1' })
      await settle(COALESCE_MS)
      expect(seen.a).toEqual(want)
    }
  })

  it('no session: nothing, and no read', async () => {
    const calls = manualFetcher()
    await render({ sid: null, tag: 'a' })
    expect(seen.a).toEqual([])
    expect(calls).toHaveLength(0)
  })
})
