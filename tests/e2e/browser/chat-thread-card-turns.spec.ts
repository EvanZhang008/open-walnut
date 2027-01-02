/**
 * The cards of one thread over several turns of a live session, as they stand while the page stays open:
 * a card with a newer one below keeps its own line and says no state
 * of now, the same words said twice are on the thread for both cards, and a decision stored before the turn's
 * end can be answered at once.
 * A real mock session writes every reply, so rows go from streaming to saved as in use.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { api, gates as gatesOf, helperWithThreads, sayDirective } from './card-stream-helpers'
import { asksHim, cardsWithChoice, choseOn, heightBesideHis, LIGHT_RUN, wholeAgain } from './card-look-run'
import { keepsHisLines } from './chat-card-news-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pressHeaderTool } from './header-tool-helpers'
import { holdsStill } from './holds-still-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { SAID_VIEWS, saidThere } from './said-once-helpers'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
/** Threads as they are used today: the page's and the server's. */
const FLAGS = ['task_threads', 'threads_sqlite', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'threads_one_card', 'threads_reply_tag', 'threads_one_matter', 'threads_close_settled', 'threads_done_group', 'threads_modes', 'ask_threads', 'threads_card_check', 'threads_line_words_current', 'threads_layers', 'threads_close_motion', 'threads_reply_is_card', 'threads_hand_quoted', 'threads_fold_by_state', 'threads_card_stream', 'threads_card_boxes', 'threads_ack_stays', 'threads_box_input', 'threads_feed_stable', 'threads_holding_ack', 'threads_reply_said', 'threads_followup_joins', 'threads_apart_own_card', 'threads_branch_keeps_parent', 'threads_settle_seen_own', 'threads_ack_every_card', 'threads_compact', 'threads_organize', 'threads_explicit_open', 'threads_sweep', 'threads_cards_tree', 'threads_keys_below', 'thread_id_links', 'threads_ref_cards', 'threads', 'reply_turn_threads', 'threads_kept_by_walnut', 'threads_answer_before_ask', 'threads_working_by_task', 'threads_leave_at_once', 'threads_ack_clear', 'threads_choice_reads_box', 'threads_requests', 'threads_node_closes_finished', 'threads_complete_task_closes', 'threads_request_readable', 'threads_one_matter_open', 'threads_search', 'threads_conversation_status', 'threads_chat_cards', 'threads_agent_files', 'threads_chat_first']
const TODAY = [...new Set([...FLAGS, ...Object.keys(LIVE_THREADS_FLAGS).filter((k) => LIVE_THREADS_FLAGS[k]), 'threads_request_response', 'threads_time_view'])]
const HOSE = 'The hose is mended and both taps run clear.'
const BED = 'The first bed is watered; the soil is damp a hand deep.'
const REST = 'The second bed takes ten minutes more.'
const made: string[] = []
const gates = gatesOf(STAMP)
let release: RestoreServerFlags | null = null
// In order: each turns the server's own switches for its walk.
test.describe.configure({ mode: 'default' })

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
})
test.afterAll(async ({ request }) => { if (release) await release(request); for (const id of made) await removeTask(request, id).catch(() => {}) })

/** A mock session with Threads on, drawn as cards in its chat. */
async function gardenChat(page: Page, title: string, folder?: string, flags = FLAGS) {
  await pinPageFlags(page, flags)
  await page.setViewportSize({ width: 1440, height: 900 })
  const { panel, pane, taskId, sessionId } = await helperWithThreads(page, made, `${title} ${STAMP}`, folder)
  if (await pane.isVisible()) await panel.getByTestId('session-threads-chip').click()
  await pickCards(page, panel)
  const open = async (name: string, ready = true) => { const f = await gates.make(name); if (ready) fs.writeFileSync(f, 'open'); return f }
  const say = async (lines: string[], gate: string, tail: string) => {
    const field = panel.locator('.session-panel-input textarea:visible').first()
    await field.fill(`${sayDirective(lines, gate)} ${tail}`)
    await field.press('Enter')
  }
  const cards = panel.locator('.session-history').getByTestId('chat-thread-card')
  const read = () => cards.evaluateAll((all) => all.map((e) => ({
    foot: e.getAttribute('data-foot'), state: e.querySelector('.org-thread-state')?.textContent?.trim() ?? '',
    line: e.querySelector('.org-thread-tldr')?.textContent?.trim() ?? '',
  })))
  return { cards, open, say, read, taskId, sessionId, panel }
}

