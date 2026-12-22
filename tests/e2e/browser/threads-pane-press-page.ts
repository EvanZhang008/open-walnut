/**
 * A task's Threads pane open beside a long chat, on the heavy page (click-draws-page.ts): what a
 * press in the pane draws of the chat beside it, counted in the page.
 *
 * 2026-12-22: on this page, with the pane beside a chat of over 400 messages, one Acknowledge drew
 * most of the chat's messages. Each message asked which of its threads are drawn as cards from the
 * list of the node's threads, read from a context, and the list is a new one at every write of a
 * thread (three at one Acknowledge). tests/web/threads-pane-press-draws.test.ts holds the count on
 * a DOM without layout; this holds it on the real page, in both engines
 * (threads-pane-press-draws.spec.ts and its WebKit twin).
 *
 * The task is this spec's own (its Threads on, 80 made-up threads and one that asks him, so its
 * row carries thread counts as a task in real use does). Its chat shows a long history: its
 * session's history is answered, in this page only, with the history of one of the heavy page's
 * long chats, so no task or chat another spec reads is changed. Invented garden data.
 *
 * Judged: a press draws no message of that chat and not its history, by the app's own counters
 * (web/src/utils/render-count.ts). A count does not move with the machine's load, so it is held
 * exactly. Before the presses the same two counters are read for the chat's mount and must have
 * counted: a counter renamed, or one that counts under another id, would leave every press at
 * nothing drawn and the guard green on any code. Printed, not judged: the panel's body and the
 * pane's list and cards.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { chatKey, countsNow, drawsDuring, openHeavyHome, rest, ROWS_KEY, type Counts } from './click-draws-page'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
/** The server's switches the Threads specs keep as production's. */
const SERVER_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']
const LIST = '[data-testid="session-threads-pane"] [data-testid="org-threads"]'
/** The heavy page's long chat whose history this spec's own chat shows. */
const LONG_CHAT = HEAVY_HOME_SESSIONS[1]

const hex = (n: number, width: number) => n.toString(16).padStart(width, '0')
const tid = (k: number) => `th-d${hex(k, 3)}`.padEnd(15, '0')
const mid = (k: number, i: number) => `tm-d${hex(k, 3)}${i}`.padEnd(15, '0')
const PLANTS = ['runner bean', 'broad bean', 'pea', 'leek', 'chard', 'kale']
const ago = (now: number, min: number) => new Date(now - min * 60_000).toISOString()

/** A card of `n` answers he has not read, each asked before any was answered (thread-card-ack-all.spec.ts). */
function card(k: number, title: string, n: number, minAgo: number, extra: { state?: string; update?: string; closed?: boolean } = {}): Record<string, unknown> {
  const now = Date.now()
  return {
    id: tid(k), title: `${title} ${k}`, titled: true, state: extra.state ?? 'answered', createdAt: ago(now, minAgo + 90), updatedAt: ago(now, minAgo),
    ...(extra.update ? { reply: extra.update, replyAt: ago(now, minAgo - 1) } : {}),
    ...(extra.closed ? { closed: { how: 'acked', at: ago(now, minAgo - 2), by: 'user' } } : {}),
    messages: Array.from({ length: n }, (_, i) => ({
      id: mid(k, i + 1), at: ago(now, minAgo + 60 - i), text: `How does the ${PLANTS[(k + i) % PLANTS.length]} row look this week?`, via: 'chat', readsNothing: true,
      ...(extra.closed ? { readAt: ago(now, minAgo - 2) } : {}),
      answer: { text: `The ${PLANTS[(k + i) % PLANTS.length]} row is staked and watered; the netting is back on after the wind and nothing more is needed before the weekend.`, at: ago(now, minAgo - i * 0.1), part: true },
    })),
  }
}

