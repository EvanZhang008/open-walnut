/**
 * The lighter thread card (threads_light_card) at every width it can get, by its own width and never the window's: in the chat
 * (a chat beside Threads is 260 to 420 px wide) and on the Threads page beside another column. At each width, in every state it
 * can be in: no two words or keys on each other, no word cut or broken, nothing past the card's edge (thread-light-helpers.ts
 * `crowded`), and his press moves the card's height by nothing. Made-up threads; real server, real keys.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, open } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { crowded, key } from './thread-light-helpers'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_chat_cards: true, threads_time_view: true, threads_light_card: true }
const WIDTHS = [240, 280, 320, 360, 420, 560] as const
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const OPTIONS = [['A new slat', '220, forty minutes'], ['Mend the old one', '80, ready on Friday afternoon']] as const, QUESTION = 'A new slat or the old one?'
/** Each test has threads of its own: one may run after the other on the same server. */
let set = 'a', project = ''
const id = (kind: string, n: number) => `${kind}-0f5${set}${String(n).padStart(8, '0')}`
/** A thread for each state. `asks`: its answer asks him to choose. */
const STATES = {
  needs: { n: 1, title: 'Garden gate at the back', said: ['The hinges are worn, so new ones come on Friday.', 'New hinges are on and the gate closes.'] },
  acknowledged: { n: 2, title: 'Shelf in the hall', said: ['The boards came this morning.'] },
  replied: { n: 3, title: 'Winter covers', said: ['The covers are on.'] },
  open: { n: 4, title: 'Which slat for the example bench', said: ['The old one is bent.'], asks: true },
  chosen: { n: 5, title: 'The other example bench', said: ['Its slat is bent too.'], asks: true },
  merged: { n: 6, title: 'The cellar smells', said: ['The drain was dry.'] },
} as const
type State = keyof typeof STATES
const names = Object.keys(STATES) as State[]
const made: string[] = []
let lead = '', sid = '', release: RestoreServerFlags | undefined

const threads = () => [...names, 'into' as const].map((k) => {
  const s = k === 'into' ? { n: 7, title: 'Smell at the stairs', said: ['It is the same drain.'] } : STATES[k], { n } = s, asks = 'asks' in s
  const replies = s.said.map((text, i) => ({ id: id('rp', n * 10 + i), name: `A${i + 1}`, from: asks ? 'ask' : 'answer', kind: asks ? 'ask' : 'answer', placed: true, text, at: at(30 - i * 10), filedAt: at(30 - i * 10), ...(asks ? { ask: QUESTION, askId: id('ak', n), options: OPTIONS.map(([l]) => l) } : {}) }))
  return { id: id('th', n), title: s.title, titled: true, by: 'agent', createdAt: at(1600), updatedAt: at(20), latest: 'It is on its way', state: asks ? 'needs' : 'answered',
    messages: [{ id: id('tm', n), at: at(1500), text: 'have a look at it when it is dry outside', via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: n, round: 'A', asks: 'Find what is wrong', asksAbout: 'Before the rain.', replies }],
    ...(asks ? { ask: QUESTION, askId: id('ak', n), needsAt: at(30), user_kind: 'user_own', user_kind_why: 'only he knows', options: OPTIONS.map(([label, detail], i) => ({ id: `o${i + 1}`, label, detail, ...(i ? {} : { recommended: true }) })) } : {}) }
})

