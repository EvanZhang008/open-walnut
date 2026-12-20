/**
 * Threads as a whole are an experiment, off by default (experimental.ts `threads`; 2026-12-16, the
 * user: "the thread thing should be disable for public customer, I think it is not ready will creat
 * so much confusing for people"). The rule, apart from any server:
 *  - a config that never chose reads off; one that already chose Threads (Every experiment on, or
 *    any Threads experiment turned on by hand) reads on; the user's own choice of `threads` wins;
 *  - every other experiment of Threads reads off while Threads are off, whatever its own switch
 *    says, and a new one joins that rule the day it is registered (the class guard below);
 *  - off, nobody keeps Threads: Main and every lead read as one whose Threads he turned off.
 */
import { describe, it, expect, afterEach } from 'vitest'
import {
  EXPERIMENTAL_FEATURES, EVERY_EXPERIMENT, GRADUATED_THREADS_EXPERIMENTS, RETIRED_THREADS_EXPERIMENTS, THREADS_EXPERIMENT, effectiveExperimentalFlags, experimentalEnabled,
  needsThreads, THREADS_BY_RUN, threadsExperimentOn, type ExperimentalFeatureId,
} from '../../../src/core/experimental.js'
import {
  hearsAway, holdsAskThreads, keepsThreads, leaderThreadsOff, setThreadsOn, threadsLeader, threadsOnNow, threadsOnlyFor, threadsSwitchable,
} from '../../../src/core/org/keeps-threads.js'
import { withoutRunMark, withRunExperiments } from '../../../src/core/config-manager.js'

const FAMILY = EXPERIMENTAL_FEATURES.map((f) => f.id).filter(needsThreads)

