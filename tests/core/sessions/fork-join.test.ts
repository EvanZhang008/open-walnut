/**
 * A fork's ancestors and its own rows are joined by one rule (src/core/sessions/fork-join.ts).
 *
 * The shapes here are the ones real forks have (read from the rows of 70 forks, 2026-12-23):
 * the fork's transcript opens with the queue line of its first message, then the copy the CLI
 * made of what it resumed (from the source's last compaction on, without the source's queue
 * lines and without replies its chain dropped), then the fork's own rows; the source goes on
 * after the fork. The last test walks made-up shapes of every such kind and holds the rule to
 * what it promises: no row and no message twice, nothing the source shows up to the fork's last
 * copied row left out, nothing of after it shown, the fork's rows in their order.
 */
import { describe, expect, it } from 'vitest'
import { forkBeganAt, forkFirstRow, forkReadPoints, joinFork, type ForkRow } from '../../../src/core/sessions/fork-join.js'
import { inheritedRows, joinForkPrefix, type ChainRead } from '../../../src/core/sessions/fork-prefix.js'
import { lastRowKeptByRewind, REWIND_KEEPS_NO_ROW } from '../../../src/core/sessions/session-rewind.js'
import { parseSessionMessages } from '../../../src/core/history-parse.js'

const T0 = Date.UTC(2026, 11, 23, 10, 0, 0)
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString()
/** A row; `t` is seconds on one clock, `said` its words (a user row's words default to its id). */
const row = (msgId: string, t: number, o: { role?: string; said?: string; lineUuid?: string; injected?: boolean } = {}): ForkRow => {
  const role = o.role ?? (msgId.startsWith('u') || msgId.startsWith('queue-') ? 'user' : 'assistant')
  return {
    msgId, role, timestamp: at(t), text: o.said ?? (role === 'user' ? `words of ${msgId}` : ''),
    ...(o.lineUuid ? { lineUuid: o.lineUuid } : {}), ...(o.injected ? { injected: true } : {}),
  }
}
const join = (earlier: readonly ForkRow[], later: readonly ForkRow[]): ForkRow[] => [...earlier, ...later]
const ids = (rows: readonly ForkRow[]): string[] => rows.map((m) => m.msgId!)
const joined = (inherited: ForkRow[], own: ForkRow[], o: { window?: boolean; page?: boolean; next?: string; nextTime?: string } = {}) => {
  const out = joinFork(inherited, own, { join, ...o })
  // `earlier` only when the join says it, so every shape below also says that the others do not.
  return { ids: ids(out.messages), boundary: out.forkBoundaryIndex, ...('earlierInSource' in out ? { earlier: out.earlierInSource } : {}) }
}

/** The source's rows are written in seconds 1 to 4; the fork's own from second 105 on. */
const source = [row('u1', 1), row('a1', 2), row('u2', 3), row('a2', 4)]

