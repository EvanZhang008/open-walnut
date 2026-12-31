/**
 * A note written while the server was down, and a [[link]] to its title in a page that was open all along.
 *
 * The server's index has rows at its start, so nothing is built, and its scan for changed files runs half
 * a minute later. A link pressed before that opened an empty page for a second note of the same name, and
 * a new note picked by that name (the [[ list, Ctrl+K, the slash menu) must not make one either. Nor may
 * a press before the page is connected again, by the list it held from before the stop.
 *
 * Its own server (plugin-restart-server.ts), stopped and started again under the page. It serves the page of
 * the run's build (test-spa.ts); with no build (PW_DEV_SPA=1) a Vite beside it does.
 * Its scan by the clock is put off, so on a slow machine too it has not run when the page is used.
 * A restart takes seconds, so each test has one, and its cases are steps.
 */
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { reservePort } from './fixture-port'
import { servedBuildDir } from './test-spa'
import { onShownPage } from './shown-page-helpers'

let home = ''
let apiPort = 0
let vitePort = 0
const built = servedBuildDir() !== null
const running = new Map<'api' | 'vite', ChildProcessWithoutNullStreams>()

/** Starts one of the two servers, and returns once it says that it serves. */
async function start(role: 'api' | 'vite'): Promise<void> {
  const child = spawn(bunRuntime(), ['tests/e2e/browser/plugin-restart-server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PW_RESTART_ROLE: role, PW_RESTART_HOME: home, PW_RESTART_API_PORT: String(apiPort), PW_RESTART_VITE_PORT: String(vitePort), PW_SLOW_BOOT_MS: '0', PW_RESTART_DRIFT_SCAN_MS: '3600000', ...(built ? { PW_RESTART_SERVES_PAGE: '1' } : {}) },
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
  await start('api')
  if (built) return
  vitePort = await reservePort()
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
const noteUrl = (name: string) => `http://127.0.0.1:${built ? apiPort : vitePort}/notes?path=${encodeURIComponent(`${name}.md`)}`
const editorOf = (page: Page) => page.locator('.notes-editor-pane .notes-editor .tiptap').first()
const pathOf = (page: Page) => new URL(page.url()).searchParams.get('path')
const onDisk = (rel: string) => fs.access(path.join(home, 'notes', rel)).then(() => true, () => false)

/** Page scripts: the page's own socket fails to open while `__noSocket` is set, `__sockets` counts those that opened, and `__closed` those of them that ended. */
function holdSocket() {
  const w = window as unknown as { __noSocket?: boolean; __sockets: number; __closed: number; WebSocket: typeof WebSocket }
  const Real = w.WebSocket
  w.__sockets = w.__closed = 0
  w.WebSocket = class extends Real {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(w.__noSocket ? 'ws://127.0.0.1:1/' : url, protocols)
      let opened = false
      this.addEventListener('open', () => { opened = true; w.__sockets += 1 })
      this.addEventListener('close', () => { if (opened) w.__closed += 1 })
    }
  }
}

/** Page scripts: `__draws` counts how often React drew the page. */
function countDraws() {
  const w = window as unknown as { __draws: number; __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }
  w.__draws = 0
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE: () => {}, onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {},
    onCommitFiberRoot: () => { w.__draws += 1 },
  }
}
/** About three seconds of the screen's frames. */
const FRAMES = 180
/** How often the page drew itself over so many frames. */
const drawsInFrames = (page: Page, frames = FRAMES) => page.evaluate((n) => new Promise<number>((resolve) => {
  const w = window as unknown as { __draws: number }
  const before = w.__draws
  const step = () => { if (n-- > 0) requestAnimationFrame(step); else resolve(w.__draws - before) }
  requestAnimationFrame(step)
}), frames)
/**
 * The most a page may draw itself meanwhile with a list open and nobody doing anything. Only ever lower it.
 * What else is on the page draws now and then, by the clock; a page that goes round draws several times in
 * each frame, on a slow machine too, and answers no key (2026-12-27: Enter in the [[ list picked nothing).
 */
const MAX_DRAWS_AT_REST = FRAMES / 3

/** A name no note has, linked in every page: it is drawn as missing. */
const NOWHERE = 'Nowhere at all'
/** The part of a link that is drawn: an alias stands alone, with the brackets and the name hidden. */
const linkIn = (page: Page, title: string) => editorOf(page).locator(`.notes-wikilink-ref[data-wikilink-target="${title}"]:not(.notes-wikilink-syntax)`).first()
const missing = /notes-wikilink-missing/

/** A note that comes while the server is down, and the words of the page that links to it. */
interface Case { title: string; rel: string; words?: string }
const wordsOf = ({ title, words }: Case) => words ?? `See [[${title}]].`
const fromOf = ({ title }: Case) => `From ${title}`
const titles = async (request: APIRequestContext) => ((await (await request.get(api('/list'))).json()).notes as Array<{ title: string }>).map((n) => n.title)

async function writeFroms(request: APIRequestContext, cases: Case[]): Promise<void> {
  for (const c of cases) expect((await request.put(api(`/content/${encodeURIComponent(fromOf(c))}.md`), { data: { content: `---\ntitle: ${fromOf(c)}\n---\n${wordsOf(c)}\n\nNone: [[${NOWHERE}]]\n` } })).ok()).toBe(true)
  // A scan still due from the start is asked for, so the pages opened now hold a whole list.
  expect((await request.get(api('/list?scanned=1'))).ok()).toBe(true)
  await expect.poll(() => titles(request)).toEqual(expect.arrayContaining(cases.map(fromOf)))
}
async function openFrom(page: Page, c: Case): Promise<void> {
  await page.goto(noteUrl(fromOf(c)))
  await expect(linkIn(page, NOWHERE), 'the page holds a whole list').toHaveClass(missing, { timeout: 180_000 })
}
/** The page has asked the server for the list by itself, and was answered. */
const listed = (page: Page) => page.waitForResponse((r) => new URL(r.url()).pathname === '/api/notes-v2/list' && r.ok(), { timeout: 120_000 })
/**
 * The server goes down, every case's note is written, and it is up again, with none of them in its rows.
 * `connected`: a page that is connected again by then, and has the list of now.
 */
async function comeWhileDown(request: APIRequestContext, cases: Case[], connected?: Page): Promise<void> {
  await stop('api')
  for (const { title, rel } of cases) {
    await fs.mkdir(path.dirname(path.join(home, 'notes', rel)), { recursive: true })
    await fs.writeFile(path.join(home, 'notes', rel), `---\nid: n_${path.basename(rel, '.md').replace('-', '')}\ntitle: ${title}\n---\nThe words of ${title}.\n`)
  }
  const again = connected && listed(connected)
  await start('api')
  await again
  const found = await titles(request)
  for (const { title } of cases) expect(found, 'the server has yet to find the note').not.toContain(title)
}
async function openedTheOne(page: Page, { title, rel }: Case): Promise<void> {
  await expect(editorOf(page)).toContainText(`The words of ${title}.`, { timeout: 30_000 })
  expect(pathOf(page)).toBe(rel)
  expect(await onDisk(`${title}.md`), 'a second note').toBe(false)
}

/**
 * One page through a restart, for several cases: it is connected again, and before each case it holds the
 * list of a server that has yet to look (`unfinished: 'scanning'`). The first case has the server look, so
 * for the later ones a list is answered as before that, but for the one a press asks for (`scanned`).
 * `at(c)` opens the page of a case; what is asked from then on may have the server look.
 */
async function overOneRestart(page: Page, request: APIRequestContext, cases: Case[]): Promise<(c: Case) => Promise<void>> {
  await writeFroms(request, cases)
  await openFrom(page, cases[0]!)
  let early: string | null = null
  let looks = false
  let looking = 0
  await page.route((url) => url.pathname === '/api/notes-v2/list', async (route) => {
    if (early && !(looks && route.request().url().includes('scanned='))) return route.fulfill({ contentType: 'application/json', body: early })
    looking += 1
    try { await route.fulfill({ response: await route.fetch() }) } catch { await route.abort() } finally { looking -= 1 }
  })
  await comeWhileDown(request, cases, page)
  early = await (await request.get(api('/list'))).text()
  expect(JSON.parse(early)).toMatchObject({ unfinished: 'scanning' })
  return async (c) => {
    if (pathOf(page) !== `${fromOf(c)}.md`) {
      looks = false
      await expect.poll(() => looking, 'the answers to the case before are in').toBe(0)
      // Opening the palette asks for the list again.
      const again = listed(page)
      await page.keyboard.press('ControlOrMeta+k')
      await again
      await page.locator('.notes-cmdk input').fill(fromOf(c))
      await page.locator('.notes-cmdk-item:not(.notes-cmdk-create)').filter({ hasText: fromOf(c) }).first().click()
      await expect.poll(() => pathOf(page)).toBe(`${fromOf(c)}.md`)
    }
    await expect(linkIn(page, c.title), 'the list the page holds is of before the scan').toHaveClass(missing, { timeout: 60_000 })
    looks = true
  }
}

const endOfNote = async (page: Page) => {
  await editorOf(page).click()
  await page.keyboard.press('ControlOrMeta+End')
}
const createRow = (page: Page) => page.locator('.notes-wikilink-panel .notes-wikilink-create')
async function createInPalette(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k')
  await page.locator('.notes-cmdk input').fill(name)
  await page.locator('.notes-cmdk-create').click()
}
/** The slash menu's Link to note, with the new note taken; then the link it wrote is pressed. */
async function linkNewAndPress(page: Page, title: string): Promise<void> {
  await endOfNote(page)
  await page.keyboard.press('Enter')
  await page.keyboard.type('/note')
  await page.locator('.notes-slash-item').filter({ hasText: /link/i }).first().click()
  const panel = page.locator('.notes-task-search')
  await panel.locator('input').fill(title)
  await panel.locator('.notes-task-search-item').filter({ hasText: `Link new note "${title}"` }).click()
  const links = editorOf(page).locator(`.notes-wikilink-ref[data-wikilink-target="${title}"]`)
  await expect(links).toHaveCount(2)
  await links.last().click()
}

test.beforeEach(() => { test.setTimeout(300_000) })

test('right after a restart, each way to a name opens the note that came meanwhile, and makes no second one', async ({ page, request }) => {
  const [link, brackets, palette, slash] = [
    { title: 'Rose garden', rel: 'plants/rg-1.md' }, { title: 'Herb bed', rel: 'plants/hb-1.md' },
    { title: 'Pond plants', rel: 'plants/pp-1.md' }, { title: 'Seed list', rel: 'plants/sl-1.md' },
  ] as const
  const at = await overOneRestart(page, request, [link, brackets, palette, slash])
  await test.step('a pressed link', async () => {
    await at(link)
    await linkIn(page, link.title).click()
    await openedTheOne(page, link)
  })
  await test.step('Create in the [[ list, by the keys', async () => {
    await at(brackets)
    await endOfNote(page)
    await page.keyboard.type(` [[${brackets.title}`)
    await expect(createRow(page)).toHaveText(`Create "${brackets.title}"`)
    await page.keyboard.press('ArrowDown') // the notes that have the words in their name come first
    await expect(createRow(page)).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Enter')
    await openedTheOne(page, brackets)
  })
  await test.step('Create note in Ctrl+K, and for a name nobody has it makes one', async () => {
    await at(palette)
    await createInPalette(page, palette.title)
    await expect(page.locator('.notes-cmdk')).toHaveCount(0)
    await openedTheOne(page, palette)
    await createInPalette(page, 'Gravel path')
    await expect(page.locator('.notes-cmdk')).toHaveCount(0)
    await expect.poll(() => pathOf(page)).toBe('Gravel path.md')
    expect(await onDisk('Gravel path.md')).toBe(true)
  })
  await test.step('Link new note in the slash menu, then its link', async () => {
    await at(slash)
    await linkNewAndPress(page, slash.title)
    await openedTheOne(page, slash)
  })
})

test('a list opened in a note stands beside the line; six pages with one open rest and answer Enter; and before a page is connected again, each way to a name opens the note that came meanwhile', async ({ context, request }) => {
  const TAKES: Array<Case & { place: string; take: (page: Page, title: string) => Promise<void> }> = [
    // First: opening it asks for the list, which has the note once another press had the server look.
    { place: 'Create note in Ctrl+K', title: 'Plum tree', rel: 'plants/pt-1.md', take: createInPalette },
    { place: 'a pressed link', title: 'Fern bank', rel: 'plants/fb-1.md', take: (page, title) => linkIn(page, title).click() },
    { place: 'Create in the [[ list', title: 'Moss wall', rel: 'plants/mw-1.md', take: async (page, title) => {
      await endOfNote(page)
      await page.keyboard.type(` [[${title}`)
      await createRow(page).click()
    } },
    { place: 'Link new note in the slash menu, then its link', title: 'Bean row', rel: 'plants/br-1.md', take: linkNewAndPress },
  ]
  // A page for each: what one is answered the others do not hear, with no connection.
  await context.addInitScript(holdSocket)
  await context.addInitScript(countDraws)
  // Ten tags, and lines enough to have one at the bottom of the window.
  const TALL = `See [[Elm gate]].\n\n${Array.from({ length: 10 }, (_, i) => `#growing${i}`).join(' ')}\n\n${Array.from({ length: 40 }, (_, i) => `Bed ${i}.`).join('\n\n')}`
  const MORE: Case[] = [{ title: 'Elm gate', rel: 'plants/eg-1.md', words: TALL }, { title: 'Rye field', rel: 'plants/rf-1.md' }]
  await writeFroms(request, [...TAKES, ...MORE])
  for (const title of ['Dig', 'Sow', 'Water', 'Weed']) expect((await request.post(`http://127.0.0.1:${apiPort}/api/tasks`, { data: { title } })).ok()).toBe(true)
  const all = await Promise.all([...TAKES, ...MORE].map(async (c) => {
    const page = await context.newPage()
    await openFrom(page, c)
    await page.evaluate(() => { (window as unknown as { __noSocket: boolean }).__noSocket = true })
    return page
  }))
  const pages = all.slice(0, TAKES.length)
  await test.step('a list opened in a note is beside the line typed in, not over it, and whole in the window', async () => {
    const page = all[TAKES.length]!
    const size = page.viewportSize()!
    const line = (typed: string) => editorOf(page).getByText(typed, { exact: true })
    /** How the list stands to the words typed in the line, and how high it is. */
    const stands = (typed: string, list: string) => line(typed).evaluate((p, sel) => {
      const words = document.createRange()
      words.selectNodeContents(p)
      const [w, l] = [words.getBoundingClientRect(), document.querySelector(sel)!.getBoundingClientRect()]
      return {
        overTheLine: l.top < w.bottom && l.bottom > w.top && l.left < w.right && l.right > w.left,
        inTheWindow: l.top >= 0 && l.left >= 0 && l.bottom <= window.innerHeight && l.right <= window.innerWidth,
        near: Math.min(Math.abs(w.top - l.bottom), Math.abs(l.top - w.bottom)) < 12,
      }
    }, onShownPage(list))
    /** As every frame starts, until `stopFrames`: whether the list of `rows` is over the words typed in the line.
     *  Read before the observers of that frame, whose answer is drawn a frame too late. */
    const watchFrames = (typed: string, rows: string) => line(typed).evaluate((p, sel) => {
      const w = window as unknown as { __over: boolean[]; __watching: boolean }
      w.__over = []
      w.__watching = true
      const read = () => {
        const row = document.querySelector(sel)
        const list = row?.closest('.wn-overlay')
        if (list) {
          const words = document.createRange()
          words.selectNodeContents(p)
          const [a, b] = [words.getBoundingClientRect(), list.getBoundingClientRect()]
          w.__over.push(b.top < a.bottom && b.bottom > a.top)
        }
        if (w.__watching) requestAnimationFrame(read)
      }
      requestAnimationFrame(read)
    }, onShownPage(rows))
    const stopFrames = () => page.evaluate(() => { const w = window as unknown as { __over: boolean[]; __watching: boolean }; w.__watching = false; return w.__over })
    const WELL = { overTheLine: false, inTheWindow: true, near: true }
    const LISTS = [
      { what: 'the slash menu', typed: '/', list: '.notes-slash-portal', rows: '.notes-slash-item', least: 5 },
      { what: 'Link to another note', typed: '/note', list: '.notes-slash-portal', rows: '.notes-task-search-item', least: 5, open: () => page.locator('.notes-slash-item').filter({ hasText: /link/i }).first().click() },
      { what: 'the [[ list', typed: '[[From', list: '.notes-wikilink-panel', rows: '.notes-wikilink-item', least: 5 },
      { what: 'the # tags', typed: '#growing', list: '.notes-tag-panel', rows: '.notes-tag-item', least: 10 },
    ]
    for (const [where, height, at] of [['near the top', size.height, 'first'], ['near the bottom', size.height, 'last'], ['in a low window', 420, 'first']] as const) {
      await page.setViewportSize({ width: size.width, height })
      if (at === 'first') await editorOf(page).locator('p').first().click()
      else await endOfNote(page)
      await page.keyboard.press('End')
      // The editor is told of the caret in a later frame; an Enter before that would be at the line it was in.
      await page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve))) }))
      await page.keyboard.press('Enter')
      for (const { what, typed, list, rows, least, open } of LISTS) {
        await page.keyboard.type(typed)
        if (open) await watchFrames(typed, '.notes-task-search')
        await open?.()
        if (at === 'last') expect(await line(typed).evaluate((p) => p.getBoundingClientRect().top / window.innerHeight), 'the line is low in the window').toBeGreaterThan(0.6)
        await expect.poll(() => page.locator(rows).count(), `${what}: its rows`).toBeGreaterThanOrEqual(least)
        await expect.configure({ soft: true }).poll(() => stands(typed, list), `${what}, ${where}`).toEqual(WELL)
        if (open) {
          // The checks above can pass within a frame of the list's showing (the whole watch is some 50 ms): a frame with
          // the list in it has to have been read before the watch ends, or there is nothing to judge.
          await expect.poll(() => page.evaluate(() => (window as unknown as { __over: boolean[] }).__over.length), 'frames were seen').toBeGreaterThan(0)
          const over = await stopFrames()
          expect(over.length, 'frames were seen').toBeGreaterThan(0)
          expect.soft(over.filter(Boolean).length, `${what}, ${where}: over the line, of ${over.length} frames`).toBe(0)
        }
        if (height < size.height) {
          // The keys go to the last row, and then the note scrolls beside the list, which is cut shorter or grows.
          const inSight = () => page.locator(`${onShownPage(list)} [data-active="true"]`).evaluate((row) => {
            const r = row.getBoundingClientRect()
            for (let box = row.parentElement!; ; box = box.parentElement!) {
              const b = box.getBoundingClientRect()
              const clips = getComputedStyle(box).overflowY !== 'visible' || box.matches('.wn-overlay')
              if (clips && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) return false
              if (box.matches('.wn-overlay')) return true
            }
          })
          if (open) await expect(page.locator('.notes-task-search input')).toBeFocused()
          for (let i = await page.locator(rows).count(); i > 1; i--) await page.keyboard.press('ArrowDown')
          await expect(page.locator(rows).last()).toHaveAttribute('data-active', 'true')
          // At once: a list read again meanwhile may have more rows.
          expect.soft(await inSight(), `${what}: the last row is in sight`).toBe(true)
          for (const by of [6, 80, -80]) {
            await line(typed).evaluate((p, by) => new Promise<void>((resolve) => {
              let box = p.parentElement!
              while (box.scrollHeight <= box.clientHeight + 1 || getComputedStyle(box).overflowY === 'visible') box = box.parentElement!
              box.scrollTop += by
              requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve)))
            }), by)
            expect.soft(await inSight(), `${what}: and stays in sight, the note scrolled by ${by}`).toBe(true)
          }
        }
        await page.keyboard.press('Escape')
        if (open) await page.keyboard.press('Escape')
        await expect(page.locator(list)).toHaveCount(0)
        await expect(editorOf(page), 'the keys are the note\'s again').toBeFocused()
        for (let i = 0; i < typed.length; i++) await page.keyboard.press('Backspace')
        await expect(line(typed)).toHaveCount(0)
      }
    }
    await page.setViewportSize(size)
  })
  const [page] = all.slice(TAKES.length)
  const settled = () => page!.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve))) }))
  /** A line of its own at the end of the note, with `typed` in it and its list open; `enter` goes on to the panel of the command. */
  const openAtEnd = async (typed: string, rows: string, enter?: boolean) => {
    await endOfNote(page!)
    await settled()
    await page!.keyboard.press('Enter')
    await openHere(typed, rows, enter)
  }
  const openHere = async (typed: string, rows: string, enter?: boolean) => {
    await page!.keyboard.type(typed)
    if (enter) {
      await expect(page!.locator('.notes-slash-item').first()).toHaveAttribute('data-active', 'true')
      await page!.keyboard.press('Enter')
      await expect(page!.locator('.notes-task-search input')).toBeFocused()
    }
    await expect.poll(() => page!.locator(rows).count(), `${typed}: its rows`).toBeGreaterThanOrEqual(3)
  }
  const closeAndTakeBack = async (typed: string, rows: string, enter?: boolean) => {
    await page!.keyboard.press('Escape')
    if (enter) await page!.keyboard.press('Escape')
    await expect(page!.locator(rows)).toHaveCount(0)
    await expect(editorOf(page!)).toBeFocused()
    for (let i = 0; i < typed.length; i++) await page!.keyboard.press('Backspace')
  }
  await test.step('a list that opens under a mouse at rest has its first row picked, and the mouse picks once it moves', async () => {
    for (const { typed, rows, enter } of [
      { typed: '/', rows: '.notes-slash-item' },
      { typed: '/link', rows: '.notes-task-search-item', enter: true },
      { typed: '/todo-ref', rows: '.notes-task-search-item', enter: true },
      { typed: '[[From', rows: '.notes-wikilink-item' },
      { typed: '#growing', rows: '.notes-tag-item' },
    ]) {
      const [first, third] = [page!.locator(rows).first(), page!.locator(rows).nth(2)]
      await page!.mouse.move(2, 2)
      await openAtEnd(typed, rows, enter)
      const at = (await third.boundingBox())!
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2]
      await page!.mouse.move(x, y)
      await expect.soft(third, `${typed}: the mouse picks`).toHaveAttribute('data-active', 'true')
      await closeAndTakeBack(typed, rows, enter)
      await openHere(typed, rows, enter)
      await settled()
      await expect.soft(first, `${typed}: opened under the mouse`).toHaveAttribute('data-active', 'true')
      await page!.mouse.move(x + 4, y)
      await expect.soft(third, `${typed}: the mouse picks again`).toHaveAttribute('data-active', 'true')
      await closeAndTakeBack(typed, rows, enter)
    }
    await page!.mouse.move(2, 2)
  })
  await test.step('the row picked stays picked when the list is read again behind it', async () => {
    for (const { typed, rows, enter, name } of [
      { typed: '[[From', rows: '.notes-wikilink-item', name: '.notes-wikilink-name' },
      { typed: '/link', rows: '.notes-task-search-item', enter: true, name: '.notes-task-search-title' },
    ]) {
      await openAtEnd(typed, rows, enter)
      for (let i = 0; i < 2; i++) await page!.keyboard.press('ArrowDown')
      const active = page!.locator(`${rows}[data-active="true"] ${name}`)
      await expect(page!.locator(rows).nth(2)).toHaveAttribute('data-active', 'true')
      const picked = (await active.textContent())!
      // A note of the same words comes, before all others by its title.
      const came = `Aa From ${typed.replace(/\W/g, '')}`
      expect((await request.put(api(`/content/${encodeURIComponent(came)}.md`), { data: { content: `---\ntitle: ${came}\n---\nWords.\n` } })).ok()).toBe(true)
      await expect(page!.locator(rows).filter({ hasText: came }), 'the list was read again').toHaveCount(1, { timeout: 30_000 })
      await expect.soft(active, `${typed}: the row picked`).toHaveText(picked)
      await page!.keyboard.press('Enter')
      await expect(page!.locator(rows)).toHaveCount(0)
      await expect.soft(editorOf(page!).locator('p').last(), `${typed}: Enter links it`).toContainText(`[[${picked}]]`)
    }
  })
  await test.step('letters typed right after a pick in a panel go into the note, before the next frame too', async () => {
    for (const { typed, picks } of [{ typed: '/link', picks: 'From ' }, { typed: '/todo-ref', picks: 'Dig' }]) {
      const rows = '.notes-task-search-item'
      await openAtEnd(typed, rows, true)
      await page!.locator('.notes-task-search input').fill(picks)
      await expect(page!.locator(rows).first()).toContainText(picks.trim())
      // No frame is drawn meanwhile, as on a busy page.
      await page!.evaluate(() => {
        const w = window as unknown as { __go: () => void }
        const real = window.requestAnimationFrame
        const waiting: FrameRequestCallback[] = []
        window.requestAnimationFrame = (cb) => { waiting.push(cb); return 0 }
        w.__go = () => { window.requestAnimationFrame = real; for (const cb of waiting) real(cb) }
      })
      await page!.keyboard.press('Enter')
      await page!.keyboard.type('and more')
      await page!.evaluate(() => { (window as unknown as { __go: () => void }).__go() })
      await expect.soft(editorOf(page!).locator('p').last(), `${typed}: every letter`).toContainText(/ and more$/)
    }
  })
  await test.step('a list closed by Escape stays closed there, until a letter is typed', async () => {
    const file = path.join(home, 'notes', `${fromOf(MORE[0]!)}.md`)
    for (const { typed, more, rows, alone } of [
      { typed: '[[Fro', more: 'm', rows: '.notes-wikilink-item' },
      { typed: '/hea', more: 'd', rows: '.notes-slash-item' },
      // Another writer's change makes a whole tag of the word: here the caret alone.
      { typed: '#growin', more: 'g', rows: '.notes-tag-item', alone: true },
    ]) {
      await openAtEnd(typed, rows)
      await page!.keyboard.press('Escape')
      await expect(page!.locator(rows)).toHaveCount(0)
      if (!alone) {
        await expect.poll(() => fs.readFile(file, 'utf8'), { message: 'saved', timeout: 30_000 }).toContain(typed)
        const line = `Someone else saw ${more}.`
        const now = await fs.readFile(file, 'utf8')
        expect((await request.put(api(`/content/${encodeURIComponent(path.basename(file))}`), { data: { content: now.replace('See [[Elm gate]].', `${line}\n\nSee [[Elm gate]].`) } })).ok()).toBe(true)
        await expect(editorOf(page!).getByText(line, { exact: true }), 'the change is on the page').toBeVisible({ timeout: 30_000 })
        await settled()
        expect.soft(await page!.locator(rows).count(), `${typed}: another writer's change`).toBe(0)
      }
      await page!.keyboard.press('ArrowUp')
      await settled()
      await page!.keyboard.press('ArrowDown')
      await page!.keyboard.press('End')
      await settled()
      expect.soft(await page!.locator(rows).count(), `${typed}: the caret away and back`).toBe(0)
      await page!.keyboard.type(more)
      await expect(page!.locator(rows).first(), `${typed}: a letter typed`).toBeVisible()
      await closeAndTakeBack(`${typed}${more}`, rows)
    }
  })
  for (const { what, typed, row, puts } of [
    { what: 'the [[ list', typed: `[[${fromOf(MORE[0]!)}`, row: '.notes-wikilink-item', puts: `[[${fromOf(MORE[0]!)}]]` },
    { what: 'the slash menu', typed: '/head', row: '.notes-slash-item', puts: null },
  ]) {
    await test.step(`${what} open in six pages at once: no page draws itself again and again, and Enter picks`, async () => {
      for (const page of all) {
        await endOfNote(page)
        await page.keyboard.press('Enter')
        await page.keyboard.type(typed)
        await expect(page.locator(row).first()).toBeVisible()
      }
      const draws = await Promise.all(all.map((page) => drawsInFrames(page)))
      expect.soft(Math.max(...draws), `draws of each page: ${draws.join(', ')}`).toBeLessThanOrEqual(MAX_DRAWS_AT_REST)
      for (const page of all) {
        await page.keyboard.press('Enter')
        await expect(page.locator(row)).toHaveCount(0)
        if (puts) await expect(editorOf(page)).toContainText(puts)
        else await expect(editorOf(page).locator('h1, h2, h3').last()).toBeVisible()
      }
    })
  }
  for (const page of all.slice(pages.length)) await page.close()
  for (const c of TAKES) await expect.poll(() => fs.readFile(path.join(home, 'notes', `${fromOf(c)}.md`), 'utf8'), { message: 'saved', timeout: 60_000 }).toContain(`[[${fromOf(MORE[0]!)}]]`)
  const sockets = (page: Page) => page.evaluate(() => (window as unknown as { __sockets: number }).__sockets)
  await comeWhileDown(request, TAKES)
  for (const [i, c] of TAKES.entries()) {
    await test.step(c.place, async () => {
      const page = pages[i]!
      const before = await sockets(page)
      await c.take(page, c.title)
      await openedTheOne(page, c)
      expect(await sockets(page), 'it was not connected').toBe(before)
    })
  }
})

