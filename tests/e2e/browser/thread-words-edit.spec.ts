/**
 * A thread's title and Description are edited in place on its open card
 * (web/src/components/org/thread-words-edit.tsx), on every card that draws them: the node's own card
 * and a task below's card in the Threads list, and the card in the chat. For each: a press, new words,
 * a save, and a reload shows them; Escape and a blank field keep the old ones; a save that does not go
 * keeps his words and says so; an update meanwhile takes neither the field nor the card's place; the
 * head is as tall while he edits as before and after. A folded row opens at a press and never edits.
 *
 * Invented garden data on a real server; the chat's rows are mocked over the same threads. TITLE_EDIT_SHOTS
 * names where the stills go.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type Response } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open as openSession, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { nodeSays, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Words edit ${STAMP}`
const SHOTS = process.env.TITLE_EDIT_SHOTS ?? 'test-results/thread-words-edit'
const FLAGS = [
  'threads_conversation_status', 'threads_ack_stays', 'threads_box_input', 'threads_card_boxes', 'threads_card_full', 'threads_card_whole',
  'threads_fold_by_state', 'threads_layers', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up',
  'threads_reply_is_card', 'threads_reply_tag', 'threads_ack_every_card', 'threads_keys_below', 'threads_chat_cards', 'threads_feed_stable',
]
const T = { own: 'th-00000000e101', fold: 'th-00000000e102', below: 'th-00000000e103', plain: 'th-00000000e104', chat: 'th-00000000e105', fresh: 'th-00000000e106', shut: 'th-00000000e108' }
const LONG = `Which of the climbing beans go up the south fence this year, and which ones stay in the pots by the kitchen door ${STAMP.slice(-4)}`
const DESC = 'The beans need a place before the last frost. See https://example.com/beans for the kinds.'
const made: string[] = []
const ids = { lead: '', below: '', chat: '', sid: '' }
const nodeOf = (id: string) => (id === T.below ? ids.below : id === T.chat ? ids.chat : ids.lead)
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'default' })
test.setTimeout(120_000)

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const ANSWER = 'WE_ANSWER The runner beans go up the fence, the dwarf ones stay in the pots.'
const thread = (id: string, title: string, more: Record<string, unknown> = {}) => ({
  id, title, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(20), latest: 'Runner beans up the fence', latest_at: at(20), description: DESC,
  messages: [{ id: id.replace('th-', 'tm-'), at: at(30), text: 'WE_ASK where do the beans go?', via: 'chat', sid: MOCK_SESSION_ID, answer: { at: at(20), text: ANSWER, part: true, sid: MOCK_SESSION_ID } }],
  ...more,
})

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beans ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Berry crew ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  ids.chat = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bean chat ${STAMP}`, project: `Bean chat ${STAMP}`, source: 'local' })).task.id
  made.push(ids.lead, ids.below, ids.chat)
  for (const id of [ids.below, ids.chat]) await send(request, 'patch', `/api/tasks/${id}`, { threads_on: true })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, ids.lead, [thread(T.own, LONG), thread(T.fold, `Oil the garden gate ${STAMP}`), thread(T.plain, `Sharpen the shears ${STAMP}`, { description: undefined }),
    thread(T.shut, `Rake the gravel ${STAMP}`),
    // His new subject, not placed by the agent yet: in Pending triage.
    thread(T.fresh, `Paint the bird house ${STAMP}`, { state: 'working', forNow: new Date().toISOString(), messages: [{ id: 'tm-00000000e106', at: at(1), text: 'WE_ASK paint the bird house', via: 'chat', sid: MOCK_SESSION_ID }] })])
  writeLeadThreads(walnutHome, ids.chat, [thread(T.chat, LONG)])
  writeLeadThreads(walnutHome, ids.below, [thread(T.below, `Net the blueberries ${STAMP}`, { state: 'needs', ask: 'Fine net or coarse net?', needsAt: at(20), user_kind: 'user_own', user_kind_why: 'It spends his own money.' })])
  // The lead reads as its Threads alone, on Home: the whole width of the page is the list's.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${ids.lead}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

const cardIn = (page: Page, id: string) => page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
const stored = async (request: APIRequestContext, id: string) =>
  (await (await request.get(`/api/v1/tasks/${nodeOf(id)}/threads/${id}`)).json()).thread as { title: string; description?: string; state: string }

/** The lead's Threads on Home, the card `id` open. */
async function openList(page: Page, id: string): Promise<Locator> {
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS, ['top_thread'])
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  await expect(page.locator(`.session-panel[data-session-id="${ids.sid}"]`).getByTestId('threads-only-view')).toBeVisible({ timeout: 30_000 })
  return openCard(page, id)
}
/** Its group and its own row opened; the row by a press on its title, which edits nothing. */
async function openCard(page: Page, id: string): Promise<Locator> {
  const card = cardIn(page, id)
  await expect(page.locator('section[data-testid="org-thread-group"]').first()).toBeVisible({ timeout: 30_000 })
  for (let i = 0; i < 8 && !(await card.isVisible()); i++) {
    const shut = page.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]').first()
    if (!(await shut.count())) break
    await shut.click()
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
  // One line, in any group, Pending triage too: nothing on it is his to read yet (thread-fold-default.ts cardStartsFolded).
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-folded')).toHaveCount(0)
  if ((await card.getAttribute('data-folded')) === 'true') {
    await card.getByTestId('org-thread-title').click()
    await expect(card).not.toHaveAttribute('data-folded', 'true')
    await expect(card.getByRole('textbox', { name: /^Thread / })).toHaveCount(0)
  }
  return card
}

