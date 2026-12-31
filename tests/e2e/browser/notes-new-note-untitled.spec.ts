/**
 * New note makes the note at once, and its name follows the title written into it.
 *
 * New note must create the file immediately, with a default file name standing in as the
 * title until one is written. Until 2026-11-11 it showed an empty "note name" input first.
 *
 * Now: the click creates `Untitled.md` (or the next free `Untitled N.md`) in the vault root
 * or the folder it was asked in, opens it with the caret in the editor, and once the first
 * line settles the file is renamed to it (web/src/components/notes/note-auto-name.ts),
 * in place: the same editor keeps the caret and whatever is typed next lands in the
 * renamed file, never in a revived Untitled one. A title another note has gets a number;
 * a name the user gives in the tree ends the following.
 *
 * The unit halves: tests/web/note-auto-name.test.ts (names, titles, when to rename) and
 * tests/web/note-rename-in-place.test.ts (the open note moves without reopening).
 * Real clicks and keys only. Runs in both engines: Chromium by default, WebKit with
 * `PW_WEBKIT=1 ... --project=webkit` (the Mac app's engine).
 */
import { mkdirSync } from 'node:fs'
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'

test.setTimeout(120_000)
test.describe.configure({ mode: 'serial' })

const SHOTS = '/tmp/notes-new-note-untitled'
const STAMP = Date.now().toString(36)
/** Every note path a test may have made, removed after each test. */
const made = new Set<string>()

const notePath = (p: string) => `/api/notes-v2/content/${encodeURI(p)}`

async function readNote(request: APIRequestContext, p: string): Promise<string | null> {
  const r = await request.get(notePath(p))
  return r.ok() ? (await r.json()).content as string : null
}