test('a card with a newer one below keeps its own words, and the same words twice are both on the thread', async ({ page }) => {
  test.setTimeout(300_000)
  const { cards, open, say, read } = await gardenChat(page, 'Hose')
  await say(['<walnut-card open="{thread}"/>', HOSE, '<walnut-card thread="{thread}" state="answered" title="Garden hose" latest="Hose mended"/>'], await open('a'), 'is the hose mended?')
  await expect(cards.first()).toHaveAttribute('data-foot', 'ack', { timeout: 90_000 })
  const id = (await cards.first().getAttribute('data-thread-id'))!
  await say([`<walnut-card open="${id}"/>`, HOSE, `<walnut-card thread="${id}" state="answered" latest="Hose mended"/>`], await open('b'), 'say it once more please')
  await expect(cards).toHaveCount(2, { timeout: 90_000 })
  await expect(cards.nth(1)).toHaveAttribute('data-foot', /.+/, { timeout: 60_000 })
  await holdsStill(page, async () => expect((await read()).map((c) => c.foot), 'both are on the thread').not.toContain('missing'), 4_000)
  const last = await open('c', false)
  await say([`<walnut-card open="${id}"/>`, BED, `<walnut-card thread="${id}" state="answered" latest="First bed watered"/>`, '', `Next [[gate]] ${REST}`], last, 'now water the beds')
  await expect(cards).toHaveCount(3, { timeout: 90_000 })
  fs.writeFileSync(last, 'open')
  await expect(cards.nth(2)).toHaveAttribute('data-foot', 'ack', { timeout: 60_000 })
  // The saved rows take the streamed ones' place meanwhile.
  await holdsStill(page, async () => expect((await read()).slice(0, 2).map((c) => [c.state, c.line]), 'the older ones say their own line, and no state of now').toEqual(LIGHT_RUN ? [['', ''], ['', '']] : [['', 'Hose mended'], ['', 'Hose mended']]), 3_000)
})

/** A thread of his answered, then a reply on it that asks him a decision and is held by the stop check, its turn going on until `end`. */
async function heldDecision(page: Page, title: string, gate: string, after: string[] = [], folder?: string, flags = FLAGS) {
  const chat = await gardenChat(page, title, folder, flags)
  const { cards, open, say, sessionId } = chat
  await say(['<walnut-card open="{thread}"/>', HOSE, '<walnut-card thread="{thread}" state="answered" title="Tulip bulbs" latest="They came this morning"/>'], await open(`${gate}1`), 'are the bulbs here?')
  await expect(cards.first()).toHaveAttribute('data-foot', 'ack', { timeout: 90_000 })
  const id = (await cards.first().getAttribute('data-thread-id'))!
  // Its own question: one he answered on another card is not asked again, in any task of his.
  const ask = `Which day do we plant the ${gate} bulbs?`
  const line = `<walnut-card thread="${id}" state="needs" ask="${ask}" options="1 November; 15 November" kind="user_own" why="only you know your free days" latest="Pick a planting day"/>`
  const last = await open(`${gate}2`, false)
  await say([`<walnut-card open="${id}"/>`, `${ask} The soil is ready on both. Once you pick, I plant them that morning.`, line, '', `Next [[gate]] ${REST}`, ...after.map((l) => l.replaceAll('{it}', id))], last, 'when do we plant them?')
  await expect(cards).toHaveCount(2, { timeout: 90_000 })
  const card = cards.nth(1)
  const choices = card.getByTestId('org-answer-option').filter({ visible: true })
  await expect(card).toHaveAttribute('data-closed', 'true', { timeout: 60_000 })
  await expect(choices, 'nothing is stored yet, so nothing to press').toHaveCount(0)
  // What the session's Stop hook sends: the reply's last lines, its words as x (stop-unanswered-hook.ts), with one line
  // no reader takes, so the turn is sent on.
  const res = await page.request.get(`/api/v1/me/open?hook=stop&reply_lang=0:0&last_lines=${encodeURIComponent(`x\n${line}\n<walnut-card thread="${id}" needs="you"/>`)}`, { headers: { 'x-walnut-caller-sid': sessionId } })
  expect(((await res.json()) as { stop: unknown }).stop, 'the turn is sent on').not.toBeNull()
  await expect(choices, 'the turn still goes on').toHaveText([/1 November/, /15 November/], { timeout: 15_000 })
  return { ...chat, id, card, choices, end: () => fs.writeFileSync(last, 'open') }
}
const stateOf = async (taskId: string) => (await api<{ threads: Array<{ id: string; state: string }> }>('GET', `/api/v1/tasks/${taskId}/threads`)).threads.map((t) => [t.id, t.state])

