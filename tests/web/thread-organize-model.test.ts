/**
 * Organize on the Threads page, the pure words (experiment threads_organize;
 * web/src/components/org/thread-organize-model.ts), each as a table:
 *
 *   - what a row of the menu says a run would touch, at 0, 1 and many, and "Nothing to do";
 *   - a stale pile no agent takes counts as nothing and says "agent not running"; Compact switched
 *     off says so with the name Settings gives its switch; every row at nothing switches "Run all" off;
 *   - a preview the server's deadline cut short (`partial`): a 0 of an action it did not finish says
 *     "Could not count in time" and can be pressed, the confirm never says "nothing" or "no request"
 *     for it, and a run of all keeps all four steps;
 *   - what each finished step did, in the real numbers, and each "nothing" case as a quiet one; a
 *     send whose cards another run asked within the hour sent nothing, and a request whose delivery
 *     is not confirmed is said as that;
 *   - who the request could not reach or was not delivered to, by name; what a close left for the
 *     next run;
 *   - what "Undo all" takes back NOW and what it cannot (the request, the proposals, the merges he
 *     applied, an Outdated mark), said before the press;
 *   - the confirm: the counts are "about", the request goes out only at the last step and cannot be
 *     taken back; with no agent to ask no request is promised and the run leaves that step out;
 *   - a close that is no longer Organize's, an emptied prompt, the merges' words;
 *   - whose prompt is in force, a merge proposal's line, and the small counted keys.
 *
 * The menu, the confirm and the result panel read these and nothing else, so a wording that
 * moves here moves everywhere. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrganizeActionId, OrganizeActionRow, OrganizePreview, OrganizeResults } from '../../web/src/api/org-organize'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'
import {
  APPLY_ALL_FROM, ASKED_BEFORE_WORDS, CLOSED_SHOWN, COMPACT_OFF_LINE, COMPACT_OFF_WORDS, COMPACT_SWITCH_NAME, NOTHING_WORDS, NO_AGENT_WORDS, PARTIAL_NOTE, SENT_ONCE_WORDS, UNCOUNTED_WORDS, UNREACHED_NOTE, UNREACHED_SHOWN, applyAllWords, closeDone, closeSinceWords, compactDone,
  confirmSendWords, confirmStaleWords, confirmSteps, countOf, eachChangeWords, emptyPromptWords, mayRequest, menuRows, mergeDone, mergesHeadWords, mergesRowWords, nothingAtAll, nothingWords, notDeliveredWords,
  previewCount, previewWords, promptOwnerWords, proposalWords, requestNotAskedWords, requestOf, requestToWords, requestWords, runAllSteps, runAllWords, showAllWords, staleDone, stepDone, uncounted, undoAllNote,
} from '../../web/src/components/org/thread-organize-model'

const AT = '2026-12-14T09:00:00.000Z'

/** The four actions as the menu reads them, in the order a run of all takes them. */
const action = (id: OrganizeActionId, name: string, line: string): OrganizeActionRow => ({ id, name, line, undo: id === 'stale' ? 'none' : 'each', never: ['Marks nothing as seen.'], prompt: `Prompt of ${id}.`, default: `Prompt of ${id}.`, overridden: false })
const ACTIONS: OrganizeActionRow[] = [
  action('compact', 'Compact replies', 'Turn several replies under one question into one card.'),
  action('close', 'Close seen threads', 'Close threads whose every reply was seen.'),
  action('merge', 'Merge one subject', 'Propose one card for two threads on one subject.'),
  action('stale', 'Refresh stale cards', 'Ask each agent to bring its old cards up to date.'),
]

const preview = (over: Partial<OrganizePreview> = {}): OrganizePreview => ({ compact: { threads: 0, replies: 0 }, close: { threads: 0 }, merge: { pairs: 0 }, stale: { agents: 0, cards: 0 }, ...over })
const MANY = preview({ compact: { threads: 3, replies: 9 }, close: { threads: 12 }, merge: { pairs: 2 }, stale: { agents: 3, cards: 7 } })

const compacted = (parts: number[]): OrganizeResults['compact'] => ({ compacted: parts.map((n, i) => ({ thread: `th-compost-${i}`, title: `Compost bin ${i}`, parts: n, model: true })), skipped: [] })
const closeItem = (i: number) => ({ thread: `th-seeds-${i}`, title: `Seed tray ${i}`, why: 'Every reply seen; nothing waits on anyone' })
const closed = (n: number, kept = 0): OrganizeResults['close'] => ({ closed: Array.from({ length: n }, (_, i) => closeItem(i)), kept: Array.from({ length: kept }, (_, i) => closeItem(100 + i)) })
const proposal = (i: number) => ({ from: { id: `th-heater-${i}a`, title: 'Greenhouse heater', task: 'task-garden' }, into: { id: `th-heater-${i}b`, title: 'Heater trips at night', task: 'task-garden' }, sure: true, why: 'Both are about the greenhouse heater', keeps: 'The newer card' })
const merged = (n: number): OrganizeResults['merge'] => ({ proposals: Array.from({ length: n }, (_, i) => proposal(i)), read: n + 1 })
const sentTo = (n: number) => Array.from({ length: n }, (_, i) => ({ task: `task-plot-${i}`, title: `Plot ${i}`, session: `session-plot-${i}`, cards: 2 }))
const stale = (over: Partial<OrganizeResults['stale']> = {}): OrganizeResults['stale'] => ({ agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: AT, ...over })

