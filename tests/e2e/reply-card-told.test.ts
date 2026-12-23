/**
 * Every card line a turn's end does not write reaches the session that wrote it, once, with no
 * Stop check at all (src/core/org/reply-card-told.ts; experiment threads_reply_tag).
 *
 * 2026-11-30, production: half the turn ends that wrote card lines had no Stop check of them, and
 * what their end refused (a merge the store refused, a decision line lacking a field, a line for
 * a closed thread) was only a log row. The node believed the lines written. Here nothing is called
 * by hand: he types through the phone's send route, the CLI takes the lines, the turn ends with the
 * runner's event, and the status question is the one the turn-complete hook arms.
 *
 *   1. one turn ends with three refused lines (a merge line, which merges nothing as merges are calls,
 *      here into a closed thread; a decision line with no kind; a result for a closed thread): the
 *      question that follows names the merge and the
 *      decision on their threads' rows with the store's reason; the closed thread's line, which
 *      the question never lists, rides his next message and says its result is on no card. The
 *      question is a side question, whose words never enter the session's conversation, so the
 *      two told on rows ride his next message as well (review 2026-11-30);
 *   2. a second turn end with the same lines says them again: the session ignored them (review
 *      2026-11-30: once a day was too little for a mistake made again);
 *   3. a refusal the Stop check of the turn sent back is said at the turn's end too: its hook may
 *      have timed out at the CLI, so nothing proves it arrived (review 2026-11-30).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { withAfterPick } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-told'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { lostResultText } from '../../src/core/org/reply-card-told.js'
import { REFUSED_RULE } from '../../src/core/sessions/status-thread-asked.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { cardOf, cardsOf, cliTakes, flow, listed, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000701d'
const KIND = 'kind="spending" why="tulips cost twice the budget he set"'
const BARE_SEEDS = (id: string) => `<walnut-card thread="${id}" state="needs" ask="Which seed supplier for spring?" summary="${withAfterPick('Both were priced this week: the first costs less, the second lasts twice as long.')}" options="Larch Seeds; Oak Seeds"/>`

let gate = ''
let seeds = ''
let shed = ''
let fence = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true })
}, 40_000)

afterAll(stopFlow)

/** What rides to the session but the label note on a written line (its thread has no description yet: reply-card-told.ts `described`). */
const refusedKeys = (sid: string): string[] => ridingKeys(sid).filter((k) => !k.endsWith(':described'))

