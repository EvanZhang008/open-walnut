/**
 * Every key typed into a note is in that note after a reload, whenever the reload comes; after a crash,
 * all but the last second is (web/src/components/notes/unsaved-copies.ts keepAsPageGoes, useNoteContent
 * KEEP_TYPED_MS). Before that, what was typed since the last half second without a key was gone.
 * And nothing else changes: not a line nobody typed in, and not a note someone else changed after the
 * words were in it (recover-unsaved.ts whatLanded).
 *
 * Real keys, a real reload, a real close and a real crash; the file on the server is the judge, once the
 * next page has settled every copy the one before left. The unit half, with every state a note can be in
 * as its page goes: tests/web/note-leave-keeps-words.test.ts.
 */
import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'
import { editor, notePath, openApp, readNote } from './notes-gone-helpers'

test.setTimeout(180_000)

const long = Array.from({ length: 12 }, (_, i) => `word${i}`).join(' ')
/** A note with every spelling people and tools write and the editor writes another way. */
const rich = (name: string): string => [
  `Start of ${name}.`, '', '| Name | Count|  Note |', '|---|:-:|---:|', '| Kettle|2 | on the *stove* |', '| Lamp | 14|a \\| pipe |', '',
  '```python', 'def f(x):', '    return  x * 2   # two  spaces', '', '```', '', '* star one', '* star two', '    * deeper', '- [ ] open box', '- [x] done box', '',
  '1) first', '2) second', '', 'Setext heading', '===', '', 'A line with two spaces at its end  ', 'and the next, __bold__ and _slanted_, <span>html</span>, https://example.com/a_b_c.', '',
  '***', '', '> quoted', '> twice', '', '#lone', '', '', '', '# ', 'A # in it, a * and a_b_c.', '', '<!-- for later -->', '', '', 'end', '',
].join('\n')
const STAMP = Date.now().toString(36)
const made: string[] = []
test.afterEach(async ({ request }) => {
  for (const p of made.splice(0)) for (const at of [p, p.replace('.md', ' (restored).md')]) await request.delete(notePath(at))
})

const make = async (request: APIRequestContext, name: string, content: string, p = `${name} ${STAMP}.md`): Promise<string> => {
  made.push(p)
  expect((await request.post('/api/v1/notes', { data: { path: p, content } })).status()).toBe(201)
  return p
}
/** The note is open and the caret is at its end. */
const openAt = async (on: Page, p: string): Promise<void> => {
  await on.locator('.sidebar-nav a[href^="/notes"]').first().click()
  await on.locator(`.notes-tree-body .notes-tree-file[data-node-path="${p}"]`).click()
  await expect(editor(on)).toContainText('Start of', { timeout: 30_000 })
  await editor(on).click()
  await on.keyboard.press('ControlOrMeta+End')
}
/** The note's body as it is on disk, null when there is no such note. */
const body = async (request: APIRequestContext, p: string): Promise<string | null> => (await readNote(request, p))?.replace(/^---\n[^]*?\n---\n/, '') ?? null
/** Copies of unsaved words in this browser, in either store. */
const copies = (on: Page): Promise<number> => on.evaluate(async () => {
  const local = Object.keys(localStorage).filter((k) => k.startsWith('walnut-unsaved-notes-leaving:')).length
  return local + await new Promise<number>((resolve) => {
    const open = indexedDB.open('walnut-unsaved-notes')
    open.onerror = () => resolve(0)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('copies')) { db.close(); resolve(0); return }
      const count = db.transaction('copies').objectStore('copies').count()
      count.onsuccess = () => { db.close(); resolve(count.result) }
    }
  })
})
/** What the page before left is all dealt with: then the note is `want`, and there is no second one beside it. */
const settledAs = async (on: Page, request: APIRequestContext, p: string, want: string | null): Promise<void> => {
  await expect.poll(() => copies(on), { timeout: 30_000, message: `${p}: every copy is dealt with` }).toBe(0)
  await expect.poll(() => body(request, p), { timeout: 30_000 }).toBe(want)
  expect(await readNote(request, p.replace('.md', ' (restored).md')), 'no second note').toBeNull()
}