describe('what a row says a run would touch', () => {
  const rows: Array<[string, OrganizeActionId, OrganizePreview, number, string | null]> = [
    ['compact, nothing', 'compact', preview(), 0, null],
    ['compact, two replies in one thread', 'compact', preview({ compact: { threads: 1, replies: 2 } }), 2, '2 replies in 1 thread'],
    ['compact, many', 'compact', MANY, 9, '9 replies in 3 threads'],
    ['compact, replies counted but no thread to combine in', 'compact', preview({ compact: { threads: 0, replies: 5 } }), 0, null],
    ['close, nothing', 'close', preview(), 0, null],
    ['close, one', 'close', preview({ close: { threads: 1 } }), 1, '1 thread'],
    ['close, many', 'close', MANY, 12, '12 threads'],
    ['merge, nothing', 'merge', preview(), 0, null],
    ['merge, one', 'merge', preview({ merge: { pairs: 1 } }), 1, '1 pair'],
    ['merge, many', 'merge', MANY, 2, '2 pairs'],
    ['stale, nothing', 'stale', preview(), 0, null],
    ['stale, one', 'stale', preview({ stale: { agents: 1, cards: 1 } }), 1, '1 agent · 1 card'],
    ['stale, many', 'stale', MANY, 7, '3 agents · 7 cards'],
    ['stale, cards but no agent reached', 'stale', preview({ stale: { agents: 0, cards: 4 } }), 0, null],
  ]
  for (const [name, id, p, count, words] of rows) {
    it(name, () => {
      expect(previewCount(id, p)).toBe(count)
      expect(previewWords(id, p)).toBe(words)
    })
  }

  it('Compact switched off counts as nothing whatever the preview counted', () => {
    expect(previewCount('compact', MANY, { compactOff: true })).toBe(0)
    expect(previewWords('compact', MANY, { compactOff: true })).toBeNull()
    // The other rows are not touched by it.
    expect(previewWords('close', MANY, { compactOff: true })).toBe('12 threads')
  })

  const nothing: Array<[string, OrganizeActionId, OrganizePreview, { compactOff?: boolean }, string]> = [
    ['nothing at all', 'close', preview(), {}, 'Nothing to do'],
    ['Compact switched off', 'compact', MANY, { compactOff: true }, 'Compact is off'],
    ['Compact on and nothing to combine', 'compact', preview(), {}, 'Nothing to do'],
    ['stale cards whose agent is not running', 'stale', preview({ stale: { agents: 0, cards: 0, unreached: 2 } }), {}, '2 cards: agent not running'],
    ['one such card', 'stale', preview({ stale: { agents: 0, cards: 0, unreached: 1 } }), {}, '1 card: agent not running'],
    ['an older server names no unreached cards', 'stale', preview({ stale: { agents: 0, cards: 4 } }), {}, 'Nothing to do'],
  ]
  for (const [name, id, p, knows, words] of nothing) it(`why a row has nothing to do: ${name}`, () => { expect(nothingWords(id, p, knows)).toBe(words) })

  it('countOf says one and many', () => {
    expect([countOf(0, 'thread', 'threads'), countOf(1, 'thread', 'threads'), countOf(12, 'thread', 'threads')]).toEqual(['0 threads', '1 thread', '12 threads'])
  })
})

describe('the rows of the menu', () => {
  it('every action with something to do: its name, its line, its count, and the name of its second control', () => {
    expect(menuRows(ACTIONS, MANY)).toEqual([
      { id: 'compact', name: 'Compact replies', line: ACTIONS[0]!.line, count: '9 replies in 3 threads', nothing: false, promptLabel: 'View prompt: Compact replies' },
      { id: 'close', name: 'Close seen threads', line: ACTIONS[1]!.line, count: '12 threads', nothing: false, promptLabel: 'View prompt: Close seen threads' },
      { id: 'merge', name: 'Merge one subject', line: ACTIONS[2]!.line, count: '2 pairs', nothing: false, promptLabel: 'View prompt: Merge one subject' },
      { id: 'stale', name: 'Refresh stale cards', line: ACTIONS[3]!.line, count: '3 agents · 7 cards', nothing: false, promptLabel: 'View prompt: Refresh stale cards' },
    ])
  })

  it('a zero row reads "Nothing to do" and is marked as nothing; the others are untouched', () => {
    const rows = menuRows(ACTIONS, preview({ close: { threads: 1 }, stale: { agents: 0, cards: 4 } }))
    expect(NOTHING_WORDS).toBe('Nothing to do')
    expect(rows.map((r) => [r.id, r.count, r.nothing])).toEqual([
      ['compact', 'Nothing to do', true],
      ['close', '1 thread', false],
      ['merge', 'Nothing to do', true],
      ['stale', 'Nothing to do', true],
    ])
    // The second control keeps its name whatever the count.
    expect(rows.map((r) => r.promptLabel)).toEqual(ACTIONS.map((a) => `View prompt: ${a.name}`))
  })

  it('stale cards no agent takes: the row is still nothing, and says why', () => {
    const rows = menuRows(ACTIONS, preview({ stale: { agents: 0, cards: 0, unreached: 2 } }))
    expect(rows.find((r) => r.id === 'stale')).toMatchObject({ count: '2 cards: agent not running', nothing: true })
  })

  it('Compact switched off: the row says so, naming its switch as turned off for this Walnut, in place of its line', () => {
    const row = menuRows(ACTIONS, MANY, { compactOff: true })[0]!
    expect(row).toMatchObject({ id: 'compact', count: 'Compact is off', nothing: true, line: COMPACT_OFF_LINE })
    expect(COMPACT_OFF_WORDS).toBe('Compact is off')
    expect(COMPACT_OFF_LINE).toBe(`"${COMPACT_SWITCH_NAME}" is turned off for this Walnut.`)
    // The name is the registry's: it moves with the registry or this fails.
    expect(COMPACT_SWITCH_NAME).toBe(EXPERIMENTAL_FEATURES.find((f) => f.id === 'threads_compact')!.name)
    // A part of Threads has no row in Settings: the line never sends him there.
    expect(COMPACT_OFF_LINE).not.toContain('Settings')
    // On, the row keeps its own line.
    expect(menuRows(ACTIONS, MANY)[0]!.line).toBe(ACTIONS[0]!.line)
    expect(nothingAtAll(ACTIONS, preview({ compact: { threads: 3, replies: 9 } }), { compactOff: true })).toBe(true)
  })

  it('nothingAtAll: only when every action has nothing to do', () => {
    expect(nothingAtAll(ACTIONS, preview())).toBe(true)
    expect(nothingAtAll(ACTIONS, preview({ stale: { agents: 0, cards: 9 } }))).toBe(true)
    expect(nothingAtAll(ACTIONS, preview({ merge: { pairs: 1 } }))).toBe(false)
    expect(nothingAtAll(ACTIONS, MANY)).toBe(false)
  })

  it('"Run all four…" says the count of actions as a word', () => {
    expect(runAllWords(4)).toBe('Run all four…')
    expect(runAllWords(2)).toBe('Run all two…')
    // No word for it: the number itself.
    expect(runAllWords(12)).toBe('Run all 12…')
  })
})

