/**
 * Threads on is one set (2026-12-19: Settings lists Threads as one switch). Each part of Threads
 * (needsThreads) with no choice saved reads THREADS_PART_VALUES while Threads are on by a person's
 * choice; "Every experiment on" and `ownSwitchOnly` no longer decide a part. Held here:
 *   - every part has its value, and the map names nothing else (a new experiment of Threads picks one);
 *   - the set equals what a config that ran every experiment read on 2026-12-19, so turning Settings
 *     into one switch moved nothing for it (the fixture below is that config's saved choices, by id);
 *   - a saved choice still wins, Threads off still turns every part off, the phone's flags follow;
 *   - a test run's own Threads (THREADS_BY_RUN) keep the rule from before, so the suites do not move.
 */
import { describe, expect, it } from 'vitest'
import {
  EXPERIMENTAL_FEATURES, THREADS_BY_RUN, THREADS_PART_VALUES, effectiveExperimentalFlags, experimentalEnabled, needsThreads,
  type ExperimentalFeatureId, type ExperimentalFlags,
} from '../../src/core/experimental.js'

const PARTS = EXPERIMENTAL_FEATURES.filter((f) => needsThreads(f.id))
const ownOnly = (f: (typeof EXPERIMENTAL_FEATURES)[number]) => 'ownSwitchOnly' in f && f.ownSwitchOnly === true

/** The rule a part read by before the one set: its saved choice, else Every experiment on unless it keeps its own switch, else its default. */
function ruleBefore(flags: ExperimentalFlags, f: (typeof EXPERIMENTAL_FEATURES)[number]): boolean {
  if (typeof flags[f.id] === 'boolean') return flags[f.id]
  return (flags.every_experiment === true && !ownOnly(f)) || f.default
}

/** Saved choices of a config that ran every experiment (ids and booleans only; a few retired and unknown keys as such a file keeps them). */
const RAN_EVERYTHING: ExperimentalFlags = {
  every_experiment: true, threads_audit: true, threads_auto_merge: true, inbox_needs_threads: true,
  task_threads: true, threads_modes: true, threads_sqlite: true, threads_pop_up: true, top_thread: true,
  reply_thread_line: true, letters_as_threads: true, threads_one_card: true, ask_threads: true,
  threads_explicit_open: true, threads_reply_tag: true, threads_hand_quoted: true, threads_benchmark: true,
  threads_one_matter: true, threads_card_whole: true, threads_card_full: true, threads_ask_is_needs: true,
  threads_reply_is_card: true, threads_card_stream: true, threads_card_check: true, threads_join_later: true,
  threads_decision_one_card: true, threads_line_words_current: true, threads_close_settled: true,
  threads_done_group: true, threads_layers: true, threads_cards_tree: true, threads_followup_joins: true,
  threads_matter_home: true, threads_branch_keeps_parent: true, threads_settle_seen_own: true,
  threads_apart_own_card: true, threads_layers_auto: true, threads_done_has_result: true,
  threads_close_motion: true, threads_ack_stays: true, threads_compact: true, threads_compact_ask: true,
  threads_organize: true, threads_work_ended_tell: true, ack_means_known: true, brief_off: true,
  threads_fold_by_state: true, threads_feed_stable: true, threads_card_boxes: true, threads_box_input: true,
  threads_holding_ack: true, threads_ack_every_card: true, threads_reply_said: true,
  threads_request_view: false, threads_sweep: true,
}

const read = (flags: ExperimentalFlags) => Object.fromEntries(PARTS.map((f) => [f.id, experimentalEnabled(flags, f.id)]))

describe('Threads on is one set of parts', () => {
  it('every part of Threads has its value, and the map names nothing else', () => {
    expect(PARTS.length).toBeGreaterThan(20)
    expect(Object.keys(THREADS_PART_VALUES).sort()).toEqual(PARTS.map((f) => f.id).sort())
    for (const v of Object.values(THREADS_PART_VALUES)) expect(typeof v).toBe('boolean')
  })

  it('a config that ran every experiment reads each part as it did before the one set, its parts that keep their own switch included', () => {
    expect(PARTS.some((f) => ownOnly(f) && RAN_EVERYTHING[f.id] === undefined), 'the fixture leaves out a part that keeps its own switch').toBe(true)
    const before = Object.fromEntries(PARTS.map((f) => [f.id, ruleBefore(RAN_EVERYTHING, f)]))
    expect(read(RAN_EVERYTHING)).toEqual(before)
    // With nothing saved but Every experiment on, the set is that same reading.
    expect(read({ every_experiment: true })).toEqual(before)
    expect(read({ every_experiment: true })).toEqual(THREADS_PART_VALUES)
  })

  it('Threads chosen alone read the same set: Every experiment on and ownSwitchOnly no longer decide a part', () => {
    expect(read({ threads: true })).toEqual(THREADS_PART_VALUES)
    // An experiment of Threads saved on by hand turns Threads on, and the rest come as the set.
    const byPart = read({ task_threads: true })
    expect(byPart).toEqual({ ...THREADS_PART_VALUES, task_threads: true })
  })

  it('a saved choice wins either way, a part that keeps its own switch included', () => {
    const own = PARTS.find((f) => ownOnly(f) && THREADS_PART_VALUES[f.id] === true)!
    const offInSet = PARTS.find((f) => THREADS_PART_VALUES[f.id] === false)!
    expect(experimentalEnabled({ threads: true, [own.id]: false }, own.id)).toBe(false)
    expect(experimentalEnabled({ threads: true, [offInSet.id]: true }, offInSet.id)).toBe(true)
    expect(experimentalEnabled({ every_experiment: true, [own.id]: false }, own.id)).toBe(false)
  })

  it('Threads off: every part off, whatever is saved', () => {
    for (const f of PARTS) {
      expect(experimentalEnabled({ threads: false, every_experiment: true, [f.id]: true }, f.id), f.id).toBe(false)
      expect(experimentalEnabled({}, f.id), f.id).toBe(false)
    }
  })

  it('the flags every client reads (the phone) follow the set', () => {
    const out = effectiveExperimentalFlags({ threads: true })
    for (const f of PARTS) expect(out[f.id], f.id).toBe(THREADS_PART_VALUES[f.id as ExperimentalFeatureId])
  })

  it('Threads on by a test run alone (THREADS_BY_RUN) keep the rule from before for their parts', () => {
    const run = { threads: true, [THREADS_BY_RUN]: true }
    expect(read(run)).toEqual(Object.fromEntries(PARTS.map((f) => [f.id, ruleBefore(run, f)])))
    const runEvery = { ...run, every_experiment: true }
    expect(read(runEvery)).toEqual(Object.fromEntries(PARTS.map((f) => [f.id, ruleBefore(runEvery, f)])))
    // The parts that keep their own switch stay off there, as before.
    const own = PARTS.find(ownOnly)!
    expect(experimentalEnabled(runEvery, own.id)).toBe(false)
  })
})
