/**
 * One browser, one permission request: a decision taken on ANY surface settles the
 * others in the same frame, without waiting for the server.
 *
 * Regression guarded: a pending permission / AskUserQuestion ask is shown by three
 * surfaces — the session timeline card, the notification rail card and the
 * toast (for a session whose card is not on screen) — and each used to keep a private `useState` copy and POST
 * `/api/sessions/:id/permission` itself. The timeline card seeded its status ONCE
 * and never re-read it (stream blocks render under index keys, so nothing
 * remounted it), so approving from the rail left Approve/Deny armed in the
 * session; clicking them returned a 404, and the card stamped "Denied" on a request
 * that was already APPROVED.
 *
 * The POST is held for HOLD_MS at the network layer, so any propagation that still
 * rode the round-trip (or its `session:permission-resolved` echo) would fail the
 * sub-second assertions: the server does not even see the request until the hold
 * ends.
 *
 * Everything is page-local: the permission is injected on this page's own
 * WebSocket (the exact frames the server broadcasts) and the session's REST reads
 * are stubbed, so this spec neither reads nor writes shared fixture state.
 */
import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { showAllSections, openListProject, showMoreUntil } from './todo-panel-helpers'

const SESSION_ID = 'pw-question-recovery-session'
const TASK_TITLE = 'Question recovery fixture'
/** Our own request ids — never the fixture's durable one. */
const APPROVE_REQUEST = 'req-perm-store-approve'
const DENY_REQUEST = 'req-perm-store-deny'
const HOLD_MS = 3000
/** How long a same-frame settle may take to reach the other surface. Far below
 *  HOLD_MS, so passing proves it did not wait for the server. */
const INSTANT_MS = 700
const SCREENSHOT_DIR = '/tmp/perm-store-sync'

/** A visibly harmless command: it is never executed, but it lands in screenshots. */
const BASH_COMMAND = 'tar -czf /tmp/perm-store-demo.tgz ./src && echo packaged'

test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 800 } })

/** Dispatch a server event frame on the page's real socket. */
async function injectEvent(page: Page, name: string, data: unknown): Promise<void> {
  await page.evaluate(({ eventName, eventData }) => {
    const ws = (window as unknown as { __capturedPermWs?: WebSocket }).__capturedPermWs
    if (!ws) throw new Error('Permission test WebSocket was not captured')
    ws.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'event', name: eventName, data: eventData, seq: Date.now() }),
    }))
  }, { eventName: name, eventData: data })
}

/**
 * Per-request marker, carried in `reason` because that is the ONE field both
 * surfaces print without being expanded: the timeline card keeps the tool input
 * behind its "Input" toggle, so a marker hidden in there is unaddressable.
 */
const MARKER = (requestId: string): string => `ask ${requestId}`

/** The pending ask, as the session stream lane delivers it. */
function permissionRequest(requestId: string) {
  return {
    sessionId: SESSION_ID,
    requestId,
    toolName: 'Bash',
    input: { command: BASH_COMMAND, description: 'Package the demo directory' },
    reason: MARKER(requestId),
  }
}

/** The same ask, as the enriched feed record the notification lane delivers. */
/** Asks other specs left on the shared server toast when a page opens; clear them off the
 *  page's top corner before clicking under it. */
async function dismissStrayToasts(page: Page, keep: string): Promise<void> {
  // Other specs share this server, so a closed stray can make room for the next
  // one: close until none is left, the "N asks wait" line included.
  const strays = page.locator('.nfc-perm-toast').filter({ hasNotText: keep }).locator('.notification-toast-close')
    .or(page.locator('.nfc-more-asks-close'))
  for (let i = 0; i < 12 && await strays.count() > 0; i++) {
    await strays.first().click({ timeout: 2_000 }).catch(() => {})
    await page.waitForTimeout(150)
  }
}

function permissionRecord(requestId: string) {
  return {
    id: `notif-${requestId}`,
    kind: 'permission',
    severity: 'warning',
    title: 'Bash',
    body: BASH_COMMAND,
    timestamp: Date.now(),
    read: false,
    dedupKey: `perm:${requestId}`,
    requestId,
    toolName: 'Bash',
    sessionId: SESSION_ID,
    input: { command: BASH_COMMAND, description: 'Package the demo directory' },
    reason: MARKER(requestId),
    host: 'perm-store-host',
    sessionTitle: 'Pending question recovery',
    project: 'Walnut',
  }
}

