/**
 * The Organize panel's lines start at one left edge (experiment threads_organize;
 * web/src/components/org/ThreadOrganizeRun.tsx, web/src/styles/thread-organize.css). A look at the
 * panel at 1440 px (2026-12-23) found its head standing about 20 px right of the heading "Merges":
 * the head kept the room of a check mark that was no longer drawn.
 *
 * The class: every line of the panel (its head, each line of the result and of the merges) starts at
 * the panel's left edge inside its padding with the first thing it draws: a mark, a word or a key. A
 * mark takes room only where one is drawn. Read after a press that asked an agent (the head marked),
 * then with the merges open (no mark), and after the Undo of the merge. Made-up garden threads; the
 * press's answer is made up at the page's network, the merge is one the server really made.
 * ORGANIZE_EDGE_SHOTS=<dir> is where the picture goes.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Allotment one edge ${STAMP}`
const SHOTS = process.env.ORGANIZE_EDGE_SHOTS ?? 'test-results/thread-organize-one-edge'
const V: View = { width: 1440, height: 900, theme: 'light' }
const FLAGS = [...PROD, 'threads_compact', 'threads_organize']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true }
const T = { pond: 'th-0e1c10000000', one: 'th-0e1d30000000', two: 'th-0e1d40000000' }
const TITLE = { [T.pond]: 'Pond liner', [T.one]: 'Compost bins turning schedule', [T.two]: 'Compost bins turning by hand' }

const made: string[] = []
let lead = ''
let releaseServer: RestoreServerFlags | undefined

test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Allotment work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const now = Date.now()
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  let n = 0
  const q = (min: number, asked: string, said: string, seen: boolean) => ({ id: `tm-0e10${(++n).toString(16).padStart(6, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true, answer: { text: said, at: ago(min - 1), part: true }, ...(seen ? { readAt: ago(min - 2) } : {}) })
  const thread = (id: string, messages: unknown[]) => ({ id, title: TITLE[id]!, titled: true, state: 'answered', createdAt: ago(690), updatedAt: ago(90), messages })
  // One subject told twice (the one pair a merge run proposes), its answers not read yet: one he has read all of
  // is closed by Walnut at the turn's end. And a card no run touches.
  const seed = [
    thread(T.pond, [q(280, 'Is the liner sound?', 'The liner has one small tear, patched today.', false)]),
    thread(T.one, [q(190, 'When are the compost bins turned?', 'Every second Monday.', false)]),
    thread(T.two, [q(180, 'Who turns the compost bins?', 'The Monday crew turns them.', false)]),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: seed }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads?: unknown[] }).threads?.length ?? 0, { timeout: 30_000 }).toBe(seed.length)
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const panel = (page: Page) => page.getByTestId('org-rail').getByTestId('thread-organize-panel')

/**
 * Every line of the panel, with how far right of the panel's left edge (inside its border and
 * padding) the first thing it draws starts (px): a mark's box, a word, a key.
 */
const linesOf = (page: Page) => panel(page).evaluate((box) => {
  const cs = getComputedStyle(box)
  const edge = box.getBoundingClientRect().left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft)
  const r1 = (n: number) => Math.round(n * 10) / 10
  const drawn = (el: Element): number[] => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2 || getComputedStyle(el).visibility === 'hidden') return []
    // A mark's box with something in it, a key, a picture: its own box. Words: where their first letter stands.
    if (el.matches('.org-organize-step-mark')) return el.childElementCount ? [r.left] : []
    if (el.matches('button, svg, .wn-spinner')) return [r.left]
    const out: number[] = []
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim()) { const range = document.createRange(); range.selectNodeContents(n); const t = range.getClientRects()[0]; if (t) out.push(t.left) } else if (n.nodeType === Node.ELEMENT_NODE) out.push(...drawn(n as Element))
    }
    return out
  }
  const name = (el: Element) => el.getAttribute('data-testid') ?? String(el.className).split(' ')[0] ?? el.tagName
  // The lines: the head, and each line of every other part of the panel.
  const lines: Element[] = []
  for (const part of Array.from(box.children)) {
    // A row of its own: the head, and the agents a message did not reach with their Retry beside them.
    if (part.matches('.org-organize-panel-head, .org-organize-step-undelivered')) lines.push(part)
    else if (part.children.length && !part.matches('button')) lines.push(...Array.from(part.children).flatMap((line) => (line.matches('ul, ol') ? Array.from(line.children) : [line])))
    else lines.push(part)
  }
  return lines.map((line) => {
    const starts = drawn(line)
    return { line: name(line), words: (line.textContent ?? '').trim().slice(0, 40), by: starts.length ? r1(Math.min(...starts) - edge) : null }
  }).filter((l) => l.by !== null)
})