test.setTimeout(240_000)
test.beforeEach(async ({ request }, info) => {
  set = info.title === 'in the chat' ? 'a' : 'b'
  project = `Light widths ${set} ${STAMP}`
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, FLAGS)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Home ${STAMP}`, project, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  sid = await firstTurnOver(request, walnutHome, lead)
  // The lead's own first turn may still be writing its list: the threads are there once the server says so.
  await expect.poll(async () => { if ((await threadsOf(request, lead)).some((t) => t.id === id('th', 7))) return true; writeLeadThreads(walnutHome, lead, threads()); return false }, { timeout: 60_000, intervals: [500] }).toBe(true)
  await send(request, 'patch', `/api/v1/tasks/${lead}/threads/${id('th', 7)}`, { merge_into: id('th', 6) })
})
test.afterEach(async ({ request }) => { for (const x of made.splice(0).reverse()) await removeTask(request, x).catch(() => {}); await release?.(request) })

/** Every card, or the list of them, is `w` wide from here on. */
async function wide(page: Page, w: number): Promise<void> {
  await page.evaluate((px) => {
    const s = document.getElementById('test-width') ?? document.head.appendChild(Object.assign(document.createElement('style'), { id: 'test-width' }))
    s.textContent = `.chat-thread-card, .org-thread-list { box-sizing: border-box; width: ${px}px !important; margin-inline: 0 !important; }`
  }, w)
  await framesDrawn(page, 6)
}
/** All that is wrong with `cards`, at each width, with each clock as wide as one gets: at nine in the morning a row fits that is cut at noon. */
async function walk(page: Page, cards: Partial<Record<string, Locator>>): Promise<string[]> {
  const out: string[] = []
  await page.locator('.org-request-when').evaluateAll((all) => { for (const e of all) for (const t of e.childNodes) if (t.nodeType === Node.TEXT_NODE && /^\d{1,2}:\d{2} [AP]M$/.test(t.nodeValue!.trim())) t.nodeValue = '12:58 PM' })
  for (const w of WIDTHS) { await wide(page, w); for (const [k, card] of Object.entries(cards)) out.push(...(await crowded(card!)).map((x) => `${w} ${k}: ${x}`)) }
  return out
}
const heights = async (page: Page, card: Locator) => { const out: number[] = []; for (const w of WIDTHS) { await wide(page, w); out.push(Math.round((await card.boundingBox())!.height)) } return out }
/** What he does to the cards of the last two states, and the heights that must stand through it. */
async function press(page: Page, of: (k: State) => Locator): Promise<void> {
  // Each while he looks at it: one he has scrolled past may fold (drawn-open.ts).
  const before = await heights(page, of('acknowledged'))
  await key(of('acknowledged'), 'Acknowledge').first().click()
  await expect(key(of('acknowledged'), 'Undo').first()).toBeVisible()
  expect(await heights(page, of('acknowledged')), 'as tall as before his press, at every width').toEqual(before)
  const asked = await heights(page, of('chosen'))
  await of('chosen').getByRole('button', { name: /Mend the old one/ }).click()
  await expect(of('chosen').locator('.org-thread-entry-meta')).toContainText('Acknowledged')
  expect(await heights(page, of('chosen')), 'as tall as before his pick, at every width').toEqual(asked)
}

test('in the chat', async ({ page }) => {
  const written: Record<string, string> = {}
  const rows = names.flatMap((k) => STATES[k].said.flatMap((text, i) => {
    const { n } = STATES[k], first = cardOpenLine(id('th', n)), msgId = `lw-a${n}${i}`
    const end = `<walnut-card thread="${id('th', n)}" ${'asks' in STATES[k] ? `state="needs" ask="${QUESTION}" options="${OPTIONS.map(([l]) => l).join('; ')}" kind="user_own" why="only he knows"` : 'state="answered"'} latest="It is on its way"/>`
    written[msgId] = `${first}\n${text}\n${end}`
    return [{ role: 'user', text: 'And?', timestamp: at(31 - i * 10), msgId: `lw-u${n}${i}` }, { role: 'assistant', text, hidden: `${first}\n${end}`, timestamp: at(30 - i * 10), msgId }]
  }))
  await pinPageFlags(page, FLAGS)
  await mockSession(page, rows, 'idle', undefined, { taskId: lead, project })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(written[r.msgId] ? { rawText: written[r.msgId] } : {}) })), cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
  const all = hist.getByTestId('chat-thread-card'), of = (k: State) => all.and(page.locator(`[data-thread-id="${id('th', STATES[k].n)}"]`)).last()
  await expect(all).toHaveCount(rows.length / 2, { timeout: 60_000 })
  await expect(key(of('acknowledged'), 'Acknowledge')).toBeVisible()
  // The first of the two of one thread has the way to the newer one in its head.
  const cards = { older: all.first(), ...Object.fromEntries(names.map((k) => [k, of(k)])) }
  expect(await walk(page, cards), 'before he acts').toEqual([])
  await press(page, of)
  // The field that comes in the decision's own row at his pick has room to write in, at every width.
  for (const w of WIDTHS) { await wide(page, w); expect((await of('chosen').getByTestId('chat-thread-card-reply').boundingBox())!.width, `the field after his pick, ${w} wide`).toBeGreaterThan(90) }
  await of('replied').getByTestId('chat-thread-card-reply').click()
  await page.keyboard.type('Thank you, and please put the old ones in the cellar')
  // sweep-keys: words in a field, and its Enter.
  expect(await walk(page, { replied: of('replied') }), 'as he writes').toEqual([])
  await page.keyboard.press('Enter')
  await expect(of('replied').getByTestId('chat-thread-card-sent')).toContainText('Thank you, and please put the old ones in the cellar')
  expect(await walk(page, cards), 'after he acted').toEqual([])
})

test('on the Threads page', async ({ page }) => {
  await page.setViewportSize({ width: 1510, height: 1000 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await send(page.request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const of = (k: State) => pane.locator(`[data-testid="org-thread"][data-thread-id="${id('th', STATES[k].n)}"]:not([data-copy])`).first()
  const cards = Object.fromEntries(names.map((k) => [k, of(k)]))
  await expect(of('merged').locator('.org-request-head').first()).toBeVisible({ timeout: 60_000 })
  await expect(of('merged').getByText(/merged in/i)).toHaveCount(0)
  expect(await walk(page, cards), 'before he acts').toEqual([])
  await press(page, of)
  await of('replied').locator('li.is-request .reply-open-plain').first().click()
  // sweep-keys: words in a field, and its Enter.
  await page.keyboard.type('Thank you, and please put the old ones in the cellar')
  await page.keyboard.press('Enter')
  await expect(of('replied')).toContainText('Thank you, and please put the old ones in the cellar')
  expect(await walk(page, cards), 'after he acted').toEqual([])
  await pane.getByTestId('org-threads-view-time').first().click()
  await pane.getByTestId('org-threads-time-conversation').first().click()
  const items = pane.getByTestId('thread-time-item')
  await expect(items.first()).toBeVisible()
  expect(await walk(page, Object.fromEntries((await items.all()).map((x, i) => [`item ${i}`, x]))), 'By conversation').toEqual([])
})