async function openSessionColumn(page: Page): Promise<Locator> {
  await showAllSections(page)
  await openListProject(page, 'Walnut')
  const task = page.locator('.todo-panel-item', { hasText: TASK_TITLE })
  await showMoreUntil(page.locator('.todo-panel'), task)
  await expect(task).toBeVisible({ timeout: 20_000 })
  await task.getByRole('button', { name: 'More actions' }).click()
  await page.locator('.task-kebab-menu').getByText('Task details', { exact: true }).click()

  const detail = page.locator('.task-detail-modal')
  await expect(detail).toBeVisible()
  await detail.locator(`.todo-detail-session-item[data-session-id="${SESSION_ID}"]`).click()
  // The details close on the open (a task reference, useOpenTask).
  await expect(detail).toHaveCount(0)

  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${SESSION_ID}"]`)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  return panel
}

/** Open the notification center and land on Needs Action. */
async function openNeedsAction(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Notifications' }).click()
  const panel = page.locator('.notification-panel')
  await expect(panel).toBeVisible()
  await panel.locator('.nfc-rail-btn', { hasText: 'Needs you' }).click()
  return panel
}

/** The rail card for one request (scoped by its marker). */
const railCard = (panel: Locator, requestId: string): Locator =>
  panel.locator('.nfc-perm-card').filter({ hasText: MARKER(requestId) })

/** The session timeline card for one request (same marker). */
const timelineCardFor = (panel: Locator, requestId: string): Locator =>
  // By its request: an answered card no longer shows the ask's reason line.
  panel.locator(`.permission-request-card[data-request-id="${requestId}"]`)