describe('a fork with nothing of its sources in its own rows', () => {
  it('shows its own rows alone when nothing is inherited, with no boundary', () => {
    const own = [row('u9', 110)]
    const out = joinFork([], own, { join })
    expect(out.messages).toBe(own)
    expect(out.forkBoundaryIndex).toBeUndefined()
    expect(out.earlierInSource, 'nothing was inherited: there is no earlier part to name').toBeUndefined()
  })

  it('shows all it inherits until its first turn, the boundary at the end', () => {
    expect(joined(source, [])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2'], boundary: 4 })
  })

  it('shows all it inherits and then its rows when it copied none (a conversation carried as text)', () => {
    expect(joined(source, [row('u9', 110), row('a9', 111)])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u9', 'a9'], boundary: 4 })
  })

  it('shows nothing its source wrote after the fork\'s first row: the source went on, and no id says where the fork left it', () => {
    // 2026-12-24: 27 of 70 forks showed, above their own first message, what their source wrote weeks later.
    const wentOn = [...source, row('u5', 200), row('a5', 201)]
    expect(joined(wentOn, [row('u9', 110), row('a9', 111)])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u9', 'a9'], boundary: 4 })
  })

  it('a source read as a later stretch that began after the fork was made: the fork\'s rows alone, with no boundary, and the join says the earlier part is in the source', () => {
    const stretch = [row('u5', 200), row('a5', 201), row('u6', 300)]
    const own = [row('u9', 110), row('a9', 111)]
    const out = joinFork(stretch, own, { join })
    expect(out.messages).toBe(own)
    expect(out.forkBoundaryIndex).toBeUndefined()
    expect(out.earlierInSource).toBe(true)
    // One row of the source older than the fork is an earlier part shown: a boundary, and no such word.
    expect(joined([row('x3', 104), ...stretch], own)).toEqual({ ids: ['x3', 'u9', 'a9'], boundary: 1 })
  })

  it('the fork\'s first row is its clock, whatever it is: a line it queued, or the oldest row of a copy the stretch does not reach', () => {
    const stretch = [row('x3', 104), row('u5', 200)]
    // Queued at 105, before the CLI wrote anything: what the source wrote up to then stays.
    expect(joined(stretch, [row('queue-first', 105), row('u9', 110)])).toEqual({ ids: ['x3', 'queue-first', 'u9'], boundary: 1 })
    // A copy that starts at second 1 and ends before the stretch begins: nothing of the stretch is the fork's.
    expect(joined(stretch, [row('u1', 1), row('a1', 2), row('u9', 110)])).toEqual({ ids: ['u1', 'a1', 'u9'], boundary: undefined, earlier: true })
  })

  it('lines the fork queued above its copy are not its clock: the copy below them began long before', () => {
    // The shape most forks have: the queue line of the first message, the copy, the fork's turns.
    const stretch = [row('x3', 104), row('u5', 200)]
    const own = [row('queue-first', 105), row('u1', 1), row('a1', 2), row('u9', 110)]
    expect(joined(stretch, own)).toEqual({ ids: ['queue-first', 'u1', 'a1', 'u9'], boundary: undefined, earlier: true })
    // Two lines queued, then the copy.
    expect(joined(stretch, [row('queue-first', 105), row('queue-second', 106), row('u1', 1), row('u9', 110)]).ids).toEqual(['queue-first', 'queue-second', 'u1', 'u9'])
    // A queue line that is the fork's oldest row is its clock (no copy below it).
    expect(joined(stretch, [row('queue-first', 105), row('queue-second', 106)])).toEqual({ ids: ['x3', 'queue-first', 'queue-second'], boundary: 1 })
  })

  it('a copy that begins with messages of the user\'s is the copy still: only the sends above the first older row were queued above it', () => {
    // 2026-12-24: every leading message of the user's counted as a line queued above the copy, so a copy
    // that began with one (the source's first prompt, a message taken mid-turn) lent its place to the
    // row after it, and the clock read the queued line's time: a row the source wrote later was shown.
    const stretch = [row('x3', 4.7), row('u5', 200)]
    const taken = row('d3', 4.5, { role: 'user', said: 'taken mid-turn' })
    expect(joined(stretch, [row('queue-first', 105), taken, row('a9', 110)])).toEqual({ ids: ['queue-first', 'd3', 'a9'], boundary: undefined, earlier: true })
    expect(joined(stretch, [row('queue-first', 105), taken, row('u4', 4.6), row('a9', 110)])).toEqual({ ids: ['queue-first', 'd3', 'u4', 'a9'], boundary: undefined, earlier: true })
    // The same for a first send under an id of its own.
    expect(joined(stretch, [row('u9', 105), taken, row('u4', 4.6), row('a9', 110)])).toEqual({ ids: ['u9', 'd3', 'u4', 'a9'], boundary: undefined, earlier: true })
    // No line above it: the copy's first message is the fork's first row.
    expect(joined(stretch, [taken, row('u4', 4.6), row('a9', 110)])).toEqual({ ids: ['d3', 'u4', 'a9'], boundary: undefined, earlier: true })
    expect(joined([row('x1', 4.4), ...stretch], [taken, row('u4', 4.6), row('a9', 110)])).toEqual({ ids: ['x1', 'd3', 'u4', 'a9'], boundary: 1 })
  })

  it('an older page that holds no row of the fork takes its clock from the row its reader holds next', () => {
    // 2026-12-24 (review): "Load earlier" at the fork's first row asked for a page with no row, and
    // the page brought back every row the first read had left out.
    const stretch = [row('x3', 104), row('u5', 200), row('a5', 201)]
    expect(joined(stretch, [], { page: true, next: 'u9', nextTime: at(110) })).toEqual({ ids: ['x3'], boundary: 1 })
    expect(joined([row('u5', 200)], [], { page: true, next: 'u9', nextTime: at(110) })).toEqual({ ids: [], boundary: undefined, earlier: true })
    // A reader that names no time gets what it got before.
    expect(joined(stretch, [], { page: true })).toEqual({ ids: ['x3', 'u5', 'a5'], boundary: 3 })
  })

  it('a row that reaches the join with no time stays, on either side (a parsed line always has one: the next test)', () => {
    const untimed: ForkRow = { msgId: 'n1', role: 'system', text: '' }
    expect(joined([untimed, row('u5', 200)], [row('u9', 110)])).toEqual({ ids: ['n1', 'u9'], boundary: 1 })
    expect(joined([row('u5', 200)], [{ msgId: 'n2', role: 'user', text: 'no clock' }])).toEqual({ ids: ['u5', 'n2'], boundary: 1 })
    expect(joined([{ ...untimed, timestamp: 'no time' }, row('u5', 200)], [row('u9', 110)])).toEqual({ ids: ['n1', 'u9'], boundary: 1 })
  })

  it('known gap: a source line written with no time is stamped by the parser with the time it is read, so it goes', () => {
    const line = (uuid: string, said: string, timestamp?: string) => JSON.stringify({ type: 'user', uuid, sessionId: 's', ...(timestamp ? { timestamp } : {}), message: { role: 'user', content: said } })
    const parse = (...lines: string[]) => parseSessionMessages(`${lines.join('\n')}\n`)
    // Both lines were written before the fork began; the fork's own is a minute old.
    const before = new Date(Date.now() - 120_000).toISOString()
    const out = joinForkPrefix(parse(line('n1', 'no time'), line('n2', 'timed', before)), parse(line('f1', 'fork', new Date(Date.now() - 60_000).toISOString())))
    expect(out.messages.map((m) => m.text)).toEqual(['timed', 'fork'])
  })
})

describe('a fork that copied its source', () => {
  it('is not given the source twice, and its rows are returned as they are', () => {
    const own = [...source, row('u9', 110), row('a9', 111)]
    const out = joinFork(source, own, { join })
    expect(out.messages).toBe(own)
    expect(out.forkBoundaryIndex).toBe(4)
  })

  it('does not show what its source wrote after the fork, and still says where its own part begins', () => {
    // 2026-12-23: with the source's last rows not in the copy, no boundary was found at all.
    const wentOn = [...source, row('u3', 200), row('a3', 201)]
    expect(joined(wentOn, [...source, row('u9', 110)])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u9'], boundary: 4 })
  })

  it('a source that was compacted and went on: its history once, then the copy, without its later turns', () => {
    // The copy starts at the compaction (c1) with the rows it kept (u2, a2), in the CLI's order.
    // 2026-12-23: neither test for a copy matched, so the source was shown whole (u3, a3 too) and
    // the copy after it: u2, a2 and c1 twice.
    const compacted = [row('u1', 1), row('a1', 2), row('u2', 3), row('a2', 4), row('c1', 5, { role: 'system' }), row('u3', 200), row('a3', 201)]
    const own = [row('c1', 5, { role: 'system' }), row('u2', 3), row('a2', 4), row('u9', 110), row('a9', 111)]
    expect(joined(compacted, own)).toEqual({ ids: ['u1', 'a1', 'c1', 'u2', 'a2', 'u9', 'a9'], boundary: 5 })
  })
})

describe('what the source shows and the copy leaves out', () => {
  it('a message taken mid-turn, shown at its queue line, stays after the row it followed', () => {
    const shown = [row('u1', 1), row('a1', 2), row('queue-1', 3), row('a2', 4)]
    const own = [row('u1', 1), row('a1', 2), row('a2', 4), row('u9', 110)]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'a1', 'queue-1', 'a2', 'u9'], boundary: 4 })
  })

  it('replies the CLI\'s chain dropped stay where the source shows them', () => {
    // The chain went from a1 to the error line e1 and on to u2; a2..a4 were written between.
    const shown = [row('u1', 1), row('a1', 2), row('a2', 3), row('a3', 4), row('a4', 5), row('e1', 2, { role: 'system' }), row('u2', 50), row('b1', 51)]
    const own = [row('u1', 1), row('a1', 2), row('e1', 2, { role: 'system' }), row('u2', 50), row('b1', 51), row('u9', 110)]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'a1', 'a2', 'a3', 'a4', 'e1', 'u2', 'b1', 'u9'], boundary: 8 })
  })
})

describe('where a row the copy lacks goes', () => {
  it('after the furthest row copied before it: a compaction\'s kept rows stand after it in the copy, before it in the source', () => {
    // 2026-12-24: placed after the row before it in the source (c1), queue-x read as sent before u2 and a2.
    const shown = [row('u1', 1), row('a1', 2), row('u2', 3), row('a2', 4), row('c1', 5, { role: 'system' }), row('queue-x', 6), row('a3', 7)]
    const own = [row('c1', 5, { role: 'system' }), row('u2', 3), row('a2', 4), row('a3', 7), row('u9', 110)]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'a1', 'c1', 'u2', 'a2', 'queue-x', 'a3', 'u9'], boundary: 7 })
  })
})

