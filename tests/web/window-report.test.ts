/**
 * A web window tells the server whether it is hidden and how long it has been behind
 * (web/src/utils/window-report.ts), so /api/version can list the windows still on old code.
 */
import { describe, expect, it } from 'vitest'
import { initWindowReport, type WindowState } from '../../web/src/utils/window-report'

function harness() {
  const page = { hidden: false, since: null as number | null, now: 1_000_000, connected: true, refuse: false }
  const sent: WindowState[] = []
  const changes = new Set<() => void>()
  const stop = initWindowReport({
    hidden: () => page.hidden,
    behindSince: () => page.since,
    now: () => page.now,
    connected: () => page.connected,
    send: async (s) => { sent.push(s); if (page.refuse) throw new Error('Unknown method') },
    onChange: [(cb) => { changes.add(cb); return () => { changes.delete(cb) } }],
  })
  return { page, sent, changes, stop, change: () => { for (const cb of [...changes]) cb() } }
}

describe('a window says what it is', () => {
  it('at the start, and at each change, with how long it has been behind', () => {
    const h = harness()
    h.page.since = 1_000_000
    h.page.now = 1_000_000 + 3 * 60_000
    h.page.hidden = true
    h.change()
    expect(h.sent).toEqual([{ hidden: false, behindMs: null }, { hidden: true, behindMs: 3 * 60_000 }])
  })

  it('says nothing while the socket is down, and says it again once it is up: a new server knows nothing', () => {
    const h = harness()
    h.page.connected = false
    h.page.hidden = true
    h.change()
    expect(h.sent).toHaveLength(1)
    h.page.connected = true
    h.change()
    expect(h.sent.at(-1)).toEqual({ hidden: true, behindMs: null })
  })

  it('a server older than the method refuses it, and the page goes on', async () => {
    const h = harness()
    h.page.refuse = true
    h.change()
    await Promise.resolve()
    h.change()
    expect(h.sent).toHaveLength(3)
  })

  it('stopped, it tells nothing more', () => {
    const h = harness()
    h.stop()
    h.change()
    expect(h.sent).toHaveLength(1)
    expect(h.changes.size).toBe(0)
  })
})
