/**
 * A press on a card of the Threads list is kept when the page goes before the frame that shows it
 * (web/src/utils/write-after-paint.ts): his mouse presses Acknowledge on one message, Acknowledge all or
 * Undo, and the page leaves in that same task, or its tab goes to the background with no frame drawn.
 * The server's own file then holds the press (2026-12-25 review: 0 of 4 were kept). Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_leave_at_once', 'threads_card_boxes', 'threads_ack_stays', 'threads_ack_clear']
const node = { project: `Garden beds ${STAMP}`, lead: '', file: '' }
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined

const PRESSES = [
  { name: 'Acknowledge on one message', key: 'org-thread-entry-ack', reads: 1 },
  { name: 'Acknowledge all', key: 'org-thread-ack-all', reads: 2 },
  { name: 'Undo', key: 'thread-ack-stay-undo', reads: 0 },
] as const
const GOES = ['the page leaves', 'its tab goes to the background'] as const
/** A card of its own for each case: two answers he has not read. */
const cardOf = (press: number, how: number) => `th-${(0xbed00 + press * 16 + how).toString(16).padStart(12, '0')}`

test.setTimeout(180_000)

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  // The server records a press for its Undo only while greyed cards stay.
  releaseServer = await holdServerFlags(request, home, { threads_ack_stays: true })
  const now = Date.now(), at = (m: number) => new Date(now - m * 60_000).toISOString()
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project: node.project, source: 'local' })).task.id)
  node.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: node.project })).task.id
  made.push(node.lead)
  const ids = PRESSES.flatMap((_, p) => GOES.map((_how, h) => cardOf(p, h)))
  const threads = ids.map((id, n) => ({
    id, title: `Bed ${n} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200 + n), updatedAt: at(2 + n),
    messages: [0, 1].map((k) => ({ id: `tm-${id.slice(-8)}${k}000`, at: at(150 + n - k), text: `Question ${k} on bed ${n}?`, via: 'chat', readsNothing: true, answer: { text: `Bed ${n}, answer ${k}: it is dug.`, at: at(100 + n - k) } })),
  }))
  node.file = `${home}/org/threads/${node.lead}.json`
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.writeFileSync(node.file, JSON.stringify({ version: 1, taskId: node.lead, threads }))
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** How many of the card's messages the server's file holds as read by him. */
function readOn(id: string): number {
  const { threads } = JSON.parse(fs.readFileSync(node.file, 'utf8')) as { threads: Array<{ id: string; closed?: unknown; messages: Array<{ readAt?: string }> }> }
  const t = threads.find((x) => x.id === id)!
  return t.closed ? t.messages.length : t.messages.filter((m) => m.readAt).length
}

async function openThreads(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await page.locator(`[data-testid="org-channel"][data-key="project:${node.project.toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail.getByTestId('org-top')).toBeVisible()
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  // The lead's first turn is over: nothing of it moves the page under his press.
  await expect(detail.getByText('Hello! I processed your message').first()).toBeVisible({ timeout: 60_000 })
}

/** The page goes in the task of his next click on `key`, once its own handlers have run. */
async function goAtNextClick(key: Locator, how: (typeof GOES)[number]): Promise<void> {
  await key.evaluate((el, leaves) => {
    window.addEventListener('click', (e) => {
      if (!el.contains(e.target as Node)) throw new Error('his click missed the key')
      if (leaves) { location.replace('about:blank'); return }
      window.requestAnimationFrame = () => 0
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, { once: true })
  }, how === 'the page leaves')
}

for (const [p, press] of PRESSES.entries()) for (const [h, how] of GOES.entries()) {
  test(`${press.name}, then ${how} before the frame: the server has it`, async ({ page }) => {
    const id = cardOf(p, h)
    await openThreads(page)
    const card = page.locator(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    await expect(card).toBeVisible({ timeout: 60_000 })
    await card.scrollIntoViewIfNeeded()
    if (press.name === 'Undo') {
      await card.getByTestId('org-thread-ack-all').click()
      await expect.poll(() => readOn(id), { message: 'his press is filed, so there is one to take back' }).toBe(2)
    } else expect(readOn(id)).toBe(0)
    const key = card.getByTestId(press.key).first()
    await expect(key).toBeVisible()
    await framesDrawn(page, 5)
    await goAtNextClick(key, how)
    // The click itself ends with the page: nothing of it is waited for.
    await key.click({ noWaitAfter: true })
    if (how === 'the page leaves') await expect.poll(() => page.url()).toBe('about:blank')
    await expect.poll(() => readOn(id), { message: 'what the server\'s file holds of his press', timeout: 10_000 }).toBe(press.reads)
  })
}
