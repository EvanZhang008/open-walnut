/**
 * What needs him is one of two things (2026-12-25): a message to acknowledge, or a decision, which offers any
 * number of choices, even none, and always a field for a written answer. So a decision has his own answer as the
 * last of its options, in its own box, in every view, and the card has no second field for it. He picks, he writes, he
 * comes back to words he had begun, and nothing under his press moves. On the page drawn anew
 * a decision he answered is in the one line of what is handled, "Acknowledged", and a press shows it whole with its greyed options; while nobody
 * has replied his own words stand after that line and say so. Once the agent replied nothing he looks at folds; drawn anew, his words are in the line too, over the unread reply. Real server, real keys, invented garden words.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { timeBy } from './card-look-run'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { openWaiting } from './threads-waiting-open'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, endTimer } from './thread-leave-stay-helpers'
import { STATUS5_WORDS } from '../../../src/core/org/status-words'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const SIZES = [[1568, 995], [390, 844]] as const
const VIEWS = ['list', 'time', 'conversation'] as const
type View = typeof VIEWS[number]
/** What he does on a card of its own in each view. `old`: words he had begun in the card's field at its end, before it was gone. `kept`: he wrote of something else while it waited, so the agent is at work again and the question is kept open. `three`: he answered three in one Request, and the last reply is unread. `twin`, `news`: they hold the decision id of `pick`, on the card and on its reply, so his pick there ends them too (src/core/org/answered-twins.ts); `news` with an update he has not read over it. `words`: it asks in the very words of `pick`, with its options, under an id of its own: another decision (2026-12-27: equal words are no sign of one), so it waits for him still. `first`, `last`: they hold the id of `pick` too, and ask where a shelf goes, one in each of two Requests, both kept open: what `pick` asks is their first question or their last, and the shelf goes on asking. `under`, `over`: the same on a card that waits with the newer one as its own decision, the older kept beside it, as two cards merged stand. Every other card asks a question of its own, under its own id. */
const CARDS = ['pick', 'twin', 'news', 'write', 'none', 'old', 'read', 'kept', 'three', 'first', 'last', 'under', 'over', 'words'] as const
/** The cards that ask the decision of `pick`: one decision by its id, never by their words. */
const SHARED: readonly Card[] = ['pick', 'twin', 'news', 'first', 'last', 'under', 'over']
const TWO = ['first', 'last', 'under', 'over'] as const, WALLS = ['The east wall', 'The door']
const shelfOf = (c: Card) => `Which wall takes the shelf of the ${({ first: 'shed', last: 'porch', under: 'barn' } as Partial<Record<Card, string>>)[c] ?? 'kitchen'}?`
type Card = typeof CARDS[number]
const ANSWER = 'Keep the two blue ones', NEXT = 'and the red one too', OLD = 'Words begun at the end of the card'
/** What a card asks him. `words` asks in the words of `pick`, and is another decision. */
const potsOf = (c: Card) => `May I throw away the old pots ${({ write: 'in the shed', old: 'by the wall', kept: 'on the roof' } as Partial<Record<Card, string>>)[c] ?? 'by the gate'}?`
const NEWS = 'It is done, and the shed is swept.', SWEPT = 'The path to the gate is swept, so the pots can go out that way.'
/** `three`: each question, what he answered as he sent it, and what its line says at its end. */
const THREE = [
  ['Which day does the van come?', 'On Monday', 'Chose On Monday'],
  ['Who opens the gate in the morning, and who has the second key while the porter is away?', 'On Friday\n\nthe porter is back by then, so ask him for both keys', 'Chose On Friday: the porter is back by then, so ask him for both keys'],
  ['Who waters the pots?', 'Nobody yet, ask the neighbour', 'Replied: Nobody yet, ask the neighbour'],
] as const
const threeOf = (id: string) => {
  const days = ['On Monday', 'On Friday'].map((label, i) => ({ id: `o${i + 1}`, label })), tm = (n: number) => `tm-${id.slice(3)}${n}`
  const asks = THREE.map(([ask, said], i) => {
    const t = 20 - i * 4, label = said.split('\n')[0]!, pick = days.find((d) => d.label === label), askId = `ask-${id}${i}`
    return { t, said, ask, askId, reply: { name: `A${i * 2 + 1}`, id: `rp-${id.slice(3)}${i}1`, at: at(t), filedAt: at(t), placed: true, kind: 'ask', from: 'ask', text: `What is known so far about number ${i + 1}.`, ask, askId, options: days.map((d) => d.label), choices: days, acted: { at: at(t - 1), how: pick ? 'choice' : 'reply', ...(pick ? { pick } : {}) } } }
  })
  const answer = (i: number) => ({ name: `A${i * 2 + 2}`, id: `rp-${id.slice(3)}${i}2`, at: at(18 - i * 4), filedAt: at(18 - i * 4), placed: true, kind: 'answer', from: 'answer', text: i === 2 ? NEWS : `Noted, number ${i + 1}.`, ...(i === 2 ? {} : { acted: { at: at(17 - i * 4), how: 'ack' } }) })
  return { id, title: `Old pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(10), latest: 'The old pots', state: 'answered',
    messages: [{ id: tm(1), at: at(25), text: 'what about the pots by the gate', via: 'chat', req: 1, round: 'A', ownAnswer: true, replies: asks.flatMap((a, i) => [a.reply, answer(i)]) },
      ...asks.map((a, i) => ({ id: tm(i + 2), at: a.reply.acted.at, text: a.said, via: 'follow-up', answers: { ask_id: a.askId }, onQuestion: { askId: a.askId }, reactsTo: { req: 1 }, ownAnswer: true, answer: { text: answer(i).text, at: answer(i).at } }))] }
}
const twoOf = (id: string, card: Card, potsId: string) => {
  const pots = { ask: potsOf(card), askId: potsId, options: ['Yes', 'No'] }, shelf = { ask: shelfOf(card), askId: `ask-${id}s`, options: WALLS }
  const asked = card === 'first' || card === 'under' ? [pots, shelf] : [shelf, pots], last = asked[1]!, plain = card === 'under' || card === 'over', words = 'Either is fine with us.'
  return { id, title: `Old pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(10), latest: 'The old pots', state: 'answered',
    ...(plain ? { state: 'needs', ...last, needsAt: at(16), reply: words, replyAt: at(16), options: last.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay' } : {}),
    messages: asked.map((q, i) => ({ id: `tm-${id.slice(3)}${i + 1}`, at: at(26 - i * 8), text: `matter ${i + 1}`, via: 'chat', req: i + 1, round: 'AB'[i], readsNothing: true, asks: q === pots ? 'The old pots' : 'The shelf',
      replies: [{ name: 'A1', id: `rp-${id.slice(3)}${i + 1}`, at: at(24 - i * 8), filedAt: at(24 - i * 8), placed: true, kind: 'ask', from: 'ask', text: words, ...q, ...(plain && q === last ? {} : { undecided: true, keptOpen: at(8) }) }] })) }
}
const idOf = (s: number, v: number, c: number) => `th-0000b2${s}${v}${c.toString(16)}0`
/** The decision id a card of that window and view asks under: `pick`'s on each card that asks its decision, else the card's own. */
const askIdOf = (s: number, v: number, c: Card) => `ask-${idOf(s, v, CARDS.indexOf(SHARED.includes(c) ? 'pick' : c))}`
const threadOf = (id: string, card: Card, askId: string) => {
  if (card === 'three') return threeOf(id)
  if (TWO.some((c) => c === card)) return twoOf(id, card, askId)
  const asks = card !== 'read', words = asks ? 'Five are cracked, two are blue and whole.' : 'The old pots are in the shed.'
  const ask = card === 'none' ? 'What colour should the new pots be?' : potsOf(card), options = card === 'none' ? [] : ['Yes', 'No']
  const r = { name: 'A1', id: `rp-${id.slice(3)}1`, at: at(10), filedAt: at(10), placed: true, text: words, ...(asks ? { kind: 'ask', from: 'ask', ask, options, askId } : { kind: 'answer', from: 'answer' }) }
  if (card === 'kept') return { id, title: `Old pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(5), latest: 'The shed is being swept', latest_at: at(5), state: 'working', askId,
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(20), text: 'what about the old pots', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [{ ...r, keptOpen: at(8) }] }, { id: `tm-${id.slice(3)}2`, at: at(8), text: 'sweep the shed too', via: 'chat', req: 2, round: 'B', readsNothing: true }] }
  return { id, title: `Old pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(10), latest: 'The old pots', state: asks ? 'needs' : 'answered',
    ...(asks ? { ask, askId, needsAt: at(10), reply: words, replyAt: at(10), options: options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay' } : {}),
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(20), text: 'what about the old pots', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: card === 'news' ? [{ name: 'A1', id: `rp-${id.slice(3)}0`, at: at(15), filedAt: at(15), placed: true, kind: 'update', from: 'summary', text: SWEPT }, { ...r, name: 'A2' }] : [r] }] }
}
/** His long answer to an older question opens a Request of its own, which then holds two answers he has read and a question that waits. */
const DRY = 'is it dry on both sides or only on the south one, and who looks at the other beds while the water is off', TAP = 'May the main tap be shut for an hour?'
const openedBy = (id: string) => {
  const ways = ['By hose', 'By can'], yes = ['Yes, in the morning', 'Leave it as it is'], tm = (n: number) => `tm-${id.slice(3)}${n}`, TAP_ID = `ask-${id}2`, WAY_ID = `ask-${id}1`
  const reply = (n: number, min: number, text: string, more: Record<string, unknown> = {}) => ({ name: `A${n}`, id: `rp-${id.slice(3)}${n}`, at: at(min), filedAt: at(min), placed: true, kind: 'answer', from: 'answer', text, ...more })
  const read = (min: number) => ({ acted: { how: 'ack', at: at(min) } }), ask = (words: string, askId: string, options: string[]) => ({ kind: 'ask', from: 'ask', ask: words, askId, options })
  return { id, title: `The dry hedge ${STAMP}`, titled: true, createdAt: at(400), updatedAt: at(20), latest: 'The hedge waits for the tap', state: 'needs', ask: TAP, askId: TAP_ID, needsAt: at(20), reply: TAP, replyAt: at(20), options: yes.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows when the tap may be shut',
    messages: [
      { id: tm(1), at: at(390), text: 'water the hedge', via: 'chat', req: 1, round: 'A', readsNothing: true, asks: 'Water the hedge', replies: [reply(1, 380, 'The hedge is dry.', read(370)), reply(2, 360, 'Two ways to do it.', { ...ask('Which way is the hedge watered?', WAY_ID, ways), acted: { how: 'reply', at: at(350), ended: true } })] },
      { id: tm(2), at: at(350), text: DRY, via: 'follow-up', req: 2, round: 'B', readsNothing: true, notLive: true, chose: true, asks: 'Water it once the soil is dry', took: { ask: 'Which way is the hedge watered?', askId: WAY_ID, options: ways.map((label, i) => ({ id: `o${i + 1}`, label })) }, answer: { text: TAP, at: at(20) },
        replies: [reply(3, 340, 'Both sides are dry.', read(330)), reply(4, 320, 'So it waits for the evening.', read(310)), reply(5, 20, TAP, ask(TAP, TAP_ID, yes))] },
    ] }
}
const leads = new Map<string, string>(), tasks = new Map<string, string>()
const made: string[] = []
let release: RestoreServerFlags | undefined
test.describe.configure({ mode: 'parallel' })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  const lead = async (key: string, threads: unknown[]) => {
    const project = `Pots ${key} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Sort the pots', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, threads as Parameters<typeof writeLeadThreads>[2])
    tasks.set(key, task)
    leads.set(key, await startNode(request, task))
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
  for (const [s] of SIZES.entries()) {
    for (const [v] of VIEWS.entries()) await lead(`${s}${v}`, CARDS.map((c, i) => threadOf(idOf(s, v, i), c, askIdOf(s, v, c))))
    await lead(`${s}${VIEWS.length}`, [openedBy(idOf(s, VIEWS.length, 0))])
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

/** Where each card and each part of the decision stands, against the first card. */
const places = (pane: Locator) => pane.evaluate((root) => {
  const shown = [...root.querySelectorAll('[data-testid="org-thread"], [data-testid="thread-time-item"], [data-decision-box] .org-answer-options button, [data-decision-box] .org-thread-entry-meta')].filter((e) => e.getClientRects().length)
  const top = shown[0]!.getBoundingClientRect().top
  return shown.map((e) => { const r = e.getBoundingClientRect(); return `${(e as HTMLElement).dataset.testid ?? e.className.split(' ')[0]} ${Math.round((r.top - top) * 10) / 10} ${Math.round(r.height * 10) / 10}` })
})
/** `now` of the places `was` has: the list draws more cards at its end as it comes near, and one of those moves nothing over it. */
const ofThose = (now: string[], was: readonly string[]): string[] => now.slice(0, was.length)
const shot = async (page: Page, name: string) => { if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${name}.png` }) }
const focused = (page: Page) => page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return a?.dataset.testid ?? a?.textContent?.trim() ?? '' })

