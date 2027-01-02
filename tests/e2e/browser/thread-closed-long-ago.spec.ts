/**
 * A card closed 20 days ago is in no list and still opens wherever a card opens (web/src/components/org/named-threads.ts):
 * from a search result (Home's, the phone's, the Threads view's own), from its card in an old chat and from a link of its
 * id. It reads as closed with all its messages, and asks for nothing. The list beside it holds not one card more.
 * The id of a card merged into another opens that other card, there once.
 * One put back with what he never read or answered says "Earlier" on its line, in the list and in a chat, never "Acknowledged".
 * Reopened, it is an ordinary open card of the list. At 1568 and at 390, in today's look and with the lighter cards.
 *
 * Real: server, tasks, sessions, threads, and every read and write of a card. Stubbed: the thread lane of the search
 * answer (the fixture runs with its index off; tests/e2e/thread-search.test.ts has it with such a card) and the chat's rows.
 * Invented garden data only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, writeLeadThreads } from './thread-reply-card-helpers'
import { fieldOf, found, layerOf, openPane, panelOf, stubThreadLane, taskWithThreads, type Doc } from './threads-view-search-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/old-closed-shots`
const hex = () => Math.floor(Math.random() * 0xffffffffffff).toString(16).padStart(12, '0')
const DAY = 24 * 3600_000
const ago = (days: number, minutes = 0) => new Date(Date.now() - days * DAY + minutes * 60_000).toISOString()

const WIDTHS = [1568, 390] as const, LOOKS = [['today', false], ['light', true]] as const
const WALKS = LOOKS.flatMap(([look, light]) => WIDTHS.map((width) => ({ name: `${look}-${width}`, width, light })))
/** Each walk reopens a card, so each has its own. */
const cards = (what: string) => Object.fromEntries(WALKS.map((w) => [w.name, { id: `th-${hex()}`, title: `${what} ${w.name} ${STAMP}` }])) as Record<string, { id: string; title: string }>
const SEARCHED = cards('Pear espalier'), CHATTED = cards('Compost bay'), LINKED = cards('Rain barrel'), BACK = cards('Bean frame')
const FOUND = { id: `th-${hex()}`, title: `Quince hedge ${STAMP}` }
const OPEN = `th-${hex()}`, RECENT = `th-${hex()}`
/** Cards merged 20 days ago: one into a card closed two days ago, one into a card itself closed 20 days ago. Beside them an open card and a third old one. One set for each width. */
const FOLDED = Object.fromEntries(WIDTHS.map((width) => [width, { open: `th-${hex()}`, recent: `th-${hex()}`, intoRecent: `th-${hex()}`, long: `th-${hex()}`, intoLong: `th-${hex()}`, third: `th-${hex()}` }])) as Record<number, Record<'open' | 'recent' | 'intoRecent' | 'long' | 'intoLong' | 'third', string>>
const SAYS = { first: 'The wall side holds the heat longest.', second: 'Two wires, forty centimetres apart.', last: 'Prune it in August, not in winter.' }

const LAST_AT = ago(21, 5)