describe('the experiment threads', () => {
  it('is registered, off by default', () => {
    const feature = EXPERIMENTAL_FEATURES.find((f) => f.id === THREADS_EXPERIMENT)
    expect(feature?.default).toBe(false)
    expect(needsThreads(THREADS_EXPERIMENT)).toBe(false)
  })

  it('a config that never chose reads off', () => {
    expect(threadsExperimentOn(undefined)).toBe(false)
    expect(threadsExperimentOn({})).toBe(false)
    expect(experimentalEnabled({}, 'threads')).toBe(false)
    // A switch of something else says nothing about Threads.
    expect(experimentalEnabled({ change_status: true }, 'threads')).toBe(false)
    // A Threads experiment someone turned off by hand is no choice of Threads either.
    expect(experimentalEnabled({ task_threads: false }, 'threads')).toBe(false)
  })

  it('a config that already chose Threads reads on: Every experiment on, or any Threads experiment by hand', () => {
    expect(experimentalEnabled({ [EVERY_EXPERIMENT]: true }, 'threads')).toBe(true)
    for (const id of FAMILY) expect(experimentalEnabled({ [id]: true }, 'threads'), id).toBe(true)
  })

  it('a config whose only Threads experiment turned on is a graduated one still chose Threads', () => {
    expect(GRADUATED_THREADS_EXPERIMENTS).toHaveLength(11)
    for (const id of GRADUATED_THREADS_EXPERIMENTS) {
      expect(EXPERIMENTAL_FEATURES.some((f) => f.id === id), `${id} is graduated, not registered`).toBe(false)
      expect(RETIRED_THREADS_EXPERIMENTS, `${id} is graduated, not retired`).not.toContain(id)
      expect(needsThreads(id), id).toBe(true)
      expect(threadsExperimentOn({ [id]: true }), id).toBe(true)
      expect(experimentalEnabled({ [id]: true }, 'threads'), id).toBe(true)
      // Turned off, or with his own choice of threads, it says nothing.
      expect(threadsExperimentOn({ [id]: false }), id).toBe(false)
      expect(threadsExperimentOn({ [id]: true, threads: false }), id).toBe(false)
    }
  })

  it('an older client reads a graduated id on with Threads and a retired id off, whatever was saved', () => {
    const graduated = GRADUATED_THREADS_EXPERIMENTS[0]!
    const retired = RETIRED_THREADS_EXPERIMENTS[0]!
    // Threads on by Every experiment on (as his config), the old choices saved the other way round.
    const on = effectiveExperimentalFlags({ [EVERY_EXPERIMENT]: true, [graduated]: false, [retired]: true })
    expect(on[graduated]).toBe(true)
    expect(on[retired]).toBe(false)
    for (const id of GRADUATED_THREADS_EXPERIMENTS) expect(effectiveExperimentalFlags({ threads: true, [id]: false })[id], id).toBe(true)
    for (const id of RETIRED_THREADS_EXPERIMENTS) expect(effectiveExperimentalFlags({ threads: true, [id]: true })[id], id).toBe(false)
    // A graduated part is on with Threads, as it read while it was a part in the set: off with Threads off.
    for (const id of GRADUATED_THREADS_EXPERIMENTS) {
      expect(effectiveExperimentalFlags({ threads: false, [id]: true })[id], id).toBe(false)
      expect(effectiveExperimentalFlags({})[id], id).toBe(false)
    }
  })

  it('a config whose only Threads experiment turned on is a retired one still chose Threads', () => {
    expect(RETIRED_THREADS_EXPERIMENTS).toHaveLength(14)
    for (const id of RETIRED_THREADS_EXPERIMENTS) {
      expect(EXPERIMENTAL_FEATURES.some((f) => f.id === id), `${id} is retired, not registered`).toBe(false)
      expect(threadsExperimentOn({ [id]: true }), id).toBe(true)
      expect(experimentalEnabled({ [id]: true }, 'threads'), id).toBe(true)
      // Turned off, or with his own choice of threads, it says nothing.
      expect(threadsExperimentOn({ [id]: false }), id).toBe(false)
      expect(threadsExperimentOn({ [id]: true, threads: false }), id).toBe(false)
    }
  })

  it('the user\'s own choice wins either way', () => {
    expect(experimentalEnabled({ threads: true }, 'threads')).toBe(true)
    expect(experimentalEnabled({ threads: false, [EVERY_EXPERIMENT]: true }, 'threads')).toBe(false)
    expect(experimentalEnabled({ threads: false, task_threads: true }, 'threads')).toBe(false)
  })

  it('every experiment of Threads reads off while Threads are off, whatever its own switch says', () => {
    for (const id of FAMILY) {
      const own = { threads: false, [id]: true, [EVERY_EXPERIMENT]: true }
      expect(experimentalEnabled(own, id as ExperimentalFeatureId), id).toBe(false)
      expect(effectiveExperimentalFlags(own)[id], id).toBe(false)
      expect(experimentalEnabled({ threads: true, [id]: true }, id as ExperimentalFeatureId), id).toBe(true)
    }
    // Unset everywhere: off, each of them.
    const none = effectiveExperimentalFlags({})
    for (const id of [THREADS_EXPERIMENT, ...FAMILY]) expect(none[id], id).toBe(false)
  })

  it('an experiment that is none of Threads is untouched by the switch', () => {
    expect(experimentalEnabled({ change_status: true }, 'change_status')).toBe(true)
    expect(experimentalEnabled({ threads: false, change_status: true }, 'change_status')).toBe(true)
    expect(experimentalEnabled({ threads: false, [EVERY_EXPERIMENT]: true }, 'change_status')).toBe(true)
  })

  // The class guard: an experiment whose name, summary or description speaks of threads is one of
  // Threads, so it must read off with them. One that is about something else and only mentions
  // them (its work goes on with Threads off) must say so here, with what it is about.
  const ONLY_MENTIONS: Record<string, string> = {
    chat_glass_edges: 'how a chat\'s edges look; the threads line is one of the things above a chat',
    chat_reader_anchor: 'keeps the reading place in a chat; a thread card is one thing that changes height',
    chat_hidden_parts: 'shows what a chat hides; thread lines are one kind of hidden line',
    reply_language_gate: 'the language of what an agent sends; a thread is one of the places',
    mcp_tools_by_role: 'which tools a session lists; the thread ops are one group (off with Threads: ToolListing.threads)',
    asks_same_by_meaning: 'one decision asked once; a card on a thread is one of the ways to ask',
    asks_once_across_org: 'a decision he answered is not asked again; a card on a thread is one of the ways to ask',
    sessions_attach_read_on: 'reads on what a session wrote while Walnut was down; card lines are part of it',
    hidden_page_rests: 'what a hidden page stops reading; a node\'s threads are one of its reads',
    task_list_cards_hidden: 'what a task list draws under a row; a thread\'s card is one of the cards it hides, the others are no thread\'s',
  }
  it('every experiment that speaks of Threads needs them, or says here why not (a new one fails until it does)', () => {
    const speaks = (f: { name: string; summary?: string; description: string }) => /\bthreads?\b/i.test(`${f.name} ${f.summary ?? ''} ${f.description}`)
    const loose = EXPERIMENTAL_FEATURES
      .filter((f) => f.id !== THREADS_EXPERIMENT && speaks(f) && !needsThreads(f.id) && !(f.id in ONLY_MENTIONS))
      .map((f) => f.id)
    expect(loose).toEqual([])
    // The list holds no stale entry: each is registered, speaks of threads, and is none of Threads.
    for (const id of Object.keys(ONLY_MENTIONS)) {
      const feature = EXPERIMENTAL_FEATURES.find((f) => f.id === id)
      expect(feature && speaks(feature), id).toBe(true)
      expect(needsThreads(id), id).toBe(false)
    }
    // Two of Threads whose id does not say so: with the Brief off he reads the Threads, and an acknowledged card is a thread's.
    for (const id of ['brief_off', 'ack_means_known']) {
      expect(needsThreads(id), id).toBe(true)
      expect(experimentalEnabled({ [id]: true }, 'threads'), id).toBe(true)
    }
  })
})