describe('one message under two ids is one row', () => {
  it('a queue line of the source and the line of the copy with its words', () => {
    const shown = [row('u1', 1), row('a1', 2), row('queue-1', 3, { said: 'do the other one' }), row('a2', 4)]
    const own = [row('u1', 1), row('a1', 2), row('d1', 3, { role: 'user', said: 'do the other one' }), row('a2', 4), row('u9', 110)]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'a1', 'd1', 'a2', 'u9'], boundary: 4 })
    // The same words twice in the source are two messages: the copy's one line answers for one.
    const twice = [row('u1', 1), row('queue-1', 2, { said: 'go on' }), row('a1', 3), row('queue-2', 4, { said: 'go on' }), row('a2', 5)]
    const one = [row('u1', 1), row('d1', 2, { role: 'user', said: 'go on' }), row('a1', 3), row('a2', 5), row('u9', 110)]
    expect(joined(twice, one).ids).toEqual(['u1', 'd1', 'a1', 'queue-2', 'a2', 'u9'])
  })

  it('only a queue line: two ordinary messages with the same words are two messages', () => {
    const shown = [row('u1', 1), row('a1', 2), row('x1', 3, { role: 'user', said: 'go on' }), row('a2', 4)]
    const own = [row('u1', 1), row('a1', 2), row('d1', 3, { role: 'user', said: 'go on' }), row('a2', 4), row('u9', 110)]
    expect(joined(shown, own).ids).toEqual(['u1', 'a1', 'x1', 'd1', 'a2', 'u9'])
  })

  it('a line of the copy answers only for a queue line that is no newer than it', () => {
    // The source is read as a later stretch; the copy holds an older "continue" (d3) that stretch
    // does not show. 2026-12-24: d3 answered for queue-7, a message sent 49 seconds after it.
    const stretch = [row('u50', 50), row('a50', 51), row('queue-7', 52, { said: 'continue' }), row('a51', 53), row('u60', 60), row('a60', 61)]
    const own = [row('u1', 1), row('a1', 2), row('d3', 3, { role: 'user', said: 'continue' }), row('a3', 4), row('u50', 50), row('a50', 51), row('a51', 53), row('u9', 110)]
    expect(joined(stretch, own)).toEqual({ ids: ['u1', 'a1', 'd3', 'a3', 'u50', 'a50', 'queue-7', 'a51', 'u9'], boundary: 8 })
    // Clocks that say nothing hold nothing back.
    const untimed = (m: ForkRow): ForkRow => ({ ...m, timestamp: undefined })
    const shown = [row('u1', 1), row('a1', 2), untimed(row('queue-1', 3, { said: 'do the other one' })), row('a2', 4)]
    const copy = [row('u1', 1), row('a1', 2), untimed(row('d1', 3, { role: 'user', said: 'do the other one' })), row('a2', 4), row('u9', 110)]
    expect(joined(shown, copy).ids).toEqual(['u1', 'a1', 'd1', 'a2', 'u9'])
  })

  it('a queue line above the copy whose message the copy holds (a compaction came between the two)', () => {
    const shown = [row('u1', 1), row('a1', 2), row('queue-1', 3, { said: 'and the shelf' }), row('c1', 4, { role: 'system' }), row('a2', 5)]
    const own = [row('c1', 4, { role: 'system' }), row('d1', 4, { role: 'user', said: 'and the shelf' }), row('a2', 5), row('u9', 110)]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'a1', 'c1', 'd1', 'a2', 'u9'], boundary: 5 })
  })

  it('a send the CLI drained into one line with the next: the copy holds that line whole', () => {
    // The source's queue lines split the line d1 into one row per send (s1 names its line); the copy has no queue lines.
    const shown = [row('u1', 1), row('a1', 2), row('s1', 3, { role: 'user', said: 'first', lineUuid: 'd1' }), row('d1', 3, { role: 'user', said: 'second' }), row('a2', 4)]
    const own = [row('u1', 1), row('a1', 2), row('d1', 3, { role: 'user', said: 'first\nsecond' }), row('a2', 4), row('u9', 110)]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'a1', 'd1', 'a2', 'u9'], boundary: 4 })
    // The same when the copy begins with that line.
    expect(joined(shown, own.slice(2))).toEqual({ ids: ['u1', 'a1', 'd1', 'a2', 'u9'], boundary: 4 })
  })
})

