/**
 * Every click on a thread id link ends in an open or a note (web/src/utils/thread-link-open.ts), never
 * in silence, and only a real answer is kept (utils/thread-link-facts.ts).
 *
 * 2026-12-15, a walk on the deployed build:
 *  - a thread whose task was deleted: the holder answered 200, the page then asked for the task, got
 *    404 and showed nothing; a second click said "try again", which never helps. The server now says
 *    404 task_gone: one note on the first click, and the id reads as text from then on.
 *  - lookups that failed: a 503 said so, but a lookup that waited for a connection (the page's pool
 *    busy while the server's hosts were away) said nothing until it gave up, 20 s or more later. The
 *    lookup now has one deadline for all of it and goes in the lane of what the person waits on.
 *    A failure is never kept: a later click succeeds.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

type Opts = { signal?: AbortSignal; priority?: string }
const api = vi.hoisted(() => ({ get: (async () => ({})) as (path: string, params: unknown, opts: Opts) => Promise<unknown>, calls: [] as Opts[] }))
vi.mock('@/api/client', () => ({ apiGet: (path: string, params: unknown, opts: Opts) => { api.calls.push(opts); return api.get(path, params, opts) } }))
vi.mock('@/popout/openPopout', () => ({ isPopoutPath: () => false }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { ApiError } = await import('../../web/src/api/api-error')
const open = await import('../../web/src/utils/thread-link-open')
const facts = await import('../../web/src/utils/thread-link-facts')

const ID = 'th-3fa9c01b7e22'
const opened: unknown[] = []

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><body></body></html>')
  Object.assign(globalThis, {
    document: dom.document,
    window: {
      setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (t: number) => clearTimeout(t),
      innerWidth: 1280, innerHeight: 800, location: { pathname: '/' },
      dispatchEvent: (e: CustomEvent) => { opened.push(e.detail); return true },
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  facts.resetThreadLinkFactsForTesting()
  opened.length = 0
  api.calls.length = 0
  for (const n of Array.from(document.querySelectorAll('[data-testid="thread-link-note"]'))) n.remove()
})

const note = () => document.querySelector('[data-testid="thread-link-note"]')?.textContent ?? null
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('a click on a thread id link', () => {
  it('a thread whose task was deleted: one note on the first click, and the id reads as text from then on', async () => {
    api.get = async () => { throw new ApiError(404, 'gone', { error: { code: 'task_gone', message: 'The task that kept thread th-... no longer exists.' } }) }
    open.openThreadLink(ID)
    await settle()
    expect(note()).toBe("This thread's task no longer exists.")
    expect(opened).toEqual([])
    expect(facts.threadIdMissing(ID)).toBe(true)
    expect(facts.threadIdGone(ID)).toBe(true)
  })

  it('an id no thread has says so, and is not taken for a deleted task', async () => {
    api.get = async () => { throw new ApiError(404, 'No thread', { error: { code: 'no_thread' } }) }
    open.openThreadLink(ID)
    await settle()
    expect(note()).toBe('No thread has this id.')
    expect(facts.threadIdGone(ID)).toBe(false)
  })

  it('a failed lookup says so and is not kept: the next click opens the thread', async () => {
    api.get = async () => { throw new ApiError(503, 'busy', { error: { code: 'busy' } }) }
    open.openThreadLink(ID)
    await settle()
    expect(note()).toBe('Could not find this thread just now. Try again.')
    expect(facts.threadIdMissing(ID)).toBe(false)
    api.get = async () => ({ task_id: 'task-compost', title: 'Turning' })
    open.openThreadLink(ID)
    await settle()
    expect(opened).toEqual([{ threadId: ID, node: 'task-compost' }])
    // 2026-12-15 review: the first click's "try again" stayed up over the Threads view this one opened.
    expect(note(), 'an earlier note never stays beside the thread a later click opened').toBeNull()
  })

  it('a click takes down the note another link left, before its own answer comes', async () => {
    api.get = async () => { throw new ApiError(404, 'gone', { error: { code: 'task_gone' } }) }
    open.openThreadLink(ID)
    await settle()
    expect(note()).toBe("This thread's task no longer exists.")
    api.get = () => new Promise(() => {})
    open.openThreadLink('th-00c4f44e3149')
    expect(note(), 'the deleted task note goes on the next click').toBeNull()
  })

  it('a lookup that waits for a connection says so within its deadline, in the lane he waits on', async () => {
    vi.useFakeTimers()
    // The page's connections all busy: the request is answered only when its caller gives up on it.
    api.get = (_p, _q, opts) => new Promise((_resolve, reject) => {
      opts.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
    })
    open.openThreadLink(ID)
    await settle()
    expect(note()).toBeNull()
    expect(api.calls[0]?.priority).toBe('interactive')
    await vi.advanceTimersByTimeAsync(open.LOOKUP_MS)
    await settle()
    expect(note()).toBe('Could not find this thread just now. Try again.')
    expect(facts.threadIdMissing(ID)).toBe(false)
  })
})