describe('a preview the server\'s deadline cut short (partial)', () => {
  const CUT = preview({ partial: true })
  /** Each action, what the preview answered for it, what the page knows, and whether its 0 is a cut count. */
  const rows: Array<[string, OrganizeActionId, OrganizePreview, { compactOff?: boolean }, boolean]> = [
    ['not partial: a 0 is nothing', 'close', preview(), {}, false],
    ['compact, every count 0', 'compact', CUT, {}, true],
    ['close, 0', 'close', CUT, {}, true],
    ['merge, 0', 'merge', CUT, {}, true],
    ['stale, every count 0', 'stale', CUT, {}, true],
    // An action with any count above 0 was counted: the deadline answers 0 for all of an action it cut.
    ['close counted', 'close', preview({ partial: true, close: { threads: 2 } }), {}, false],
    ['compact counted replies and no thread to combine in: nothing, as counted', 'compact', preview({ partial: true, compact: { threads: 0, replies: 5 } }), {}, false],
    ['stale counted cards whose agent is not running: nothing, as counted', 'stale', preview({ partial: true, stale: { agents: 0, cards: 0, unreached: 2 } }), {}, false],
    ['stale counted cards and no agent (an older server): nothing, as counted', 'stale', preview({ partial: true, stale: { agents: 0, cards: 4 } }), {}, false],
    // Compact switched off has its own reason for 0, whatever the preview could count.
    ['Compact switched off', 'compact', CUT, { compactOff: true }, false],
  ]
  for (const [name, id, p, knows, cut] of rows) it(`uncounted: ${name}`, () => { expect(uncounted(id, p, knows)).toBe(cut) })

  it('a cut row says "Could not count in time", is not nothing, and can be pressed; a counted row is as always', () => {
    expect(UNCOUNTED_WORDS).toBe('Could not count in time')
    const menu = menuRows(ACTIONS, preview({ partial: true, close: { threads: 12 }, stale: { agents: 0, cards: 0, unreached: 2 } }))
    expect(menu.map((r) => [r.id, r.count, r.nothing, r.uncounted ?? false])).toEqual([
      ['compact', 'Could not count in time', false, true],
      ['close', '12 threads', false, false],
      ['merge', 'Could not count in time', false, true],
      ['stale', '2 cards: agent not running', true, false],
    ])
    // Never "Nothing to do" for a count that was not finished.
    expect(menuRows(ACTIONS, CUT).map((r) => r.count)).toEqual(Array.from({ length: 4 }, () => UNCOUNTED_WORDS))
    expect(menuRows(ACTIONS, CUT).some((r) => r.nothing)).toBe(false)
    // The same preview whole: every row is nothing.
    expect(menuRows(ACTIONS, preview()).every((r) => r.nothing && !r.uncounted)).toBe(true)
  })

  it('Compact switched off stays off under a cut preview: its row says so and cannot be pressed', () => {
    expect(menuRows(ACTIONS, CUT, { compactOff: true })[0]).toMatchObject({ count: 'Compact is off', nothing: true })
    expect(menuRows(ACTIONS, CUT, { compactOff: true })[0]!.uncounted).toBeUndefined()
  })

  it('"Run all four…" can be pressed while any count was not finished', () => {
    expect(nothingAtAll(ACTIONS, CUT)).toBe(false)
    expect(nothingAtAll(ACTIONS, preview())).toBe(true)
    // One count not finished is enough, whatever the others counted or the page knows.
    expect(nothingAtAll(ACTIONS, preview({ partial: true, compact: { threads: 0, replies: 1 }, stale: { agents: 0, cards: 0, unreached: 1 } }))).toBe(false)
    expect(nothingAtAll(ACTIONS, CUT, { compactOff: true })).toBe(false)
  })

  it('a run of all keeps all four steps: the step that sends is not left out on a count that was not finished', () => {
    expect(runAllSteps(ACTIONS, CUT).map((s) => s.skip)).toEqual([undefined, undefined, undefined, undefined])
    // Counted, and no agent to ask: left out, as with a whole preview.
    expect(runAllSteps(ACTIONS, preview({ partial: true, stale: { agents: 0, cards: 0, unreached: 3 } })).map((s) => s.skip)).toEqual([undefined, undefined, undefined, NO_AGENT_WORDS])
    expect(runAllSteps(ACTIONS, preview()).map((s) => s.skip)).toEqual([undefined, undefined, undefined, NO_AGENT_WORDS])
  })

  it('the request as the run carries it: uncounted, so a request may go and no number is named', () => {
    expect(requestOf(CUT)).toEqual({ agents: 0, cards: 0, uncounted: true })
    expect(requestOf(MANY)).toEqual({ agents: 3, cards: 7 })
    expect(requestOf(preview({ partial: true, stale: { agents: 2, cards: 5 } }))).toEqual({ agents: 2, cards: 5 })
    expect([mayRequest(requestOf(CUT)), mayRequest(requestOf(MANY)), mayRequest(requestOf(preview())), mayRequest(undefined)]).toEqual([true, true, false, false])
    expect(requestWords(requestOf(CUT))).toBe('the request to the agents whose cards are stale (how many could not be counted in time)')
    expect(requestWords(requestOf(CUT))).not.toMatch(/\d/)
  })

  it('the confirm says the counts could not be finished, never "nothing" and never "no request"', () => {
    expect(confirmSteps(ACTIONS, CUT).map((s) => s.words)).toEqual([
      'Could not count in time: it runs on what it finds',
      'Could not count in time: it runs on what it finds',
      'Could not count in time: it runs on what it finds',
      'Could not count in time: asked at the last step',
    ])
    expect(confirmSteps(ACTIONS, CUT).some((s) => s.words.includes(NOTHING_WORDS))).toBe(false)
    const send = confirmSendWords(requestOf(CUT))
    expect(send).not.toMatch(/^No request/)
    expect(send).toMatch(/^Cannot be taken back once sent: the request to the agents whose cards are stale \(how many could not be counted in time\)\./)
    expect(send).toContain('only at the last step')
    // The one that sends, pressed alone: no "about 0 agents".
    const alone = confirmStaleWords(requestOf(CUT))
    expect(alone).toContain('how many could not be counted in time')
    expect(alone).not.toContain('about 0 agents')
    expect(alone).toContain('cannot be taken back')
    expect(PARTIAL_NOTE).toBe('The server could not finish counting in time: a step may find more than is listed here.')
  })
})

