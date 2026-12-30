/**
 * Every place of the page that lists notes, while the server has no notes index to answer from, or does
 * not answer: it says why in its own line, never "no notes match", asks again by itself at most every two seconds,
 * shows the rows once the index is built without another keystroke, and stops asking when it closes.
 *
 * Why (2026-12-26): the server gave an empty list while it built the index, and the notes search, the
 * command palette and the "@" picker each read it as "nothing found" and kept it. Rendered with real
 * React on a DOM; the server's answers are stood in for at the API client.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, type ComponentType } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Index = 'building' | 'failed' | 'no answer' | 'whole'
const server = vi.hoisted(() => ({ index: 'whole' as string, asked: [] as Array<{ path: string; at: number; signal?: AbortSignal }>, hang: false, full: false, backlinks: 1 }))
const NOTE = { path: 'garden/roses.md', name: 'roses.md', title: 'Roses', snippet: 'by the wall', matchType: 'exact' }
const BY_MEANING = { path: 'garden/climbers.md', name: 'climbers.md', title: 'Climbers', snippet: 'thorny ones', matchType: 'semantic' }
vi.mock('../../web/src/api/client', async (orig) => {
  const real = await orig<typeof import('../../web/src/api/client')>()
  const apiGet = async (path: string, params?: Record<string, string>, opts?: { signal?: AbortSignal }): Promise<unknown> => {
    if (path === '/api/mention-sources') return { sources: [{ id: 'notes', label: 'Notes', lane: 'top', minChars: 0, order: 1, keywords: ['notes'] }] }
    if (path === '/api/mention-sources/mail/search') { server.asked.push({ path, at: Date.now() }); return { items: [], error: 'timeout' } }
    if (!/notes/.test(path)) return { results: [], tasks: [], items: [], entries: [] }
    server.asked.push({ path, at: Date.now(), signal: opts?.signal })
    if (server.hang) await new Promise((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    // The build ended just before the second of the two first asks: that one has the full answer.
    if (server.full && params?.mode === 'hybrid') return { results: [NOTE, BY_MEANING] }
    const picker = path.startsWith('/api/mention-sources/') && server.index !== 'refused'
    if (server.index === 'whole') {
      return { notes: [NOTE], results: [NOTE], backlinks: Array.from({ length: server.backlinks }, (_, i) => ({ ...NOTE, path: `garden/roses-${i}.md` })), tags: [{ tag: 'plants', count: 1 }], items: [{ ref: NOTE.path, title: 'roses', kind: 'note' }] }
    }
    // The list is made from the files while a build runs, or after one failed.
    if (path === '/api/notes-v2/list' && server.index !== 'no answer') return { notes: [], unfinished: server.index === 'building' ? 'indexing' : 'index_failed' }
    if (picker && server.index !== 'no answer') return { items: [], error: server.index === 'building' ? 'indexing' : 'failed' }
    if (picker) return { items: [], error: 'timeout' }
    if (server.index === 'refused') throw new real.ApiError(400, 'Bad request', { error: 'Bad request' })
    if (server.index === 'no answer') throw new real.ApiError(500, 'Internal server error', { error: 'Internal server error' })
    const code = server.index === 'building' ? 'notes_index_building' : 'notes_index_failed'
    throw new real.ApiError(503, code, { error: code, code })
  }
  return { ...real, apiGet }
})
/** The page's socket: who listens, and what the server says on it. */
const socket = vi.hoisted(() => {
  const events = new Map<string, Set<(data: unknown) => void>>()
  const connection = new Set<(state: string) => void>()
  const of = (name: string) => { if (!events.has(name)) events.set(name, new Set()); return events.get(name)! }
  return {
    connection,
    client: {
      state: 'connected',
      onEvent: (name: string, cb: (data: unknown) => void) => { of(name).add(cb) },
      offEvent: (name: string, cb: (data: unknown) => void) => { of(name).delete(cb) },
      onConnectionChange: (cb: (state: string) => void) => { connection.add(cb) },
      offConnectionChange: (cb: (state: string) => void) => { connection.delete(cb) },
    },
    say: (name: string) => { for (const cb of [...of(name)]) cb({}) },
    back: () => { for (const state of ['disconnected', 'connected']) for (const cb of [...connection]) cb(state) },
  }
})
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy(socket.client, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => () => {}) }) }))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))
vi.mock('../../web/src/hooks/useModalOverlay', () => ({ useModalOverlay: () => {} }))
vi.mock('../../web/src/hooks/useMoreBelow', () => ({ useMoreBelow: () => false }))
vi.mock('../../web/node_modules/react-dom/index.js', async (orig) => ({ ...(await orig<object>()), createPortal: (el: unknown) => el }))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))

