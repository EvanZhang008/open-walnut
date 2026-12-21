/**
 * A name that changes draws the surfaces that show it, and no other.
 *
 * 2026-12-21, a page as heavy as the user's (seven chat panels, 17,000 to 29,000 nodes): a task
 * that one chat names was renamed on another device, and about 440 components drew for it, every
 * message row of every open chat, each parsing its markdown again. It landed in the middle of a
 * page switch and the switch took 539 to 601 ms where it takes 139 to 219. The names every surface
 * shows came from one store with one version for all of them (stores/entity-label-store.ts): a
 * reader's snapshot was that version, so a change of any name was a change for every reader, and
 * the markdown cache was emptied whole on it.
 *
 * Now a reader is told of what it read: every read on the render path is noted for the component
 * that made it (hooks/useEntityLabels.ts), a change names the keys it touched, and a cached render
 * holds until one of the names it read changes (utils/markdown.ts).
 *
 * Here a page of rows is mounted with real React (linkedom), each row built the way the app's
 * leaves are: the hook, then renderMarkdownWithRefs in a memo that takes the hook's number, or a
 * read of the store in the body, or useTaskLabel. One name is changed, and four numbers are read:
 * the store hooks that were told (React's own useSyncExternalStore, wrapped), those whose snapshot
 * then differed (the ones React draws again), the components that drew, and the texts whose
 * markdown ran through the parser again. The real panels are held to the same in
 * tests/web/session-panel-draws.test.ts (`linkedTaskRenamed`).
 *
 * The class, held by the last group: a store hook whose snapshot is one counter for a whole store.
 *  - No file under web/src reads the label store's count or its tell-all subscription.
 *  - Every other hook in web/src whose snapshot reads like a store's counter is listed with what
 *    its store holds. A new one fails until it is listed, and the list only shrinks: a member that
 *    is fixed leaves it.
 *  - A reader's reads are noted for the hook called last, so in a component the hook comes before
 *    the reads, and a memo that takes a hook's number runs before another label hook is called.
 * What the scan does not see: a counter under a name it does not know (WORDS below), a snapshot
 * that is a whole table replaced on every change, and a context every reader takes whole
 * (tests/web/tasks-context-readers-ratchet.test.ts holds the task list's).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Each telling of a store hook, with whether its snapshot then differed from the one last drawn with. */
const watch = vi.hoisted(() => ({ told: [] as Array<{ changed: boolean }> }))

vi.mock('../../web/node_modules/react/index.js', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  type Listener = () => void
  type Uses = <T>(subscribe: (l: Listener) => () => void, get: () => T, getServer?: () => T) => T
  const uses = real.useSyncExternalStore as Uses
  const useRef = real.useRef as <T>(v: T) => { current: T }
  const useCallback = real.useCallback as <F>(f: F, deps: unknown[]) => F
  const over = {
    useSyncExternalStore: (<T,>(subscribe: (l: Listener) => () => void, get: () => T, getServer?: () => T): T => {
      const snap = useRef(get)
      snap.current = get
      const shown = useRef<T | undefined>(undefined)
      const sub = useCallback((listener: Listener) => subscribe(() => {
        watch.told.push({ changed: !Object.is(snap.current(), shown.current) })
        listener()
      }), [subscribe])
      const value = uses(sub, get, getServer)
      shown.current = value
      return value
    }) as Uses,
  }
  const def = (real as { default?: Record<string, unknown> }).default
  return { ...real, ...over, ...(def ? { default: { ...def, ...over } } : {}) }
})
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'

// The document before the app's modules: the sanitizer is made as markdown.ts loads.
installPanelDom()
const { act, createElement, useLayoutEffect, useMemo } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { marked } = await import('../../web/node_modules/marked/lib/marked.esm.js')
const { useEntityLabelsVersion, useTaskLabel } = await import('@/hooks/useEntityLabels')
const { renderMarkdownWithRefs } = await import('@/utils/markdown')
const labels = await import('@/stores/entity-label-store')
const threads = await import('@/utils/thread-link-facts')
const { rememberSourceLabels } = await import('@/utils/entity-ref-tags')

type Root = ReturnType<typeof createRoot>
type TaskRow = { id: string; title: string; session_id?: string }

const ROWS = 30
const idOf = (i: number) => `garden${String(i).padStart(2, '0')}-0a${String(i).padStart(2, '0')}`
const sidOf = (i: number) => `sess-garden-${String(i).padStart(2, '0')}`
const threadOf = (i: number) => `th-${String(i).padStart(2, '0')}fa9c01b7e2`
const tasks = (): TaskRow[] => Array.from({ length: ROWS }, (_, i) => ({ id: idOf(i), title: `Bed ${i}` }))
const renamed = (list: TaskRow[], i: number, title: string) => list.map((t) => (t.id === idOf(i) ? { ...t, title } : t))

const draws = new Map<string, number>()
const drew = (name: string) => { draws.set(name, (draws.get(name) ?? 0) + 1) }

/** A message row as the app's leaves are built: the hook, then the render in a memo that takes its number. */
function Words({ name, text }: { name: string; text: string }) {
  const version = useEntityLabelsVersion()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- version invalidates the label lookups inside
  const html = useMemo(() => renderMarkdownWithRefs(text), [text, version])
  drew(name)
  return createElement('div', { 'data-row': name, dangerouslySetInnerHTML: { __html: html } })
}

