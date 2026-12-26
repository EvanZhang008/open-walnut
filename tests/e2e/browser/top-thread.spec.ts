/**
 * The first thread above the chat (experiment top_thread, web/src/components/org/TopThread.tsx;
 * 2026-11-20, the user: "Only one type, is just called thread ... right now thread has 16, but topp
 * only has 1, not right, I think top only show one but will show how many left, but thread will
 * show all ... also top can be hide, and when hide people can also have a button show it").
 *
 *  0. While the side bar shows those Threads, the top above the chat draws none of them again
 *     (2026-11-23, the user: "两处都改"); hiding the side bar brings the top back, showing it takes it away.
 *  1. A VP with five threads for him (two need him, three to read): above its chat the top shows
 *     "1 / 5", 5 being the header's count and the Threads list's, and its first card is the
 *     Threads list's first, one that needs him. › and ‹ step to the list's next one and back. Its
 *     Snooze menu stays in the window.
 *     A new thread that needs him sorts in ahead: the thread on show stays on show ("2 / 6").
 *  2. He replies in the top card: the words are filed in that thread, which leaves the list (his
 *     reply makes it the node's move), so the next takes its place ("2 / 5") and the header reads 5.
 *  3. The ×: one line, "5 threads (2 need you) · Show"; still hidden after a reload; Show brings it back.
 *  3b. A card whose words run past the top's room: the cut block fades at its end, and Show all
 *     (or a click on its title) opens it whole in the Threads view beside the chat, scrolled to and
 *     marked, and the top goes; back in the top it keeps its bound height. With the Threads
 *     in their groups (brief_off), the card's top, its title first, sits at the top of the pane,
 *     never its middle, also from the pane scrolled far down (2026-11-21, a review on his data:
 *     Show all landed mid-card, the title out of sight, once wholly above the view).
 *  4. A task with Threads on and a letter to answer, in a Home column: the letter (not a thread)
 *     still shows in the strip, the thread under it. The switch off: today's strip alone.
 *  5. With threads_layers on, a card above the chat whose thread hangs under another carries "Parent:
 *     <parent>"; the parent is no card for him, and the Threads pane is closed: a click on the title
 *     opens the pane on the parent's card, in view and marked (as the chat's thread line does).
 * The fixture is shared: this file makes its own project, tasks and letter, and puts the flags back.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { fadedOverFirstLine } from './top-word-fade'
import { nodeSays } from './thread-reply-card-helpers'
import { PARENT_LABEL } from '../../../src/core/org/thread-card-words'
import { choiceOptions } from '../../helpers/choice-card'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Top ${STAMP}`
const made: string[] = []
const ids = { lead: '', leadSid: '', needs: [] as string[], read: [] as string[], task: '', taskSid: '', taskThread: '' }
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`
const REPLY = `Ship it on Monday ${STAMP}`
/**
 * The switches only the page reads (the top of the chat, and actions shown everywhere; brief_off for
 * how the Threads list draws its groups) are pinned on each page (page-flags.ts), never written to
 * the shared server: two spec files in one run share one server, and this file's write turned the
 * Threads list of org-threads.spec.ts to its groups mid-test (review round 3: the pair failed).
 */