describe('nothing a source holds after the fork\'s last copied row is the fork\'s', () => {
  it('a row the source wrote before the fork was made and the fork did not copy', () => {
    const shown = [...source, row('s1', 90, { role: 'system' }), row('u3', 200), row('a3', 201)]
    expect(joined(shown, [...source, row('u9', 110)])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u9'], boundary: 4 })
  })

  it('the turns a fork took back in place do not come back from its source', () => {
    // The fork copied all four rows, then went back to before u2 and went on: its rows no longer hold u2 and a2.
    expect(joined(source, [row('u1', 1), row('a1', 2), row('u10', 120), row('a10', 121)])).toEqual({ ids: ['u1', 'a1', 'u10', 'a10'], boundary: 2 })
  })

  it('nor the turns a rewind\'s copy left behind, when nothing cut them from what it inherits', () => {
    // A row made before rewind points named their row: the source is handed over whole.
    expect(joined(source, [row('u1', 1), row('a1', 2), row('u9', 110), row('a9', 111)]).ids).toEqual(['u1', 'a1', 'u9', 'a9'])
  })

  it('nor a message that still waits in the source', () => {
    const shown = [...source, row('queue-7', 90, { said: 'when you are done' })]
    expect(joined(shown, [...source, row('u9', 110)]).ids).toEqual(['u1', 'a1', 'u2', 'a2', 'u9'])
    // Nor the queue line of a message the fork holds as the line that delivered it, past its last shared row.
    const edge = [...source, row('queue-7', 5, { said: 'one more' })]
    expect(joined(edge, [...source, row('d7', 6, { role: 'user', said: 'one more' }), row('u9', 110)]).ids).toEqual(['u1', 'a1', 'u2', 'a2', 'd7', 'u9'])
  })
})

describe('the fork\'s first message, queued before the CLI writes the copy', () => {
  it('is shown once, where it was delivered, never above the copy', () => {
    const own = [row('queue-9', 105, { said: 'now try it my way' }), ...source, row('u9', 106, { said: 'now try it my way' }), row('a9', 111)]
    expect(joined(source, own)).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u9', 'a9'], boundary: 4 })
  })

  it('opens the fork\'s own part when no delivered line holds it', () => {
    const own = [row('queue-9', 105, { said: 'now try it my way' }), ...source, row('a9', 111)]
    expect(joined(source, own)).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'queue-9', 'a9'], boundary: 4 })
  })

  it('two lines it queued, drained into one line, are that one message', () => {
    const two = [row('queue-8', 105, { said: 'now try it my way' }), row('queue-9', 105.5, { said: 'and keep the old one' })]
    const drained = [...two, ...source, row('u9', 106, { said: 'now try it my way\nand keep the old one' }), row('a9', 111)]
    expect(joined(source, drained)).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u9', 'a9'], boundary: 4 })
    // Only the second was delivered: the first opens the own part.
    const one = [...two, ...source, row('u9', 106, { said: 'and keep the old one' }), row('a9', 111)]
    expect(joined(source, one)).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'queue-8', 'u9', 'a9'], boundary: 4 })
  })

  it('is compared with the first message of the fork\'s own part only: the same words sent later are another message', () => {
    const own = [row('queue-9', 105, { said: 'again' }), ...source, row('u9', 110, { said: 'something else' }), row('a9', 111), row('u10', 120, { said: 'again' })]
    expect(joined(source, own).ids).toEqual(['u1', 'a1', 'u2', 'a2', 'queue-9', 'u9', 'a9', 'u10'])
    // A line of the CLI's own before the delivered one is nobody's message.
    const withNote = [row('queue-9', 105, { said: 'again' }), ...source, row('u8', 106, { said: 'a note of the CLI', injected: true }), row('u9', 107, { said: 'again' })]
    expect(joined(source, withNote).ids).toEqual(['u1', 'a1', 'u2', 'a2', 'u8', 'u9'])
  })

  it('the copy can end past the last shared row: what is older than the queued line is still the copy', () => {
    // i1 is a line of the copy its source does not show; the fork's own part begins after it.
    const own = [row('queue-9', 105, { said: 'now try it my way' }), ...source, row('i1', 5, { role: 'user', said: 'stopped' }), row('u9', 106, { said: 'now try it my way' })]
    expect(joined(source, own)).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'i1', 'u9'], boundary: 5 })
  })

  it('the lines the CLI adds as the fork starts are the fork\'s, though stamped before its first send was queued', () => {
    // 2026-12-25, two real forks: starting on a turn that was cut, the CLI adds a line of its own
    // and a reply it makes up, stamped a moment before the fork's first send is queued. By the
    // clock alone they were the copy's, and "No response requested." stood above the divider.
    const madeUp: ForkRow = { ...row('n2', 104.9, { said: 'No response requested.' }), model: '<synthetic>' }
    const itsLine = row('u8', 104.9, { said: 'Continue from where you left off.', injected: true })
    const first = row('queue-9', 105, { said: 'now try it my way' })
    const turn = [row('u9', 106, { said: 'now try it my way' }), row('a9', 111)]
    expect(joined(source, [first, ...source, itsLine, madeUp, ...turn])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u8', 'n2', 'u9', 'a9'], boundary: 4 })
    // The made-up reply with no line of the CLI's before it.
    expect(joined(source, [first, ...source, madeUp, ...turn])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'n2', 'u9', 'a9'], boundary: 4 })
    // A line of the copy its source does not show is still the copy's: only the CLI's start lines end it.
    const copyLine = row('i1', 5, { role: 'user', said: 'stopped' })
    expect(joined(source, [first, ...source, copyLine, itsLine, madeUp, ...turn])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'i1', 'u8', 'n2', 'u9', 'a9'], boundary: 5 })
    // A line of the CLI's own with no made-up reply after it says nothing: the clock decides, as before.
    expect(joined(source, [first, ...source, itsLine, ...turn])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u8', 'u9', 'a9'], boundary: 5 })
  })

  it('a reply the CLI made up in the source is a row of the copy like any other', () => {
    const failed: ForkRow = { ...row('n1', 4.5, { said: 'the request failed' }), model: '<synthetic>' }
    const shown = [...source, failed]
    const own = [row('queue-9', 105, { said: 'now try it my way' }), ...shown, row('u9', 106, { said: 'now try it my way' })]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'n1', 'u9'], boundary: 5 })
  })

  it('nor is one the fork\'s start on an older page whose copy goes on past it', () => {
    const inCopy: ForkRow = { ...row('n1', 2.5, { said: 'the request failed' }), model: '<synthetic>' }
    const page = [row('queue-9', 105, { said: 'now try it my way' }), row('u1', 1), row('a1', 2), inCopy]
    expect(joined(source, page, { page: true, next: 'u2', nextTime: at(3) })).toEqual({ ids: ['queue-9', 'u1', 'a1', 'n1'], boundary: undefined })
  })

  it('with nothing queued, a line older than the newest row copied is still the copy', () => {
    // The copy opens with the compaction's line and ends with a row it kept that the source does not show.
    const shown = [row('u1', 1), row('a1', 2), row('c1', 5, { role: 'system' })]
    const own = [row('c1', 5, { role: 'system' }), row('a1', 2), row('i1', 3, { role: 'user', said: 'stopped' }), row('u9', 110)]
    expect(joined(shown, own)).toEqual({ ids: ['u1', 'c1', 'a1', 'i1', 'u9'], boundary: 4 })
  })

  it('stays where it is when the clocks do not say it is newer than the copy', () => {
    const own = [row('queue-9', 3, { said: 'now try it my way' }), ...source, row('u9', 110)]
    const out = joinFork(source, own, { join })
    expect(out.messages).toBe(own)
    expect(out.forkBoundaryIndex).toBe(5)
  })

  it('stays where it is on an older page, which may end before the copy does', () => {
    const page = [row('queue-9', 105, { said: 'now try it my way' }), row('u1', 1), row('a1', 2)]
    expect(joined(source, page, { page: true })).toEqual({ ids: ['queue-9', 'u1', 'a1'], boundary: undefined })
  })
})