test('a decision in a reply the stop check held offers its choices while the turn still goes on, and keeps them at its end', async ({ page }) => {
  test.setTimeout(300_000)
  const { card, choices, end, id, taskId } = await heldDecision(page, 'Bulbs', 'd')
  end()
  await expect(card).toHaveAttribute('data-foot', /.+/, { timeout: 60_000 })
  await holdsStill(page, async () => expect(await choices.count(), 'his choices stay as the turn ends').toBe(2), 3_000)
  expect(await stateOf(taskId), 'the turn end writes no second decision').toEqual([[id, 'needs']])
})

// A next reply that begins with a card of the same thread must not take the choices off the answered card before that reply is filed:
// the card would shrink and then grow again when the chosen answer appears, and the text being read would jump twice.
for (const where of ['at the end of the chat', 'reading up in it'] as const) test(`a decision answered in the chat, ${where}: its choices stay on the answered card till the next reply is filed, and nothing being read moves`, async ({ page }) => {
  test.setTimeout(300_000)
  const reads = where === 'reading up in it', gate = reads ? 'u' : 't', ask = `Which day do we plant the ${reads ? 'late' : 'early'} tulips?`
  const { cards, open, say, panel } = await gardenChat(page, where === 'reading up in it' ? 'Tulips up' : 'Tulips')
  await say(['<walnut-card open="{thread}"/>', `${ask} The soil is ready on both.`, `<walnut-card thread="{thread}" state="needs" ask="${ask}" options="Saturday morning; Sunday morning" kind="user_own" why="only you know your free days" title="Tulips" latest="One day to pick"/>`], await open(`${gate}a`), 'which day for the tulips?')
  const card = cards.first(), choices = card.getByTestId('org-answer-option').filter({ visible: true })
  await expect(choices).toHaveCount(2, { timeout: 90_000 })
  const id = (await card.getAttribute('data-thread-id'))!
  const last = await open(`${gate}b`, false)
  await say([`<walnut-card open="${id}"/>`, HOSE, `<walnut-card thread="${id}" state="working" words="Sunday morning it is" latest="Planted on Sunday"/>`, '', `Next [[gate]] ${REST}`], last, 'Sunday morning it is')
  await expect(cards).toHaveCount(2, { timeout: 90_000 })
  // He wheels up to the card he answered and reads its foot; or he stays at the end, which the chat follows.
  if (reads) {
    const at = (await card.boundingBox())!, view = (await panel.locator('.session-history').boundingBox())!
    await page.mouse.move(view.x + view.width / 2, 400)
    await page.mouse.wheel(0, Math.min(-120, at.y + at.height - 560))
    await page.waitForTimeout(1_500)
  }
  // The top of the question's words and of each choice, in the view (`at`) and in the card (`inCard`): "gone" where one is not drawn.
  await card.evaluate((el, ask) => {
    const w = window as unknown as { __at: string[]; __in: string[]; __tall: number[] }
    const top = (x: Element | undefined): number | null => (x?.getClientRects().length ? Math.round(x.getBoundingClientRect().top) : null)
    w.__at = []; w.__in = []; w.__tall = []
    const put = (to: string[], v: string) => { if (to.at(-1) !== v) to.push(v) }
    const look = () => {
      const words = [...el.querySelectorAll('p')].find((p) => p.textContent?.includes(`${ask} The soil`))
      const rows = ['Saturday morning', 'Sunday morning'].map((x) => [...el.querySelectorAll('button, label, li, [data-testid="org-answer-option"], span')].find((o) => o.textContent?.trim().startsWith(x)))
      const tops = [words, ...rows].map(top), own = Math.round(el.getBoundingClientRect().top), tall = Math.round(el.getBoundingClientRect().height)
      put(w.__at, tops.map((y) => y ?? 'gone').join(' ')); put(w.__in, tops.map((y) => (y === null ? 'gone' : y - own)).join(' '))
      if (w.__tall.at(-1) !== tall) w.__tall.push(tall)
      next()
    }
    // What is painted: the chat puts his place back after the frame's layout (reader-anchor.ts), which a read in the frame's own callback comes before.
    const next = () => requestAnimationFrame(() => { const painted = new MessageChannel(); painted.port1.onmessage = look; painted.port2.postMessage(0) })
    look()
  }, ask)
  await holdsStill(page, async () => expect(await choices.count(), 'his choices stay while the reply is written').toBe(2), 4_000)
  fs.writeFileSync(last, 'open')
  await expect(panel.locator('.session-history')).toContainText(REST, { timeout: 60_000 })
  await holdsStill(page, async () => undefined, 6_000)
  const seen = await page.evaluate(() => { const w = window as unknown as { __at: string[]; __in: string[]; __tall: number[] }; return { at: w.__at, inCard: w.__in, tall: w.__tall } })
  console.log('[answered-in-chat]', where, JSON.stringify(seen))
  expect(Math.max(...seen.tall) - Math.min(...seen.tall), `the card he answered, its height: ${seen.tall.join(' ')}`).toBeLessThanOrEqual(4)
  const far = (all: string[]) => Math.max(...all.map((s) => Math.max(...s.split(' ').map((y, i) => (y === 'gone' ? Number.POSITIVE_INFINITY : Math.abs(Number(y) - Number(all[0]!.split(' ')[i])))))))
  expect(far(seen.inCard), `the question and its choices, in the card: ${seen.inCard.join(' | ')}`).toBeLessThanOrEqual(1)
  if (reads) expect(far(seen.at), `the question and its choices, in the view: ${seen.at.join(' | ')}`).toBeLessThanOrEqual(1)
})

