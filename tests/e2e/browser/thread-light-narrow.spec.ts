/**
 * The lighter thread card at a phone's width and at a desk's (threads_light_card), what stands around its Requests (2026-12-28, seen
 * on real cards), on made-up threads, real server:
 *  1. Every quiet line of a card, and the question in the head of a card of a task below, starts on the title's own edge.
 *  2. Three threads merged into it are one line on a phone, "3 merged in", which opens them; "Nothing new from ..." is one line there.
 *  3. A decision by itself, with no Request of his, stands in the card and in no box of its own, at both widths.
 *  4. "9 earlier" stands in the line of the title it is beside, in the List and in By conversation.
 *  5. A decision that opens "Hello Mrs. Reed," says all its words in its box.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light narrow ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_light_card: true }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString(), DAY = 1440
const id = (kind: string, n: number) => `${kind}-0f6d${STAMP.slice(-4).replace(/[^0-9a-f]/g, '0')}${String(n).padStart(4, '0')}`
const N = { late: 1, update: 2, alone: 3, reed: 4, below: 5, belowAlone: 6 } as const
type Name = keyof typeof N
const OPTIONS = ['Larch', 'Oak'], ASK = 'Which wood do we take?'
const REED = 'Hello Mrs. Reed, the boards for the raised bed came this morning. Both kinds are dry.'
const MERGED = ['The old bed by the kitchen wall and what is left of its frame', 'Where the boards of the summer are kept until the frost is over', 'Who cuts the lid for the cold frame, and when it is ready']

const base = (name: Name, title: string, more: object) => ({ id: id('th', N[name]), title, titled: true, by: 'agent', tno: 1, createdAt: at(9 * DAY), updatedAt: at(20), latest: 'Both kinds are in the shed', messages: [], state: 'answered', ...more })
const asks = (n: number, min: number) => ({ state: 'needs', ask: ASK, askId: id('ak', n), needsAt: at(min), user_kind: 'user_own', user_kind_why: 'only he knows', options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label })) })
const reply = (n: number, min: number, text: string, more: object = {}) => ({ id: id('rp', n), name: `A${n % 100}`, from: 'answer', kind: 'answer', placed: true, text, at: at(min), filedAt: at(min), ...more })
const question = (n: number, min: number, text: string) => reply(n, min, text, { from: 'ask', kind: 'ask', ask: ASK, askId: id('ak', Math.floor(n / 100)), options: OPTIONS })
const his = (n: number, min: number, text: string, replies: object[]) => ({ id: id('tm', n), at: at(min), text, via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Choose the wood', replies })
const READ = { acted: { at: at(30), how: 'ack' } }
const own = () => [
  base('late', 'The raised bed', { ...asks(1, 5 * DAY), updatedAt: at(5 * DAY), was: [21, 22, 23].map((n) => id('th', n)), wasBy: Object.fromEntries(MERGED.map((title, i) => [id('th', 21 + i), { by: 'human', at: at(8 * DAY - i), title }])),
    messages: [his(1, 6 * DAY, 'Which wood lasts?', [question(100, 5 * DAY, 'Larch is cheaper. Oak lasts longer.')])] }),
  base('update', 'The shed', { opener: { id: id('rp', 200), text: 'The shed is swept.', at: at(3 * DAY), from: 'node', by: 'agent', req: 2, round: 'A', replies: Array.from({ length: 9 }, (_, i) => reply(201 + i, 2 * DAY - i * 60, `Shelf ${i + 1} is up.`, i < 8 ? READ : {})) } }),
  base('alone', 'The gate', { ...asks(3, 60), opener: { id: id('rp', 300), text: 'Both fit the gate.', at: at(60), from: 'node', by: 'agent', replies: [question(301, 60, 'Both fit the gate.')] } }),
  base('reed', 'The letter to the neighbour', { ...asks(4, 50), latest: 'Hello Mrs.', messages: [his(4, 70, 'Write to the neighbour about the wood', [question(400, 50, REED)])] }),
]
/** Two threads of a task below: his follow up there, sent from the lead's list, has its answer; and one that asks him. */
const below = (lead: string) => [
  base('below', 'The fence', { ask: ASK, messages: [{ ...his(5, 80, 'Look at the fence', [reply(500, 40, 'Two posts are loose.')]), via: 'follow-up', answer: { text: 'Two posts are loose.', at: at(40) }, delivery: { state: 'delivered', at: at(80), via: lead, told: true } }] }),
  base('belowAlone', 'The posts of the fence', { ...asks(6, 45), opener: { id: id('rp', 600), text: 'Both can be had this week.', at: at(45), from: 'node', by: 'agent', req: 1, round: 'A', replies: [question(601, 45, 'Both can be had this week.')] } }),
]