test('words typed right before a reload, or typed on without a pause until it, are in the note once', async ({ page, request }) => {
  const note = (name: string) => make(request, name, `Start of ${name}.\n`)
  await openApp(page)

  await test.step('a reload in the turn after the last key', async () => {
    const p = await note('Quick')
    await openAt(page, p)
    await page.keyboard.type(' The last sentence.', { delay: 15 })
    await page.reload()
    await settledAs(page, request, p, 'Start of Quick. The last sentence.\n')
    await expect(editor(page)).toContainText('The last sentence.', { timeout: 30_000 })
  })

  await test.step('the same when no request of the page gets out', async () => {
    const p = await note('Cut off')
    await openAt(page, p)
    const saves = '**/api/notes-v2/content/**'
    await page.route(saves, (route) => (route.request().method() === 'PUT' ? route.abort() : route.fallback()))
    await page.keyboard.type(' Nobody was sent this.', { delay: 15 })
    await page.reload()
    await page.unroute(saves)
    await settledAs(page, request, p, 'Start of Cut off. Nobody was sent this.\n')
    await expect(editor(page)).toContainText('Nobody was sent this.', { timeout: 30_000 })
  })

  await test.step('typed on for seconds without a pause, then a reload', async () => {
    const p = await note('Long')
    await openAt(page, p)
    await page.keyboard.type(` ${long}`, { delay: 60 })
    await page.reload()
    await settledAs(page, request, p, `Start of Long. ${long}\n`)
  })

  await test.step('the raw view: every line nobody touched keeps its bytes', async () => {
    const source = rich('Raw')
    const p = await make(request, 'Raw', source)
    await openAt(page, p)
    await page.locator('.notes-raw-toggle-btn').click()
    await expect(page.locator('.notes-raw-view .cm-content')).toBeFocused()
    await expect(async () => { // the view may still be taking the focus, and puts the caret back at the start then
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.press('ArrowLeft') // back over the note's last line end
      expect(await page.evaluate(() => getSelection()?.anchorNode?.parentElement?.closest('.cm-line')?.textContent)).toBe('end')
    }).toPass({ timeout: 15_000 })
    await page.keyboard.type(' Typed in the source.', { delay: 15 })
    await page.reload()
    await settledAs(page, request, p, source.replace('end\n', 'end Typed in the source.\n'))
  })
})

test('the raw view of a note with two blank lines in a row: what is typed and what is taken out, and no word twice', async ({ page, request }) => {
  await openApp(page)
  const p = await make(request, 'Lines', 'Start of Lines.\n\n\nfour\nfive\n\nseven\n\n\nend\n')
  await openAt(page, p)
  await page.locator('.notes-raw-toggle-btn').click()
  const line = (text: string) => page.locator('.notes-raw-view .cm-line', { hasText: text })
  await expect(page.locator('.notes-raw-view .cm-content')).toBeFocused()
  await line('five').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' NEW', { delay: 15 })
  await expect.poll(() => body(request, p), { timeout: 30_000 }).toBe('Start of Lines.\n\n\nfour\nfive NEW\n\nseven\n\n\nend\n')
  await line('seven').click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Delete')
  await page.reload()
  await settledAs(page, request, p, 'Start of Lines.\n\n\nfour\nfive NEW\n\n\n\n\nend\n')
})