const PAGE_FLAGS = ['top_thread', 'action_needed_everywhere'] as const
/** The hold on threads_layers the Parent line test takes (server-flags.ts): the server's move route reads it, and specs beside this one hold it too. */
let releaseLayers: RestoreServerFlags | undefined
let cwd = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ video: 'on', viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function post<T>(request: APIRequestContext, url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request.post(url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function patch(request: APIRequestContext, url: string, data: unknown, sid?: string): Promise<void> {
  const res = await request.patch(url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

async function startSession(request: APIRequestContext, taskId: string, message = 'snapshot-clean-turn:Started.'): Promise<string> {
  await post(request, '/api/sessions/quick-start', { cwd, message, taskId })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${taskId}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return sid
}

/** A thread the node opened that waits on him (as its session does with thread_create). */
async function needsThread(request: APIRequestContext, node: string, sid: string, title: string): Promise<string> {
  // The spec opens several asks on one node: each says it is a decision of its own (thread-supersede.ts).
  const why = { user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes.', separate_reason: 'Each card here is a decision of its own.', options: choiceOptions('The first one', 'The second one') }
  const { thread } = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${node}/threads/open`, { title, text: `${title}? Both were priced this week: the first costs less, the second lasts twice as long.`, state: 'needs', from: 'node', ...why }, sid)
  await patch(request, `/api/v1/tasks/${node}/threads/${thread.id}`, { reply: `${title}: pick one. Both were priced this week: the first costs less, the second lasts twice as long.`, state: 'needs', ...why }, sid)
  return thread.id
}

/** His request, answered by the node: something to read. */
async function readThread(request: APIRequestContext, node: string, title: string): Promise<string> {
  const { thread } = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${node}/threads`, { text: `${title}, how does it stand?` })
  await nodeSays(request, node, thread.id, { title, reply: `${title}: done, the notes are in.`, state: 'answered' })
  return thread.id
}

/**
 * Open the lead's detail. Its side bar opens on the Threads, unless he hid it: the hidden side bar is
 * kept for the node (OrgNodeDetail.tsx `node.railHidden`, since fe120da0d6), over a reload too.
 */
async function openLead(page: Page, rail: 'shown' | 'hidden' = 'shown'): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(PROJECT)
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if (rail === 'hidden') {
    await expect(detail.getByTestId('org-rail-toggle')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('org-rail')).toHaveCount(0)
    return
  }
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
}

const topOf = (scope: Locator | Page) => scope.getByTestId('top-thread')
const paneCards = (page: Page) => page.getByTestId('org-rail').locator('[data-testid="org-thread-list"][data-show="open"] > [data-testid="org-thread"]')

/** How far a card's top sits under the top of the pane that scrolls it (negative: above it). */
async function gapUnderTop(card: Locator): Promise<number> {
  return card.evaluate((el) => {
    let s: HTMLElement | null = el.parentElement
    while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement
    const top = s ? s.getBoundingClientRect().top : 0
    return Math.round(el.getBoundingClientRect().top - top)
  })
}

async function expectTopAtTop(card: Locator): Promise<void> {
  await expect.poll(() => gapUnderTop(card), { timeout: 5_000 }).toBeGreaterThanOrEqual(0)
  // Settled there, not drifting on: at the pane's top, its head in sight.
  await card.page().waitForTimeout(800)
  const gap = await gapUnderTop(card)
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(24)
  await expect(card.getByTestId('org-thread-head')).toBeInViewport()
}

async function shot(page: Page, name: string, scope?: Locator): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await (scope ?? page).screenshot({ path: `${SHOTS}/top-thread-${name}.png` })
}

async function keepVideo(page: Page, name: string): Promise<void> {
  const video = page.video()
  await page.close()
  // saveAs waits for the recording to be finished (a copy of path() right after close is cut short).
  if (video) await video.saveAs(`${SHOTS}/top-thread-${name}.webm`)
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks, threads and settings: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  cwd = `${fixtureRoot}/projects/walnut`
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Side work ${STAMP}`, `More work ${STAMP}`]) {
    made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.leadSid = await startSession(request, ids.lead)
  // Oldest first. What needs him is one group, the newest first whether he decides or reads (2026-12-23), so the two
  // that ask him are made last and lead the list.
  for (const title of ['Soil test', 'Seed order', 'Greenhouse vents']) ids.read.push(await readThread(request, ids.lead, `${title} ${STAMP}`))
  for (const title of ['Trays or pots', 'Release the Mac app']) ids.needs.push(await needsThread(request, ids.lead, ids.leadSid, `${title} ${STAMP}`))

  // A task with Threads on, a letter to answer and one thread to read.
  ids.task = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Lease terms ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.task)
  await patch(request, `/api/tasks/${ids.task}`, { threads_on: true })
  ids.taskSid = await startSession(request, ids.task, `Lease ready ${STAMP}`)
  ids.taskThread = await readThread(request, ids.task, `Lease draft ${STAMP}`)
  const sent = await request.post('/api/v1/human-inbox', {
    headers: { 'x-walnut-caller-sid': ids.taskSid },
    data: { subject: `Sign the lease ${STAMP}?`, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'Pick one. Both choices were tested and cost the same; the work waits on this pick.', actions: [{ id: 'sign', label: 'Sign it' }, { id: 'wait', label: 'Not yet' }] },
  })
  expect(sent.status(), await sent.text()).toBe(201)
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.user_status?.actions ?? []).map((a: { kind: string }) => a.kind).join(','), { timeout: 60_000 }).toContain('letter')
})

test.afterAll(async ({ request }) => {
  await releaseLayers?.(request)
  for (const id of made) await removeTask(request, id)
})

test('on a VP: the top is the Threads list\'s first, steps through all of them, takes a reply, and hides', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, PAGE_FLAGS)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)

  // 1. The side bar shows the Threads: the top above the chat draws none of them again (2026-11-23,
  // the user, on one question drawn beside the chat and above it: "两处都改").
  const chat = page.getByTestId('org-chat')
  const top = topOf(chat)
  await expect(page.getByTestId('org-pill-threads')).toHaveAttribute('data-threads', '5', { timeout: 30_000 })
  await expect(paneCards(page)).toHaveCount(5)
  const paneIds = await paneCards(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
  // The newest first, whatever each asks of him.
  expect(paneIds).toEqual([...ids.needs].reverse().concat([...ids.read].reverse()))
  await expect(chat.getByTestId('session-top')).toHaveCount(0)
  await expect(top).toHaveCount(0)
  await shot(page, '0-beside', page.getByTestId('org-detail'))
  // The side bar hidden: "1 / 5", the header's count, the Threads list's count; the first is the
  // list's first, one that needs him.
  const toggle = page.getByTestId('org-detail').getByTestId('org-rail-toggle')
  await toggle.click()
  await expect(page.getByTestId('org-rail')).toHaveCount(0)
  await expect(top.getByTestId('top-thread-pos')).toHaveText('1 / 5', { timeout: 30_000 })
  await expect(top).toHaveAttribute('data-thread-id', paneIds[0]!)
  await expect(top.getByTestId('org-thread')).toHaveAttribute('data-state', 'needs')
  await expect(top.getByTestId('top-thread-left')).toHaveText('4 more')
  await expect(top.getByTestId('top-thread-prev')).toBeDisabled()
  await shot(page, '1-top', page.getByTestId('org-detail'))

  // › steps to the list's next one, ‹ back.
  await top.getByTestId('top-thread-next').click()
  await expect(top.getByTestId('top-thread-pos')).toHaveText('2 / 5')
  await expect(top).toHaveAttribute('data-thread-id', paneIds[1]!)
  for (let i = 3; i <= 5; i++) await top.getByTestId('top-thread-next').click()
  await expect(top.getByTestId('top-thread-pos')).toHaveText('5 / 5')
  await expect(top).toHaveAttribute('data-thread-id', paneIds[4]!)
  await expect(top.getByTestId('org-thread')).toHaveAttribute('data-state', 'answered')
  await expect(top.getByTestId('top-thread-next')).toBeDisabled()
  for (let i = 4; i >= 1; i--) await top.getByTestId('top-thread-prev').click()
  await expect(top.getByTestId('top-thread-pos')).toHaveText('1 / 5')
  await expect(top).toHaveAttribute('data-thread-id', paneIds[0]!)

  // Its Snooze menu opens inside the window and closes again.
  await top.getByTestId('org-thread-snooze').click()
  const menu = page.getByTestId('org-thread-snooze-menu')
  await expect(menu).toBeVisible()
  const box = (await menu.boundingBox())!
  const vp = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width)
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height)
  await shot(page, '2-snooze-menu')
  await top.getByTestId('org-thread-snooze').click()
  await expect(menu).toHaveCount(0)

  // A new one that needs him sorts in ahead: the thread on show stays on show, now "2 / 6".
  const late = await needsThread(request, ids.lead, ids.leadSid, `Late question ${STAMP}`)
  await expect(page.getByTestId('org-pill-threads')).toHaveAttribute('data-threads', '6', { timeout: 30_000 })
  await expect(top.getByTestId('top-thread-pos')).toHaveText('2 / 6')
  await expect(top).toHaveAttribute('data-thread-id', paneIds[0]!)

  // 2. He replies in the top card, typing as a person does.
  const replied = paneIds[0]!
  const follow = top.getByTestId('org-thread-follow-open')
  if (await follow.isVisible()) await follow.click()
  await top.getByTestId('org-thread-follow-input').click()
  await page.keyboard.type(REPLY, { delay: 15 })
  await top.getByTestId('org-thread-follow-send').click()
  await expect.poll(async () => {
    const r = await request.get(`/api/v1/tasks/${ids.lead}/threads/${replied}`)
    return ((await r.json()) as { thread?: { messages: Array<{ text: string }> } }).thread?.messages.map((m) => m.text).at(-1)
  }, { timeout: 30_000 }).toBe(REPLY)
  // It is the node's move now: it leaves the list, and the next takes its place.
  await expect(top.getByTestId('top-thread-pos')).toHaveText('2 / 5', { timeout: 30_000 })
  await expect(top).toHaveAttribute('data-thread-id', paneIds[1]!)
  await expect(page.getByTestId('org-pill-threads')).toHaveAttribute('data-threads', '5')
  await shot(page, '3-replied', page.getByTestId('org-detail'))

  // 3. The ×: one line that counts them; kept over a reload; Show brings it back.
  await top.getByTestId('top-thread-hide').click()
  await expect(top).toHaveAttribute('data-hidden', 'true')
  await expect(top.getByTestId('top-thread-count')).toHaveText('5 threads (2 need you)')
  // It names the first question that waits on him, in the one line (2026-11-23).
  await expect(top.getByTestId('top-thread-hidden-title')).toBeVisible()
  await shot(page, '4-hidden', page.getByTestId('org-detail'))
  await page.reload()
  await page.waitForLoadState('networkidle')
  // The side bar stays hidden over the reload, so the lead opens again without it (2026-11-26: the
  // spec still asked for the Threads side bar here, which the kept hide of fe120da0d6 never shows).
  if (!(await page.getByTestId('org-detail').isVisible())) await openLead(page, 'hidden')
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(PROJECT))
  const again = topOf(page.getByTestId('org-chat'))
  await expect(again).toHaveAttribute('data-hidden', 'true', { timeout: 30_000 })
  await again.getByTestId('top-thread-show').click()
  // A fresh load starts on the first.
  await expect(again.getByTestId('top-thread-pos')).toHaveText('1 / 5')
  await expect(again).toHaveAttribute('data-thread-id', late)
  await shot(page, '5-shown-again', page.getByTestId('org-detail'))
  // The side bar shown again: its Threads list leads with the new one, and the top goes.
  await page.getByTestId('org-detail').getByTestId('org-rail-toggle').click()
  await expect(paneCards(page).first()).toHaveAttribute('data-thread-id', late, { timeout: 15_000 })
  await expect(paneCards(page)).toHaveCount(5)
  await expect(again).toHaveCount(0)
  expect(pageErrors).toEqual([])
  await keepVideo(page, 'vp')
})

test('a card cut off in the top fades at its end, and Show all opens it whole in the Threads view', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  // A list long enough to scroll far down in, made first: the newest card leads it, and the top shows that one.
  for (let i = 1; i <= 10; i++) await readThread(request, ids.lead, `Shed shelf ${i} ${STAMP}`)
  // The spec opens several asks on one node: each says it is a decision of its own (thread-supersede.ts).
  const why = { user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes.', separate_reason: 'Each card here is a decision of its own.', options: choiceOptions('The first one', 'The second one') }
  const title = `Long field notes ${STAMP}`
  const { thread } = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads/open`, { title, text: `${title}? Both were priced this week: the first costs less, the second lasts twice as long.`, state: 'needs', from: 'node', ...why }, ids.leadSid)
  // Well under the summary's cap (THREAD_REPLY_MAX), so the Threads view holds every word of it.
  const long = Array.from({ length: 30 }, (_, i) => `Bed ${i + 1}: soil turned, seedlings up.`).join('\n\n')
  await patch(request, `/api/v1/tasks/${ids.lead}/threads/${thread.id}`, { reply: `${long}\n\nWhich bed gets the beans?`, state: 'needs', ...why }, ids.leadSid)
  // The Threads in their groups.
  await pinPageFlags(page, [...PAGE_FLAGS, 'brief_off'])
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const detail = page.getByTestId('org-detail')
  const top = topOf(page.getByTestId('org-chat'))
  const rail = page.getByTestId('org-rail')
  const toggle = detail.getByTestId('org-rail-toggle')
  // The side bar shows the Threads, so the top waits for it to be hidden (2026-11-23, "两处都改").
  await expect(rail.getByTestId('org-thread').first()).toBeVisible({ timeout: 30_000 })
  await expect(top).toHaveCount(0)
  await toggle.click()
  await expect(top).toHaveAttribute('data-thread-id', thread.id, { timeout: 30_000 })
  const room = (await top.boundingBox())!
  // Its words are cut: the block fades at its end, and the bar offers Show all.
  await expect(top.locator('[data-clipped="true"]').first()).toBeVisible()
  const mask = await top.locator('[data-clipped="true"]').first().evaluate((el) => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage)
  expect(mask).toContain('linear-gradient')
  // Never over the first line of its words (top-word-fade.ts).
  await expect.poll(() => fadedOverFirstLine(top)).toEqual([])
  await expect(top.getByTestId('top-thread-whole')).toBeVisible()
  await shot(page, '8-clipped', detail)
  // Show all: the side bar opens on the Threads, brings the card into view and marks it; the top,
  // whose card is now beside the chat, goes.
  await top.getByTestId('top-thread-whole').click()
  const inRail = rail.locator(`[data-testid="org-thread"][data-thread-id="${thread.id}"]`)
  await expect(inRail).toHaveAttribute('data-focused', 'true', { timeout: 10_000 })
  await expect(inRail).toBeInViewport()
  // Its top at the pane's top: the card is taller than the pane, so a centred one hid its title.
  expect((await inRail.boundingBox())!.height).toBeGreaterThan((await rail.boundingBox())!.height)
  await expectTopAtTop(inRail)
  await expect(inRail.getByTestId('org-thread-reply')).toContainText('Bed 30')
  await expect(top).toHaveCount(0)
  await shot(page, '9-show-all', detail)
  // The pane scrolled far down (Done's cards under it), then the side bar hidden: the top comes back,
  // and a click on its title opens the side bar again on that card, its top at the pane's top. The
  // side bar is drawn anew when it opens, so this no longer starts from the scrolled pane: while the
  // side bar shows the Threads the top draws none (2026-11-23), and a click from far down in an open
  // pane has no top card to come from.
  await expect(inRail).not.toHaveAttribute('data-focused', 'true', { timeout: 10_000 })
  await rail.getByTestId('org-thread').last().evaluate((el) => {
    let s: HTMLElement | null = el.parentElement
    while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement
    if (!s) throw new Error('the Threads pane does not scroll')
    s.scrollTop = s.scrollHeight
  })
  await toggle.click()
  await expect(top).toHaveAttribute('data-thread-id', thread.id, { timeout: 15_000 })
  // Back in the top, the card keeps its bound height, never folded into nothing nor grown.
  await expect(top.getByTestId('org-thread-messages')).toHaveCount(0)
  await expect(top.getByTestId('org-thread-reply')).toBeVisible()
  const after = (await top.boundingBox())!
  expect(Math.abs(after.height - room.height)).toBeLessThanOrEqual(2)
  // Scrolled to its end, the block no longer fades.
  await top.locator('[data-clipped="true"]').first().evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(top.getByTestId('org-thread-reply')).not.toHaveAttribute('data-clipped', 'true')
  await top.getByTestId('org-thread-head').click()
  await expect(inRail).toHaveAttribute('data-focused', 'true', { timeout: 10_000 })
  await expectTopAtTop(inRail)
  await expect(top).toHaveCount(0)
  await shot(page, '9b-show-all-from-done', detail)
  await patch(request, `/api/v1/tasks/${ids.lead}/threads/${thread.id}`, { close: 'acked' })
  expect(pageErrors).toEqual([])
  await keepVideo(page, 'show-all')
})

