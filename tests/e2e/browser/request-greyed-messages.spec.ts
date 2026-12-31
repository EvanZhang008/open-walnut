/**
 * A Request's messages once he has pressed Acknowledge on some (experiment threads_request_response; 2026-12-25, a check at
 * 2504 and 390 wide). A node's Threads-only view, real server, his real presses, invented garden threads:
 *
 *  1. Four messages acknowledged one after another: one Undo and one Clear all on the screen, with the last press; the others
 *     keep their word in their row, plain grey words. No press moves anything. Undo gives the keys back to the press before.
 *  2. Clear all folds what he greyed inside a Request that still has something unread, and what he reads stays where it is;
 *     the line's count is whole beside its times.
 *  3. Greyed, a Request's name has a ground of its own while his words scroll under it, light and dark, the card greyed or that
 *     Request alone, or opened from its line.
 *  4. An option picked reads the news over it in its Request too: it says "Acknowledged", or "Replied" once he comes back, with no Acknowledge beside it and nothing that says it needs
 *     him, at once and once he comes back, where the Request is one line that says what he chose.
 *  5. What he is through with is a line the moment a card opens (1568 and 390 wide), whatever else keeps its Request whole: a decision in a box
 *     of its own, a question nobody answered beside words that only tell how the work goes, news after a first post with no record.
 *  6. The short card above a chat (1568 and 390 wide): the newest answer acknowledged greys where it stands, and with the card drawn
 *     anew the older one he has not read is there with its own key, till none is left; "Needs you" is never over nothing.
 *
 * Stills: test-results/request-greyed/<step>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { pinPageFlags } from './page-flags'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Greyed requests ${STAMP}`
const STILLS = process.env.REQUEST_GREYED_STILLS ?? 'test-results/request-greyed'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const SERVER_ON = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true }
const SIZES = [{ w: 2504, h: 1363, tag: 'a' }, { w: 390, h: 844, tag: 'b' }] as const
const LOOKS = [{ w: 1568, h: 1003, tag: 'c' }, SIZES[1]] as const
type Size = (typeof SIZES)[number] | (typeof LOOKS)[number]
const threadId = (s: Size, n = 1) => `th-0000002e${s.tag}0${n}0`
const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
const lead = { task: '', sid: '' }
/** A lead whose chat is on the page (mocked), its thread above it; one per width, for each reads its own. */
const chats = LOOKS.map((s) => ({ s, task: '', project: `Short card ${s.w} ${STAMP}` }))
let releaseServer: RestoreServerFlags | undefined