test('while its note is looked for: a double click opens it as one click does, and words typed do not go into the link', async ({ page, request }) => {
  const CLICKS = [
    { clicks: 2, title: 'Ivy arch', rel: 'plants/ia-1.md' },
    { clicks: 3, title: 'Oak bench', rel: 'plants/ob-1.md' },
    { clicks: 2, title: 'Yew hedge', rel: 'plants/yh-1.md', words: 'See [[Yew hedge|the long green hedge]].' },
  ]
  const create = { title: 'Fig wall', rel: 'plants/fw-1.md' }
  const TYPED = [
    { clicks: 1, title: 'Rose bed', rel: 'plants/rb-1.md', words: 'See [[Rose bed]] there.' },
    { clicks: 2, title: 'Lily pond', rel: 'plants/lp-1.md', words: 'See [[Lily pond]] there.' },
    { clicks: 1, title: 'Tall grass', rel: 'plants/tg-1.md', words: 'See [[Tall grass|the meadow]] there.' },
  ]
  const at = await overOneRestart(page, request, [...CLICKS, create, ...TYPED])
  // The answer a press waits for is held until `release`.
  let asked = 0
  let open!: () => void
  let held = Promise.resolve()
  const hold = () => { asked = 0; held = new Promise<void>((resolve) => { open = resolve }) }
  const release = async () => {
    await expect.poll(() => asked, 'the server is asked').toBeGreaterThan(0)
    const answered = page.waitForResponse((r) => r.url().includes('scanned=1'))
    open()
    await answered
  }
  await page.route((url) => url.pathname === '/api/notes-v2/list' && url.searchParams.has('scanned'), async (route) => { asked += 1; await held; await route.fallback() })

  for (const c of CLICKS) {
    await test.step(`${c.clicks} clicks on ${wordsOf(c)}`, async () => {
      await at(c)
      hold()
      await linkIn(page, c.title).click({ clickCount: c.clicks })
      await release()
      await openedTheOne(page, c)
    })
  }
  await test.step('a double click on Create in the [[ list', async () => {
    await at(create)
    hold()
    await endOfNote(page)
    await page.keyboard.type(` [[${create.title}`)
    await createRow(page).dblclick()
    await release()
    await openedTheOne(page, create)
  })
  for (const c of TYPED) {
    await test.step(`words typed after ${c.clicks} click(s) on ${c.words} stand after the link, and the page stays`, async () => {
      await at(c)
      hold()
      await linkIn(page, c.title).click({ clickCount: c.clicks })
      await page.keyboard.type(' and more')
      await release()
      await expect.poll(() => fs.readFile(path.join(home, 'notes', `${fromOf(c)}.md`), 'utf8'), 'saved').toContain(c.words.replace(']]', ']] and more'))
      await expect(editorOf(page)).toContainText('and more')
      expect(pathOf(page)).toBe(`${fromOf(c)}.md`)
    })
  }
})