test('he chooses while the turn still goes on: the card says what he chose, and its end does not ask him again', async ({ page }) => {
  test.setTimeout(300_000)
  const { card, cards, choices, end, id, taskId, open, say } = await heldDecision(page, 'Planting', 'p')
  await choices.first().scrollIntoViewIfNeeded()
  // Every frame from his press on: the card never says what he chose and still that he is to decide.
  await card.evaluate((el) => {
    const w = window as unknown as { __torn: string[]; __tall: number[]; __top: number[]; __left: number[] }
    w.__torn = []
    w.__tall = []
    w.__top = []
    w.__left = []
    const look = () => {
      const said = el.querySelector('[data-testid="chat-thread-card-conversation"]')?.textContent ?? ''
      if (el.querySelector('[data-testid="chat-thread-card-chose"]') && said.includes('decide')) w.__torn.push(said)
      const h = Math.round(el.getBoundingClientRect().height)
      const top = Math.round(el.getBoundingClientRect().top)
      const left = Math.round((el.querySelector('[data-testid="chat-thread-card-title"]') ?? el).getBoundingClientRect().left)
      if (el.isConnected && w.__left.at(-1) !== left) w.__left.push(left)
      if (el.isConnected && w.__top.at(-1) !== top) w.__top.push(top)
      if (el.isConnected && w.__tall.at(-1) !== h) w.__tall.push(h)
      requestAnimationFrame(look)
    }
    look()
  })
  await choices.first().click()
  await choseOn(card, '1 November')
  // Its choices stay drawn, greyed.
  await expect(card.getByTestId('org-answer-option').filter({ visible: true })).toHaveCount(2)
  // Said once in the decision's box, in the row its keys were in.
  // The lighter card says it by the mark on his choice alone while the turn goes on.
  if (!LIGHT_RUN) await expect(card.locator('[data-decision-box] [data-testid="thread-ack-stay-label"]')).toHaveCount(1)
  // Longer than a card waits before it says its reply is still being worked on.
  await holdsStill(page, () => choseOn(card, '1 November', LIGHT_RUN, 1_000), 6_000)
  expect(await page.evaluate(() => (window as unknown as { __torn: string[] }).__torn), 'chosen, and still to decide').toEqual([])
  const tall = await page.evaluate(() => (window as unknown as { __tall: number[] }).__tall)
  expect(Math.max(...tall) - Math.min(...tall), `his press changes no height: ${tall.join(' ')}`).toBeLessThanOrEqual(1)
  // Nor where it stands: not by the top above the chat, whose thread his press answers, nor by his words, a new row at the chat's end.
  const top = await page.evaluate(() => (window as unknown as { __top: number[] }).__top)
  expect(Math.max(...top) - Math.min(...top), `his press moves the card nowhere: ${top.join(' ')}`).toBeLessThanOrEqual(1)
  // Its head keeps the state's dot beside the new word, so the title stays where it was.
  const left = await page.evaluate(() => (window as unknown as { __left: number[] }).__left)
  expect(Math.max(...left) - Math.min(...left), `his press moves the title nowhere: ${left.join(' ')}`).toBeLessThanOrEqual(1)
  end()
  // The turn's end puts his question on the thread and writes the reply's lines; only then is "not asked again" said of
  // anything. The mock session keeps no row of what he sent, so its next turn's reply and this one are one turn to the
  // chat, as his choice taken in the middle of a turn is: its fold leaves the card (kept-cards.ts).
  const now = async () => (await api<{ threads: Array<{ id: string; state: string; messages: Array<{ text: string }> }> }>('GET', `/api/v1/tasks/${taskId}/threads`)).threads.find((t) => t.id === id)
  await expect.poll(async () => (await now())?.messages.some((m) => m.text.endsWith('when do we plant them?')), { timeout: 60_000 }).toBe(true)
  // Once the turn has ended the card takes a Reply, in the row that says what he chose: no row of its own.
  await expect(cards.last().locator('[data-decision-box]').getByTestId('chat-thread-card-reply')).toHaveCount(1, { timeout: 30_000 })
  await holdsStill(page, async () => {
    expect((await now())?.state, 'he is not asked again').not.toBe('needs')
    expect(await page.locator('[data-testid="org-answer-option"]:not([data-ack-stay-box] *)').filter({ visible: true }).count(), 'nothing to choose').toBe(0)
    expect(await cardsWithChoice(page.getByTestId('chat-thread-card'), '1 November').count(), 'the card he chose on stays').toBe(1)
  }, 5_000)
  // A newer card of the thread below takes nothing off the one he chose on: that one is his answer of then.
  const chosen = cardsWithChoice(cards, '1 November')
  const asked = async () => [await chosen.getByTestId('chat-thread-card-words').innerText(), LIGHT_RUN ? '' : await chosen.locator('.org-thread-tldr').first().innerText(), await chosen.locator('[data-decision-box]').innerText()]
  const was = await asked()
  expect(was[0]).toContain('Once you pick, I plant them that morning.')
  await say([`<walnut-card open="${id}"/>`, BED, `<walnut-card thread="${id}" state="answered" latest="First bulbs are in"/>`], await open('p3'), 'did they go in?')
  await expect(cards.last()).toContainText(LIGHT_RUN ? BED : 'First bulbs are in', { timeout: 90_000 })
  await expect(cards.last()).toHaveAttribute('data-foot', 'ack', { timeout: 60_000 })
  await holdsStill(page, async () => {
    expect(await cardsWithChoice(cards, '1 November').count(), 'what he chose stays').toBe(1)
    expect(await asked(), 'its question, its words and its line stay as they were at his press').toEqual(was)
    expect(await cards.last().textContent(), 'said on its own card alone').not.toContain('Chose')
    expect(await chosen.getByTestId('chat-thread-card-foot-line').count(), 'and adds no line to it').toBe(0)
  }, 3_000)
  // Its choices take no second one, whoever has the focus: a row drawn anew once left them on for the keyboard.
  const stood = () => chosen.evaluate((e) => ({
    tall: Math.round(e.getBoundingClientRect().height),
    title: Math.round(e.querySelector('[data-testid="chat-thread-card-title"]')!.getBoundingClientRect().left - e.getBoundingClientRect().left),
    off: [...e.querySelectorAll<HTMLButtonElement>('[data-testid="org-answer-option"]')].map((b) => [b.disabled, getComputedStyle(b).backgroundColor]),
  }))
  const one = await stood()
  expect(one.off.map(([off]) => off)).toEqual([true, true])
  // A second message on the thread draws the row anew: it stands as it did.
  await say([`<walnut-card open="${id}"/>`, HOSE, `<walnut-card thread="${id}" state="answered" latest="Watered in"/>`], await open('p5'), 'are they watered?')
  await expect(cards.last()).toContainText(LIGHT_RUN ? HOSE : 'Watered in', { timeout: 90_000 })
  await expect(cards.last()).toHaveAttribute('data-foot', 'ack', { timeout: 60_000 })
  await holdsStill(page, async () => expect(await stood(), 'as it stood').toEqual(one), 4_000)
  // His Reply from it: how it stands is said in that same row. Newer cards stand below, so the card says his sentence too
  // (cardBetween) and grows by that alone. Read in the frame that says it:
  // the next turn's reply folds the card here, as the mock session keeps no row of his between the two.
  // The lighter card's Reply stands in the decision's last option till he sent from it, then under his words.
  const before = await chosen.evaluate((e) => Math.round(e.getBoundingClientRect().height))
  await chosen.getByTestId('chat-thread-card-reply').click()
  await chosen.getByTestId('org-thread-box-follow-input').fill('In the morning, please.')
  const after = await chosen.evaluateHandle((e) => ({ reads: new Promise<{ tall: number; said: Array<string | null> }>((done) => {
    const look = () => {
      if (!e.querySelector('[data-decision-box] [data-testid="chat-thread-card-waits"]')) return requestAnimationFrame(look)
      const sent = e.querySelector('[data-testid="chat-thread-card-sent"]')
      const grew = sent ? sent.getBoundingClientRect().height + (parseFloat(getComputedStyle(sent.parentElement!).rowGap) || 0) : 0
      return done({ tall: Math.round(e.getBoundingClientRect().height - grew), said: [...(sent?.querySelectorAll('[data-testid="org-thread-bubble"]') ?? [])].map((b) => b.textContent?.replace(b.querySelector('.org-request-when')?.textContent ?? '', '').trim() ?? null) })
    }
    look()
  }) }))
  await chosen.getByTestId('org-thread-box-follow-input').press('Enter')
  expect(await after.evaluate((x) => x.reads), 'his sentence on it once, and that aside as tall as before his Reply').toEqual({ tall: LIGHT_RUN ? expect.any(Number) : before, said: ['In the morning, please.'] })
})