/** The row the question lists a thread under (`tN "title" (...)`), whole. */
function rowOf(prompt: string, title: string): string {
  const row = prompt.split(/; (?=t\d+ ")|\n/).find((r) => new RegExp(String.raw`\bt\d+ "${title}`).test(r))
  if (!row) throw new Error(`"${title}" not listed in:\n${prompt}`)
  return row
}

describe('a turn\'s end tells every line it did not write, with no Stop check', () => {
  it('three threads of his, one of them closed since', async () => {
    await say('Which way should the gate swing?')
    await say('Order the seeds for spring.')
    await say('Paint the shed green.')
    const rows = await cliTakes()
    expect(rows).toHaveLength(3)
    ;[gate, seeds, shed] = await cardsOf(rows)
    expect(new Set([gate, seeds, shed]).size).toBe(3)
    await questionAfter(await turnEnds(rows, [
      'I will look at the hinges first; the seeds and the paint are under way.',
      '',
      `<walnut-card thread="${gate}" state="working" title="Gate swing"/>`,
      `<walnut-card thread="${seeds}" state="working" title="Seed order"/>`,
      `<walnut-card thread="${shed}" state="done" title="Shed paint" summary="Painted green."/>`,
    ].join('\n')))
    // He closes the shed thread on his card.
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === shed ? { ...t, closed: { how: 'acked', at: new Date().toISOString(), by: 'user' } } : t)) } as typeof cur, out: undefined }))
    expect((await readThreads(flow.taskId)).threads.find((t) => t.id === shed)?.closed).toBeTruthy()
  }, 60_000)

  it('the question names the refused merge and decision on their rows, and the closed thread\'s line rides his next message', async () => {
    await say('And the fence posts: larch or oak?')
    const rows = await cliTakes()
    fence = await cardOf(rows[0])
    const q = await questionAfter(await turnEnds(rows, [
      'Larch: it lasts longer in wet ground.',
      '',
      `<walnut-card thread="${fence}" state="answered" title="Fence posts" summary="Larch posts: they last longer in wet ground."/>`,
      // (a) a merge line into the thread he closed: a merge line with no words of his merges nothing (reply-card-merged.ts mergesAsked).
      `<walnut-card thread="${gate}" merge="${shed}"/>`,
      // (b) a decision line with no kind and why.
      BARE_SEEDS(seeds),
      // (c) a result for the shed, closed since.
      `<walnut-card thread="${shed}" state="answered" summary="Bought a second tin of green for the door."/>`,
    ].join('\n')))
    // Nothing of the three was written.
    const now = (await readThreads(flow.taskId)).threads
    expect(now.find((t) => t.id === gate)?.mergedInto).toBeUndefined()
    expect(now.find((t) => t.id === seeds)?.state).toBe('working')
    expect(now.find((t) => t.id === shed)?.reply).toBe('Painted green.')
    // (a) and (b): on their rows, each with its reason.
    const gateRow = rowOf(q.prompt, 'Gate swing')
    expect(gateRow).toContain(`your card line was not written: ${gate} was not merged:`)
    expect(gateRow).toContain("a card line's merge= merges nothing")
    const seedsRow = rowOf(q.prompt, 'Seed order')
    expect(seedsRow).toContain(`your card line was not written: the decision on ${seeds} was not put to him.`)
    expect(seedsRow).toContain('user_kind')
    expect(q.prompt.split(REFUSED_RULE)).toHaveLength(2)
    expect(listed(q.prompt)).not.toContain('Shed paint')
    // Told on the rows of a side question, which the conversation never holds: all three still ride.
    expect(refusedKeys(SID).sort()).toEqual([`card-line:${gate}:merge`, `card-line:${seeds}:needs`, `card-line:${shed}:gone`].sort())

    // (c) his next message carries them, in front of his words.
    await say('Thanks. What about the compost heap?')
    const next = await cliTakes()
    const carried = next[0].message
    expect(carried).toContain(`${shed} is closed`)
    expect(carried).toContain(lostResultText(shed))
    expect(carried).toContain('was not merged')
    expect(carried).toContain('was not put to him')
    expect(refusedKeys(SID)).toEqual([])

    // 2. The same lines at the next turn's end: said again, the session ignored them.
    const q2 = await questionAfter(await turnEnds(next, [
      'The compost goes behind the shed.',
      '',
      `<walnut-card thread="${await cardOf(next[0])}" state="answered" title="Compost heap" summary="Behind the shed, out of the wind."/>`,
      `<walnut-card thread="${gate}" merge="${shed}"/>`,
      BARE_SEEDS(seeds),
      `<walnut-card thread="${shed}" state="answered" summary="Bought a second tin of green for the door."/>`,
    ].join('\n')))
    expect(rowOf(q2.prompt, 'Gate swing')).toContain('your card line was not written')
    expect(rowOf(q2.prompt, 'Seed order')).toContain('your card line was not written')
    expect(refusedKeys(SID).sort()).toEqual([`card-line:${gate}:merge`, `card-line:${seeds}:needs`, `card-line:${shed}:gone`].sort())
  }, 90_000)

  it('a refusal the Stop check sent back in the turn is said at its end as well', async () => {
    await say('Which bulbs for the border?')
    const rows = await cliTakes()
    const bulbs = await cardOf(rows[0])
    const line = `<walnut-card thread="${bulbs}" state="needs" title="Border bulbs" ask="Tulips or daffodils for the border?" summary="${withAfterPick('Both were priced this week: tulips cost more, daffodils come back each year.')}" options="Daffodils; Tulips"/>`
    const held = await stopHook(`Two kinds suit it.\n\n${line}`)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`the decision on ${bulbs} was not put to him.`)
    // The session wrote the same line again and the turn ended: nothing proves the send-back arrived.
    const q = await questionAfter(await turnEnds(rows, `Two kinds suit it.\n\n${line}`))
    expect(q.prompt).toContain(`the decision on ${bulbs} was not put to him.`)
    expect(ridingKeys(SID)).toContain(`card-line:${bulbs}:needs`)
    // A line with the fields it lacked goes up.
    await say('Go on then.', bulbs)
    const again = await cliTakes()
    await questionAfter(await turnEnds(again, `Here it is.\n\n${line.replace('/>', ` ${KIND}/>`)}`))
    expect((await readThreads(flow.taskId)).threads.find((t) => t.id === bulbs)?.state).toBe('needs')
  }, 90_000)
})
