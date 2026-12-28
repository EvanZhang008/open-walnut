/**
 * A note written while the server was down, and a [[link]] to its title pressed right after the start.
 *
 * The index has rows then, so nothing is built; the start's scan for changed files finds the note half a
 * minute later. Until it ended the list called itself whole without the note, the link was "no such note",
 * and a press opened an empty page whose first words made a second note of the name. And no open page was
 * told when the scan had ended.
 *
 * A page open all along was wrong for longer: the whole list it held from before the stop said "no such
 * note" until its socket was up again, a while after the server.
 *
 * The server's own routes, index and scan, and the page's own list store and link hook, over HTTP.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-notes-link-downtime'))
const net = vi.hoisted(() => ({ base: '', asked: [] as string[], events: new Map<string, Array<(data: unknown) => void>>(), socket: 'connected', heard: new Set<(state: string) => void>() }))
vi.mock('../../web/src/api/client', async (orig) => ({
  ...(await orig<object>()),
  apiGet: async (url: string, params?: Record<string, string>) => {
    const full = params ? `${url}?${new URLSearchParams(params)}` : url
    net.asked.push(full)
    return (await fetch(net.base + full)).json()
  },
}))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))
vi.mock('../../web/src/hooks/useModalOverlay', () => ({ useModalOverlay: () => {} }))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/node_modules/react-dom/index.js', async (orig) => ({ ...(await orig<object>()), createPortal: (el: unknown) => el }))
vi.mock('../../web/src/api/ws', () => ({
  wsClient: {
    get state() { return net.socket }, subscribeAll: () => () => {}, offEvent: () => {},
    onConnectionChange: (cb: (state: string) => void) => { net.heard.add(cb) }, offConnectionChange: (cb: (state: string) => void) => { net.heard.delete(cb) },
    onEvent: (name: string, cb: (data: unknown) => void) => { net.events.set(name, [...(net.events.get(name) ?? []), cb]) },
  },
}))

import { NOTES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { bus } from '../../src/core/event-bus.js'
import { DRIFT_SCAN_DELAY_MS, rebuildIndex, resetNotesIndexer, scanForDrift } from '../../src/core/notes-indexer.js'
import { notesV2Router, settleIndexBootstrap } from '../../src/web/routes/notes-v2.js'

const write = async (rel: string, text: string) => {
  await fs.mkdir(path.dirname(path.join(NOTES_DIR, rel)), { recursive: true })
  await fs.writeFile(path.join(NOTES_DIR, rel), text)
}
const list = async (query = '') => (await fetch(`${net.base}/api/notes-v2/list${query}`)).json() as Promise<{ notes: Array<{ title: string }>; unfinished?: string }>
const titles = (l: { notes: Array<{ title: string }> }) => l.notes.map((n) => n.title).sort()

const socket = (state: string) => { net.socket = state; for (const cb of [...net.heard]) cb(state) }

let server: Server
let root: ReturnType<typeof createRoot> | null = null
const told: string[] = []

beforeEach(async () => {
  vi.stubEnv('WALNUT_DISABLE_SEARCH', '1')
  await settleIndexBootstrap()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await write('garden.md', '---\nid: n_garden\ntitle: Garden\n---\nSee [[Rose garden]].\n')
  resetNotesIndexer()
  await rebuildIndex()
  // The server stops, and a note comes by another way (Obsidian, a pull, an agent).
  await settleIndexBootstrap()
  await write('plants/rg-1.md', '---\nid: n_rose\ntitle: Rose garden\n---\nBy the wall.\n')
  // It starts again: the index is opened by the first request.
  server = await new Promise<Server>((resolve) => { const s = express().use('/api/notes-v2', notesV2Router).listen(0, '127.0.0.1', () => resolve(s)) })
  Object.assign(net, { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked: [] })
  told.length = 0
  bus.subscribe('web-ui', (event) => { told.push(event.name); for (const cb of net.events.get(event.name) ?? []) cb(event.data) })
})
afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null
  bus.unsubscribe('web-ui')
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
  await settleIndexBootstrap()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

/**
 * The page: the list it keeps, and a name followed by it, as the editor does both. `More` is drawn
 * beside it, with the list and that follow.
 */