test('what the rendered view does not show, typed in the raw view, is in the note after the next words typed there', async ({ page, request }) => {
  await openApp(page)
  const raw = page.locator('.notes-raw-toggle-btn')
  const source = async () => { await raw.click(); await expect(page.locator('.notes-raw-view .cm-content')).toBeFocused() }
  await test.step('a comment, whose save did not get out before the note was left and opened again', async () => {
    const other = await make(request, 'Next', 'Start of next.\n')
    const p = await make(request, 'Remark', 'Start of it.\n\nend\n')
    await openAt(page, p)
    await source()
    await page.locator('.notes-raw-view .cm-line', { hasText: 'end' }).click()
    await page.keyboard.press('Home')
    const saves = '**/api/notes-v2/content/**'
    await page.route(saves, (route) => (route.request().method() === 'PUT' ? route.abort() : route.fallback()))
    await page.keyboard.type('<!-- remember the milk -->\n\n', { delay: 15 })
    await openAt(page, other)
    await openAt(page, p)
    await expect(raw).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.type(' E', { delay: 15 })
    await page.unroute(saves)
    await settledAs(page, request, p, 'Start of it.\n\n<!-- remember the milk -->\n\nend E\n')
  })
  await test.step('frontmatter', async () => {
    const p = await make(request, 'Plan', 'Start of it.\n')
    const id = /^id: .+$/m.exec((await readNote(request, p))!)![0]
    const file = () => readNote(request, p)
    await openAt(page, p)
    await source()
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.type('---\ntitle: My plan\n---\n', { delay: 15 })
    await expect.poll(file, { timeout: 30_000 }).toBe(`---\n${id}\ntitle: My plan\n---\nStart of it.\n`)
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('End')
    await page.keyboard.type(' More.', { delay: 15 })
    await expect.poll(file, { timeout: 30_000 }).toBe(`---\n${id}\ntitle: My plan\n---\nStart of it. More.\n`)
    await raw.click()
    await editor(page).getByText('Start of it. More.').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' And more.', { delay: 15 })
    await expect.poll(file, { timeout: 30_000 }).toBe(`---\n${id}\ntitle: My plan\n---\nStart of it. More. And more.\n`)
  })
})

test('typed on in the same line as soon as the note shows after a reload whose save never got out: one line, in one note', async ({ page, request }) => {
  await openApp(page)
  const saves = '**/api/notes-v2/content/**'
  for (const round of [1, 2, 3]) {
    const p = await make(request, `On ${round}`, 'Start of it.\n')
    await openAt(page, p)
    await page.route(saves, (route) => (route.request().method() === 'PUT' ? route.abort() : route.fallback()))
    await page.keyboard.type(' The kettle is on.', { delay: 15 })
    await page.reload()
    // What the server is asked about that save waits, as with one that has just started again, until more was typed.
    await page.unroute(saves)
    let typedOn!: () => void
    const more = new Promise<void>((r) => { typedOn = r })
    await page.route(saves, async (route) => { if (route.request().method() === 'PUT' && round > 1) await more; await route.fallback() })
    await expect(editor(page)).toContainText('Start of it.', { timeout: 30_000 })
    expect(await editor(page).innerText(), 'the words are there as the note shows').toContain('The kettle is on.')
    await editor(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' And the tea is made.', { delay: 15 })
    typedOn()
    await settledAs(page, request, p, 'Start of it. The kettle is on. And the tea is made.\n')
    await expect(page.locator('.notes-reload-banner')).toHaveCount(0)
    await page.unroute(saves)
  }
})

