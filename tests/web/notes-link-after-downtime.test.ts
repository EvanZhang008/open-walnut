/**
 * A note written while the server was down, and a [[link]] to its title pressed right after the start.
 *
 * The index has rows then, so nothing is built; the start's scan for changed files finds the note half a
 * minute later. Until it ended the list called itself whole without the note, the link was "no such note",
 * and a press opened an empty page whose first words made a second note of the name. And no open page was
 * told when the scan had ended.
 *
 * The server's own routes, index and scan, and the page's own list store and link hook, over HTTP.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
const net = vi.hoisted(() => ({ base: '', asked: [] as string[], events: new Map<string, Array<(data: unknown) => void>>() }))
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
    state: 'connected', subscribeAll: () => () => {}, offEvent: () => {}, onConnectionChange: () => {}, offConnectionChange: () => {},
    onEvent: (name: string, cb: (data: unknown) => void) => { net.events.set(name, [...(net.events.get(name) ?? []), cb]) },
  },
}))

import { NOTES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { bus } from '../../src/core/event-bus.js'
import { rebuildIndex, resetNotesIndexer, scanForDrift } from '../../src/core/notes-indexer.js'
import { notesV2Router, settleIndexBootstrap } from '../../src/web/routes/notes-v2.js'

const write = async (rel: string, text: string) => {
  await fs.mkdir(path.dirname(path.join(NOTES_DIR, rel)), { recursive: true })
  await fs.writeFile(path.join(NOTES_DIR, rel), text)
}
const list = async (query = '') => (await fetch(`${net.base}/api/notes-v2/list${query}`)).json() as Promise<{ notes: Array<{ title: string }>; unfinished?: string }>
const titles = (l: { notes: Array<{ title: string }> }) => l.notes.map((n) => n.title).sort()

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
  await vi.waitFor(() => expect(notesListCorpus.get()?.notes.map((n) => n.title)).toEqual(['Garden']))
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

/** Each place that offers to make a note named by the words: `choose` types them and takes the offer. */
const OFFERS: Record<string, (name: string) => Promise<Page>> = {
  'the [[ list': async (name) => {
    const { WikiLinkAutocomplete } = await import('../../web/src/components/notes/wiki-link/WikiLinkAutocomplete')
    const EDITOR = { view: { coordsAtPos: () => ({ left: 0, top: 300, bottom: 310 }) } }
    const page = await openPage(({ list, follow, opened }) => createElement(WikiLinkAutocomplete as never, {
      editor: EDITOR, state: { phase: 'searching', range: { from: 1, to: 2 }, query: name }, list,
      onClose: () => {}, onSelect: (n: { path: string }) => opened.push([n.path]), onCreateNew: follow,
    } as never))
    expect(page.host.textContent).toContain(`Create "${name}"`)
    await act(async () => { handlers(page.host.querySelector('.notes-wikilink-create')!).onClick({}) })
    return page
  },
  'Ctrl+K': async (name) => {
    const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
    const page = await openPage(({ opened }) => createElement(CommandPalette as never, {
      onNavigate: (p: string) => opened.push([p]), onCreate: (title: string) => opened.push([`${title}.md`, { mayCreate: true }]),
    } as never))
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

it('the slash menu, Link to note, writes the link right after the start, and the list then has the note it leads to', async () => {
  const { SlashCommandPortal } = await import('../../web/src/components/notes/slash-commands/SlashCommandPortal')
  const written: string[] = []
  const chain: any = new Proxy({}, { get: (_, k) => (k === 'insertContent' ? (text: string) => { written.push(text); return chain } : () => chain) })
  const EDITOR = { view: { coordsAtPos: () => ({ left: 0, top: 300, bottom: 310 }), dom: { addEventListener: () => {}, removeEventListener: () => {} } }, state: { doc: { content: { size: 100 } } }, chain: () => chain, commands: { focus: () => {} } }
  const STATE = { phase: 'commands', range: { from: 1, to: 2 }, query: 'note' }
  const page = await openPage(({ list, ask }) => createElement(SlashCommandPortal as never, { editor: EDITOR, state: STATE, wikiLinkNotes: list, onWikiLinkUnknown: ask, onClose: () => {} } as never))
  const command = [...page.host.querySelectorAll('.notes-slash-item')].find((row) => /link/i.test(row.textContent ?? ''))!
  await act(async () => { handlers(command).onMouseDown({ preventDefault: () => {} }) })
  const input = page.host.querySelector('.notes-task-search-input') as unknown as HTMLInputElement
  await act(async () => { input.value = 'Rose garden'; handlers(input).onChange({ target: input, currentTarget: input, nativeEvent: {} }) })
  expect(page.host.textContent).toContain('Link new note "Rose garden"')
  await act(async () => { handlers(page.host.querySelector('.notes-task-search')!).onKeyDown(plainKey('Enter')) })
  expect(written).toEqual(['[[Rose garden]] '])
  const { notesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
  await vi.waitFor(() => expect(notesListCorpus.get()).toMatchObject({ unfinished: null, notes: [{ title: 'Garden' }, { title: 'Rose garden' }] }))
  expect(page.opened, 'nothing opened or made').toEqual([])
})
