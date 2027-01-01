/**
 * Only the AI merges, splits and moves threads, and each has one Undo on the card that says who did it
 * (web/src/components/org/ThreadUndoLine.tsx, ThreadParentLine.tsx). A lead's session merges one
 * garden card into another, splits a message out and puts a card under a parent, each through its own
 * write; he presses Undo on the split and the move, at 1440 and at 390 px wide. No line names the two
 * merges into one card, and his unsent words on a card merged away are in the kept card's field. The
 * card's ⋯ menu holds no row that
 * merges, splits or moves. THREAD_UNDO_SHOTS=<dir> is where the pictures go.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { call, undoMerge } from './threads-hold-changes'
import { pinPageFlags } from './page-flags'
import { PROD, openCard, openLead, preparePage, type View } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Allotment undo ${STAMP}`
const SHOTS = process.env.THREAD_UNDO_SHOTS ?? 'test-results/thread-undo-line'
const V: View = { width: 1440, height: 900, theme: 'light' }
/** The card as he has it: its keys at the bottom, his questions as Requests, the list as a tree. */
const FLAGS = [...PROD, 'threads_compact', 'threads_organize', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_layers: true, threads_compact: true, threads_organize: true, threads_kept_by_walnut: true, threads_card_stream: true, threads_box_input: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true }

/** One set of cards a width, so each run starts from what the session did. */
const WIDTHS = [{ width: 1440, height: 900, key: 'a', no: 1 }, { width: 390, height: 844, key: 'b', no: 2 }] as const
const tid = (w: 'a' | 'b', k: string) => `th-0e5${w}${k}`.padEnd(15, '0')
const made: string[] = []
let lead = ''
let leadSid = ''
const splitOut: Record<string, string> = {}
let releaseServer: RestoreServerFlags | undefined