async function openNotes(page: Page): Promise<void> {
  const url = test.info().project.use.baseURL
  if (!url) throw new Error('The fixture server URL is missing')
  await page.setContent(`<a href="${url}">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  await page.locator('.sidebar-nav a[href^="/notes"]').first().click()
  await expect(page.locator('.notes-tree-panel').first()).toBeVisible({ timeout: 60_000 })
}

/** Click New note (`click`) and return the path the server made. */
async function newNote(page: Page, click: () => Promise<void>): Promise<string> {
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/notes')
  await click()
  const res = await created
  expect(res.status()).toBe(201)
  const p: string = (await res.json()).path
  made.add(p)
  return p
}

const editor = (page: Page) => page.locator('.notes-editor-pane .notes-editor .tiptap').first()
const treeRow = (page: Page, p: string) => page.locator(`.notes-tree-body .notes-tree-file[data-node-path="${p}"]`)
const openPath = (page: Page) => new URL(page.url()).searchParams.get('path')

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  const engine = page.context().browser()?.browserType().name() ?? 'browser'
  await page.locator('.notes-split-view').first().screenshot({ path: `${SHOTS}/${engine}-${name}.png`, scale: 'css' })
}

const pageErrors: string[] = []
test.beforeEach(async ({ page }) => {
  pageErrors.length = 0
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  await page.setViewportSize({ width: 1280, height: 800 })
})
test.afterEach(async ({ request }) => {
  for (const p of made) await request.delete(notePath(p))
  made.clear()
  expect(pageErrors, 'browser errors').toEqual([])
})

test('New note opens an Untitled note at once, ready to type, and the file takes its title', async ({ page, request }) => {
  await openNotes(page)
  const untitled = await newNote(page, () => page.getByTitle('New note', { exact: true }).click())
  expect(untitled).toMatch(/^Untitled( \d+)?\.md$/)
  // No name step: no input in the tree, the note is open with the caret in it.
  await expect(page.getByPlaceholder('note name', { exact: true })).toHaveCount(0)
  await expect(editor(page)).toBeFocused()
  await expect(treeRow(page, untitled)).toBeVisible()
  expect(await readNote(request, untitled), 'on disk before a word is typed').not.toBeNull()
  await shot(page, '1-untitled-open')

  const title = `Weekly sync ${STAMP}`
  const renamed = `${title}.md`
  made.add(renamed)
  await page.keyboard.type(`# ${title}`, { delay: 15 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('Agenda', { delay: 15 })
  await expect.poll(() => readNote(request, renamed), { timeout: 20_000 }).toContain('Agenda')
  expect(await readNote(request, untitled), 'the Untitled file is gone, not copied').toBeNull()
  await expect(treeRow(page, renamed)).toBeVisible()
  await expect(treeRow(page, renamed)).toHaveClass(/selected/)
  await expect.poll(() => openPath(page)).toBe(renamed)
  // The same editor carries on: still focused, and the next words land in the renamed file.
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type(' and notes', { delay: 15 })
  await expect.poll(() => readNote(request, renamed), { timeout: 15_000 }).toContain('Agenda and notes')
  await test.step('keys pressed before the server answered are the first letters of the new note', async () => {
    let go = () => {}
    let held = Promise.resolve()
    const hold = () => { held = new Promise<void>((resolve) => { go = resolve }) }
    const wait = async (route: import('@playwright/test').Route) => { await held; await route.fallback().catch(() => { /* the page went meanwhile */ }) }
    const isNew = (url: URL) => url.pathname === '/api/v1/notes' || /^\/api\/notes-v2\/content\/(Untitled|Quick)/.test(url.pathname)
    await page.route(isNew, wait)
    const ways: Array<{ what: string; press: () => Promise<void>; words: string; at: string }> = [
      { what: 'New note', press: () => page.getByTitle('New note', { exact: true }).click(), words: `Early bird ${STAMP}`, at: `Early bird ${STAMP}.md` },
      { what: 'Create in the palette', words: 'first words', at: `Quick capture ${STAMP}.md`, press: async () => {
        await page.keyboard.press('ControlOrMeta+k')
        await page.locator('.notes-cmdk input').fill(`Quick capture ${STAMP}`)
        await page.locator('.notes-cmdk-create').click()
      } },
      { what: 'Create in the [[ list', words: 'linked words', at: `Quick link ${STAMP}.md`, press: async () => {
        await page.keyboard.press('Enter')
        await page.keyboard.type(`[[Quick link ${STAMP}`)
        await expect(page.locator('.notes-wikilink-create')).toHaveAttribute('data-active', 'true')
        await page.keyboard.press('Enter')
      } },
    ]
    for (const { what, press, words, at } of ways) {
      made.add(at)
      hold()
      await press()
      await page.keyboard.type(words)
      await expect.soft(editor(page), `${what}: every letter, with no answer yet`).toHaveText(words)
      go()
      await expect.poll(() => readNote(request, at), { message: `${what}: saved`, timeout: 20_000 }).toContain(words)
      expect((await readNote(request, at))!.match(new RegExp(words, 'g')), `${what}: once`).toHaveLength(1)
    }

    for (const { what, words, at } of ways) expect((await readNote(request, at))!.match(new RegExp(words, 'g')), `${what}: still once`).toHaveLength(1)

    // The name was taken a moment ago: the words go along to the next number, never into that note.
    hold()
    const post = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/notes')
    await page.getByTitle('New note', { exact: true }).click()
    const wanted: string = (await post).postDataJSON().path
    await page.keyboard.type(`Second bird ${STAMP}`)
    made.add(wanted).add(`Second bird ${STAMP}.md`)
    expect((await request.post('/api/v1/notes', { data: { path: wanted, content: 'Someone else was here.\n' } })).status()).toBe(201)
    go()
    await expect.poll(() => readNote(request, `Second bird ${STAMP}.md`), { timeout: 20_000 }).toContain(`Second bird ${STAMP}`)
    expect((await readNote(request, wanted))!.replace(/^---[\s\S]*?---\n/, '')).toBe('Someone else was here.\n')
    expect((await request.delete(notePath(wanted))).ok()).toBe(true)

    // Each of these loses words in its own way: all are looked at, whichever fails.
    const soft = expect.configure({ soft: true })
    await test.step('a letter typed before the new editor had its first tick is saved, with no other key after it', async () => {
      const at = `Quick key ${STAMP}.md`
      made.add(at)
      await page.keyboard.press('ControlOrMeta+k')
      await page.locator('.notes-cmdk input').fill(`Quick key ${STAMP}`)
      await expect(page.locator('.notes-cmdk-create')).toBeVisible()
      // A busy page: a key comes before the timers that are due. The editor counts itself as made in one.
      await page.evaluate(() => {
        const real = window.setTimeout
        const due: Array<() => void> = []
        window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => (ms ? real(fn, ms, ...rest) : (due.push(fn), 0))) as typeof window.setTimeout
        ;(window as unknown as { __tick: () => void }).__tick = () => { window.setTimeout = real; due.splice(0).forEach((fn) => fn()) }
      })
      await page.locator('.notes-cmdk-create').click()
      await expect.poll(() => openPath(page)).toBe(at)
      await expect(editor(page)).toBeFocused()
      await page.keyboard.press('q')
      await expect(editor(page)).toHaveText('q')
      await page.evaluate(() => (window as unknown as { __tick: () => void }).__tick())
      await soft.poll(() => readNote(request, at), { timeout: 20_000 }).toMatch(/q\s*$/)
    })

    await test.step('words that come in the frame of the press itself are all in the note, with an editor kept ready and without', async () => {
      const asked: string[] = []
      const note = (r: import('@playwright/test').Request) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/notes') asked.push(r.postDataJSON().path) }
      page.on('request', note)
      // The second press comes before the page is idle again, so its note has no editor waiting for it.
      // Every letter is a key first, as from a keyboard: a change with no key before it is the editor's own.
      const words = [`Same frame ${STAMP}`, `Same frame again ${STAMP}`]
      await expect(page.locator('[data-editor-ahead="ready"]')).toHaveCount(1)
      const kept = await page.evaluate(async (texts) => {
        const kept: boolean[] = []
        for (const text of texts) {
          document.querySelector<HTMLElement>('button[title="New note"]')!.click()
          await null // the page's answer to the press, and nothing later: no timer, no frame
          kept.push(document.activeElement!.closest('[data-editor-ahead="taken"]') !== null)
          for (const key of text) {
            if (document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))) document.execCommand('insertText', false, key)
          }
        }
        return kept
      }, words)
      expect(kept, 'typed into the editor kept ready, then into one made in the press').toEqual([true, false])
      await soft(editor(page)).toHaveText(words[1]!)
      await expect.poll(() => asked.length).toBe(2)
      page.off('request', note)
      const at = [asked[0]!, `${words[1]}.md`]
      at.forEach((p) => made.add(p))
      for (const k of [0, 1]) await soft.poll(async () => (await readNote(request, at[k]!))?.replace(/^---[\s\S]*?---\n/, '').trim(), { timeout: 20_000 }).toBe(words[k])
      expect((await request.delete(notePath(at[0]!))).ok()).toBe(true)
    })

    const tab = (label: string) => page.locator('.notes-tab-strip .notes-tab').filter({ has: page.locator('.notes-tab-label', { hasText: label }) }).first()
    /** The note stays open in its own tab, and another one is opened beside it. */
    const elsewhere = async () => {
      await page.getByRole('button', { name: 'New tab', exact: true }).click()
      await page.locator('.notes-cmdk input').fill(`Second bird ${STAMP}`)
      await page.locator('.notes-cmdk-item:not(.notes-cmdk-create)').filter({ hasText: `Second bird ${STAMP}` }).first().click()
      await expect.poll(() => openPath(page)).toBe(`Second bird ${STAMP}.md`)
    }
    await test.step('left and opened again before it was read, a note that was there keeps its text', async () => {
      const there = `Quick ask ${STAMP}.md`
      made.add(there)
      expect((await request.post('/api/v1/notes', { data: { path: there, content: 'A page of text.\n' } })).status()).toBe(201)
      hold()
      await page.keyboard.press('ControlOrMeta+k')
      await page.locator('.notes-cmdk input').fill(`Quick ask ${STAMP}?`)
      await page.locator('.notes-cmdk-create').click()
      await page.keyboard.type('first words')
      await elsewhere()
      await tab(`Quick ask ${STAMP}`).click()
      await expect(editor(page)).toHaveText('first words')
      await editor(page).click()
      await page.keyboard.press('End')
      await page.keyboard.type(', and more')
      await soft(page.locator('.notes-save-status.saving'), 'it says that they are not saved yet').toBeVisible()
      go()
      await soft.poll(() => readNote(request, there), { timeout: 20_000 }).toContain('first words, and more')
      soft(await readNote(request, there)).toContain('A page of text.')
      await soft(editor(page)).toContainText('A page of text.')
    })

    await test.step('left before its name was found taken, its words go to the next number too', async () => {
      hold()
      const asked = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/notes')
      const given = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/notes' && r.status() === 201)
      await page.getByTitle('New note', { exact: true }).click()
      const taken: string = (await asked).postDataJSON().path
      // The name is one a note had that was deleted a moment ago: none of its text comes back.
      await soft(editor(page)).toHaveText('')
      await page.keyboard.type('Third bird')
      expect((await request.post('/api/v1/notes', { data: { path: taken, content: 'Someone else was here.\n' } })).status()).toBe(201)
      await elsewhere()
      go()
      const next: string = (await (await given).json()).path
      made.add(taken).add(next)
      await soft.poll(() => readNote(request, next), { timeout: 20_000 }).toContain('Third bird')
      soft((await readNote(request, taken))!.replace(/^---[\s\S]*?---\n/, '')).toBe('Someone else was here.\n')
      await soft(tab(next.replace(/\.md$/, '')), 'its tab goes along').toBeVisible()
      for (const p of [taken, next]) expect((await request.delete(notePath(p))).ok()).toBe(true)
    })

    await test.step('the page goes while the write is out: the next one brings the words back', async () => {
      hold()
      const asked = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/notes')
      await page.getByTitle('New note', { exact: true }).click()
      const lost: string = (await asked).postDataJSON().path
      made.add(lost)
      await page.keyboard.type('Fourth bird')
      await soft(page.locator('.notes-save-status.saving')).toBeVisible()
      await soft.poll(() => page.evaluate(() => new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('walnut-unsaved-notes')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const all = open.result.transaction('copies').objectStore('copies').getAll()
          all.onsuccess = () => { open.result.close(); resolve(JSON.stringify(all.result)) }
          all.onerror = () => reject(all.error)
        }
      }))).toContain('Fourth bird')
      await page.unroute(isNew, wait)
      await page.reload()
      go()
      await soft.poll(() => readNote(request, lost), { timeout: 30_000 }).toContain('Fourth bird')
      await request.delete(notePath(lost))
    })
  })
  // Give a stray save to the old path its chance: it must never come.
  await page.waitForTimeout(1500)
  expect(await readNote(request, untitled), 'no save brought the Untitled file back').toBeNull()
  await shot(page, '2-renamed-after-title')
})

