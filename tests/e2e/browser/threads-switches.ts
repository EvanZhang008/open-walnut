/**
 * The Threads switches the walks of the Threads page run with: every experiment whose id names threads, less those off.
 *
 * An experiment with its own switch (`ownSwitchOnly`) draws another page or card while it is tried, so a new one is off here
 * until it is named in OWN_ON; its own specs turn it on. Until 2026-12-28 each walk turned on whatever the registry held, and
 * the lighter card (threads_light_card) took the keys 35 of them press.
 */
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental'

const KEPT_OFF = ['inbox_needs_threads', 'threads_auto_merge', 'threads_request_view']
const OWN_ON = [
  'threads_ack_stays', 'threads_apart_own_card', 'threads_benchmark', 'threads_box_input', 'threads_branch_keeps_parent',
  'threads_card_boxes', 'threads_card_stream', 'threads_cards_tree', 'threads_close_motion', 'threads_compact', 'threads_feed_stable',
  'threads_fold_by_state', 'threads_followup_joins', 'threads_hand_quoted', 'threads_holding_ack', 'threads_keys_below',
  'threads_layers', 'threads_line_words_current', 'threads_organize', 'threads_request_response', 'threads_sweep', 'threads_time_view',
]
const named = EXPERIMENTAL_FEATURES.filter((f) => f.id.includes('thread'))
const off = (f: (typeof named)[number]) => KEPT_OFF.includes(f.id) || ((f as { ownSwitchOnly?: boolean }).ownSwitchOnly === true && !OWN_ON.includes(f.id))

export const THREAD_OFF: string[] = named.filter(off).map((f) => f.id)
export const THREAD_FLAGS: string[] = named.filter((f) => !off(f)).map((f) => f.id)
