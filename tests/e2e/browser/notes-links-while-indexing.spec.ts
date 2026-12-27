/**
 * A [[link]] written with a note's title, while the server indexes the notes.
 *
 * Its list of notes then comes from the files, with no titles, so the link's note is not in it
 * (2026-12-26: the link was drawn as "no note here", a click opened an empty page, and the words typed
 * there made a second note of that name; the link stayed so after the index was whole). The link is
 * drawn as any other, a press on it makes nothing and opens its note once the index is whole, and a
 * link to a name no note has is drawn as missing from then on, in the page that was open all along.
 *
 * The list of a build is stood in for at the page's edge; the end of the build is the server's own.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { editor, notesTestHooks, notePath, openApp, ownPrefs, readNote, uniqueStamp } from './notes-gone-helpers'

test.setTimeout(120_000)
const { made, folders } = notesTestHooks()

async function setUp(page: Page, request: APIRequestContext) {
  const stamp = uniqueStamp()
  const titled = `links-${stamp}/plan-1.md`
  const from = `Links from ${stamp}.md`
  const title = `Pruning plan ${stamp}`
  const nowhere = `No such note ${stamp}`
  for (const p of [titled, from, `${title}.md`, `${nowhere}.md`]) made.add(p)
  folders.add(`links-${stamp}`)
  expect((await request.put(notePath(titled), { data: { content: `---\ntitle: ${title}\n---\nThe words of the plan.\n` } })).ok()).toBe(true)
  expect((await request.put(notePath(from), { data: { content: `See [[${title}]] and [[${nowhere}]].\n` } })).ok()).toBe(true)
  await expect.poll(async () => (await (await request.get('/api/notes-v2/list')).json()).notes.some((n: { title: string }) => n.title === title), { timeout: 20_000 }).toBe(true)

  const index = { building: true, lists: 0 }
  await page.route('**/api/notes-v2/list*', async (route) => {
    index.lists += 1
    if (!index.building) return route.continue()
    const body = await (await route.fetch()).json() as { notes: Array<{ name: string; title: string; path: string }> }
    return route.fulfill({ json: { ...body, notes: body.notes.map((n) => ({ ...n, id: '', title: n.name })), unfinished: 'indexing' } })
  })
  await ownPrefs(page, {})
  await openApp(page)
  await page.goto(`/notes?path=${encodeURIComponent(from)}`)
  await expect(editor(page)).toContainText('See')
  const link = (target: string) => editor(page).locator(`.notes-wikilink-ref[data-wikilink-target="${target}"]`)
  await expect.poll(() => index.lists).toBeGreaterThan(0)
  const endBuild = async () => {
    index.building = false
    expect((await request.post('/api/notes-v2/index/rebuild')).ok()).toBe(true)
  }
  /** Another build: the page learns of it when it asks for the list again, as it does when the palette opens. */
  const buildAgain = async () => {
    index.building = true
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.locator('.notes-cmdk')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.notes-cmdk')).toHaveCount(0)
  }
  const at = () => new URL(page.url()).searchParams.get('path')
  return { titled, from, title, nowhere, link, endBuild, buildAgain, at }
}

test('while the notes are indexed no link and no [[ list makes a note of a name it cannot know, and both are right once they are', async ({ page, request }) => {
  const s = await setUp(page, request)
  const missing = /notes-wikilink-missing/
  const list = page.locator('.notes-wikilink-panel')

  await test.step('no link is drawn as missing', async () => {
    for (const target of [s.title, s.nowhere]) {
      await expect(s.link(target)).toBeVisible()
      await expect(s.link(target)).not.toHaveClass(missing)
    }
  })
  await test.step('the [[ list offers no new note', async () => {
    await editor(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(` [[${s.title}`)
    await expect(list).toContainText('Indexing notes…')
    await expect(list.locator('.notes-wikilink-create')).toHaveCount(0)
  })
  await test.step('the index is whole: the open list has the note, and the links of the open page are drawn again', async () => {
    await s.endBuild()
    await expect(list.locator('.notes-wikilink-item')).toContainText(s.titled.slice(0, -'.md'.length), { timeout: 30_000 })
    await expect(list.locator('.notes-wikilink-create')).toHaveCount(0)
    await expect(s.link(s.nowhere)).toHaveClass(missing, { timeout: 30_000 })
    await expect(s.link(s.title)).not.toHaveClass(missing)
    await list.locator('.notes-wikilink-item').click()
    await expect(list).toHaveCount(0)
  })
  await test.step('indexed again: a pressed link opens nothing, and its own note once they are', async () => {
    await s.buildAgain()
    await expect(s.link(s.nowhere)).not.toHaveClass(missing, { timeout: 30_000 })
    await s.link(s.title).click()
    await expect(s.link(s.title)).not.toHaveClass(missing)
    expect(s.at()).toBe(s.from)
    await s.endBuild()
    await expect(editor(page)).toContainText('The words of the plan.', { timeout: 30_000 })
    expect(s.at()).toBe(s.titled)
    expect(await readNote(request, `${s.title}.md`)).toBeNull()
  })
  await test.step('a link to a note no one wrote still opens it to write', async () => {
    await page.goBack()
    await expect(s.link(s.nowhere)).toHaveClass(missing, { timeout: 30_000 })
    await s.link(s.nowhere).click()
    await expect.poll(s.at).toBe(`${s.nowhere}.md`)
    await expect(editor(page)).toBeVisible()
  })
})
