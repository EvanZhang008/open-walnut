/**
 * With a view open beside a session's chat, the chat's send key is on the page and sends.
 *
 * A session's views (Changed, Files, Inbox and the rest: web/src/components/sessions/sessionSplitView.ts)
 * all open in one split, with the chat in its right column. 2026-12-19: a style change that only took
 * a rule out of a sheet left Chromium with no box for the composer's send group once a view was open
 * beside the chat, whichever view it was. The key's style still said it draws, nothing hid it, and
 * nothing could press it. Of the whole browser suite two specs pressed Send beside an open view, both
 * for the Inbox (human-inbox-tab.spec.ts, session-popout-interactive.spec.ts), and no test read that
 * the key is there for each view.
 *
 * So, for each view this spec can open on the fixture: a live session, the view opened beside its
 * chat, every part of the panel that had a box before still has one (box-kept-helpers.ts), and the
 * send key has a box, lies inside the window, is what stands at its own centre, and a press sends
 * what was typed (the words reach the chat and the box empties). The checks of the box
 * come first and say what is missing, so a key that is not there fails at once and not as a click
 * that timed out. The views it cannot open here are named with the reason, and a view added to
 * SessionSplitView that is in neither list fails the first test: the list stays whole.
 *
 * Nothing is route-mocked. The session is a real quick-start session with the fixture's mock CLI
 * behind it, as in human-inbox-tab.spec.ts, so the send is a live write. Threads and the Board belong
 * to a task, so those two start their session on a task of their own (Threads turned on; a lead with
 * one open worker and a written page), made and removed here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { openSessionBoard } from './board-view-helpers'
import { boxesLost, noteBoxes } from './box-kept-helpers'
import { openKebabGroup } from './kebab-group-helpers'
import { sessionComposer } from './session-composer'
import { expectSplitBar, expectSplitLine } from './split-bar'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
/** Provenance header the ops executor sets (src/ops: CALLER_SID_HEADER). */
const CALLER_SID_HEADER = 'x-walnut-caller-sid'
const NONCE = Date.now().toString(36)
const VIEWS_SOURCE = path.resolve(import.meta.dirname, '../../../web/src/components/sessions/sessionSplitView.ts')
const PROJECT = `Send key guard ${NONCE}`
const BOARD_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Board</title></head><body><h1 id="page-heading">Send key guard</h1><p>One page, written by the spec.</p></body></html>'

interface Opened {
  /** What the view is called in the test's name. */
  label: string
  /** The view's own pane in the split's left column, once it is open. */
  pane: string
  /** The view's bar, at the top of that column: it ends on the line under the chat's bar (a bar in two rows: its `line` does). */
  bar: string
  /** For a bar in two rows: the line it draws under its title row, which is the one that meets the chat's. */
  line?: string
  /** Opens the view beside the chat of `sid`'s panel, which is on the page. */
  open: (page: Page, panel: Locator, request: APIRequestContext, sid: string) => Promise<void>
  /** What the session's task must have for the view to be offered; none: a session with no task. */
  needs?: 'threads' | 'board'
  /** A window wide enough that the view opens beside the chat and not in its place. */
  window?: { width: number; height: number }
}

/** The views opened here, by their name in SessionSplitView. */
const OPENED: Record<string, Opened> = {
  inbox: {
    label: 'the Inbox',
    pane: '.session-inbox-pane',
    bar: '.session-inbox-bar',
    open: async (_page, panel, request, sid) => {
      const res = await request.post('/api/v1/human-inbox', {
        headers: { [CALLER_SID_HEADER]: sid },
        data: { subject: `Send key guard ${NONCE}`, type: 'info', user_asked: true, markdown: `## Report\n\nSEND-KEY-GUARD-${NONCE}`, text: `Report (${NONCE}).` },
      })
      expect(res.status(), await res.text()).toBe(201)
      const menu = await openMoreActions(panel)
      await menu.locator('.task-kebab-item').filter({ hasText: /^Inbox/ }).click()
    },
  },
  changed: {
    label: 'Changed',
    pane: '.session-diff-view',
    bar: '.session-diff-toolbar',
    line: '.session-diff-toolbar-break',
    // Changed opens without the chat where the two together would leave it under 720 px
    // (SessionPanel.tsx CHANGED_COLLAPSE_CHAT_BELOW): at 1280 px it does.
    window: { width: 1680, height: 1000 },
    open: async (_page, panel) => { await (await openMoreActions(panel)).getByTestId('session-menu-changed').click() },
  },
  files: {
    label: 'Files',
    pane: '.session-file-explorer',
    bar: '.sfe-tree-head',
    open: async (_page, panel) => { await (await openMoreActions(panel)).getByTestId('session-menu-files').click() },
  },
  threads: {
    label: 'Threads',
    pane: '[data-testid="session-threads-pane"]',
    bar: '.session-threads-bar',
    needs: 'threads',
    window: { width: 1680, height: 1000 },
    open: async (_page, panel) => { await (await openMoreActions(panel)).getByTestId('session-menu-threads').click() },
  },
  board: {
    label: 'the Board',
    pane: '[data-testid="task-board-pane"]',
    bar: '.task-board-bar',
    needs: 'board',
    window: { width: 1680, height: 1000 },
    open: async (page, panel) => { await openSessionBoard(page, panel) },
  },
}