async function openPage(More: ((p: { list: any; follow: (name: string) => void; ask: () => void; opened: unknown[][] }) => unknown) | null = null) {
  const dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.HTMLElement = dom.HTMLElement; g.Element = dom.Element; g.Node = dom.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(dom.window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), setTimeout, clearTimeout, innerWidth: 1000 })
  Object.assign(dom.Element.prototype, { scrollIntoView: () => {} })
  g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  Object.defineProperty(dom.document, 'visibilityState', { value: 'visible', configurable: true })
  const { notesListCorpus, useNotesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
  const { useFollowWikiLink } = await import('../../web/src/components/notes/wiki-link/useFollowWikiLink')
  socket('connected')
  notesListCorpus.reset() // a page of its own: the store lives as long as this file's modules
  const opened: unknown[][] = []
  let press!: (target: string) => void
  const Page = () => {
    const list = useNotesListCorpus(true)
    const ask = () => notesListCorpus.renew({ scanned: true })
    press = useFollowWikiLink({ list, navigate: (...a) => opened.push(a), onAmbiguous: () => {}, onUnknown: ask })
    return More ? createElement(More as never, { list, follow: press, ask, opened } as never) : null
  }
  root = createRoot(dom.document.getElementById('host') as unknown as HTMLElement)
  await act(async () => { root!.render(createElement(Page)) })
  await vi.waitFor(() => expect(notesListCorpus.get()?.notes.map((n) => n.title)).toContain('Garden'))
  await act(async () => {}) // the list is drawn
  const host = dom.document.getElementById('host') as unknown as HTMLElement
  return { dom, host, opened, press: (target: string) => act(async () => { press(target) }) }
}

it('opens the note that was there all along, at once, and makes no second one', async () => {
  const page = await openPage()
  await page.press('Rose garden')
  await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).not.toEqual([]) })
  expect(page.opened).toEqual([['plants/rg-1.md']])
  expect(net.asked.slice(0, 2), 'only the press has the server scan now').toEqual(['/api/notes-v2/list', '/api/notes-v2/list?scanned=1'])
})

it('says that the list is unfinished until the first scan has ended, and tells the pages then; later scans tell of a change', async () => {
  const before = await list()
  expect(before).toMatchObject({ unfinished: 'scanning' })
  expect(titles(before), 'the index\'s rows, with their titles').toEqual(['Garden'])
  expect((await list()).unfinished, 'an ordinary read starts no scan').toBe('scanning')
  expect(told).toEqual([])

  const [now, same] = await Promise.all([list('?scanned=1'), list('?scanned=1')])
  for (const l of [now, same]) { expect(l).not.toHaveProperty('unfinished'); expect(titles(l)).toEqual(['Garden', 'Rose garden']) }
  expect(told.filter((name) => name === 'notes:index-ready'), 'one scan').toHaveLength(1)

  told.length = 0
  await scanForDrift()
  expect(told, 'nothing changed').toEqual([])
  await fs.rm(path.join(NOTES_DIR, 'plants/rg-1.md'))
  await scanForDrift()
  expect(told).toEqual(['notes:index-ready'])
  expect(titles(await list('?scanned=1'))).toEqual(['Garden'])
})

it('the scan by the clock runs after one asked for too: it finds what came between that one and the notes watcher', async () => {
  const real = globalThis.setTimeout
  const due: Array<() => void> = []
  vi.stubGlobal('setTimeout', (cb: () => void, ms?: number, ...rest: unknown[]) => (ms === DRIFT_SCAN_DELAY_MS ? (due.push(cb), real(() => {}, 0)) : real(cb, ms, ...rest)))
  try {
    expect(titles(await list('?scanned=1'))).toEqual(['Garden', 'Rose garden'])
  } finally { vi.unstubAllGlobals() }
  expect(due).toHaveLength(1)
  await write('plants/hb-1.md', '---\nid: n_herb\ntitle: Herb bed\n---\nBy the door.\n')
  expect(titles(await list('?scanned=1')), 'nobody saw it come').not.toContain('Herb bed')
  told.length = 0
  due[0]!()
  await vi.waitFor(() => expect(told).toContain('notes:index-ready'))
  expect(titles(await list())).toEqual(['Garden', 'Herb bed', 'Rose garden'])
})

it('links are drawn by the list as it is until the first scan has ended: only the note that came changes its look, and a press asks first all the same', async () => {
  const { drawnAsMissing } = await import('../../web/src/components/notes/wiki-link/resolve-wiki-link')
  const { notesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
  const page = await openPage()
  const looks = () => ['Garden', 'Rose garden', 'Nobody'].map((name) => drawnAsMissing(name, notesListCorpus.get()!))
  expect(notesListCorpus.get()).toMatchObject({ unfinished: 'scanning' })
  expect(looks()).toEqual([false, true, true])
  await page.press('Rose garden') // drawn as leading nowhere
  await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).not.toEqual([]) })
  expect(page.opened).toEqual([['plants/rg-1.md']])
  expect(net.asked).toContain('/api/notes-v2/list?scanned=1')
  expect(notesListCorpus.get()).toMatchObject({ unfinished: null })
  expect(looks()).toEqual([false, false, true])
  const { notes } = notesListCorpus.get()!
  for (const unfinished of ['indexing', 'index_failed'] as const) expect(drawnAsMissing('Nobody', { notes, unfinished }), 'a list with no titles').toBeNull()
})