test('the same turn says more on the thread he chose on: the card stays as it was at his press, and what is new stands on a card of its own under it', async ({ page }) => {
  test.setTimeout(300_000)
  const more = 'Both mornings look dry, so the soil will hold.'
  const { cards, choices, end } = await heldDecision(page, 'Mornings', 'm', ['', '<walnut-card open="{it}"/>', more, '<walnut-card thread="{it}" state="update" latest="Both look dry"/>'])
  await choices.first().click()
  const card = cardsWithChoice(cards, '1 November')
  await expect(card).toHaveCount(1, { timeout: 20_000 })
  const measured = () => card.evaluate((e) => {
    // Its row was drawn anew between the look for it and the measure: not on the page any more, so no size.
    if (!e.isConnected) return null
    const top = e.getBoundingClientRect().top, box = e.querySelector('[data-decision-box]')!.getBoundingClientRect()
    return { words: e.querySelector('[data-testid="chat-thread-card-words"]')?.textContent, box: [Math.round(box.top - top), Math.round(box.height)] }
  })
  const until = async () => (await measured()) ?? (await measured())
  await holdsStill(page, async () => expect(await until()).toEqual(await until()), 1_000)
  const was = await until()
  end()
  // The turn's end reads what the reply says after its decision as a reply of its own (lib/card-turn-blocks.ts, 2026-12-27), so it
  // has its own card, under the one he chose on, and says nothing of the decision: that one alone asked it.
  const since = cards.filter({ hasText: more }).filter({ visible: true })
  await expect(since).toHaveCount(1, { timeout: 60_000 })
  const asWas = async () => {
    expect(await until(), 'its words and its decision stand where they stood').toEqual(was)
    await expect(card.getByTestId('chat-thread-card-foot-line')).toHaveCount(0)
    expect(await card.getByTestId('chat-thread-card-ack').filter({ visible: true }).count(), 'nothing left to press on it').toBe(0)
    expect(await card.getByTestId('chat-thread-card-words').textContent(), 'the new words are not on it').not.toContain(more)
    const { said, options, under } = await since.evaluate((e, chosen) => ({ said: e.textContent ?? '', options: e.querySelectorAll('[data-testid="org-answer-option"]').length,
      under: e.getBoundingClientRect().top - chosen!.getBoundingClientRect().bottom }), await card.elementHandle())
    expect([said.includes('November'), said.includes('Which day'), options], 'the card under it says nothing of the decision').toEqual([false, false, 0])
    expect(under, 'and stands under it').toBeGreaterThanOrEqual(0)
  }
  await holdsStill(page, asWas, 2_000)
})