type Said = readonly [minAgo: number, text: string, read: boolean]
/** One message of his with the replies to it, as the store writes them. */
function asked(s: Size, n: number, req: number, minAgo: number, text: string, asks: string, replies: readonly Said[]) {
  return {
    id: `tm-0000002e${s.tag}${String(n).padStart(3, '0')}`, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true, asks,
    replies: replies.map(([m, words, read], k) => ({ name: `A${k + 1}`, id: `rp-0000002e${s.tag}${n}${k}f`, at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', placed: true, text: words, ...(read ? { acted: { how: 'ack', at: at(m - 1) } } : {}) })),
  }
}
const long = (what: string) => `${what} ${'The bench by the door stays where it is, and the two by the wall go out on Friday. '.repeat(5)}`
const benches = (s: Size, n: number) => ({
  id: threadId(s, n), title: `Which benches go out this week ${n} ${STAMP}`, titled: true, state: 'answered', createdAt: at(3000), updatedAt: at(5), latest: 'Two go out on Friday, the rest wait for the paint',
  messages: [
    asked(s, n * 10 + 1, n * 10 + 1, 2900, 'which benches are done', 'Which benches are done?', [[2890, 'Two of nine.', true], [2870, 'Three of nine.', true], [90, long('Five of nine.'), false], [80, long('Six of nine.'), false], [70, long('Seven of nine.'), false], [60, long('Eight of nine.'), false], [50, long('All nine.'), false]]),
    asked(s, n * 10 + 2, n * 10 + 2, 45, 'who carries them', 'Who carries them?', [[40, long('Two of us.'), false], [30, long('The cart is back.'), false]]),
  ],
})
/** The decision's card: looked at in the visit he picks in, after he comes back, and after that in Time. */
const VENTS = { 'in the same visit': 4, 'once he comes back': 5, 'once he comes back, in Time': 6 } as const
/** A decision with news he has not read over it, its own on each card (one question on two cards is one decision: his choice on either ends both, 2026-12-27). */
const vent = (s: Size, n: number) => {
  const ask = `Order vent ${n} of the ${s.w === 390 ? 'small' : 'long'} roof now, or on Monday?`, words = 'Please decide: the shop has one today for 90 euros, or a better one on Monday.', labels = ['Order it now', 'Wait until Monday'], when = at(10)
  const reply = (k: number, minAgo: number, more: object) => ({ name: `A${k}`, id: `rp-0000002e${s.tag}9${n}${k}`, at: at(minAgo), filedAt: at(minAgo), placed: true, ...more })
  return {
    id: threadId(s, n), title: `The vent for the roof ${n} ${STAMP}`, titled: true, state: 'needs', createdAt: at(90), updatedAt: when, latest: 'Which vent, and when',
    ask, askId: `ask-vent-${s.w}-${n}`, needsAt: when, reply: words, replyAt: when, replyIs: 'reply', options: labels.map((label, i) => ({ id: `o${i + 1}`, label })),
    messages: [{ ...asked(s, 90 + n, 90 + n, 60, 'the roof needs a vent that opens by itself', 'Which vent for the roof?', []), replies: [
      reply(1, 50, { kind: 'working', from: 'summary', text: 'Six orders became two.', acted: { how: 'ack', at: at(48) } }),
      reply(2, 40, { kind: 'update', from: 'summary', text: 'The first order is written.' }),
      reply(3, 10, { kind: 'ask', from: 'ask', text: words, ask, options: labels, askId: `ask-vent-${s.w}-${n}` }),
    ] }],
  }
}
/** Three cards with something for him in a Request beside what he is through with. */
const THROUGH = { decides: 7, waits: 8, post: 9 } as const
const through = (s: Size) => {
  const id = (n: number, k: number) => `rp-0000002e${s.tag}8${n}${k}`
  const reply = (n: number, k: number, minAgo: number, text: string, more: object = {}) => ({ name: `A${k}`, id: id(n, k), at: at(minAgo), filedAt: at(minAgo), kind: 'answer', from: 'answer', placed: true, text, ...more })
  const read = (minAgo: number) => ({ acted: { how: 'ack', at: at(minAgo) } }), told = (minAgo: number) => ({ kind: 'update', from: 'summary', told: true, acted: { how: 'told', at: at(minAgo) } })
  const base = (n: number, title: string, more: object) => ({ id: threadId(s, n), title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(400), updatedAt: at(5), ...more })
  const ask = 'Which bed gets the beans?', askId = `ask-beans-${s.w}`, labels = ['East', 'West']
  const drain = asked(s, 81, 81, 90, 'does the bed drain', 'Does the bed drain?', [])
  return [
    base(THROUGH.decides, 'Beans for the beds', { state: 'needs', ask, askId, needsAt: at(20), options: labels.map((label, i) => ({ id: `o${i + 1}`, label })), messages: [{ ...asked(s, 80, 80, 90, 'dig both beds', 'Dig both beds', []), replies: [
      reply(7, 1, 80, 'The first bed is dug.', read(75)), reply(7, 2, 70, 'The second bed is dug.', read(65)), reply(7, 3, 20, ask, { kind: 'ask', from: 'ask', ask, askId, options: labels }),
    ] }] }),
    base(THROUGH.waits, 'The bed by the wall', { state: 'working', messages: [
      { ...drain, ownAnswer: true, replies: [reply(8, 1, 80, 'It drains by noon.')] },
      { ...asked(s, 82, 82, 50, 'and how deep is it', '', []), asks: undefined, ownAnswer: true, sameAs: drain.id, replies: [reply(8, 2, 40, 'Still at it: the tape is out.', told(40)), reply(8, 3, 30, 'One side is measured.', told(30))] },
    ] }),
    base(THROUGH.post, 'Beds in winter', { messages: [], entriesRead: { opener: at(390) }, opener: { id: id(9, 0), from: 'node', by: `task:${lead.task}`, at: at(390), text: 'The beds this winter.', req: 89, round: 'A', replies: [reply(9, 16, 60, 'The first bed is covered.', { kind: 'update', from: 'summary' })] } }),
  ]
}

/** One question of his with three answers, none read. */
const HOSES = ['The front hose is mended.', 'The back hose has a new tap.', 'Both hoses hold their water.'] as const
const hoses = (s: Size) => ({
  id: threadId(s, 1), title: `Mend the hoses ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), reply: HOSES[2], replyAt: at(5),
  messages: [{ ...asked(s, 71, 71, 50, 'mend both hoses', 'Mend both hoses', [[40, HOSES[0], false], [20, HOSES[1], false], [5, HOSES[2], false]]), sid: MOCK_SESSION_ID, answer: { text: HOSES[2], at: at(5), sid: MOCK_SESSION_ID } }],
})

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pond ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  writeLeadThreads(walnutHome, lead.task, SIZES.flatMap((s) => [benches(s, 1), benches(s, 2), ...Object.values(VENTS).map((n) => vent(s, n))]).concat(LOOKS.flatMap(through) as never[]))
  for (const c of chats) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shed ${STAMP}`, project: c.project, source: 'local' })).task.id)
    c.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: c.project })).task.id
    made.push(c.task)
    writeLeadThreads(walnutHome, c.task, [hoses(c.s)])
  }
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function openCard(page: Page, s: Size, n: number): Promise<Locator> {
  await page.setViewportSize({ width: s.w, height: s.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${threadId(s, n)}"]:not([data-copy])`)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
    await card.first().waitFor({ timeout: 2_000 }).catch(() => undefined)
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return card
}
const cardN = (card: Locator, n: number) => card.locator(`[data-request][data-n="${n}"]`)
const still = async (page: Page, name: string, s: Size) => { fs.mkdirSync(STILLS, { recursive: true }); await page.screenshot({ path: `${STILLS}/${name}-${s.w}.png`, animations: 'disabled' }) }
/** He looks at each answer of Request `n` he has not had on his screen: "Acknowledge all" is there for what he has seen (had-on-screen.ts). */
async function looksAt(card: Locator, n: number): Promise<void> {
  const unseen = cardN(card, n).locator('[data-not-on-screen]')
  await expect(async () => { if (await unseen.count()) { await unseen.first().evaluate((el) => el.scrollIntoView({ block: 'center' })); expect(await unseen.count()).toBe(0) } }).toPass({ timeout: 30_000 })
}
const top = (el: Locator) => el.evaluate((x) => x.getBoundingClientRect().top)

const place = (card: Locator) => card.evaluate((el) => [...el.querySelectorAll('.org-request-title, .org-thread-bubble, .org-request-words, .org-request-foot, .org-thread-entry-meta')].map((x) => Math.round(x.getBoundingClientRect().top * 2) / 2))
const undos = (card: Locator) => card.getByRole('button', { name: 'Undo', exact: true }).filter({ visible: true })
const clears = (card: Locator) => card.getByTestId('thread-ack-stay-clear').filter({ visible: true })
/** How see-through the ground of each Request's name is (1: solid). */
const grounds = (card: Locator) => card.evaluate((el) => [...el.querySelectorAll('.org-request-title')].filter((x) => getComputedStyle(x).position === 'sticky').map((x) => {
  const c = document.createElement('canvas').getContext('2d')!
  c.fillStyle = getComputedStyle(x).backgroundColor
  c.fillRect(0, 0, 1, 1)
  return c.getImageData(0, 0, 1, 1).data[3]! / 255
}))

for (const s of SIZES) {
  test(`acknowledged one after another, the last press alone has keys, and Hide all folds what he greyed (${s.w})`, async ({ page }) => {
    const card = await openCard(page, s, 1)
    const box = cardN(card, 1), said = (words: string) => box.getByTestId('org-request-response').filter({ hasText: words })
    // Below the pinned names: what he reads.
    const press = async (words: string) => {
      const key = said(words).getByRole('button', { name: 'Acknowledge', exact: true })
      await key.scrollIntoViewIfNeeded()
      const before = await place(card)
      await key.click()
      await expect(said(words).getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
      expect(await place(card), `his press on "${words}" moves nothing`).toEqual(before)
    }
    // Its newest first: the Request is not grey while an older answer in it is his to read.
    const other = cardN(card, 2), older = other.getByTestId('org-request-response').filter({ hasText: 'Two of us' })
    await other.getByTestId('org-request-response').filter({ hasText: 'The cart is back' }).getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect(undos(card)).toHaveCount(1)
    await expect(other).not.toHaveAttribute('data-ack-stay-box', /.*/)
    await expect(other).toContainText('Needs you')
    await expect(older).toHaveAttribute('data-each', 'read')
    await older.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect(other).toHaveAttribute('data-ack-stay-box', /.*/)
    for (const words of ['Five of nine', 'Six of nine', 'Seven of nine', 'Eight of nine']) await press(words)
    await expect(undos(card)).toHaveCount(1)
    await expect(clears(card)).toHaveCount(1)
    for (const words of ['Five of nine', 'Six of nine', 'Seven of nine', 'Eight of nine']) expect((await said(words).innerText()).split('Acknowledged').length - 1, `"${words}" says it is acknowledged, once`).toBe(1)
    const word = said('Eight of nine').locator('.thread-ack-stay-label').filter({ hasText: 'Acknowledged' }).last()
    expect(await word.evaluate((el) => getComputedStyle(el).backgroundColor), 'a word, no third key').toBe('rgba(0, 0, 0, 0)')
    await still(page, '1-four-pressed', s)
    await undos(card).click()
    await expect(said('Eight of nine').getByRole('button', { name: 'Acknowledge', exact: true })).toBeVisible()
    await expect(said('Seven of nine').getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
    await expect(undos(card)).toHaveCount(1)
    await press('Eight of nine')

    const last = said('All nine')
    await last.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const at0 = await top(last)
    await clears(card).click()
    const fold = box.getByTestId('org-request-read')
    await expect(fold).toHaveCount(1)
    await expect(fold).toHaveText('Acknowledged')
    await expect(box.getByTestId('org-request-fold')).toHaveAttribute('data-holds', /^[67]$/)
    await expect(said('All nine')).toBeVisible()
    await expect(said('All nine').getByRole('button', { name: 'Acknowledge', exact: true })).toBeVisible()
    await expect(said('Five of nine')).toHaveCount(0)
    await expect.poll(async () => Math.abs((await top(last)) - at0), { message: 'what he reads stays where it is' }).toBeLessThan(2)
    await still(page, '2-cleared', s)
    await fold.scrollIntoViewIfNeeded()
    await still(page, '2-fold', s)
  })

  test(`a greyed Request's name has its own ground, and the names leave room for the words (${s.w})`, async ({ page }) => {
    let card = await openCard(page, s, 2)
    // That Request alone.
    await looksAt(card, 2)
    await cardN(card, 2).getByRole('button', { name: /^Acknowledge all/ }).click()
    await expect(cardN(card, 2)).toHaveAttribute('data-ack-stay-box', /.*/)
    expect(await grounds(card), 'one Request greyed').toEqual([1, 1])
    await looksAt(card, 1)
    await cardN(card, 1).getByRole('button', { name: /^Acknowledge all/ }).click()
    await expect(card).toHaveAttribute('data-ack-stay', /.*/)
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      expect(await grounds(card), `the card greyed, ${scheme}`).toEqual([1, 1])
      await cardN(card, 1).getByText('Six of nine').evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await still(page, `3-greyed-${scheme}`, s)
    }
    await page.emulateMedia({ colorScheme: 'light' })
    if (s.w < 700) {
      const heads = await cardN(card, 1).locator('.org-request-title').evaluate((el) => el.getBoundingClientRect().bottom - (el.closest('.org-thread')!.closest('[data-testid="threads-only-view"]')!.getBoundingClientRect().top))
      expect(heads, 'the list\'s row, the thread\'s name and the Request\'s').toBeLessThan(250)
    }
    // Back later: the two he handled are one line, which says no more than that (its name for a screen reader says which), and each is a line of its own in it.
    card = await openCard(page, s, 2)
    const both = card.getByTestId('org-request-fold').filter({ has: page.getByRole('button', { name: 'Acknowledged: Requests 1 to 2' }) })
    await expect(both).toHaveCount(1)
    await expect(cardN(card, 1)).toHaveCount(0)
    await both.getByTestId('org-request-read').click()
    await cardN(card, 1).getByTestId('org-thread-box-line').click()
    expect(await grounds(card), 'opened from its line').toEqual([1])
    await still(page, '3-line-open', s)
  })

  for (const [when, n] of Object.entries(VENTS)) test(`an option picked reads the news over it, seen ${when}: it says so once, with no key beside it (${s.w})`, async ({ page }) => {
    const news = 'The first order is written.', id = threadId(s, n)
    let card = await openCard(page, s, n)
    const its = card.getByTestId('org-request-response').filter({ hasText: news })
    await expect(its.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }), 'the news is his to read').toHaveCount(1)
    await expect(card.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }), 'and the decision has its own').toHaveCount(2)
    await looksAt(card, 1)
    await card.getByTestId('org-thread-options').getByRole('button', { name: 'Wait until Monday' }).click()
    await expect(card.locator('[data-chosen="true"]')).toHaveText('Wait until Monday')
    const row = async () => (((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; state: string; status5?: { messages: Record<string, string> } }> }).threads.find((t) => t.id === id))
    await expect.poll(async () => (await row())?.status5?.messages[`rp-0000002e${s.tag}9${n}2`]).toBe('acknowledged')
    if (n > 4) card = await openCard(page, s, n)
    if (n === 6) {
      const view = page.locator(`.session-panel[data-session-id="${lead.sid}"]`).filter({ visible: true })
      await view.getByTestId('org-threads-view-time').click()
      await view.getByTestId('org-threads-time-conversation').click()
      card = view.locator(`[data-testid="thread-time-item"][data-thread-id="${id}"]`)
      // Nothing in it asks for him, so it is behind the list's last line, which comes as its end is in sight.
      const rest = view.getByTestId('thread-time-rest'), end = view.getByTestId('thread-time-end')
      await expect.poll(async () => { if (await end.isVisible()) await end.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => undefined); return rest.isVisible() }, { timeout: 30_000 }).toBe(true)
      await expect(card).toHaveCount(0)
      await rest.click()
      await expect(card).toHaveCount(1)
      await card.scrollIntoViewIfNeeded()
    }
    await still(page, `4-picked-${n}`, s)
    if (n > 4) {
      // What he is through with is one line, which says no more than that; opened, line by line, all of it is there, his choice marked.
      await expect(card).toContainText('Which vent for the roof?')
      if (n === 5) await expect(card).toContainText('Acknowledged')
      await expect(card, 'what he chose is said where the decision stands').not.toContainText('Chose')
      await expect(card.getByText(news)).toHaveCount(0)
      const shut = card.locator('[aria-expanded="false"]:not(.org-thread-head *, .org-thread-head)').filter({ hasText: /Acknowledged|Replied|Request|vent/ }).filter({ visible: true })
      for (let i = 0; i < 4 && !(await card.getByText(news).count()); i++) { await shut.first().click(); await framesDrawn(page, 10) }
      await expect(card.getByText(news)).toBeVisible()
      await expect(card.locator('[data-chosen="true"]')).toHaveText('Wait until Monday')
      await still(page, `4-opened-${n}`, s)
    } else await expect(card.locator('.org-thread-head')).not.toContainText('Needs you')
    await expect(card.locator('.org-request-title').first()).not.toContainText('Needs you')
    await expect(card.getByRole('button', { name: /^Acknowledge(?!d)/ }).filter({ visible: true })).toHaveCount(0)
    const said = card.getByTestId('org-request-response').filter({ hasText: news })
    await expect(said).not.toContainText('Needs you')
    // Under his eyes it is acknowledged; come back to, his choice is his reply to the whole Request (request-replied.ts).
    const word = n > 4 ? 'Replied' : 'Acknowledged'
    expect((await said.innerText()).match(/Acknowledged|Replied/g), 'says so once').toEqual([word])
  })
}