/** Closed by him 20 days ago, no answer on it marked read: three things he asked, three answers. */
const old = (c: { id: string; title: string }, sid?: string) => ({
  id: c.id, title: c.title, titled: true, state: 'answered', createdAt: ago(25), updatedAt: ago(20), by: 'human', reply: SAYS.last, replyAt: LAST_AT,
  closed: { how: 'acked', at: ago(20), by: 'human' },
  messages: [['Where does it go?', SAYS.first, 25], ['How many wires?', SAYS.second, 23], ['When do I prune it?', SAYS.last, 21]].map(([text, answer, day], i) => ({
    id: `tm-${c.id.slice(3, 14)}${i}`, at: ago(day as number), text, via: 'chat', ...(sid ? { sid } : {}), readAt: ago(day as number, 1), answer: { at: day === 21 ? LAST_AT : ago(day as number, 5), text: answer, ...(sid ? { sid } : {}) },
  })),
})
const BACK_SAYS = { read: 'The frame stands on the south side.', never: 'Twine holds better than wire here.', ask: 'Do we paint the frame this year?' }, BACK_AT = ago(0, -30)
/** Closed 20 days ago and put back half an hour ago: an answer he acknowledged, one he never read, and a question he never answered (core/org/thread-put-back.ts). */
const back = (c: { id: string; title: string }) => ({
  ...old(c, MOCK_SESSION_ID), reply: BACK_SAYS.ask, putBack: { at: [BACK_AT] },
  messages: ([['Where does the frame go?', BACK_SAYS.read, 25], ['What do we tie it with?', BACK_SAYS.never, 23], ['Is the frame done?', BACK_SAYS.ask, 21]] as const).map(([text, says, day], i) => ({
    id: `tm-${c.id.slice(3, 14)}${i}`, at: ago(day), text, asks: text, via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: i + 1, round: 'A',
    replies: [{ name: `A${i + 1}`, id: `rp-${c.id.slice(3, 14)}${i}`, at: i === 2 ? LAST_AT : ago(day, 5), filedAt: i === 2 ? LAST_AT : ago(day, 5), kind: i === 2 ? 'ask' : 'answer', text: says, from: i === 2 ? 'ask' : 'answer', placed: true, write: `back-a${i + 1}`,
      ...(i === 2 ? { ask: says, askId: `ak-${c.id.slice(3)}`, options: ['Yes', 'Next year'] } : {}), acted: i === 0 ? { how: 'ack', at: ago(24), by: 'human' } : { how: 'legacy', at: BACK_AT } }],
  })),
})
const around = () => [
  { id: OPEN, title: `Seed order ${STAMP}`, titled: true, state: 'answered', createdAt: ago(1), updatedAt: ago(0, -60), by: 'human', reply: 'The seeds are ordered.', replyAt: ago(0, -60), messages: [{ id: `tm-${OPEN.slice(3)}`, at: ago(1), text: 'Order the seeds.', via: 'chat', readAt: ago(1), answer: { at: ago(0, -60), text: 'The seeds are ordered.' } }] },
  { id: RECENT, title: `Gate hinge ${STAMP}`, titled: true, state: 'answered', createdAt: ago(3), updatedAt: ago(2), by: 'human', closed: { how: 'acked', at: ago(2), by: 'human' }, messages: [{ id: `tm-${RECENT.slice(3)}`, at: ago(3), text: 'Oil the hinge.', via: 'chat', readAt: ago(3), answer: { at: ago(3), text: 'Oiled.' } }] },
]

/** The record a merge 20 days ago left of `id`. */
const mergedLong = (id: string, title: string, into: { id: string; title: string }) => ({ id, title, titled: true, state: 'answered', createdAt: ago(25), updatedAt: ago(20), by: 'human', messages: [], closed: { how: 'dropped', at: ago(20), by: 'human', told: true }, mergedInto: { ...into, at: ago(20), by: 'human' } })
const foldedRows = (f: (typeof FOLDED)[number]) => {
  const recent = { id: f.recent, title: `Onion bed ${STAMP}` }, long = { id: f.long, title: `Leek bed ${STAMP}` }
  return [
    { id: f.open, title: `Carrot bed ${STAMP}`, titled: true, state: 'answered', createdAt: ago(2), updatedAt: ago(1), by: 'human', reply: 'Sown in rows.', replyAt: ago(1), messages: [{ id: `tm-${f.open.slice(3)}`, at: ago(2), text: 'Sow the carrots.', via: 'chat', readAt: ago(2), answer: { at: ago(1), text: 'Sown in rows.' } }] },
    { ...old(recent), closed: { how: 'acked', at: ago(2), by: 'human' }, was: [f.intoRecent] },
    mergedLong(f.intoRecent, `Shallot bed ${STAMP}`, recent),
    { ...old(long), was: [f.intoLong] },
    mergedLong(f.intoLong, `Chive bed ${STAMP}`, long),
    old({ id: f.third, title: `Garlic bed ${STAMP}` }),
  ]
}
const made: string[] = []
const garden = { id: '', sid: '', title: '' }, shed = { id: '', sid: '', title: '' }, lead = { id: '', sid: '', title: '' }, beds: Record<number, { id: string; sid: string; title: string }> = Object.fromEntries(WIDTHS.map((w) => [w, { id: '', sid: '', title: '' }]))
let release: RestoreServerFlags | null = null

