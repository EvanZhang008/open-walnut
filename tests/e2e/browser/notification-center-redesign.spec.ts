/**
 * Notification center redesign — rail + detail panes, answerable permission
 * cards, the toast policy, and the server's ×N occurrence fold.
 *
 * Two halves, deliberately:
 *
 *  1. SEEDED FEED (tests 1-4). `GET /api/notifications` is the panel's only
 *     input, so the record shapes the server persists are served through a route
 *     stub. That is what makes the rail assertions honest on a SHARED fixture
 *     server: the feed is global state every other spec's errors land in, so any
 *     absolute count or "landing section" claim against the real feed would be a
 *     race, not a test. The live WS events (`notification:new`,
 *     `notification:updated`, `cron:notification`) are
 *     dispatched on the page's OWN socket — the exact frames the server sends —
 *     so the render path under test is the production one.
 *  2. REAL END TO END (test 5). A live Codex session asks a real permission
 *     through the mock ACP agent, which exercises the server enrichment hunk
 *     (persist requestId/toolName/acpOptions + broadcast `notification:new`), the
 *     answerable toast, and `POST /api/sessions/:id/permission` for real — the
 *     mock agent's own reply text is the receipt that the approval landed.
 *
 * Serial: test 5 broadcasts a permission notification to EVERY connected client,
 * which would flip test 2's "no pending permission → land on All" assertion if
 * the two ran at once.
 *
 * Every ABSOLUTE count or text assertion is scoped to the seeded `PW NFC` records
 * (`seededItems` / `seededPermCards`). The fixture server is shared and its live
 * WS keeps delivering real notifications mid-test, so an unscoped `toHaveCount`
 * fails on someone else's error rather than on the behavior under test.
 *
 * Never clicks "Clear All" — that deletes the shared feed other specs assert on.
 */
import fs from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, openDraftOnCwd } from './draft-helpers'
import { holdApprovalsLock } from './approvals-lock'
import { healthyGitSync } from './host-attention-helpers'
// The wire shape the panel actually parses — imported, never re-declared here, so
// a change to the server record can't leave this spec seeding a stale shape.
import type { FeedRecord } from '../../../web/src/contexts/notifications/NotificationProvider'

const SCREENSHOT_DIR = '/tmp/notif-redesign'
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
/** Feed-only session id: tests 1-4 never talk to a real session. */
const SESSION_ID = 'pw-nfc-session'
/** Every seeded record's title starts with this — see `seeded()`. */
const SEED_TAG = 'PW NFC'

let fixtureRoot = ''

test.describe.configure({ mode: 'serial' })
// A waiting approval counts on the Needs you badge and hides its empty state (NotificationPanel),
// so no other file may make one while this file reads those.
holdApprovalsLock('file', { clear: true })

/** Another file's session parked on a real permission broadcasts `notification:new` to every
 * page; a test that reads only the stubbed feed drops live notification frames. */
async function dropLiveNotifications(page: Page): Promise<void> {
  await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((m) => server.send(m))
    server.onMessage((m) => {
      const text = typeof m === 'string' ? m : m.toString('utf8')
      try {
        const f = JSON.parse(text)
        if (f?.type === 'event' && String(f.name).startsWith('notification:')) return
      } catch { /* not JSON: pass it on */ }
      ws.send(m)
    })
  })
}

test.beforeAll(async () => {
  ;({ fixtureRoot } = await discoverBrowserFixture(TEST_PORT))
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
})

// ── Fixture records (the enriched shape src/core/notifications/store.ts writes) ──

/**
 * A visibly harmless command. It is NEVER executed — the record is a static
 * fixture served by a route stub — but it lands in the screenshots this spec
 * writes, and an `rm -rf` string in a user-facing shot reads as a real
 * destructive suggestion.
 */
const BASH_COMMAND = 'tar -czf /tmp/nfc-demo.tgz ./src && echo packaged'

/** Errors + automation only — the half of the feed with no action items. */
function receiptRecords(t: number): FeedRecord[] {
  return [
    {
      // Folded: first-seen an hour ago, still firing 10s ago. `timestamp` stays
      // first-seen, so only effectiveTs (lastTimestamp) keeps it at the top.
      id: 'nfc-err-fold', kind: 'operation-error', needsYou: 'own-action', severity: 'error',
      title: 'PW NFC folded failure', body: 'ECONNRESET talking to the fixture host',
      timestamp: t - 3_600_000, lastTimestamp: t - 10_000, count: 4,
      read: false, dedupKey: 'error:pw-nfc-fold',
    },
    {
      id: 'nfc-err-single', kind: 'operation-error', needsYou: 'own-action', severity: 'error',
      title: 'PW NFC single failure', body: 'One-off fixture failure',
      timestamp: t - 45_000, read: false, dedupKey: 'error:pw-nfc-single',
    },
    {
      id: 'nfc-cron', kind: 'cron', severity: 'info',
      title: 'PW NFC nightly job', body: 'Reviewed 3 tasks',
      timestamp: t - 30_000, read: false, dedupKey: 'cron:pw-nfc-job:1',
    },
    {
      // Titles all carry the PW NFC tag so every absolute count in this spec can
      // scope to the seeded records (the shared server's real feed is live).
      id: 'nfc-skill', kind: 'skill', severity: 'success',
      title: 'PW NFC skill: pw-nfc-demo', body: 'A fixture skill landed',
      timestamp: t - 20_000, read: false, dedupKey: 'skill:pw-nfc-demo:1',
    },
  ]
}

/** The one PENDING Bash ask both the rail test and the resolution test start from. */
function pendingBashRecord(t: number): FeedRecord {
  return {
    id: 'nfc-perm-bash', kind: 'permission', severity: 'warning',
    title: 'Bash', body: BASH_COMMAND,
    timestamp: t - 120_000, read: false,
    dedupKey: 'perm:pw-nfc-bash', requestId: 'pw-nfc-bash',
    toolName: 'Bash', sessionId: SESSION_ID,
    input: { command: BASH_COMMAND, description: 'Clean the demo directory' },
    host: 'nfc-host', sessionTitle: 'PW NFC fixture session', project: 'Walnut',
  }
}

/** Receipts + one PENDING Bash ask + one RESOLVED ask on the same session. */
function actionableFeed(t: number): FeedRecord[] {
  return [
    pendingBashRecord(t),
    {
      // Resolved → history: out of Needs Action, and NO approve/deny buttons.
      id: 'nfc-perm-read', kind: 'permission', severity: 'success',
      title: 'Read', body: '/tmp/nfc/read-me.txt',
      timestamp: t - 60_000, read: false, resolved: 'allowed',
      dedupKey: 'perm:pw-nfc-read', requestId: 'pw-nfc-read',
      toolName: 'Read', sessionId: SESSION_ID,
      input: { file_path: '/tmp/nfc/read-me.txt' },
      host: 'nfc-host', sessionTitle: 'PW NFC fixture session', project: 'Walnut',
    },
    ...receiptRecords(t),
  ]
}