test('a title another note has gets the next number, and that note is untouched', async ({ page, request }) => {
  const title = `Plan ${STAMP}`
  const taken = `${title}.md`
  made.add(taken)
  const seeded = await request.post('/api/v1/notes', { data: { path: taken, content: 'the other note\n' } })
  expect(seeded.status()).toBe(201)
  await openNotes(page)
  await newNote(page, () => page.getByTitle('New note', { exact: true }).click())
  await expect(editor(page)).toBeFocused()
  const numbered = `${title} 1.md`
  made.add(numbered)
  await page.keyboard.type(`# ${title}`, { delay: 15 })
  await expect.poll(() => readNote(request, numbered), { timeout: 20_000 }).toContain(`# ${title}`)
  expect(await readNote(request, taken)).toContain('the other note')
  await expect(treeRow(page, numbered)).toBeVisible()

  const soft = expect.configure({ soft: true })
  const text = async (p: string) => (await readNote(request, p))?.replace(/^---[\s\S]*?---\n/, '')
  await test.step('the write fails without saying why, and another note has the name: the words get a name of their own', async () => {
    const asked: string[] = []
    const isWrite = (url: URL) => url.pathname === '/api/v1/notes'
    let typed = () => {} // the answer waits for the words: its dialog takes the keys that come after it
    const words = `Fifth bird ${STAMP}`
    const allTyped = new Promise<void>((resolve) => { typed = resolve })
    await page.route(isWrite, async (route) => {
      if (route.request().method() !== 'POST') { await route.fallback(); return }
      asked.push(route.request().postDataJSON().path)
      if (asked.length > 1) { await route.fallback(); return }
      made.add(asked[0]!)
      expect((await request.post('/api/v1/notes', { data: { path: asked[0], content: 'Someone else was here.\n' } })).status()).toBe(201)
      await allTyped
      await route.fulfill({ status: 500, json: { error: 'broken' } })
    })
    made.add(`${words}.md`)
    await page.getByTitle('New note', { exact: true }).click()
    await page.keyboard.type(words)
    await expect(editor(page)).toHaveText(words)
    typed()
    await page.getByRole('button', { name: 'OK', exact: true }).click()
    await soft.poll(() => text(`${words}.md`), { timeout: 20_000 }).toContain(words)
    soft(await text(asked[0]!)).toBe('Someone else was here.\n')
    await page.unroute(isWrite)
    expect((await request.delete(notePath(asked[0]!))).ok()).toBe(true)
  })

  await test.step('the list is behind: New note takes neither the name of the note open nor one whose words are still held', async () => {
    const open = await newNote(page, () => page.getByTitle('New note', { exact: true }).click())
    await expect(treeRow(page, open)).toBeVisible()
    // The row is drawn before the file is written: read it once the server has it.
    await expect.poll(async () => (await request.get(notePath(open))).ok()).toBe(true)
    const now = await (await request.get(notePath(open))).json()
    expect((await request.put(notePath(open), { data: { content: `${now.content}Someone else wrote here.\n`, expectedHash: now.contentHash } })).ok()).toBe(true)
    await expect(editor(page)).toHaveText('Someone else wrote here.')
    const listed = await (await request.get('/api/notes-v2')).text()
    const held = Array.from({ length: 50 }, (_, n) => (n ? `Untitled ${n}.md` : 'Untitled.md')).find((p) => !listed.includes(`"${p}"`))!
    await page.evaluate((p) => sessionStorage.setItem('walnut.notes.held-drafts', JSON.stringify({ [p]: { md: 'Deleted words', base: 'Deleted', hash: 'gone' } })), held)
    await page.reload()
    await expect(editor(page)).toHaveText('Someone else wrote here.')
    await page.route((url) => url.pathname === '/api/notes-v2', async (route) => {
      const answer = await route.fetch()
      const { tree } = await answer.json() as { tree: Array<{ path: string }> }
      await route.fulfill({ response: answer, json: { tree: tree.filter((node) => node.path !== open) } })
    })
    const other = `Sixth bird ${STAMP}.md`
    made.add(other)
    expect((await request.post('/api/v1/notes', { data: { path: other, content: 'Another page.\n' } })).status()).toBe(201)
    await expect(treeRow(page, other)).toBeVisible()
    await expect(treeRow(page, open)).toHaveCount(0)
    const next = await newNote(page, () => page.getByTitle('New note', { exact: true }).click())
    soft([open, held]).not.toContain(next)
    await soft(editor(page)).toHaveText('')
    soft(await text(open)).toBe('Someone else wrote here.\n')
    for (const p of [open, next]) await request.delete(notePath(p))
  })
})

