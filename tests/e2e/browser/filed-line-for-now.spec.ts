/**
 * The line under his message that says where Walnut filed it (developer switch "Show lines Walnut
 * hides"; web/src/components/sessions/hidden-card-lines-model.ts filedRow), with threads_one_matter:
 * while the thread his message opened is his message's for now (`forNow`, core/org/thread-for-now.ts),
 * no line is drawn, so it never says "New thread" for a thread the turn is about to join. Once the
 * turn placed it, the line says "Filed under" the thread it joined, or "New thread" for one kept apart.
 *
 * A lead with one thread of its own, and two of his messages each filed as a new thread for now; the
 * history the page reads gets the two messages added (page.route). Then the turn ends: one thread is
 * a merged record in the first (its id in the first's `was`), the other kept apart, its mark gone,
 * and the server's change notice reaches the page.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { card, openLead, removeTask, send, startSession } from './lead-threads-helpers'
import { pinHiddenLines } from './hidden-lines-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `For now ${STAMP}`
const PROOF = process.env.ONECARD_PROOF ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/onecard`
const PRUNE = `Pear tree winter cut ${STAMP}`
const WHY = `FN_WHY why above the bud and not below it? ${STAMP}`
const WHO = `FN_WHO who first worked out grafting? ${STAMP}`
const ANSWER = `FN_ANSWER a cut below leaves a stub that dies back ${STAMP}`
const made: string[] = []
const ids = { lead: '', sid: '', prune: '', why: '', who: '' }
let file = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const msg = (text: string, min: number, answer?: string) => ({ id: `tm-${crypto.randomBytes(6).toString('hex')}`, at: at(min), text, via: 'chat', ...(answer ? { answer: { text: answer, at: at(min - 1) } } : {}) })

/** The lead's threads as the store keeps them: before the turn ends (both for now), and after. */
function threads(after: boolean): unknown[] {
  const prune = { id: ids.prune, title: PRUNE, titled: true, state: 'answered', reply: 'About a third of last year\'s growth.', createdAt: at(60), updatedAt: at(30), messages: [msg('How far back should the pear tree be cut?', 60, 'About a third of last year\'s growth.')] }
  const why = { id: ids.why, title: 'Why above the bud', state: 'new', createdAt: at(2), updatedAt: at(2), messages: [msg(WHY, 2)], forNow: at(2) }
  const who = { id: ids.who, title: 'Who first worked out grafting', state: 'new', createdAt: at(1), updatedAt: at(1), messages: [msg(WHO, 1)], forNow: at(1) }
  if (!after) return [prune, why, who]
  return [
    { ...prune, messages: [...prune.messages, ...why.messages.map((m) => ({ ...m, answer: { text: ANSWER, at: at(0) } }))], was: [ids.why], updatedAt: at(0) },
    { id: ids.why, title: why.title, state: 'new', createdAt: why.createdAt, updatedAt: at(0), messages: [], closed: { how: 'dropped', at: at(0), by: `task:${ids.lead}`, told: true }, mergedInto: { id: ids.prune, title: PRUNE, at: at(0), by: `task:${ids.lead}` } },
    { id: ids.who, title: 'Grafting history', titled: true, state: 'answered', reply: 'Gardeners in old monasteries.', createdAt: who.createdAt, updatedAt: at(0), messages: who.messages.map((m) => ({ ...m, answer: { text: 'Gardeners in old monasteries.', at: at(0) } })), apart: { reason: 'the history of grafting, not the cut', at: at(0), by: `task:${ids.lead}`, from: [ids.prune] } },
  ]
}
const write = (after: boolean) => fs.writeFileSync(file, JSON.stringify({ version: 1, taskId: ids.lead, threads: threads(after) }))