describe('a source too long to read whole, read at the fork point', () => {
  // A long source: forty rows (u100, a101, ... a139), compacted at row 20, and it went on long after the
  // fork was made (second 105).
  const long = Array.from({ length: 40 }, (_, i) => row(i % 2 === 0 ? `u${100 + i}` : `a${100 + i}`, i + 1))
  const wentOn = [row('u200', 200), row('a200', 201), row('u300', 300)]
  /** The fork's transcript: the line it queued, its copy (from the source's last compaction on), its own turn. */
  const copy = long.slice(20)
  const own = [row('queue-9', 105, { said: 'now try it my way' }), ...copy, row('u9', 106, { said: 'now try it my way' }), row('a9', 111)]
  /** What a read of the source up to `point` answers: its rows stamped before it, the newest `keep` of them. */
  const readUpTo = (rows: readonly ForkRow[], point: string, keep = 12): ForkRow[] => rows.filter((m) => m.timestamp! < point).slice(-keep)

  it('is read up to when the fork was made, the time of the line it queued above its copy; else up to where its copy begins', () => {
    expect(forkReadPoints(own)).toEqual([at(105), at(21)])
    // No line queued above the copy: only where the copy begins.
    expect(forkReadPoints(own.slice(1))).toEqual([at(21)])
    // Only the line it queued so far (the CLI has not written the copy yet).
    expect(forkReadPoints([own[0]!])).toEqual([at(105)])
    // A copy nobody used has no row to read a time from: its source is read as before.
    expect(forkReadPoints([])).toEqual([])
    // A queue line that the clocks do not put after the copy is no such line.
    expect(forkReadPoints([row('queue-9', 3), ...copy])).toEqual([at(3)])
    // A copy that begins with two messages of the user's: the copy begins at the first of them.
    expect(forkReadPoints([own[0]!, row('u118', 19), row('u119', 20), ...copy])).toEqual([at(105), at(19)])
  })

  it('an older page that reached the fork\'s start reads up to where the copy begins, or to the row its reader holds next', () => {
    expect(forkReadPoints(own.slice(0, 6), { page: true, nextTime: at(26) })).toEqual([at(21)])
    // Only the line it queued, or no row at all: the reader's next row says.
    expect(forkReadPoints([own[0]!], { page: true, nextTime: at(21) })).toEqual([at(21)])
    expect(forkReadPoints([], { page: true, nextTime: at(21) })).toEqual([at(21)])
    expect(forkReadPoints([], { page: true })).toEqual([])
  })

  it('the source\'s last rows before the fork was made share their ids with the copy: the first message once, below the divider', () => {
    // 2026-12-24: read as its end, the source shared no row, and the fork showed its own rows in file
    // order: the queued line, the copy, the same message again, with no divider anywhere.
    const part = readUpTo([...long, ...wentOn], forkReadPoints(own)[0]!)
    expect(ids(part)).toEqual(ids(long.slice(28)))
    const out = joined(part, own)
    expect(out.ids).toEqual([...ids(copy), 'u9', 'a9'])
    expect(out.boundary, 'where the fork\'s own part begins').toBe(copy.length)
    expect(out.ids.filter((id) => id === 'queue-9' || id === 'u9')).toEqual(['u9'])
    expect('earlier' in out, 'rows were inherited: no earlier part to name').toBe(false)
    // The list begins with a row of the copy, which the source holds too: the page above it is the source's.
    expect(out.ids[0]).toBe('u120')
    expect(long.some((m) => m.msgId === out.ids[0])).toBe(true)
  })

  it('a row the source wrote after the last one copied and before the fork\'s first send is not shown', () => {
    // The source went on for a moment before the fork queued its line (or its host's clock runs ahead):
    // the read ends at that line's time and holds these rows too.
    const between = [row('u41', 104.2), row('a41', 104.6)]
    const part = readUpTo([...long, ...between, ...wentOn], forkReadPoints(own)[0]!)
    expect(ids(part).slice(-2)).toEqual(['u41', 'a41'])
    const out = joined(part, own)
    expect(out.ids).toEqual([...ids(copy), 'u9', 'a9'])
    expect(out.boundary).toBe(copy.length)
  })

  it('a read that reaches above the copy shows those rows first, and still nothing of after the fork', () => {
    const part = readUpTo([...long, ...wentOn], forkReadPoints(own)[0]!, 30)
    expect(ids(part)).toEqual(ids(long.slice(10)))
    const out = joined(part, own)
    expect(out.ids).toEqual([...ids(long.slice(10, 20)), ...ids(copy), 'u9', 'a9'])
    expect(out.boundary).toBe(10 + copy.length)
  })

  it('a fork with no line queued above its copy: its source up to where the copy begins, then its rows as they are', () => {
    const plain = own.slice(1)
    const part = readUpTo([...long, ...wentOn], forkReadPoints(plain)[0]!)
    expect(ids(part)).toEqual(ids(long.slice(8, 20)))
    expect(joined(part, plain)).toEqual({ ids: [...ids(long.slice(8, 20)), ...ids(plain)], boundary: 12 })
  })

  it('a fork whose first send stands above its copy as a plain user line reads as one that queued it', () => {
    // 2026-12-24: one real fork begins with its first message as a user line under an id of its own,
    // then its copy. Only a queue line counted: its clock read that send's time, and the send stood
    // above the copy, where "Load earlier" then asked for the rows before a row no source holds.
    const sent = [row('u9', 105, { said: 'now try it my way' }), ...copy, row('a9', 111)]
    expect(forkFirstRow(sent), 'the copy\'s first row').toBe(1)
    expect(forkBeganAt(sent)).toBe(Date.parse(at(21)))
    expect(forkReadPoints(sent)).toEqual([at(105), at(21)])
    const out = joined(readUpTo([...long, ...wentOn], forkReadPoints(sent)[0]!), sent)
    expect(out.ids).toEqual([...ids(copy), 'u9', 'a9'])
    expect(out.boundary).toBe(copy.length)
    // Delivered again below its copy: one row.
    const twice = [row('u8', 105, { said: 'now try it my way' }), ...copy, row('u9', 106, { said: 'now try it my way' }), row('a9', 111)]
    expect(joined(readUpTo([...long, ...wentOn], forkReadPoints(twice)[0]!), twice)).toEqual({ ids: [...ids(copy), 'u9', 'a9'], boundary: copy.length })
    // With a source read whole: under everything the source holds before the copy.
    expect(joined([...long, ...wentOn], sent)).toEqual({ ids: [...ids(long), 'u9', 'a9'], boundary: long.length })
    // An older page that holds only that send reads the row its reader holds next, as for a queued line.
    expect(forkReadPoints([sent[0]!], { page: true, nextTime: at(21) })).toEqual([at(21)])
    // A line the CLI wrote for itself (a summary) is no send, and a first message older than the row below it stands where it is.
    expect(forkFirstRow([row('u9', 105, { injected: true }), ...copy])).toBe(0)
    expect(forkFirstRow([row('u9', 20.5), ...copy])).toBe(0)
  })

  it('an older page of a long fork that reached its start: the source up to where the copy begins stands above it', () => {
    const page = own.slice(0, 6)
    const part = readUpTo([...long, ...wentOn], forkReadPoints(page, { page: true, nextTime: at(26) })[0]!)
    // Known gap: on a page the line the fork queued stays where its transcript has it, above the copy.
    expect(joined(part, page, { page: true, nextTime: at(26), next: 'a125' })).toEqual({ ids: [...ids(long.slice(8, 20)), ...ids(page)], boundary: 12 })
  })
})

describe('a source read as a later stretch of its transcript', () => {
  it('rows of the copy above the first shared row stay where they are', () => {
    // 2026-12-23: a fork whose first turn came long after it was made holds copied rows newer
    // than its own start; a rule that went by that start moved u4 and a4 below the copy.
    const stretch = [row('u5', 205), row('a5', 206)]
    const own = [row('u4', 203), row('a4', 204), row('u5', 205), row('a5', 206), row('u9', 310)]
    expect(joined(stretch, own)).toEqual({ ids: ['u4', 'a4', 'u5', 'a5', 'u9'], boundary: 4 })
  })

  it('what it shows before the first shared row goes there, not above rows older than all of it', () => {
    const stretch = [row('queue-5', 204.5, { said: 'while you are at it' }), row('u5', 205), row('a5', 206)]
    const own = [row('u4', 203), row('a4', 204), row('u5', 205), row('a5', 206), row('u9', 310)]
    expect(joined(stretch, own)).toEqual({ ids: ['u4', 'a4', 'queue-5', 'u5', 'a5', 'u9'], boundary: 5 })
    // Read whole, the source's older rows come first, then the copy's own opening rows.
    const whole = [row('u1', 1), row('a1', 2), row('u5', 205), row('a5', 206)]
    const opens = [row('c0', 204, { role: 'system' }), row('u5', 205), row('a5', 206), row('u9', 310)]
    expect(joined(whole, opens)).toEqual({ ids: ['u1', 'a1', 'c0', 'u5', 'a5', 'u9'], boundary: 5 })
  })
})