test.describe('a line typed right before the note is left is in the file, whatever the lines around it are', () => {
  const shown = (page: Page, value: string) => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: v }); document.dispatchEvent(new Event('visibilitychange')) }, value)
  const LEAVE: Record<string, (page: Page, other: string) => Promise<void>> = {
    'another note is opened': async (page, other) => { await page.locator(`.notes-tree-body .notes-tree-file[data-node-path="${other}"]`).click() },
    'the page is reloaded': async (page) => { await page.reload() },
    'the browser tab is hidden': (page) => shown(page, 'hidden'),
  }
  const milk = async (page: Page) => { await page.keyboard.press('Enter'); await page.keyboard.type('buy milk', { delay: 15 }) }
  const list = 'Start of it.\n\n- eggs\n\n- milk\n- \u2705\n'
  const lineUp = async (page: Page, lines: number, text: string) => { for (let i = 0; i < lines; i++) await page.keyboard.press('ArrowUp'); await page.keyboard.press('End'); await page.keyboard.type(text, { delay: 15 }) }
  const CASES: Array<[string, string, (page: Page, saved: (want: string) => Promise<void>) => Promise<void>, string]> = [
    ['under a line with one space on it', 'Start of it.\n', async (page, saved) => { await page.keyboard.press('Enter'); await page.keyboard.type(' '); await saved('Start of it.\n\n \n'); await milk(page) }, 'Start of it.\n\n \n\nbuy milk\n'],
    ['under a last line that is &nbsp;', 'Start of it.\n\n&nbsp;\n', milk, 'Start of it.\n\n&nbsp;\n\nbuy milk\n'],
    // The last line is a check mark and nothing else. Below it the editor shows an empty line, where the caret is.
    ['in a list with a blank line in it, above a line with no letters', list, (page) => lineUp(page, 2, ' 2%'), list.replace('milk', 'milk 2%')],
    ['in a list with a blank line in it, on a line with no letters', list, (page) => lineUp(page, 1, ' ok'), list.replace('\u2705', '\u2705 ok')],
  ]
  for (const [way, leave] of Object.entries(LEAVE)) test(way, async ({ page, request }) => {
    await openApp(page)
    const other = await make(request, 'Other', 'Start of other.\n')
    for (const [i, [name, source, type, want]] of CASES.entries()) await test.step(name, async () => {
      const p = await make(request, `Odd ${i}`, source)
      await openAt(page, p)
      await type(page, async (saved) => { await expect.poll(() => body(request, p), { timeout: 30_000 }).toBe(saved) })
      await leave(page, other)
      await settledAs(page, request, p, want)
      await shown(page, 'visible')
    })
  })
})