async function oneEdge(page: Page, when: string, least: number): Promise<void> {
  await framesDrawn(page, 6)
  const lines = await linesOf(page)
  console.log(`[thread-organize-one-edge] ${when}: ${JSON.stringify(lines)}`)
  expect(lines.length, `${when}: the panel's lines were read`).toBeGreaterThanOrEqual(least)
  const off = lines.filter((l) => Math.abs(l.by!) > 1)
  expect.soft(off, `${when}: every line of the panel starts at its left edge with the first thing it draws`).toEqual([])
}

test('every line of the Organize panel starts at one left edge: after a press, with a merge listed, and after its Undo', async ({ page, request }) => {
  await preparePage(page, V, FLAGS)
  await page.route('**/api/v1/org/organize/run', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ action: 'all', result: { agents: 2, cards: 5, unreached: [{ task: 'plot-3', title: 'Orchard plan', why: 'stopped' }], sent: [{ task: lead, title: PROJECT, session: 's-1', cards: 3 }], failed: [{ task: 'plot-2', title: 'South bed plan', error: 'The session did not take the message.' }], at: new Date().toISOString() } }) }))
  await send(request, 'patch', `/api/v1/tasks/${lead}/threads/${T.one}`, { merge_into: T.two, left_open: 'none' })
  await openLead(page, PROJECT, T.pond)
  const menu = page.getByTestId('thread-organize-menu')
  const open = async () => {
    await page.getByTestId('org-rail').getByTestId('thread-organize-key').click()
    await expect(menu.getByTestId('thread-organize-row').first()).toBeVisible({ timeout: 30_000 })
  }
  await open()
  await menu.getByTestId('thread-organize-run-all').click()
  await page.getByRole('dialog', { name: 'Run all four?' }).getByRole('button', { name: 'Send' }).click()
  await expect(panel(page)).toHaveAttribute('data-phase', 'done', { timeout: 120_000 })
  const head = panel(page).getByTestId('thread-organize-head')
  await expect(head).toContainText('Asked 1 agent about 3 cards')
  await oneEdge(page, 'a press answered', 3)
  await panel(page).getByTestId('thread-organize-panel-close').click()
  await open()
  await menu.getByTestId('thread-organize-merges-row').click()
  const pair = panel(page).getByTestId('thread-organize-pair')
  await expect(pair).toHaveCount(1, { timeout: 30_000 })
  await expect(panel(page).locator('.org-organize-step-mark'), 'no room kept for a mark').toHaveCount(0)
  await oneEdge(page, 'a merge listed', 2)
  await pair.getByTestId('thread-organize-merge-undo').click()
  await expect(pair).toHaveCount(0, { timeout: 30_000 })
  await oneEdge(page, 'the merge undone', 2)
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  const r = (await panel(page).boundingBox())!
  await page.screenshot({ path: `${SHOTS}/1440-organize-after-undo.png`, clip: { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(1280, r.width + 16), height: Math.min(r.height + 16, V.height - Math.max(0, r.y - 8)) } })
  expect(test.info().errors, 'see the soft failures above').toEqual([])
})
