/**
 * A decision on the lighter card (threads_light_card): under his own words in the
 * Request that asks it, what the agent says, then the question right over one group of numbered options, his own answer
 * the last of them. He picks, he changes his pick, he writes, and nothing on the page moves by a pixel, in the list and
 * By conversation, at 1510 and 390. Real server, real keys, invented lighthouse model words.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { TIME_FLAGS, TIME_SERVER_ON } from './thread-time-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, ...TIME_FLAGS, 'threads_conversation_status', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_light_card']
const SERVER_ON = { ...TIME_SERVER_ON, threads_reply_is_card: true, threads_reply_tag: true, threads_card_boxes: true, threads_request_response: true, threads_choice_reads_box: true }
const SIZES = [[1568, 995], [390, 844]] as const, VIEWS = ['list', 'conversation'] as const
/** `news`: an answer he has not read stands before the question, in the same Request. */
const CARDS = ['pick', 'write', 'news'] as const
type Card = typeof CARDS[number]
const OPTIONS = [{ id: 'o1', label: 'A new lamp', detail: 'fits the tower', recommended: true }, { id: 'o2', label: 'Mend the old one', detail: 'the glue has to dry first' }]
const HIS = 'the model lamp flickers when it turns', SAYS = 'The socket is worn, so it will not hold for long.', NEWS = 'Both spare lamps in the box fit the tower.', OWN = 'Try the lamp in the box first'
/** Its own in each view: the same question is one decision, and an answer in one view ends it in the other. */
const askIn = (v: number) => (c: Card) => `Mend the ${['upper', 'lower'][v]} lamp of the ${{ pick: 'red', write: 'green', news: 'blue' }[c]} lighthouse, or a new one?`
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const idOf = (s: number, v: number, c: Card) => `th-0000b9${s}${v}${CARDS.indexOf(c)}0`
const threadOf = (id: string, v: number, c: Card) => {
  const ask = askIn(v)(c), askId = `ask-${id}`, reply = (n: number, min: number) => ({ name: `A${n}`, id: `rp-${id.slice(3)}${n}`, at: at(min), filedAt: at(min), placed: true })
  const asks = { ...reply(2, 10), kind: 'ask', from: 'ask', text: SAYS, ask, askId, options: OPTIONS.map((o) => o.label) }
  return { id, title: `Lighthouse ${c} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(10), latest: 'The socket is worn', state: 'needs', ask, askId, needsAt: at(10), reply: SAYS, replyAt: at(10), options: OPTIONS, user_kind: 'user_own', user_kind_why: 'Either lamp works, so the choice is open',
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(20), text: HIS, via: 'chat', req: 1, round: 'A', readsNothing: true, asks: 'Find what flickers', asksAbout: 'It is a paper lighthouse model.', replies: c === 'news' ? [{ ...reply(1, 15), kind: 'answer', from: 'answer', text: NEWS }, asks] : [asks] }] }
}

/** Two open decisions in one Request: the older one kept open as the agent asked the next. */
const UPPER = { ask: (v: number) => `Which cushion for the ${['back', 'front'][v]} of the example bench?`, options: ['A smooth cushion', 'A ribbed cushion'] }, LOWER = { ask: (v: number) => `Which lamp for the ${['back', 'front'][v]} of the example bench?`, options: ['A clip lamp', 'A bolted lamp'] }
const bothId = (s: number, v: number) => `th-0000b9${s}${v}70`
const bothOf = (id: string, v: number) => {
  const asks = (n: number, min: number, q: typeof UPPER, more: object = {}) => ({ name: `A${n}`, id: `rp-${id.slice(3)}${n}`, at: at(min), filedAt: at(min), placed: true, kind: 'ask', from: 'ask', text: `Either ${n === 1 ? 'rolls' : 'shines'} well.`, ask: q.ask(v), askId: `ask-${id}-${n}`, options: q.options, ...more })
  const his = (n: number, min: number, text: string, more: object) => ({ id: `tm-${id.slice(3)}${n}`, at: at(min), text, via: n === 1 ? 'chat' : 'follow-up', req: 1, round: 'A', ...(n === 1 ? { asks: 'Fit out the example bench' } : { n }), readsNothing: true, ...more })
  return { id, title: `Bench both ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(12), latest: 'Two things to pick', state: 'needs', ask: LOWER.ask(v), askId: `ask-${id}-2`, needsAt: at(12), reply: 'Either shines well.', replyAt: at(12), options: LOWER.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Either fits, so the choice is open',
    messages: [his(1, 20, 'fit it out for the winter', { replies: [asks(1, 16, UPPER, { undecided: true, keptOpen: at(12) })] }), his(2, 14, 'and what lights it', { replies: [asks(2, 12, LOWER)] })] }
}