const made: string[] = []
let lead = '', sid = '', release: RestoreServerFlags | undefined
test.setTimeout(180_000)
test.beforeAll(async ({ request: api }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(api, walnutHome, FLAGS)
  const task = async (title: string, more: object = {}) => { const x = (await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title, project: PROJECT, source: 'local', ...more })).task.id; made.push(x); return x }
  await task(`Home ${STAMP}`)
  lead = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  sid = await firstTurnOver(api, walnutHome, lead)
  const crew = await task(`Fence crew ${STAMP}`, { parent_task_id: lead })
  for (const x of [lead, crew]) await send(api, 'patch', `/api/tasks/${x}`, { threads_on: true })
  writeLeadThreads(walnutHome, lead, own())
  writeLeadThreads(walnutHome, crew, below(lead))
  await send(api, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request: api }) => { for (const x of [...made].reverse()) await removeTask(api, x).catch(() => {}); await release?.(api) })

const box = async (el: Locator) => (await el.boundingBox())!
const shot = async (el: Locator, name: string) => { if (process.env.MY_OUT) await el.screenshot({ path: `${process.env.MY_OUT}/${name}.png`, animations: 'disabled' }) }
/** Where the words of `el` start, whatever holds them. */
const wordsLeft = (el: Locator) => el.evaluate((x) => { const r = document.createRange(); r.selectNodeContents(x); return Math.min(...[...r.getClientRects()].filter((q) => q.width > 1).map((q) => q.left)) })
const rowsOf = (el: Locator) => el.evaluate((x) => { const r = document.createRange(); r.selectNodeContents(x); return new Set([...r.getClientRects()].filter((q) => q.width > 1).map((q) => Math.round(q.bottom / 6))).size })

async function start(page: Page, width: number): Promise<(name: Name) => Locator> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const of = (name: Name) => pane.locator(`[data-testid="org-thread"][data-thread-id="${id('th', N[name])}"]:not([data-copy])`).first()
  await expect(of('late')).toBeVisible({ timeout: 60_000 })
  return of
}