function askUserQuestionFeed(t: number): FeedRecord[] {
  return [{
    id: 'nfc-perm-question', kind: 'permission', severity: 'warning',
    title: 'AskUserQuestion', body: 'Which deployment?',
    timestamp: t - 5_000, read: false,
    dedupKey: 'perm:pw-nfc-question', requestId: 'pw-nfc-question',
    toolName: 'AskUserQuestion', sessionId: SESSION_ID,
    input: {
      questions: [{
        header: 'Target',
        question: 'Which deployment?',
        options: [
          { label: 'Staging', description: 'Deploy to staging' },
          { label: 'Production', description: 'Deploy to production' },
        ],
        multiSelect: false,
      }],
    },
    reason: 'Need a deployment target',
    host: 'nfc-host', sessionTitle: 'PW NFC fixture session', project: 'Walnut',
  }]
}

/**
 * The ask the toast used to REFUSE to render: three questions, one of them
 * multi-select, and one with more options than the retired four-option cap. Every
 * shape that used to route the user to "Answer…" is present in a single record.
 */
const RICH_QUESTIONS = {
  target: 'Which environments should I deploy to?',
  reviewers: 'Who reviews the change?',
  window: 'Anything else I should know?',
}

function richAskFeed(t: number): FeedRecord[] {
  return [{
    id: 'nfc-perm-rich', kind: 'permission', severity: 'warning',
    title: 'AskUserQuestion', body: RICH_QUESTIONS.target,
    timestamp: t - 5_000, read: false,
    dedupKey: 'perm:pw-nfc-rich', requestId: 'pw-nfc-rich',
    toolName: 'AskUserQuestion', sessionId: SESSION_ID,
    input: {
      questions: [
        {
          header: 'Targets',
          question: RICH_QUESTIONS.target,
          // FIVE options — one more than MAX_TOAST_QUESTION_OPTIONS ever allowed.
          options: [
            { label: 'dev' }, { label: 'staging' }, { label: 'canary' },
            { label: 'prod-west' }, { label: 'prod-east' },
          ],
          multiSelect: true,
        },
        {
          header: 'Review',
          question: RICH_QUESTIONS.reviewers,
          options: [{ label: 'Nobody' }, { label: 'The on-call' }],
          multiSelect: false,
        },
        {
          // No options at all: free text is the ONLY way to answer this one.
          header: 'Notes',
          question: RICH_QUESTIONS.window,
          options: [],
          multiSelect: false,
        },
      ],
    },
    host: 'nfc-host', sessionTitle: 'PW NFC fixture session', project: 'Walnut',
  }]
}

// ── Helpers ──

/**
 * Serve a deterministic feed and keep the mutators local. mark-read / dismiss are
 * stubbed on purpose: they are server-wide writes, and this spec must not mark
 * another spec's notifications read or delete them.
 */
async function stubNotifications(page: Page, feed: FeedRecord[]): Promise<void> {
  await page.route('**/api/notifications', async (route) => {
    await route.fulfill({
      json: { feed, unreadCount: feed.filter((f) => !f.read).length },
    })
  })
  await page.route('**/api/notifications/mark-read', async (route) => {
    await route.fulfill({ json: { unreadCount: 0 } })
  })
  await page.route('**/api/notifications/dismiss', async (route) => {
    await route.fulfill({ json: { unreadCount: 0, removed: 0 } })
  })
}

/** Capture the app's own /ws socket so server frames can be replayed into it. */
async function captureWs(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Original = window.WebSocket
    window.WebSocket = class NfcWebSocket extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        const parsed = new URL(String(url), window.location.href)
        const holder = window as unknown as { __nfcWs?: WebSocket }
        if (parsed.pathname === '/ws' && !holder.__nfcWs) holder.__nfcWs = this
      }
    } as typeof WebSocket
    for (const key of Object.getOwnPropertyNames(Original)) {
      if (key === 'prototype' || key === 'length' || key === 'name') continue
      try {
        ;(window.WebSocket as unknown as Record<string, unknown>)[key] =
          (Original as unknown as Record<string, unknown>)[key]
      } catch {
        // Read-only browser constants already exist on the subclass.
      }
    }
  })
}

async function waitForWs(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const ws = (window as unknown as { __nfcWs?: WebSocket }).__nfcWs
    return !!ws && ws.readyState === WebSocket.OPEN
  }, null, { timeout: 30_000 })
}

/** Dispatch one server event frame on the captured socket. */
async function injectEvent(page: Page, name: string, data: unknown): Promise<void> {
  await page.evaluate(({ eventName, eventData }) => {
    const ws = (window as unknown as { __nfcWs?: WebSocket }).__nfcWs
    if (!ws) throw new Error('the app WebSocket was never captured')
    ws.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'event', name: eventName, data: eventData, seq: Date.now() }),
    }))
  }, { eventName: name, eventData: data })
}

async function loadHome(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 30_000 })
}

async function openCenter(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Notifications' }).click()
  const panel = page.locator('.notification-panel')
  await expect(panel).toBeVisible()
  return panel
}

const rail = (panel: Locator, label: string): Locator =>
  panel.locator('.nfc-rail-btn', { hasText: label })

const feedItems = (panel: Locator): Locator =>
  panel.locator('.nfc-detail .notification-feed-item')

/**
 * Every ABSOLUTE count assertion goes through one of these two. The feed is
 * global state on a SHARED fixture server — a real notification broadcast by
 * another spec reaches this page's socket and lands in the same list — so an
 * unfiltered `toHaveCount(n)` is a race, not a test. Each seeded record carries
 * the `PW NFC` tag in its title or session chip.
 */
const seededItems = (panel: Locator): Locator =>
  feedItems(panel).filter({ hasText: SEED_TAG })

const seededPermCards = (panel: Locator): Locator =>
  panel.locator('.nfc-perm-card').filter({ hasText: SEED_TAG })

async function showSection(panel: Locator, label: string): Promise<void> {
  await rail(panel, label).click()
  // aria-current, not aria-selected: the rail is plain buttons on purpose (the
  // ARIA tab pattern would oblige a tabpanel + arrow-key nav + roving tabindex).
  await expect(rail(panel, label)).toHaveAttribute('aria-current', 'page')
}

