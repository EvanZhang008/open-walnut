/**
 * The host copy as what changed (host-slice-delta-core.ts, 'host-slice-delta-v1'): the delta the
 * server builds makes, on the daemon, exactly the copy the server named, and anything else is
 * refused so the whole copy goes. 2026-12-09, the network drill: whole copies of about 0.9 MB for
 * every new session were half of what a busy Walnut sent its host.
 */
import { describe, expect, it } from 'vitest'
import { applyHostSliceDelta, diffHostSlice, sliceBodyHash, sliceKeys, type SliceShape } from '../../src/providers/host-slice-delta-core.js'

/** A copy as host-slice.ts buildHostSlice writes it: its hash is the sha1 of its body, in that key order. */
function copy(body: Omit<SliceShape, 'hash' | 'asOf'>, asOf = 1): SliceShape & { v: 1 } {
  const b = { home: body.home, host: body.host, sessions: body.sessions, tasks: body.tasks, requests: body.requests, boards: body.boards ?? [], boardOf: body.boardOf ?? {} }
  return { v: 1, ...b, hash: sliceBodyHash(JSON.stringify(b)), asOf }
}

const task = (i: number, words = 'a plan') => ({ id: `t-${i}`, title: `Task ${i}`, phase: 'IN_PROGRESS', description: `${words} ${i}`.repeat(20) })
const board = (i: number, html = '<p>notes</p>') => ({ taskId: `t-${i * 10}`, html: html.repeat(200) })

function busyCopy(): SliceShape & { v: 1 } {
  return copy({
    home: '/fixture/home', host: 'devbox',
    sessions: Array.from({ length: 200 }, (_, i) => ({ sid: `s-${i}`, taskId: `t-${i}`, title: `Session ${i}` })),
    tasks: Array.from({ length: 200 }, (_, i) => task(i)),
    requests: [{ id: 'r-1', fromSessionId: 's-1', toSessionId: 's-2', preview: 'hi' }],
    boards: Array.from({ length: 20 }, (_, i) => board(i)),
    boardOf: { 't-1': 't-0' },
  })
}

describe('a host copy sent as what changed', () => {
  it('makes exactly the next copy from the one held: an edit, an add, a removal, a move, a new Board', () => {
    const held = busyCopy()
    const tasks = held.tasks.slice()
    tasks[57] = task(57, 'a new plan')
    tasks.splice(120, 1)
    tasks.push(task(999))
    const sessions = held.sessions.slice()
    sessions.unshift(sessions.pop()!)
    const boards = held.boards!.slice()
    boards[3] = board(3, '<p>moved the release</p>')
    const next = copy({ home: held.home, host: held.host, sessions, tasks, requests: [], boards, boardOf: { 't-1': 't-0', 't-999': 't-990' } }, 2)

    const { delta, keys } = diffHostSlice(sliceKeys(held), next)
    expect(delta.base).toBe(held.hash)
    expect(delta.hash).toBe(next.hash)
    const made = applyHostSliceDelta(held, delta)
    expect('slice' in made).toBe(true)
    if (!('slice' in made)) return
    expect(made.slice).toEqual(next)
    expect(JSON.stringify(made.slice)).toBe(JSON.stringify(next))
    expect(keys).toEqual(sliceKeys(next))
  })

  it('is a small part of the whole copy for one edit of 200 rows', () => {
    const held = busyCopy()
    const tasks = held.tasks.slice()
    tasks[10] = task(10, 'changed')
    const next = copy({ ...held, tasks }, 2)
    const { delta } = diffHostSlice(sliceKeys(held), next)
    const deltaChars = JSON.stringify(delta).length
    expect(deltaChars).toBeLessThan(JSON.stringify(next).length / 50)
    // The kept rows go as runs: the tasks list is three parts (before, the edit, after).
    expect(delta.tasks).toHaveLength(3)
    expect(delta.sessions).toEqual([[0, 200]])
  })

  it('is refused when the daemon holds another copy, a row it changed, or a run past the held rows', () => {
    const held = busyCopy()
    const next = copy({ ...held, tasks: [...held.tasks, task(500)] }, 2)
    const { delta } = diffHostSlice(sliceKeys(held), next)

    expect(applyHostSliceDelta(undefined, delta)).toEqual({ refused: 'not_held' })
    expect(applyHostSliceDelta({ ...held, hash: 'another' }, delta)).toEqual({ refused: 'not_held' })
    // A row the daemon changed while the server was away: the copy made is not the one named.
    const changed = { ...held, tasks: held.tasks.map((t, i) => (i === 3 ? { ...t, phase: 'COMPLETE' } : t)) }
    expect(applyHostSliceDelta(changed, delta)).toEqual({ refused: 'mismatch' })
    expect(applyHostSliceDelta(held, { ...delta, tasks: [[150, 100]] })).toEqual({ refused: 'malformed' })
    expect(applyHostSliceDelta(held, { ...delta, tasks: [[-1, 2]] })).toEqual({ refused: 'malformed' })
    expect(applyHostSliceDelta(held, { ...delta, tasks: [{ nope: [] }] })).toEqual({ refused: 'malformed' })
    expect(applyHostSliceDelta(held, { ...delta, boardOf: [] })).toEqual({ refused: 'malformed' })
    expect(applyHostSliceDelta(held, null)).toEqual({ refused: 'malformed' })
    // A delta that names the wrong copy is refused, never taken.
    expect(applyHostSliceDelta(held, { ...delta, hash: 'f'.repeat(16) })).toEqual({ refused: 'mismatch' })
  })

  it('keeps text as it came: CJK, an emoji and control characters give the same hash', () => {
    const held = copy({ home: '/h', host: 'devbox', sessions: [], tasks: [task(1)], requests: [], boards: [], boardOf: {} })
    const next = copy({ ...held, tasks: [task(1), { id: 't-2', title: '\u4e2d\u6587 \ud83c\udf30 \u0000 "quoted"' }] }, 2)
    const made = applyHostSliceDelta(held, JSON.parse(JSON.stringify(diffHostSlice(sliceKeys(held), next).delta)))
    expect('slice' in made && made.slice.hash).toBe(next.hash)
  })
})