const leads: string[] = [], made: string[] = []
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const [s] of SIZES.entries()) {
    const project = `Lighthouses ${s} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Mend the lighthouse models', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, VIEWS.flatMap((_, v) => [...CARDS.map((c) => threadOf(idOf(s, v, c), v, c)), bothOf(bothId(s, v), v)]))
    leads.push(await startNode(request, task))
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

/** Where each card, and all that stands in its decision, is and how large, against the first card. */
const places = (pane: Locator) => pane.evaluate((root) => {
  const shown = [...root.querySelectorAll('[data-testid="org-thread"], [data-testid="thread-time-item"], [data-decision-box], [data-decision-box] .org-thread-decision-words, [data-decision-box] .org-thread-decision-question, [data-decision-box] .light-choices, [data-decision-box] .light-option, [data-decision-box] .org-thread-entry-meta, [data-decision-box] .org-thread-entry-by')].filter((e) => e.getClientRects().length)
  const top = shown[0]!.getBoundingClientRect().top
  return shown.map((e) => { const r = e.getBoundingClientRect(); return `${(e as HTMLElement).dataset.testid ?? e.className.split(' ')[0]} ${[r.left, r.top - top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(' ')}` })
})
/** What an element's text begins and ends at, on the page. */
const boxOf = async (l: Locator) => (await l.boundingBox())!
const shot = async (pane: Page | Locator, name: string) => { if (process.env.MY_OUT) await pane.screenshot({ path: `${process.env.MY_OUT}/${name}.png` }) }

for (const [s, [w, h]] of SIZES.entries()) for (const [v, view] of VIEWS.entries()) test(`a decision stands in its Request, its options in one group: ${view}, ${w}`, async ({ page }) => {
  test.setTimeout(240_000)
  const askOf = askIn(v)
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [leads[s]!])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${leads[s]}"]`).getByTestId('threads-only-view')
  await expect(pane.getByTestId('org-thread').or(pane.getByTestId('thread-time-item')).first()).toBeVisible({ timeout: 60_000 })
  if (view === 'conversation') {
    await pane.getByTestId('org-threads-view-time').first().click()
    // On a phone the two ways are one menu.
    if (w < 500) { await pane.getByTestId('thread-time-way').first().click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() }
    else await pane.getByTestId('org-threads-time-conversation').first().click()
  }
  const card = (c: Card) => pane.locator(view === 'conversation' ? `[data-testid="thread-time-item"][data-thread-id="${idOf(s, v, c)}"]` : `[data-testid="org-thread"][data-thread-id="${idOf(s, v, c)}"]:not([data-copy])`)
  const box = (c: Card) => card(c).locator('[data-decision-box]'), option = (c: Card, name: string) => box(c).getByTestId('org-answer-option').filter({ hasText: name })

  await test.step('his words, what the agent says, the question, its options, then when and its status', async () => {
    for (const c of CARDS) {
      await expect(card(c), `${c}: one card, the question and its Request in it`).toHaveCount(1)
      await expect(card(c).locator('[data-request] [data-decision-box]'), `${c}: under his words, in his Request`).toHaveCount(1)
      const order = [card(c).getByText(HIS), ...(c === 'news' ? [card(c).getByText(NEWS)] : []), box(c).getByText(SAYS), box(c).getByText(askOf(c)), option(c, OPTIONS[0]!.label), option(c, OPTIONS[1]!.label), box(c).locator('textarea'), box(c).locator('.org-thread-entry-by')]
      const tops: number[] = []
      for (const part of order) { await expect(part.filter({ visible: true }), `${c}: said once`).toHaveCount(1); tops.push((await boxOf(part.filter({ visible: true }))).y) }
      expect(tops, c).toEqual([...tops].sort((a, b) => a - b))
      const group = await boxOf(box(c).locator('.light-choices')), q = await boxOf(box(c).getByTestId('org-thread-decision-question'))
      expect(Math.round(group.y - q.y - q.height), `${c}: the question is right over its options`).toBe(8)
      for (const o of await box(c).locator('.light-option').all()) { const r = await boxOf(o); expect([r.x - group.x, r.width - group.width]).toEqual([1, -2]) }
      await expect(card(c).locator('.org-request-decision'), 'no line over it, in one Request').toHaveCSS('border-top-width', '0px')
      await expect(box(c).locator('.light-option-best')).toHaveCount(1)
      await expect(option(c, OPTIONS[0]!.label)).toContainText('Recommended')
      await expect(box(c).locator('textarea')).toHaveAttribute('placeholder', 'Write my own answer')
      await expect(box(c).getByRole('button', { name: 'Reply', exact: true }), 'one way to answer it').toHaveCount(0)
      // Read with nothing chosen, it is acknowledged (decision-ack.ts): one key for that.
      await expect(box(c).getByRole('button', { name: 'Acknowledge', exact: true })).toHaveCount(1)
      await expect(box(c), 'it waits for him: its dot alone says so').toHaveAttribute('data-needs-him', '')
      await expect(box(c)).not.toContainText('Needs you')
    }
    await shot(page, `${w}-${view}-0`)
  })

  /** `less`: what gives its place to other words by this press, and is not counted. */
  const still = async (press: () => Promise<void>, name: string, less = '\0') => {
    const left = (all: string[]) => all.filter((x) => !x.startsWith(less))
    await page.mouse.move(5, 5)
    const was = await places(pane)
    await press()
    await page.mouse.move(5, 5)
    const seen: string[][] = []
    for (let i = 0; i < 10; i++) { seen.push(await places(pane)); await page.waitForTimeout(150) } // eslint-disable-line playwright/no-wait-for-timeout -- a sample of each moment after his press
    await shot(page, `${w}-${view}-${name}`)
    for (const now of seen) expect(left(now), name).toEqual(left(was))
  }

  await test.step('put aside and brought back, nothing moves', async () => {
    const choose = async (name: string) => { await box('write').getByTestId('org-thread-box-more').click(); await page.getByRole('menuitem', { name }).click() }
    await box('write').getByTestId('org-thread-box-more').scrollIntoViewIfNeeded()
    await still(async () => { await choose('Snooze 10 min'); await expect(box('write')).toContainText('Snoozed until'); await expect(box('write')).not.toHaveAttribute('data-needs-him', /.*/) }, 'aside', 'org-thread-entry-by')
    await still(async () => { await choose('End snooze'); await expect(box('write')).toHaveAttribute('data-needs-him', '') }, 'back', 'org-thread-entry-by')
  })

  await test.step('he picks, then changes his pick: it is marked, the other grey, nothing moves', async () => {
    const [first, second] = [option('pick', OPTIONS[0]!.label), option('pick', OPTIONS[1]!.label)]
    await first.scrollIntoViewIfNeeded()
    await still(() => first.click(), 'picked')
    await expect(first).toHaveAttribute('data-chosen', 'true')
    await expect(second).toHaveAttribute('aria-pressed', 'false')
    await expect(second, 'he can still change it').toBeEnabled()
    await still(() => second.click(), 'changed')
    await expect(second).toHaveAttribute('data-chosen', 'true')
    await expect(first).toHaveAttribute('aria-pressed', 'false')
    await expect(first, 'its word gives way, not its room').toContainText(OPTIONS[0]!.detail!)
  })

  await test.step('he writes his own: his words stand where he wrote them, the options grey over them', async () => {
    const field = box('write').locator('textarea')
    await field.scrollIntoViewIfNeeded()
    await field.fill(OWN)
    await still(() => field.press('Enter'), 'wrote')
    await expect(box('write').getByText(OWN).filter({ visible: true })).toHaveCount(1)
    const group = await boxOf(box('write').locator('.light-choices')), said = await boxOf(box('write').getByText(OWN).filter({ visible: true }))
    expect(said.x - group.x, 'in the row, where the other answers begin').toBeLessThan(80)
    for (const o of OPTIONS) await expect(option('write', o.label)).toBeVisible()
  })

  await test.step('his answer reads what stood before it in its Request, which stays where it is', async () => {
    const pick = option('news', OPTIONS[0]!.label)
    await pick.scrollIntoViewIfNeeded()
    await still(() => pick.click(), 'news')
    await expect(card('news').getByRole('button', { name: 'Acknowledge', exact: true })).toHaveCount(0)
    await expect(card('news').getByText(NEWS).filter({ visible: true })).toHaveCount(1)
  })

  await test.step('two decisions in one Request: his answer to one moves neither', async () => {
    const both = pane.locator(`${view === 'conversation' ? '[data-testid="thread-time-item"]' : '[data-testid="org-thread"]:not([data-copy])'}[data-thread-id="${bothId(s, v)}"]`)
    const read = () => both.evaluate((root) => [root, ...root.querySelectorAll('[data-testid="org-answer-option"], [data-testid="org-thread-decision-question"], .light-choices, .org-thread-entry-meta, [data-testid="org-thread-light-foot"]')].map((e) => { const q = e.getBoundingClientRect(), top = root.getBoundingClientRect().top; return [e === root ? 0 : q.top - top, q.height].map((n) => Math.round(n * 10) / 10).join(' ') }))
    for (const [name, q] of [['upper', UPPER], ['lower', LOWER]] as const) {
      const pick = both.getByTestId('org-answer-option').filter({ hasText: q.options[0]! })
      await expect(both.getByText(q.ask(v)).filter({ visible: true }), name).toHaveCount(1)
      await pick.scrollIntoViewIfNeeded()
      await page.mouse.move(5, 5)
      const was = await read()
      await pick.click()
      await page.mouse.move(5, 5)
      for (let i = 0; i < 14; i++) { expect(await read(), `${name}, look ${i + 1}`).toEqual(was); await page.waitForTimeout(150) } // eslint-disable-line playwright/no-wait-for-timeout -- a sample of each moment after his press
      await shot(page, `${w}-${view}-both-${name}`)
    }
  })

  // After a reload what he is through with is a line that says no more than that; opened, the decision stands with his choice marked.
  if (view !== 'conversation') await test.step('after a reload his choice is behind the line of its Request, which its agent is at work on', async () => {
  await page.reload()
  // With nothing left for him it is among the cards at work, whose group stands shut.
  const shut = pane.locator(`[data-testid="org-thread-group-head"][aria-expanded="false"]`)
  await expect(card('pick').or(shut.first()).first()).toBeVisible({ timeout: 60_000 })
  for (let i = 0; i < 6 && !(await card('pick').count()) && (await shut.count()); i++) { await shut.first().click(); await card('pick').waitFor({ timeout: 2_000 }).catch(() => undefined) }
  await expect(card('pick')).toBeVisible()
  const show = card('pick').getByTestId('org-thread-show')
  // Folded or not, its one line is his answer, not why he was asked.
  for (const [c, says] of [['pick', `Chose ${OPTIONS[1]!.label}`], ['write', `Replied: ${OWN}`]] as const) await expect(card(c).getByTestId('org-thread-latest').or(card(c).getByTestId('org-thread-tldr')).first(), c).toHaveText(says)
  await shot(page, `${w}-${view}-folded`)
  if (await show.count()) await show.click()
  // Its agent is at work on his choice: the Request is a line of its own that says so (waits-on.ts atWorkOn), and no choice.
  await expect(card('pick').getByTestId('org-thread-box-line').first()).toContainText('WIP')
  await expect(card('pick').getByTestId('org-thread-box-line').first(), 'the line says no choice').not.toContainText('Chose')
  const folded = card('pick').getByTestId('org-thread-box-line').or(card('pick').getByTestId('org-request-read')).filter({ visible: true }).and(card('pick').locator('[aria-expanded="false"]'))
  for (let i = 0; i < 3 && await folded.count(); i++) await folded.first().click()
  await expect(card('pick').locator('[data-chosen="true"]')).toContainText(OPTIONS[1]!.label)
  await card('pick').scrollIntoViewIfNeeded()
  await shot(page, `${w}-${view}-reloaded`)
})
})