/** The views this spec does not open, each with why. They share the split and the chat column of the ones above. */
const NOT_OPENED_HERE: Record<string, string> = {
  terminal: 'its row shows only where the session\'s host can open a terminal, and this spec starts none',
  code: 'needs a code server on the session\'s host',
  web: 'needs a server the session itself started',
  app: 'needs a plugin App with a session pane',
}

let fixtureRoot = ''
/** The tasks this spec made, the ones to remove first in front. */
const made: string[] = []

// One worker, in the file's order, and each view's case stands alone: a view whose send key is gone
// fails by its own name and does not skip the views after it.
test.describe.configure({ mode: 'default' })

test.beforeAll(async () => {
  ;({ fixtureRoot } = await discoverBrowserFixture(TEST_PORT))
})

/** A real session: quick-start with an empty message boots the mock CLI, which then waits for a message. */
async function startSession(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/sessions/quick-start', { data: { cwd: `${fixtureRoot}/projects/walnut`, message: '' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const { sessionId } = await res.json() as { sessionId?: string }
  expect(sessionId, 'quick-start returned no sessionId').toBeTruthy()
  return sessionId as string
}

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** A real session on a task of its own that has what the view asks: Threads turned on, or a Board (a lead's: one open worker and a written page). */
async function startTaskSession(request: APIRequestContext, needs: 'threads' | 'board'): Promise<string> {
  const lead = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Send key guard ${needs} ${NONCE}`, project: PROJECT, source: 'local' })).task.id
  made.push(lead)
  if (needs === 'threads') {
    const on = await request.patch(`/api/tasks/${lead}`, { data: { threads_on: true } })
    expect(on.ok(), await on.text()).toBe(true)
  }
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started. MOCK_PERSIST_TURNS', taskId: lead })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  if (needs === 'board') {
    const worker = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Send key guard worker ${NONCE}`, project: PROJECT, source: 'local', pinned: false, parent_task_id: lead })).task.id
    made.unshift(worker)
    const put = await request.put(`/api/v1/tasks/${lead}/board`, { data: { html: BOARD_HTML } })
    expect(put.ok(), await put.text()).toBe(true)
  }
  return sid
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

test.afterAll(async ({ request }) => {
  for (const id of made.splice(0)) await removeTask(request, id)
})