test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS })
  Object.assign(garden, await taskWithThreads(request, `Garden walls ${STAMP}`, made))
  Object.assign(lead, await taskWithThreads(request, `Garden talk ${STAMP}`, made))
  Object.assign(shed, await taskWithThreads(request, `Tool shed ${STAMP}`, made))
  for (const width of WIDTHS) {
    Object.assign(beds[width]!, await taskWithThreads(request, `Onion beds ${width} ${STAMP}`, made))
    writeLeadThreads(walnutHome, beds[width]!.id, foldedRows(FOLDED[width]!))
  }
  writeLeadThreads(walnutHome, garden.id, [...around(), ...Object.values(SEARCHED).map((c) => old(c)), old(FOUND)])
  writeLeadThreads(walnutHome, lead.id, [...Object.values(CHATTED).map((c) => old(c, MOCK_SESSION_ID)), ...Object.values(BACK).map(back)])
  writeLeadThreads(walnutHome, shed.id, Object.values(LINKED).map((c) => old(c)))
})
test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const wide = (page.viewportSize()?.width ?? 0) > 1280
  await page.screenshot({ path: `${SHOTS}/${name}.png`, ...(wide ? { clip: { x: page.viewportSize()!.width - 1280, y: 0, width: 1280, height: 900 } } : {}) })
}

const flagsOf = (light: boolean) => dailyPageFlags(light ? ['threads_light_card'] : [])
const cardIn = (scope: Locator, id: string) => scope.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
const archived = (pane: Locator) => pane.locator('[data-testid="org-thread-group"][data-group="archived"]')
/** The cards of the node's list as the server answers it. */
const listIds = async (page: Page, node: string) => ((await (await page.request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads: Array<{ id: string; closed?: unknown }> }).threads
/** Nothing on it says he is waited on, and no key of it asks him for a press. */
async function asksNothing(card: Locator): Promise<void> {
  await expect(card.getByText('Needs you').filter({ visible: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: /^(Acknowledge( all.*)?|Snooze|Send|Answer)$/ }).filter({ visible: true })).toHaveCount(0)
}

/**
 * It says that it is over, holds all its messages once opened, asks him for nothing and has its Reopen. In both looks its foot says who closed
 * it. Today's look has "Done" in its head too; the lighter card (`light`) has no such word, and its messages are behind its line "Acknowledged".
 */
async function readsClosed(card: Locator, light = false): Promise<void> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByText('You acknowledged it').filter({ visible: true }).first()).toBeVisible()
  await expect(card.getByTestId('org-thread-reopen')).toBeVisible()
  if (light) {
    await asksNothing(card)
    const line = card.getByTestId('org-thread-handled')
    await expect(line).toHaveText('Acknowledged')
    await line.click()
    await expect(line).toHaveAttribute('aria-expanded', 'true')
  } else {
    await expect(card.getByText('Done', { exact: true }).filter({ visible: true }).first()).toBeVisible()
    const all = card.getByRole('button', { name: 'Expand all', exact: true }).filter({ visible: true })
    if (await all.count()) await all.first().click()
  }
  for (const words of Object.values(SAYS)) await expect(card.getByText(words).filter({ visible: true }).first()).toBeVisible()
  await asksNothing(card)
}

/** His Reopen: it is in the list as an open card, on the server too. */
async function reopens(page: Page, card: Locator, node: string, id: string): Promise<void> {
  await card.getByTestId('org-thread-reopen').click()
  await expect.poll(async () => (await listIds(page, node)).find((t) => t.id === id)?.closed === undefined && (await listIds(page, node)).some((t) => t.id === id), { timeout: 20_000 }).toBe(true)
}