test('the page crashes in the middle of the typing: the first of it is there, and no other line changed', async ({ page, request, context, browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium names the processes of its pages')
  await openApp(page)
  const source = rich('Crash')
  const p = await make(request, 'Crash', source)
  await openAt(page, p)
  await page.keyboard.type(` ${long}`, { delay: 60 })
  const crashed = page.waitForEvent('crash', { timeout: 30_000 })
  // This test's own browser ends its pages by signal. The protocol's `Page.crash` goes through the crash
  // handler first, and on CI's runners the page was not gone three minutes later (2027-01-01).
  const { processInfo } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo')
  const pages = processInfo.filter((p) => p.type === 'renderer' && p.id > 1)
  expect(pages.length).toBeGreaterThan(0)
  for (const p of pages) process.kill(p.id, 'SIGKILL')
  await crashed
  const next = await context.newPage()
  await openApp(next)
  await expect.poll(() => copies(next), { timeout: 30_000 }).toBe(0)
  const back = (await body(request, p))!
  // About 4 seconds of typing at 60 ms a key; the last second (17 keys, three words) may be gone.
  expect(back).toContain('end word0 word1 word2 word3 word4 word5')
  const typed = back.slice(source.length, -1) // its last key may be a space
  expect(long.startsWith(typed)).toBe(true)
  expect(back).toBe(`${source.slice(0, -1)} ${typed}\n`)
  expect(await readNote(request, p.replace('.md', ' (restored).md'))).toBeNull()
})

test.describe('words that were in the note before its page was gone do not come back into it, whatever became of it', () => {
  const START = 'Start of it.\n\nThe last line.\n'
  const TYPED = 'Start of it.\n\nThe last line. And these words.\n'
  /** Type a sentence and leave in the same turn; the save sent then is in the file, and nobody was there to hear it. */
  const leave = async (context: BrowserContext, request: APIRequestContext, how: 'close' | 'elsewhere', p: string): Promise<void> => {
    const page = await context.newPage()
    await openApp(page)
    await openAt(page, p)
    await page.keyboard.type(' And these words.', { delay: 15 })
    if (how === 'close') {
      page.on('dialog', (d) => { void d.accept() })
      const gone = page.waitForEvent('close')
      await page.close({ runBeforeUnload: true })
      await gone
    } else { await page.goto('about:blank'); await page.close() }
    await expect.poll(() => body(request, p), { timeout: 30_000 }).toBe(TYPED)
  }
  /** The next page in the same browser, once it has dealt with what the one before left. */
  const next = async (context: BrowserContext, request: APIRequestContext, p: string, want: string | null) => {
    const page = await context.newPage()
    await openApp(page)
    await settledAs(page, request, p, want)
    await page.close()
  }
  for (const [what, name, now] of [
    ['they were taken out', 'Taken out', START],
    ['the line was written on', 'Written on', 'Start of it.\n\nThe last line. And these words. And more of them.\n'],
    ['a line was put below', 'One more line', `${TYPED}\nA line below.\n`],
    ['all of it was written anew', 'Anew', 'All of it is new.\n'],
  ] as const) {
    test(`${what} elsewhere`, async ({ context, request }) => {
      for (const how of ['close', 'elsewhere'] as const) {
        const p = await make(request, `${name} ${how}`, START)
        await leave(context, request, how, p)
        expect((await request.put(notePath(p), { data: { content: now } })).ok()).toBe(true)
        await next(context, request, p, now)
      }
    })
  }
  test('the note was deleted elsewhere', async ({ context, request }) => {
    const p = await make(request, 'Deleted', START)
    await leave(context, request, 'close', p)
    expect((await request.delete(notePath(p))).ok()).toBe(true)
    await next(context, request, p, null)
  })
  test('the note was renamed elsewhere', async ({ context, request }) => {
    const p = await make(request, 'Old name', START)
    await leave(context, request, 'close', p)
    const to = `New name ${STAMP}.md`
    made.push(to)
    expect((await request.post('/api/notes-v2/move', { data: { from: p, to } })).ok()).toBe(true)
    await next(context, request, p, null)
    expect(await body(request, to)).toBe(TYPED)
  })
})

for (const rest of [0, 900]) {
  test(`the note got its title for a name, the answer was lost, and someone made a note at the name it had: each note has its own words (left ${rest} ms after the last key)`, async ({ page, request }) => {
    await openApp(page)
    await page.locator('.sidebar-nav a[href^="/notes"]').first().click()
    const created = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/notes')
    await page.getByTitle('New note', { exact: true }).click()
    const from: string = (await (await created).json()).path
    await expect(editor(page)).toBeFocused({ timeout: 30_000 })
    const to = `Named after ${rest} ${STAMP}.md`
    made.push(from, to)
    // The server moves the note; the page never hears of it.
    await page.route('**/api/notes-v2/move', async (route) => { await route.fetch() })
    await page.keyboard.type(to.replace('.md', ''), { delay: 15 })
    await expect.poll(() => readNote(request, from), { timeout: 30_000 }).toBeNull()
    await expect.poll(() => readNote(request, to), { timeout: 30_000 }).not.toBeNull()
    await make(request, 'Taken', 'Someone else wrote this.\n', from)
    await page.keyboard.press('Enter')
    await page.keyboard.type('Then these words too.', { delay: 15 })
    // Half a second is the pause a save waits for: at 900 ms one is out, to the name that is someone else's now.
    if (rest) await page.waitForTimeout(rest)
    await page.reload()
    await expect.poll(() => copies(page), { timeout: 30_000 }).toBe(0)
    await expect.poll(async () => (await body(request, to))?.match(/Then these words too\./g)?.length, { timeout: 30_000 }).toBe(1)
    expect(await body(request, from)).toBe('Someone else wrote this.\n')
    for (const p of [from, to]) expect(await readNote(request, p.replace('.md', ' (restored).md')), 'no second note').toBeNull()
  })
}