describe('rows that are a part of the fork\'s transcript', () => {
  it('a window that begins with a copied row takes the inherited row there: it may hold only the end of that reply', () => {
    const whole = { ...row('a1', 2), text: 'the whole reply' }
    const end = { ...row('a1', 2), text: 'reply' }
    const out = joinFork([row('u1', 1), whole, row('u2', 3)], [end, row('u2', 3), row('u9', 110)], { join, window: true })
    expect(ids(out.messages)).toEqual(['u1', 'a1', 'u2', 'u9'])
    expect(out.messages[1]).toBe(whole)
  })

  it('a window that begins with a line drained from two sends keeps that line: a message of the user\'s is never cut', () => {
    // 2026-12-24: the source's row for the last send took the line's place, and the first send was nowhere.
    const shown = [row('u1', 1), row('a1', 2), row('s1', 3, { role: 'user', said: 'first', lineUuid: 'd1' }), row('d1', 3, { role: 'user', said: 'second' }), row('a2', 4)]
    const out = joinFork(shown, [row('d1', 3, { role: 'user', said: 'first\nsecond' }), row('a2', 4), row('u9', 110)], { join, window: true })
    expect(out.messages.map((m) => m.text || m.msgId)).toEqual(['words of u1', 'a1', 'first\nsecond', 'a2', 'words of u9'])
  })

  it('a window that begins after the copy leaves the rows between unread', () => {
    expect(joined(source, [row('u9', 110), row('a9', 111)], { window: true }).ids).toEqual(['u1', 'a1', 'u2', 'a2', 'u9', 'a9'])
  })

  it('an older page that ends inside the copy has no boundary; one that reaches the fork\'s own rows has', () => {
    expect(joined(source, [row('u1', 1), row('a1', 2)], { page: true })).toEqual({ ids: ['u1', 'a1'], boundary: undefined })
    expect(joined(source, [...source, row('u9', 110)], { page: true })).toEqual({ ids: ['u1', 'a1', 'u2', 'a2', 'u9'], boundary: 4 })
    // Read whole, a fork that holds only its copy ends at its boundary.
    expect(joined(source, [...source])).toEqual({ ids: ['u1', 'a1', 'u2', 'a2'], boundary: 4 })
  })

  it('an older page takes nothing of the source past its last shared row, and no boundary while it ends in the copy', () => {
    // The copy goes on (a2, a3) on the page after this one.
    const shown = [row('u1', 1), row('a1', 2), row('queue-1', 3, { said: 'and the shelf' }), row('a2', 4), row('queue-2', 5), row('a3', 6)]
    const page = [row('queue-9', 105, { said: 'now try it my way' }), row('u1', 1), row('a1', 2), row('d1', 3, { role: 'user', said: 'and the shelf' })]
    expect(joined(shown, page, { page: true })).toEqual({ ids: ['queue-9', 'u1', 'a1', 'd1'], boundary: undefined })
  })
})

describe('an older page whose reader names the row it holds next', () => {
  const shown = [row('u1', 1), row('a1', 2), row('queue-1', 3), row('a2', 4), row('u3', 5)]

  it('the copy goes on when that row was copied too: what the fork did not copy between the two closes the page', () => {
    // Without it, queue-1 was on neither page: the next one is not joined with the sources at all.
    expect(joined(shown, [row('u1', 1), row('a1', 2)], { page: true, next: 'a2' })).toEqual({ ids: ['u1', 'a1', 'queue-1'], boundary: undefined })
  })

  it('and the page has no boundary, though it ends on a line of the copy its source does not show', () => {
    const page = [row('u1', 1), row('a1', 2), row('d1', 3, { role: 'user', said: 'stopped' })]
    expect(joined(shown, page, { page: true, next: 'a2' })).toEqual({ ids: ['u1', 'a1', 'queue-1', 'd1'], boundary: undefined })
    // That line answers for the source's queue line with its words.
    const twin = [row('u1', 1), row('a1', 2), row('d1', 3, { role: 'user', said: 'words of queue-1' })]
    expect(joined(shown, twin, { page: true, next: 'a2' })).toEqual({ ids: ['u1', 'a1', 'd1'], boundary: undefined })
  })

  it('a send drained into the line the reader holds next is not shown above it', () => {
    // 2026-12-24: the line was not counted as the copy's, so its first send was shown above it and again in it.
    const drained = [row('u1', 1), row('a1', 2), row('s1', 3, { role: 'user', said: 'first', lineUuid: 'd1' }), row('d1', 3, { role: 'user', said: 'second' }), row('a2', 4)]
    expect(joined(drained, [row('u1', 1), row('a1', 2)], { page: true, next: 'd1' })).toEqual({ ids: ['u1', 'a1'], boundary: undefined })
  })

  it('nothing of the source past the page when the reader holds the fork\'s own rows next', () => {
    expect(joined(shown, [row('u1', 1), row('a1', 2)], { page: true, next: 'u9' })).toEqual({ ids: ['u1', 'a1'], boundary: undefined })
  })
})

describe('a rewind\'s copy of a fork that queued its first message above its copy', () => {
  type Rows = ChainRead['messages']
  const queuedLine = row('queue-9', 105, { said: 'now try it my way' })
  const delivered = [queuedLine, ...source, row('u9', 106, { said: 'now try it my way' }), row('a9', 111)]
  const chain = (own: ForkRow[]): ChainRead[] => [
    { record: { claudeSessionId: 'source' }, messages: source as Rows },
    { record: { claudeSessionId: 'fork' }, messages: own as Rows },
  ]
  const copy = (rewoundAtRowId: string): ChainRead['record'] => ({ claudeSessionId: 'copy', rewoundAtMessageUuid: 'the-line-before', rewoundAtRowId })

  it('back to the first message of the conversation, it keeps no row: the queued line is not a row above it', () => {
    // 2026-12-24: the line was recorded as the last row kept, the join shows it below the copy or
    // not at all, and the copy showed every turn it had taken back.
    expect(lastRowKeptByRewind(delivered as Rows, delivered[1]!)).toBe(REWIND_KEEPS_NO_ROW)
    expect(lastRowKeptByRewind(delivered as Rows, delivered[3]!)).toBe('a1')
  })

  it('a copy that recorded the queued line as its last kept row shows nothing of the turns it took back', async () => {
    expect(ids(await inheritedRows(chain(delivered), copy('queue-9')))).toEqual([])
    // The same when the line was never delivered and opens the fork's own part.
    expect(ids(await inheritedRows(chain([queuedLine, ...source, row('a9', 111)]), copy('queue-9')))).toEqual([])
    // A fork whose source was compacted shows that source above its copy: the copy keeps it.
    const compacted = [row('u0', 0.5), row('a0', 0.7), row('c1', 0.9, { role: 'system' }), ...source]
    const below = [queuedLine, row('c1', 0.9, { role: 'system' }), ...source, row('u9', 106, { said: 'now try it my way' })]
    const read: ChainRead[] = [{ record: { claudeSessionId: 'source' }, messages: compacted as Rows }, { record: { claudeSessionId: 'fork' }, messages: below as Rows }]
    expect(ids(await inheritedRows(read, copy('queue-9')))).toEqual(['u0', 'a0'])
    // Any other row cuts as before.
    expect(ids(await inheritedRows(chain(delivered), copy('a1')))).toEqual(['u1', 'a1'])
  })
})