/**
 * The Needs Action badge as a NUMBER (0 when the badge is absent).
 *
 * Read rather than equality-asserted wherever a test cares about the DELTA: the
 * badge counts every pending permission on a SHARED fixture server, so another
 * spec's live ask legitimately inflates it. "One fewer than before" is the honest
 * claim; "the badge is gone" is a race.
 */
async function actionBadge(panel: Locator): Promise<number> {
  const badge = rail(panel, 'Needs you').locator('.nfc-rail-badge')
  if (await badge.count() === 0) return 0
  return Number((await badge.textContent())?.replace('+', '') ?? 0)
}

// ── 1. Rail + detail, counts, rich Bash card, ×N fold ──

test('rail sorts the feed by what the user has to do, and cards carry the ask', async ({ page }) => {
  await captureWs(page)
  await stubNotifications(page, actionableFeed(Date.now()))
  // A test server runs no backup; System's ambient health below reads a running one.
  await healthyGitSync(page)
  await loadHome(page)
  await waitForWs(page)

  // Bell badge counts what WAITS ON THE HUMAN — here the one pending ask. The
  // resolved twin, the errors, and the receipts no longer badge (amber
  // attention count replaced the all-unread red counter). Asserted as a FLOOR,
  // not an equality: a real ask or letter broadcast from the shared fixture
  // server legitimately pushes it higher.
  const badge = page.locator('.notification-badge-count')
  await expect(badge).toBeVisible()
  await expect(badge).not.toHaveClass(/notification-badge-attention/)
  await expect(badge).toHaveClass(/badge-alert/)
  expect(Number((await badge.textContent())?.replace('+', '') ?? 0)).toBeGreaterThanOrEqual(1)

  const panel = await openCenter(page)

  // Landing section is Needs Action, because one ask is still pending.
  await expect(rail(panel, 'Needs you')).toHaveAttribute('aria-current', 'page')
  // The action badge counts PENDING permissions only — the resolved twin is history.
  await expect(rail(panel, 'Needs you').locator('.nfc-rail-badge')).toHaveText('1')

  // The pending card renders WHAT is being asked plus WHERE it came from.
  const bashCard = seededPermCards(panel)
  await expect(bashCard).toHaveCount(1)
  await expect(bashCard.locator('.notification-feed-item-title')).toHaveText('Bash')
  await expect(bashCard.locator('.nfc-card-cmd')).toHaveText(BASH_COMMAND)
  await expect(bashCard.locator('.nfc-card-sub', { hasText: 'Clean the demo directory' })).toBeVisible()
  // Who it came from, once, as one quiet last line, with the other computer it runs on (part of
  // the decision, and a phone has no hover; 2026-11-22 review); the host is in its title too.
  const source = bashCard.locator('.nfc-row-source')
  await expect(source).toHaveText('PW NFC fixture session \u00b7 Walnut \u00b7 on nfc-host')
  await expect(source).toHaveAttribute('title', /Host: nfc-host/)
  await expect(bashCard.locator('.nfc-chip')).toHaveCount(0)
  // …and the buttons that answer it, without opening the session.
  await expect(bashCard.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
  await expect(bashCard.getByRole('button', { name: 'Deny', exact: true })).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/needs-action-bash-card.png`, fullPage: true })

  // Errors: the two seeded operation-errors, and the folded one wears its ×N badge.
  await showSection(panel, 'Errors')
  await expect(seededItems(panel)).toHaveCount(2)
  const folded = feedItems(panel).filter({ hasText: 'PW NFC folded failure' })
  await expect(folded.locator('.nfc-count-badge')).toHaveText('×4')
  await expect(feedItems(panel).filter({ hasText: 'PW NFC single failure' })
    .locator('.nfc-count-badge')).toHaveCount(0)
  await expect(seededPermCards(panel)).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/errors-section-fold-badge.png`, fullPage: true })

  // A re-fire is an UPDATE: the same card grows its count, no second entry and
  // (crucially) no toast — that is the 36-identical-403s problem.
  await injectEvent(page, 'notification:updated', {
    id: 'nfc-err-fold', kind: 'operation-error', needsYou: 'own-action', severity: 'error',
    title: 'PW NFC folded failure', body: 'ECONNRESET talking to the fixture host (again)',
    timestamp: Date.now() - 3_600_000, lastTimestamp: Date.now(), count: 7,
    read: false, dedupKey: 'error:pw-nfc-fold',
  })
  await expect(folded.locator('.nfc-count-badge')).toHaveText('×7')
  await expect(folded).toContainText('(again)')
  await expect(seededItems(panel)).toHaveCount(2)
  await expect(page.locator('.notification-toast', { hasText: 'PW NFC folded failure' }))
    .toHaveCount(0)

  // Automation: the cron + skill receipts.
  await showSection(panel, 'Automation')
  await expect(seededItems(panel)).toHaveCount(2)
  await expect(feedItems(panel).filter({ hasText: 'PW NFC nightly job' })).toHaveCount(1)
  await expect(feedItems(panel).filter({ hasText: 'PW NFC skill: pw-nfc-demo' })).toHaveCount(1)

  // System: ambient health, no feed entries at all (not even another spec's).
  await showSection(panel, 'System')
  await expect(panel.locator('.notification-card-label', { hasText: 'Data Backup' }))
    .toBeVisible({ timeout: 15_000 })
  await expect(feedItems(panel)).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/system-section.png`, fullPage: true })

  // All: everything, newest first — and the two same-session asks collapse into
  // ONE group whose visible entry is the PENDING one (a collapsed group must
  // never bury the card that carries the buttons).
  await showSection(panel, 'All')
  // 5 of the 6 seeded records show: the resolved twin hides under the group fold.
  await expect(seededItems(panel)).toHaveCount(5)
  const groupToggle = panel.locator('.notification-feed-group')
    .filter({ hasText: SEED_TAG })
    .locator('.notification-group-toggle')
  await expect(groupToggle).toHaveText('Show 1 more')
  await expect(seededPermCards(panel)).toHaveCount(1)
  await expect(seededPermCards(panel).locator('.notification-feed-item-title')).toHaveText('Bash')
  // Newest-first ordering keys off effectiveTs, so the folded error (first seen
  // an hour ago, last fired seconds ago) leads the seeded records.
  await expect(seededItems(panel).first()).toContainText('PW NFC folded failure')

  await groupToggle.click()
  await expect(seededItems(panel)).toHaveCount(6)
  // The resolved twin (Read) is now visible alongside the pending Bash ask.
  const resolvedCard = seededPermCards(panel)
    .filter({ hasText: '/tmp/nfc/read-me.txt' })
  await expect(resolvedCard).toHaveCount(1)
  await expect(resolvedCard.locator('.notification-feed-item-title')).toHaveText('Read')
  await expect(resolvedCard.locator('.notification-feed-item-resolved')).toHaveText('Allowed')
  // Settled = no answer buttons to click a second time.
  await expect(resolvedCard.locator('.notification-perm-btn')).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/all-section-expanded-group.png`, fullPage: true })
})

