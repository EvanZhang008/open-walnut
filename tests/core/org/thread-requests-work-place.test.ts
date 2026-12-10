/**
 * A result of work he asked in request #n, arriving in a later turn that answered no message of his
 * on that thread and whose line named no place (no continues), is filed under #n, the request whose
 * work it carries on, never under whatever request of his is newest (thread-requests-replies.ts
 * workCarriedOn; threads_reply_said).
 *
 * QA 2026-12-10, a real session with threads_reply_said on: a background job started for #1 (the
 * line said working), then his other messages joined that thread (#2 asked and answered, a #4 merged
 * in with no reply); the job's result came in a turn started by the job's notice, with no continues,
 * and was filed under his newest request. Rebuilt with invented garden data, through the store's own
 * write layer in the order a turn's end writes (the line's state and description, then the part
 * under his message when the turn answered one).
 *
 * The class: holding words or news while the work goes on (working, update) on a request with no
 * answer after them is work left open; the newest such request takes the words; with none left open,
 * or with the switch off, or in a turn that answered a message of his there, today's place.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model'
import { requestsOf } from '../../../src/core/org/thread-requests'
import type { SaidLine } from '../../../src/core/org/reply-said'
import { ask, at, file, get, part, put, T, write } from '../../helpers/said-replaced-shapes'

const shape = (f: ThreadsFile) => requestsOf(get(f) as never).map((r) => ({ no: r.no, replies: r.replies.map((x) => `${x.name}:${x.kind}`) }))
const said = (kind: SaidLine['kind'], extra: Partial<SaidLine> = {}): SaidLine => ({ thread: T, kind, ...extra })
const STATE = { working: 'working', update: 'working', answer: 'answered', ask: 'needs' } as const
/** The line's write: its state and the reply's words as the description. */
const line = (text: string, sec: number, kind: SaidLine['kind']) => (f: ThreadsFile) =>
  put(f, { ...get(f), state: STATE[kind], reply: text, replyAt: at(sec), replyIs: 'reply' } as OrgThread)
/** One turn's end: the line, then the part under his message when the turn answered one there. */
function turn(f: ThreadsFile, text: string, sec: number, s: SaidLine | null, under?: string): ThreadsFile {
  f = write(f, line(text, sec + 0.2, s?.kind ?? 'answer'), sec + 0.2, s ? [s] : undefined)
  return under ? write(f, part(under, text, sec), sec + 0.4, s ? [s] : undefined) : f
}

const STARTED = 'Started the soil pH scan in the background; it takes about two minutes.'
const MULCH = 'Keep the mulch about 5 centimetres deep, a hand away from the stems.'
const RESULT = 'The soil pH scan is done: bed 3 reads 6.4, slightly acid, fine for tomatoes.'

/** #1: a background job started (working); #2 on the same thread, asked and answered while it runs. */
function jobThenAsked(): ThreadsFile {
  let f = write(file([]), ask('tm-w00001', 0, 'Run the soil pH scan in the background and tell me the pH of bed 3.'), 0)
  f = turn(f, STARTED, 5, said('working'), 'tm-w00001')
  f = write(f, ask('tm-w00002', 20, 'While it runs: how deep should the mulch be?'), 20)
  return turn(f, MULCH, 25, said('answer'), 'tm-w00002')
}