describe('rows standing for the fork\'s parse keep what that parse could not place', () => {
  const base = { sessionId: 's-1', cwd: '/w', version: '2.1.0' }
  const CARD = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>'
  const line = (uuid: string, t: number, parent: string | null, role: 'user' | 'assistant', body: string, id?: string) => ({
    type: role, uuid, parentUuid: parent, timestamp: at(t), ...base,
    message: role === 'user' ? { role, content: body } : { id, role, content: [{ type: 'text', text: body }] },
  })
  const parse = (lines: object[]) => parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const u0 = line('u-0', 1, null, 'user', 'lay out the beds')
  const a0 = line('a-0', 2, 'u-0', 'assistant', 'Rows along the fence.', 'msg_0')
  const card = line('a-c', 3, 'a-0', 'assistant', CARD, 'msg_c')
  const u1 = line('u-1', 4, 'a-c', 'user', 'and the shelf?')
  const a1 = line('a-1', 5, 'u-1', 'assistant', 'Painting it.', 'msg_1')
  // A message taken mid-turn, as the CLI writes it: its queue lines, and between them the line
  // that hands it to the model, which is on the chain (so a copy holds it, without the queue lines).
  const taken = { type: 'attachment', uuid: 'q-1', parentUuid: 'a-1', isSidechain: false, timestamp: at(6), ...base, attachment: { type: 'queued_command', prompt: 'use the blue one', commandMode: 'prompt', source_uuid: 'src-q-1' } }
  const midTurn = [
    { type: 'queue-operation', operation: 'enqueue', timestamp: at(6), ...base, content: 'use the blue one' },
    taken,
    { type: 'queue-operation', operation: 'remove', timestamp: at(6.5), ...base, content: 'use the blue one' },
  ]
  const a2 = line('a-2', 7, 'q-1', 'assistant', 'Painted.', 'msg_2')
  const own9 = [line('u-9', 110, 'a-2', 'user', 'now the door'), line('a-9', 111, 'u-9', 'assistant', 'Done.', 'msg_9')]

  it('the card lines at the head of the copy go to the reply above it, with rows of the source between the fork\'s', () => {
    // The fork's copy starts at the card line, whose reply (msg_0) only the source holds. Its
    // source is read here without that line, so the lines can only come from the fork's parse.
    const inherited = parse([u0, a0, u1, a1, ...midTurn, a2])
    const own = parse([card, u1, a1, taken, a2, ...own9])
    // The copy's line for the message taken mid-turn draws no row in the fork's own parse.
    expect(own.map((m) => m.msgId)).toEqual(['u-1', 'msg_1', 'msg_2', 'u-9', 'msg_9'])
    const out = joinForkPrefix(inherited, own)
    expect(out.messages.map((m) => m.role === 'user' ? m.text : m.msgId)).toEqual(['lay out the beds', 'msg_0', 'and the shelf?', 'msg_1', 'use the blue one', 'msg_2', 'now the door', 'msg_9'])
    expect(out.forkBoundaryIndex).toBe(6)
    expect(out.messages.find((m) => m.msgId === 'msg_0')!.hidden).toBe(CARD)
    expect(out.messages.filter((m) => m.unsettled).map((m) => m.msgId)).toEqual(['msg_9'])
    // The same hand-over when the fork's rows are joined as they are.
    const plain = joinForkPrefix(parse([u0, a0, u1, a1, taken, a2]), parse([card, u1, a1, taken, a2, ...own9]))
    expect(plain.messages.find((m) => m.msgId === 'msg_0')!.hidden).toBe(CARD)
    expect(plain.messages.filter((m) => m.unsettled).map((m) => m.msgId)).toEqual(['msg_9'])
  })

  it('a row shown at its queue line is named as the join expects', () => {
    // fork-join.ts tells such a row by its id: this fails when the parser names it otherwise.
    const queueRow = parse([u0, a0, u1, a1, ...midTurn, a2]).find((m) => m.text === 'use the blue one')!
    expect(queueRow.msgId).toMatch(/^queue-/)
    expect(queueRow.role).toBe('user')
  })
})

describe('when a fork began (forkBeganAt), as the join and the question about its source read it', () => {
  it('is its first row, past the lines it queued above an older copy', () => {
    const at = (n: number) => Date.parse(row('x', n).timestamp!)
    expect(forkBeganAt([row('u9', 110), row('a9', 111)])).toBe(at(110))
    expect(forkBeganAt([row('queue-1', 120, { said: 'go' }), row('u5', 60), row('a5', 61)])).toBe(at(60))
    // A queued line with nothing older below it is the first row itself.
    expect(forkBeganAt([row('queue-1', 120, { said: 'go' })])).toBe(at(120))
  })

  it('is the row its reader holds next for an older page with none, and unknown when no row says', () => {
    const nextTime = row('x', 110).timestamp
    expect(forkBeganAt([], { page: true, nextTime })).toBe(Date.parse(nextTime!))
    expect(forkBeganAt([row('u1', 40)], { page: true, nextTime })).toBe(Date.parse(row('x', 40).timestamp!))
    expect(forkBeganAt([], { nextTime })).toBeUndefined()
    expect(forkBeganAt([], { page: true, nextTime: 'no time' })).toBeUndefined()
    expect(forkBeganAt([])).toBeUndefined()
  })

  it('that row has a place (forkFirstRow): below it the conversation\'s first message is looked for', () => {
    expect(forkFirstRow([row('u9', 110), row('a9', 111)])).toBe(0)
    // The fork's first sends stand above its copy: the conversation begins below them.
    expect(forkFirstRow([row('queue-1', 120, { said: 'go' }), row('queue-2', 121, { said: 'on' }), row('u5', 60), row('a5', 61)])).toBe(2)
    // A queue line of a session that is no fork is its first row: nothing below it is older.
    expect(forkFirstRow([row('queue-1', 50, { said: 'go' }), row('u5', 60)])).toBe(0)
    // The copy begins at the first row older than the send above it, whatever follows: a copy can
    // begin with messages of the user's (2026-12-24: those were counted as lines above it too).
    expect(forkFirstRow([row('queue-1', 120, { said: 'go' }), row('u5', 60), row('u6', 61), row('a6', 62)])).toBe(1)
    expect(forkFirstRow([row('u9', 120, { said: 'go' }), row('u5', 60), row('u6', 61)])).toBe(1)
    expect(forkFirstRow([row('u5', 60), row('u6', 61), row('a6', 62)])).toBe(0)
    expect(forkFirstRow([{ msgId: 'x', role: 'user', text: 'no time' }, row('u5', 60)])).toBe(1)
    expect(forkFirstRow([])).toBe(-1)
  })
})