/** The session's panel on Home, reached as a saved link is: one document load, then clicks only. */
async function openSession(page: Page, sid: string): Promise<Locator> {
  await isolateUiPrefs(page)
  await page.setContent('<a id="fixture-deep-link">Open the session</a>')
  await page.locator('#fixture-deep-link').evaluate((element, href) => { (element as HTMLAnchorElement).href = href }, `http://localhost:${TEST_PORT}/sessions?id=${sid}`)
  await page.locator('#fixture-deep-link').click()
  await page.waitForLoadState('load')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 30_000 })
  const panel = page.locator(`.session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

async function openMoreActions(panel: Locator): Promise<Locator> {
  await panel.getByRole('button', { name: 'More actions' }).click()
  const menu = panel.page().locator('.task-kebab-menu:visible')
  await expect(menu).toBeVisible({ timeout: 15_000 })
  await openKebabGroup(menu, 'session-kebab-open')
  return menu
}

test('every view a session can open beside its chat is opened here or named with why not', () => {
  const source = fs.readFileSync(VIEWS_SOURCE, 'utf8')
  const union = /export type SessionSplitView =([^;]+);/.exec(source)
  expect(union, 'web/src/components/sessions/sessionSplitView.ts declares SessionSplitView as a union of names').not.toBeNull()
  const views = [...union![1]!.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!).sort()
  expect(views.length, 'the views read from the source').toBeGreaterThan(0)
  const both = Object.keys(OPENED).filter((v) => v in NOT_OPENED_HERE)
  expect(both, 'a view is in one list only').toEqual([])
  expect([...Object.keys(OPENED), ...Object.keys(NOT_OPENED_HERE)].sort(),
    'a view added to SessionSplitView is opened beside a chat in this spec (OPENED), or named with why it cannot be (NOT_OPENED_HERE)').toEqual(views)
})

for (const [view, { label, pane, bar, line, open, needs, window }] of Object.entries(OPENED)) {
  test(`with ${label} open beside the chat, the send key is there and sends`, async ({ page, request }) => {
    // A real CLI spawn and its echo of the message: past the default.
    test.setTimeout(180_000)
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    if (window) await page.setViewportSize(window)
    const sid = needs ? await startTaskSession(request, needs) : await startSession(request)
    const panel = await openSession(page, sid)
    await expect(sessionComposer(panel)).toBeVisible()
    await noteBoxes(panel)
    await open(page, panel, request, sid)

    // The view beside the chat: both columns of the one split.
    const split = panel.locator('.session-panel-split')
    await expect(split, `the split is open (${view})`).toHaveClass(/is-changed-open/, { timeout: 20_000 })
    await expect(split).not.toHaveClass(/is-chat-collapsed/)
    await expect(panel.locator(`.session-panel-diff-col ${pane}`), `the view's pane (${view})`).toBeVisible({ timeout: 20_000 })
    const chatCol = panel.locator('.session-panel-chat-col')
    await expect(chatCol).toBeVisible()

    // One line across the split: the view's bar ends where the chat's bar ends (split-bar.ts).
    const viewBar = panel.locator(`.session-panel-diff-col ${bar}`).first()
    if (line) await expectSplitLine(viewBar, panel.locator(`.session-panel-diff-col ${line}`).first(), label, true)
    else await expectSplitBar(viewBar, label, undefined, true)

    // Every part of the panel that had a box before the view opened, is still on the page and is
    // still drawn by its style, has a box: the send key is one of them, and the fault that took it
    // would take any other child of a query container the same way.
    const boxes = await boxesLost(panel)
    expect(boxes.kept, 'parts of the panel noted before the view opened are still on the page').toBeGreaterThan(0)
    expect(boxes.containersKept, 'a query container is among them (the composer\'s controls row)').toBeGreaterThan(0)
    expect(boxes.lost, `parts of the panel drawn by their style with no box, with ${label} open beside the chat`).toEqual([])

    const words = `Send key guard ${view} ${NONCE}`
    const composer = sessionComposer(panel)
    await expect(composer).toBeVisible()
    await composer.fill(words)

    // The key itself, before any press: a box, inside the window, and nothing over its centre.
    const send = panel.locator('.session-panel-input:not(.tree-split-input) .chat-send-btn-icon')
    await expect(send, 'the composer draws one send key').toHaveCount(1)
    await expect(send).toBeEnabled()
    const told = await send.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      const top = r.width > 0 && r.height > 0 ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null
      const group = el.closest('.chat-send-group')
      return {
        display: cs.display, visibility: cs.visibility, rects: el.getClientRects().length, groupRects: group ? group.getClientRects().length : -1,
        left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
        window: { width: innerWidth, height: innerHeight },
        atCentre: top ? (top === el || el.contains(top) ? 'the send key' : `${top.tagName.toLowerCase()}.${String((top as HTMLElement).className).split(/\s+/).slice(0, 3).join('.')}`) : 'nothing',
      }
    })
    expect(told.display, 'the send key\'s own style draws it').not.toBe('none')
    expect(told.visibility).toBe('visible')
    const noBox = `with ${label} open beside the chat (2026-12-19: a style that draws and no box at all)`
    expect(told.groupRects, `the send key's group has a box ${noBox}`).toBeGreaterThan(0)
    expect(told.rects, `the send key has a box ${noBox}`).toBeGreaterThan(0)
    expect(told.width, 'the send key\'s width').toBeGreaterThan(0)
    expect(told.height, 'the send key\'s height').toBeGreaterThan(0)
    expect(told.left, 'the send key lies inside the window').toBeGreaterThanOrEqual(0)
    expect(told.top).toBeGreaterThanOrEqual(0)
    expect(told.right).toBeLessThanOrEqual(told.window.width)
    expect(told.bottom).toBeLessThanOrEqual(told.window.height)
    expect(told.atCentre, 'what stands at the send key\'s centre').toBe('the send key')

    // And a press sends: the words reach the chat beside the view, and the box empties.
    await expect(split, `the chat is still beside the view (${view})`).not.toHaveClass(/is-chat-collapsed/)
    await send.click({ timeout: 15_000 })
    await expect(chatCol).toContainText(words, { timeout: 30_000 })
    await expect(composer).toHaveValue('')
    // The view stayed open through the send.
    await expect(panel.locator(`.session-panel-diff-col ${pane}`)).toBeVisible()
    expect(pageErrors, 'no page error').toEqual([])
  })
}