// ── 1b. Errors drill-down: land on all, click into one family, come back ──

/**
 * Two error FAMILIES with unique fixture category names. Unique on purpose: the
 * rail's sub-entries are derived from every error in the feed, and a live error
 * from the shared server landing mid-test could legitimately add a real family
 * ('Sessions', 'API') — so the assertions pin only the two seeded ones.
 */
function categorizedErrorFeed(t: number): FeedRecord[] {
  return [
    {
      id: 'nfc-cat-a1', kind: 'operation-error', needsYou: 'own-action', severity: 'error',
      title: 'PW NFC alpha failure one', body: 'First alpha-family failure',
      timestamp: t - 10_000, read: false, dedupKey: 'error:pw-nfc-cat-a1',
      category: 'PW NFC Alpha',
    },
    {
      id: 'nfc-cat-a2', kind: 'operation-error', needsYou: 'own-action', severity: 'error',
      title: 'PW NFC alpha failure two', body: 'Second alpha-family failure',
      timestamp: t - 20_000, read: false, dedupKey: 'error:pw-nfc-cat-a2',
      category: 'PW NFC Alpha',
    },
    {
      id: 'nfc-cat-b1', kind: 'operation-error', needsYou: 'own-action', severity: 'error',
      title: 'PW NFC beta failure', body: 'The one beta-family failure',
      timestamp: t - 60_000, read: false, dedupKey: 'error:pw-nfc-cat-b1',
      category: 'PW NFC Beta',
    },
  ]
}

test('the Errors section lands on all categories and drills into one family', async ({ page }) => {
  await stubNotifications(page, categorizedErrorFeed(Date.now()))
  await loadHome(page)
  const panel = await openCenter(page)
  await showSection(panel, 'Errors')

  // Landing = every family, each under its own header (Alpha is more recent).
  const headers = panel.locator('.nfc-cat-header').filter({ hasText: SEED_TAG })
  await expect(headers).toHaveCount(2)
  await expect(headers.nth(0)).toContainText('PW NFC Alpha')
  await expect(headers.nth(1)).toContainText('PW NFC Beta')
  await expect(seededItems(panel)).toHaveCount(3)

  // The rail grew one sub-entry per family, each carrying its family's count.
  const alphaSub = panel.locator('.nfc-rail-sub', { hasText: 'PW NFC Alpha' })
  const betaSub = panel.locator('.nfc-rail-sub', { hasText: 'PW NFC Beta' })
  await expect(alphaSub.locator('.nfc-rail-subcount')).toHaveText('2')
  await expect(betaSub.locator('.nfc-rail-subcount')).toHaveText('1')

  // Click straight into one family from the rail.
  await betaSub.click()
  await expect(betaSub).toHaveAttribute('aria-current', 'page')
  await expect(rail(panel, 'Errors')).not.toHaveAttribute('aria-current', 'page')
  await expect(seededItems(panel)).toHaveCount(1)
  await expect(seededItems(panel)).toContainText('PW NFC beta failure')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/errors-category-drilldown.png`, fullPage: true })

  // The way back mirrors the way in: Show all in the filtered header.
  await panel.locator('.nfc-cat-showall').click()
  await expect(rail(panel, 'Errors')).toHaveAttribute('aria-current', 'page')
  await expect(seededItems(panel)).toHaveCount(3)

  // The header itself is the other way in — same filter as the rail sub-entry.
  await headers.nth(0).locator('button.nfc-cat-drill').click()
  await expect(alphaSub).toHaveAttribute('aria-current', 'page')
  await expect(seededItems(panel)).toHaveCount(2)

  // Re-picking the Errors SECTION resets to the all-categories landing.
  await rail(panel, 'Errors').click()
  await expect(rail(panel, 'Errors')).toHaveAttribute('aria-current', 'page')
  await expect(alphaSub).not.toHaveAttribute('aria-current', 'page')
  await expect(seededItems(panel)).toHaveCount(3)
})

// ── 2. Landing section falls back to All with nothing pending ──

test('with no pending ask the center lands on All, and Needs Action reads empty', async ({ page }) => {
  await dropLiveNotifications(page)
  await stubNotifications(page, receiptRecords(Date.now()))
  await loadHome(page)

  const panel = await openCenter(page)
  await expect(rail(panel, 'All')).toHaveAttribute('aria-current', 'page')
  await expect(rail(panel, 'Needs you')).not.toHaveAttribute('aria-current', 'page')
  await expect(rail(panel, 'Needs you').locator('.nfc-rail-badge')).toHaveCount(0)
  await expect(seededItems(panel)).toHaveCount(4)

  await showSection(panel, 'Needs you')
  // No pending ask at all: the feed is stubbed and live notifications are kept off.
  await expect(seededPermCards(panel)).toHaveCount(0)
  await expect(panel.getByTestId('notification-feed-empty')).toHaveText('No session is asking you anything')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/landing-all-empty-action.png`, fullPage: true })
})

// ── 3. AskUserQuestion is answered in the card, not in the session ──

/**
 * 2026-11-01, the user: Needs Action and Inbox are two separate things. Needs
 * Action is only what a session asks live (a permission prompt, AskUserQuestion);
 * a decision letter is Inbox mail. Two live asks and one unread decision letter:
 * the Needs Action badge reads 2 and lists the two cards and no letter, the Inbox
 * lists the letter with its buttons, and the bell counts all three once each.
 */
