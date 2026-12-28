/** What a card says of the threads merged into it: which boxes their messages came to, and no line. */
import { expect, it } from 'vitest'
import { fromThreads } from '../../web/src/components/org/thread-merged-show'
import { changeOnLine } from '../../web/src/components/org/ThreadUndoLine'

const A = 'th-00000000a001', B = 'th-00000000b002'

it('a box names every merged thread its messages came from, once', () => {
  expect(fromThreads([{ messages: [{ mergedFrom: A }, {}] }, { messages: [{ mergedFrom: B }, { mergedFrom: A }] }])).toBe(`${A} ${B}`)
  expect(fromThreads([{ messages: [{}] }])).toBeUndefined()
})

it('the line under the title never names a merge, and still names an older change', () => {
  const merge = { kind: 'merge' as const, at: '2026-12-25T09:05:00.000Z', by: 'task:garden', thread: B, title: 'Gate hinge' }
  const move = { kind: 'move' as const, at: '2026-12-25T09:01:00.000Z', by: 'task:garden', title: 'Orchard' }
  expect(changeOnLine({ undoable: [merge, move] }, false)).toBe(move)
  expect(changeOnLine({ undoable: [merge] }, false)).toBeUndefined()
})