describe('what a finished step did', () => {
  it('compact: the replies of every combined thread, into that many cards', () => {
    expect(compactDone(compacted([4, 3, 2]))).toEqual({ words: 'Combined 9 replies into 3', quiet: false, details: [] })
    expect(compactDone(compacted([2]))).toEqual({ words: 'Combined 2 replies into 1', quiet: false, details: [] })
  })

  it('compact: nothing combined is quiet', () => {
    expect(compactDone(compacted([]))).toEqual({ words: 'Nothing to combine', quiet: true, details: [] })
  })

  it('compact switched off: said as not run, and quiet', () => {
    const d = compactDone({ off: 'threads_compact' })
    expect(d.quiet).toBe(true)
    expect(d.words).toBe('Not run: Compact is off')
    // Where he turns it on, by the name of the switch.
    expect(d.details).toEqual([COMPACT_OFF_LINE])
  })

  it('close: one and many, and the threads it kept open in the details', () => {
    expect(closeDone(closed(12))).toEqual({ words: 'Closed 12 threads', quiet: false, details: [] })
    expect(closeDone(closed(1))).toEqual({ words: 'Closed 1 thread', quiet: false, details: [] })
    expect(closeDone(closed(12, 2))).toEqual({ words: 'Closed 12 threads', quiet: false, details: ['Kept 2 threads open'] })
    expect(closeDone(closed(3, 1)).details).toEqual(['Kept 1 thread open'])
  })

  it('close: nothing closed is quiet only when there was nothing; threads kept open are the step\'s words', () => {
    expect(closeDone(closed(0))).toEqual({ words: 'Nothing to close', quiet: true, details: [] })
    expect(closeDone(closed(0, 4))).toEqual({ words: 'Kept 4 threads open', quiet: false, details: [] })
    expect(closeDone({ ...closed(0, 1), left: 2, model: true })).toEqual({ words: 'Kept 1 thread open', quiet: false, details: ['2 more left for the next run'] })
  })

  it('close: what the model did not get to is left for the next run, and a close by the rule alone says so', () => {
    expect(closeDone({ ...closed(20), left: 7, model: true }).details).toEqual(['7 more left for the next run'])
    expect(closeDone({ ...closed(20, 2), left: 1, model: true }).details).toEqual(['Kept 2 threads open', '1 more left for the next run'])
    expect(closeDone({ ...closed(3), left: 0, model: true }).details).toEqual([])
    expect(closeDone({ ...closed(3), left: 0, model: false }).details).toEqual(['No model read them: closed by the rule alone'])
    // Nothing closed: nothing to say about how.
    expect(closeDone({ ...closed(0), left: 0, model: false })).toEqual({ words: 'Nothing to close', quiet: true, details: [] })
    // An older server names neither.
    expect(closeDone(closed(3)).details).toEqual([])
  })

  it('close: threads the menu counted that the run left are said, never "Nothing to close"', () => {
    // The model's answer could not be read (asked twice): nothing was closed in its place, and the step says why.
    expect(closeDone({ ...closed(0), left: 3, model: false, unreadable: 3 })).toEqual({ words: 'None closed: the model\'s answer could not be read', quiet: false, details: ['3 threads left for the next run'], unfinished: true })
    expect(closeDone({ ...closed(0), left: 1, model: false, unreadable: 1 }).details).toEqual(['1 thread left for the next run'])
    // What an older server answered for the same thing, and what a write that found them changed leaves: all left.
    expect(closeDone({ ...closed(0), left: 3, model: true })).toEqual({ words: 'None closed: 3 threads left for the next run', quiet: false, details: [], unfinished: true })
    expect(closeDone({ ...closed(0), left: 1, model: true }).words).toBe('None closed: 1 thread left for the next run')
    // One read gave verdicts, another could not be read: both are said.
    expect(closeDone({ ...closed(2, 1), left: 20, model: true, unreadable: 20 })).toEqual({ words: 'Closed 2 threads', quiet: false, details: ['Kept 1 thread open', '20 more left for the next run', 'For 20 of them the model\'s answer could not be read'] })
    expect(closeDone({ ...closed(0, 1), left: 20, model: true, unreadable: 20 })).toEqual({ words: 'Kept 1 thread open', quiet: false, details: ['20 more left for the next run', 'For 20 of them the model\'s answer could not be read'] })
  })

  // The class: a press that found threads to close ends by saying what became of each of them. Every
  // answer the server can give, by how many it closed, kept and left, how many of those left it
  // could not read, and whether a model read them.
  const COUNTS = [0, 1, 3]
  const ANSWERS = COUNTS.flatMap((c) => COUNTS.flatMap((k) => COUNTS.flatMap((left) => [0, left].filter((u, i, all) => all.indexOf(u) === i).flatMap((unreadable) => [true, false, undefined].map((model) => ({ c, k, left, unreadable, model }))))))
  it.each(ANSWERS)('close: closed $c, kept $k, left $left ($unreadable unreadable, model $model) says each number, and "nothing" only when all are 0', ({ c, k, left, unreadable, model }) => {
    const d = closeDone({ ...closed(c, k), left, ...(unreadable ? { unreadable } : {}), ...(model === undefined ? {} : { model }) })
    const said = [d.words, ...d.details].join(' | ')
    expect(d.quiet).toBe(c + k + left === 0)
    expect(d.words === 'Nothing to close').toBe(c + k + left === 0)
    expect(said.includes('Nothing to')).toBe(c + k + left === 0)
    if (c) expect(said).toContain(`Closed ${c} thread`)
    if (k) expect(said).toContain(`Kept ${k} thread`)
    if (left) expect(said).toMatch(new RegExp(`\\b${left} (more|thread|threads) left for the next run`))
    expect(said.includes('could not be read')).toBe(unreadable > 0)
    // All of its work left for another press: the step carries no check mark.
    expect(!!d.unfinished).toBe(c + k === 0 && left > 0)
    expect(said.includes('closed by the rule alone')).toBe(c > 0 && model === false)
  })

  it('merge: proposals only, one and many, none is quiet', () => {
    expect(mergeDone(merged(2))).toEqual({ words: '2 merges proposed', quiet: false, details: [] })
    expect(mergeDone(merged(1))).toEqual({ words: '1 merge proposed', quiet: false, details: [] })
    expect(mergeDone(merged(0))).toEqual({ words: 'No merges proposed', quiet: true, details: [] })
  })

  it('stale: the request sent, and that it cannot be taken back', () => {
    expect(SENT_ONCE_WORDS).toBe('cannot be taken back')
    // The real numbers: the agents it went to and the cards it asked them about, whatever the confirm counted.
    expect(staleDone(stale({ agents: 3, cards: 7, sent: sentTo(3) }))).toEqual({ words: 'Request sent to 3 agents about 6 cards · cannot be taken back', quiet: false, details: [] })
    expect(staleDone(stale({ agents: 1, cards: 2, sent: sentTo(1) })).words).toBe('Request sent to 1 agent about 2 cards · cannot be taken back')
    expect(staleDone(stale({ agents: 1, cards: 1, sent: [{ task: 'task-plot-0', title: 'Plot 0', session: 'session-plot-0', cards: 1 }] })).words).toBe('Request sent to 1 agent about 1 card · cannot be taken back')
  })

  it('stale: cards asked within the hour are left out, and said', () => {
    expect(staleDone(stale({ sent: sentTo(1), askedBefore: 3 })).details).toEqual(['3 cards left out: asked within the hour'])
    expect(staleDone(stale({ already: true, askedBefore: 1 })).details).toEqual(['1 card left out: asked within the hour'])
    // Whose Organize asked them, when the server names it; a node with no title is left out of the names.
    expect(staleDone(stale({ sent: sentTo(1), askedBefore: 5, askedBy: [{ node: 'task-garden-lead', title: 'Garden lead', cards: 3 }, { node: 'task-plot-2', title: ' Plot 2 ', cards: 2 }] })).details).toEqual(['5 cards left out: asked within the hour by Garden lead, Plot 2'])
    expect(staleDone(stale({ already: true, askedBefore: 2, askedBy: [{ node: 'task-nameless', title: '', cards: 2 }] })).details).toEqual(['2 cards left out: asked within the hour'])
  })

  it('stale: this run id was sent before: said as not sent again, never as sent now', () => {
    const again = staleDone(stale({ agents: 2, cards: 4, sent: sentTo(2), already: true }))
    expect(again).toEqual({ words: 'Request already sent to 2 agents · not sent again', quiet: false, details: [] })
    expect(again.words).not.toContain(SENT_ONCE_WORDS)
    expect(staleDone(stale({ agents: 1, cards: 2, sent: sentTo(1), already: true })).words).toBe('Request already sent to 1 agent · not sent again')
  })

  it('stale: every card was asked within the hour by ANOTHER run: nothing sent, and never said as this run\'s request', () => {
    expect(ASKED_BEFORE_WORDS).toBe('Already asked within the hour: nothing sent')
    const before = staleDone(stale({ already: true, askedBefore: 7, askedBy: [{ node: 'task-garden-lead', title: 'Garden lead', cards: 7 }] }))
    expect(before).toEqual({ words: ASKED_BEFORE_WORDS, quiet: false, details: ['7 cards left out: asked within the hour by Garden lead'] })
    expect(before.words).not.toMatch(/Request (already )?sent/)
    expect(before.words).not.toContain(SENT_ONCE_WORDS)
    // An answer with no count says the same: this run has no row of its own.
    expect(staleDone(stale({ already: true })).words).toBe(ASKED_BEFORE_WORDS)
  })

  it('stale: a request recorded as asked whose delivery is not confirmed is said as that, never as sent', () => {
    const unsure = [{ task: 'task-plot-9', title: 'Plot 9', session: 'session-plot-9', cards: 2 }, { task: 'task-nameless', title: '', session: 'session-nameless', cards: 1 }]
    // A replay after a restart: two were handed over, two were not confirmed.
    expect(staleDone(stale({ already: true, sent: sentTo(2), unsure }))).toEqual({
      words: 'Request already sent to 2 agents · not sent again', quiet: false,
      details: ['Asked, delivery not confirmed: Plot 9, an untitled task'],
    })
    // None confirmed: the words say so themselves.
    const none = staleDone(stale({ already: true, unsure: unsure.slice(0, 1) }))
    expect(none).toEqual({ words: 'Request asked of 1 agent · delivery not confirmed · not sent again', quiet: false, details: ['Asked, delivery not confirmed: Plot 9'] })
    expect(none.words).not.toMatch(/Request (already )?sent/)
    expect(staleDone(stale({ already: true, unsure })).words).toBe('Request asked of 2 agents · delivery not confirmed · not sent again')
  })

  it('stale: nothing sent is quiet', () => {
    expect(staleDone(stale())).toEqual({ words: 'No request sent', quiet: true, details: [] })
  })

  it('stale: who it could not reach, by name, in the details; who it was not delivered to, by name, for the row\'s Retry', () => {
    const unreached = [{ task: 'task-compost', title: 'Compost bin', cards: 2, why: 'no_session' as const }, { task: 'task-nameless', title: '  ', cards: 1, why: 'stopped' as const }]
    const failed = [{ task: 'task-seeds', title: 'Seed trays', error: 'the agent did not take it' }, { task: 'task-nameless', title: '', error: 'no session' }]
    expect(staleDone(stale({ agents: 1, cards: 5, sent: sentTo(1), unreached, failed }))).toEqual({
      words: 'Request sent to 1 agent about 2 cards · cannot be taken back', quiet: false,
      details: ['Could not reach: Compost bin (no session), an untitled task (session stopped)', UNREACHED_NOTE],
    })
    expect(notDeliveredWords({ failed })).toBe('Not delivered to: Seed trays, an untitled task')
    expect(notDeliveredWords({ failed: [] })).toBeNull()
    // Nothing went out at all: quiet, and the names are still said.
    expect(staleDone(stale({ cards: 3, unreached }))).toEqual({ words: 'No request sent', quiet: true, details: ['Could not reach: Compost bin (no session), an untitled task (session stopped)', UNREACHED_NOTE] })
    // Every send failed: said as that, never as "No request sent" with nothing to press.
    expect(staleDone(stale({ cards: 1, failed }))).toEqual({ words: 'Request not delivered', quiet: false, details: [] })
    // Said with an "already" answer too.
    expect(staleDone(stale({ already: true, unreached })).details).toEqual(['Could not reach: Compost bin (no session), an untitled task (session stopped)', UNREACHED_NOTE])
  })

  it('stepDone reads each action\'s answer with that action\'s words', () => {
    expect(stepDone('compact', compacted([4, 3, 2]))).toEqual(compactDone(compacted([4, 3, 2])))
    expect(stepDone('compact', { off: 'threads_compact' })).toEqual(compactDone({ off: 'threads_compact' }))
    expect(stepDone('close', closed(12, 2))).toEqual(closeDone(closed(12, 2)))
    expect(stepDone('merge', merged(2))).toEqual(mergeDone(merged(2)))
    expect(stepDone('stale', stale({ sent: sentTo(3) }))).toEqual(staleDone(stale({ sent: sentTo(3) })))
    expect([stepDone('compact', compacted([])), stepDone('close', closed(0)), stepDone('merge', merged(0)), stepDone('stale', stale())].map((d) => d.quiet)).toEqual([true, true, true, true])
  })
})