test('Needs Action lists and counts only live session asks; a decision letter stays in the Inbox', async ({ page }) => {
  const t = Date.now()
  const decision = {
    id: 'lt-pw-nfc-decision', subject: 'PW NFC pick the rollout', type: 'action_required', bodyFormat: 'markdown',
    textPreview: 'Ship tonight or hold for review.', createdAt: t - 30_000, read: false, pinned: false, archived: false,
    sender: { sessionId: SESSION_ID, sessionTitle: 'PW NFC fixture session', host: 'nfc-host' },
    actions: [{ id: 'ship', label: 'Ship tonight' }, { id: 'hold', label: 'Hold' }],
  }
  const letterEnvelope: FeedRecord = {
    id: 'nfc-letter-decision', kind: 'letter', severity: 'warning', title: decision.subject,
    timestamp: t - 30_000, read: false, dedupKey: `letter:${decision.id}`, letterId: decision.id,
    sessionId: SESSION_ID,
  }
  await page.route('**/api/v1/human-inbox**', (route) => {
    const url = new URL(route.request().url())
    if (route.request().method() !== 'GET') return route.fulfill({ json: { ok: true } })
    if (url.pathname.endsWith(`/${decision.id}`)) {
      return route.fulfill({ json: { ...decision, body: '## Rollout\n\nShip tonight or hold for review.' } })
    }
    return route.fulfill({ json: url.searchParams.get('archived') === '1' ? [] : [decision] })
  })
  await captureWs(page)
  // The question comes from a second session: two asks of ONE session fold into a group.
  const question = { ...askUserQuestionFeed(t)[0]!, sessionId: 'pw-nfc-session-2' }
  await stubNotifications(page, [pendingBashRecord(t), question, letterEnvelope])
  await loadHome(page)
  await waitForWs(page)

  // The bell: two live asks + one unread letter, each counted once.
  await expect(page.locator('.notification-badge-count')).toHaveText('3', { timeout: 15_000 })

  const panel = await openCenter(page)
  await expect(rail(panel, 'Needs you')).toHaveAttribute('aria-current', 'page')
  await expect(rail(panel, 'Needs you').locator('.nfc-rail-badge')).toHaveText('2')
  await expect(seededPermCards(panel)).toHaveCount(2)
  await expect(panel.locator('.hib-row')).toHaveCount(0)
  await expect(panel.getByText(decision.subject)).toHaveCount(0)
  await expect(rail(panel, 'Inbox').locator('.nfc-rail-badge')).toHaveText('1')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/needs-action-live-asks-only.png` })

  await showSection(panel, 'Inbox')
  const row = panel.locator('.hib-row').filter({ hasText: decision.subject })
  await expect(row).toHaveCount(1, { timeout: 15_000 })
  await expect(row.locator('.hib-type')).toHaveText('Action needed')
  await expect(seededPermCards(panel)).toHaveCount(0)
  await row.click()
  const reader = page.locator('.hib-reader')
  await expect(reader).toBeVisible({ timeout: 15_000 })
  await expect(reader.locator('.hib-action-btn').filter({ hasText: 'Ship tonight' })).toBeVisible()
  await expect(reader.locator('.hib-action-btn').filter({ hasText: 'Hold' })).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/inbox-decision-letter-buttons.png` })
  await reader.getByRole('button', { name: 'Close letter' }).click()

  // Read now; Needs Action still holds the two asks and nothing else.
  await showSection(panel, 'Needs you')
  await expect(rail(panel, 'Needs you').locator('.nfc-rail-badge')).toHaveText('2')
  await expect(seededPermCards(panel)).toHaveCount(2)
  await expect(panel.locator('.hib-row')).toHaveCount(0)
})

