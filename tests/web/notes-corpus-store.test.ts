/**
 * notes-corpus-store: the note list and tag counts are fetched once per page,
 * shared by every reader, and refreshed from the server's change events rather
 * than on every note switch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Cb = (data: unknown) => void
const ws = {
  state: 'connected' as 'connected' | 'disconnected',
  events: new Map<string, Cb[]>(),
  conn: [] as Array<(s: string) => void>,
  onEvent(name: string, cb: Cb) { this.events.set(name, [...(this.events.get(name) ?? []), cb]) },
  offEvent() {},
  onConnectionChange(cb: (s: string) => void) { this.conn.push(cb) },
  offConnectionChange() {},
  emit(name: string, data: unknown = {}) { for (const cb of this.events.get(name) ?? []) cb(data) },
  setState(s: 'connected' | 'disconnected') { this.state = s; for (const cb of this.conn) cb(s) },
}
vi.mock('@/api/ws', () => ({ wsClient: ws }))
vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} })

const A = { notes: [{ path: 'a.md', name: 'a' }], unfinished: null }
const B = { notes: [{ path: 'b.md', name: 'b' }], unfinished: null }
const api = {
  fetchNotesList: vi.fn(async (_opts?: unknown) => A),
  fetchTags: vi.fn(async (_opts?: unknown) => [{ tag: 'x', count: 1 }]),
}
vi.mock('@/api/notes-v2', () => api)

const store = await import('@/stores/notes-corpus-store')

beforeEach(() => {
  vi.useFakeTimers()
  store.notesListCorpus.reset()
  store.noteTagsCorpus.reset()
  api.fetchNotesList.mockClear()
  api.fetchTags.mockClear()
})
afterEach(() => { vi.useRealTimers() })

describe('notes corpus store', () => {
  it('fetches once and serves every later reader from memory', async () => {
    await store.notesListCorpus.ensure()
    await store.notesListCorpus.ensure()
    await Promise.all([store.notesListCorpus.ensure(), store.notesListCorpus.ensure()])
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
    expect(store.notesListCorpus.get()).toEqual(A)
  })

  it('concurrent first readers share one request', async () => {
    await Promise.all([store.noteTagsCorpus.ensure(), store.noteTagsCorpus.ensure(), store.noteTagsCorpus.ensure()])
    expect(api.fetchTags).toHaveBeenCalledTimes(1)
  })

  it('a save event refreshes both corpora once per burst, after the reconcile window, at low priority', async () => {
    store.wireNotesCorpusEvents()
    await store.notesListCorpus.ensure()
    await store.noteTagsCorpus.ensure()
    api.fetchNotesList.mockClear(); api.fetchTags.mockClear()

    for (let i = 0; i < 5; i++) ws.emit('notes:updated', { source: 'notes/a' })
    expect(api.fetchNotesList).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1600)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
    expect(api.fetchTags).toHaveBeenCalledTimes(1)
    expect(api.fetchNotesList.mock.calls[0][0]).toEqual({ priority: 'low' })
  })

  it('a link drawn as missing asks the list again, at most once per window', async () => {
    await store.notesListCorpus.ensure()
    api.fetchNotesList.mockClear()
    store.notesListCorpus.recheck()
    store.notesListCorpus.recheck()
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
    store.notesListCorpus.recheck()
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(15_000)
    store.notesListCorpus.recheck()
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(2)
  })

  it('a tree change refreshes the list but not the tags', async () => {
    store.wireNotesCorpusEvents()
    await store.notesListCorpus.ensure()
    await store.noteTagsCorpus.ensure()
    api.fetchNotesList.mockClear(); api.fetchTags.mockClear()
    ws.emit('notes:tree-changed', { path: 'b.md' })
    await vi.advanceTimersByTimeAsync(1600)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
    expect(api.fetchTags).not.toHaveBeenCalled()
  })

  it('an event before anyone has read does not fetch (the first reader will)', async () => {
    store.wireNotesCorpusEvents()
    ws.emit('notes:updated', {})
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.fetchNotesList).not.toHaveBeenCalled()
  })

  it('the old value stays visible while a refresh is in flight, then the new one lands and notifies', async () => {
    store.wireNotesCorpusEvents()
    await store.notesListCorpus.ensure()
    let resolve!: (v: unknown) => void
    api.fetchNotesList.mockImplementationOnce(() => new Promise((r) => { resolve = r }) as never)
    const seen: unknown[] = []
    const stopReading = store.notesListCorpus.subscribe(() => seen.push(store.notesListCorpus.get()))
    ws.emit('notes:updated', {})
    await vi.advanceTimersByTimeAsync(1600)
    expect(store.notesListCorpus.get()).toEqual(A)
    resolve(B)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.notesListCorpus.get()).toEqual(B)
    expect(seen).toEqual([B])
    stopReading()
  })

  it('a reconnect refreshes what someone holds, since events were missed', async () => {
    store.wireNotesCorpusEvents()
    await store.notesListCorpus.ensure()
    api.fetchNotesList.mockClear()
    ws.setState('disconnected')
    ws.setState('connected')
    await vi.advanceTimersByTimeAsync(10)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
    // tags were never read, so nothing to refresh there
    expect(api.fetchTags).not.toHaveBeenCalled()
  })

  it('the end of an index build refreshes both, past a request that was out before it', async () => {
    store.wireNotesCorpusEvents()
    let early!: (v: unknown) => void
    api.fetchNotesList.mockImplementationOnce(() => new Promise((r) => { early = r }) as never)
    const first = store.notesListCorpus.ensure()
    await store.noteTagsCorpus.ensure()
    api.fetchTags.mockClear()
    ws.emit('notes:index-ready')
    await vi.advanceTimersByTimeAsync(0)
    expect(api.fetchTags).toHaveBeenCalledTimes(1)
    early({ ...A, unfinished: 'indexing' })
    await first
    await vi.advanceTimersByTimeAsync(0)
    expect(store.notesListCorpus.get()).toEqual(A)
  })

  it('a list held over a lost connection is not current until it is asked for again after it, and nothing is drawn for that', async () => {
    store.wireNotesCorpusEvents()
    await store.notesListCorpus.ensure()
    expect(store.listIsCurrent()).toBe(true)
    const held = store.notesListCorpus.get()
    const drawn = vi.fn()
    const stopReading = store.notesListCorpus.subscribe(drawn)
    // Asked before the connection went, answered after: from before it all the same.
    let answer!: (v: unknown) => void
    api.fetchNotesList.mockImplementationOnce(() => new Promise((r) => { answer = r }) as never)
    void store.notesListCorpus.refetch()
    ws.setState('disconnected')
    expect([store.listIsCurrent(), store.listIsCurrent(true)]).toEqual([false, false])
    expect(store.notesListCorpus.get(), 'the same list').toBe(held)
    expect(drawn).not.toHaveBeenCalled()
    answer(B)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.listIsCurrent(true)).toBe(false)
    // An answer asked for since is current to whom it answers, and an old one again once the page is connected.
    await store.notesListCorpus.refetch()
    expect([store.listIsCurrent(), store.listIsCurrent(true)]).toEqual([false, true])
    drawn.mockClear()
    ws.setState('connected')
    expect(store.listIsCurrent()).toBe(false)
    expect(drawn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.listIsCurrent()).toBe(true)
    stopReading()
  })

  it('nor is one held over a sleep, when the socket is silent and not known to be dead', async () => {
    store.wireNotesCorpusEvents()
    await store.notesListCorpus.ensure()
    api.fetchNotesList.mockClear()
    ws.emit('_ws:reconnected', { resync: 'visible' })
    expect(store.listIsCurrent(), 'a socket that spoke a moment ago').toBe(true)
    ws.emit('_ws:reconnected', { resync: 'visible', early: true })
    expect(store.listIsCurrent()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.listIsCurrent()).toBe(true)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
  })

  it('a reader whose first request failed gets the list after a reconnect', async () => {
    store.wireNotesCorpusEvents()
    api.fetchNotesList.mockImplementationOnce(async () => { throw new Error('the server is restarting') })
    await expect(store.notesListCorpus.ensure()).rejects.toThrow('restarting')
    ws.setState('disconnected')
    ws.setState('connected')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.notesListCorpus.get()).toEqual(A)
  })

  const failOnce = () => api.fetchNotesList.mockImplementationOnce(async () => { throw new TypeError('no connection') })
  it('a refresh that failed is asked again by itself while someone reads the list, else by the next reader', async () => {
    store.wireNotesCorpusEvents()
    await store.notesListCorpus.ensure()
    const stopReading = store.notesListCorpus.subscribe(() => {})
    api.fetchNotesList.mockClear()
    failOnce()
    api.fetchNotesList.mockImplementationOnce(async () => B)
    ws.emit('notes:index-ready')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.notesListCorpus.get(), 'the old list meanwhile').toEqual(A)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(store.notesListCorpus.get()).toEqual(B)

    stopReading()
    failOnce()
    ws.emit('notes:index-ready')
    await vi.advanceTimersByTimeAsync(0)
    api.fetchNotesList.mockClear()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(api.fetchNotesList, 'nobody reads it').not.toHaveBeenCalled()
    await store.notesListCorpus.ensure()
    expect(store.notesListCorpus.get()).toEqual(A)
  })

  it('a pressed link asks for the list after the scan, and a refresh meanwhile does not lose that', async () => {
    store.wireNotesCorpusEvents()
    let early!: (v: unknown) => void
    api.fetchNotesList.mockImplementationOnce(() => new Promise((r) => { early = r }) as never)
    void store.notesListCorpus.ensure()
    store.notesListCorpus.renew({ scanned: true })
    ws.emit('notes:index-ready')
    await vi.advanceTimersByTimeAsync(0)
    early({ ...A, unfinished: 'indexing' })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.fetchNotesList.mock.calls.at(-1)![0]).toMatchObject({ scanned: true })
    expect(store.notesListCorpus.get()).toEqual(A)
    ws.emit('notes:index-ready')
    await vi.advanceTimersByTimeAsync(0)
    expect(api.fetchNotesList.mock.calls.at(-1)![0], 'answered: the next one is an ordinary one').toEqual({ priority: 'low' })
  })

  it('prefetch warms both at low priority and is a no-op once warm', async () => {
    store.prefetchNotesCorpora()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.fetchNotesList.mock.calls[0][0]).toEqual({ priority: 'low' })
    expect(api.fetchTags.mock.calls[0][0]).toEqual({ priority: 'low' })
    store.prefetchNotesCorpora()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.fetchNotesList).toHaveBeenCalledTimes(1)
  })
})