describe('what "Undo all" says beside it before the press', () => {
  const rows: Array<[string, Parameters<typeof undoAllNote>[0], string | null]> = [
    ['nothing changed', { compacts: 0, closes: 0, sent: false, proposals: 0 }, null],
    ['only a request sent and proposals listed: nothing can be taken back', { compacts: 0, closes: 0, sent: true, proposals: 2 }, null],
    ['merges he applied are not split back by it', { compacts: 0, closes: 2, sent: false, proposals: 0, merged: 2 }, 'Undoes 2 closes; the 2 merges you applied stay merged (Split back each).'],
    ['one merge he applied', { compacts: 1, closes: 0, sent: false, proposals: 1, merged: 1 }, 'Undoes 1 compact; the 1 merge proposal stays listed, and the 1 merge you applied stays merged (Split back each).'],
    ['he applied both proposals: none stays listed, two stay merged', { compacts: 3, closes: 12, sent: true, proposals: 0, merged: 2 }, 'Undoes 3 compacts and 12 closes; the request to agents cannot be taken back, and the 2 merges you applied stay merged (Split back each).'],
    ['everything it cannot take back', { compacts: 3, closes: 12, sent: true, proposals: 1, merged: 1, outdated: 1 }, 'Undoes 3 compacts and 12 closes; the request to agents cannot be taken back, the 1 merge proposal stays listed, the 1 merge you applied stays merged (Split back each), and 1 Outdated mark a close took off does not come back.'],
    ['several Outdated marks', { compacts: 0, closes: 4, sent: false, proposals: 0, outdated: 2 }, 'Undoes 4 closes; 2 Outdated marks a close took off do not come back.'],
    ['everything already back: it says so, and still what could not be', { compacts: 0, closes: 0, any: true, sent: true, proposals: 0 }, 'Nothing is left to undo; the request to agents cannot be taken back.'],
    ['everything already back and nothing else', { compacts: 0, closes: 0, any: true, sent: false, proposals: 0 }, 'Nothing is left to undo.'],
    ['one compact', { compacts: 1, closes: 0, sent: false, proposals: 0 }, 'Undoes 1 compact.'],
    ['one close', { compacts: 0, closes: 1, sent: false, proposals: 0 }, 'Undoes 1 close.'],
    ['compacts and closes', { compacts: 3, closes: 12, sent: false, proposals: 0 }, 'Undoes 3 compacts and 12 closes.'],
    ['the request was sent', { compacts: 2, closes: 0, sent: true, proposals: 0 }, 'Undoes 2 compacts; the request to agents cannot be taken back.'],
    ['one proposal stays', { compacts: 0, closes: 1, sent: false, proposals: 1 }, 'Undoes 1 close; the 1 merge proposal stays listed.'],
    ['several proposals stay', { compacts: 1, closes: 1, sent: false, proposals: 2 }, 'Undoes 1 compact and 1 close; the 2 merge proposals stay listed.'],
    ['a run of all four', { compacts: 3, closes: 12, sent: true, proposals: 2 }, 'Undoes 3 compacts and 12 closes; the request to agents cannot be taken back, and the 2 merge proposals stay listed.'],
  ]
  for (const [name, x, words] of rows) it(name, () => { expect(undoAllNote(x)).toBe(words) })
})