describe('a later result with no place named is filed under the request whose work it carries on', () => {
  it('the job\'s result goes under #1, the request that started it; #2 keeps only its own answer (before the fix: under #2)', () => {
    const f = turn(jobThenAsked(), RESULT, 140, said('answer', { answeredNone: true }))
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1:working', 'A2:answer'] }, { no: 2, replies: ['B1:answer'] }])
  })

  it('QA\'s shape: his newest request holds no reply at all (a message joined by a merge line), the result still goes under #1', () => {
    let f = write(file([]), ask('tm-w00011', 0, 'Work out the litres the shed roof collects and run the barrel check in the background.'), 0)
    f = turn(f, 'About 600 litres from 15 mm of rain; the barrel check is running in the background.', 5, said('update'), 'tm-w00011')
    f = write(f, ask('tm-w00012', 30, 'Will the check also look at the overflow pipe?'), 30)
    f = turn(f, RESULT, 140, said('answer', { answeredNone: true }))
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1:update', 'A2:answer'] }, { no: 2, replies: [] }])
  })

  it('news while the work goes on is filed the same way, and so is the result after it', () => {
    let f = turn(jobThenAsked(), 'Half of the beds are scanned: bed 1 reads 6.8, bed 2 reads 7.1.', 80, said('update', { answeredNone: true }))
    f = turn(f, RESULT, 140, said('answer', { answeredNone: true }))
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1:working', 'A2:update', 'A3:answer'] }, { no: 2, replies: ['B1:answer'] }])
  })

  it('two jobs left open: each result lands on one of the two open works, never on a request with none', () => {
    let f = write(file([]), ask('tm-w00021', 0, 'Run the soil pH scan in the background.'), 0)
    f = turn(f, STARTED, 5, said('working'), 'tm-w00021')
    f = write(f, ask('tm-w00022', 20, 'And run the drip line pressure test in the background too.'), 20)
    f = turn(f, 'Started the drip line pressure test in the background as well.', 25, said('working'), 'tm-w00022')
    f = turn(f, RESULT, 140, said('answer', { answeredNone: true }))
    f = turn(f, 'The drip line pressure test is done: 1.9 bar on every section, no leak.', 200, said('answer', { answeredNone: true }))
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1:working', 'A2:answer'] }, { no: 2, replies: ['B1:working', 'B2:answer'] }])
  })

  it('an old request left on holding words is not the work: the result goes to the work started last', () => {
    let f = write(file([]), ask('tm-w00031', 0, 'Look at why the roses drop their leaves.'), 0)
    f = turn(f, 'Looking at the rose leaves now.', 5, said('working'), 'tm-w00031')
    f = write(f, ask('tm-w00032', 600, 'How deep should the mulch be?'), 600)
    f = turn(f, MULCH, 605, said('answer'), 'tm-w00032')
    f = write(f, ask('tm-w00033', 900, 'Run the soil pH scan in the background and tell me the pH of bed 3.'), 900)
    f = turn(f, STARTED, 905, said('working'), 'tm-w00033')
    f = turn(f, RESULT, 1040, said('answer', { answeredNone: true }))
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1:working'] }, { no: 2, replies: ['B1:answer'] }, { no: 3, replies: ['C1:working', 'C2:answer'] }])
  })

  it('a work left open whose answer never came, then #2 asked and answered hours later: a late result still goes under #1 (review r1, M2: chosen, no time limit)', () => {
    // Nothing but the open work names a place for words that answer none of his messages; a time limit
    // would file a slow job's result under a request that has its answer already. The switch is off by
    // default, and QA's real-session rerun judges this choice.
    let f = write(file([]), ask('tm-w00041', 0, 'Run the soil pH scan in the background and tell me the pH of bed 3.'), 0)
    f = turn(f, STARTED, 5, said('working'), 'tm-w00041')
    f = write(f, ask('tm-w00042', 3 * 3600, 'How deep should the mulch be?'), 3 * 3600)
    f = turn(f, MULCH, 3 * 3600 + 5, said('answer'), 'tm-w00042')
    f = turn(f, RESULT, 3 * 3600 + 60, said('answer', { answeredNone: true }))
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1:working', 'A2:answer'] }, { no: 2, replies: ['B1:answer'] }])
  })

  it('no work left open there: under his newest request, as before', () => {
    const answered = turn(jobThenAsked(), RESULT, 140, said('answer', { answeredNone: true }))
    const f = turn(answered, 'One more note: the scan also logged 18 degrees in the soil at 10 cm.', 300, said('answer', { answeredNone: true }))
    expect(shape(f).at(-1)).toEqual({ no: 2, replies: ['B1:answer', 'B2:answer'] })
  })

  it('a turn that answered a message of his there files by today\'s rule: under his newest request', () => {
    let f = write(jobThenAsked(), ask('tm-w00003', 130, 'Is the scan done yet?'), 130)
    f = turn(f, RESULT, 140, said('answer'), 'tm-w00003')
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1:working'] }, { no: 2, replies: ['B1:answer'] }, { no: 3, replies: ['C1:answer'] }])
  })

  it('a line that named its place keeps it, and the switch off (no line word) files under his newest request', () => {
    const named = turn(jobThenAsked(), RESULT, 140, said('answer', { answeredNone: true, reqs: [2] }))
    expect(shape(named).at(-1)!.replies).toContain('B2:answer')
    const off = turn(jobThenAsked(), RESULT, 140, null)
    expect(shape(off)).toEqual([{ no: 1, replies: ['A1:working'] }, { no: 2, replies: ['B1:answer', 'B2:answer'] }])
  })
})