/** A pill drawn as a React node: its task by id. */
function Pill({ name, id }: { name: string; id: string }) {
  const label = useTaskLabel(id)
  drew(name)
  return createElement('span', { 'data-row': name }, label?.title ?? id)
}

/** A part that reads the store in its body, after the hook (a session's title, a send's target). */
function Reads({ name, read }: { name: string; read: () => string | undefined }) {
  useEntityLabelsVersion()
  const shown = read()
  drew(name)
  return createElement('span', { 'data-row': name }, shown ?? '(none)')
}

let host: HTMLElement
let root: Root | null = null
let parse: ReturnType<typeof vi.spyOn>

/** A row's words (a paragraph ends in a line break). */
const shown = (name: string) => host.querySelector(`[data-row="${name}"]`)?.textContent?.trim() ?? null
const mount = async (...rows: unknown[]) => { await act(async () => { root!.render(createElement('div', null, ...(rows as never[]))) }) }

/** One change, with all it set off: the hooks told, those whose snapshot differed, who drew, and the markdown parsed. */
async function change(make: () => void | Promise<void>): Promise<{ told: number; changed: number; drew: string[]; parsed: number }> {
  watch.told.length = 0
  draws.clear()
  parse.mockClear()
  await act(async () => { await make() })
  return {
    told: watch.told.length,
    changed: watch.told.filter((t) => t.changed).length,
    drew: [...draws.keys()].sort(),
    parsed: parse.mock.calls.length,
  }
}

beforeEach(() => {
  labels.resetEntityLabelsForTesting()
  threads.resetThreadLinkFactsForTesting()
  parse = vi.spyOn(marked, 'parse')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  parse.mockRestore()
  labels.resetEntityLabelsForTesting()
  threads.resetThreadLinkFactsForTesting()
  document.body.innerHTML = ''
})