test('AskUserQuestion card submits the real answers map to the permission route', async ({ page }) => {
  let submitted: Record<string, unknown> | undefined
  await page.route(`**/api/sessions/${SESSION_ID}/permission`, async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { status: 'resolved', requestId: 'pw-nfc-question', allow: true } })
  })
  await stubNotifications(page, askUserQuestionFeed(Date.now()))
  await loadHome(page)

  const panel = await openCenter(page)
  await expect(rail(panel, 'Needs you')).toHaveAttribute('aria-current', 'page')

  const card = seededPermCards(panel)
  await expect(card).toHaveCount(1)
  await expect(card.locator('.notification-feed-item-title')).toHaveText('AskUserQuestion')
  await expect(card.locator('.nfc-answer-text')).toHaveText('Which deployment?')
  await expect(card.locator('.nfc-card-sub', { hasText: 'Need a deployment target' })).toBeVisible()
  const options = card.locator('.nfc-answer-opt')
  await expect(options).toHaveCount(2)

  // Submit is gated on every question having an answer — an allow with an empty
  // answers map tells the model the user answered nothing.
  const submit = card.getByRole('button', { name: 'Submit' })
  await expect(submit).toBeDisabled()
  await card.locator('.nfc-answer-opt', { hasText: 'Staging' }).click()
  await expect(card.locator('.nfc-answer-opt', { hasText: 'Staging' })).toHaveClass(/nfc-picked/)
  await expect(submit).toBeEnabled()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/ask-user-question-card.png`, fullPage: true })

  await submit.click()
  await expect(card.locator('.notification-feed-item-resolved')).toHaveText('Answered: Staging')
  await expect(card.locator('.nfc-answer')).toHaveCount(0)
  expect(submitted).toMatchObject({
    requestId: 'pw-nfc-question',
    allow: true,
    answers: { 'Which deployment?': 'Staging' },
  })
  await page.screenshot({ path: `${SCREENSHOT_DIR}/ask-user-question-answered.png`, fullPage: true })
})

// ── 4. Toast policy: only what needs a human NOW interrupts ──

test('permissions and hard errors toast; cron, skills and warnings go to the feed only', async ({ page }) => {
  let denied: Record<string, unknown> | undefined
  await page.route(`**/api/sessions/${SESSION_ID}/permission`, async (route) => {
    denied = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { status: 'resolved', requestId: 'pw-nfc-toast', allow: false } })
  })
  await captureWs(page)
  await stubNotifications(page, [])
  await loadHome(page)
  await waitForWs(page)

  // Routine automation: feed + bell only.
  await injectEvent(page, 'cron:notification', {
    jobName: 'PW NFC cron toastless', text: 'Nothing to do', timestamp: Date.now(),
  })
  // A plugin's receipt (kind skill) comes on the server's own record lane.
  await injectEvent(page, 'notification:new', {
    id: 'nfc-skill', kind: 'skill', severity: 'success', title: 'PW NFC skill: pw-nfc-toastless-skill',
    body: 'Landed quietly', timestamp: Date.now(), read: false, dedupKey: 'skill:pw-nfc-toastless-skill',
  })
  // A non-error operation-error is a diagnosis, not an interruption.
  await injectEvent(page, 'notification:new', {
    id: 'nfc-warn', kind: 'operation-error', needsYou: 'own-action', severity: 'warning',
    title: 'PW NFC warning only', body: 'Degraded, not broken',
    timestamp: Date.now(), read: false, dedupKey: 'error:pw-nfc-warning',
  })
  // A hard error does interrupt — twice under one dedupKey is still ONE of each.
  const hardError = {
    id: 'nfc-hard', kind: 'operation-error', needsYou: 'own-action', severity: 'error',
    title: 'PW NFC hard error', body: 'Fixture blew up',
    timestamp: Date.now(), read: false, dedupKey: 'error:pw-nfc-hard',
  }
  await injectEvent(page, 'notification:new', hardError)
  await injectEvent(page, 'notification:new', hardError)
  // The enriched permission frame the server broadcasts.
  await injectEvent(page, 'notification:new', {
    id: 'nfc-toast-perm', kind: 'permission', severity: 'warning',
    title: 'Bash', body: BASH_COMMAND, timestamp: Date.now(), read: false,
    dedupKey: 'perm:pw-nfc-toast', requestId: 'pw-nfc-toast', toolName: 'Bash',
    sessionId: SESSION_ID, input: { command: BASH_COMMAND },
    host: 'nfc-host', sessionTitle: 'PW NFC fixture session',
  })

  const toast = (text: string) => page.locator('.notification-toast', { hasText: text })
  // Scoped to the seeded ask: a real permission from another spec would also
  // render an .nfc-perm-toast on this shared server.
  const permToast = page.locator('.nfc-perm-toast').filter({ hasText: SEED_TAG })
  await expect(permToast).toHaveCount(1)
  await expect(permToast.locator('.notification-toast-title')).toHaveText('Bash')
  // The session that asks is the card's bold title (NoticeCard who); the context line keeps the host.
  await expect(permToast.locator('.wn-notice-who')).toHaveText('PW NFC fixture session')
  await expect(permToast.locator('.nfc-perm-context')).toContainText('nfc-host')
  await expect(permToast.locator('.nfc-perm-cmd')).toHaveText(BASH_COMMAND)
  await expect(permToast.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
  await expect(toast('PW NFC hard error')).toHaveCount(1)
  await expect(toast('PW NFC warning only')).toHaveCount(0)
  await expect(toast('PW NFC cron toastless')).toHaveCount(0)
  await expect(toast('PW NFC skill: pw-nfc-toastless-skill')).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/toast-policy.png`, fullPage: true })

  // Deny from the toast rides the same permission route as the panel card.
  await permToast.getByRole('button', { name: 'Deny', exact: true }).click()
  await expect(permToast.locator('.nfc-perm-settled')).toHaveText('Denied')
  expect(denied).toMatchObject({ requestId: 'pw-nfc-toast', allow: false })

  // Everything reached the feed exactly once, in its own section.
  const panel = await openCenter(page)
  await showSection(panel, 'Errors')
  await expect(feedItems(panel).filter({ hasText: 'PW NFC hard error' })).toHaveCount(1)
  await expect(feedItems(panel).filter({ hasText: 'PW NFC warning only' })).toHaveCount(1)
  await showSection(panel, 'Automation')
  await expect(feedItems(panel).filter({ hasText: 'PW NFC cron toastless' })).toHaveCount(1)
  await expect(feedItems(panel).filter({ hasText: 'PW NFC skill: pw-nfc-toastless-skill' }))
    .toHaveCount(1)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/feed-only-receipts.png`, fullPage: true })
})

// ── 5. The whole ask is answerable IN THE TOAST ──

test('a multi-question, multi-select, free-text ask is answered entirely in the toast', async ({ page }) => {
  // Deliberately outlives the 15s permission-toast lifetime — the sticky-while-
  // interacting assertion below waits past it on purpose.
  test.setTimeout(90_000)
  let submitted: Record<string, unknown> | undefined
  await page.route(`**/api/sessions/${SESSION_ID}/permission`, async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { status: 'resolved', requestId: 'pw-nfc-rich', allow: true } })
  })
  await captureWs(page)
  await stubNotifications(page, [])
  await loadHome(page)
  await waitForWs(page)

  await injectEvent(page, 'notification:new', richAskFeed(Date.now())[0])

  const toast = page.locator('.nfc-perm-toast').filter({ hasText: SEED_TAG })
  await expect(toast).toHaveCount(1)

  // No "Answer…" / "More…" deferral anywhere: the popup IS the answer surface now.
  await expect(toast.getByRole('button', { name: /Answer/ })).toHaveCount(0)
  await expect(toast.getByRole('button', { name: /More/ })).toHaveCount(0)

  // Every question, and every option of the five-option one (the old cap was 4).
  const questions = toast.locator('.nfc-answer-q')
  await expect(questions).toHaveCount(3)
  await expect(toast.locator('.nfc-answer-text').nth(0)).toHaveText(RICH_QUESTIONS.target)
  await expect(toast.locator('.nfc-answer-text').nth(1)).toHaveText(RICH_QUESTIONS.reviewers)
  await expect(toast.locator('.nfc-answer-text').nth(2)).toHaveText(RICH_QUESTIONS.window)
  await expect(questions.nth(0).locator('.nfc-answer-opt')).toHaveCount(5)
  // The header chips ride along, so a question keeps the label the model gave it.
  await expect(questions.nth(0).locator('.nfc-chip')).toHaveText('Targets')
  // The free-text-only question renders its input with the standalone placeholder.
  await expect(questions.nth(2).locator('.nfc-answer-opt')).toHaveCount(0)
  await expect(questions.nth(2).locator('.nfc-answer-input'))
    .toHaveAttribute('placeholder', 'Type your answer…')

  // Submit stays gated until EVERY question has an answer — an allow with a
  // partial answers map still tells the model the user skipped a question.
  const submit = toast.getByRole('button', { name: 'Submit' })
  await expect(submit).toBeDisabled()

  // multiSelect really accumulates (two pills stay picked at once).
  await questions.nth(0).locator('.nfc-answer-opt', { hasText: 'staging' }).click()
  await questions.nth(0).locator('.nfc-answer-opt', { hasText: 'prod-west' }).click()
  await expect(questions.nth(0).locator('.nfc-answer-opt.nfc-picked')).toHaveCount(2)
  await expect(submit).toBeDisabled()

  // Single-select REPLACES rather than accumulating.
  await questions.nth(1).locator('.nfc-answer-opt', { hasText: 'Nobody' }).click()
  await questions.nth(1).locator('.nfc-answer-opt', { hasText: 'The on-call' }).click()
  await expect(questions.nth(1).locator('.nfc-answer-opt.nfc-picked')).toHaveCount(1)
  await expect(questions.nth(1).locator('.nfc-answer-opt.nfc-picked')).toHaveText('The on-call')
  await expect(submit).toBeDisabled()

  // The last answer is free text only — and typing must NOT be interrupted by the
  // 15s auto-dismiss (D: the toast pins itself on first interaction). The clicks
  // above already pinned it; this fill happens well after that window would have
  // closed on an unpinned toast, so the toast still being here IS the assertion.
  await page.waitForTimeout(16_000)
  await expect(toast).toHaveCount(1)
  await questions.nth(2).locator('.nfc-answer-input').fill('deploy after the 5pm freeze lifts')
  await expect(submit).toBeEnabled()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/toast-full-answer-form.png`, fullPage: true })

  await submit.click()
  await expect(toast.locator('.nfc-perm-settled')).toHaveText(/^Answered: .+/)
  // The exact wire payload: multi-select joins with ', ', single-select is the one
  // label, and the free-text question carries the typed string.
  expect(submitted).toMatchObject({
    requestId: 'pw-nfc-rich',
    allow: true,
    answers: {
      [RICH_QUESTIONS.target]: 'staging, prod-west',
      [RICH_QUESTIONS.reviewers]: 'The on-call',
      [RICH_QUESTIONS.window]: 'deploy after the 5pm freeze lifts',
    },
  })
  await page.screenshot({ path: `${SCREENSHOT_DIR}/toast-full-answer-submitted.png`, fullPage: true })
})