test('a permission answered on one surface settles the others before the server answers', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true })

  // Capture the app's own socket so server frames can be injected verbatim.
  await page.addInitScript(() => {
    const original = window.WebSocket
    window.WebSocket = class PermTestWebSocket extends original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        const socketUrl = new URL(String(url), window.location.href)
        const holder = window as unknown as { __capturedPermWs?: WebSocket }
        if (socketUrl.pathname === '/ws' && !holder.__capturedPermWs) holder.__capturedPermWs = this
      }
    } as typeof WebSocket
    for (const key of Object.getOwnPropertyNames(original)) {
      if (key === 'prototype' || key === 'length' || key === 'name') continue
      try {
        ;(window.WebSocket as unknown as Record<string, unknown>)[key] =
          (original as unknown as Record<string, unknown>)[key]
      } catch {
        // Read-only browser constants already exist on the subclass.
      }
    }
  })

  // The fixture session carries a durable AskUserQuestion of its own; stub it away
  // so the only cards on screen are the two this spec injects.
  await page.route(`**/api/sessions/${SESSION_ID}`, async (route) => {
    await route.fulfill({
      json: {
        session: {
          claudeSessionId: SESSION_ID,
          taskId: 'pw-task-question-recovery',
          project: 'Walnut',
          process_status: 'running',
          mode: 'bypass',
          startedAt: new Date(Date.now() - 180_000).toISOString(),
          lastActiveAt: new Date().toISOString(),
          messageCount: 1,
          title: 'Pending question recovery',
        },
        pendingPermissions: [],
      },
    })
  })
  await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
    await route.fulfill({ json: { messages: [], cursor: 0, delta: false } })
  })

  // Hold every permission POST at the network layer for HOLD_MS. Nothing the
  // server does — including the `session:permission-resolved` broadcast — can
  // reach the page before the hold ends.
  const answered: Array<Record<string, unknown>> = []
  await page.route(`**/api/sessions/${SESSION_ID}/permission`, async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    await new Promise((r) => setTimeout(r, HOLD_MS))
    answered.push(body)
    await route.fulfill({ json: { status: 'resolved', requestId: body.requestId, allow: body.allow } })
  })

  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('networkidle')

  const panel = await openSessionColumn(page)

  // ── Both surfaces mounted, showing the SAME request ──
  await injectEvent(page, 'session:permission-request', permissionRequest(APPROVE_REQUEST))
  await injectEvent(page, 'notification:new', permissionRecord(APPROVE_REQUEST))

  const timelineCard = panel.locator('.permission-request-card')
  await expect(timelineCard).toHaveCount(1, { timeout: 20_000 })
  await expect(timelineCard.getByRole('button', { name: 'Allow' })).toBeVisible()
  // No toast while the session's own card is on screen: it would cover the card
  // it repeats (the toast comes back below, once the session column closes).
  await page.waitForTimeout(1000)
  await expect(page.locator('.nfc-perm-toast').filter({ hasText: BASH_COMMAND })).toHaveCount(0)

  const center = await openNeedsAction(page)
  const card = railCard(center, APPROVE_REQUEST)
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(card.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/01-two-surfaces-pending.png` })

  // ── 1. Approve in the RAIL → the timeline card settles, same frame ──
  await card.getByRole('button', { name: 'Allow', exact: true }).click()

  await expect(timelineCard).toContainText('Allowed', { timeout: INSTANT_MS })
  // The exact reported symptom: the timeline kept offering the buttons, and
  // pressing them 404'd into a "Denied" stamp on an APPROVED request.
  await expect(timelineCard.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  await expect(timelineCard.getByRole('button', { name: 'Deny' })).toHaveCount(0)
  await expect(timelineCard).not.toContainText('Denied')
  // …and the toast stops offering a decision it no longer owns.
  await expect(page.locator('.nfc-perm-toast').filter({ hasText: BASH_COMMAND }).locator('button', { hasText: 'Allow' })).toHaveCount(0)
  expect(answered, 'the server has not even seen the POST yet').toHaveLength(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/02-rail-approve-settled-timeline.png` })

  // ── 2. Release the hold: the echo must not undo the decision ──
  await expect.poll(() => answered.length, { timeout: HOLD_MS * 3 }).toBe(1)
  expect(answered[0]).toMatchObject({ requestId: APPROVE_REQUEST, allow: true })
  await page.waitForTimeout(1000)
  await expect(timelineCard).toContainText('Allowed')
  await expect(timelineCard).not.toContainText('Denied')
  await expect(card).toContainText('Allowed')
  await expect(card.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)

  // ── 3. The other direction, answered from the TOAST ──
  // The toast shows only for a session whose card is not on screen and while the
  // panel (which lists the same ask) is closed, so both close first. Denying there
  // has to settle the panel's card, which then reads Denied with no further answer.
  await page.locator('.notification-panel .notification-panel-close').click()
  await expect(center).toBeHidden()
  await dismissStrayToasts(page, BASH_COMMAND)
  await panel.getByRole('button', { name: 'Close session panel' }).click()
  await expect(panel).toHaveCount(0)
  await injectEvent(page, 'session:permission-request', permissionRequest(DENY_REQUEST))
  await injectEvent(page, 'notification:new', permissionRecord(DENY_REQUEST))

  // The first ask's toast settled and left, so this is the second ask's toast.
  const secondToast = page.locator('.nfc-perm-toast').filter({ hasText: BASH_COMMAND })
  await expect(secondToast).toHaveCount(1, { timeout: 20_000 })
  await secondToast.getByRole('button', { name: 'Deny', exact: true }).click()
  expect(answered, 'the second POST is still held').toHaveLength(1)

  await openNeedsAction(page)
  // Two asks from ONE session collapse into a same-origin group in the rail, so
  // the second card is behind "Show 1 more" until the group is expanded.
  const expand = center.locator('.notification-group-toggle').first()
  if (await expand.count() > 0) await expand.click()
  const secondRailCard = railCard(center, DENY_REQUEST)
  await expect(secondRailCard).toContainText('Denied', { timeout: INSTANT_MS * 4 })
  await expect(secondRailCard.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/03-toast-deny-settled-rail-and-timeline.png` })

  await expect.poll(() => answered.length, { timeout: HOLD_MS * 3 }).toBe(2)
  expect(answered[1]).toMatchObject({ requestId: DENY_REQUEST, allow: false })
  await page.waitForTimeout(1000)
  await expect(secondRailCard).toContainText('Denied')

  expect(pageErrors, `uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([])
})

/**
 * The 404 path, which is the reason `stale` exists as its OWN outcome: a request
 * that settled somewhere this browser never saw (another tab, the phone, the turn
 * dying) must read "Already answered", never "Denied" — the timeline card used to
 * claim the user had denied something they may well have approved.
 */
