/**
 * Which merges a card says on a line of its own (web/src/components/org/thread-merged-in-model.ts), and that
 * the line under the card's title leaves exactly those to them: a merge is said once, and its Undo is on the
 * card. The words a merge leaves are made by the server's own function, so a change of their form fails here.
 */
import { describe, expect, it } from 'vitest'
import { fromThreads, mergesWithLine } from '../../web/src/components/org/thread-merged-in-model'
import { changeOnLine } from '../../web/src/components/org/ThreadUndoLine'
import { replyKeyOf } from '../../src/core/org/thread-reply-view'
import { mergedFromLine } from '../../src/core/org/merged-from-line'
import { drawAnew, firstDrawn, mergeIds } from '../../web/src/components/org/drawn-open'
import type { OrgThread } from '../../web/src/api/org-threads'

const A = 'th-00000000a001', B = 'th-00000000b002'
const was = (title: string | undefined, min: number) => ({ by: 'task:garden', at: `2026-12-25T09:0${min}:00.000Z`, ...(title ? { title } : {}) })
const card = (over: Record<string, unknown>) => ({ messages: [], wasBy: { [B]: was('Gate hinge', 5), [A]: was('Order the seeds', 2) }, ...over }) as unknown as OrgThread

describe('the merges with a line of their own', () => {
  it('each titled one, oldest first', () => {
    expect(mergesWithLine(card({})).map((m) => m.title)).toEqual(['Order the seeds', 'Gate hinge'])
    expect(mergesWithLine(card({ wasBy: { [A]: was(undefined, 2) } }))).toEqual([])
    expect(mergesWithLine(card({ wasBy: undefined }))).toEqual([])
  })

  for (const [name, line] of [['written now', mergedFromLine({ id: B, title: 'Gate [old] hinge' })], ['written before 2026-12-25', `From "Gate hinge" (${B})`]] as const) {
    it(`one whose open words name it, ${name}, has none, wherever those words stand`, () => {
      const words = `The hinge is not here yet.\n\n${line}`
      for (const over of [{ reply: words }, { reply: 'Newer.', replyEarlier: words, replyKey: replyKeyOf('Newer.') }, { reply: 'The hinge', replyWhole: words, replyKey: replyKeyOf('The hinge') }, { messages: [{ replies: [{ text: words }] }] }, { opener: { replies: [{ text: words }] } }]) {
        expect(mergesWithLine(card(over)).map((m) => m.id)).toEqual([A])
      }
    })
  }

  it('words that only mention the thread take no line away', () => {
    expect(mergesWithLine(card({ reply: `See (${B}) for the hinge.` }))).toHaveLength(2)
  })
})

it('a box names every merged thread its messages came from, once', () => {
  expect(fromThreads([{ messages: [{ mergedFrom: A }, {}] }, { messages: [{ mergedFrom: B }, { mergedFrom: A }] }])).toBe(`${A} ${B}`)
  expect(fromThreads([{ messages: [{}] }])).toBeUndefined()
})

describe('the line under the title', () => {
  const undoable = [{ kind: 'merge', at: was('', 5).at, by: 'task:garden', thread: B, title: 'Gate hinge' }, { kind: 'move', at: was('', 1).at, by: 'task:garden', title: 'Orchard' }]
  it('leaves a merge that has its own line to it, and names it where the card draws none', () => {
    const t = card({ undoable })
    expect(changeOnLine(t, false, new Set(mergesWithLine(t).map((m) => m.id)))?.kind).toBe('move')
    expect(changeOnLine(t, false)?.kind).toBe('merge')
  })
  it('keeps the Undo of a merge whose open words name it', () => {
    const t = card({ undoable, reply: mergedFromLine({ id: B, title: 'Gate hinge' }) })
    expect(changeOnLine(t, false, new Set(mergesWithLine(t).map((m) => m.id)))?.kind).toBe('merge')
  })
})

describe('a merge made while he looks at the card', () => {
  it('stays with the line under the title till the card is drawn anew: its Undo is always somewhere', () => {
    const id = 'th-00000000c003', none = { open: [], earlier: [] }
    const before = { ...card({ wasBy: { [A]: was('Order the seeds', 2) } }), id } as OrgThread, after = { ...card({}), id } as OrgThread
    firstDrawn(id, none, () => false, () => []).merges = mergesWithLine(before)
    expect([...mergeIds(after, true)!]).toEqual([A])
    expect(mergeIds(after, false)).toBeUndefined()
    drawAnew(id)
    firstDrawn(id, none, () => false, () => []).merges = undefined
    expect([...mergeIds(after, true)!].sort()).toEqual([A, B])
  })
})
