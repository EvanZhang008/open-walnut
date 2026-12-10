/**
 * A thread that leaves its place keeps its turn marks reachable (experiment reply_turn_threads,
 * src/core/org/turn-wrote.ts): a reply that listed the thread must still list where it went
 * (2026-12-10: a merge rebuilt the merged thread as a record without its marks, and every earlier
 * reply lost its line). Two parts:
 *
 *   1. every way the model leaves a stub in a thread's place (a merge's record, a move's pointer or
 *      copy): the marks the thread had are on the stub, or on the thread that went on;
 *   2. the places that build a thread with no message (`messages: []`) are counted from the source
 *      of src/core/org, each listed here with where its marks are. A new one fails until it is
 *      listed, so whoever adds it says what happens to the marks of the thread it stands for.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  emptyThreads, fileMessage, mergeThreads, moveThreadIn, moveThreadOut, relocateThreadOut, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import type { TurnWrite } from '../../../src/core/org/turn-write-mark.js'

const TASK = 'orchard-stub-marks'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const MARKS: TurnWrite[] = [{ sid: 'sess-orchard', at: at(245), row: 'msg-posts' }, { sid: 'sess-orchard', at: at(246), op: 'thread_update', call: 'oc-posts' }]

/** Two threads of his; the second carries the marks of the turns that wrote it. */
function marked(): { f: ThreadsFile; a: string; b: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'the orchard fence leans to the north', via: 'chat', at: at(0) })
  const second = fileMessage(one.file, { text: 'the pear tree by the gate has canker', via: 'chat', at: at(240) })
  const b = second.thread.id
  return { f: { ...second.file, threads: second.file.threads.map((t) => (t.id === b ? { ...t, turnWrites: MARKS } : t)) }, a: one.thread.id, b }
}

describe('a thread that leaves its place keeps its turn marks', () => {
  it('a merge: the marks stay on the record it leaves', () => {
    const { f, a, b } = marked()
    const merged = mergeThreads(f, b, a, NODE, at(250)).file
    expect(merged.threads.find((t) => t.id === b)!.turnWrites).toEqual(MARKS)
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
 * Where a thread is built with no message, by file: how many places, and what holds for the marks.
 * A count that moved: read the new place, keep the marks reachable when it stands for a thread that
 * had some (as the cases above pin), then correct the count.
 */
const EMPTY_THREADS: Record<string, { places: number; marks: string }> = {
  'choice-thread-model.ts': { places: 1, marks: 'a new thread for a choice: none yet' },
  'letter-thread-model.ts': { places: 1, marks: 'a new thread for a letter: none yet' },
  'line-threads.ts': { places: 1, marks: 'a new thread a card line opens: none yet' },
  'reflection/candidates.ts': { places: 2, marks: 'a reflection candidate\'s list, not a thread' },
  'thread-answered-check.ts': { places: 1, marks: 'a verdict\'s list, not a thread' },
  'thread-merged-record.ts': { places: 2, marks: 'the record keeps them (mergedRecord), and reads them back (normalizeMergedRecord)' },
  'thread-one-matter-check.ts': { places: 1, marks: 'a thread tried in memory, never stored' },
  'thread-requests-replies.ts': { places: 1, marks: 'the base of a thread made in this write: none yet' },
  'thread-view.ts': { places: 2, marks: 'entries of the view, not threads' },
  'threads-db.ts': { places: 1, marks: 'the stored body beside its message rows: every other field kept' },
  'threads-model.ts': { places: 3, marks: 'a pointer read back keeps the rest; a move\'s pointer (the marks go with the thread); a new thread' },
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
}

describe('the places that build a thread with no message are the listed ones', () => {
  it('each file of src/core/org holds as many as listed, and no other file holds one', () => {
    const root = path.resolve(__dirname, '../../../src/core/org')
    const found: Record<string, number> = {}
    for (const file of sources(root)) {
      const n = fs.readFileSync(file, 'utf8').split('\n').filter((l) => /\bmessages: \[\]/.test(l)).length
      if (n) found[path.relative(root, file)] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(EMPTY_THREADS).map(([file, v]) => [file, v.places])))
  })
})
