/**
 * The exit for private threads (src/web/middleware/kept-exit.ts): an agent's JSON answer is cut by the threads kept
 * from its task, his own is never touched, and what the request runs knows its reader only until its response ends
 * (else a timer the request left behind would cut, or not cut, by a reader long gone).
 * Made-up garden data; the reader and its index are handed in.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'node:events'

const reader = vi.hoisted(() => ({ who: 'mfence00-0002' as string | undefined, unread: false }))
vi.mock('../../../src/web/routes/thread-kept-gate.js', () => ({ readerOf: async () => reader.who }))
vi.mock('../../../src/core/org/thread-kept-read.js', async (orig) => ({
  ...(await orig() as object),
  keptIndexFor: async (r: string) => ({ reader: r, nodes: new Set(['mrose0bd-0001']), threads: new Set(['th-aaaaaaaaaaa1']), own: new Set<string>(), ...(reader.unread ? { unread: new Set(['mpond00e-0003']), known: new Set<string>() } : {}) }),
}))

import { keptExit, keptNow } from '../../../src/web/middleware/kept-exit.js'
import { uncheckedWords } from '../../../src/core/org/thread-kept-read.js'

const BODY = { threads: [{ id: 'th-aaaaaaaaaaa1', title: 'Lid over the pond' }] }
const CUT = { threads: [{ id: 'th-aaaaaaaaaaa1', kept_private: 'Thread th-aaaaaaaaaaa1 is kept private by its task.' }] }

function call(): Promise<{ res: EventEmitter & { json: (b: unknown) => unknown; sent?: unknown; code: number }; inside: unknown; later: () => unknown }> {
  const res = Object.assign(new EventEmitter(), { locals: {} as Record<string, unknown>, headersSent: false, sent: undefined as unknown, code: 200, status(c: number) { this.code = c; return this }, json(b: unknown) { this.sent = b; return this } })
  return new Promise((resolve) => {
    keptExit({} as never, res as never, () => {
      const inside = keptNow(BODY)
      let later: unknown
      setTimeout(() => { later = keptNow(BODY) }, 0)
      resolve({ res, inside, later: () => later })
    })
  })
}

describe('keptExit', () => {
  beforeEach(() => { reader.who = 'mfence00-0002'; reader.unread = false })

  it('while a private task\'s threads cannot be read, answers every call, a thread it cannot place as its id and one sentence', async () => {
    reader.unread = true
    const words = await call()
    words.res.json({ threads: [{ id: 'th-ccccccccccc9', title: 'Frogs at night' }] })
    expect([words.res.code, words.res.sent]).toEqual([200, { threads: [{ id: 'th-ccccccccccc9', kept_private: uncheckedWords('th-ccccccccccc9') }] }])
    const plain = await call()
    plain.res.json({ task: { id: 'mpond00e-0003', title: 'Pond', note: 'Dig it wide.' } })
    expect([plain.res.code, plain.res.sent]).toEqual([200, { task: { id: 'mpond00e-0003', title: 'Pond', note: 'Dig it wide.' } }])
  })

  it('cuts an agent\'s answer, and what the request composes while it runs', async () => {
    const { res, inside } = await call()
    res.json(BODY)
    expect(res.sent).toEqual(CUT)
    expect(inside).toEqual(CUT)
  })

  it('knows the reader only until the response ends', async () => {
    const { res, later } = await call()
    res.emit('finish')
    await vi.waitFor(() => expect(later()).toBeDefined())
    expect(later()).toBe(BODY)
  })

  it('never touches his own answer on his page', async () => {
    reader.who = undefined
    const { res, inside } = await call()
    res.json(BODY)
    expect(res.sent).toBe(BODY)
    expect(inside).toBe(BODY)
  })
})