// ── 6. Free text BEATS the pills, and it can be typed in the toast ──

test('a free-text answer overrides the picked pill on the same question', async ({ page }) => {
  let submitted: Record<string, unknown> | undefined
  await page.route(`**/api/sessions/${SESSION_ID}/permission`, async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { status: 'resolved', requestId: 'pw-nfc-question', allow: true } })
  })
  await captureWs(page)
  await stubNotifications(page, [])
  await loadHome(page)
  await waitForWs(page)

  await injectEvent(page, 'notification:new', askUserQuestionFeed(Date.now())[0])
  const toast = page.locator('.nfc-perm-toast').filter({ hasText: SEED_TAG })
  await expect(toast).toHaveCount(1)

  // Pick a pill, THEN type something else. buildAskUserAnswers treats the free
  // text as a deliberate override, so the pill must not win.
  await toast.locator('.nfc-answer-opt', { hasText: 'Staging' }).click()
  await toast.locator('.nfc-answer-input').fill('neither — hold the deploy')
  await toast.getByRole('button', { name: 'Submit' }).click()
  await expect(toast.locator('.nfc-perm-settled')).toHaveText('Answered: neither — hold the deploy')
  expect(submitted).toMatchObject({
    answers: { 'Which deployment?': 'neither — hold the deploy' },
  })
})

// ── 7. Resolution sync: approving elsewhere settles every surface ──

