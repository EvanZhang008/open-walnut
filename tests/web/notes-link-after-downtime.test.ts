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
vi.mock('../../web/src/api/ws', () => ({
  wsClient: {
    state: 'connected', offEvent: () => {}, onConnectionChange: () => {}, offConnectionChange: () => {},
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

/** The page: the list it keeps, and a press on a link by it, as the editor does both. */
async function openPage() {
  const dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.HTMLElement = dom.HTMLElement; g.Element = dom.Element; g.Node = dom.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(dom.document, 'visibilityState', { value: 'visible', configurable: true })
  const { notesListCorpus, useNotesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
  const { useFollowWikiLink } = await import('../../web/src/components/notes/wiki-link/useFollowWikiLink')
  notesListCorpus.reset() // a page of its own: the store lives as long as this file's modules
  const opened: unknown[][] = []
  let press!: (target: string) => void
  const Page = () => {
    press = useFollowWikiLink({
      list: useNotesListCorpus(true), navigate: (...a) => opened.push(a), onAmbiguous: () => {},
      onUnknown: () => notesListCorpus.renew({ scanned: true }),
    })
    return null
  }
  root = createRoot(dom.document.getElementById('host') as unknown as HTMLElement)
  await act(async () => { root!.render(createElement(Page)) })
  await vi.waitFor(() => expect(notesListCorpus.get()?.notes.map((n) => n.title)).toEqual(['Garden']))
  await act(async () => {}) // the list is drawn
  return { opened, press: (target: string) => act(async () => { press(target) }) }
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