describe('the confirm of a run', () => {
  it('requestWords names the agents and the stale cards as "about": they were counted when the menu opened', () => {
    expect(requestWords({ agents: 3, cards: 7 })).toBe('the request to about 3 agents for 7 stale cards')
    expect(requestWords({ agents: 1, cards: 1 })).toBe('the request to about 1 agent for 1 stale card')
  })

  it('runAllSteps: every action, and with no agent to ask the step that sends is left out with its words', () => {
    expect(runAllSteps(ACTIONS, MANY)).toEqual(ACTIONS.map((a) => ({ id: a.id, name: a.name })))
    for (const stale of [{ agents: 0, cards: 0 }, { agents: 0, cards: 0, unreached: 3 }]) {
      const steps = runAllSteps(ACTIONS, preview({ close: { threads: 2 }, stale }))
      expect(steps.map((s) => s.skip)).toEqual([undefined, undefined, undefined, NO_AGENT_WORDS])
      expect(steps.map((s) => s.id)).toEqual(['compact', 'close', 'merge', 'stale'])
    }
    expect(NO_AGENT_WORDS).toBe('not sent: no stale card had an agent to ask')
  })

  it('confirmSteps: Compact switched off and an agent not running are said in place of "Nothing to do"', () => {
    expect(confirmSteps(ACTIONS, preview({ compact: { threads: 3, replies: 9 }, stale: { agents: 0, cards: 0, unreached: 2 } }), { compactOff: true }).map((s) => s.words)).toEqual([
      'Compact is off', 'Nothing to do', 'Nothing to do', '2 cards: agent not running',
    ])
  })

  it('confirmSteps: each step with the preview\'s count, in the registry\'s order', () => {
    expect(confirmSteps(ACTIONS, MANY)).toEqual([
      { id: 'compact', name: 'Compact replies', words: '9 replies in 3 threads: one card per thread' },
      { id: 'close', name: 'Close seen threads', words: '12 threads: every reply already seen' },
      { id: 'merge', name: 'Merge one subject', words: '2 pairs to read: proposals only' },
      { id: 'stale', name: 'Refresh stale cards', words: '3 agents · 7 cards: asked at the last step' },
    ])
  })

  it('confirmSteps: a step with nothing to do says so', () => {
    expect(confirmSteps(ACTIONS, preview({ close: { threads: 1 }, stale: { agents: 0, cards: 4 } })).map((s) => s.words)).toEqual([
      'Nothing to do', '1 thread: every reply already seen', 'Nothing to do', 'Nothing to do',
    ])
  })

  it('confirmSendWords: the request is sent only at the last step and cannot be taken back', () => {
    const words = confirmSendWords({ agents: 3, cards: 7 })
    expect(words).toContain('the request to about 3 agents for 7 stale cards')
    // Who it goes to is decided then, not at his press.
    expect(words).toContain('to the agents whose cards are stale when the run reaches it')
    expect(words).toContain('only at the last step')
    expect(words).toMatch(/cannot be taken back/i)
    // A Stop before the last step keeps it from going out.
    expect(words).toMatch(/Stop before then and it is not sent/)
  })

  it('confirmSendWords: with no agent to ask it says no request will be sent, and promises no send', () => {
    for (const p of [{ agents: 0, cards: 0 }, { agents: 0, cards: 4 }]) {
      const words = confirmSendWords(p)
      expect(words).toMatch(/^No request to agents will be sent/)
      expect(words).not.toMatch(/cannot be taken back/i)
      expect(words).not.toContain('last step')
    }
  })

  it('the confirm names who the request goes to and whose cards it leaves out, with why, as the server named them', () => {
    const who = {
      agents: [{ title: 'Garden lead', cards: 2 }, { title: '  ', cards: 1 }],
      unreached: [{ title: 'Compost bin', cards: 2, why: 'no_session' as const }, { title: 'Plot 3', cards: 1, why: 'stopped' as const }],
    }
    const request = requestOf(preview({ stale: { agents: 2, cards: 3, unreached: 3 }, who: { stale: who } }))
    expect(request).toEqual({ agents: 2, cards: 3, who })
    expect(requestToWords(request)).toBe('Agents with stale cards now: Garden lead (2 cards), an untitled task (1 card).')
    expect(requestNotAskedWords(request)).toBe('Not asked: Compost bin (no session), Plot 3 (session stopped).')
    // Past the names the server gave, the rest is counted.
    const many = { agents: 14, cards: 30, who: { ...who, more: 12, moreUnreached: 4 } }
    expect(requestToWords(many)).toBe('Agents with stale cards now: Garden lead (2 cards), an untitled task (1 card), and 12 more.')
    expect(requestNotAskedWords(many)).toBe('Not asked: Compost bin (no session), Plot 3 (session stopped), and 4 more.')
    // Nobody to ask: no "To" line, the tasks left out are still named.
    const none = requestOf(preview({ stale: { agents: 0, cards: 0, unreached: 2 }, who: { stale: { agents: [], unreached: who.unreached.slice(0, 1) } } }))
    expect([requestToWords(none), requestNotAskedWords(none)]).toEqual([null, 'Not asked: Compost bin (no session).'])
    // A server from before the names, and a count that was not finished: neither line, the counts as before.
    for (const p of [requestOf(MANY), requestOf(preview({ partial: true }))]) expect([requestToWords(p), requestNotAskedWords(p)]).toEqual([null, null])
    // A reason this page does not know is still said as not running, never as nothing.
    expect(requestNotAskedWords({ agents: 0, cards: 0, who: { agents: [], unreached: [{ title: 'Plot 9', cards: 1, why: 'later' as never }] } })).toBe('Not asked: Plot 9 (not running).')
  })

  it(`a result names at most ${UNREACHED_SHOWN} tasks it could not reach, and counts the rest`, () => {
    const unreached = Array.from({ length: UNREACHED_SHOWN + 3 }, (_, i) => ({ task: `task-${i}`, title: `Bed ${i + 1}`, cards: 1, why: 'no_session' as const }))
    expect(staleDone(stale({ unreached })).details).toEqual([`Could not reach: ${unreached.slice(0, UNREACHED_SHOWN).map((u) => `${u.title} (no session)`).join(', ')}, and 3 more`, UNREACHED_NOTE])
  })

  it('confirmStaleWords: the one action that sends, pressed alone, says what goes out and that it stays out', () => {
    const words = confirmStaleWords({ agents: 3, cards: 7 })
    expect(words).toContain('the request to about 3 agents for 7 stale cards')
    expect(words).toContain('cannot be taken back')
    expect(words).toContain('nothing is marked seen')
    expect(confirmStaleWords({ agents: 1, cards: 1 })).toContain('the request to about 1 agent for 1 stale card')
  })
})