/** Page scripts: the browser's word that the caret moved comes late, as on a busy page, while `__caretLate` is set. */
function lateCaret() {
  window.addEventListener('selectionchange', (e) => { if ((window as unknown as { __caretLate?: boolean }).__caretLate) e.stopImmediatePropagation() }, true)
}
const caretLate = (page: Page, late: boolean) => page.evaluate((on) => { (window as unknown as { __caretLate: boolean }).__caretLate = on }, late)

test('a press in the text just before the connection drops, its links are drawn anew or another writer changes the note: the words typed next stand where it was', async ({ page, request }) => {
  await page.addInitScript(holdSocket)
  await page.addInitScript(lateCaret)
  const put = async (name: string, words: string) => expect((await request.put(api(`/content/${encodeURIComponent(name)}.md`), { data: { content: `---\ntitle: ${name}\n---\n${words}\n` } })).ok()).toBe(true)
  await put('Walled garden', `The first line.\n\nSee [[Kitchen garden]], [[Ice garden]] and [[${NOWHERE}]].\n\nThe last line.`)
  expect((await request.get(api('/list?scanned=1'))).ok()).toBe(true)
  await page.goto(noteUrl('Walled garden'))
  await expect(linkIn(page, 'Kitchen garden')).toHaveClass(missing, { timeout: 180_000 })
  const first = editorOf(page).locator('p').first()
  const last: Locator = editorOf(page).locator('p').last()
  /** The caret is in the first line and words are typed there; then the last line is pressed, and the editor is not told yet. */
  const pressLast = async (typed: string, now: string) => {
    await first.click()
    await page.keyboard.press('Home')
    await page.keyboard.type(typed)
    await expect(first).toHaveText(now)
    await caretLate(page, true)
    await last.click()
    await page.keyboard.press('End')
  }
  /** It is told now, and words are typed. */
  const type = async (typed: string, now: string, firstNow: string) => {
    await caretLate(page, false)
    await page.keyboard.type(typed)
    await expect(last).toHaveText(now)
    await expect(first).toHaveText(firstNow)
  }

  const saved = async (...lines: string[]) => {
    for (const line of lines) await expect.poll(() => fs.readFile(path.join(home, 'notes', 'Walled garden.md'), 'utf8'), { message: 'saved', timeout: 60_000 }).toContain(line)
  }

  await test.step('the connection drops: no link is drawn anew', async () => {
    const closed = () => page.evaluate(() => (window as unknown as { __closed: number }).__closed)
    await pressLast('Here is ', 'Here is The first line.')
    const before = await closed()
    await stop('api')
    await expect.poll(closed).toBeGreaterThan(before)
    await type(' And more.', 'The last line. And more.', 'Here is The first line.')
    for (const name of ['Kitchen garden', 'Ice garden', NOWHERE]) await expect(linkIn(page, name)).toHaveClass(missing)
  })
  await test.step('the server is back and then looks for new notes: only the link to the one that came changes its look, and the words are saved', async () => {
    // Every other link of the page, whenever it is drawn as leading somewhere.
    await page.evaluate((names) => {
      const w = window as unknown as { __changed: string[] }
      w.__changed = []
      new MutationObserver(() => {
        for (const name of names) if (document.querySelector(`.notes-wikilink-ref[data-wikilink-target="${name}"]:not(.notes-wikilink-missing)`)) w.__changed.push(name)
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    }, ['Kitchen garden', NOWHERE])
    await fs.writeFile(path.join(home, 'notes', 'ig-1.md'), '---\nid: n_ig1\ntitle: Ice garden\n---\nIt came.\n')
    const again = listed(page)
    await start('api')
    await again
    await expect(linkIn(page, 'Ice garden'), 'until the server looked').toHaveClass(missing)
    expect((await request.get(api('/list?scanned=1'))).ok()).toBe(true)
    await expect(linkIn(page, 'Ice garden')).not.toHaveClass(missing, { timeout: 60_000 })
    expect(await page.evaluate(() => (window as unknown as { __changed: string[] }).__changed)).toEqual([])
    for (const name of ['Kitchen garden', NOWHERE]) await expect(linkIn(page, name)).toHaveClass(missing)
    await saved('Here is The first line.', 'The last line. And more.')
  })
  await test.step('the note a link lacked comes', async () => {
    await pressLast('So ', 'So Here is The first line.')
    await put('Kitchen garden', 'It came.')
    await expect(linkIn(page, 'Kitchen garden'), 'the links are drawn anew').not.toHaveClass(missing, { timeout: 60_000 })
    await expect(linkIn(page, NOWHERE)).toHaveClass(missing)
    await type(' Once more.', 'The last line. And more. Once more.', 'So Here is The first line.')
    await saved('So Here is The first line.', 'The last line. And more. Once more.')
  })
  await test.step('another writer changes this note', async () => {
    await pressLast('Now ', 'Now So Here is The first line.')
    await saved('Now So Here is The first line.')
    const disk = await fs.readFile(path.join(home, 'notes', 'Walled garden.md'), 'utf8')
    expect((await request.put(api('/content/Walled%20garden.md'), { data: { content: disk.replace('\n\nSee ', '\n\nAn agent wrote this.\n\nSee ') } })).ok()).toBe(true)
    await expect(editorOf(page), 'the change is shown').toContainText('An agent wrote this.', { timeout: 60_000 })
    await type(' At last.', 'The last line. And more. Once more. At last.', 'Now So Here is The first line.')
    await saved('An agent wrote this.', 'The last line. And more. Once more. At last.')
  })
})
