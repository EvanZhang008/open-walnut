/**
 * A thread that leaves its place keeps its turn marks reachable (experiment reply_turn_threads,
 * src/core/org/turn-wrote.ts): a reply that listed the thread must still list where it went
 * (2026-12-10: a merge rebuilt the merged thread as a record without its marks, and every earlier
 * reply lost its line; a merge that leaves no record, and a record swept after its week, lost it too).
 *
 *   1. every way the model takes a thread out of its place keeps the marks it had: a merge puts them
 *      on the thread it keeps (with or without a record) and on the record; a move carries them with
 *      the thread;
 *   2. the ways are counted from the source: every exported function of threads-model.ts whose name
 *      says it merges, moves, splits or sweeps threads is listed here with its case or the reason it
 *      needs none. A new one fails until it is listed, so whoever adds it says where the marks go.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  emptyThreads, fileMessage, mergeThreads, moveThreadIn, moveThreadOut, relocateThreadOut, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { mergedTurnWrites, TURN_WRITES_MAX, type TurnWrite } from '../../../src/core/org/turn-write-mark.js'

const TASK = 'orchard-stub-marks'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const MARKS: TurnWrite[] = [{ sid: 'sess-orchard', at: at(245), row: 'msg-posts' }, { sid: 'sess-orchard', at: at(246), op: 'thread_update', call: 'oc-posts' }]
const OWN: TurnWrite[] = [{ sid: 'sess-orchard', at: at(10), row: 'msg-fence' }]

/** Two threads of his; the second carries the marks of the turns that wrote it, the first `own`. */
function marked(own?: TurnWrite[]): { f: ThreadsFile; a: string; b: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'the orchard fence leans to the north', via: 'chat', at: at(0) })
  const second = fileMessage(one.file, { text: 'the pear tree by the gate has canker', via: 'chat', at: at(240) })
  const [a, b] = [one.thread.id, second.thread.id]
  const threads = second.file.threads.map((t) => (t.id === b ? { ...t, turnWrites: MARKS } : t.id === a && own ? { ...t, turnWrites: own } : t))
  return { f: { ...second.file, threads }, a, b }
}

describe('a thread that leaves its place keeps its turn marks', () => {
  it('a merge: the marks are on the thread it keeps and on the record it leaves', () => {
    const { f, a, b } = marked(OWN)
    const merged = mergeThreads(f, b, a, NODE, at(250)).file
    expect(merged.threads.find((t) => t.id === a)!.turnWrites).toEqual([...OWN, ...MARKS])
    expect(merged.threads.find((t) => t.id === b)!.turnWrites).toEqual(MARKS)
  })

  it('a merge that leaves no record (a merge across the task tree, a message carried on): the marks are on the thread it keeps', () => {
    const { f, a, b } = marked()
    const merged = mergeThreads(f, b, a, NODE, at(250), { record: false }).file
    expect(merged.threads.find((t) => t.id === b)).toBeUndefined()
    expect(merged.threads.find((t) => t.id === a)!.turnWrites).toEqual(MARKS)
  })

  it('the kept thread holds each mark once, oldest first, the newest TURN_WRITES_MAX', () => {
    // One turn's end marked both threads: the same mark is kept once.
    expect(mergedTurnWrites([...OWN, MARKS[0]!], MARKS)).toEqual([...OWN, ...MARKS])
    expect(mergedTurnWrites(OWN, undefined)).toEqual(OWN)
    expect(mergedTurnWrites(undefined, undefined)).toBeUndefined()
    const many = Array.from({ length: TURN_WRITES_MAX }, (_, i): TurnWrite => ({ sid: 'sess-orchard', at: at(300 + i), row: `msg-${i}` }))
    const kept = mergedTurnWrites(many, MARKS)!
    expect(kept).toHaveLength(TURN_WRITES_MAX)
    // The oldest go first: the two merged marks are older than every one of the kept thread's.
    expect(kept).toEqual(many)
    expect(mergedTurnWrites(MARKS, many)!.slice(-1)).toEqual(many.slice(-1))
  })

  it('a move that leaves a pointer: the marks go with the thread to its new node', () => {
    const { f, b } = marked()
    const out = relocateThreadOut(f, b, { task: 'orchard-team', title: 'Orchard team' }, NODE, at(250))
    expect(out.thread.turnWrites).toEqual(MARKS)
    const arrived = moveThreadIn(emptyThreads('orchard-team'), out.thread, { task: TASK, title: 'Orchard' }, NODE, at(250))
    expect(arrived.thread.turnWrites).toEqual(MARKS)
  })

  it('a move that leaves a copy: the marks are on the thread that went and on the copy', () => {
    const { f, b } = marked()
    const out = moveThreadOut(f, b, { task: 'orchard-team', title: 'Orchard team' }, NODE, at(250))
    expect(out.thread.turnWrites).toEqual(MARKS)
    expect(out.file.threads.find((t) => t.id === b)!.turnWrites).toEqual(MARKS)
  })
})

/**
 * Every exported function of the model that takes a thread out of its place, by name: the case above
 * that pins its marks, or why it needs none.
 */
const WAYS: Record<string, string> = {
  mergeThreads: 'case: on the kept thread, with and without a record',
  moveThreadOut: 'case: with the thread, and on the copy it leaves',
  relocateThreadOut: 'case: with the thread (a pointer stays)',
  moveThreadIn: 'case: the thread arrives with them',
  moveStands: 'none: only which node a thread came from by its last move, read as it comes back; it moves nothing',
  splitThreadMessage: 'none: the source keeps its marks; the new thread holds a message no turn wrote yet',
  splitMessageInto: 'none of its own: it carries one message on through mergeThreads with no record (case)',
  sweepClosed: 'none: a closed thread past its week goes with its marks; a merge already put them on the thread it kept',
}

describe('the ways a thread leaves its place are the listed ones', () => {
  it('every exported merge, move, relocate, split or sweep of threads-model.ts is listed with where the marks go', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/core/org/threads-model.ts'), 'utf8')
    const found = [...src.matchAll(/^export function ((?:merge|move|relocate|split|sweep)[A-Z]\w*)/gm)].map((m) => m[1]!)
    expect(found.sort()).toEqual(Object.keys(WAYS).sort())
  })
})