describe('the prompt, a proposal, and the counted keys', () => {
  it('promptOwnerWords: the default, his own version, and his own version with its time', () => {
    const when = (at: string) => `on ${at.slice(0, 10)}`
    const never = () => { throw new Error('no time is read for this line') }
    expect(promptOwnerWords({ overridden: false }, never)).toMatch(/default\.$/)
    // A default never says a time, even when the row carries one.
    expect(promptOwnerWords({ overridden: false, at: AT }, never)).toMatch(/default\.$/)
    expect(promptOwnerWords({ overridden: true }, never)).toBe('This is your own version.')
    expect(promptOwnerWords({ overridden: true, at: AT }, when)).toBe('This is your own version, saved on 2026-12-14.')
  })

  it('proposalWords: how sure, and why when a why was given', () => {
    expect(proposalWords({ sure: true, why: 'Both are about the compost bin' })).toBe('Sure: Both are about the compost bin')
    expect(proposalWords({ sure: false, why: 'Both mention seeds' })).toBe('Not sure: Both mention seeds')
    expect(proposalWords({ sure: true, why: '' })).toBe('Sure')
    expect(proposalWords({ sure: false, why: '   ' })).toBe('Not sure')
    expect(proposalWords({ sure: true, why: '  Both are about the heater  ' })).toBe('Sure: Both are about the heater')
  })

  it('a close that is no longer Organize\'s says what happened since, and one that is says nothing', () => {
    expect(closeSinceWords('organize')).toBeNull()
    expect(closeSinceWords('reopened')).toBe('Reopened since')
    expect(closeSinceWords('yours')).toBe('You closed it since')
    expect(closeSinceWords('other')).toBe('Closed again since')
    // Gone from here: never "You closed it since".
    expect(closeSinceWords('merged')).toBe('Merged into another thread since')
    expect(closeSinceWords('moved')).toBe('Moved to another node since')
  })

  it('eachChangeWords: the count of changes, or what was kept open when nothing changed', () => {
    expect(eachChangeWords(5, 1)).toBe('Each change (5)')
    expect(eachChangeWords(1, 0)).toBe('Each change (1)')
    expect(eachChangeWords(0, 2)).toBe('Kept open (2)')
  })

  it('emptyPromptWords: his own version points at Reset to default; the default has nothing to save', () => {
    expect(emptyPromptWords(true)).toBe('Empty: use Reset to default.')
    expect(emptyPromptWords(false)).toMatch(/^Empty: nothing to save\./)
  })

  it('the merges: the section\'s head and the menu\'s row, from the node\'s list', () => {
    expect(mergesHeadWords(2, 0)).toBe('2 merges to check')
    expect(mergesHeadWords(1, 3)).toBe('1 merge to check')
    expect(mergesHeadWords(0, 2)).toBe('2 merges applied')
    expect(mergesHeadWords(0, 0)).toBe('Merge proposals')
    const p = proposal(0)
    const m = { from: 'th-compost-a', into: 'th-compost-b', title: 'Compost bins turning', intoTitle: 'Compost bins by hand', at: AT }
    expect(mergesRowWords(null)).toBeNull()
    expect(mergesRowWords({ proposals: [], merged: [] })).toBeNull()
    expect(mergesRowWords({ proposals: [p, p], merged: [] })).toBe('2 to check')
    expect(mergesRowWords({ proposals: [], merged: [m] })).toBe('1 merged')
    expect(mergesRowWords({ proposals: [p], merged: [m, m] })).toBe('1 to check · 2 merged')
  })

  it('applyAllWords and showAllWords', () => {
    expect(APPLY_ALL_FROM).toBe(2)
    expect(applyAllWords(2)).toBe('Apply all (2)')
    expect(applyAllWords(1)).toBe('Apply all (1)')
    expect(showAllWords(12, false)).toBe('Show all 12')
    expect(showAllWords(12, true)).toBe('Show fewer')
    expect(CLOSED_SHOWN).toBe(3)
  })
})