let dom: ReturnType<typeof parseHTML>
let host: HTMLElement
let root: ReturnType<typeof createRoot> | null

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as Record<string, unknown>
  Object.assign(dom.window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), setTimeout, clearTimeout })
  g.window = dom.window; g.document = dom.document; g.HTMLElement = dom.HTMLElement; g.Element = dom.Element; g.Node = dom.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(dom.Element.prototype, { scrollIntoView: () => {} })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  Object.defineProperty(dom.document, 'visibilityState', { value: 'visible', configurable: true, writable: true })
  host = dom.document.getElementById('host') as unknown as HTMLElement
  root = createRoot(host)
  Object.assign(server, { index: 'building', asked: [], hang: false, full: false, backlinks: 1 })
})
afterEach(async () => {
  await close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const close = async () => { if (root) await act(async () => { root!.unmount() }); root = null }
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const words = () => (host.textContent ?? '').replace(/\s+/g, ' ')
/** React's own handler of the one search field drawn, called as the field calls it. */
async function type(value: string): Promise<void> {
  const input = host.querySelector('input')!
  const props = (input as unknown as Record<string, any>)[Object.keys(input).find((k) => k.startsWith('__reactProps$'))!]
  await act(async () => { (input as HTMLInputElement).value = value; props.onChange({ target: input, currentTarget: input, nativeEvent: {} }) })
}
/** Enter in the one search field drawn. */
async function enter(keys: { metaKey?: boolean } = {}): Promise<void> {
  const input = host.querySelector('input')!
  const props = (input as unknown as Record<string, any>)[Object.keys(input).find((k) => k.startsWith('__reactProps$'))!]
  await act(async () => { props.onKeyDown({ key: 'Enter', ...keys, preventDefault: nothing, stopPropagation: nothing, nativeEvent: {}, target: input, currentTarget: input }) })
}
const draw = async (component: unknown, props: Record<string, unknown>) => {
  const { MemoryRouter } = await import('../../web/node_modules/react-router-dom/dist/index.js')
  const { key, ...rest } = props
  await act(async () => { root!.render(createElement(MemoryRouter as ComponentType<any>, null, createElement(component as ComponentType<any>, { key: key as string, ...rest }))) })
}
const nothing = () => {}
const TREE = {
  tree: [], filePaths: new Set<string>(), selectedPath: null, onSelect: nothing, onPreviewAttachment: nothing, onHoverNote: nothing, onNewNote: nothing, onCreateFolder: nothing,
  onDeleteNote: nothing, onDeleteFolder: nothing, onDeleteAttachment: nothing, onRenameNote: nothing, onStartRename: nothing, favoriteNotes: [], onToggleFavorite: nothing,
}

/** Each place, opened with words in it. `path`: what it asks again. `said`: its words for the failure and for no answer. */
const PLACES: Record<string, { open: () => Promise<void>; path: string; row: string; said: { failed: string | null; 'no answer': string | null } }> = {
  'the notes page search': {
    open: async () => {
      const { NotesTreePanel } = await import('../../web/src/components/notes/NotesTreePanel')
      await draw(NotesTreePanel, TREE)
      await type('roses')
    },
    path: '/api/notes-v2/search', row: 'roses', said: { failed: 'Notes could not be indexed', 'no answer': 'Notes search did not answer' },
  },
  'the command palette': {
    open: async () => {
      const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
      await draw(CommandPalette, { onNavigate: nothing, onCreate: nothing })
      await act(async () => { dom.window.dispatchEvent(Object.assign(new dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
      await type('roses')
    },
    path: '/api/notes-v2/search', row: 'roses', said: { failed: 'Notes could not be indexed', 'no answer': 'Notes search did not answer' },
  },
  'the quick bar': {
    open: async () => {
      const { QuickBarResults } = await import('../../web/src/components/quickbar/QuickBarResults')
      await draw(QuickBarResults, { mode: 'notes', query: 'roses', onOpen: nothing })
    },
    path: '/api/notes-v2/search', row: 'roses', said: { failed: 'Notes could not be indexed', 'no answer': 'Search did not answer' },
  },
  'the phone search': {
    open: async () => {
      const { PhoneSearchLayer } = await import('../../web/src/components/tasks/PhoneSearchLayer')
      await draw(PhoneSearchLayer, { open: true, onClose: nothing })
      await type('roses')
    },
    path: '/api/notes-v2/search', row: 'roses', said: { failed: 'Notes could not be indexed', 'no answer': 'Notes search did not answer' },
  },
  'the backlinks of an open note': {
    open: async () => {
      const { BacklinksPanel } = await import('../../web/src/components/notes/BacklinksPanel')
      await draw(BacklinksPanel, { notePath: 'garden/wall', onNavigate: nothing })
    },
    path: '/api/notes-v2/backlinks/garden/wall', row: '1 backlink', said: { failed: 'Notes could not be indexed', 'no answer': null },
  },
  'the "@" picker, All': {
    open: () => openPicker('roses'),
    path: '/api/mention-sources/notes/search', row: 'roses', said: { failed: 'Notes is not available right now', 'no answer': 'Notes did not answer in time' },
  },
  'the "@" picker, the Notes tab': {
    open: () => openPicker('notes roses'),
    path: '/api/mention-sources/notes/search', row: 'roses', said: { failed: 'Notes is not available right now', 'no answer': 'Notes did not answer in time' },
  },
}
async function openPicker(query: string): Promise<void> {
  const { MentionPalette } = await import('../../web/src/components/chat/MentionPalette')
  await draw(MentionPalette, { query, order: 'entities-first', entitiesEnabled: true, onPickRef: nothing, onPickFile: nothing, onNavigate: nothing, onClose: nothing })
}
const asksOf = (path: string) => server.asked.filter((a) => a.path === path)

for (const [name, place] of Object.entries(PLACES)) {
  describe(name, () => {
    it('says that the notes are being indexed, and shows the rows once they are, with no other keystroke', async () => {
      await place.open()
      await pass(1_000)
      expect(words()).toContain('Indexing notes…')
      expect(words()).not.toMatch(/No (notes|match(es)?)\b|not available|did not answer|Create note/i)

      const before = asksOf(place.path).length
      await pass(20_000)
      expect(asksOf(place.path).length - before, 'asks in 20 s').toBeGreaterThanOrEqual(8)
      expect(asksOf(place.path).length - before, 'asks in 20 s').toBeLessThanOrEqual(10)
      expect(words()).toContain('Indexing notes…')

      server.index = 'whole'
      await pass(2_500)
      expect(words().toLowerCase()).toContain(place.row)
      expect(words()).not.toContain('Indexing notes…')
      const after = asksOf(place.path).length
      await pass(20_000)
      expect(asksOf(place.path).length, 'asks after the rows came').toBe(after)
    })

    it('says that the notes could not be indexed, or that nothing answered, never that none match', async () => {
      for (const index of ['failed', 'no answer'] as const) {
        server.index = index satisfies Index
        root ??= createRoot(host)
        await place.open()
        await pass(1_000)
        const said = place.said[index]
        if (said) expect(words()).toContain(said)
        expect(words()).not.toMatch(/No (notes|match(es)?)\b|Indexing/i)
        await close()
        vi.resetModules()
      }
    })

    // 2026-12-26: a server restarted in the middle of a build, and an index mended after a failed one,
    // left every open place at its line until the words changed.
    const OVER: Record<string, () => Promise<unknown>> = {
      'the server says that the index is whole': async () => act(async () => socket.say('notes:index-ready')),
      'the server is back': async () => act(async () => socket.back()),
      'a while has passed': () => pass(30_000),
    }
    it('after a failure, shows the rows by itself once the server can give them', async () => {
      for (const index of ['failed', 'no answer'] as const) {
        for (const [what, over] of Object.entries(OVER)) {
          server.index = index satisfies Index
          root ??= createRoot(host)
          await place.open()
          await pass(1_000)
          const said = place.said[index]
          if (said) expect(words(), `${index}, ${what}`).toContain(said)
          const before = asksOf(place.path).length
          await pass(20_000)
          expect(asksOf(place.path).length, 'asks while nothing says that it is over').toBe(before)
          server.index = 'whole'
          await over()
          await pass(100)
          expect(words().toLowerCase(), `${index}, ${what}`).toContain(place.row)
          if (said) expect(words(), `${index}, ${what}`).not.toContain(said)
          server.index = index
          await close()
          const closed = asksOf(place.path).length
          socket.say('notes:index-ready')
          socket.back()
          await pass(30_000)
          expect(asksOf(place.path).length, 'asks after it closed').toBe(closed)
          vi.resetModules()
        }
      }
    })

    it('stops asking when it closes, and while the page is out of sight', async () => {
      await place.open()
      await pass(1_000)
      Object.assign(dom.document, { visibilityState: 'hidden' })
      await pass(2_000)
      const hidden = asksOf(place.path).length
      await pass(20_000)
      expect(asksOf(place.path).length, 'asks while hidden').toBe(hidden)
      Object.assign(dom.document, { visibilityState: 'visible' })
      await act(async () => { dom.document.dispatchEvent(new dom.window.Event('visibilitychange')) })
      await pass(100)
      expect(asksOf(place.path).length, 'the ask when it is seen again').toBe(hidden + 1)
      await close()
      const closed = asksOf(place.path).length
      await pass(20_000)
      expect(asksOf(place.path).length, 'asks after it closed').toBe(closed)
    })
  })
}

it('the notes list a [[link]] is looked up in is asked for again by itself after its request failed', async () => {
  for (const over of [async () => act(async () => socket.back()), () => pass(30_000)]) {
    server.index = 'no answer'
    root ??= createRoot(host)
    const { useNotesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
    const List = () => { const list = useNotesListCorpus(true); return createElement('p', null, `${list.notes.length} notes, ${list.unfinished ?? 'whole'}`) }
    await draw(List, {})
    await pass(1_000)
    expect(words()).toBe('0 notes, indexing')
    server.index = 'whole'
    await over()
    await pass(100)
    expect(words()).toBe('1 notes, whole')
    await close()
    vi.resetModules()
  }
})

it('another "@" source that failed is asked again by the next keystroke only', async () => {
  server.index = 'whole'
  const { useSourceSearch } = await import('../../web/src/stores/source-search')
  const Mail = () => createElement('p', null, useSourceSearch(['mail'], 'roses', 6).answers.get('mail')?.error ?? 'nothing yet')
  await draw(Mail, {})
  await pass(5_000)
  expect(words()).toBe('timeout')
  await pass(120_000)
  await act(async () => socket.back())
  await pass(1_000)
  expect(asksOf('/api/mention-sources/mail/search')).toHaveLength(1)
})

it('a refusal that stays the same is not asked again', async () => {
  server.index = 'refused'
  for (const open of [PLACES['the notes page search']!.open, PLACES['the backlinks of an open note']!.open, () => openPicker('roses')]) {
    root ??= createRoot(host)
    await open()
    await pass(5_000)
    const before = server.asked.length
    await pass(120_000)
    expect(server.asked.length).toBe(before)
    await close()
    vi.resetModules()
  }
})

it('the backlinks of a note opened in the middle of a merge of ids are asked for again once it is done', async () => {
  server.index = 'whole'
  await PLACES['the backlinks of an open note']!.open()
  await pass(1_000)
  expect(words()).toContain('1 backlink')
  server.backlinks = 3
  await act(async () => socket.say('notes:index-ready'))
  await pass(1_500)
  expect(words()).toContain('3 backlinks')
})

describe('Enter while a search of the notes has no answer', () => {
  it('makes no note from the command palette, and opens the hit once it is there', async () => {
    const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
    const onCreate = vi.fn()
    const onNavigate = vi.fn()
    await draw(CommandPalette, { onNavigate, onCreate })
    await act(async () => { dom.window.dispatchEvent(Object.assign(new dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
    await type('roses')
    for (const ms of [0, 1_000, 3_000]) {
      await pass(ms)
      await enter()
      expect(onCreate, `Enter after ${ms} ms`).not.toHaveBeenCalled()
    }
    expect(words()).toContain('Indexing notes\u2026')
    server.index = 'whole'
    await pass(2_500)
    await enter()
    expect(onCreate).not.toHaveBeenCalled()
    expect(onNavigate.mock.calls.map((c) => c[0])).toEqual([NOTE.path])
  })

  it('makes no note from the command palette when the search failed; a blank note is still made when asked for', async () => {
    for (const index of ['failed', 'no answer'] as const) {
      server.index = index satisfies Index
      root ??= createRoot(host)
      const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
      const onCreate = vi.fn()
      await draw(CommandPalette, { onNavigate: nothing, onCreate })
      await act(async () => { dom.window.dispatchEvent(Object.assign(new dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
      await type('roses')
      await pass(1_000)
      expect(words(), index).not.toContain('Create note')
      await enter()
      expect(onCreate, `Enter, ${index}`).not.toHaveBeenCalled()
      expect(words(), index).toContain(PLACES['the command palette']!.said[index])
      await enter({ metaKey: true })
      expect(onCreate.mock.calls, `the blank note, ${index}`).toEqual([['']])
      await close()
      vi.resetModules()
    }
  })

  describe('in the notes page search', () => {
    const openTree = async () => {
      const { NotesTreePanel } = await import('../../web/src/components/notes/NotesTreePanel')
      const onSelect = vi.fn()
      await draw(NotesTreePanel, { ...TREE, onSelect })
      const box = host.querySelector('input')!
      focusOn(box)
      await type('roses')
      await pass(1_000)
      await enter()
      await pass(1_000)
      expect(words()).toContain('Indexing notes\u2026')
      return { onSelect, box }
    }
    const focusOn = (el: unknown) => Object.defineProperty(dom.document, 'activeElement', { value: el, configurable: true })
    /** The box loses the focus, as the browser tells it. */
    const leave = async (box: Element) => {
      focusOn(dom.document.body)
      await act(async () => { box.dispatchEvent(new dom.window.Event('focusout', { bubbles: true })) })
    }
    const built = async () => { server.index = 'whole'; await pass(5_000) }

    it('opens the first hit once it is there, for a person still in the box', async () => {
      const { onSelect } = await openTree()
      await built()
      expect(onSelect.mock.calls.map((c) => c[0])).toEqual([NOTE.path])
    })

    it('opens nothing for a person who left the box, not even one who came back to it', async () => {
      const { onSelect, box } = await openTree()
      await leave(box)
      focusOn(box)
      await built()
      expect(onSelect).not.toHaveBeenCalled()
      expect(words()).toContain('Roses')
    })

    it('opens nothing when the box lost the focus with no word of it (its page was hidden)', async () => {
      const { onSelect } = await openTree()
      focusOn(dom.document.body)
      await built()
      expect(onSelect).not.toHaveBeenCalled()
      expect(words()).toContain('Roses')
    })
  })

  it('makes no note from the notes page search', async () => {
    const { NotesTreePanel } = await import('../../web/src/components/notes/NotesTreePanel')
    const made = vi.fn()
    await draw(NotesTreePanel, { ...TREE, onNewNote: made, onCreateFolder: made })
    await type('roses')
    await pass(1_000)
    await enter()
    await pass(3_000)
    expect(words()).toContain('Indexing notes\u2026')
    expect(made).not.toHaveBeenCalled()
  })

  it('opens nothing from the quick bar', async () => {
    const { QuickBarResults } = await import('../../web/src/components/quickbar/QuickBarResults')
    const bar: { current: { chosen(): unknown } | null } = { current: null }
    await draw(QuickBarResults, { ref: bar, mode: 'notes', query: 'roses', onOpen: nothing })
    await pass(1_000)
    expect(bar.current!.chosen()).toBeNull()
  })

  it('picks nothing from the "@" picker with no other row', async () => {
    const { MentionPalette } = await import('../../web/src/components/chat/MentionPalette')
    const picked = vi.fn()
    const picker: { current: { primary(): void; selectCurrent(): void } | null } = { current: null }
    await draw(MentionPalette, { ref: picker, query: 'notes roses', order: 'entities-first', entitiesEnabled: true, onPickRef: picked, onPickFile: picked, onNavigate: picked, onClose: nothing })
    await pass(1_000)
    expect(words()).toContain('Indexing notes\u2026')
    await act(async () => { picker.current!.primary(); picker.current!.selectCurrent() })
    expect(picked).not.toHaveBeenCalled()
  })
})

describe('the full answer of the notes page search', () => {
  it('stays when the words-only answer comes after it', async () => {
    server.full = true
    await PLACES['the notes page search']!.open()
    await pass(1_000)
    expect(words()).toContain('Climbers')
    server.index = 'whole'
    await pass(5_000)
    expect(asksOf('/api/notes-v2/search').length, 'the words were asked for again').toBe(3)
    expect(words()).toContain('Climbers')
  })
})

describe('notes opened one after the other', () => {
  it('hold one request for backlinks: the one of the note before is cancelled', async () => {
    server.hang = true
    const { BacklinksPanel } = await import('../../web/src/components/notes/BacklinksPanel')
    for (let i = 0; i < 6; i++) {
      await draw(BacklinksPanel, { notePath: `garden/bed-${i}`, onNavigate: nothing })
      await pass(50)
    }
    expect(server.asked.map((a) => a.signal!.aborted)).toEqual([true, true, true, true, true, false])
  })

  it('share the request of a note whose panel mounts again', async () => {
    server.hang = true
    const { BacklinksPanel } = await import('../../web/src/components/notes/BacklinksPanel')
    await draw(BacklinksPanel, { key: 'a', notePath: 'garden/wall', onNavigate: nothing })
    await draw(BacklinksPanel, { key: 'b', notePath: 'garden/wall', onNavigate: nothing })
    await pass(50)
    expect(server.asked.map((a) => a.signal!.aborted)).toEqual([false])
  })
})

describe('the tags of the vault', () => {
  it('are asked for again until the notes are indexed', async () => {
    const { useNoteTagsCorpus } = await import('../../web/src/stores/notes-corpus-store')
    await draw(function Tags() { return createElement('p', null, useNoteTagsCorpus(true).map((t) => t.tag).join()) }, {})
    await pass(5_000)
    expect(words()).toBe('')
    server.index = 'whole'
    await pass(2_000)
    expect(words()).toBe('plants')
  })
})
