/** What the specs of the Time view share (thread-time-view.spec.ts, thread-time-answers.spec.ts): the switches they run on, and its items. */
import type { Page } from '@playwright/test'
import { RAIL } from './thread-leave-stay-helpers'
import { FLAGS as LOOK_FLAGS } from './thread-look-helpers'

/** With what a card of today is drawn by, beside the helper's own list: every message's keys at its foot, each card its Acknowledge. */
export const TIME_FLAGS = [...LOOK_FLAGS, 'threads_keys_below', 'threads_ack_every_card', 'threads_holding_ack', 'ask_threads', 'threads_card_reasons', 'threads_reply_said', 'threads_compact_ask', 'threads_explicit_open', 'threads_followup_joins', 'threads_apart_own_card', 'threads_requests', 'threads_leave_at_once']
/** The server's switches as they are for someone with every experiment on: each reply is kept under the question it answers, and each thread's status is served. */
export const TIME_SERVER_ON = Object.fromEntries(['threads_ack_stays', 'threads_conversation_status', 'threads_requests', 'threads_reply_said', 'threads_kept_by_walnut', 'threads_card_stream', 'threads_one_matter', 'threads_box_input', 'threads_holding_ack', 'threads_followup_joins', 'threads_explicit_open', 'threads_join_later', 'threads_line_words_current', 'threads_ask_is_needs', 'threads_done_has_result', 'threads_apart_own_card', 'threads_ack_every_card', 'ack_means_known'].map((id) => [id, true]))

/** A part of the lead's Threads pane, by its test id. */
export const at = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="${id}"]`)
/** The items of By conversation. */
export const items = (page: Page) => at(page, 'thread-time-item')