/** The chat with one card of the thread, over mocked rows. */
async function openChat(page: Page): Promise<Locator> {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const open = cardOpenLine(T.chat), end = `<walnut-card thread="${T.chat}" state="answered" latest="Runner beans up the fence"/>`
  const rows = [
    { role: 'user', text: 'WE_ASK where do the beans go?', timestamp: at(30), msgId: 'we-u1' },
    { role: 'assistant', text: ANSWER, hidden: `${open}\n${end}`, timestamp: at(20), msgId: 'we-1', wrote: [{ id: T.chat, title: LONG, turnAt: at(20) }] },
  ]
  await mockSession(page, rows, 'idle', undefined, { taskId: ids.chat, project: `Bean chat ${STAMP}` })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(r.role === 'assistant' ? { rawText: `${open}\n${ANSWER}\n${end}` } : {}) })), cursor: rows.length, delta: false } })
  })
  const hist = await openSession(page)
  await waitForWs(page)
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
  const card = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${T.chat}"]`)
  await expect(card).toBeVisible({ timeout: 60_000 })
  return card
}

type What = 'title' | 'description'
const field = (card: Locator, what: What) => card.getByTestId(`org-thread-${what}-input`)
/** Where every part of the card stands, from the card's own top. */
const parts = (card: Locator) => card.evaluate((el) => {
  const top = el.getBoundingClientRect().top
  // The title's own width is its press, the words' alone; its place and height are the head's.
  return ['.org-thread-title, .chat-thread-card-title', '.org-thread-tldr', '.org-thread-description-row', '.org-thread-description', '.org-thread-boxes-ground, .chat-thread-card-words']
    .map((s) => el.querySelector(s)?.getBoundingClientRect()).map((r, i) => (r ? [r.top - top, r.height, r.left, ...(i ? [r.width] : [])].map((n) => Math.round(n * 10) / 10) : null)).concat([[Math.round(el.getBoundingClientRect().height * 10) / 10]])
})