test('a session-view approval settles the panel card, the badge and the toast', async ({ page }) => {
  await captureWs(page)
  // ONE permission on this session, plus the receipts. Deliberately not
  // `actionableFeed`: its resolved twin makes the two asks a collapsible GROUP,
  // whose visible entry is chosen by pendingness — so resolving the one under
  // observation would swap the rendered card rather than settle it in place.
  await stubNotifications(page, [pendingBashRecord(Date.now()), ...receiptRecords(Date.now())])
  await loadHome(page)
  await waitForWs(page)

  const panel = await openCenter(page)
  await expect(rail(panel, 'Needs you')).toHaveAttribute('aria-current', 'page')
  const badgeBefore = await actionBadge(panel)
  expect(badgeBefore).toBeGreaterThanOrEqual(1)
  await expect(seededPermCards(panel).getByRole('button', { name: 'Allow', exact: true })).toBeVisible()

  // Watch the card from ALL, where a settled permission still lives — Needs Action
  // holds only PENDING asks by design (sectionOf), so a card observed from there
  // would leave the list on resolution instead of visibly settling. Both halves are
  // asserted: the settled render here, and the Needs Action departure below.
  await showSection(panel, 'All')
  const card = seededPermCards(panel).filter({ hasText: 'Bash' })
  await expect(card).toHaveCount(1)
  await expect(card.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()

  // Also raise a LIVE toast for the same dedupKey, so the toast half of the
  // convergence is observable (the seeded ask toasted on load too; the open panel holds both back).
  await injectEvent(page, 'notification:new', {
    id: 'nfc-perm-bash', kind: 'permission', severity: 'warning',
    title: 'Bash', body: BASH_COMMAND, timestamp: Date.now(), read: false,
    dedupKey: 'perm:pw-nfc-bash', requestId: 'pw-nfc-bash', toolName: 'Bash',
    sessionId: SESSION_ID, input: { command: BASH_COMMAND },
    host: 'nfc-host', sessionTitle: 'PW NFC fixture session',
  })
  const toast = page.locator('.nfc-perm-toast').filter({ hasText: SEED_TAG })
  // The panel is open and shows this ask: no toast repeats it (NotificationToaster).
  await page.waitForTimeout(500)
  await expect(toast).toHaveCount(0)

  // The EXACT frame a session-view approval produces: claude-code-session.ts's
  // resolvePermissionRequest emits session:permission-resolved with the outcome,
  // and server.ts relays it to every client. Nothing here clicks this page's own
  // permission card — the point is that the OTHER surface's decision lands.
  await injectEvent(page, 'session:permission-resolved', {
    sessionId: SESSION_ID,
    requestId: 'pw-nfc-bash',
    toolName: 'Bash',
    allowed: true,
  })

  // 1. The panel card settles, and its answer buttons are gone.
  await expect(card.locator('.notification-feed-item-resolved')).toHaveText('Allowed')
  await expect(card.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Deny' })).toHaveCount(0)
  // …while the click-through survives resolution: reading the transcript afterwards
  // is exactly as useful as answering was.
  await expect(card.getByRole('button', { name: 'Open session', exact: true })).toBeVisible()
  // 2. The live toast for that dedupKey is gone.
  await expect(toast).toHaveCount(0)
  // 3. Needs Action decrements — a DELTA, not "the badge is gone": another spec's
  //    real ask on this shared fixture server can share the count.
  await expect.poll(() => actionBadge(panel), { timeout: 10_000 }).toBe(badgeBefore - 1)
  await showSection(panel, 'Needs you')
  await expect(seededPermCards(panel).filter({ hasText: 'Bash' })).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/resolved-elsewhere-converged.png`, fullPage: true })
  // Closing the panel does not bring the held toast back: the ask is settled.
  await panel.locator('.notification-panel-close').click()
  await page.waitForTimeout(600)
  await expect(toast).toHaveCount(0)
})

// ── 8. Open session ↗ navigates WITHOUT settling the notification ──

test('Open session from the panel card navigates and leaves the ask pending', async ({ page }) => {
  // A pending ask on a session id that does not exist server-side: the column
  // still opens (SessionPanel renders with data-session-id immediately and only
  // declares "not found" after its ~15s retry window), which is all this asserts.
  // Nothing here may resolve the permission — navigation is not a decision.
  await stubNotifications(page, askUserQuestionFeed(Date.now()))
  await loadHome(page)

  const panel = await openCenter(page)
  const card = seededPermCards(panel)
  await expect(card).toHaveCount(1)
  await expect(card.getByRole('button', { name: 'Submit' })).toBeVisible()

  await card.getByRole('button', { name: 'Open session', exact: true }).click()

  // navigateToTarget rewrites `/sessions?id=…` onto the HOME session columns, so
  // the proof is a column carrying that session id — not a /sessions URL.
  await expect(panel).toBeHidden()
  const column = page.locator(`.main-page-session-column [data-session-id="${SESSION_ID}"]`)
  await expect(column).toBeVisible({ timeout: 20_000 })
  expect(new URL(page.url()).pathname).toBe('/')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/open-session-from-card.png`, fullPage: true })

  // …and the feed entry is UNTOUCHED: still pending, still answerable. This is the
  // whole point — a click-through that dismissed or settled the ask would silently
  // drop a session's blocker on the floor.
  const reopened = await openCenter(page)
  await expect(rail(reopened, 'Needs you')).toHaveAttribute('aria-current', 'page')
  expect(await actionBadge(reopened)).toBeGreaterThanOrEqual(1)
  const stillPending = seededPermCards(reopened)
  await expect(stillPending).toHaveCount(1)
  await expect(stillPending.locator('.notification-feed-item-resolved')).toHaveCount(0)
  await expect(stillPending.getByRole('button', { name: 'Submit' })).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/ask-still-pending-after-navigate.png`, fullPage: true })
})

/** Asks other specs left on the shared server toast when a page opens; clear them off the
 *  page's top corner before clicking under it. */
async function dismissStrayToasts(page: Page, keep: string): Promise<void> {
  const strays = page.locator('.nfc-perm-toast').filter({ hasNotText: keep }).locator('.notification-toast-close')
  for (let i = await strays.count(); i > 0; i--) await strays.first().click().catch(() => {})
}

// ── 9. Real permission: live Codex session → enriched record → toast → approve ──

test('a real permission ask arrives enriched and is approved from the toast', async ({ page }) => {
  test.setTimeout(120_000)
  // An ACP start that names no mode runs in bypass, as a Claude Code start does
  // (2026-11-05), and in bypass Walnut answers every permission request itself:
  // no toast, the mock agent prints "permission granted: allow-once" on its own.
  // A Codex draft has no mode pill (its modes are the adapter's own presets), so
  // the start carries the restrictive mode a person picks to be asked, the way
  // session-hold-turn-subagents.spec.ts starts its asking sessions.
  await page.route('**/api/sessions/quick-start', (route) => route.continue({
    postData: JSON.stringify({ ...route.request().postDataJSON(), mode: 'default' }),
  }))
  await loadHome(page)
  const draft = await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Codex' })

  const quickStart = page.waitForResponse((response) =>
    response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/sessions/quick-start')
  const composer = draft.locator('.chat-input-textarea')
  await composer.fill('permission-test from the notification center')
  await composer.press('Enter')
  expect((await quickStart).status()).toBe(200)

  // The toast is the surface under test: tool name, context, the adapter's own
  // option list, answerable in place. Scoped by the mock agent's own tool label —
  // the seeded specs above use `PW NFC`, so neither can match the other.
  const permToast = page.locator('.nfc-perm-toast')
    .filter({ hasText: 'Write file /tmp/mock.txt' })
  // While the session's own card is on screen there is no toast to cover it; it
  // comes once the session column closes.
  const panel = page.locator(REAL_PANEL)
  await expect(panel.locator('.permission-request-card[data-prompt-pending="true"]')).toBeVisible({ timeout: 40_000 })
  await expect(permToast).toHaveCount(0)
  await dismissStrayToasts(page, 'Write file /tmp/mock.txt')
  await panel.getByRole('button', { name: 'Close session panel' }).first().click()
  await expect(permToast).toBeVisible({ timeout: 40_000 })
  await expect(permToast.locator('.notification-toast-title'))
    .toHaveText('Write file /tmp/mock.txt')
  const allowOnce = permToast.getByRole('button', { name: 'Allow once' })
  await expect(allowOnce).toBeVisible()
  await expect(permToast.getByRole('button', { name: 'Reject' })).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/real-permission-toast.png`, fullPage: true })

  // The server persisted the ENRICHED record (this is the server.ts hunk).
  const feedRecord = async () => {
    const response = await page.request.get('/api/notifications')
    const body = await response.json() as { feed: FeedRecord[] }
    return body.feed.find((n) => n.kind === 'permission'
      && n.toolName === 'Write file /tmp/mock.txt')
  }
  await expect.poll(async () => {
    const record = await feedRecord()
    return record ? `${record.dedupKey}|${(record.acpOptions ?? []).map((o) => o.optionId).join(',')}` : ''
  }, { timeout: 20_000 }).toMatch(/^perm:.+\|allow-once,reject-once$/)
  const pending = await feedRecord()
  expect(pending?.requestId).toBeTruthy()
  expect(pending?.dedupKey).toBe(`perm:${pending?.requestId}`)
  expect(pending?.sessionId).toBeTruthy()
  expect(pending?.resolved).toBeUndefined()

  await allowOnce.click()

  // The mock ACP agent only prints this after the option actually reached it, so
  // the reply text is the receipt that POST /permission carried the optionId.
  // Asserted as CONTAINMENT, not an exact-text element: the agent's pre- and
  // post-permission chunks belong to one message, so they render in a single
  // merged text block ("about to ask permissionpermission granted: allow-once").
  // The session column was closed to bring the toast: reopen the session to read it.
  await page.goto(`/sessions?id=${pending?.sessionId}`)
  await expect(page.locator('.session-panel').first()).toContainText('permission granted: allow-once', { timeout: 30_000 })
  await loadHome(page)

  // …and the feed entry is stamped settled (server-side + in the panel).
  await expect.poll(async () => (await feedRecord())?.resolved, { timeout: 20_000 })
    .toBe('allowed')
  const center = await openCenter(page)
  await showSection(center, 'All')
  const settled = center.locator('.nfc-perm-card', { hasText: 'Write file /tmp/mock.txt' })
  await expect(settled.locator('.notification-feed-item-resolved').first()).toHaveText('Allowed')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/real-permission-approved.png`, fullPage: true })
})