describe('a name that changes draws the surfaces that show it', () => {
  it('a task renamed: the rows that name it, by its tag, its id, its id\'s first segment and as a pill, and no other', async () => {
    let list = tasks()
    labels.syncTasks(list)
    const before = parse.mock.calls.length
    await mount(
      ...list.map((t, i) => createElement(Words, { key: `w${i}`, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/> today, the ${i}th.` })),
      ...list.map((t, i) => createElement(Pill, { key: `p${i}`, name: `pill-${i}`, id: t.id })),
      createElement(Words, { key: 'bare', name: 'words-bare-7', text: `Row seven is ${idOf(7)} in full.` }),
      createElement(Words, { key: 'first', name: 'words-first-7', text: `Row seven again, as ${idOf(7).split('-')[0]} alone.` }),
    )
    // The count below is of something: every text went through the parser once as the page mounted.
    expect(parse.mock.calls.length - before).toBe(ROWS + 2)
    expect(shown('words-7')).toBe('Water Bed 7 today, the 7th.')
    expect(shown('words-first-7')).toBe('Row seven again, as Bed 7 alone.')

    list = renamed(list, 7, 'Bed 7, the long one')
    const read = await change(() => labels.syncTasks(list))
    console.log(`ENTITY-LABEL-READERS task renamed, ${2 * ROWS + 2} readers on the page: ${JSON.stringify({ ...read, drew: read.drew.length })}`)

    expect(shown('words-7')).toBe('Water Bed 7, the long one today, the 7th.')
    expect(shown('pill-7')).toBe('Bed 7, the long one')
    expect(shown('words-bare-7')).toBe('Row seven is Bed 7, the long one in full.')
    expect(shown('words-first-7')).toBe('Row seven again, as Bed 7, the long one alone.')
    expect(shown('words-8')).toBe('Water Bed 8 today, the 8th.')
    expect(read.drew, 'the components that drew').toEqual(['pill-7', 'words-7', 'words-bare-7', 'words-first-7'])
    expect(read.told, 'the store hooks told').toBe(4)
    expect(read.changed, 'the store hooks whose snapshot differed').toBe(4)
    expect(read.parsed, 'the texts parsed again').toBe(3)
  })

  it('a task the page names nowhere: nothing is told', async () => {
    let list = [...tasks(), { id: 'compost1-0b0b', title: 'Turn the compost' }]
    labels.syncTasks(list)
    await mount(...tasks().map((t, i) => createElement(Words, { key: i, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/>.` })))
    list = list.map((t) => (t.id === 'compost1-0b0b' ? { ...t, title: 'Turn the compost twice' } : t))
    const read = await change(() => labels.syncTasks(list))
    expect(read).toEqual({ told: 0, changed: 0, drew: [], parsed: 0 })
  })

  it('a session\'s title: the rows that name that session', async () => {
    for (let i = 0; i < ROWS; i++) labels.registerSessionTitle(sidOf(i), `Chat ${i}`)
    await mount(
      ...Array.from({ length: ROWS }, (_, i) => createElement(Words, { key: `w${i}`, name: `words-${i}`, text: `See <session-ref id="${sidOf(i)}"/>.` })),
      ...Array.from({ length: ROWS }, (_, i) => createElement(Reads, { key: `r${i}`, name: `reads-${i}`, read: () => labels.lookupSessionTitle(sidOf(i)) })),
    )
    expect(shown('words-3')).toBe('See Chat 3.')
    const read = await change(() => labels.registerSessionTitle(sidOf(3), 'Chat 3, renamed'))
    expect(shown('words-3')).toBe('See Chat 3, renamed.')
    expect(shown('reads-3')).toBe('Chat 3, renamed')
    expect(read).toEqual({ told: 2, changed: 2, drew: ['reads-3', 'words-3'], parsed: 1 })
  })

  it('a session named by its task: that task renamed draws the rows that show the session', async () => {
    // A lead's session reads by its task's name (sessionDisplayTitle): the session is what the row read.
    let list: Array<TaskRow & { org_role?: string }> = [...tasks(), { id: 'leadbed1-0c0c', title: 'Garden lead', org_role: 'lead', session_id: 'sess-lead' }]
    labels.syncTasks(list)
    labels.registerSessionTitle('sess-lead', 'A chat')
    await mount(
      createElement(Reads, { key: 'lead', name: 'reads-lead', read: () => labels.lookupSessionTitle('sess-lead') }),
      ...tasks().map((t, i) => createElement(Words, { key: i, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/>.` })),
    )
    expect(shown('reads-lead')).toBe('Garden VP')
    list = list.map((t) => (t.id === 'leadbed1-0c0c' ? { ...t, title: 'Orchard lead' } : t))
    const read = await change(() => labels.syncTasks(list))
    expect(shown('reads-lead')).toBe('Orchard VP')
    expect(read).toEqual({ told: 1, changed: 1, drew: ['reads-lead'], parsed: 0 })
  })

  it('a lookup\'s answer for a task outside the list: the rows that name it', async () => {
    vi.useFakeTimers()
    const outside = 'mvshed00-9c9c'
    labels.setTaskLabelFetcher(async (tokens) => tokens.map((token) => (token === outside ? { token, task: { id: token, title: 'Fix the shed roof' } } : { token })))
    const list = tasks()
    labels.syncTasks(list)
    await mount(
      ...list.map((t, i) => createElement(Words, { key: i, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/>.` })),
      createElement(Words, { key: 'out', name: 'words-outside', text: `Then <task-ref id="${outside}" label="the shed"/>.` }),
      createElement(Pill, { key: 'pill', name: 'pill-outside', id: outside }),
    )
    expect(shown('words-outside')).toBe('Then the shed.')
    const read = await change(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(shown('words-outside')).toBe('Then Fix the shed roof.')
    expect(shown('pill-outside')).toBe('Fix the shed roof')
    expect(read).toEqual({ told: 2, changed: 2, drew: ['pill-outside', 'words-outside'], parsed: 1 })
  })

  it('a lookup that failed is asked again when its pause is over: the rows that wrote the id become its link, and no other row draws', async () => {
    // A server restarting, a phone waking up. Nothing but the store's own timer asks again: no
    // other name on the page changes, and the row's kept render says "not a link" until then.
    vi.useFakeTimers()
    const outside = 'mvshed00-9c9c'
    const asked: string[][] = []
    let offline = true
    labels.setTaskLabelFetcher(async (tokens) => {
      asked.push([...tokens])
      if (offline) throw new Error('offline')
      return tokens.map((token) => (token === outside ? { token, task: { id: token, title: 'Fix the shed roof' } } : { token }))
    })
    const list = tasks()
    labels.syncTasks(list)
    await mount(
      ...list.map((t, i) => createElement(Words, { key: i, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/>.` })),
      createElement(Words, { key: 'tag', name: 'words-outside', text: `Then <task-ref id="${outside}" label="the shed"/>.` }),
      createElement(Words, { key: 'bare', name: 'words-bare', text: `It is ${outside} in full.` }),
      createElement(Pill, { key: 'pill', name: 'pill-outside', id: outside }),
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(asked).toEqual([[outside]])
    expect(shown('words-bare')).toBe(`It is ${outside} in full.`)
    expect(shown('pill-outside')).toBe(outside)

    // Still offline when the pause is over: asked once more, and nothing draws.
    const still = await change(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(asked).toHaveLength(2)
    expect(still).toEqual({ told: 0, changed: 0, drew: [], parsed: 0 })

    offline = false
    const read = await change(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(asked).toHaveLength(3)
    expect(shown('words-outside')).toBe('Then Fix the shed roof.')
    expect(shown('words-bare')).toBe('It is Fix the shed roof in full.')
    expect(shown('pill-outside')).toBe('Fix the shed roof')
    expect(read.drew).toEqual(['pill-outside', 'words-bare', 'words-outside'])
  })

  it('a lookup that failed for an id no row shows any more is not asked again', async () => {
    vi.useFakeTimers()
    const asked: string[][] = []
    labels.setTaskLabelFetcher(async (tokens) => { asked.push([...tokens]); throw new Error('offline') })
    labels.syncTasks(tasks())
    await mount(createElement(Words, { key: 'bare', name: 'words-bare', text: 'It is mvshed00-9c9c in full.' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(asked).toHaveLength(1)
    await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(asked).toHaveLength(1)
  })

  it('an id the server knew no task for is asked again ten minutes on, while a row shows it: a task it knows by then becomes the link', async () => {
    // A lookup that ran on a replica behind, a task outside the loaded list that was made later.
    vi.useFakeTimers()
    const outside = 'mvshed00-9c9c'
    const asked: string[][] = []
    let known = false
    labels.setTaskLabelFetcher(async (tokens) => {
      asked.push([...tokens])
      return tokens.map((token) => (known && token === outside ? { token, task: { id: token, title: 'Fix the shed roof' } } : { token }))
    })
    const list = tasks()
    labels.syncTasks(list)
    await mount(
      ...list.map((t, i) => createElement(Words, { key: i, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/>.` })),
      createElement(Words, { key: 'tag', name: 'words-outside', text: `Then <task-ref id="${outside}" label="the shed"/>.` }),
      createElement(Words, { key: 'bare', name: 'words-bare', text: `It is ${outside} in full.` }),
      createElement(Pill, { key: 'pill', name: 'pill-outside', id: outside }),
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(asked).toEqual([[outside]])
    expect(labels.isTaskTokenMissing(outside)).toBe(true)
    expect(shown('words-outside')).toBe('Then the shed.')

    // Ten minutes on the server still knows none: asked, and nothing draws.
    const same = await change(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000) })
    expect(asked).toHaveLength(2)
    expect(same).toEqual({ told: 0, changed: 0, drew: [], parsed: 0 })

    known = true
    const read = await change(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000) })
    expect(asked).toHaveLength(3)
    expect(shown('words-outside')).toBe('Then Fix the shed roof.')
    expect(shown('words-bare')).toBe('It is Fix the shed roof in full.')
    expect(shown('pill-outside')).toBe('Fix the shed roof')
    expect(read.drew).toEqual(['pill-outside', 'words-bare', 'words-outside'])
  })

  it('a send\'s target that a new task settles: the row that reads that ref', async () => {
    const list = tasks()
    labels.syncTasks(list)
    const ref = 'shedroof1-0d'
    await mount(
      createElement(Reads, { key: 'to', name: 'reads-target', read: () => labels.lookupTaskByRef(ref)?.label.title }),
      createElement(Reads, { key: 'other', name: 'reads-other', read: () => labels.lookupTaskByRef(idOf(2))?.label.title }),
      ...list.map((t, i) => createElement(Words, { key: i, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/>.` })),
    )
    expect(shown('reads-target')).toBe('(none)')
    const read = await change(() => labels.syncTasks([...list, { id: 'shedroof1-0d0d', title: 'Fix the shed roof' }]))
    expect(shown('reads-target')).toBe('Fix the shed roof')
    expect(read).toEqual({ told: 1, changed: 1, drew: ['reads-target'], parsed: 0 })
  })

  it('a thread id\'s lookup: the rows that name that id; the links\' switch: every row that links ids', async () => {
    threads.setThreadLinksOn(true)
    const list = tasks()
    labels.syncTasks(list)
    await mount(
      ...list.map((_t, i) => createElement(Words, { key: `w${i}`, name: `words-${i}`, text: `On its card, thread ${threadOf(i)}.` })),
      ...list.map((t, i) => createElement(Pill, { key: `p${i}`, name: `pill-${i}`, id: t.id })),
    )
    const link = () => host.querySelector(`[data-row="words-4"] a.thread-link`)
    expect(link()?.getAttribute('title')).toBe('Open this thread')

    const found = await change(() => threads.noteThreadLookup(threadOf(4), { node: idOf(4), title: 'Slugs on the beans' }))
    expect(link()?.getAttribute('title')).toBe('Open thread: Slugs on the beans')
    expect(found).toEqual({ told: 1, changed: 1, drew: ['words-4'], parsed: 1 })

    // The switch is one fact every render that links ids read: turned off, each of them draws, and no pill.
    const off = await change(() => threads.setThreadLinksOn(false))
    expect(link()).toBeNull()
    expect(off.drew).toEqual(list.map((_t, i) => `words-${i}`).sort())
    expect(off.told).toBe(ROWS)
  })

  it('a first segment of letters alone, read as a word until its task comes to the list: the row that wrote it', async () => {
    // No lookup asks about a word of letters, and nothing observes it: before, such a row became
    // a pill only when some other name on the page happened to change.
    const list = tasks()
    labels.syncTasks(list)
    const before = labels.getEntityLabelsVersion()
    await mount(
      createElement(Words, { key: 'word', name: 'words-letters', text: 'It is being changed by mpwidref now.' }),
      ...list.map((t, i) => createElement(Words, { key: i, name: `words-${i}`, text: `Water <task-ref id="${t.id}"/> with care.` })),
    )
    expect(shown('words-letters')).toBe('It is being changed by mpwidref now.')
    const came = await change(() => labels.syncTasks([...list, { id: 'mpwidref-0e0e', title: 'Mend the fence' }]))
    expect(shown('words-letters')).toBe('It is being changed by Mend the fence now.')
    expect(came).toEqual({ told: 1, changed: 1, drew: ['words-letters'], parsed: 1 })
    const went = await change(() => labels.syncTasks(list))
    expect(shown('words-letters')).toBe('It is being changed by mpwidref now.')
    expect(went.drew).toEqual(['words-letters'])
    // The arrival moved no version (nothing observed the word, as before); the leaving did, since the row had read the word as a task by then.
    expect(labels.getEntityLabelsVersion() - before).toBe(1)
  })

  it('a source\'s name, once the source list comes: the rows that name that source', async () => {
    await mount(
      createElement(Words, { key: 'a', name: 'words-chat', text: 'Ask <source-ref id="team-chat:user:U1" label="Ana"/>.' }),
      createElement(Words, { key: 'b', name: 'words-notes', text: 'See <source-ref id="field-notes:page:7" label="Soil"/>.' }),
    )
    const name = () => host.querySelector('[data-row="words-chat"] .source-link')?.getAttribute('data-source-name')
    expect(name()).toBe('Team chat')
    const read = await change(() => rememberSourceLabels([{ id: 'team-chat', label: 'Chat' }]))
    expect(name()).toBe('Chat')
    expect(read).toEqual({ told: 1, changed: 1, drew: ['words-chat'], parsed: 1 })
    // The same list again changes nothing.
    expect(await change(() => rememberSourceLabels([{ id: 'team-chat', label: 'Chat' }]))).toEqual({ told: 0, changed: 0, drew: [], parsed: 0 })
  })

  it('an id no thread has is a link again when its time is over, with nothing else drawing the row', async () => {
    vi.useFakeTimers()
    threads.setThreadLinksOn(true)
    await mount(
      createElement(Words, { key: 'a', name: 'words-a', text: `Thread ${threadOf(1)}.` }),
      createElement(Words, { key: 'b', name: 'words-b', text: `Thread ${threadOf(2)}.` }),
    )
    const link = () => host.querySelector('[data-row="words-a"] a')
    const missing = await change(() => threads.noteThreadLookup(threadOf(1), null))
    expect(link()?.getAttribute('class')).toContain('thread-link-missing')
    expect(missing.drew).toEqual(['words-a'])
    const over = await change(async () => { await vi.advanceTimersByTimeAsync(threads.MISSING_MS) })
    expect(link()?.getAttribute('class')).not.toContain('thread-link-missing')
    expect(over.drew).toEqual(['words-a'])
  })
})

describe('a reader keeps hearing of what it shows', () => {
  it('a render taken from the cache: the row that got it is told as the row that made it', async () => {
    let list = tasks()
    labels.syncTasks(list)
    const text = `Water <task-ref id="${idOf(5)}"/> before noon.`
    await mount(createElement(Words, { key: 'first', name: 'words-first', text }))
    const second = await change(() => { root!.render(createElement('div', null, createElement(Words, { key: 'first', name: 'words-first', text }), createElement(Words, { key: 'second', name: 'words-second', text }))) })
    expect(second.parsed, 'the second row took the kept render').toBe(0)
    list = renamed(list, 5, 'Bed 5, by the wall')
    const read = await change(() => labels.syncTasks(list))
    expect(shown('words-first')).toBe('Water Bed 5, by the wall before noon.')
    expect(shown('words-second')).toBe('Water Bed 5, by the wall before noon.')
    expect(read.drew).toEqual(['words-first', 'words-second'])
    // One parse for the two: the first to draw makes the render, the other takes it.
    expect(read.parsed).toBe(1)
  })

  it('a row whose text now names another task hears of that task', async () => {
    let list = tasks()
    labels.syncTasks(list)
    await mount(createElement(Words, { key: 'row', name: 'words-row', text: `Water <task-ref id="${idOf(1)}"/>.` }))
    await mount(createElement(Words, { key: 'row', name: 'words-row', text: `Water <task-ref id="${idOf(2)}"/>.` }))
    list = renamed(list, 2, 'Bed 2, new')
    const read = await change(() => labels.syncTasks(list))
    expect(shown('words-row')).toBe('Water Bed 2, new.')
    expect(read.drew).toEqual(['words-row'])
  })

  it('a row drawn again for its own reasons, its memo kept: still told of the name in it', async () => {
    let list = tasks()
    labels.syncTasks(list)
    const text = `Water <task-ref id="${idOf(9)}"/>.`
    await mount(createElement(Words, { key: 'row', name: 'words-row', text }))
    // The same text again: the body runs, the memo does not, so nothing is read this time.
    await mount(createElement(Words, { key: 'row', name: 'words-row', text }))
    list = renamed(list, 9, 'Bed 9, new')
    const first = await change(() => labels.syncTasks(list))
    expect(shown('words-row')).toBe('Water Bed 9, new.')
    expect(first.drew).toEqual(['words-row'])
    // And after that change, which started its reads over: the next one too.
    list = renamed(list, 9, 'Bed 9, newer')
    const next = await change(() => labels.syncTasks(list))
    expect(shown('words-row')).toBe('Water Bed 9, newer.')
    expect(next.drew).toEqual(['words-row'])
  })

  it('a change that lands before React has subscribed the row: the row draws it', async () => {
    let list = tasks()
    labels.syncTasks(list)
    // A layout effect runs before the row's subscription (a passive effect): the store moves in between.
    function RenamesAsItMounts() {
      useLayoutEffect(() => { list = renamed(list, 6, 'Bed 6, renamed early'); labels.syncTasks(list) }, [])
      return null
    }
    await mount(
      createElement(Words, { key: 'row', name: 'words-row', text: `Water <task-ref id="${idOf(6)}"/>.` }),
      createElement(Pill, { key: 'pill', name: 'pill-row', id: idOf(6) }),
      createElement(RenamesAsItMounts, { key: 'renames' }),
    )
    expect(shown('words-row')).toBe('Water Bed 6, renamed early.')
    expect(shown('pill-row')).toBe('Bed 6, renamed early')
  })

  it('a row that reads nothing is told of nothing, and one that mounts later reads for itself', async () => {
    let list = tasks()
    labels.syncTasks(list)
    await mount(createElement(Words, { key: 'plain', name: 'words-plain', text: 'No task is named here.' }))
    await mount(
      createElement(Words, { key: 'plain', name: 'words-plain', text: 'No task is named here.' }),
      createElement(Words, { key: 'late', name: 'words-late', text: `Water <task-ref id="${idOf(4)}"/>.` }),
    )
    list = renamed(list, 4, 'Bed 4, new')
    const read = await change(() => labels.syncTasks(list))
    expect(read.drew).toEqual(['words-late'])
    expect(read.told).toBe(1)
  })
})

const webSrc = join(__dirname, '../../web/src')
const sources = (): string[] => {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.tsx?$/.test(name)) out.push(p)
    }
  }
  walk(webSrc)
  return out.sort()
}

/** The arguments of the call whose `(` is at `open`, split at the top level. */
function argsAt(src: string, open: number): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let start = open + 1
  for (let i = open; i < src.length; i++) {
    const c = src[i]!
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === '\'' || c === '"' || c === '`') { quote = c; continue }
    if (c === '(' || c === '[' || c === '{') { depth++; continue }
    if (c === ')' || c === ']' || c === '}') {
      depth--
      if (depth === 0) { out.push(src.slice(start, i).trim()); return out }
      continue
    }
    if (c === ',' && depth === 1) { out.push(src.slice(start, i).trim()); start = i + 1 }
  }
  return out
}

/** The words a store's counter goes by. */
const WORDS = /(?:version|generation|revision|epoch|tick|seq|stamp|nonce|count)(?:now)?$/i

/**
 * Every useSyncExternalStore call under web/src whose snapshot is a bare variable or getter
 * named like a counter (`() => version`, `getRevision`, `store.getEpoch`), as `file: snapshot`.
 */
function counterSnapshots(): string[] {
  const out: string[] = []
  for (const file of sources()) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/(?<![\w$])(?:React\.)?useSyncExternalStore\s*(?:<[^>()]*>)?\s*\(/g)) {
      const snapshot = (argsAt(src, m.index! + m[0].length - 1)[1] ?? '').replace(/\s+/g, ' ')
      const read = snapshot.replace(/^\(\)\s*=>\s*/, '')
      if (/^[\w$.]+$/.test(read) && WORDS.test(read)) out.push(`${relative(webSrc, file)}: ${snapshot}`)
    }
  }
  return out.sort()
}

/**
 * The hooks whose snapshot is a store's counter, as they stood on 2026-12-21, each with what its
 * store holds and who reads it. `same`: a table keyed by something (a session, a card, a group)
 * behind one counter, read by many parts at once, so one entry's change draws the readers of the
 * others: to fix, then to take off this list. The rest draw nothing they should not.
 */
const COUNTER_SNAPSHOTS: Record<string, { same: boolean; why: string }> = {
  'apps/mail/MailAccountFolders.tsx: unreadOnlyVersion': { same: false, why: 'the unread-only choice of each folder, changed by a click; read once per mail account' },
  'apps/mail/mail-bulk-read.ts: () => version': { same: true, why: 'the bulk jobs by group: a progress push for one group draws every group line of the mail list (useBulkSlot)' },
  'apps/mail/mail-grouped-pref.ts: groupedPrefVersion': { same: false, why: 'one switch for the whole mail app' },
  'apps/mail/mail-groups-store.ts: () => viewVersion': { same: false, why: 'the grouped views by mailbox; only the open mailbox has readers, and its group lines read their own page' },
  'components/org/OrgNodeDetail.tsx: seenVersion': { same: false, why: 'what was read of each node, in one place: the one open node detail' },
  'components/org/thread-focus.ts: () => tick': { same: true, why: 'the thread asked for by node: one click on a thread line draws the thread views of every open panel (useThreadFocusTick)' },
  'components/sessions/ModelPicker.tsx: getEngineModelCacheGeneration': { same: false, why: 'moves only when the whole model cache is emptied (the engines\' config changed): every open picker reads again' },
  'components/sessions/prompt-keys.ts: () => version': { same: true, why: 'the prompt cards that take keys: a card arriving or leaving, the pointer or the focus moving to another one, draws every card on the page (usePromptKeyTarget, usePromptKeys, usePromptKeysState)' },
  'components/sessions/session-threads-model.ts: () => askTick': { same: true, why: 'the Threads view asked for by task: one ask draws every open session panel (useThreadsViewAskTick)' },
  'hooks/useEntityLabels.ts: reader.version': { same: false, why: 'one reader\'s own number: it moves for the names that reader read, never for the store as a whole (the group above)' },
  'hooks/useSessionPanelMode.ts: () => liveAutoCount': { same: false, why: 'one number for the page, and the snapshot is the number itself' },
  'hooks/useSessionPanelMode.ts: () => liveCount': { same: false, why: 'one number for the page, and the snapshot is the number itself' },
  'hooks/useSessionStatus.ts: sessionStatusStore.getEpoch': { same: true, why: 'every session\'s status: the pages that sum over all sessions need each change, and the phone\'s parent row pill (ParentNeedYouPill, one per row) draws for every session\'s' },
  'stores/op-call-store.ts: () => version': { same: true, why: 'the recorded calls by Bash row: one lookup\'s answer draws every outbound card of every open chat (useOpCallRecords)' },
  'stores/permission-request-store.ts: versionNow': { same: false, why: 'the permission requests, summed by one reader (the bell\'s count); a card reads its own request' },
  'stores/recap-tip-store.ts: recapTipStore.getRevision': { same: true, why: 'the recap by session: one session\'s recap push runs the body of every open session panel (useRecapTip)' },
  'stream/step-translate.ts: () => version': { same: true, why: 'the translated progress lines: one answer runs the message memos of every open chat (useStepTranslations)' },
}

/** What reads the label store on the render path: its lookups, the facts kept beside it, and the renders that go through them. */
const READS = [
  'lookupTaskLabel', 'lookupSessionTitle', 'sessionRecordTitle', 'resolveTaskToken', 'lookupTaskByRef', 'isTaskTokenMissing',
  'threadFound', 'threadIdMissing', 'threadLinksOn', 'sourceDisplayName', 'openerFromStore',
  'renderMarkdownWithRefs', 'renderUserMessage', 'renderToolResultWithRefs', 'extractMarkdownFields', 'injectJsonIdLinks',
  'linkTaskMentions', 'entityRefsToHtml', 'absorbWrittenTaskTitles', 'stripEntityRefsToText',
]
const calls = (names: readonly string[]) => new RegExp(`(?<![\\w.$])(?:${names.join('|')})\\(`)
const isComment = (line: string) => /^\s*(?:\/\/|\*|\/\*)/.test(line)

/** A file's top-level functions and consts, each from its first line to the line before the next one. */
function topLevel(lines: string[]): Array<{ name: string; from: number; to: number }> {
  const out: Array<{ name: string; from: number; to: number }> = []
  lines.forEach((line, i) => {
    const m = /^(?:export )?(?:default )?(?:async )?function\*? (\w+)|^(?:export )?const (\w+)\b[^=]*= /.exec(line)
    if (!m) return
    if (out.length) out[out.length - 1]!.to = i - 1
    out.push({ name: (m[1] ?? m[2])!, from: i, to: lines.length - 1 })
  })
  return out
}

/** The label hooks: the two of hooks/useEntityLabels.ts that start a reader, and every `use...` function that calls one. */
function labelHooks(files: ReadonlyArray<{ name: string; src: string }>): string[] {
  const hooks = new Set(['useEntityLabelsVersion', 'useRenderedMarkdown'])
  for (let grew = true; grew;) {
    grew = false
    const hook = calls([...hooks])
    for (const { src } of files) {
      const lines = src.split('\n')
      for (const fn of topLevel(lines)) {
        if (!fn.name.startsWith('use') || hooks.has(fn.name)) continue
        if (lines.slice(fn.from + 1, fn.to + 1).some((line) => !isComment(line) && hook.test(line))) { hooks.add(fn.name); grew = true }
      }
    }
  }
  return [...hooks].sort()
}

/**
 * Where a component's reads would be noted for another reader than its own:
 *  - a read above the first label hook of its function (the reader then is whoever drew last);
 *  - a label hook between `const n = useEntityLabelsVersion()` and the last line that names `n`
 *    (the memo that takes `n` would read for that other hook, and `n` would never move for it).
 */
function misplacedReads(name: string, src: string, hooks: readonly string[]): string[] {
  const out: string[] = []
  const lines = src.split('\n')
  const hook = calls(hooks)
  const read = calls(READS)
  for (const fn of topLevel(lines)) {
    const at = [] as number[]
    for (let i = fn.from; i <= fn.to; i++) if (!isComment(lines[i]!) && hook.test(lines[i]!)) at.push(i)
    if (at.length === 0) continue
    for (let i = fn.from + 1; i < at[0]!; i++) {
      if (!isComment(lines[i]!) && read.test(lines[i]!)) out.push(`${name}:${i + 1} reads above the hook of ${fn.name} (line ${at[0]! + 1})`)
    }
    for (const h of at) {
      const number = /const (\w+) = useEntityLabelsVersion\(\)/.exec(lines[h]!)?.[1]
      if (!number) continue
      let last = h
      for (let i = h + 1; i <= fn.to; i++) if (new RegExp(`\\b${number}\\b`).test(lines[i]!)) last = i
      for (let i = h + 1; i <= last; i++) {
        if (!isComment(lines[i]!) && hook.test(lines[i]!)) out.push(`${name}:${i + 1} starts another reader between ${fn.name}'s hook (line ${h + 1}) and the last use of its number (line ${last + 1})`)
      }
    }
  }
  return out
}

describe('no reader takes one counter for a whole store', () => {
  it('nothing under web/src reads the label store\'s count or subscribes to all of it', () => {
    const readers = sources()
      .filter((f) => relative(webSrc, f) !== 'stores/entity-label-store.ts')
      .filter((f) => /\b(?:subscribeEntityLabels|getEntityLabelsVersion)\b/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(webSrc, f))
    // Either one makes its reader draw for every name on the page: read useEntityLabelsVersion or useTaskLabel.
    expect(readers).toEqual([])
  })

  it('the label store says what changed: everything at once only from a test\'s reset', () => {
    const store = readFileSync(join(webSrc, 'stores/entity-label-store.ts'), 'utf8')
    expect(store.match(/\bemit\(null\)/g) ?? [], 'emit(null) in the store').toHaveLength(1)
    expect(store).toMatch(/export function resetEntityLabelsForTesting\(\)[\s\S]*?emit\(null\);\n\}/)
    const tellAll = sources().flatMap((f) => (readFileSync(f, 'utf8').match(/\bnoteLinkFactsChanged\(\s*\)/g) ?? []).map(() => relative(webSrc, f)))
    expect(tellAll, 'noteLinkFactsChanged() with no keys').toEqual(['utils/thread-link-facts.ts'])
    expect(readFileSync(join(webSrc, 'utils/thread-link-facts.ts'), 'utf8')).toMatch(/export function resetThreadLinkFactsForTesting\(\)[\s\S]*?noteLinkFactsChanged\(\);\n\}/)
  })

  it('a component reads after its hook, and a memo that takes a hook\'s number runs before another label hook', () => {
    // The files that hold the store's own reads and the hook itself are not components.
    const own = new Set(['stores/entity-label-store.ts', 'hooks/useEntityLabels.ts', 'utils/markdown.ts', 'utils/id-links.ts', 'utils/thread-link-facts.ts', 'utils/entity-ref-tags.ts'])
    const files = sources().map((f) => ({ name: relative(webSrc, f), src: readFileSync(f, 'utf8') })).filter((f) => !own.has(f.name))
    const hooks = labelHooks(files)
    // The scan reads something: the hooks that wrap the label hook are found.
    expect(hooks).toEqual(expect.arrayContaining(['useEntityLabelsVersion', 'useOpenerFrom', 'useRefTargets', 'useResolvedRows', 'useToTaskIds']))
    expect(files.flatMap((f) => misplacedReads(f.name, f.src, hooks)), 'a read is noted for the label hook called last: call the component\'s own hook first, and let the memo that takes its number run before any other label hook').toEqual([])

    // And it sees each of the two, in a component written wrong.
    const above = 'function Row({ id }) {\n  const title = lookupTaskLabel(id)?.title;\n  useEntityLabelsVersion();\n  return title;\n}\n'
    expect(misplacedReads('Row.tsx', above, hooks)).toEqual(['Row.tsx:2 reads above the hook of Row (line 3)'])
    const between = 'function Card({ t }) {\n  const labels = useEntityLabelsVersion();\n  const from = useOpenerFrom(t.opener);\n  const html = useMemo(() => renderMarkdownWithRefs(t.text), [t.text, labels]);\n  return html + from;\n}\n'
    expect(misplacedReads('Card.tsx', between, hooks)).toEqual(['Card.tsx:3 starts another reader between Card\'s hook (line 2) and the last use of its number (line 4)'])
    const right = 'function Card({ t }) {\n  const labels = useEntityLabelsVersion();\n  const html = useMemo(() => renderMarkdownWithRefs(t.text), [t.text, labels]);\n  const from = useOpenerFrom(t.opener);\n  return html + from;\n}\n'
    expect(misplacedReads('Card.tsx', right, hooks)).toEqual([])
  })

  it('every hook whose snapshot is a store\'s counter is listed, and the list only shrinks', () => {
    const found = counterSnapshots()
    // The scan reads something: the hooks listed are there.
    expect(found.length).toBeGreaterThan(0)
    const counts = new Map<string, number>()
    for (const key of found) counts.set(key, (counts.get(key) ?? 0) + 1)
    const fresh = [...counts.keys()].filter((key) => !(key in COUNTER_SNAPSHOTS))
    expect(fresh, 'a hook that takes a store\'s counter as its snapshot draws for every entry of that store: give it the entry it shows as its snapshot (as useStoreTask, useSessionStatus do), or say in COUNTER_SNAPSHOTS why its store is one thing').toEqual([])
    const gone = Object.keys(COUNTER_SNAPSHOTS).filter((key) => !counts.has(key))
    expect(gone, 'listed and no longer in the source: take it off COUNTER_SNAPSHOTS').toEqual([])
    // How many hooks read each, so a second reader of a listed counter is a new member too.
    expect(Object.fromEntries([...counts].filter(([, n]) => n > 1))).toEqual({ 'components/sessions/prompt-keys.ts: () => version': 4 })
    console.log(`ENTITY-LABEL-READERS counter snapshots: ${found.length} hooks, ${Object.values(COUNTER_SNAPSHOTS).filter((v) => v.same).length} stores still to fix`)
  })
})
