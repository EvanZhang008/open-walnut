/**
 * A note written while the server was down, and a [[link]] to its title in a page that was open all along.
 *
 * The server's index has rows at its start, so nothing is built, and its scan for changed files runs half
 * a minute later. A link pressed before that opened an empty page for a second note of the same name, and
 * a new note picked by that name (the [[ list, Ctrl+K, the slash menu) must not make one either. Nor may
 * a press before the page is connected again, by the list it held from before the stop.
 *
 * Its own servers (plugin-restart-server.ts): the api process is stopped and started again under the page.
 * Their scan by the clock is put off, so on a slow machine too it has not run when the page is used.
 */
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { reservePort } from './fixture-port'

let home = ''
let apiPort = 0
let vitePort = 0
const running = new Map<'api' | 'vite', ChildProcessWithoutNullStreams>()

/** Starts one of the two servers, and returns once it says that it serves. */
async function start(role: 'api' | 'vite'): Promise<void> {
  const child = spawn(bunRuntime(), ['tests/e2e/browser/plugin-restart-server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PW_RESTART_ROLE: role, PW_RESTART_HOME: home, PW_RESTART_API_PORT: String(apiPort), PW_RESTART_VITE_PORT: String(vitePort), PW_SLOW_BOOT_MS: '0', PW_RESTART_DRIFT_SCAN_MS: '3600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  running.set(role, child)
  const marker = `RESTART_${role.toUpperCase()}_READY`
  await new Promise<void>((resolve, reject) => {
    let seen = ''
    let ready = false
    const read = (chunk: Buffer) => {
      if (ready) return
      seen += String(chunk)
      if (seen.includes(marker)) { ready = true; seen = ''; resolve() }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', (code) => reject(new Error(`${marker}: the server ended (${code})\n${seen.slice(-4_000)}`)))
  })
}

async function stop(role: 'api' | 'vite'): Promise<void> {
  const child = running.get(role)
  running.delete(role)
  if (!child || child.exitCode !== null) return
  const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGTERM')
  await ended
}

test.beforeAll(async () => {
  test.setTimeout(300_000)
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-notes-restart-'))
  apiPort = await reservePort()
  vitePort = await reservePort()
  await start('api')
  await start('vite')
})
test.afterAll(async () => {
  await stop('vite')
  await stop('api')
  if (home) await fs.rm(home, { recursive: true, force: true })
})

// One after another: they share the servers.
test.describe.configure({ mode: 'default' })
const api = (p: string) => `http://127.0.0.1:${apiPort}/api/notes-v2${p}`
const editorOf = (page: Page) => page.locator('.notes-editor-pane .notes-editor .tiptap').first()
const pathOf = (page: Page) => new URL(page.url()).searchParams.get('path')
const onDisk = (rel: string) => fs.access(path.join(home, 'notes', rel)).then(() => true, () => false)

/** Page scripts: the page's own socket fails to open while `__noSocket` is set, and `__sockets` counts those that opened. */
function holdSocket() {
  const w = window as unknown as { __noSocket?: boolean; __sockets: number; WebSocket: typeof WebSocket }
  const Real = w.WebSocket
  w.__sockets = 0
  w.WebSocket = class extends Real {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(w.__noSocket ? 'ws://127.0.0.1:1/' : url, protocols)
      this.addEventListener('open', () => { w.__sockets += 1 })
    }
  }
}

/**
 * A page on a note with a link to `title`; then the server goes down, `title` is written at `rel`, and
 * the server is up again under the page, with the note in none of its rows yet. `connected` false (with
 * holdSocket): the page is not connected again.
 */
async function comesWhileDown(page: Page, request: APIRequestContext, title: string, rel: string, { words = `See [[${title}]].`, connected = true } = {}): Promise<void> {
  const titles = async () => ((await (await request.get(api('/list'))).json()).notes as Array<{ title: string }>).map((n) => n.title)
  const from = `From ${title}`
  expect((await request.put(api(`/content/${encodeURIComponent(from)}.md`), { data: { content: `---\ntitle: ${from}\n---\n${words}\n` } })).ok()).toBe(true)
  await expect.poll(titles).toContain(from)
  await page.goto(`http://127.0.0.1:${vitePort}/notes?path=${encodeURIComponent(`${from}.md`)}`)
  await expect(editorOf(page)).toContainText('See', { timeout: 180_000 })
  if (!connected) await page.evaluate(() => { (window as unknown as { __noSocket: boolean }).__noSocket = true })
  await stop('api')
  await fs.mkdir(path.dirname(path.join(home, 'notes', rel)), { recursive: true })
  await fs.writeFile(path.join(home, 'notes', rel), `---\nid: n_${path.basename(rel, '.md').replace('-', '')}\ntitle: ${title}\n---\nThe words of ${title}.\n`)
  const listed = connected && page.waitForResponse((r) => new URL(r.url()).pathname === '/api/notes-v2/list' && r.ok(), { timeout: 120_000 })
  await start('api')
  await listed // the page is connected again, and has asked for the list by itself
  expect(await titles(), 'the server has yet to find the note').not.toContain(title)
}
async function openedTheOne(page: Page, title: string, rel: string): Promise<void> {
  await expect(editorOf(page)).toContainText(`The words of ${title}.`, { timeout: 30_000 })
  expect(pathOf(page)).toBe(rel)
  expect(await onDisk(`${title}.md`), 'a second note').toBe(false)
}

test.beforeEach(() => { test.setTimeout(300_000) })

test('a link pressed right after a restart opens the note that came meanwhile, and makes no second one', async ({ page, request }) => {
  await comesWhileDown(page, request, 'Rose garden', 'plants/rg-1.md')
  await editorOf(page).locator('.notes-wikilink-ref[data-wikilink-target="Rose garden"]').click()
  await openedTheOne(page, 'Rose garden', 'plants/rg-1.md')
})

test('Create in the [[ list right after a restart opens the note that came meanwhile', async ({ page, request }) => {
  await comesWhileDown(page, request, 'Herb bed', 'plants/hb-1.md')
  await editorOf(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' [[Herb bed')
  const list = page.locator('.notes-wikilink-panel')
  await expect(list.locator('.notes-wikilink-create')).toHaveText('Create "Herb bed"')
  await page.keyboard.press('ArrowDown') // the notes that have the words in their name come first
  await expect(list.locator('.notes-wikilink-create')).toHaveAttribute('data-active', 'true')
  await page.keyboard.press('Enter')
  await openedTheOne(page, 'Herb bed', 'plants/hb-1.md')
})

test('Create note in Ctrl+K right after a restart opens the note that came meanwhile, and makes one for a new name', async ({ page, request }) => {
  await comesWhileDown(page, request, 'Pond plants', 'plants/pp-1.md')
  const palette = page.locator('.notes-cmdk')
  const make = async (name: string) => {
    await page.keyboard.press('ControlOrMeta+k')
    await palette.locator('input').fill(name)
    await palette.locator('.notes-cmdk-create').click()
    await expect(palette).toHaveCount(0)
  }
  await make('Pond plants')
  await openedTheOne(page, 'Pond plants', 'plants/pp-1.md')
  await make('Gravel path')
  await expect.poll(() => pathOf(page)).toBe('Gravel path.md')
  expect(await onDisk('Gravel path.md')).toBe(true)
})

test('Link new note in the slash menu right after a restart writes a link that leads to the note that came meanwhile', async ({ page, request }) => {
  await comesWhileDown(page, request, 'Seed list', 'plants/sl-1.md')
  await editorOf(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/note')
  await page.locator('.notes-slash-item').filter({ hasText: /link/i }).first().click()
  const panel = page.locator('.notes-task-search')
  await panel.locator('input').fill('Seed list')
  await panel.locator('.notes-task-search-item').filter({ hasText: 'Link new note "Seed list"' }).click()
  const links = editorOf(page).locator('.notes-wikilink-ref[data-wikilink-target="Seed list"]')
  await expect(links).toHaveCount(2)
  await links.last().click()
  await openedTheOne(page, 'Seed list', 'plants/sl-1.md')
})

const TAKES: Array<[place: string, title: string, rel: string, take: (page: Page, title: string) => Promise<void>]> = [
  ['a pressed link', 'Fern bank', 'plants/fb-1.md', async (page, title) => {
    await editorOf(page).locator(`.notes-wikilink-ref[data-wikilink-target="${title}"]`).click()
  }],
  ['Create in the [[ list', 'Moss wall', 'plants/mw-1.md', async (page, title) => {
    await editorOf(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(` [[${title}`)
    await page.locator('.notes-wikilink-panel .notes-wikilink-create').click()
  }],
  ['Create note in Ctrl+K', 'Plum tree', 'plants/pt-1.md', async (page, title) => {
    await page.keyboard.press('ControlOrMeta+k')
    await page.locator('.notes-cmdk input').fill(title)
    await page.locator('.notes-cmdk-create').click()
  }],
  ['Link new note in the slash menu, then its link', 'Bean row', 'plants/br-1.md', async (page, title) => {
    await editorOf(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/note')
    await page.locator('.notes-slash-item').filter({ hasText: /link/i }).first().click()
    await page.locator('.notes-task-search input').fill(title)
    await page.locator('.notes-task-search-item').filter({ hasText: `Link new note "${title}"` }).click()
    await editorOf(page).locator(`.notes-wikilink-ref[data-wikilink-target="${title}"]`).last().click()
  }],
]
for (const [place, title, rel, take] of TAKES) {
  test(`${place}, before the page is connected again, opens the note that came meanwhile`, async ({ page, request }) => {
    await page.addInitScript(holdSocket)
    await comesWhileDown(page, request, title, rel, { connected: false })
    const sockets = () => page.evaluate(() => (window as unknown as { __sockets: number }).__sockets)
    const before = await sockets()
    await take(page, title)
    await openedTheOne(page, title, rel)
    expect(await sockets(), 'it was not connected').toBe(before)
  })
}

/** The part of a link that is drawn: an alias stands alone, with the brackets and the name hidden. */
const linkIn = (page: Page, title: string) => editorOf(page).locator(`.notes-wikilink-ref[data-wikilink-target="${title}"]:not(.notes-wikilink-syntax)`).first()

/** Holds the answer a pressed link waits for, until the returned function is called. */
async function holdAnswer(page: Page): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route((url) => url.pathname === '/api/notes-v2/list' && url.searchParams.has('scanned'), async (route) => { await held; await route.continue() })
  return release
}

for (const [clicks, title, rel, words] of [
  [2, 'Ivy arch', 'plants/ia-1.md', 'See [[Ivy arch]].'],
  [3, 'Oak bench', 'plants/ob-1.md', 'See [[Oak bench]].'],
  [2, 'Yew hedge', 'plants/yh-1.md', 'See [[Yew hedge|the long green hedge]].'],
] as const) {
  test(`${clicks} clicks on ${words} while its note is looked for open it, as one does`, async ({ page, request }) => {
    await comesWhileDown(page, request, title, rel, { words })
    const release = await holdAnswer(page)
    await linkIn(page, title).click({ clickCount: clicks })
    release()
    await openedTheOne(page, title, rel)
  })
}

test('a double click on Create in the [[ list while the note is looked for opens it, as one does', async ({ page, request }) => {
  await comesWhileDown(page, request, 'Fig wall', 'plants/fw-1.md')
  const release = await holdAnswer(page)
  await editorOf(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' [[Fig wall')
  await page.locator('.notes-wikilink-panel .notes-wikilink-create').dblclick()
  release()
  await openedTheOne(page, 'Fig wall', 'plants/fw-1.md')
})

for (const [clicks, title, rel, words] of [
  [1, 'Rose bed', 'plants/rb-1.md', 'See [[Rose bed]] there.'],
  [2, 'Lily pond', 'plants/lp-1.md', 'See [[Lily pond]] there.'],
  [1, 'Tall grass', 'plants/tg-1.md', 'See [[Tall grass|the meadow]] there.'],
] as const) {
  test(`words typed after ${clicks} click(s) on ${words} stand after the link, and the page stays`, async ({ page, request }) => {
    await comesWhileDown(page, request, title, rel, { words })
    const release = await holdAnswer(page)
    await linkIn(page, title).click({ clickCount: clicks })
    await page.keyboard.type(' and more')
    const answered = page.waitForResponse((r) => r.url().includes('scanned=1'))
    release()
    await answered
    const kept = words.replace(']]', ']] and more')
    await expect.poll(() => fs.readFile(path.join(home, 'notes', `From ${title}.md`), 'utf8'), 'saved').toContain(kept)
    await expect(editorOf(page)).toContainText('and more')
    expect(pathOf(page)).toBe(`From ${title}.md`)
  })
}