for (const s of LOOKS) test(`what he is through with is a line as its card opens (${s.w})`, async ({ page }) => {
  const names = (card: Locator) => card.locator('.org-request-response, [data-testid="org-request-read"]').evaluateAll((all) => all.map((x) => (x as HTMLElement).innerText.replace(/\s+/g, ' ').trim()))
  let card = await openCard(page, s, THROUGH.decides)
  await expect(card.getByTestId('org-request-read')).toHaveText('Acknowledged')
  await expect(card.getByText('The first bed is dug.')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-options')).toBeVisible()
  await still(page, '5-decides', s)
  await card.getByTestId('org-request-read').click()
  await expect(card.getByText('The first bed is dug.')).toBeVisible()

  card = await openCard(page, s, THROUGH.waits)
  expect(await names(card)).toEqual([expect.stringMatching(/^It drains by noon\..*Needs you/), expect.stringMatching(/^Acknowledged/)])
  await expect(card.getByText(/no reply yet/i), 'no word on whether a sentence of his is answered').toHaveCount(0)
  await still(page, '5-waits', s)
  // His press moves nothing and folds nothing.
  const before = await place(card)
  await card.getByRole('button', { name: 'Acknowledge', exact: true }).first().click()
  await expect(undos(card)).toHaveCount(1)
  expect(await place(card)).toEqual(before)

  card = await openCard(page, s, THROUGH.post)
  expect(await names(card)).toEqual([expect.stringMatching(/^Acknowledged/), expect.stringMatching(/^The first bed is covered\..*Needs you/)])
  await still(page, '5-post', s)
  const view = page.locator(`.session-panel[data-session-id="${lead.sid}"]`).filter({ visible: true })
  await view.getByTestId('org-threads-view-time').click()
  await view.getByTestId('org-threads-time-conversation').click()
  const item = view.locator(`[data-testid="thread-time-item"][data-thread-id="${threadId(s, THROUGH.post)}"]`).filter({ hasText: 'The first bed is covered.' })
  // The list grows as its end comes into sight.
  const end = view.getByTestId('thread-time-end')
  await expect.poll(async () => { if (!(await item.count()) && (await end.isVisible())) await end.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => undefined); return item.count() }, { timeout: 30_000 }).toBe(1)
  await item.scrollIntoViewIfNeeded()
  expect(await names(item)).toEqual([expect.stringMatching(/^Acknowledged/), expect.stringMatching(/^The first bed is covered\./)])
  await still(page, '5-post-conversation', s)
})