test('a task with Threads on: its letter still shows above its thread; the switch off shows today\'s strip', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  // Turned off below on this page only (page-flags.ts set), as Settings tells a page.
  const flags = await pinPageFlags(page, PAGE_FLAGS)
  // Room for both: in a shorter chat the letter gives way to the card's choices (snug, top-thread.css).
  await page.setViewportSize({ width: 1440, height: 1300 })
  await isolateUiPrefs(page)
  await seedColumns(page, [ids.taskSid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.taskSid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const strip = panel.getByTestId('session-action-needed')
  await expect(strip.locator('[data-testid="action-item"][data-kind="letter"]')).toBeVisible({ timeout: 30_000 })
  const top = topOf(panel)
  await expect(top.getByTestId('top-thread-pos')).toHaveText('1 / 1')
  await expect(top).toHaveAttribute('data-thread-id', ids.taskThread)
  // The letter leads, the thread under it.
  const [s, t] = [(await strip.boundingBox())!, (await top.boundingBox())!]
  expect(s.y).toBeLessThan(t.y)
  await shot(page, '6-task-on', panel)
  // Its Threads view open beside the chat shows the thread: the top draws it no more, card or line,
  // and the letter no thread holds stays (2026-11-23: the same card in the view and above the chat).
  await panel.getByTestId('session-threads-chip').click()
  await expect(panel.getByTestId('session-threads-pane').getByTestId('org-thread').first()).toBeVisible({ timeout: 30_000 })
  await expect(top).toHaveCount(0, { timeout: 15_000 })
  await expect(strip.locator('[data-testid="action-item"][data-kind="letter"]')).toBeVisible()
  await panel.getByTestId('session-threads-chip').click()
  await expect(top).toHaveAttribute('data-thread-id', ids.taskThread, { timeout: 15_000 })

  await flags.set({ top_thread: false })
  await expect(top).toHaveCount(0, { timeout: 30_000 })
  await expect(strip.locator('[data-testid="action-item"][data-kind="letter"]')).toBeVisible()
  // Today's strip alone, in the same room above the chat (a third of it at most, 2026-11-23).
  await expect(panel.getByTestId('session-top')).toHaveClass(/\bis-strip-only\b/)
  await shot(page, '7-task-off', panel)
  expect(pageErrors).toEqual([])
  await keepVideo(page, 'task')
})

test('a branch card above the chat: its "Parent:" title opens the closed Threads pane on the parent\'s card', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, PAGE_FLAGS)
  releaseLayers = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { threads_layers: true })
  // A parent in progress (nothing for him, so no card above the chat) and a branch of it waiting on him.
  const parentTitle = `Plan the shed roof ${STAMP}`
  const { thread: parent } = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads`, { text: `${parentTitle}, how does it stand?` })
  await nodeSays(request, ids.lead, parent.id, { title: parentTitle, reply: `${parentTitle}: under way.`, state: 'working' })
  const branch = await needsThread(request, ids.lead, ids.leadSid, `Roof tiles or sheet ${STAMP}`)
  // The lead's agent groups it, as in use: the line names the lead, with its Undo.
  await patch(request, `/api/v1/tasks/${ids.lead}/threads/${branch}`, { branch_of: parent.id }, ids.leadSid)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const top = topOf(page.getByTestId('org-chat'))
  const rail = page.getByTestId('org-rail')
  // The Threads pane closed: the top above the chat shows the cards for him; step to the branch.
  const toggle = page.getByTestId('org-detail').getByTestId('org-rail-toggle')
  if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click()
  await expect(rail).toHaveCount(0)
  await expect(top).toBeVisible({ timeout: 30_000 })
  for (let k = 0; k < 8 && (await top.getAttribute('data-thread-id')) !== branch; k++) {
    await top.getByTestId('top-thread-next').click()
    await expect(top.getByTestId('top-thread-pos')).toContainText(`${k + 2} /`)
  }
  await expect(top).toHaveAttribute('data-thread-id', branch)
  const line = top.getByTestId('org-thread-parent-line')
  await expect(line).toHaveText(`${PARENT_LABEL}: ${parentTitle} \u00b7 grouped by ${PROJECT} VP \u00b7 Undo`)
  await shot(page, '10-part-of', page.getByTestId('org-detail'))
  // The parent is no card on the top: the click opens the Threads pane, on the parent's card, in view and marked.
  await line.getByTestId('org-thread-parent-link').click()
  await expect(rail).toBeVisible({ timeout: 15_000 })
  const inRail = rail.locator(`[data-testid="org-thread"][data-thread-id="${parent.id}"]`)
  await expect(inRail).toBeVisible({ timeout: 15_000 })
  await expect(inRail).toHaveAttribute('data-focused', 'true', { timeout: 10_000 })
  await expect(inRail).toBeInViewport()
  await shot(page, '11-part-of-opened', page.getByTestId('org-detail'))
  await patch(request, `/api/v1/tasks/${ids.lead}/threads/${branch}`, { close: 'acked' })
  await patch(request, `/api/v1/tasks/${ids.lead}/threads/${parent.id}`, { close: 'acked' })
  await releaseLayers?.(request)
  releaseLayers = undefined
  expect(pageErrors).toEqual([])
  await keepVideo(page, 'part-of')
})