/** The height of the name with every line of it: a narrow card shows two, and opens the rest while he writes it (thread-keys-below.css). */
const wholeName = (card: Locator) => card.locator('.org-thread-title, .chat-thread-card-title').first().evaluate((el) => {
  const was = el.style.cssText
  el.style.setProperty('-webkit-line-clamp', 'none')
  const height = Math.round(el.getBoundingClientRect().height * 10) / 10
  el.style.cssText = was
  return height
})
/** `was` with the name `whole`: what is under it goes down by the lines that came, and by nothing else. */
const roomFor = (was: Awaited<ReturnType<typeof parts>>, whole: number) => {
  const more = whole - was[0]![1]!, down = (n: number) => Math.round((n + more) * 10) / 10
  return was.map((p, i) => (!p || !more ? p : i === 0 ? [p[0], whole, ...p.slice(2)] : [down(p[0]!), ...p.slice(1)]))
}

/** The same, once two reads a moment apart agree: a card's late parts are in. */
async function settled(card: Locator): Promise<Awaited<ReturnType<typeof parts>>> {
  let was = await parts(card)
  await expect.poll(async () => { const last = JSON.stringify(was); was = await parts(card); return JSON.stringify(was) === last }, { intervals: [300] }).toBe(true)
  return was
}

interface Surface { name: string; id: string; card: (page: Page) => Promise<Locator>; press: (card: Locator, what: What) => Promise<void> }
const openWords = async (card: Locator) => {
  const toggle = card.getByTestId('org-thread-description-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
}
const pressIn = (title: string) => async (card: Locator, what: What) => {
  if (what === 'title') { await card.getByTestId(title).click(); return }
  await openWords(card)
  await card.getByTestId('org-thread-description').click({ position: { x: 6, y: 6 } })
}
const SURFACES: Surface[] = [
  { name: 'own card', id: T.own, card: (p) => openList(p, T.own), press: pressIn('org-thread-title') },
  { name: 'card of a task below', id: T.below, card: (p) => openList(p, T.below), press: pressIn('org-thread-title') },
  { name: 'chat card', id: T.chat, card: openChat, press: pressIn('org-thread-title-pencil') },
]

for (const s of SURFACES) {
  for (const what of ['title', 'description'] as const) {
    test(`${s.name}: the ${what} is edited in place, and nothing moves`, async ({ page, request }) => {
      let card = await s.card(page)
      const old = (await stored(request, s.id))[what]!
      if (what === 'description') await openWords(card)
      const before = await settled(card)
      // Escape keeps the old words, and the card where it was.
      await s.press(card, what)
      await expect(field(card, what)).toBeFocused()
      await expect(field(card, what)).toHaveValue(old)
      expect(await parts(card), 'the card while the field is open').toEqual(before)
      await field(card, what).fill('Words he takes back')
      await field(card, what).press('Escape')
      await expect(field(card, what)).toHaveCount(0)
      await expect(card).toBeVisible()
      expect(await parts(card), 'the card after Escape').toEqual(before)
      // A blank field keeps them too.
      await s.press(card, what)
      await field(card, what).fill('   ')
      await field(card, what).blur()
      await expect(field(card, what)).toHaveCount(0)
      expect((await stored(request, s.id))[what]).toBe(old)
      // A save that does not go: his words stay in the field, and it says so.
      const patches = `**/api/v1/tasks/*/threads/${s.id}`
      await page.route(patches, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, json: { error: 'no' } }) : r.fallback()))
      const next = `${what === 'title' ? 'Beans' : 'The beans go in on Sunday'} ${s.name} ${STAMP}`
      const save = what === 'title' ? 'Enter' : 'ControlOrMeta+Enter'
      await s.press(card, what)
      await field(card, what).fill(next)
      await field(card, what).press(save)
      await expect(card.getByTestId('org-thread-write-failed')).toHaveText(/not saved/i)
      await expect(field(card, what)).toHaveValue(next)
      await page.unroute(patches)
      // Sent again, it goes; a reload shows it. A new line is a line of the description, never of a title.
      if (what === 'description') { await field(card, what).press('End'); await field(card, what).press('Enter'); await field(card, what).pressSequentially('Water them first.') }
      const want = what === 'description' ? `${next}\nWater them first.` : next
      await field(card, what).press(save)
      await expect(field(card, what)).toHaveCount(0)
      expect((await stored(request, s.id))[what]).toBe(want)
      card = await s.card(page)
      if (what === 'title') await expect(card.getByTestId(s.name === 'chat card' ? 'chat-thread-card-title' : 'org-thread-title')).toHaveText(next)
      else { await openWords(card); await expect(card.getByTestId('org-thread-description')).toContainText('Water them first.') }
      // Leaving the field saves as well: the old words come back for the next surface.
      await s.press(card, what)
      await field(card, what).fill(old)
      await field(card, what).blur()
      await expect(field(card, what)).toHaveCount(0)
      expect((await stored(request, s.id))[what]).toBe(old)
    })
  }
}