test('an unconfirmed permission answer becomes retryable and settles only after recovery', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const requestId = 'req-perm-store-held'
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const Original = window.WebSocket
    window.WebSocket = class extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), window.location.href).pathname === '/ws') {
          ;(window as unknown as { __capturedPermWs: WebSocket }).__capturedPermWs = this
        }
      }
    }
  })
  await page.route(`**/api/sessions/${SESSION_ID}`, (route) => route.fulfill({ json: {
    session: { claudeSessionId: SESSION_ID, taskId: 'pw-task-question-recovery', project: 'Walnut',
      process_status: 'running', mode: 'default', startedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(), messageCount: 1, title: TASK_TITLE },
    pendingPermissions: [],
  } }))
  await page.route(`**/api/sessions/${SESSION_ID}/history**`, (route) => route.fulfill({ json: { messages: [], cursor: 0, delta: false } }))
  let attempts = 0
  await page.route(`**/api/sessions/${SESSION_ID}/permission`, async (route) => {
    attempts++
    const body = route.request().postDataJSON()
    if (attempts === 1) await route.fulfill({ status: 503, json: { error: { message: 'Permission delivery unconfirmed' } } })
    else await route.fulfill({ json: { status: 'resolved', requestId: body.requestId, allow: body.allow } })
  })
  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  const panel = await openSessionColumn(page)
  await injectEvent(page, 'session:permission-request', permissionRequest(requestId))
  const card = timelineCardFor(panel, requestId)
  await expect(card.getByRole('button', { name: 'Allow' })).toBeVisible()
  await card.getByRole('button', { name: 'Allow' }).click()
  await expect(card.getByRole('button', { name: 'Allow' })).toBeVisible()
  await expect(card).not.toContainText('Allowed')
  await injectEvent(page, 'session:permission-request', permissionRequest(requestId))
  await expect(card.getByRole('button', { name: 'Allow' })).toBeVisible()
  await page.screenshot({ path: '/tmp/offline-connect/permission-retry.png' })
  await card.getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => attempts).toBe(2)
  await expect(card).toContainText('Allowed')
  await expect(card.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  await page.screenshot({ path: '/tmp/offline-connect/permission-confirmed.png' })
  expect(errors).toEqual([])
})

test('a request that settled elsewhere reads "Already answered", not "Denied"', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const REQUEST = 'req-perm-store-stale'

  await page.addInitScript(() => {
    const original = window.WebSocket
    window.WebSocket = class PermStaleWebSocket extends original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        const socketUrl = new URL(String(url), window.location.href)
        const holder = window as unknown as { __capturedPermWs?: WebSocket }
        if (socketUrl.pathname === '/ws' && !holder.__capturedPermWs) holder.__capturedPermWs = this
      }
    } as typeof WebSocket
    for (const key of Object.getOwnPropertyNames(original)) {
      if (key === 'prototype' || key === 'length' || key === 'name') continue
      try {
        ;(window.WebSocket as unknown as Record<string, unknown>)[key] =
          (original as unknown as Record<string, unknown>)[key]
      } catch {
        // Read-only browser constants already exist on the subclass.
      }
    }
  })

  await page.route(`**/api/sessions/${SESSION_ID}`, async (route) => {
    await route.fulfill({
      json: {
        session: {
          claudeSessionId: SESSION_ID,
          taskId: 'pw-task-question-recovery',
          project: 'Walnut',
          process_status: 'running',
          mode: 'bypass',
          startedAt: new Date(Date.now() - 180_000).toISOString(),
          lastActiveAt: new Date().toISOString(),
          messageCount: 1,
          title: 'Pending question recovery',
        },
        pendingPermissions: [],
      },
    })
  })
  await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
    await route.fulfill({ json: { messages: [], cursor: 0, delta: false } })
  })
  // The request is gone server-side — exactly what answering it elsewhere leaves.
  await page.route(`**/api/sessions/${SESSION_ID}/permission`, async (route) => {
    await route.fulfill({
      status: 404,
      json: { error: { code: 'not_found', message: 'no such permission request' } },
    })
  })

  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('networkidle')
  const panel = await openSessionColumn(page)
  await injectEvent(page, 'session:permission-request', permissionRequest(REQUEST))

  const timelineCard = panel.locator('.permission-request-card')
  await expect(timelineCard.getByRole('button', { name: 'Allow' })).toBeVisible({ timeout: 20_000 })
  await timelineCard.getByRole('button', { name: 'Allow' }).click()

  await expect(timelineCard).toContainText('Already answered', { timeout: 15_000 })
  await expect(timelineCard).not.toContainText('Denied')
  // Settled, not re-armed: a card that offers its buttons again after a 404 invites
  // an endless loop of clicks that can never succeed.
  await expect(timelineCard.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/04-stale-not-denied.png` })
})