describe('nobody keeps Threads while they are off', () => {
  afterEach(() => setThreadsOn(true))

  it('before the first reading of the config they read on, as every Walnut before the switch', () => {
    expect(threadsOnNow()).toBe(true)
    expect(keepsThreads({ org_role: 'main' })).toBe(true)
  })

  it('off: Main, a lead, a task he turned them on for, and every task under task_threads keep none', () => {
    setThreadsOn(false)
    expect(keepsThreads({ org_role: 'main' })).toBe(false)
    expect(keepsThreads({ org_role: 'lead' })).toBe(false)
    expect(keepsThreads({ threads_on: true })).toBe(false)
    expect(keepsThreads({}, true)).toBe(false)
    expect(keepsThreads({ org_role: 'lead', threads_on: true }, true, true)).toBe(false)
    expect(threadsOnlyFor({ threads_on: true, threads_only: true }, true)).toBe(false)
    expect(holdsAskThreads({ threads_on: true }, false)).toBe(false)
  })

  it('off: Main and a lead read as leaders whose Threads he turned off; their away flow and their switch stay', () => {
    setThreadsOn(false)
    for (const org_role of ['main', 'lead']) {
      expect(threadsLeader({ org_role })).toBe(true)
      expect(leaderThreadsOff({ org_role })).toBe(true)
      expect(hearsAway({ org_role })).toBe(true)
      // A row still carries what he chose for it, so turning Threads on finds it as he left it.
      expect(threadsSwitchable({ org_role, threads_on: false })).toBe(true)
    }
    expect(threadsLeader({ org_role: 'router' })).toBe(false)
    expect(threadsLeader({})).toBe(false)
    expect(hearsAway({ threads_on: true })).toBe(false)
    expect(threadsSwitchable({ threads_on: true })).toBe(true)
    expect(threadsSwitchable({ org_role: 'router' })).toBe(false)
  })

  it('on again: everyone keeps what they kept', () => {
    setThreadsOn(false)
    setThreadsOn(true)
    expect(keepsThreads({ org_role: 'main' })).toBe(true)
    expect(keepsThreads({ threads_on: true })).toBe(true)
    expect(leaderThreadsOff({ org_role: 'lead' })).toBe(false)
  })
})

describe('WALNUT_EXPERIMENTS_ON (the test runs)', () => {
  const was = process.env.WALNUT_EXPERIMENTS_ON
  afterEach(() => { if (was === undefined) delete process.env.WALNUT_EXPERIMENTS_ON; else process.env.WALNUT_EXPERIMENTS_ON = was })

  it('unset, a config is read as it is', () => {
    delete process.env.WALNUT_EXPERIMENTS_ON
    const flags = { change_status: true }
    expect(withRunExperiments(flags)).toBe(flags)
    expect(withRunExperiments(undefined)).toBeUndefined()
  })

  it('set, the named experiments read on where the config never chose; its own choice wins', () => {
    process.env.WALNUT_EXPERIMENTS_ON = 'threads, change_status'
    // Threads on by the run alone carry its mark, so their parts keep the rule from before (THREADS_BY_RUN).
    expect(withRunExperiments(undefined)).toEqual({ threads: true, change_status: true, [THREADS_BY_RUN]: true })
    expect(withRunExperiments({ threads: false })).toEqual({ threads: false, change_status: true })
    expect(withRunExperiments({ threads: true })).toEqual({ threads: true, change_status: true })
    const chosen = { threads: false, change_status: false }
    expect(withRunExperiments(chosen)).toBe(chosen)
  })

  it('a write never stores the mark, nor the Threads the mark says the run supplied; a choice made with no mark is kept', () => {
    // A Settings page sends back the whole map it read.
    expect(withoutRunMark({ threads: true, [THREADS_BY_RUN]: true, change_status: true })).toEqual({ change_status: true })
    // His own Threads off, written while the run's were on: kept, the mark dropped.
    expect(withoutRunMark({ threads: false, [THREADS_BY_RUN]: true })).toEqual({ threads: false })
    const own = { threads: true, change_status: true }
    expect(withoutRunMark(own)).toBe(own)
    expect(withoutRunMark(undefined)).toBeUndefined()
  })
})