for (const [s, [w, h]] of SIZES.entries()) for (const [v, view] of VIEWS.entries()) test(`a decision ends with his own answer: ${view}, ${w}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const sid = leads.get(`${s}${v}`)!, id = (c: Card) => idOf(s, v, CARDS.indexOf(c))
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [sid])
  await page.addInitScript(([thread, words, ask]) => {
    if (sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', '1')
    localStorage.setItem(`draft:thread-follow:${thread}`, words!)
    localStorage.setItem(`draft:thread-follow:${thread}:to`, JSON.stringify({ to: 'decision', id: 'own', ask, question: ask }))
  }, [id('old'), OLD, potsOf('old')])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const go = async (to: View) => {
    await pane.getByTestId(to === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (to !== 'list') await pane.getByTestId(`org-threads-time-${to === 'time' ? 'thread' : 'conversation'}`).click()
  }
  const card = (c: Card) => (view === 'conversation' ? pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id(c)}"]`) : pane.locator(`[data-testid="org-thread"][data-thread-id="${id(c)}"]:not([data-copy])`)).first()
  const all = (c: Card) => (view === 'conversation' ? pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id(c)}"]`) : pane.locator(`[data-testid="org-thread"][data-thread-id="${id(c)}"]:not([data-copy])`))
  const box = (c: Card) => all(c).locator('[data-decision-box]')
  await expect(pane.getByTestId('org-thread').or(pane.getByTestId('thread-time-item')).first()).toBeVisible({ timeout: 60_000 })
  await go(view)
  for (const c of CARDS) await expect(card(c), c).toBeAttached()

  await test.step('one field, the last of the options, and the focus is his', async () => {
    for (const c of ['pick', 'twin', 'news', 'words', 'write', 'none', 'old', 'kept'] as const) {
      await expect(all(c).locator('textarea'), c).toHaveCount(1)
      await expect(box(c).locator('textarea'), c).toHaveAttribute('placeholder', /Reply to this decision/)
      await expect(box(c).getByTestId('org-thread-box-reply'), 'no second way to answer').toHaveCount(0)
      await expect(box(c).getByTestId('org-thread-options').getByRole('button')).toHaveCount(c === 'none' ? 0 : 2)
    }
    expect(await focused(page)).not.toContain('input')
    await expect(box('old').locator('textarea'), 'words he had begun for it').toHaveValue(OLD)
    // The other kind: an answer to read, with its Acknowledge and its Reply.
    await expect(card('read').getByRole('button', { name: 'Acknowledge', exact: true }).first()).toBeVisible()
    await expect(card('read').getByTestId('org-thread-box-reply').first()).toBeVisible()
    await shot(page, `${w}-${view}-0`)
  })

  await test.step('Tab: option, option, field, send', async () => {
    const field = box('write').locator('textarea')
    await box('write').getByTestId('org-thread-options').getByRole('button').first().focus()
    await page.keyboard.press('Tab')
    await expect(box('write').getByTestId('org-thread-options').getByRole('button').last()).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(field).toBeFocused()
    await page.keyboard.type(ANSWER)
    const seen: string[] = []
    for (let i = 0; i < 3 && !seen.at(-1)?.includes('send'); i++) { await page.keyboard.press('Tab'); seen.push(await focused(page)) }
    expect(seen.at(-1)).toContain('send')
  })

  await test.step('words he began are there after a reload', async () => {
    const key = await box('write').locator('textarea').getAttribute('data-draft-key')
    await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), key!)).toContain(ANSWER)
    await page.reload()
    await expect(box('write').locator('textarea')).toHaveValue(ANSWER, { timeout: 60_000 })
    await expect(box('old').locator('textarea')).toHaveValue(OLD)
  })

  /** Each card he pressed before leaves a minute after his press, once the line he reads is no longer in it (stay-minute.ts), and this walk is longer than that. So
   * he goes to what he presses next (`to`) and all whose minute is over leave first: whatever moves in the moments after that press moves for it. One that holds words of his not sent stays. */
  const minutesOver = async (to: Locator) => {
    await page.mouse.move(5, 5)
    await to.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await endTimer(page)
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-ack-until]')].flatMap((e) => {
      const of = e.closest<HTMLElement>('[data-testid="org-thread"], [data-testid="thread-time-item"]')
      return of && Number(e.dataset.ackUntil) < Date.now() && ![...of.querySelectorAll('textarea')].some((f) => f.value) ? [of.dataset.threadId] : []
    })), { message: 'each card whose minute is over has left, but one with words not sent', timeout: 15_000 }).toEqual([])
    await expect(async () => { const was = await places(pane); await framesDrawn(page, 12); expect(await places(pane)).toEqual(was) }, 'the list stands again').toPass({ timeout: 15_000 })
  }
  const still = async (press: () => Promise<void>, name: string) => {
    await page.mouse.move(5, 5)
    const was = await places(pane)
    await press()
    const seen: string[][] = []
    for (let i = 0; i < 12; i++) { seen.push(await places(pane)); await page.waitForTimeout(150) } // eslint-disable-line playwright/no-wait-for-timeout -- a sample of each moment after his press
    await shot(page, `${w}-${view}-${name}`)
    for (const now of seen) expect(ofThose(now, was), name).toEqual(was)
  }

  let before: string[] = []
  await test.step('he picks: what he picked is said, nothing moves', async () => {
    const yes = box('pick').getByRole('button', { name: 'Yes', exact: true })
    await yes.scrollIntoViewIfNeeded()
    before = await places(pane)
    await still(() => yes.click({ timeout: 15_000 }), 'picked')
    await expect(box('pick')).toContainText('Yes')
    await expect(box('pick').getByRole('button', { name: /^(Undo|Hide all)/ })).toBeVisible()
  })

  // One id is one decision: his pick is his answer on each card that holds it. `still` above holds them where they stood.
  await test.step('and the cards that hold the same decision have his pick, greyed where they stand; what he has not read there stays his', async () => {
    for (const c of ['twin', 'news'] as const) {
      await expect(box(c).locator('[data-chosen="true"]'), c).toHaveText(/^Yes/, { timeout: 30_000 })
      for (const option of await box(c).getByTestId('org-answer-option').all()) await expect(option, `${c}: changed on the card he picked on alone`).toBeDisabled()
      await expect(box(c), c).toContainText('Chose Yes')
      await expect(all(c).getByText(potsOf(c)).filter({ visible: true }), `${c}: the question once`).toHaveCount(1)
    }
    expect(ofThose(await places(pane), before), 'and nothing moved as they greyed').toEqual(before)
    await expect(all('news').getByText(SWEPT).filter({ visible: true })).toHaveCount(1)
    await expect(all('news').getByRole('button', { name: 'Acknowledge', exact: true }).first(), 'still his to read').toBeVisible()
    // The head of the one asks him nothing any more, as the card he picked on; the other's still does.
    if (view !== 'conversation') for (const [c, word] of [['pick', 'WIP'], ['twin', 'WIP'], ['news', 'Needs you']] as const) await expect(card(c).getByTestId('org-thread-state').first(), c).toHaveText(word)
    await shot(page, `${w}-${view}-twins`)
  })

  // Two tasks can each ask "Go ahead?": his answer to one is none to the other (2026-12-27). The cards above are greyed by now, so his pick has reached what it reaches.
  const asksStill = async (when: string) => {
    await expect(box('words').getByTestId('org-answer-option').filter({ visible: true }), when).toHaveText([/^Yes/, /^No/], { timeout: 30_000 })
    for (const option of await box('words').getByTestId('org-answer-option').all()) await expect(option, when).toBeEnabled()
    await expect(all('words').locator('[data-chosen="true"]'), when).toHaveCount(0)
    await expect(all('words').filter({ hasText: 'Chose' }), when).toHaveCount(0)
    await expect(all('words').getByText(potsOf('words')).filter({ visible: true }), when).toHaveCount(1)
    await expect(view === 'conversation' ? box('words').getByText('Needs you', { exact: true }).filter({ visible: true }) : card('words').getByTestId('org-thread-state').first(), when).toHaveText('Needs you')
  }
  await test.step('a card that asks in the same words under an id of its own waits for him still', () => asksStill('as he picked'))

  // It grew by 197 px at his pick, 230 on a phone, and the cards under it moved (2026-12-27).
  await test.step('one that asks a second thing too stands as it stood: what he answered is greyed, the other still asks', async () => {
    for (const c of TWO) {
      const option = (name: string) => all(c).getByTestId('org-answer-option').filter({ hasText: new RegExp(`^${name}`), visible: true })
      await expect(all(c).locator('[data-chosen="true"]'), c).toHaveText(/^Yes/)
      for (const name of ['Yes', 'No']) await expect(option(name), `${c}: ${name}`).toBeDisabled()
      for (const name of WALLS) await expect(option(name), `${c}: ${name}`).toBeEnabled()
      for (const ask of [potsOf(c), shelfOf(c)]) await expect(all(c).getByText(ask).filter({ visible: true }), `${c}: ${ask}`).toHaveCount(1)
    }
    // Only now does the page scroll: a card he has seen folds its answered Request to a line once it is out of his sight (request-folds.tsx), so a check after a scroll raced that fold.
    for (const c of [...TWO, 'words'] as const) {
      await all(c).first().scrollIntoViewIfNeeded()
      await shot(page, `${w}-${view}-${c}`)
    }
  })

  await test.step('he writes: his words stay where he wrote them, and the next sentence is never lost', async () => {
    const field = box('write').locator('textarea').first()
    await minutesOver(field)
    await field.scrollIntoViewIfNeeded()
    await field.click({ timeout: 15_000 })
    await still(() => page.keyboard.press('Enter'), 'wrote')
    await expect(box('write').getByTestId('thread-stay-said-words')).toHaveText(ANSWER)
    await page.keyboard.type(NEXT, { delay: 20 })
    await expect.poll(() => page.evaluate((next) => [...document.querySelectorAll('textarea')].filter((b) => b.value.includes(next)).map((b) => ({ focused: b === document.activeElement, words: b.value })), NEXT)).toEqual([{ focused: true, words: NEXT }])
    await shot(page, `${w}-${view}-typed-on`)
  })

  await test.step('one kept open while the agent is at work is answered the same, and is over', async () => {
    const yes = box('kept').getByRole('button', { name: 'Yes', exact: true })
    await minutesOver(yes)
    await yes.scrollIntoViewIfNeeded()
    await still(() => yes.click({ timeout: 15_000 }), 'kept-picked')
    type Row = { id: string; messages: Array<{ replies?: Array<{ kind: string; acted?: { pick?: { label: string } } }> }> }
    const ended = async () => ((await (await request.get(`/api/v1/tasks/${tasks.get(`${s}${v}`)}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id('kept'))?.messages[0]!.replies?.find((r) => r.kind === 'ask')?.acted?.pick?.label
    await expect.poll(ended, { timeout: 30_000 }).toBe('Yes')
  })

  await test.step('an option he picks takes the words he had begun with it', async () => {
    const yes = box('old').getByRole('button', { name: 'Yes', exact: true })
    await minutesOver(yes)
    await yes.scrollIntoViewIfNeeded()
    await still(() => yes.click({ timeout: 15_000 }), 'picked-with-words')
  })

  await test.step('the page drawn anew: the decision is in the one line of what is handled, his words stand after it, and a press shows it whole', async () => {
    const stored = async () => ((await (await request.get(`/api/v1/tasks/${tasks.get(`${s}${v}`)}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.flatMap((t) => (t.id === id('write') || t.id === id('old') ? t.messages.map((m) => m.text) : []))
    await expect.poll(async () => { const all = await stored(); return [ANSWER, OLD].every((words) => all.some((x) => x.includes(words))) }, { timeout: 30_000 }).toBe(true)
    await page.reload()
    await expect(pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
    await openWaiting(pane, [id('write'), id('old')])
    for (const [c, words, end] of [['write', ANSWER, 'Replied'], ['old', OLD, 'Chose Yes']] as const) {
      const line = all(c).getByTestId('org-request-read'), asked = all(c).getByText(potsOf(c)).filter({ visible: true }), options = all(c).getByTestId('org-thread-decided-options').getByRole('button').filter({ visible: true })
      const his = async (when: string) => {
        await expect(all(c).getByText(words, { exact: true }).filter({ visible: true }), `${c}, ${when}: his words once`).toHaveCount(1)
        await expect(all(c).getByText(/no reply yet/i), `${c}, ${when}: no word on them`).toHaveCount(0)
      }
      await expect(line, c).toHaveCount(1)
      await line.scrollIntoViewIfNeeded()
      // The line says no more than that he is through with what is in it (request-folds.tsx AckLine).
      await expect(line, c).toHaveText(STATUS5_WORDS.acknowledged)
      await expect(asked, `${c}: the question is in the line`).toHaveCount(0)
      await expect(options, `${c}: nothing in it waits, so none of it stands open`).toHaveCount(0)
      await his('in a line')
      await shot(page, `${w}-${view}-anew-${c}`)
      await line.click()
      await expect(options, c).toHaveCount(2)
      await expect(asked, `${c}: the question whole, once`).toHaveCount(1)
      await expect(all(c), `${c}: what he did with it`).toContainText(end)
      // One he picked is his to change till the agent writes there (2026-12-27, thread-repick.ts); on one he answered in words nothing is.
      if (c === 'old') { await expect(options.first(), c).toBeEnabled(); await expect(options.first(), c).toHaveAttribute('data-chosen', 'true') } else await expect(options.first(), c).toBeDisabled()
      await his('opened')
      await shot(page, `${w}-${view}-anew-${c}-open`)
    }
  })

  await test.step('and the shelf is asked still, where his answer to the pots is his no more to change', async () => {
    for (const c of TWO) {
      const wall = all(c).getByTestId('org-answer-option').filter({ hasText: WALLS[0]!, visible: true })
      await expect(wall, c).toBeEnabled({ timeout: 30_000 })
      await wall.scrollIntoViewIfNeeded()
      await shot(page, `${w}-${view}-anew-${c}`)
      for (const pots of await all(c).getByTestId('org-answer-option').filter({ hasText: /^(Yes|No)/, visible: true }).all()) await expect(pots, c).toBeDisabled()
    }
    await asksStill('the page drawn anew')
  })

  const line = (c: Card) => all(c).getByTestId('org-request-read')
  await test.step('the agent replies while he looks: the decision he opened stands whole, the reply under it', async () => {
    for (const c of ['write', 'old'] as const) {
      await all(c).getByText(c === 'write' ? ANSWER : OLD, { exact: true }).evaluate((el) => el.scrollIntoView({ block: 'center' }))
      const res = await request.patch(`/api/v1/tasks/${tasks.get(`${s}${v}`)}/threads/${id(c)}`, { data: { reply: NEWS, state: 'answered', latest: 'The shed is swept' }, headers: { 'x-walnut-caller-sid': sid } })
      expect(res.status()).toBe(200)
      await expect(all(c).getByText(NEWS).filter({ visible: true }).first(), c).toBeVisible({ timeout: 30_000 })
      await expect(all(c).getByText(c === 'write' ? ANSWER : OLD, { exact: true }).filter({ visible: true }), `${c}: his answer in front of him still`).toHaveCount(1)
      await expect(all(c).getByTestId('org-thread-decided-options').getByRole('button').filter({ visible: true }), `${c}: the decision he opened, nothing folds while he looks`).toHaveCount(2)
      await shot(page, `${w}-${view}-replied-${c}`)
    }
  })

  await test.step('the page drawn anew: what he answered is one line, one decision or several, the unread reply under it whole', async () => {
    await page.reload()
    await expect(pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
    // In the list each has something to read, so it stands open among what needs him.
    if (view === 'list') for (const c of ['write', 'old', 'three'] as const) await expect(line(c).first(), c).toBeVisible({ timeout: 60_000 })
    else await openWaiting(pane, [id('write'), id('old'), id('three')])
    for (const c of ['write', 'old', 'three'] as const) {
      await expect(line(c), c).toHaveCount(1)
      await line(c).last().evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await shot(page, `${w}-${view}-lines-${c}`)
      await expect(line(c), c).toHaveText(STATUS5_WORDS.acknowledged)
      expect(await line(c).evaluate((el) => { const q = el.querySelector('.wn-disclosure-label')!; return { tall: el.getBoundingClientRect().height <= 44, cut: q.scrollWidth - q.clientWidth > 1 } }), `${c}: one line, whole`).toEqual({ tall: true, cut: false })
      await expect(all(c).getByText(NEWS).filter({ visible: true }).first(), `${c}: the reply is whole`).toBeVisible()
      await expect(all(c).getByTestId('org-thread-decided-options'), c).toHaveCount(0)
    }
    // His last answer has the unread reply under it, so it stands out of the line.
    await expect(all('three').getByText(THREE[2][1], { exact: true }).filter({ visible: true })).toHaveCount(1)
    // A press opens them, each whole, their line where it was; another press folds them.
    const one = line('three').first(), top = () => one.evaluate((el) => el.getBoundingClientRect().top)
    const was = await top()
    await one.click()
    await expect(all('three').getByTestId('org-thread-decided-options')).toHaveCount(3)
    await expect(all('three').getByTestId('org-request-answered').filter({ hasText: 'the porter is back by then' })).toHaveCount(1)
    await expect(all('three').getByText('What is known so far about number 2.')).toBeVisible()
    await expect(all('three').getByText(THREE[1][0]).filter({ visible: true }), 'the question whole, said once').toHaveCount(1)
    expect(await one.locator('.wn-disclosure-label').evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing of it cut').toBeLessThanOrEqual(1)
    expect(Math.abs(await top() - was), 'the line he pressed stays under his pointer').toBeLessThanOrEqual(1)
    await shot(page, `${w}-${view}-lines-opened`)
    await one.click()
    await expect(all('three').getByTestId('org-thread-decided-options')).toHaveCount(0)
    if (view !== 'conversation') {
      await all('three').getByTestId('org-request-all').click()
      await expect(all('three').getByTestId('org-thread-decided-options'), 'Expand all opens them too').toHaveCount(3)
    }
  })
})

// It stood nowhere on the card: its Request left it to the older question, and that question to its Request.
for (const [s, [w, h]] of SIZES.entries()) test(`the sentence that opens a Request stands in it, though it answered an older question: ${w}`, async ({ page }) => {
  test.setTimeout(180_000)
  const key = `${s}${VIEWS.length}`, id = idOf(s, VIEWS.length, 0)
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [leads.get(key)!])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${leads.get(key)!}"]`).getByTestId('threads-only-view')
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).filter({ visible: true }).first(), two = card.locator('[data-request][data-n="2"]'), words = two.getByText(DRY).filter({ visible: true })
  /** The Request opened to its first word: his sentence is there, once, over the first answer to it. */
  const stands = async (when: string) => {
    await expect(two, when).toBeVisible({ timeout: 60_000 })
    const line = two.getByTestId('org-request-read')
    if (await line.count() && await line.first().getAttribute('aria-expanded') !== 'true') await line.first().click()
    await expect(words, when).toHaveCount(1)
    await expect(card.getByText(DRY).filter({ visible: true }), `${when}: in no other place`).toHaveCount(1)
    const [his, answer] = await Promise.all([words.boundingBox(), two.getByText('Both sides are dry.').boundingBox()])
    expect(his!.y, when).toBeLessThan(answer!.y)
  }
  for (const view of ['time', 'list'] as const) await test.step(view === 'list' ? 'List' : 'Time, By thread', async () => {
    await pane.getByTestId(`org-threads-view-${view}`).click()
    if (view === 'time') await timeBy(pane, 'thread')
    await stands(view)
    await two.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(page, `${w}-${view}-opened-by`)
  })
  await test.step('he picks an option of the question under it: his sentence stays where it stood', async () => {
    const yes = two.getByTestId('org-answer-option').first(), over = async () => Math.round((await yes.boundingBox())!.y - (await words.boundingBox())!.y), was = await over()
    await yes.click()
    await expect(two.locator('[data-chosen="true"]')).toHaveText(/^Yes/, { timeout: 30_000 })
    await expect(words).toHaveCount(1)
    await shot(page, `${w}-list-opened-by-picked`)
    expect(await over()).toBe(was)
  })
})