for (const width of [1510, 390]) {
  test(`${width}: what stands around the Requests of a card`, async ({ page }) => {
    const of = await start(page, width), phone = width < 700
    for (const name of Object.keys(N) as Name[]) { await expect(of(name), name).toBeVisible({ timeout: 15_000 }); await of(name).scrollIntoViewIfNeeded(); await shot(of(name), `narrow-${width}-${name}`) }

    // 1. On the title's edge.
    const edge = (name: Name) => wordsLeft(of(name).locator('.org-thread-title').first())
    const late = of('late').getByTestId('org-thread-overdue'), asked = of('below').getByTestId('org-thread-popped-ask')
    await expect(asked).toHaveText(ASK)
    expect(Math.abs(await wordsLeft(asked) - await edge('below')), 'the question in the head').toBeLessThanOrEqual(1)
    expect(Math.abs(await wordsLeft(late) - await edge('late')), 'the line that it waits long').toBeLessThanOrEqual(1)

    // 2. One line each on a phone; all of it at a desk.
    const many = of('late').getByTestId('org-thread-merged-in-many'), lines = of('late').getByTestId('org-thread-merged-in').filter({ visible: true })
    await expect(late).toHaveText(phone ? /Nothing new/ : /^Nothing new from .* on this/)
    await expect(late.getByText('from', { exact: false })).toBeVisible({ visible: !phone })
    expect(await rowsOf(late)).toBe(1)
    const line = await box(late), whole = await box(of('late'))
    expect(line.x + line.width, 'inside the card').toBeLessThanOrEqual(whole.x + whole.width - 15)
    if (phone) {
      await expect(many).toHaveText('3 merged in')
      await expect(lines).toHaveCount(0)
      expect(Math.abs(await wordsLeft(many) - await edge('late'))).toBeLessThanOrEqual(1 + 20)
      await many.click()
      await expect(lines).toHaveCount(3)
      await shot(of('late'), `narrow-${width}-late-open`)
      await many.click()
      await expect(lines).toHaveCount(0)
      await of('late').getByTestId('org-thread-details-key').click()
      await expect(of('late').getByTestId('org-thread-overdue-whole')).toContainText('last activity')
      await of('late').getByTestId('org-thread-details-key').click()
    } else {
      await expect(many).toBeHidden()
      await expect(lines).toHaveCount(3)
    }

    // 3. No box in the card round a decision, its options on the title's edge.
    for (const name of ['alone', 'belowAlone', 'late'] as const) {
      const decision = of(name).locator('.org-thread-box.is-decision'), look = await decision.evaluate((el) => { const c = getComputedStyle(el); return [c.boxShadow, c.borderTopWidth] })
      expect(look, name).toEqual(['none', '0px'])
      const group = await box(decision.locator('.light-choices')), card = await box(of(name))
      expect(Math.abs(group.x - await edge(name)), `${name}: its options start where its title does`).toBeLessThanOrEqual(1)
      expect(Math.abs(card.x + card.width - group.x - group.width - (group.x - card.x)), `${name}: as much room at both sides`).toBeLessThanOrEqual(1)
    }

    // A card of a task below keeps its own edge all the way down, and its head is as tight as his own cards'.
    expect(await of('belowAlone').locator('.ask-card-answer:not(.org-thread-box-choices)').evaluateAll((all) => all.map((e) => getComputedStyle(e)).filter((c) => c.display !== 'none' && c.boxShadow !== 'none').length)).toBe(0)
    const goes = of('belowAlone').getByTestId('org-thread-goes-to')
    expect(await wordsLeft(goes) - await edge('belowAlone'), 'who it goes to, inside the options').toBeGreaterThan(8)
    if (phone) for (const name of ['below', 'belowAlone'] as const) expect((await box(of(name).locator('.org-thread-title').first())).height, name).toBeLessThan(30)

    // 5. All its words.
    await expect(of('reed').locator('.org-thread-decision-words')).toHaveText(REED)

    // 4. In the line of its title, here and in By conversation.
    const inLine = async (card: Locator) => { const key = card.getByTestId('org-request-earlier'), a = await box(key), b = await box(card.locator('.org-request-head').first()); expect(Math.abs(a.y + a.height / 2 - b.y - b.height / 2), 'the middle of both').toBeLessThanOrEqual(3) }
    await expect(of('update').getByTestId('org-request-earlier')).toContainText('9 earlier')
    await inLine(of('update'))
    const view = page.getByTestId('threads-only-view').first()
    await view.getByTestId('org-threads-view-time').first().click()
    if (await view.getByTestId('thread-time-way').first().isVisible()) { await view.getByTestId('thread-time-way').first().click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await view.getByTestId('org-threads-time-conversation').first().click()
    const item = view.locator(`[data-testid="thread-time-item"][data-thread-id="${id('th', N.update)}"]`).first()
    await expect(item).toBeVisible()
    await shot(item, `narrow-${width}-conversation`)
    await inLine(item)
  })
}