for (const [width, height] of [[1568, 995], [390, 844]] as const) test(`he chooses, and the same turn says more on that thread: in Threads the decision's explanation stands once, with his choice, and the new words once, at ${width} px`, async ({ page, request }) => {
  test.skip(LIGHT_RUN, 'the lighter Threads page opens with what he is through with folded: thread-light-folds.spec.ts')
  test.setTimeout(300_000)
  // The Threads views as they are used today: each Request with its messages, the options he did not take kept.
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457)), back = await holdServerFlags(request, walnutHome, Object.fromEntries(TODAY.map((f) => [f, true])))
  try {
    const more = 'Both mornings look dry, so the soil will hold.', explained = 'The soil is ready on both.'
    const { cards, choices, end, id, sessionId, panel } = await heldDecision(page, `Frosts ${width}`, `f${width}`, ['', '<walnut-card open="{it}"/>', more, '<walnut-card thread="{it}" state="update" latest="Both look dry"/>'], undefined, TODAY)
    await choices.first().click()
    await expect(cardsWithChoice(cards, '1 November')).toHaveCount(1, { timeout: 20_000 })
    end()
    await expect(cards.filter({ hasText: more }).filter({ visible: true })).toHaveCount(1, { timeout: 60_000 })
    await expect(cards.last(), 'the turn is stored').toHaveAttribute('data-foot', /.+/, { timeout: 60_000 })
    await expect(cards.filter({ hasText: more }).getByText('Latest reply'), 'the newest card names no later one').toHaveCount(0)
    const once = async (when: string, pane = page.getByTestId('session-threads-pane')) => {
      for (const view of SAID_VIEWS) await expect.poll(() => saidThere(page, pane, id, view, [explained, more], process.env.MY_OUT && `${process.env.MY_OUT}/turns-${width}-${when}-${view}.png`), { timeout: 30_000, message: `${view}, ${when}` }).toEqual({ words: [1, 1], picked: [expect.stringContaining('1 November')], open: [] })
    }
    await pressHeaderTool(page, panel, 'threads')
    await page.setViewportSize({ width, height })
    await once('live')
    await seedColumns(page, [sessionId]); await loadHome(page)
    const pane = page.getByTestId('session-threads-pane'), shown = page.locator(`.session-panel[data-session-id="${sessionId}"]`)
    await expect(async () => { if (!(await pane.isVisible())) await pressHeaderTool(page, shown, 'threads'); await expect(pane).toBeVisible({ timeout: 5_000 }) }).toPass({ timeout: 60_000 })
    await once('anew')
  } finally { await back(request) }
})

