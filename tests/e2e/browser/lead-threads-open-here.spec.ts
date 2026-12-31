/**
 * A lead's thread opens in the column its chat is in. Show all on the card above the chat must not leave
 * for the Org page, because that takes away Home and every open column. It brings the lead's Threads
 * beside its own chat, on that thread, with the page and its columns where they were; its bar closes it.
 * On a phone the same press covers the chat, and closing brings the chat back. Invented harbour data.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'
import { removeTask, send } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Opens here ${STAMP}`
const SHOTS = process.env.LEAD_THREADS_SHOTS
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['top_thread', 'threads_one_card', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_keys_below', 'threads_box_input', 'chat_glass_edges']
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const FIRST = 'th-00000000fd01'
const SECOND = 'th-00000000fd02'
const WORDS = 'The rope on the east side is worn through in two places, and the spare one is in the shed. '
const ROWS = [
  { role: 'user', msgId: 'lo-1', timestamp: at(9), text: 'How does the pier stand?' },
  { role: 'assistant', msgId: 'lo-2', timestamp: at(8), text: 'The boats lie still. LO_LAST' },
]

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Harbour ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const thread = (id: string, title: string, ago: number) => ({
    id, title: `${title} ${STAMP}`, titled: true, state: 'needs', ask: `${title}: replace it this week?`, askId: `ak-${id.slice(3)}`, reply: WORDS.repeat(12), replyAt: at(ago), createdAt: at(90), updatedAt: at(ago), needsAt: at(ago),
    options: ['Yes, this week', 'Next month'].map((label, k) => ({ id: `o-${k}`, label })),
    messages: [{ id: `tm-${id.slice(3)}`, at: at(90), text: 'An older question', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(80), answer: { text: 'An older answer', at: at(89), sid: MOCK_SESSION_ID } }],
  })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads: [thread(FIRST, 'The east rope', 4), thread(SECOND, 'The west lamp', 6)] }))
})

test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

for (const [width, height] of [[1440, 640], [390, 640]] as const) {
  test(`${width} px: Show all opens the lead's thread beside its chat, on the current page`, async ({ page }) => {
    await pinPageFlags(page, FLAGS)
    await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
    await expect(await open(page)).toContainText('LO_LAST', { timeout: 60_000 })
    await waitForWs(page)
    await pickMode(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`), 'on')
    await closeMenus(page)
    await page.setViewportSize({ width, height })
    const where = new URL(page.url()).pathname
    const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
    const top = panel.getByTestId('top-thread')
    await expect(top).toBeVisible({ timeout: 30_000 })
    await shot(page, `${width}-1-chat`)
    const show = top.getByTestId('top-thread-show')
    if (await show.isVisible().catch(() => false)) await show.click()
    await top.getByTestId('top-thread-next').click()
    await expect(top).toHaveAttribute('data-thread-id', SECOND)
    await top.getByTestId('top-thread-whole').click()
    const pane = panel.getByTestId('session-threads-pane')
    await expect(pane).toBeVisible({ timeout: 20_000 })
    await expect(pane.locator(`[data-thread-id="${SECOND}"]`).first()).toBeInViewport()
    expect(new URL(page.url()).pathname).toBe(where)
    await expect(page.locator('.org-list:visible')).toHaveCount(0)
    await shot(page, `${width}-2-open`)
    // Theirs are no switch of this view's: it closes, and never turns them off.
    await expect(pane.getByTestId('session-threads-off')).toHaveCount(0)
    await pane.getByTestId('session-threads-close').click()
    await expect(pane).toHaveCount(0)
    await expect(panel).toContainText('LO_LAST')
    await shot(page, `${width}-3-closed`)
  })
}