for (const c of chats) test(`the short card above a chat: the newest acknowledged, the older one he has not read stands there with its key (${c.s.w})`, async ({ page }) => {
  await pinPageFlags(page, [...PAGE_ON, 'top_thread', 'threads_modes', 'reply_thread_line'], [])
  await mockSession(page, Array.from({ length: 8 }, (_v, n) => ({ role: n % 2 ? 'assistant' : 'user', msgId: `sc-${n}`, timestamp: at(90 - n), text: n % 2 ? 'The shed is swept. SC_LAST' : 'how is the shed' })), 'idle', undefined, { taskId: c.task, project: c.project }, { 'session:send': {} })
  const chat = await open(page)
  await waitForWs(page)
  await expect(chat).toContainText('SC_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  await page.setViewportSize({ width: c.s.w, height: c.s.h })
  const top = panel.getByTestId('top-thread')
  const show = top.getByTestId('top-thread-show')
  if (await show.isVisible().catch(() => false)) await show.click()
  const card = top.locator(`[data-testid="org-thread"][data-thread-id="${threadId(c.s, 1)}"]:not([data-copy])`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  const key = card.getByRole('button', { name: 'Acknowledge', exact: true }), tops = () => card.evaluate((el) => [...el.querySelectorAll('[data-testid="org-thread-entry"], .org-thread-bubble, .org-thread-entry-meta')].map((x) => Math.round(x.getBoundingClientRect().top)))
  for (const [i, words] of [...HOSES].reverse().entries()) {
    await expect(card, 'one message, and it says it is his to read').toContainText(words)
    await expect(card.getByTestId('org-thread-state')).toContainText('Needs you')
    for (const other of HOSES) if (other !== words) await expect(card).not.toContainText(other)
    await expect(key).toHaveCount(1)
    await still(page, `6-short-${i + 1}-before`, c.s)
    const was = await tops()
    await key.click()
    await expect(card.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
    await expect(card, 'greyed where it stands, whole').toContainText(words)
    expect(await tops(), 'his press moves nothing').toEqual(was)
    await still(page, `6-short-${i + 1}-greyed`, c.s)
    await card.getByTestId('thread-ack-stay-clear').click()
    if (i < 2) await expect(card).not.toContainText(words)
  }
  await expect(top, 'nothing is left for him').toHaveCount(0)
})