/** The group the card is drawn in, 'gone' with none: read in one step, as a card that leaves between two would be waited for. */
const groupNow = (card: Locator) => card.evaluateAll(([el]) => (el ? el.closest('[data-testid="org-thread-group"]')?.getAttribute('data-group') ?? 'none' : 'gone'))

for (const s of SURFACES.slice(0, 2)) {
  test(`${s.name}: an update while he types takes neither his words nor the card's place`, async ({ page, request }) => {
    const card = await s.card(page)
    const group = () => card.evaluate((el) => el.closest('[data-testid="org-thread-group"]')?.getAttribute('data-group'))
    const [was, title] = [await group(), (await stored(request, s.id)).title]
    await s.press(card, 'title')
    await field(card, 'title').fill('Half a tit')
    const renamed = `Renamed meanwhile ${STAMP}`
    // The list's read that carries the update (a snoozed card of a task below leaves the lead's answer), and
    // the frames drawn after it: the card had its chance to take his words and its place.
    const carries = async (r: Response) => {
      const rows = ((await r.json().catch(() => ({}))) as { threads?: Array<{ id: string; title: string }> }).threads
      return !!rows && !rows.some((x) => x.id === s.id && x.title !== renamed)
    }
    const read = page.waitForResponse((r) => /\/api\/v1\/tasks\/[^/]+\/threads(\?|$)/.test(r.url()) && r.request().method() === 'GET' && carries(r))
    await send(request, 'patch', `/api/v1/tasks/${nodeOf(s.id)}/threads/${s.id}`, { snooze: new Date(Date.now() + 86_400_000).toISOString(), title: renamed })
    await read
    await framesDrawn(page, 30)
    await expect(field(card, 'title')).toBeFocused()
    await field(card, 'title').pressSequentially('le j k')
    await expect(field(card, 'title')).toHaveValue('Half a title j k')
    expect(await group()).toBe(was)
    await field(card, 'title').press('Escape')
    // The news is drawn once he is done.
    await expect.poll(() => groupNow(card), { timeout: 15_000 }).not.toBe(was)
    await send(request, 'patch', `/api/v1/tasks/${nodeOf(s.id)}/threads/${s.id}`, { title, snooze: '' })
  })
}