test('New note from a folder\'s menu makes it in that folder', async ({ page, request }) => {
  const folder = `nn-folder-${STAMP}`
  expect((await request.post('/api/notes-v2/folder', { data: { path: folder } })).ok()).toBe(true)
  try {
    await openNotes(page)
    const row = page.locator(`.notes-tree-folder[data-node-path="${folder}"]`).first()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.click({ button: 'right' })
    const inFolder = await newNote(page, () => page.locator('.notes-context-menu').getByRole('button', { name: 'New note', exact: true }).click())
    expect(inFolder).toBe(`${folder}/Untitled.md`)
    await expect(editor(page)).toBeFocused()
    await expect(treeRow(page, inFolder)).toBeVisible()
    const named = `${folder}/Inside ${STAMP}.md`
    made.add(named)
    await page.keyboard.type(`Inside ${STAMP}`, { delay: 15 })
    await expect.poll(() => readNote(request, named), { timeout: 20_000 }).toContain(`Inside ${STAMP}`)
  } finally {
    for (const p of made) await request.delete(notePath(p))
    made.clear()
    await request.delete(`/api/notes-v2/folder/${encodeURIComponent(folder)}`)
  }
})

test('a name given in the tree ends the following: a later title edit keeps it', async ({ page, request }) => {
  await openNotes(page)
  const untitled = await newNote(page, () => page.getByTitle('New note', { exact: true }).click())
  await expect(editor(page)).toBeFocused()
  const chosen = `Chosen ${STAMP}`
  made.add(`${chosen}.md`)
  await treeRow(page, untitled).click({ button: 'right' })
  await page.locator('.notes-context-menu').getByRole('button', { name: 'Rename', exact: true }).click()
  const input = page.locator('.notes-tree-inline-input')
  await expect(input).toBeFocused()
  await input.fill(chosen)
  await input.press('Enter')
  await expect(treeRow(page, `${chosen}.md`)).toBeVisible({ timeout: 15_000 })
  await editor(page).click()
  await page.keyboard.type(`# Something else ${STAMP}`, { delay: 15 })
  await expect.poll(() => readNote(request, `${chosen}.md`), { timeout: 15_000 }).toContain('Something else')
  // Past the save and the settle time: still the chosen name.
  await page.waitForTimeout(2500)
  expect(await readNote(request, `${chosen}.md`)).toContain('Something else')
  expect(await readNote(request, `Something else ${STAMP}.md`)).toBeNull()
})

