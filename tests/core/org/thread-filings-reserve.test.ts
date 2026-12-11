/**
 * A send reserves its Threads filing before its message is queued, so a read of the node made
 * between the queueing and the send's commit waits for his message (src/core/org/thread-filings.ts).
 *
 * 2026-12-11: the filing became pending only in the commit, after the queueing. The session wrote
 * at once, the page asked a fresh threads read, that read found nothing pending and came back
 * without his message: the card drew the live reply as the node's own update for a frame or two,
 * then moved it 20 to 25 px under his message (tests/e2e/browser/card-stream-onscreen.spec.ts).
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/core/task-manager.js', () => ({
  listTasksByIds: async (ids: string[]) => ids.map((id) => ({ id, title: 'T', phase: 'IN_PROGRESS', status: 'in_progress', project: 'P', threads_on: true })),
  listTasks: async () => [],
}))
vi.mock('../../../src/core/org/reflection/team-guidance-hint.js', () => ({ teamGuidanceFor: async () => null }))

let release: () => void = () => {}
const filed: string[] = []
vi.mock('../../../src/core/org/thread-capture.js', async (orig) => ({
  ...(await orig<object>()),
  prepareThreadCapture: async (input: { message: string }) => ({
    hint: {}, silent: true, afterAnswer: true,
    commit: () => new Promise<void>((resolve) => { release = () => { filed.push(input.message); resolve() } }),
  }),
}))

import { prepareHintedSend } from '../../../src/core/hints/hint-send.js'
import { FILING_WAIT_MS, filingsSettled, pendingFilings, reserveFiling, unusedFilingReservations } from '../../../src/core/org/thread-filings.js'

const ticks = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve() }

describe('a send reserves its Threads filing before its message is queued', () => {
  it('a read after the prepare and before the commit waits, and sees the message', async () => {
    const prepared = await prepareHintedSend('s1', { claudeSessionId: 's1', taskId: 'bed-1' } as never, 'water the tulips', {
      config: { session: {} } as never, sentBy: 'person',
    })
    // The message is queued here; the session writes; the page asks a read of the node.
    const read = filingsSettled('bed-1')
    expect(read).toBeDefined()
    let seen: string[] | undefined
    void read!.then(() => { seen = [...filed] })
    await ticks()
    expect(seen).toBeUndefined()
    // The send's answer: commit resolves while the filing is still held (the deferral of 2026-12-08).
    await prepared.commit()
    expect(seen).toBeUndefined()
    release()
    await read
    expect(seen).toEqual(['water the tulips'])
    expect(pendingFilings()).toBe(0)
  })

  it('a reservation never used holds its readers FILING_WAIT_MS at most, and later reads do not wait', async () => {
    vi.useFakeTimers()
    try {
      const before = unusedFilingReservations()
      reserveFiling('bed-2')
      let done = false
      void filingsSettled('bed-2')!.then(() => { done = true })
      await vi.advanceTimersByTimeAsync(FILING_WAIT_MS - 1)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(done).toBe(true)
      expect(filingsSettled('bed-2')).toBeUndefined()
      expect(pendingFilings()).toBe(0)
      expect(unusedFilingReservations()).toBe(before + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a reservation committed after it ended still files, last', async () => {
    vi.useFakeTimers()
    try {
      const late = reserveFiling('bed-3')
      await vi.advanceTimersByTimeAsync(FILING_WAIT_MS + 1)
      const order: string[] = []
      await late.file(async () => { order.push('late') })
      expect(order).toEqual(['late'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('two sends in a row file in the sends\' order; the second waits for the first filing', async () => {
    const order: string[] = []
    let openFirst: () => void = () => {}
    const first = reserveFiling('bed-4')
    const second = reserveFiling('bed-4')
    // The second send commits first: its filing still waits for the first one's.
    void second.file(async () => { order.push('second') })
    await ticks()
    expect(order).toEqual([])
    void first.file(() => new Promise<void>((r) => { openFirst = () => { order.push('first'); r() } }))
    const reader = (async () => { await filingsSettled('bed-4'); order.push('reader') })()
    await ticks()
    expect(order).toEqual([])
    openFirst()
    await reader
    expect(order).toEqual(['first', 'second', 'reader'])
  })

  it('a filing\'s own reads of its node do not wait for its reservation', async () => {
    let inner: Promise<void> | undefined | 'unset' = 'unset'
    const r = reserveFiling('bed-5')
    await r.file(async () => { inner = filingsSettled('bed-5') })
    expect(inner).toBeUndefined()
    // Another node never waits for this one's.
    void reserveFiling('bed-6').file(async () => {})
    expect(filingsSettled('bed-7')).toBeUndefined()
  })
})