// A card he replies on that left the list took his field with it, and the next keys were lost (2026-12-24).
// (An update that moves it to another group waits behind a dot: useFeedHold.ts.)
test('the update that closes a card comes while he replies: every key stays in his Reply, and the card goes once he is done', async ({ page, request }) => {
  const card = await openList(page, T.shut)
  const group = () => groupNow(card)
  const was = await group()
  await card.getByTestId('org-thread-box-reply').first().click()
  const box = card.locator('[data-testid="org-thread-box-reply-field"] textarea')
  await expect(box).toBeFocused()
  await page.keyboard.type('Use the tall')
  const read = page.waitForResponse((r) => /\/api\/v1\/tasks\/[^/]+\/threads(\?|$)/.test(r.url()) && r.request().method() === 'GET' && r.ok())
  await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${T.shut}`, { close: 'dropped', close_why: 'Raked this morning.' })
  await read
  for (const c of ' canes by the wall') { await page.keyboard.press(c === ' ' ? 'Space' : c); await framesDrawn(page, 4) }
  await expect(box).toHaveValue('Use the tall canes by the wall')
  await expect(box).toBeFocused()
  expect(await group()).toBe(was)
  await card.screenshot({ path: `${SHOTS}/reply-held.png` })
  const lost = await page.evaluate(() => (window as unknown as { __walnutTypingIntegrity: () => { offBox: number; dropped: number } }).__walnutTypingIntegrity())
  expect({ offBox: lost.offBox, dropped: lost.dropped }).toEqual({ offBox: 0, dropped: 0 })
  await box.fill('')
  await box.press('Escape')
  await expect.poll(group, { timeout: 15_000 }).not.toBe(was)
})

test('in Pending triage: the agent places the card while he writes, an Escape of the IME and a step from title to Description lose nothing', async ({ page, request }) => {
  const card = await openList(page, T.fresh)
  const group = () => card.evaluate((el) => el.closest('[data-testid="org-thread-group"]')?.getAttribute('data-group'))
  expect(await group()).toBe('triage')
  await openWords(card)
  await card.getByTestId('org-thread-title').click()
  await field(card, 'title').fill('Paint it ')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'lan', selectionStart: 3, selectionEnd: 3 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 229 })
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  await expect(field(card, 'title')).toHaveValue('Paint it ')
  await field(card, 'title').pressSequentially('blue')
  // Straight on to the Description: the title saves behind it, and the card is held by the field he is in.
  await card.getByTestId('org-thread-description').click({ position: { x: 6, y: 6 } })
  await expect(field(card, 'title')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-title')).toHaveText('Paint it blue')
  await field(card, 'description').fill('Half a thou')
  await nodeSays(request, ids.lead, T.fresh, { reply: 'Blue paint is on the shelf.', state: 'answered', title: 'Paint it sky blue' })
  // The title he is not writing is drawn as saved, so the update has reached this card.
  await expect(card.getByTestId('org-thread-title')).toHaveText('Paint it sky blue', { timeout: 15_000 })
  await expect(field(card, 'description')).toBeFocused()
  await field(card, 'description').pressSequentially('ght')
  await expect(field(card, 'description')).toHaveValue('Half a thought')
  expect(await group()).toBe('triage')
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${T.fresh}"]:not([data-copy])`)).toHaveCount(1)
  await card.screenshot({ path: `${SHOTS}/triage-placed-while-writing.png` })
  await field(card, 'description').press('ControlOrMeta+Enter')
  await expect.poll(() => groupNow(card), { timeout: 15_000 }).not.toBe('triage')
  expect(await stored(request, T.fresh)).toMatchObject({ title: 'Paint it sky blue', description: 'Half a thought' })
})