describe('every shape a fork can have', () => {
  /** A small deterministic generator, so a failure names its seed. */
  const random = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }

  it('no row twice, nothing up to the last copied row left out, nothing after it shown, each row in its place', () => {
    let joinedByIds = 0
    let joinedByClock = 0
    let leftOut = 0
    for (let seed = 1; seed <= 1500; seed++) {
      const next = random(seed)
      const pick = (n: number): number => Math.floor(next() * n)
      // What the source shows, and the chain the CLI holds of it. Between the chain's rows the
      // source shows queue lines (some with the same few words), dropped replies, the sends of
      // drained lines, and messages the chain holds on a line of its own (a twin).
      const before = 3 + pick(12)
      const shown: ForkRow[] = []
      const chain: ForkRow[] = []
      const twinOf = new Map<string, string>()
      for (let i = 0; i < before; i++) {
        const kind = pick(10)
        if (kind === 0) shown.push(row(`queue-${seed}-${i}`, i + 1, { said: pick(2) ? 'continue' : `mid-turn ${seed} ${i}` }))
        else if (kind === 1) shown.push(row(`x${i}`, i + 1))
        else if (kind === 2) {
          // One line drained from two sends: the source shows two rows, the copy the line whole.
          const lineId = `u${i}`
          shown.push(row(`s${i}`, i + 1, { role: 'user', said: `first of ${seed} ${i}`, lineUuid: lineId }), row(lineId, i + 1, { said: `second of ${seed} ${i}` }))
          chain.push(row(lineId, i + 1, { said: `first of ${seed} ${i}\nsecond of ${seed} ${i}` }))
        } else if (kind === 3) {
          shown.push(row(`queue-t${i}`, i + 1, { said: `taken ${seed} ${i}` }))
          chain.push(row(`d${i}`, i + 1.5, { role: 'user', said: `taken ${seed} ${i}` }))
          twinOf.set(`queue-t${i}`, `d${i}`)
        } else {
          // Some messages say what a later queue line says too: another message, never its twin.
          const made = kind === 4 ? row(`u${i}`, i + 1, { said: 'continue' }) : row(`${i % 2 ? 'a' : 'u'}${i}`, i + 1)
          shown.push(made)
          chain.push(made)
        }
      }
      if (chain.length === 0) continue
      // The CLI copies its chain from the last compaction on: the line that says so first, then
      // the rows it kept, which the source shows before that line. That line is the CLI's own (a
      // summary), never a message somebody sent: a send above an older row is a line the fork queued.
      const copy = chain.slice(pick(chain.length))
      if (copy.length > 2 && pick(3) === 0) copy.unshift(...copy.splice(1 + pick(copy.length - 1), 1).map((m) => (m.role === 'user' ? { ...m, injected: true } : m)))
      // A fork that went back in place holds only the start of its copy.
      const held = pick(4) === 0 ? copy.slice(0, 1 + pick(copy.length)) : copy
      const later = Array.from({ length: pick(5) }, (_, i) => row(`later${i}`, 200 + i))
      const queuedFirst = pick(4) > 0
      const first = row(`queue-first-${seed}`, 105, { said: `first message ${seed}` })
      const delivered = queuedFirst && pick(2) === 0 ? [row('u-first', 106, { said: `first message ${seed}` })] : []
      const whole = [...(queuedFirst ? [first] : []), ...held, ...delivered, ...Array.from({ length: pick(4) }, (_, i) => row(`own${i}`, 110 + i))]
      // Either side may be read as a later stretch of its transcript.
      const inherited = [...shown.slice(pick(5) === 0 ? pick(shown.length) : 0), ...later]
      const cut = pick(5) === 0 ? pick(whole.length) : 0
      const own = whole.slice(cut)
      const out = joinFork(inherited, own, { join, ...(cut > 0 ? { window: true } : {}) })
      const got = ids(out.messages)
      const label = `seed ${seed}: [${ids(inherited).join(' ')}] + [${ids(own).join(' ')}] = ${got.join(' ')}`
      const at = new Map(got.map((id, k) => [id, k]))
      const place = new Map(inherited.map((m, i) => [m.msgId!, i]))
      const shared = own.filter((m) => place.has(m.msgId!))
      if (shared.length === 0) {
        joinedByClock++
        if (out.earlierInSource) leftOut++
        // Nothing of the sources in these rows: what is inherited and no newer than the fork's
        // first row, then the rows.
        // The fork's first row, or the first row of its copy when its queued first message stands above it.
        const queuedAbove = own.length > 1 && own[0]!.msgId!.startsWith('queue-') && Date.parse(own[1]!.timestamp!) < Date.parse(own[0]!.timestamp!)
        const began = Date.parse(own[queuedAbove ? 1 : 0]!.timestamp!)
        const mine = inherited.filter((m) => Date.parse(m.timestamp!) <= began)
        expect(got, label).toEqual([...ids(mine), ...ids(own)])
        expect(out.forkBoundaryIndex, label).toBe(mine.length > 0 ? mine.length : undefined)
        expect(out.earlierInSource, label).toBe(inherited.length > 0 && mine.length === 0 ? true : undefined)
        for (const m of later) expect(got, `a row the source wrote after the fork is shown: ${m.msgId}. ${label}`).not.toContain(m.msgId)
        continue
      }
      joinedByIds++
      expect(out.earlierInSource, `the two share a row. ${label}`).toBeUndefined()
      expect(new Set(got).size, `a row twice. ${label}`).toBe(got.length)
      const ownIds = new Set(ids(own))
      const sharedIds = new Set(ids(shared))
      const lastShared = Math.max(...shared.map((m) => place.get(m.msgId!)!))
      const firstShared = Math.min(...shared.map((m) => place.get(m.msgId!)!))
      // The fork's row each inherited row followed: the furthest of the rows copied before it.
      let followed = -1
      inherited.forEach((m, i) => {
        const mine = own.findIndex((x) => x.msgId === m.msgId)
        if (mine >= 0) { followed = Math.max(followed, mine); return }
        if (i > lastShared) return expect(got, `a row from after the last copied one is shown: ${m.msgId}. ${label}`).not.toContain(m.msgId)
        if (m.lineUuid && sharedIds.has(m.lineUuid)) return expect(got, `a send of a line the copy holds whole is shown: ${m.msgId}. ${label}`).not.toContain(m.msgId)
        const twin = twinOf.get(m.msgId!)
        if (twin && ownIds.has(twin)) return expect(got, `a message under two ids: ${m.msgId} and ${twin}. ${label}`).not.toContain(m.msgId)
        expect(got, `a row up to the last copied one is gone: ${m.msgId}. ${label}`).toContain(m.msgId)
        // Its place: above the first copied row when it comes before all of them, else between the row it followed and the next.
        if (i < firstShared) return expect(at.get(m.msgId!)!, `a row from before the copy is below its first row: ${m.msgId}. ${label}`).toBeLessThan(at.get(shared[0]!.msgId!)!)
        expect(at.get(m.msgId!)!, `a row the copy lacks is above the row it followed: ${m.msgId}. ${label}`).toBeGreaterThan(at.get(own[followed]!.msgId!)!)
        const below = own[followed + 1]
        if (below && at.has(below.msgId!)) expect(at.get(m.msgId!)!, `a row the copy lacks is below the row after the one it followed: ${m.msgId}. ${label}`).toBeLessThan(at.get(below.msgId!)!)
      })
      // The fork's rows are all there in their order; its queued line is there unless it was delivered.
      const mine = own.filter((m) => m !== first)
      expect(got.filter((id) => mine.some((m) => m.msgId === id)), `the fork's rows changed order or went. ${label}`).toEqual(ids(mine))
      if (own.includes(first)) expect(got.includes(first.msgId!), `the queued first message. ${label}`).toBe(delivered.length === 0)
      // A window that begins with a copied reply shows the source's row there, whole; a message of the user's stays the fork's line.
      if (cut > 0 && place.has(own[0]!.msgId!)) expect(out.messages[at.get(own[0]!.msgId!)!], `the window's first row. ${label}`).toBe(own[0]!.role === 'user' ? own[0] : inherited[place.get(own[0]!.msgId!)!])
      // The fork's own part begins after everything it inherited and every row it shares with its
      // sources; with a line queued above the copy, after all of the copy.
      const boundary = out.forkBoundaryIndex!
      const heldIds = new Set(ids(held))
      expect(got.slice(boundary).every((id) => !place.has(id) && (!heldIds.has(id) || !own.includes(first))), `a row of the copy below the boundary. ${label}`).toBe(true)
      expect(got.slice(0, boundary).every((id) => place.has(id) || heldIds.has(id)), `a row of the fork above the boundary. ${label}`).toBe(true)
    }
    // Most shapes are joined by the ids they share, and enough of them share none.
    expect(joinedByIds).toBeGreaterThan(900)
    expect(joinedByClock).toBeGreaterThan(120)
    // Of those, the ones that inherited only what their source wrote after them.
    expect(leftOut).toBeGreaterThan(15)
  })
})