test.beforeAll(async ({ request }) => {
  for (const title of [`Orchard ${STAMP}`, `Grafts ${STAMP}`]) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const hex = () => crypto.randomBytes(6).toString('hex')
  ids.prune = `th-${hex()}`
  ids.why = `th-${hex()}`
  ids.who = `th-${hex()}`
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  file = `${walnutHome}/org/threads/${ids.lead}.json`
  write(false)
  ids.sid = await startSession(request, ids.lead, fixtureRoot)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

const chat = (page: Page) => page.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.sid}"]`)
const filed = (page: Page, text: string) => chat(page).locator('.session-msg-user').filter({ hasText: text }).last().locator('xpath=following-sibling::*[1][@data-testid="msg-filed-thread"]')
const userMsg = (page: Page, text: string) => chat(page).locator('.session-msg-user').filter({ hasText: text }).last()

test('the line under his message waits for the turn to place his thread, then says where it went', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await pinHiddenLines(page, true)
  // The socket the page opens, so the spec can bring the server's change notice of the threads.
  await page.addInitScript(() => {
    const Orig = window.WebSocket
    window.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), window.location.href).pathname === '/ws') (window as unknown as { __fnWs?: WebSocket }).__fnWs = this
      }
    } as typeof WebSocket
  })
  const now = new Date().toISOString()
  await page.route(`**/api/sessions/${ids.sid}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.has('before') || url.searchParams.has('since')) return route.fallback()
    const res = await route.fetch()
    const body = await res.json() as { messages: Array<Record<string, unknown>> }
    body.messages = [...body.messages,
      { role: 'user', text: WHY, timestamp: now, hints: [{ kind: 'threads', text: `filed as new thread ${ids.why} for now.` }] },
      { role: 'user', text: WHO, timestamp: now, hints: [{ kind: 'threads', text: `filed as new thread ${ids.who} for now.` }] },
      { role: 'assistant', text: ANSWER, timestamp: now, msgId: `fn-${STAMP}` },
    ]
    await route.fulfill({ response: res, json: body })
  })
  await loadHome(page)
  await openLead(page, PROJECT)
  await expect(userMsg(page, WHO)).toBeVisible({ timeout: 60_000 })
  await expect(card(page, ids.prune)).toBeVisible({ timeout: 30_000 })

  // While the turn has not placed them: no line under either message.
  await page.waitForTimeout(800)
  await expect(filed(page, WHY)).toHaveCount(0)
  await expect(filed(page, WHO)).toHaveCount(0)
  fs.mkdirSync(PROOF, { recursive: true })
  await userMsg(page, WHY).scrollIntoViewIfNeeded()
  await chat(page).screenshot({ path: `${PROOF}/0-for-now-no-line.png` })

  // The turn ends: one joined the pear thread, the other kept apart; the server tells the page.
  write(true)
  await page.evaluate((taskId) => {
    const ws = (window as unknown as { __fnWs?: WebSocket }).__fnWs
    if (!ws) throw new Error('no socket')
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'org-threads:changed', data: { taskId }, seq: Date.now() }) }))
  }, ids.lead)
  await expect(filed(page, WHY)).toHaveAttribute('data-how', 'under', { timeout: 15_000 })
  await expect(filed(page, WHY)).toHaveText(`Filed under ${PRUNE} \u00b7 ${ids.prune}`)
  await expect(filed(page, WHY)).toHaveAttribute('data-card-thread', ids.prune)
  await expect(filed(page, WHO)).toHaveAttribute('data-how', 'new')
  await expect(filed(page, WHO)).toHaveText(`New thread Grafting history \u00b7 ${ids.who}`)
  await userMsg(page, WHY).scrollIntoViewIfNeeded()
  await chat(page).screenshot({ path: `${PROOF}/1-after-turn-filed-under-and-new.png` })
  await filed(page, WHY).screenshot({ path: `${PROOF}/1a-filed-under.png` })
  await filed(page, WHO).screenshot({ path: `${PROOF}/1b-new-thread.png` })
  // The line opens the thread it was filed under.
  await filed(page, WHY).getByTestId('msg-filed-thread-open').click()
  await expect(card(page, ids.prune)).toHaveAttribute('data-focused', 'true')
  expect(errors).toEqual([])
})
