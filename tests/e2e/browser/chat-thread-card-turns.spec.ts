/**
 * The cards of one thread over several turns of a live session, as they stand while the page stays open
 * (2026-12-23, a check on made-up data): a card with a newer one below keeps its own line and says no state
 * of now, and the same words said twice are on the thread for both cards.
 * A real mock session writes every reply, so rows go from streaming to saved as in use.
 */
import fs from 'node:fs'
import { expect, test } from '@playwright/test'
import { gates as gatesOf, helperWithThreads, sayDirective } from './card-stream-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdsStill } from './holds-still-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
/** Threads as they are used today: the page's and the server's. */
const FLAGS = ['task_threads', 'threads_sqlite', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'threads_one_card', 'threads_reply_tag', 'threads_done_has_result', 'threads_one_matter', 'threads_card_whole', 'threads_close_settled', 'threads_done_group', 'threads_modes', 'ask_threads', 'threads_card_check', 'threads_join_later', 'threads_decision_one_card', 'threads_line_words_current', 'threads_card_full', 'threads_layers', 'threads_close_motion', 'threads_reply_is_card', 'threads_hand_quoted', 'threads_fold_by_state', 'threads_card_stream', 'threads_card_boxes', 'threads_ask_is_needs', 'threads_ack_stays', 'threads_box_input', 'threads_feed_stable', 'threads_holding_ack', 'threads_reply_said', 'threads_followup_joins', 'threads_apart_own_card', 'threads_branch_keeps_parent', 'threads_settle_seen_own', 'threads_ack_every_card', 'threads_compact', 'threads_organize', 'threads_compact_ask', 'threads_explicit_open', 'threads_sweep', 'threads_cards_tree', 'threads_keys_below', 'thread_id_links', 'threads_ref_cards', 'threads', 'reply_turn_threads', 'threads_kept_by_walnut', 'threads_answer_before_ask', 'threads_working_by_task', 'threads_leave_at_once', 'threads_ack_clear', 'threads_choice_reads_box', 'threads_requests', 'threads_node_closes_finished', 'threads_complete_task_closes', 'threads_request_readable', 'threads_one_matter_open', 'threads_search', 'threads_conversation_status', 'threads_chat_cards', 'threads_agent_files', 'threads_chat_first']
const HOSE = 'The hose is mended and both taps run clear.'
const BED = 'The first bed is watered; the soil is damp a hand deep.'
const REST = 'The second bed takes ten minutes more.'
const made: string[] = []
const gates = gatesOf(STAMP)
let release: RestoreServerFlags | null = null
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
})
test.afterAll(async ({ request }) => { if (release) await release(request); for (const id of made) await removeTask(request, id).catch(() => {}) })

test('a card with a newer one below keeps its own words, and the same words twice are both on the thread', async ({ page }) => {
  test.setTimeout(300_000)
  await pinPageFlags(page, FLAGS)
  await page.setViewportSize({ width: 1440, height: 900 })
  const { panel, pane } = await helperWithThreads(page, made, `Hose ${STAMP}`)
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
  await holdsStill(page, async () => expect((await read()).slice(0, 2).map((c) => [c.state, c.line]), 'the older ones say their own line, and no state of now').toEqual([['', 'Hose mended'], ['', 'Hose mended']]), 3_000)
})