for (const { name, width, light } of WALKS) {
  const phone = width === 390
  test.describe(name, () => {
    test.use({ viewport: { width, height: phone ? 844 : 900 }, ...(phone ? { isMobile: true, hasTouch: true } : {}) })

    test('from a search result: it opens closed and whole, and reopens into the list', async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      const c = SEARCHED[name]!
      await isolateUiPrefs(page)
      await pinPageFlags(page, { ...flagsOf(light), threads_search: true })
      await stubThreadLane(page, [{ node: garden.id, threadId: c.id, title: c.title, reply: SAYS.last }])
      if (phone) await page.addInitScript(() => { try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage off */ } })
      await loadHome(page)
      const before = (await listIds(page, garden.id)).map((t) => t.id)
      expect(before).not.toContain(c.id)
      if (phone) {
        await page.locator('.todo-search-input').tap()
        await page.locator('.phone-search-input').fill(c.title)
        await page.getByTestId('phone-search-layer').getByRole('region', { name: 'Threads' }).locator('.phone-search-row').first().tap()
      } else {
        await page.locator('.todo-search-input').fill(c.title)
        await page.getByTestId('fb-threads-toggle').click({ timeout: 20_000 })
        await page.locator(`[data-thread-hit="${c.id}"]`).click()
      }
      const pane = panelOf(page, garden.sid).getByTestId('session-threads-pane'), card = cardIn(pane, c.id)
      await readsClosed(card, light)
      await shot(page, `${name}-1-search`)
      // The list the server answers holds not one card more for it.
      expect((await listIds(page, garden.id)).map((t) => t.id)).toEqual(before)
      await reopens(page, card, garden.id, c.id)
      await expect(cardIn(pane, c.id)).toHaveCount(1)
      await expect(archived(pane).locator(`[data-thread-id="${c.id}"]`)).toHaveCount(0)
      await expect(cardIn(pane, c.id).getByTestId('org-thread-reopen')).toHaveCount(0)
      await shot(page, `${name}-3-reopened`)
      expect(errors).toEqual([])
    })

    test('from its card in an old chat and from a link of its id', async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      const own = CHATTED[name]!, other = LINKED[name]!
      const line = `<walnut-card thread="${own.id}" state="answered" latest="Prune in August"/>`, said = `OLD_ROW ${SAYS.last}`
      await mockSession(page, [
        { role: 'user', text: 'OLD_ASK When do I prune it?', timestamp: ago(21), msgId: 'old-u1' },
        { role: 'assistant', text: said, hidden: `${cardOpenLine(own.id)}\n${line}`, rawText: [cardOpenLine(own.id), said, line].join('\n'), timestamp: LAST_AT, msgId: 'old-a1' },
        { role: 'user', text: 'OLD_ASK2 And the barrel?', timestamp: ago(21, 10), msgId: 'old-u2' },
        { role: 'assistant', text: `OLD_LINK It is on ${other.id}.`, timestamp: ago(21, 15), msgId: 'old-a2' },
      ], 'idle', undefined, { taskId: lead.id, project: lead.title })
      await pinPageFlags(page, flagsOf(light))
      const hist = await open(page)
      await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
      await page.setViewportSize({ width, height: phone ? 844 : 900 })
      await waitForWs(page)
      await expect(hist).toContainText('OLD_LINK', { timeout: 60_000 })

      // The card drawn in the chat: its thread's own title, and no state or key that asks him.
      const drawn = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${own.id}"]`)
      await expect(drawn).toContainText('Acknowledged', { timeout: 30_000 })
      await asksNothing(drawn)
      if (light) {
        // One row, as every lighter card in a chat he is through with (thread-light-chat.spec.ts); a press opens it.
        await shot(page, `${name}-2-chat-row`)
        const row = drawn.getByTestId('chat-thread-card-fold-key')
        await expect(row).toHaveText('Acknowledged')
        await row.click()
      }
      await expect(drawn.getByTestId('chat-thread-card-title')).toHaveText(own.title)
      await expect(drawn).toContainText(SAYS.last)
      await asksNothing(drawn)
      await shot(page, `${name}-2-chat-card`)

      // The link: the card opens over what he reads.
      await hist.locator('a.thread-link', { hasText: other.id }).first().click()
      const there = cardIn(page.locator('body'), other.id).first()
      await readsClosed(there, light)
      await shot(page, `${name}-2-link`)
      await reopens(page, there, shed.id, other.id)
      await expect(there.getByTestId('org-thread-reopen')).toHaveCount(0)
      await page.keyboard.press('Escape')

      // Its title opens the thread in this task's own Threads.
      await drawn.getByTestId('chat-thread-card-title').click()
      const pane = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`).getByTestId('session-threads-pane')
      await readsClosed(cardIn(pane, own.id), light)
      await shot(page, `${name}-2-pane`)
      expect(errors).toEqual([])
    })

    test('put back with what he never pressed: its lines say "Earlier", and under them each says how it ended', async ({ page }) => {
      const own = BACK[name]!, line = `<walnut-card thread="${own.id}" state="answered" latest="Twine"/>`
      await mockSession(page, [
        { role: 'user', text: 'BACK_ASK What do we tie it with?', timestamp: ago(23), msgId: 'back-u1' },
        { role: 'assistant', text: BACK_SAYS.never, hidden: `${cardOpenLine(own.id)}\n${line}`, rawText: [cardOpenLine(own.id), BACK_SAYS.never, line].join('\n'), timestamp: ago(23, 5), msgId: 'back-a2' },
      ], 'idle', undefined, { taskId: lead.id, project: lead.title })
      await pinPageFlags(page, flagsOf(light))
      const hist = await open(page)
      await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
      await page.setViewportSize({ width, height: phone ? 844 : 900 })
      await waitForWs(page)
      const drawn = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${own.id}"]`)
      // It stands whole till he had it on his screen (chat-card-handled.ts `unseen`), and says how it ended.
      await expect(drawn).toContainText('Put back', { timeout: 60_000 })
      await expect(drawn).not.toContainText('Acknowledged')
      if (light) {
        await drawn.getByTestId('chat-thread-card-says').click()
        await expect(drawn).toHaveText('Earlier')
      }
      await shot(page, `${name}-4-back-chat`)
      if (light) await drawn.getByTestId('chat-thread-card-fold-key').click()
      await expect(drawn).toContainText('Put back')

      await drawn.getByTestId('chat-thread-card-title').click()
      const card = cardIn(page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`).getByTestId('session-threads-pane'), own.id)
      const lines = card.locator('[data-testid="org-thread-handled"], [data-testid="org-request-read"], [data-testid="org-thread-box-line"]').filter({ visible: true })
      await expect(lines.first()).toBeVisible({ timeout: 30_000 })
      await expect(lines.first()).toContainText('Earlier')
      await expect(card).not.toContainText('Acknowledged')
      await shot(page, `${name}-4-back-folded`)
      // Every line of it open.
      await expect(async () => {
        const shut = lines.and(card.locator('[aria-expanded="false"]'))
        if (await shut.count()) { await shut.first().click(); throw new Error('a line was shut') }
      }).toPass({ timeout: 20_000 })
      const row = (words: string) => card.getByTestId('org-request-response').filter({ hasText: words })
      await expect(row(BACK_SAYS.never)).toContainText('Put back')
      await expect(row(BACK_SAYS.ask)).toContainText('No longer asked')
      await asksNothing(card)
      await shot(page, `${name}-4-back-open`)
    })
  })
}

test('the search of the Threads view itself draws it among its hits; the list under it is as it was, after another page and a reload too', async ({ page }) => {
  const docs: Doc[] = [{ node: garden.id, threadId: FOUND.id, title: FOUND.title, reply: SAYS.last }, { node: garden.id, threadId: RECENT, title: `Gate hinge ${STAMP}`, reply: 'Oiled.' }]
  await stubThreadLane(page, docs)
  const pane = await openPane(page, garden.sid, 1568, { ...flagsOf(false), threads_search: true })
  const list = pane.getByTestId('org-threads'), group = archived(list)
  const rows = () => list.locator('[data-testid="org-thread"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
  await expect(cardIn(list, OPEN)).toBeVisible({ timeout: 30_000 })
  const was = { group: await group.innerText(), rows: await rows() }
  await fieldOf(pane).fill(STAMP)
  await expect(found(pane)).toHaveCount(2, { timeout: 20_000 })
  // Folded to its line, as the closed card of two days ago beside it.
  await layerOf(pane).getByTestId('threads-found-hit').filter({ hasText: FOUND.title }).getByText('Show', { exact: true }).click()
  await readsClosed(cardIn(layerOf(pane), FOUND.id))
  await shot(page, '1568-in-view-search')
  await fieldOf(pane).fill('')
  await expect(layerOf(pane)).toHaveCount(0)
  expect({ group: await group.innerText(), rows: await rows() }).toEqual(was)
  await page.reload()
  await expect(cardIn(list, OPEN)).toBeVisible({ timeout: 30_000 })
  expect({ group: await group.innerText(), rows: await rows() }).toEqual(was)

  // Opened by a link it stands in Archived, as every closed card he asks for; once he asks for another, it is out of the list again.
  const asks = (threadId: string) => page.evaluate((detail) => { window.dispatchEvent(new CustomEvent('walnut:open-thread-link', { detail })) }, { threadId, node: garden.id })
  await asks(FOUND.id)
  await readsClosed(cardIn(group, FOUND.id))
  // Another page and back: he is where he was, the card before him.
  const top = async () => Math.round((await cardIn(group, FOUND.id).boundingBox())?.y ?? -1e4)
  const at = await top()
  await page.locator('#primary-sidebar').getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL(/settings/)
  await page.goBack()
  await expect(cardIn(group, FOUND.id)).toBeVisible()
  await expect.poll(async () => Math.abs((await top()) - at), { timeout: 5_000 }).toBeLessThanOrEqual(2)
  await asks(RECENT)
  await expect(cardIn(list, FOUND.id)).toHaveCount(0)
  await expect(cardIn(group, RECENT)).toBeVisible()
  expect((await group.innerText()).match(/Archived\s+(\d+)/)?.[1]).toBe('1')
})

for (const width of WIDTHS) {
  test(`the id of a card merged into another opens that one card, asked for once, at ${width}`, async ({ page }) => {
    const f = FOLDED[width]!, node = beds[width]!, asked: string[] = []
    page.on('request', (r) => { const id = new URL(r.url()).pathname.match(/\/threads\/(th-[a-f0-9]+)$/)?.[1]; if (id && r.method() === 'GET') asked.push(id) })
    const pane = await openPane(page, node.sid, 1568, flagsOf(false))
    if (width !== 1568) await page.setViewportSize({ width, height: 844 })
    const list = pane.getByTestId('org-threads'), group = archived(list)
    const asks = (threadId: string) => page.evaluate((detail) => { window.dispatchEvent(new CustomEvent('walnut:open-thread-link', { detail })) }, { threadId, node: node.id })
    /** The Archived group: its count, and each card it draws. */
    const drawn = async () => ({ count: (await group.innerText()).match(/Archived\s+(\d+)/)?.[1], ids: (await group.locator('[data-testid="org-thread"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))).sort() })
    /** The open card changes on the server, and the list shows it: one more read of the list. */
    const listChanges = async (title: string) => {
      expect((await page.request.patch(`/api/v1/tasks/${node.id}/threads/${f.open}`, { data: { title } })).ok()).toBe(true)
      await expect(cardIn(list, f.open)).toContainText(title)
    }
    await expect(cardIn(list, f.open)).toBeVisible({ timeout: 30_000 })

    // Into a card the list holds: that card opens, and it is there once.
    await asks(f.intoRecent)
    await readsClosed(cardIn(group, f.recent).first())
    expect(await drawn()).toEqual({ count: '1', ids: [f.recent] })
    for (let i = 1; i <= 3; i++) await listChanges(`Carrot row ${i}`)
    expect(await drawn()).toEqual({ count: '1', ids: [f.recent] })
    expect(asked).toEqual([f.intoRecent])
    await shot(page, `${width}-merged-into-recent`)

    // Another old card beside it: each once.
    await asks(f.third)
    await readsClosed(cardIn(group, f.third).first())
    expect(await drawn()).toEqual({ count: '2', ids: [f.recent, f.third].sort() })

    // Into a card that is an old one itself: that one opens, never the record of the merge.
    asked.length = 0
    await asks(f.intoLong)
    await readsClosed(cardIn(group, f.long).first())
    expect(await drawn()).toEqual({ count: '2', ids: [f.recent, f.long].sort() })
    await listChanges('Carrot row 4')
    expect(asked).toEqual([f.intoLong])
    await shot(page, `${width}-merged-into-old`)

    // A change of the old card elsewhere, with the card open: read again, and drawn.
    expect((await page.request.patch(`/api/v1/tasks/${node.id}/threads/${f.long}`, { data: { title: 'Leek bed by the gate' } })).ok()).toBe(true)
    await expect(cardIn(group, f.long)).toContainText('Leek bed by the gate')
    expect(await drawn()).toEqual({ count: '2', ids: [f.recent, f.long].sort() })
  })
}
