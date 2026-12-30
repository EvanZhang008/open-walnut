/**
 * Old words he read long ago stay read by their marks alone (tests/helpers/marked-cards.ts): now, on a closed card opened again, and
 * after each write that can come next, his Follow up too. The same words with no mark are his to read, whatever he wrote after them
 * and however long ago: no reader goes by the time that passed. With the Threads switches off and as a Walnut in daily use has them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-marked-cards'))

import { setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads } from '../../../src/core/org/reads-nothing.js'
import { settleVerdict } from '../../../src/core/org/thread-settle.js'
import { opened } from '../../../src/core/org/thread-step-check.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { cardView, exchangesOf, summaryUnread } from '../../../src/core/org/thread-view.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { at, doors, markedCards, readOne } from '../../helpers/marked-cards.js'

const SWITCHES = [setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads], NOW = Date.parse(at(90))

/** What of `t`, open, he has still to read, by what a press on it names. */
function unread(t: OrgThread): string[] {
  const o = opened(t), xs = exchangesOf(o).filter((x) => (x.answer || x.opener) && !x.known).map((x) => (x.opener ? 'opener' : x.messages.at(-1)!.id))
  return [...xs, ...(summaryUnread(o) ? ['description'] : []), ...sweepUnseen(o, NOW).map((u) => u.id), ...cardView(o, undefined, { reply: true }).entries!.map((e) => (e.kind === 'exchange' ? e.ackId ?? '' : e.kind))]
}

describe.each([['off', false], ['on', true]] as const)('the Threads switches %s', (_name, live) => {
  beforeAll(() => { for (const set of SWITCHES) set(() => live) })
  afterAll(() => { for (const set of SWITCHES) set(() => false) })

  it.each(markedCards().map((c) => [c.no, c] as const))('card %i', (no, { kept, made, keys }) => {
    const is = readOne(made)
    for (const [name, door] of Object.entries(doors(is, 'bed-a', NOW))) {
      // One with no mark that it was filed: the node's next write makes a new reply of it, his to read.
      if (no === 20 && name.includes('write')) continue
      // News is refused on a card he closed himself, and is a new summary, his to read.
      const news = name === 'news'
      if (news && made.closed?.by === 'human' && !made.closed.reacted) { expect(() => door(is)).toThrow(/closed/); continue }
      expect(unread(door(is)).filter((k) => keys.includes(k) && !(news && k === 'description')), name).toEqual([])
    }
    const bare = unread(readOne(kept))
    for (const k of keys) expect(bare, k).toContain(k)
  })

  it('a card whose summary he read by its mark, or as the answer it is, closes by itself', () => {
    const verdict = (no: number) => { const t = readOne(markedCards().find((c) => c.no === no)!.made); return settleVerdict(t, { version: 1, taskId: 'bed-a', threads: [t] }, { now: NOW }) }
    for (const no of [23, 24, 25]) expect(verdict(no), String(no)).toMatchObject({ closes: true })
  })
})
