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
 *
 * 2026-12-16, a walk on the deployed build:
 *  - a thread of a task that never ran a session: the click only selected that task, no card and no
 *    note. The server says no_view, and the click says the card has nowhere to open.
 *  - a deleted task's thread: after a refresh it was a normal link again. What a click learned is kept
 *    in the page's view memory and taken back in on load, with no lookup.
 * The guard at the end enumerates the click's outcomes from the source: each opens or says why not.
 */
import fs from 'node:fs'
import path from 'node:path'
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

const stored = new Map<string, string>()

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><body></body></html>')
  Object.assign(globalThis, {
    document: dom.document,
    localStorage: {
      getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v) },
      removeItem: (k: string) => { stored.delete(k) },
    },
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
  stored.clear()
  for (const n of Array.from(document.querySelectorAll('[data-testid="thread-link-note"]'))) n.remove()
})

const { threadLinkMemory, THREAD_LINK_FACTS_KEY } = await import('../../web/src/utils/thread-link-memory')

/** A memory as the page's view memory keeps it, by id, that outlives a reload (resetThreadLinkFactsForTesting). */
function fakeMemory() {
  const kept = new Map<string, unknown>()
  return {
    kept,
    read: () => [...kept.entries()],
    write: (id: string, fact: unknown) => { if (fact === undefined) kept.delete(id); else kept.set(id, fact) },
  }
}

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

  it('a thread of a task with no chat says its card has nowhere to open, and opens nothing', async () => {
    api.get = async () => ({ task_id: 'task-orchard', title: 'Pruning', no_view: true })
    open.openThreadLink(ID)
    await settle()
    expect(note()).toBe("This thread's task has no chat yet, so its card has nowhere to open.")
    expect(opened, 'no task is opened in its place').toEqual([])
    // Still a link: the hover names the thread, and a later click asks again (the task may have a chat by then).
    expect(facts.threadIdMissing(ID)).toBe(false)
    expect(facts.threadFound(ID)?.title).toBe('Pruning')
    api.get = async () => ({ task_id: 'task-orchard', title: 'Pruning' })
    open.openThreadLink(ID)
    await settle()
    expect(opened).toEqual([{ threadId: ID, node: 'task-orchard' }])
  })

  it('a deleted task\'s thread is kept across a reload, taken back in with no lookup', async () => {
    const memory = fakeMemory()
    facts.keepThreadLinkFacts(memory)
    api.get = async () => { throw new ApiError(404, 'gone', { error: { code: 'task_gone' } }) }
    open.openThreadLink(ID)
    await settle()
    expect(memory.kept.get(ID)).toMatchObject({ gone: true })
    // The reload: this load's facts are gone, the memory is not.
    facts.resetThreadLinkFactsForTesting()
    api.calls.length = 0
    facts.keepThreadLinkFacts(memory, Date.now() + 10 * facts.MISSING_MS)
    expect(facts.threadIdGone(ID, Date.now() + 10 * facts.MISSING_MS), 'a deleted task stays deleted, however long ago').toBe(true)
    expect(api.calls, 'nothing is asked to draw it').toEqual([])
    // A later click that finds the thread after all forgets what was kept.
    api.get = async () => ({ task_id: 'task-compost', title: 'Turning' })
    open.openThreadLink(ID)
    await settle()
    expect(facts.threadIdMissing(ID)).toBe(false)
    expect(memory.kept.has(ID)).toBe(false)
  })

  it('an id no thread has is kept only for its short while; a bad value in the memory is passed over', () => {
    const memory = fakeMemory()
    const at = 1_000_000
    memory.kept.set('th-0000000bad00', { at, gone: false })
    memory.kept.set('th-00000000bad1', { gone: 'yes' })
    facts.keepThreadLinkFacts(memory, at + 1_000)
    expect(facts.threadIdMissing('th-0000000bad00', at + 1_000)).toBe(true)
    expect(facts.threadIdMissing('th-00000000bad1', at + 1_000)).toBe(false)
    facts.resetThreadLinkFactsForTesting()
    facts.keepThreadLinkFacts(memory, at + facts.MISSING_MS)
    expect(facts.threadIdMissing('th-0000000bad00', at + facts.MISSING_MS)).toBe(false)
  })

  it('the app keeps it in the page\'s view memory, under one key the other view choices sync with', async () => {
    facts.keepThreadLinkFacts(threadLinkMemory)
    api.get = async () => { throw new ApiError(404, 'gone', { error: { code: 'task_gone' } }) }
    open.openThreadLink(ID)
    await settle()
    expect(THREAD_LINK_FACTS_KEY.startsWith('open-walnut-view:')).toBe(true)
    expect(JSON.parse(stored.get(THREAD_LINK_FACTS_KEY) ?? '[]')).toEqual([[ID, expect.objectContaining({ gone: true })]])
    facts.resetThreadLinkFactsForTesting()
    facts.keepThreadLinkFacts(threadLinkMemory)
    expect(facts.threadIdGone(ID)).toBe(true)
  })

  it('the kept memory holds ids and dates only, at most 64, the oldest going first; a corrupt value is passed over', () => {
    stored.set(THREAD_LINK_FACTS_KEY, '{not json')
    facts.keepThreadLinkFacts(threadLinkMemory)
    expect(facts.threadIdMissing(ID)).toBe(false)
    const idOf = (i: number) => `th-${i.toString(16).padStart(12, '0')}`
    for (let i = 0; i < 65; i++) facts.noteThreadLookup(idOf(i), 'gone')
    const kept = JSON.parse(stored.get(THREAD_LINK_FACTS_KEY)!) as Array<[string, Record<string, unknown>]>
    expect(kept).toHaveLength(64)
    expect(kept[0]![0], 'the first written went first').toBe(idOf(1))
    for (const [, fact] of kept) expect(Object.keys(fact).sort()).toEqual(['at', 'gone'])
  })

  it('with no storage (a private window) a click still says what it learned, for this load', async () => {
    const real = globalThis.localStorage
    const refuse = () => { throw new Error('SecurityError') }
    Object.assign(globalThis, { localStorage: { getItem: refuse, setItem: refuse, removeItem: refuse } })
    try {
      facts.keepThreadLinkFacts(threadLinkMemory)
      api.get = async () => { throw new ApiError(404, 'gone', { error: { code: 'task_gone' } }) }
      open.openThreadLink(ID)
      await settle()
      expect(note()).toBe("This thread's task no longer exists.")
      expect(facts.threadIdGone(ID)).toBe(true)
    } finally {
      Object.assign(globalThis, { localStorage: real })
      // What the refused write left for this load goes with it.
      threadLinkMemory.write(ID, undefined)
    }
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

/**
 * The guard: every outcome a lookup can have, read from the source (the Lookup type and every kind
 * lookupThreadHolder returns), opens the thread's card or shows a note, and the click acts on the
 * outcome rule alone. A new outcome with neither fails here (and THREAD_LINK_NOTES' type).
 */
describe('every outcome of a click on a thread link opens a card or says why not', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/utils/thread-link-open.ts'), 'utf8')
  const typed = [...(/export type Lookup =(.*);$/m.exec(src)?.[1] ?? '').matchAll(/kind: '(\w+)'/g)].map((m) => m[1]!)
  const lookupSrc = /export async function lookupThreadHolder[\s\S]*?\n}\n/.exec(src)?.[0] ?? ''
  const returned = [...lookupSrc.matchAll(/return \{ kind: ([^,}]+)/g)].flatMap((m) => [...m[1]!.matchAll(/'(\w+)'/g)].map((k) => k[1]!))

  it('the outcomes are read from the source', () => {
    expect(typed.length).toBeGreaterThanOrEqual(5)
    expect(new Set(returned), 'every kind the lookup returns is in its type, and every typed kind is returned').toEqual(new Set(typed))
  })

  it('each outcome opens the card or shows a short note', () => {
    for (const kind of typed) {
      const r = { kind, hit: { node: 'task-garden' } } as unknown as Parameters<typeof open.clickOutcome>[1]
      const out = open.clickOutcome(ID, r)
      if ('open' in out) {
        expect(kind, 'only a found thread opens').toBe('found')
        expect(out.open).toEqual({ threadId: ID, node: 'task-garden' })
      } else {
        expect(out.note, `${kind} says why the card cannot be shown`).toMatch(/^\S.{8,90}\.$/)
      }
    }
  })

  it('the click does only what the outcome rule says', () => {
    const body = /\.then\(\(r\) => \{([\s\S]*?)\n {2}\}\);\n\}/.exec(src)?.[1] ?? ''
    expect(body).toContain('const out = clickOutcome(threadId, r);')
    // Its one early return is right after the open; everything else ends in the note.
    expect(body.match(/return;/g)).toHaveLength(1)
    expect(body).toMatch(/requestThreadOpen\(out\.open\);\s*return;/)
    expect(body.trimEnd().endsWith('showThreadLinkNote(at, out.note);')).toBe(true)
  })
})
