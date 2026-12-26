/** What the specs of the Time view share (thread-time-view.spec.ts, thread-time-answers.spec.ts): the switches they run on, and its items. */
import { expect, type Locator, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL } from './thread-leave-stay-helpers'
import { FLAGS as LOOK_FLAGS, scroller, setScroll } from './thread-look-helpers'

/** With what a card of today is drawn by, beside the helper's own list: every message's keys at its foot, each card its Acknowledge. */
export const TIME_FLAGS = [...LOOK_FLAGS, 'threads_keys_below', 'threads_ack_every_card', 'threads_holding_ack', 'ask_threads', 'threads_card_reasons', 'threads_reply_said', 'threads_explicit_open', 'threads_followup_joins', 'threads_apart_own_card', 'threads_requests', 'threads_leave_at_once']
/** The server's switches as they are for someone with every experiment on: each reply is kept under the question it answers, and each thread's status is served. */
export const TIME_SERVER_ON = Object.fromEntries(['threads_ack_stays', 'threads_conversation_status', 'threads_requests', 'threads_reply_said', 'threads_kept_by_walnut', 'threads_card_stream', 'threads_one_matter', 'threads_box_input', 'threads_holding_ack', 'threads_followup_joins', 'threads_explicit_open', 'threads_line_words_current', 'threads_ask_is_needs', 'threads_done_has_result', 'threads_apart_own_card', 'threads_ack_every_card', 'ack_means_known'].map((id) => [id, true]))

/** A part of the lead's Threads pane, by its test id. */
export const at = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="${id}"]`)
/** The items of By conversation. */
export const items = (page: Page) => at(page, 'thread-time-item')
/** The one line at the end of Time that holds what is not for him ("12 WIP and Done"), either way of Time. */
export const restLine = (page: Page, root = RAIL) => page.locator(`${root} [data-testid="thread-time-rest"]`).or(page.locator(`${root} [data-testid="org-threads-hidden"]`))
/** He opens that line, where the list ends: more of the list is drawn as its end comes near. `root`: the place that holds the list, and `list`, its scroller, where it is not the lead's pane. */
export async function openRest(page: Page, { root = RAIL, list = scroller(page) }: { root?: string; list?: Locator } = {}): Promise<void> {
  const line = restLine(page, root)
  await expect(async () => { await setScroll(page, 1e6, list); await expect(line).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 40_000 })
  if (await line.getAttribute('aria-expanded') !== 'true') await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await framesDrawn(page, 6)
}