for (const width of [1440, 390]) test(`his Reply from a card stands in the chat once and leaves the card as tall as it was, after a reload too, at ${width} px`, async ({ page }) => {
  test.setTimeout(300_000)
  const { cards, open, say } = await gardenChat(page, `Rain ${width}`)
  await say(['<walnut-card open="{thread}"/>', HOSE, '<walnut-card thread="{thread}" state="answered" title="Garden hose" latest="Hose mended"/>'], await open(`r${width}`), 'is the hose mended?')
  const card = cards.first()
  await expect(card).toHaveAttribute('data-foot', 'ack', { timeout: 90_000 })
  if (width < 1440) { await page.setViewportSize({ width, height: 844 }); await expect(card).toBeVisible() }
  const tall = () => heightBesideHis(card)
  await holdsStill(page, async () => expect(await tall()).toBe(await tall()), 1_000)
  const before = await tall()
  await card.getByTestId('chat-thread-card-reply').click()
  const words = 'And the far tap, does it drip?'
  await card.getByTestId('org-thread-box-follow-input').fill(words)
  await page.evaluate((said) => {
    const w = window as unknown as { __said: string[] }
    w.__said = []
    const look = () => {
      const all = [...document.querySelectorAll<HTMLElement>('.session-history .session-msg-user')].filter((e) => e.textContent?.includes(said) && e.getClientRects().length > 0)
      const now = `chat ${all.filter((e) => !e.matches('.org-thread-bubble')).length}, card ${all.filter((e) => e.matches('.org-thread-bubble')).length}`
      if (w.__said.at(-1) !== now) w.__said.push(now)
      requestAnimationFrame(look)
    }
    look()
  }, words)
  await card.getByTestId('org-thread-box-follow-input').press('Enter')
  await expect(card.getByTestId('chat-thread-card-waits').or(card.getByTestId('chat-thread-card-answered'))).toHaveCount(1, { timeout: 30_000 })
  // Its answer drawn, his row has gone from sent to answered; then every frame while the turn's end is read again.
  await expect(page.locator('.session-history .session-msg-assistant').filter({ hasText: `processed your message: ${words}` }).first()).toBeVisible({ timeout: 60_000 })
  await holdsStill(page, async () => expect(await page.evaluate(() => (window as unknown as { __said: string[] }).__said)).toEqual(LIGHT_RUN ? ['chat 0, card 0', 'chat 0, card 1'] : ['chat 0, card 0', 'chat 1, card 0']), 2_000)
  // The lighter card says them itself, and is taller by them alone.
  await expect(card.getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble')).toHaveCount(LIGHT_RUN ? 1 : 0)
  expect(await tall(), 'as tall as before his Reply').toBe(before)
  // Claude Code's record has his line, and the history names the thread it was sent on. Read back, he still said it once.
  await keepsHisLines(page, (await card.getAttribute('data-thread-id'))!, [words])
  await page.reload()
  await wholeAgain(card)
  await expect(card).toHaveAttribute('data-ack-stay-box', '', { timeout: 60_000 })
  const rows = page.locator('.session-history .session-msg-user').filter({ hasText: words }).filter({ visible: true })
  await expect(rows.first()).toBeVisible({ timeout: 30_000 })
  await holdsStill(page, async () => {
    expect([await rows.count(), await card.getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble').count()], 'once in all: in the chat, or on the lighter card').toEqual([1, LIGHT_RUN ? 1 : 0])
    expect(await tall(), 'as tall after a reload').toBe(before)
  }, 2_000)
})

// 2026-12-24: the card went on saying "Chose ..." as if it had arrived, then after his Discard with nothing to press, and the agent went on waiting for an answer he had thrown away.
test('a choice that did not reach the agent, thrown away: the card asks him again where it stands, and takes another choice', async ({ page }) => {
  test.setTimeout(300_000)
  const { fixtureRoot } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  const folder = `take-back-${STAMP}`, cwd = `${fixtureRoot}/projects/${folder}`
  fs.mkdirSync(cwd, { recursive: true })
  const { cards, card, choices, end, id, taskId, sessionId, panel } = await heldDecision(page, 'Thrown', 't', [], folder)
  end()
  const run = async () => (await api<{ session?: { process_status?: string } }>('GET', `/api/sessions/${sessionId}`)).session?.process_status ?? ''
  await expect(choices).toHaveCount(2)
  const stands = async () => (await stateOf(taskId)).find(([t]) => t === id)?.[1]
  await expect.poll(stands, { timeout: 60_000 }).toBe('needs')
  // The agent's process has ended, as after every turn here, and its folder goes: his choice is kept, and cannot be delivered.
  await expect.poll(run, { timeout: 60_000 }).toBe('stopped')
  fs.rmSync(cwd, { recursive: true, force: true })
  // Its row is drawn anew as the turn is saved.
  // By the wheel, as he does: a chat scrolled by script counts as still following its end.
  await panel.locator('.session-history').hover()
  // Measured once the chat stands still: the saved turn's last scroll to its end comes a moment after its row, and a
  // choice out of sight is scrolled to by the click itself (either moved the card before his press, never after it).
  await expect(async () => {
    const y = async () => (await choices.first().boundingBox({ timeout: 2_000 }))!.y
    const from = await y()
    if (from < 200 || from > 560) {
      await page.mouse.wheel(0, from - 300)
      await expect.poll(y, 'the chat follows his wheel').not.toBe(from)
    }
    const at = await y()
    await holdsStill(page, async () => { expect(Math.abs(await y() - at), 'at rest').toBeLessThanOrEqual(1) }, 700)
    expect(at).toBeGreaterThanOrEqual(200)
    expect(at).toBeLessThanOrEqual(560)
  }).toPass({ timeout: 30_000 })
  const place = async () => (await card.boundingBox())!
  const { height: tall, y: top } = await place()
  await choices.first().click()
  const discard = card.getByTestId('lost-choice-discard')
  await expect(discard, 'the card says so itself, with its key').toBeVisible({ timeout: 90_000 })
  await expect(card).toContainText('Not delivered')
  await expect(card).not.toContainText('Chose')
  // The notice that comes over the chat, and the row that goes with his message, move nothing he reads.
  await expect(panel.getByText("This session's folder is gone")).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => Math.round(Math.abs((await place()).y - top)), { message: 'where it stood at his press', timeout: 10_000 }).toBeLessThanOrEqual(1)
  await discard.click()
  await asksHim(card, true)
  await holdsStill(page, async () => expect(Math.abs((await place()).y - top), 'where it stood').toBeLessThanOrEqual(1), 1_500)
  await asksHim(card, true)
  await expect(choices).toHaveText([/1 November/, /15 November/])
  for (const i of [0, 1]) await expect(choices.nth(i)).toBeEnabled()
  expect(await stands()).toBe('needs')
  expect(Math.abs((await card.boundingBox())!.height - tall), 'as tall as before his press').toBeLessThanOrEqual(1)
  // One more that cannot be delivered, and a reload: the card still says so, with its key, and asks again after it.
  await choices.nth(1).click()
  await expect(discard).toBeVisible({ timeout: 90_000 })
  await page.reload()
  // The turns before it are folded away then: his card is the one that asks this, no longer the second one.
  const again = cards.filter({ hasText: /Which day do we plant the \S+ bulbs\?/ }), options = again.getByTestId('org-answer-option').filter({ visible: true })
  await expect(again.getByTestId('lost-choice-discard'), 'after a reload too').toBeVisible({ timeout: 60_000 })
  await expect(again).toContainText('Not delivered')
  await expect(again).not.toContainText('Chose')
  await again.getByTestId('lost-choice-discard').click()
  await asksHim(again, true)
  await expect(options).toHaveCount(2)
  // His next choice is taken as the first one was.
  fs.mkdirSync(cwd, { recursive: true })
  await options.nth(1).click()
  await choseOn(again, '15 November')
})

// 2026-12-24, QA: with the Threads pane closed, a press on a card's title changed only the name in the row above the chat.
test('a press on a card\'s title opens that thread\'s card under the row above the chat, again after it was closed', async ({ page }) => {
  const { card, end, panel } = await heldDecision(page, 'Titled', 'w')
  end()
  const float = page.getByTestId('top-thread-float')
  await expect(panel.getByTestId('top-thread-row')).toBeVisible({ timeout: 60_000 })
  await expect(float).toHaveCount(0)
  await card.getByTestId('chat-thread-card-title').click()
  await expect(float).toBeVisible()
  await expect(float).toContainText('Tulip bulbs')
  await expect(float).toContainText(/Which day do we plant the \S+ bulbs\?/)
  // Pressed again after it was closed, it opens again.
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  await card.getByTestId('chat-thread-card-title').click()
  await expect(float).toBeVisible()
})