test('renamed in the tree right after typing, and typed on while the move is out: every word is at the new name', async ({ page, request }) => {
  await openNotes(page)
  const untitled = await newNote(page, () => page.getByTitle('New note', { exact: true }).click())
  await expect(editor(page)).toBeFocused()
  const chosen = `Moved ${STAMP}`
  made.add(`${chosen}.md`)
  // The move waits, as in a slow moment of the server.
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/notes-v2/move', async (route) => { await gate; await route.fallback() })
  await treeRow(page, untitled).click({ button: 'right' })
  await page.locator('.notes-context-menu').getByRole('button', { name: 'Rename', exact: true }).click()
  // Typed under the open rename box: unsaved when Enter sends the move.
  await editor(page).evaluate((el) => (el as HTMLElement & { editor: { commands: { insertContent: (t: string) => void } } }).editor.commands.insertContent('Before the move'))
  const input = page.locator('.notes-tree-inline-input')
  await input.fill(chosen)
  const moving = page.waitForRequest('**/api/notes-v2/move')
  await input.press('Enter')
  await moving
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' and during it', { delay: 15 })
  release()
  await expect(treeRow(page, `${chosen}.md`)).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => readNote(request, `${chosen}.md`), { timeout: 15_000 }).toContain('Before the move and during it')
  await expect(editor(page)).toContainText('Before the move and during it')
  expect(await readNote(request, untitled), 'nothing made the old file again').toBeNull()
})