/** The 80 threads and the one that asks him, and the ones the presses are made on. */
export function paneThreads(): { list: Array<Record<string, unknown>>; one: string[]; three: string[] } {
  const list: Array<Record<string, unknown>> = []
  const one: string[] = []
  const three: string[] = []
  let k = 1
  for (let i = 0; i < 20; i++, k++) { list.push(card(k, 'One answer', 1, 20 + i)); one.push(tid(k)) }
  for (let i = 0; i < 15; i++, k++) list.push(card(k, 'Two answers', 2, 45 + i))
  for (let i = 0; i < 15; i++, k++) { list.push(card(k, 'Three answers', 3, 5 + i)); three.push(tid(k)) }
  for (let i = 0; i < 10; i++, k++) list.push(card(k, 'Waiting with an update', 2, 70 + i, { state: 'pending', update: 'The row waits for the new canes from the shed.' }))
  for (let i = 0; i < 20; i++, k++) list.push(card(k, 'Closed', 1, 200 + i, { closed: true }))
  // The node asks him on a thread (task-threads-groups.spec.ts): its task reads Needs you by it, so its row carries thread counts.
  const now = Date.now()
  const words = 'The new canes came in two lengths. Which one goes on the bean row?'
  list.push({ id: tid(0x900), title: 'Which canes for the bean row', titled: true, state: 'needs', createdAt: ago(now, 12), updatedAt: ago(now, 2), reply: words, replyAt: ago(now, 2),
    opener: { text: words, at: ago(now, 12), from: 'node', by: 'agent' }, messages: [], user_kind: 'user_own', user_kind_why: 'It is his own garden.' })
  return { list, one, three }
}

/** The chat of session `sid` shows a long history, in this page only: the history of one of the heavy page's long chats. */
async function showLongHistory(page: Page, sid: string): Promise<void> {
  await page.route(new RegExp(`/api/sessions/${sid}/history(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch({ url: route.request().url().replace(`/api/sessions/${sid}/`, `/api/sessions/${LONG_CHAT}/`) })
    await route.fulfill({ response: res })
  })
}

export interface PaneBesideChat {
  task: string
  sid: string
  /** Cards of one answer, and of three. */
  one: string[]
  three: string[]
  /** The pane's list. */
  list: Locator
  card: (id: string) => Locator
  /** The card whole (one folded opens), in view, the page at rest. */
  openCard: (id: string) => Promise<Locator>
  /** The messages the chat beside the pane draws. */
  messages: () => Promise<number>
  /** The task and what was held for it, taken away. */
  close: () => Promise<void>
}

/**
 * The heavy page open, this spec's own task in a Home column with its long chat, and its Threads
 * pane open beside the chat, at rest. The spec serves the production bundle first.
 */
export async function openPaneBesideLongChat(page: Page, request: APIRequestContext): Promise<PaneBesideChat> {
  if (TEST_PORT === 3456) throw new Error('This spec writes a task and its threads: a test server only')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const made = paneThreads()
  const stamp = Date.now().toString(36)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Stake the bean rows ${stamp}`, project: `Bean rows ${stamp}`, source: 'local' })).task.id
  let release: RestoreServerFlags | undefined
  const file = `${walnutHome}/org/threads/${task}.json`
  const close = async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await release?.(request)
    await removeTask(request, task)
    fs.rmSync(file, { force: true })
  }
  try {
    await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ version: 1, taskId: task, threads: made.list }))
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((x) => x.id === made.three[0]) ?? false, { timeout: 30_000 }).toBe(true)
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task })
    let sid = ''
    await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
    release = await holdServerFlags(request, walnutHome, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
    await showLongHistory(page, sid)
    // Every experiment on, as the user's own app runs, and by name the switches the Threads specs keep
    // as production's (with every_experiment alone a card's answers are drawn as entries, not boxes).
    await openHeavyHome(page, { ...Object.fromEntries(PROD.map((f) => [f, true])), every_experiment: true, quiet_rail: false })
    await page.evaluate((id) => window.dispatchEvent(new CustomEvent('main:open-session', { detail: { sessionId: id } })), sid)
    const column = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
    await expect(column).toBeVisible({ timeout: 30_000 })
    const chip = column.getByTestId('session-threads-chip')
    await expect(chip).toHaveCount(1, { timeout: 30_000 })
    // In a column of four the header keeps the chip behind its More: the panel is made whole first, where the chip shows.
    if (!(await chip.isVisible())) await column.locator('.session-panel-expand').click()
    await expect(chip).toBeVisible({ timeout: 30_000 })
    await rest(page)
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
    const list = page.locator(LIST)
    await expect(list).toBeVisible({ timeout: 30_000 })
    const cardOf = (id: string) => list.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    await expect(cardOf(made.three[0]!)).toHaveCount(1, { timeout: 30_000 })
    // Its cards come a few a frame: read once their number stands still for a second.
    await expect.poll(async () => {
      const a = await list.locator('[data-testid="org-thread"]').count()
      await page.waitForTimeout(1_000)
      return (await list.locator('[data-testid="org-thread"]').count()) - a
    }, { timeout: 60_000, intervals: [300], message: 'the list stopped growing' }).toBe(0)
    await rest(page)
    const openCard = async (id: string): Promise<Locator> => {
      const c = cardOf(id)
      await c.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      if (await c.getByTestId('org-thread-folded').count()) await c.getByTestId('org-thread-show').click()
      await expect(c.locator('[data-testid="org-thread-boxes"], button.org-thread-entry-ack').first()).toBeVisible({ timeout: 20_000 })
      await c.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await rest(page)
      return c
    }
    const messages = () => page.locator(`.session-panel[data-session-id="${sid}"] .session-msg-assistant, .session-panel[data-session-id="${sid}"] .session-msg-user`).count()
    return { task, sid, one: made.one, three: made.three, list, card: cardOf, openCard, messages, close }
  } catch (e) {
    await close()
    throw e
  }
}