interface Row { id: string; closed?: unknown; branchOf?: { id: string }; messages: Array<{ id: string }>; undoable?: Array<{ kind: string }> }
const rows = async (request: APIRequestContext) => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads?: Row[] }).threads ?? []
const row = async (request: APIRequestContext, id: string) => (await rows(request)).find((t) => t.id === id)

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
  const q = (min: number, asked: string, said: string) => ({ id: `tm-0e50${(++n).toString(16).padStart(6, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true, answer: { text: said, at: ago(min - 1), part: true } })
  const thread = (id: string, title: string, messages: unknown[]) => ({ id, title, titled: true, state: 'answered', createdAt: ago(690), updatedAt: ago(90), messages })
  const seed = WIDTHS.flatMap(({ key: w, no }) => [
    thread(tid(w, '1'), `Fence repair ${no}`, [q(280, 'Is the fence up?', 'Two panels are up, one is left.')]),
    thread(tid(w, '2'), `Fence posts ${no}`, [q(270, 'Are the posts sound?', 'One post is rotten and will be replaced.')]),
    thread(tid(w, '3'), `Pond ${no}`, [q(260, 'What is left at the pond?', 'The liner and the pump.')]),
    thread(tid(w, '4'), `Pond pump ${no}`, [q(250, 'Does the pump run?', 'It runs, a little loud.'), q(240, 'And at night?', 'It is off from ten to six.')]),
    thread(tid(w, '5'), `Seed order ${no}`, [q(230, 'Are the beans ordered?', 'The beans are ordered.'), q(220, 'Who has the shed key?', 'The key hangs by the door.')]),
    thread(tid(w, '6'), `Fence paint ${no}`, [q(210, 'Which green?', 'Moss green, two tins.')]),
    thread(tid(w, '7'), `Gate latch ${no}`, [q(200, 'Does the latch hold?', 'It holds since Monday.')]),
  ])
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  // Each message with its number, as every stored card has it: a merge into a card with none yet writes no message (merge-message.ts).
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: seed }))
  await expect.poll(async () => (await rows(request)).length, { timeout: 60_000 }).toBe(seed.length)
  const sid = leadSid = await startNode(request, lead)
  const url = (id: string) => `/api/v1/tasks/${lead}/threads/${id}`
  for (const { key: w } of WIDTHS) {
    await call(request, 'patch', url(tid(w, '2')), { merge_into: tid(w, '1'), left_open: 'none' }, sid)
    await call(request, 'patch', url(tid(w, '6')), { merge_into: tid(w, '1'), left_open: 'none' }, sid)
    await call(request, 'patch', url(tid(w, '4')), { branch_of: tid(w, '3') }, sid)
    const second = (await row(request, tid(w, '5')))!.messages[1]!.id
    splitOut[w] = (await call<{ thread: { id: string } }>(request, 'post', `${url(tid(w, '5'))}/split`, { message: second }, sid)).thread.id
  }
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** Opened wide (the sidebar leads to the node), then narrowed with the list full screen, as he reads it on a phone. */
async function openAt(page: Page, w: (typeof WIDTHS)[number]): Promise<void> {
  await preparePage(page, V, FLAGS)
  // As he reads a card: no internal id on it (the developer switch, on for a source checkout).
  await pinPageFlags(page, FLAGS, [], { show_hidden_lines: false })
  await openLead(page, PROJECT, tid(w.key, '1'))
  if (w.width === V.width) return
  await page.setViewportSize({ width: w.width, height: w.height })
  await framesDrawn(page, 10)
  await page.getByTestId('org-rail-fullscreen').click()
  await expect(page.getByTestId('org-rail')).toHaveAttribute('data-fullscreen', '1')
  await framesDrawn(page, 10)
}

for (const w of WIDTHS) test(`${w.width} px wide: Undo on what the lead's session merged, moved and split, and no old row in the menu`, async ({ page, request }) => {
  await openAt(page, w)
  const shot = async (card: Locator, name: string) => {
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    // The card as it stands in the window: an element's own picture would scroll it.
    const b = (await card.boundingBox())!
    const y = Math.max(0, b.y)
    await page.screenshot({ path: `${SHOTS}/${name}-${w.width}.png`, clip: { x: Math.max(0, b.x), y, width: Math.min(b.width, w.width - Math.max(0, b.x)), height: Math.min(b.y + b.height, w.height) - y } })
  }
  /** The card's top in view under the list's bar, its pinned name where it rests. */
  const atTop = async (card: Locator) => {
    await card.evaluate((el) => {
      el.scrollIntoView({ block: 'start' })
      let s = el.parentElement
      while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
      if (s) s.scrollTop -= 90
    })
    await framesDrawn(page, 6)
  }
  /** The rows of a wrapped line follow each other, with no blank between, and each link takes the press on its own words. */
  const tight = async (line: Locator) => {
    const at = await line.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const rows = [...new Set(Array.from(range.getClientRects()).filter((r) => r.width > 1).map((r) => Math.round((r.top + r.height / 2) / 6)))].length
      const links = Array.from(el.querySelectorAll('button')).map((b) => { const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b })
      return { rows, height: el.getBoundingClientRect().height, links }
    })
    expect(at.height, `${at.rows} rows of small text`).toBeLessThanOrEqual(at.rows * 26 + 2)
    expect(at.links.every(Boolean), 'each link takes the press on its own words').toBe(true)
  }
  /** Presses the line's Undo: it says what the thread is now, on the same spot, and the server says so too. */
  const undo = async (card: Locator, line: Locator, name: string, said: string | RegExp) => {
    await expect(line).toBeVisible({ timeout: 30_000 })
    await atTop(card)
    await framesDrawn(page, 6)
    const c = (await card.boundingBox())!
    const l = (await line.boundingBox())!
    expect(l.x + l.width, 'the line stays inside the card').toBeLessThanOrEqual(c.x + c.width + 1)
    const head = (await card.getByTestId('org-thread-head').boundingBox())!
    expect(l.y, 'under the title, never over it').toBeGreaterThanOrEqual(head.y + head.height - 1)
    await expect(line, 'no internal id').not.toContainText(/t[hpm]-[0-9a-f]{6}/)
    await tight(line)
    await shot(card, `${name}-before`)
    const top = (await line.boundingBox())!.y
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && /\/threads\/[^/]+\/undo$/.test(new URL(r.url()).pathname))
    await line.getByTestId('org-thread-undo-change').click()
    expect((await answered).status()).toBe(200)
    await expect(line).toHaveAttribute('data-undone', '')
    await expect(line).toHaveText(said)
    await framesDrawn(page, 10)
    await page.screenshot({ path: `${SHOTS}/${name}-view-${w.width}.png` })
    expect(Math.abs((await line.boundingBox())!.y - top), 'the line stays where he pressed').toBeLessThanOrEqual(1)
    await shot(card, `${name}-undone`)
  }

  const into = await openCard(page, tid(w.key, '1'))
  // A merge is one message, handled from the start: it asks nothing, and no line under the title names it. Its Undo is on the merged thread's own row (thread-merged-row.spec.ts).
  // What he is through with is one line in the Request it was said in, which says the word alone, no number. Each merge is a message at its own
  // time: one came after his first question, one after the question it brought, so each of those Requests has its line, of that one message.
  const fold = into.getByTestId('org-request-fold')
  await expect(fold).toHaveCount(2)
  for (const x of await fold.all()) {
    await expect(x).toHaveText(/^\W*Acknowledged\s*$/)
    await expect(x).toHaveAttribute('data-holds', '1')
    await x.getByRole('button', { name: /^Acknowledged$/ }).click()
  }
  // Each reads as plain words: the link as its title.
  const folded = into.getByTestId('org-request-response').filter({ hasText: 'Merged in:' })
  await expect(folded).toHaveCount(2)
  for (const x of await folded.all()) await expect(x).toContainText('Acknowledged')
  for (const x of await folded.all()) expect(await x.innerText()).not.toMatch(/[[\]()]/)
  await folded.first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${SHOTS}/merged-folded-${w.width}.png` })
  await expect(into.getByTestId('org-thread-undo-line')).toHaveCount(0)
  for (const k of ['2', '6']) await undoMerge(request, `/api/v1/tasks/${lead}/threads`, tid(w.key, k), tid(w.key, '1'))
  for (const k of ['2', '6']) expect((await row(request, tid(w.key, k)))?.closed).toBeUndefined()
  expect((await row(request, tid(w.key, '1')))?.messages).toHaveLength(1)

  const child = await openCard(page, tid(w.key, '4'))
  const parent = child.getByTestId('org-thread-parent-line')
  await expect(parent).toContainText('grouped by ')

  // The menu while the card has two replies to combine: Compact alone, nothing that moves the thread.
  await child.getByTestId('org-thread-menu-btn').click()
  const menu = page.getByTestId('org-thread-menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText([/^Compact/])
  await framesDrawn(page, 6)
  await page.screenshot({ path: `${SHOTS}/menu-${w.width}.png` })
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await undo(child, parent, 'move', `No longer under \u201cPond ${w.no}\u201d`)
  expect((await row(request, tid(w.key, '4')))?.branchOf).toBeUndefined()

  const out = await openCard(page, splitOut[w.key]!)
  await expect(out.getByTestId('org-thread-parent-line')).toContainText('split out by ')
  await atTop(out)
  await tight(out.getByTestId('org-thread-parent-line'))
  await shot(out, 'split-before')
  await out.getByTestId('org-thread-undo-change').click()
  // The thread the split made is gone, and its card with it: both questions are on the one they came from.
  await expect(out).toHaveCount(0)
  const home = await openCard(page, tid(w.key, '5'))
  await expect(home.getByTestId('org-thread-entry-ack')).toHaveCount(2)
  await expect(home).toContainText('Who has the shed key?')
  await atTop(home)
  await shot(home, 'split-undone')
  expect((await row(request, tid(w.key, '5')))?.messages).toHaveLength(2)

  // Words he has not sent when the session merges that card away: in the kept card's field, his to send.
  const latch = await openCard(page, tid(w.key, '7'))
  await latch.getByTestId('org-thread-box-reply').click()
  const typed = latch.getByTestId('org-thread-box-reply-field').locator('textarea')
  await typed.fill('Does the hinge need oil?')
  await typed.blur()
  await call(request, 'patch', `/api/v1/tasks/${lead}/threads/${tid(w.key, '7')}`, { merge_into: tid(w.key, '3'), left_open: 'none' }, leadSid)
  const pond = await openCard(page, tid(w.key, '3'))
  await expect(pond.getByTestId('org-thread-box-reply-field').locator('textarea')).toHaveValue('Does the hinge need oil?', { timeout: 30_000 })
  await shot(pond, 'words-follow')
})