test('New note never takes the name a note is being renamed from: the words of each stay in its own file', async ({ page, request }) => {
  await openNotes(page)
  const text = async (p: string) => (await readNote(request, p))?.replace(/^---[\s\S]*?---\n/, '').trim()
  const press = () => page.getByTitle('New note', { exact: true }).click()
  const title = `Leaving ${STAMP}`
  made.add(`${title}.md`)
  // The server moves the file at once, and its answer is late.
  let answer!: () => void
  const late = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/api/notes-v2/move', async (route) => {
    const moved = await route.fetch()
    await late
    await route.fulfill({ response: moved })
  }, { times: 1 })
  const first = await newNote(page, press)
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type(title)
  await expect.poll(() => text(`${title}.md`), { timeout: 20_000 }).toBe(title)

  const second = await newNote(page, press)
  await expect(treeRow(page, second)).toBeVisible()
  await expect(treeRow(page, first), 'the list has no such note any more').toHaveCount(0)
  const third = await newNote(page, press)
  expect.soft(third).not.toBe(first)
  await expect(editor(page)).toBeFocused()
  const words = `Arriving ${STAMP}`
  made.add(`${words}.md`)
  await page.keyboard.type(words)
  await expect(editor(page)).toHaveText(words)
  answer()
  await expect.poll(() => text(`${words}.md`), { timeout: 20_000 }).toBe(words)
  expect(await text(`${title}.md`)).toBe(title)
  await expect.poll(() => openPath(page)).toBe(`${words}.md`)
})