/** The draws whose key starts with `prefix`, by key. */
const drawsOf = (draws: Counts, prefix: string): Counts => Object.fromEntries(Object.entries(draws).filter(([k]) => k.startsWith(prefix)))
const total = (draws: Counts): number => Object.values(draws).reduce((a, b) => a + b, 0)

/** The spec's one test, for Chromium and for the WebKit twin. */
export function definePanePressDraws(): void {
  test.use({ viewport: { width: 1440, height: 900 } })
  test.setTimeout(600_000)

  test('an Acknowledge in a task\'s Threads pane draws no message of the long chat beside it, at the user\'s page weight', async ({ page, request, browserName }) => {
    await serveProductionBundle(page)
    const pane = await openPaneBesideLongChat(page, request)
    try {
      const shown = await pane.messages()
      console.log(`PANE-PRESS ${browserName} page ${JSON.stringify({ messages: shown, cards: await pane.list.locator('[data-testid="org-thread"]').count(), nodes: await page.evaluate(() => document.getElementsByTagName('*').length) })}`)
      expect(shown, 'the chat beside the pane is a long one: a guard on a chat of two messages would hold little').toBeGreaterThan(100)
      // The two counters the presses are judged by, and that they count on this page: the chat's mount drew under both.
      const rowsKey = `${ROWS_KEY}${pane.sid}`
      const historyKey = chatKey(pane.sid)
      const sinceLoad = await countsNow(page)
      const mount = { messages: total(drawsOf(sinceLoad, rowsKey)), history: total(drawsOf(sinceLoad, historyKey)) }
      console.log(`PANE-PRESS ${browserName} mount ${JSON.stringify(mount)}`)
      expect(mount.messages, `the chat's mount drew its messages, counted under ${rowsKey}: the counter the presses are judged by counts here`).toBeGreaterThan(0)
      expect(mount.history, `the chat's mount drew its history, counted under ${historyKey}: the counter the presses are judged by counts here`).toBeGreaterThan(0)
      const BOX = 'button.org-thread-entry-ack:not([disabled])'
      const presses: Array<{ name: string; id: string; key: string }> = [
        { name: 'an answer of a card of three', id: pane.three[0]!, key: BOX },
        { name: 'a card\'s last answer', id: pane.one[0]!, key: BOX },
        { name: 'a card\'s last answer, again', id: pane.one[1]!, key: BOX },
        { name: 'Acknowledge all on a card of three', id: pane.three[2]!, key: '[data-testid="org-thread-ack-all"]:not([disabled])' },
      ]
      const stays = () => pane.list.locator('[data-ack-stay], [data-ack-stay-box]').count()
      for (const press of presses) {
        const c = await pane.openCard(press.id)
        const key = c.locator(press.key).first()
        await expect(key, `${press.name}: the card draws its key`).toBeVisible({ timeout: 20_000 })
        const before = await stays()
        const draws = await drawsDuring(page, () => key.click())
        const rows = drawsOf(draws, rowsKey)
        const history = drawsOf(draws, historyKey)
        console.log(`PANE-PRESS ${browserName} ${press.name} ${JSON.stringify({ messages: rows, history, otherChats: total(drawsOf(draws, ROWS_KEY)) - total(rows), panelBody: drawsOf(draws, 'SessionPanelBody@'), list: draws.OrgThreads ?? 0, cards: total(drawsOf(draws, 'ThreadCard@')) })}`)
        // Not green by doing nothing: his Acknowledge took, and its answer stays, greyed.
        expect(await stays(), `${press.name}: the answer he acknowledged stays, greyed`).toBeGreaterThan(before)
        expect(rows, `${press.name}: the chat's messages the press drew`).toEqual({})
        expect(history, `${press.name}: the chat's history the press drew`).toEqual({})
      }
    } finally {
      await pane.close()
    }
  })
}