it('the first scan tells the pages though nothing changed: a link to no note is known to be one from then on', async () => {
  await fs.rm(path.join(NOTES_DIR, 'plants/rg-1.md'))
  const page = await openPage()
  await page.press('Rose garden')
  await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).not.toEqual([]) })
  expect(page.opened).toEqual([['Rose garden.md', { mayCreate: true }]])
  expect(told).toContain('notes:index-ready')
})

/** React's own handlers of an element. */
const handlers = (el: Element) => (el as unknown as Record<string, any>)[Object.keys(el).find((k) => k.startsWith('__reactProps$'))!]
const plainKey = (key: string) => ({ key, preventDefault: () => {}, stopPropagation: () => {}, nativeEvent: {} })
type Page = Awaited<ReturnType<typeof openPage>>

/**
 * Each place that offers to make a note named by the words: it types them and takes the offer.
 * `meanwhile` happens once the page is open.
 */
const OFFERS: Record<string, (name: string, meanwhile?: () => Promise<void>) => Promise<Page>> = {
  'the [[ list': async (name, meanwhile) => {
    const { WikiLinkAutocomplete } = await import('../../web/src/components/notes/wiki-link/WikiLinkAutocomplete')
    const EDITOR = { view: { coordsAtPos: () => ({ left: 0, top: 300, bottom: 310 }) } }
    const page = await openPage(({ list, follow, opened }) => createElement(WikiLinkAutocomplete as never, {
      editor: EDITOR, state: { phase: 'searching', range: { from: 1, to: 2 }, query: name }, list,
      onClose: () => {}, onSelect: (n: { path: string }) => opened.push([n.path]), onCreateNew: follow,
    } as never))
    await meanwhile?.()
    expect(page.host.textContent).toContain(`Create "${name}"`)
    await act(async () => { handlers(page.host.querySelector('.notes-wikilink-create')!).onClick({}) })
    return page
  },
  'Ctrl+K': async (name, meanwhile) => {
    const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
    const page = await openPage(({ opened }) => createElement(CommandPalette as never, {
      onNavigate: (p: string) => opened.push([p]), onCreate: (title: string) => opened.push([`${title}.md`, { mayCreate: true }]),
    } as never))
    await meanwhile?.()
    await act(async () => { page.dom.window.dispatchEvent(Object.assign(new page.dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
    const input = page.host.querySelector('input')!
    await act(async () => { input.value = name; handlers(input).onChange({ target: input, currentTarget: input, nativeEvent: {} }) })
    await vi.waitFor(async () => { await act(async () => {}); expect(page.host.textContent).toContain(`Create note ${name}`) })
    await act(async () => { handlers(page.host.querySelector('.notes-cmdk-create')!).onMouseDown({ preventDefault: () => {} }) })
    return page
  },
}

for (const [place, choose] of Object.entries(OFFERS)) {
  it(`${place} offers a new note right after the start: a name that a note has opens that note, another is made`, async () => {
    const found = await choose('Rose garden')
    await vi.waitFor(async () => { await act(async () => {}); expect(found.opened).not.toEqual([]) })
    expect(found.opened).toEqual([['plants/rg-1.md']])
    expect(net.asked).toContain('/api/notes-v2/list?scanned=1')
  })

  it(`${place} makes the note when no note has the name`, async () => {
    const made = await choose('A new idea')
    await vi.waitFor(async () => { await act(async () => {}); expect(made.opened).not.toEqual([]) })
    expect(made.opened).toEqual([['A new idea.md', { mayCreate: true }]])
    expect(net.asked, 'the server looked first').toContain('/api/notes-v2/list?scanned=1')
  })
}

/** The slash menu's Link to note, with `name` typed and the new note taken; returns what it wrote. */
async function linkNew(name: string, meanwhile?: () => Promise<void>): Promise<{ page: Page; written: string[] }> {
  const { SlashCommandPortal } = await import('../../web/src/components/notes/slash-commands/SlashCommandPortal')
  const written: string[] = []
  const chain: any = new Proxy({}, { get: (_, k) => (k === 'insertContent' ? (text: string) => { written.push(text); return chain } : () => chain) })
  const EDITOR = { view: { coordsAtPos: () => ({ left: 0, top: 300, bottom: 310 }), dom: { addEventListener: () => {}, removeEventListener: () => {} } }, state: { selection: { empty: true, $from: { pos: 6, parentOffset: 5, start: () => 1, parent: { textBetween: () => '/link' } } } }, chain: () => chain, commands: { focus: () => {} } }
  const STATE = { phase: 'commands', range: { from: 1, to: 2 }, query: 'note' }
  const page = await openPage(({ list, ask }) => createElement(SlashCommandPortal as never, { editor: EDITOR, state: STATE, wikiLinkNotes: list, onWikiLinkUnknown: ask, onClose: () => {} } as never))
  await meanwhile?.()
  const command = [...page.host.querySelectorAll('.notes-slash-item')].find((row) => /link/i.test(row.textContent ?? ''))!
  await act(async () => { handlers(command).onMouseDown({ preventDefault: () => {} }) })
  const input = page.host.querySelector('.notes-task-search-input') as unknown as HTMLInputElement
  await act(async () => { input.value = name; handlers(input).onChange({ target: input, currentTarget: input, nativeEvent: {} }) })
  expect(page.host.textContent).toContain(`Link new note "${name}"`)
  await act(async () => { handlers(page.host.querySelector('.notes-task-search')!).onKeyDown(plainKey('Enter')) })
  return { page, written }
}

it('the slash menu, Link to note, writes the link right after the start, and the list then has the note it leads to', async () => {
  const { page, written } = await linkNew('Rose garden')
  expect(written).toEqual(['[[Rose garden]] '])
  const { notesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
  await vi.waitFor(() => expect(notesListCorpus.get()).toMatchObject({ unfinished: null, notes: [{ title: 'Garden' }, { title: 'Rose garden' }] }))
  expect(page.opened, 'nothing opened or made').toEqual([])
})

describe('a page that was open over the restart, and is not connected again yet', () => {
  /** The server is up again, and `title` came while it was down; the page's socket is still gone. */
  const restarted = (title: string, rel: string) => async () => {
    const { notesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
    expect(notesListCorpus.get(), 'the page holds a whole list').toMatchObject({ unfinished: null })
    await act(async () => { socket('disconnected') })
    await settleIndexBootstrap()
    await write(rel, `---\nid: n_${path.basename(rel, '.md')}\ntitle: ${title}\n---\nIt came meanwhile.\n`)
    resetNotesIndexer()
    expect(titles(await list()), 'the server has yet to find it').not.toContain(title)
    net.asked.length = 0
  }
  beforeEach(async () => { expect((await list('?scanned=1')).unfinished).toBeUndefined() })

  const PLACES: Record<string, (name: string, meanwhile: () => Promise<void>) => Promise<Page>> = {
    ...OFFERS,
    'a pressed link': async (name, meanwhile) => {
      const page = await openPage()
      await meanwhile()
      await page.press(name)
      return page
    },
  }
  for (const [place, choose] of Object.entries(PLACES)) {
    it(`${place} opens the note that came meanwhile, and makes a note for a name nobody has`, async () => {
      const page = await choose('Herb bed', restarted('Herb bed', 'plants/hb-1.md'))
      await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).not.toEqual([]) })
      expect(page.opened).toEqual([['plants/hb-1.md']])
      expect(net.asked).toContain('/api/notes-v2/list?scanned=1')

      page.opened.length = 0
      await page.press('A new idea')
      await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).not.toEqual([]) })
      expect(page.opened).toEqual([['A new idea.md', { mayCreate: true }]])
    })
  }

  it('the slash menu, Link to note, writes the link, and the list then has the note that came meanwhile', async () => {
    const { page, written } = await linkNew('Herb bed', restarted('Herb bed', 'plants/hb-1.md'))
    expect(written).toEqual(['[[Herb bed]] '])
    const { notesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
    await vi.waitFor(() => expect(titles(notesListCorpus.get()!)).toContain('Herb bed'))
    expect(page.opened, 'nothing opened or made').toEqual([])
  })

  it('asks again for each press while it is gone: the answer to the last one is an old one too', async () => {
    const page = await openPage()
    await restarted('Herb bed', 'plants/hb-1.md')()
    await page.press('Herb bed')
    await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).toEqual([['plants/hb-1.md']]) })
    await restarted('Pond plants', 'plants/pp-1.md')()
    await page.press('Pond plants')
    await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).toHaveLength(2) })
    expect(page.opened[1]).toEqual(['plants/pp-1.md'])
  })

  it('with no server to ask, a link opens nothing, and its note once the page is connected again', async () => {
    const page = await openPage()
    await restarted('Herb bed', 'plants/hb-1.md')()
    const { base } = net
    net.base = 'http://127.0.0.1:1'
    await page.press('Herb bed')
    await vi.waitFor(async () => { await act(async () => {}); expect(net.asked).not.toEqual([]) })
    expect(page.opened).toEqual([])
    net.base = base
    await act(async () => { socket('connected') })
    await vi.waitFor(async () => { await act(async () => {}); expect(page.opened).not.toEqual([]) })
    expect(page.opened).toEqual([['plants/hb-1.md']])
  })
})
