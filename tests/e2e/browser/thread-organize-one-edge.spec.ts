/**
 * The Organize panel's lines start at one left edge (experiment threads_organize;
 * web/src/components/org/ThreadOrganizeRun.tsx, web/src/styles/thread-organize.css). A look at the
 * result of a run at 1440 px (2026-12-23) found that after a merge was undone the head and the step's row ("Merge threads on one subject") stood about 20 px right of the
 * heading "Merges": the head and every step kept the room of a check mark that was no longer drawn.
 *
 * The class: every line of the panel (its head, each step's row, each line of the result and of the
 * merges) starts at the panel's left edge inside its padding with the first thing it draws: a mark,
 * a word or a key. A mark takes room only where one is drawn. The one line that may start further
 * right is a step with no mark in a list where another step has one: it starts where those rows'
 * names start. Read after the run (a merge made, the head and the step marked) and after its
 * Undo (nothing marked). Made-up garden threads; the test server makes no model call, so the run's
 * answer is made up at the page's network over a merge the server really made.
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
 * padding) the first thing it draws starts (px): a mark's box, a word, a key. `after`: a step with no
 * mark in a list that keeps the marks' column, which starts where the names of that list start.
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
  // The lines: the head, each step, and each line of every other part of the panel.
  const lines: Element[] = []
  for (const part of Array.from(box.children)) {
    if (part.matches('.org-organize-panel-head')) lines.push(part)
    else if (part.matches('.org-organize-steps')) lines.push(...Array.from(part.children))
    else if (part.children.length && !part.matches('button')) lines.push(...Array.from(part.children).flatMap((line) => (line.matches('ul, ol') ? Array.from(line.children) : [line])))
    else lines.push(part)
  }
  return lines.map((line) => {
    const starts = drawn(line)
    const after = line.matches('.org-organize-steps[data-marks] > .org-organize-step') && !line.querySelector('.org-organize-step-mark')?.childElementCount
    return { line: name(line), words: (line.textContent ?? '').trim().slice(0, 40), by: starts.length ? r1(Math.min(...starts) - edge) : null, after }
  }).filter((l) => l.by !== null)
})

async function oneEdge(page: Page, when: string): Promise<void> {
  await framesDrawn(page, 6)
  const lines = await linesOf(page)
  console.log(`[thread-organize-one-edge] ${when}: ${JSON.stringify(lines)}`)
  expect(lines.length, `${when}: the panel's lines were read`).toBeGreaterThanOrEqual(3)
  const off = lines.filter((l) => !l.after && Math.abs(l.by!) > 1)
  expect.soft(off, `${when}: every line of the panel starts at its left edge with the first thing it draws`).toEqual([])
}

test('every line of the Organize panel starts at one left edge: after a run that merged, and after its Undo', async ({ page, request }) => {
  await preparePage(page, V, FLAGS)
  // The read that says SURE is the model's: here the pair the preview counts is merged through the route a session uses.
  await page.route('**/api/v1/org/organize/run', async (route) => {
    const asked = (await (await route.fetch()).json()) as { result: { proposals: Array<{ from: { id: string; title: string }; into: { id: string; title: string } }>; read: number } }
    const p = asked.result.proposals[0]!
    const res = await request.post('/api/v1/org/organize/merges/apply', { data: { node: lead, from: p.from.id, into: p.into.id } })
    expect(res.ok(), await res.text()).toBe(true)
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...asked, result: { merged: [{ from: p.from.id, into: p.into.id, title: p.from.title, intoTitle: p.into.title, at: new Date().toISOString() }], proposals: [], kept: [], read: asked.result.read } }) })
  })
  await openLead(page, PROJECT, T.pond)
  await page.getByTestId('org-rail').getByTestId('thread-organize-key').click()
  const menu = page.getByTestId('thread-organize-menu')
  await expect(menu.getByTestId('thread-organize-row').first()).toBeVisible({ timeout: 30_000 })
  await menu.locator('[data-organize-row="merge"]').getByTestId('thread-organize-run').click()
  await expect(menu).toHaveCount(0)
  await expect(panel(page)).toHaveAttribute('data-phase', 'done', { timeout: 120_000 })
  const head = panel(page).getByTestId('thread-organize-head')
  const pair = panel(page).getByTestId('thread-organize-pair')
  await expect(pair).toHaveCount(1, { timeout: 30_000 })
  await expect(head).toContainText('Merged 1 pair')
  await oneEdge(page, 'a merge made')
  await pair.getByTestId('thread-organize-merge-undo').click()
  await expect(head).toContainText('Undone: 1 pair is two threads again', { timeout: 30_000 })
  // Nothing of the run stands: no mark on the head or on the step, and no room kept for one.
  await expect(panel(page).locator('.org-organize-step-mark')).toHaveCount(0)
  await oneEdge(page, 'the merge undone')
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  const r = (await panel(page).boundingBox())!
  await page.screenshot({ path: `${SHOTS}/1440-organize-after-undo.png`, clip: { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(1280, r.width + 16), height: Math.min(r.height + 16, V.height - Math.max(0, r.y - 8)) } })
  expect(test.info().errors, 'see the soft failures above').toEqual([])
})