test('the pencil opens a folded Description, a link and a selection stay what they were, and keys reach the title', async ({ page }) => {
  const card = await openList(page, T.own)
  // The card keeps its keyboard: the head is one stop, its title the next.
  const head = card.getByTestId('org-thread-head')
  await head.focus()
  const was = await head.getAttribute('aria-expanded')
  await page.keyboard.press('Enter')
  await expect(head).not.toHaveAttribute('aria-expanded', was!)
  await page.keyboard.press('Space')
  await expect(head).toHaveAttribute('aria-expanded', was!)
  await page.keyboard.press('Tab')
  await expect(card.getByTestId('org-thread-title')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field(card, 'title')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(card.getByTestId('org-thread-title')).toBeFocused()
  await card.getByTestId('org-thread-description-pencil').click()
  await expect(field(card, 'description')).toBeFocused()
  await page.keyboard.press('Escape')
  const words = card.getByTestId('org-thread-description')
  await expect(words).toBeVisible()
  await words.locator('a').first().evaluate((a) => a.addEventListener('click', (e) => e.preventDefault()))
  await words.locator('a').first().click()
  await expect(field(card, 'description')).toHaveCount(0)
  const box = (await words.boundingBox())!
  await page.mouse.move(box.x + 4, box.y + 10)
  await page.mouse.down()
  await page.mouse.move(box.x + 120, box.y + 10, { steps: 6 })
  await page.mouse.up()
  expect((await page.evaluate(() => getSelection()?.toString() ?? '')).length).toBeGreaterThan(3)
  await expect(field(card, 'description')).toHaveCount(0)
})

for (const s of [{ name: 'own card', id: T.plain, card: (p: Page) => openList(p, T.plain) }, { name: 'chat card', id: T.chat, card: openChat }]) {
  test(`${s.name}: a thread with no Description takes one where it would stand`, async ({ page, request }) => {
    const was = (await stored(request, s.id)).description ?? ''
    if (was) await send(request, 'patch', `/api/v1/tasks/${nodeOf(s.id)}/threads/${s.id}`, { description: '' })
    const card = await s.card(page)
    await expect(card.getByTestId('org-thread-description-row')).toHaveCount(0)
    const add = card.getByRole('button', { name: 'Add description' })
    await card.screenshot({ path: `${SHOTS}/add-description-${s.name.replace(' ', '-')}.png` })
    // Nothing written: it is offered again, with the focus back on it.
    await add.click()
    await expect(field(card, 'description')).toBeFocused()
    await field(card, 'description').press('Escape')
    await expect(add).toBeFocused()
    await add.click()
    await field(card, 'description').fill('The shears are blunt.')
    await card.screenshot({ path: `${SHOTS}/add-description-${s.name.replace(' ', '-')}-field.png` })
    await field(card, 'description').press('ControlOrMeta+Enter')
    await expect(card.getByTestId('org-thread-description')).toHaveText('The shears are blunt.')
    await expect(add).toHaveCount(0)
    expect((await stored(request, s.id)).description).toBe('The shears are blunt.')
    await send(request, 'patch', `/api/v1/tasks/${nodeOf(s.id)}/threads/${s.id}`, { description: was })
  })
}

for (const look of ['light', 'dark'] as const) {
  for (const width of [1440, 390]) {
    test(`stills: ${look} at ${width}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme: look, ...(width < 768 ? { hasTouch: true, isMobile: true } : {}) })
      fs.mkdirSync(SHOTS, { recursive: true })
      const shot = (card: Locator, name: string) => card.screenshot({ path: `${SHOTS}/${name}-${look}-${width}.png`, animations: 'disabled' })
      try {
        for (const s of SURFACES) {
          // A page of its own for each: the chat's harness sizes the page itself.
          const page = await context.newPage()
          const card = await s.card(page)
          await page.setViewportSize({ width, height: 860 })
          const name = s.name.replace(/ /g, '-')
          await openWords(card)
          await shot(card, `${name}-0-read`)
          for (const what of ['title', 'description'] as const) {
            const before = await settled(card), whole = what === 'title' ? await wholeName(card) : before[0]![1]!
            await s.press(card, what)
            await expect(field(card, what)).toBeFocused()
            await shot(card, `${name}-${what}`)
            expect(await parts(card)).toEqual(roomFor(before, whole))
            await field(card, what).press('Escape')
            expect(await parts(card), 'closed again, every part is where it was').toEqual(before)
          }
          await page.route(`**/threads/${s.id}`, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, json: { error: 'no' } }) : r.fallback()))
          await s.press(card, 'title')
          await field(card, 'title').fill('Beans up the fence')
          await field(card, 'title').press('Enter')
          await expect(card.getByTestId('org-thread-write-failed')).toBeVisible()
          await shot(card, `${name}-title-failed`)
          await field(card, 'title').press('Escape')
          await page.close()
        }
      } finally { await context.close() }
    })
  }
}
