/**
 * A person's send answers before its message is filed under the node's Threads, and every reader
 * of those Threads still sees it (src/core/org/thread-filings.ts).
 *
 * 2026-12-08: on the Mac the send's answer waited for the filing, the biggest step of the send
 * (46 ms median, 3 to 5 s in the slow ones), and half his sends were over the 200 ms budget.
 */
import fs from 'node:fs'
import path from 'node:path'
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
import { FILING_WAIT_MS, fileAfterSend, filingsSettled, pendingFilings, writtenAsOne } from '../../../src/core/org/thread-filings.js'

describe('a send answers before its Threads filing', () => {
  it('commit() resolves while the filing is still held, and the filing lands after', async () => {
    const prepared = await prepareHintedSend('s1', { claudeSessionId: 's1', taskId: 'node-1' } as never, 'his words', {
      config: { session: {} } as never, sentBy: 'person',
    })
    // The old code awaited the filing here: commit() never resolved while it was held (the test timed out).
    await prepared.commit()
    expect(pendingFilings()).toBe(1)
    const settled = filingsSettled('node-1')
    expect(settled).toBeDefined()
    release()
    await settled
    expect(filed).toEqual(['his words'])
    expect(pendingFilings()).toBe(0)
  })

  it('filings on one node run in send order; a reader waits for them, the filing itself never waits for itself', async () => {
    const order: string[] = []
    let inner: Promise<void> | undefined | 'unset' = 'unset'
    let openFirst: () => void = () => {}
    void fileAfterSend('node-2', () => new Promise<void>((r) => { openFirst = () => { order.push('first'); r() } }))
    void fileAfterSend('node-2', async () => { inner = filingsSettled('node-2'); order.push('second') })
    const reader = (async () => { await filingsSettled('node-2'); order.push('reader') })()
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(order).toEqual([])
    openFirst()
    await reader
    expect(order).toEqual(['first', 'second', 'reader'])
    expect(inner).toBeUndefined()
    // Another node never waits for this one's.
    expect(filingsSettled('node-3')).toBeUndefined()
  })

  it('a filing stuck behind a lock delays its readers by FILING_WAIT_MS at most', async () => {
    vi.useFakeTimers()
    try {
      void fileAfterSend('node-4', () => new Promise<void>(() => {}))
      let done = false
      void filingsSettled('node-4')!.then(() => { done = true })
      await vi.advanceTimersByTimeAsync(FILING_WAIT_MS - 1)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(done).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('several writes made as one: a reader of the node never reads between them, and the caller gets their result or error', async () => {
    const store: string[] = []
    // The test above leaves a filing that never ends.
    const others = pendingFilings()
    let answers: () => void = () => {}
    const written = writtenAsOne('node-one', async () => {
      store.push('lines')
      // Its own reads never wait for it, nor does a write of the same kind inside it.
      expect(filingsSettled('node-one')).toBeUndefined()
      await writtenAsOne('node-one', async () => { await new Promise<void>((r) => { answers = r }); store.push('answers') })
      return store.length
    })
    let seen: string[] | undefined
    const reader = (async () => { await filingsSettled('node-one'); seen = [...store] })()
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(store).toEqual(['lines'])
    expect(seen).toBeUndefined()
    // No filing: a finder of threads reads no node more for it (thread-holder-find.ts), one filed behind it counts.
    expect(pendingFilings()).toBe(others)
    const behind = fileAfterSend('node-one', async () => {})
    expect(pendingFilings()).toBe(others + 1)
    answers()
    await behind
    expect(pendingFilings()).toBe(others)
    await reader
    expect(seen).toEqual(['lines', 'answers'])
    expect(await written).toBe(2)
    await expect(writtenAsOne('node-one', async () => { throw new Error('store locked') })).rejects.toThrow('store locked')
    await filingsSettled('node-one')
    expect(filingsSettled('node-one')).toBeUndefined()
  })

  it('several writes made as one that never end hold his next message\'s filing FILING_WAIT_MS at most, and work they left running waits as any reader', async () => {
    vi.useFakeTimers()
    try {
      void writtenAsOne('node-stuck', () => new Promise<void>(() => {}))
      const order: string[] = []
      void fileAfterSend('node-stuck', async () => { order.push('his message') })
      await vi.advanceTimersByTimeAsync(FILING_WAIT_MS - 1)
      expect(order).toEqual([])
      await vi.advanceTimersByTimeAsync(2)
      expect(order).toEqual(['his message'])
    } finally {
      vi.useRealTimers()
    }
    const soon = () => new Promise<void>((r) => { setTimeout(r, 5) })
    let left: Promise<boolean> | undefined
    await writtenAsOne('node-left', async () => {
      left = (async () => {
        await soon()
        void fileAfterSend('node-left', soon)
        return filingsSettled('node-left') !== undefined
      })()
    })
    expect(await left).toBe(true)
  })

  it('a filing failure is caught: the chain goes on', async () => {
    const order: string[] = []
    void fileAfterSend('node-5', async () => { throw new Error('disk full') })
    await fileAfterSend('node-5', async () => { order.push('next') })
    expect(order).toEqual(['next'])
  })

  it('every read and write of a node\'s threads in the store waits for its pending filings', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../src/core/org/threads-store.ts'), 'utf8')
    const body = (name: string) => { const at = src.search(new RegExp(`function ${name}[<(]`)); return at < 0 ? "" : src.slice(at, at + 400) }
    expect(body('readStoredThreads')).toContain('await filingsSettled(taskId)')
    expect(body('mutateThreads')).toContain('await filingsSettled(taskId)')
  })
})
