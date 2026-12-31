/**
 * What an agent or Walnut did to a thread, and the Undo of each (src/core/org/thread-undoable.ts,
 * thread-change-undo.ts, thread-branch-before.ts). Only the AI merges and moves threads,
 * so each such change must be one the user can undo:
 *
 *   - a split, a message moved straight into another thread, a merge, a move here and a parent are each
 *     named on the row with who did it, newest first; a split or a move older than a week is not;
 *   - a split taken back: the messages are back where they were, the thread the split closed is open
 *     again, what was written on the split thread since comes along, and nothing says it was merged;
 *   - messages moved into another thread go back, those already there stay;
 *   - a parent taken back is the parent it had before, else none;
 *   - what a chat message's own thread did as its turn ended is a filing: no line on the card.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { withBranchBefore, takenOut } from '../../../src/core/org/thread-branch-before.js'
import { CHANGE_GONE, regrouped, undoneLine, undoTold, unsplit, untake } from '../../../src/core/org/thread-change-undo.js'
import { withBranch } from '../../../src/core/org/thread-layers.js'
import { unmergeThread } from '../../../src/core/org/thread-unmerge.js'
import { changeRecords, undoableChanges, UNDO_SHOWN_MS, type UndoableChange } from '../../../src/core/org/thread-undoable.js'
import { enteredNeeds, mergeThreads, normalizeThreads, splitMessageInto, splitThreadMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const LEAD = 'task:node-garden-lead' as const
const T0 = Date.parse('2026-12-20T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 120 * 60_000
const FENCE = 'th-0000000a0001', SOIL = 'th-0000000a0002', SEEDS = 'th-0000000a0003'
const F1 = 'tm-0000000a0101', F2 = 'tm-0000000a0102', S1 = 'tm-0000000a0201', D1 = 'tm-0000000a0301'

const said = (id: string, min: number, text: string) => ({ id, at: at(min), text, via: 'chat', readsNothing: true, answer: { text: `About ${text}`, at: at(min + 1), part: true } })
const thread = (id: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}): OrgThread => ({ id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(30), by: LEAD, messages, ...extra }) as unknown as OrgThread
const garden = (): ThreadsFile => ({ version: 1, threads: [
  thread(FENCE, 'Fence along the north side', [said(F1, 1, 'the fence posts'), said(F2, 5, 'compost for the beds')]),
  thread(SOIL, 'Soil for the beds', [said(S1, 2, 'how much soil')]),
  thread(SEEDS, 'Seed order', [said(D1, 3, 'the seed order')]),
] }) as unknown as ThreadsFile
const the = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const changes = (f: ThreadsFile, id: string, now = NOW): UndoableChange[] => undoableChanges(the(f, id), changeRecords(f.threads), { now, layers: true })
const ids = (t: OrgThread) => t.messages.map((m) => m.id)

describe('a split', () => {
  const split = () => splitThreadMessage(garden(), FENCE, F2, LEAD, at(60))

  it('is named on the thread it made, with who did it, for a week', () => {
    const s = split()
    expect(changes(s.file, s.thread.id)).toEqual([{ kind: 'split', at: at(60), by: LEAD, thread: FENCE, title: 'Fence along the north side' }])
    expect(changes(s.file, FENCE)).toEqual([])
    expect(changes(s.file, s.thread.id, T0 + 60 * 60_000 + UNDO_SHOWN_MS)).toEqual([])
  })

  it('taken back, its message is where it was and the thread it made is gone', () => {
    const s = split()
    const back = unsplit(s.file, s.thread.id, 'human', at(70))
    expect(back.into).toBe(FENCE)
    expect(back.file.threads.map((t) => t.id).sort()).toEqual([FENCE, SOIL, SEEDS].sort())
    expect(ids(the(back.file, FENCE))).toEqual([F1, F2])
    expect(the(back.file, FENCE).messages.some((m) => (m as { mergedFrom?: string }).mergedFrom)).toBe(false)
    expect(changes(back.file, FENCE)).toEqual([])
  })

  it('what was written on it since comes along', () => {
    const s = split()
    const later = { ...s.file, threads: s.file.threads.map((t) => (t.id === s.thread.id ? { ...t, messages: [...t.messages, said('tm-0000000a0109', 65, 'two more bags')] as OrgThread['messages'] } : t)) }
    expect(ids(the(unsplit(later, s.thread.id, 'human', at(70)).file, FENCE))).toEqual([F1, F2, 'tm-0000000a0109'])
  })

  it('a thread it left is refused in plain words when that one is closed since', () => {
    const s = split()
    const closed = { ...s.file, threads: s.file.threads.map((t) => (t.id === FENCE ? { ...t, closed: { how: 'acked', at: at(65), by: 'human' } } as OrgThread : t)) }
    expect(() => unsplit(closed, s.thread.id, 'human', at(70))).toThrow('"Fence along the north side" is closed now. Reopen it first, then press Undo.')
    expect(() => unsplit(garden(), FENCE, 'human', at(70))).toThrow(CHANGE_GONE)
  })
})

describe('messages another merge had brought where they were', () => {
  const marks = (f: ThreadsFile, id: string) => the(f, id).messages.map((m) => { const x = m as { mergedFrom?: string; mergedAt?: string; arrivedAt?: string }; return [m.id, x.mergedFrom, x.mergedAt, x.arrivedAt] })
  /** The seed order merged into the fence, whose last message is the seed order's. */
  const merged = () => mergeThreads(garden(), SEEDS, FENCE, LEAD, at(50)).file

  it('a split and a move taken back keep that merge\'s marks, so its own Undo is still there', () => {
    const was = merged()
    const s = splitThreadMessage(was, FENCE, D1, LEAD, at(60))
    expect(changes(s.file, FENCE)).toEqual([])
    const read = normalizeThreads(JSON.parse(JSON.stringify(s.file)))
    const took = splitMessageInto(was, FENCE, D1, SOIL, LEAD, at(60))
    for (const back of [unsplit(read, s.thread.id, 'human', at(70)).file, untake(took.file, SOIL, the(took.file, SOIL).tookIn![0]!, 'human', at(70)).file]) {
      expect(marks(back, FENCE)).toEqual(marks(was, FENCE))
      expect(changes(back, FENCE)).toEqual(changes(was, FENCE))
    }
  })

  it('a thread merged into the split one since is named on the thread it all went back to', () => {
    const s = splitThreadMessage(garden(), FENCE, F2, LEAD, at(60))
    const since = mergeThreads(s.file, SEEDS, s.thread.id, LEAD, at(65)).file
    const back = unsplit(since, s.thread.id, 'human', at(70)).file
    expect(changes(back, FENCE)).toEqual([{ kind: 'merge', at: at(65), by: LEAD, thread: SEEDS, title: 'Seed order' }])
    const apart = unmergeThread(back, FENCE, SEEDS, 'human', at(80))!.file
    expect([ids(the(apart, FENCE)), ids(the(apart, SEEDS))]).toEqual([[F1, F2], [D1]])
  })

  it('a thread with no title of its own has its stand-in title from its first message again', () => {
    const plain = (f: ThreadsFile): ThreadsFile => ({ ...f, threads: f.threads.map((t) => { if (t.id !== FENCE) return t; const { titled: _t, ...rest } = t; return { ...rest, title: 'the fence posts' } as OrgThread }) })
    const s = splitThreadMessage(plain(garden()), FENCE, F1, LEAD, at(60))
    const took = splitMessageInto(plain(garden()), FENCE, F1, SOIL, LEAD, at(60))
    expect([the(s.file, FENCE).title, the(took.file, FENCE).title]).toEqual(['compost for the beds', 'compost for the beds'])
    expect(the(unsplit(s.file, s.thread.id, 'human', at(70)).file, FENCE).title).toBe('the fence posts')
    expect(the(untake(took.file, SOIL, the(took.file, SOIL).tookIn![0]!, 'human', at(70)).file, FENCE).title).toBe('the fence posts')
  })
})

describe('messages moved straight into another thread', () => {
  it('are named there with how many, and go back; what that thread had stays', () => {
    const took = splitMessageInto(garden(), FENCE, F2, SOIL, LEAD, at(60))
    expect(changes(took.file, SOIL)).toEqual([{ kind: 'take', at: at(60), by: LEAD, thread: FENCE, title: 'Fence along the north side', count: 1 }])
    const back = untake(took.file, SOIL, the(took.file, SOIL).tookIn![0]!, 'human', at(70))
    expect(ids(the(back.file, FENCE))).toEqual([F1, F2])
    expect(ids(the(back.file, SOIL))).toEqual([S1])
    expect(changes(back.file, SOIL)).toEqual([])
    expect(changes(back.file, FENCE)).toEqual([])
  })
})

describe('a merge', () => {
  it('is named on the kept thread and on the record of the one that went; a filing of a chat message only on the record', () => {
    const m = mergeThreads(garden(), SEEDS, SOIL, 'agent', at(60))
    const named = { kind: 'merge', at: at(60), by: 'agent', thread: SEEDS, title: 'Seed order' }
    expect(changes(m.file, SOIL)).toEqual([named])
    expect(changes(m.file, SEEDS)).toEqual([named])
    const filed = garden()
    filed.threads[2] = { ...filed.threads[2]!, chatOnly: 'sid-1' } as OrgThread
    const f = mergeThreads(filed, SEEDS, SOIL, LEAD, at(60))
    expect(changes(f.file, SOIL)).toEqual([])
    expect(changes(f.file, SEEDS)).toHaveLength(1)
  })

  it('is offered while the kept thread stays one without it: closed since, still; with nothing else on it, or merged on, no more', () => {
    const m = mergeThreads(garden(), SEEDS, SOIL, 'agent', at(60)).file
    const soil = (over: Record<string, unknown>): ThreadsFile => ({ ...m, threads: m.threads.map((t) => (t.id === SOIL ? { ...t, ...over } as OrgThread : t)) })
    const closed = { closed: { how: 'acked', at: at(65), by: 'human' } }
    expect(changes(soil(closed), SEEDS)).toHaveLength(1)
    expect(changes(soil({ ...closed, mergedInto: { id: FENCE, title: 'Fence along the north side', at: at(65), by: LEAD } }), SEEDS)).toEqual([])
    expect(changes(soil({ messages: the(m, SOIL).messages.filter((x) => x.id === D1) }), SOIL)).toEqual([])
  })
})

describe('a thread that is back and still waits on the user', () => {
  it('is no new entry into needs, so no phone notification is sent: the question was asked before it went', () => {
    const asks = (f: ThreadsFile, id: string): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, state: 'needs', ask: 'Which seeds?', by: 'agent' } as OrgThread : t)) })
    const one = asks(asks(garden(), SEEDS), SOIL)
    const merged = mergeThreads(one, SEEDS, SOIL, LEAD, at(60), { sameDecision: true }).file
    const back = unmergeThread(merged, SOIL, SEEDS, LEAD, at(70))!.file
    expect(the(back, SEEDS).state).toBe('needs')
    expect(enteredNeeds(merged, back)).toEqual([])
    // A thread that asks the user now for the first time still does.
    expect(enteredNeeds(garden(), asks(garden(), FENCE)).map((t) => t.id)).toEqual([FENCE])
  })
})

describe('a parent', () => {
  const under = (f: ThreadsFile, id: string, parent: string, min: number) => withBranchBefore(f, withBranch(f, id, { id: parent, by: LEAD, at: at(min), via: 'said' }, { by: LEAD, at: at(min) }))

  it('taken back, the thread is under the one it had before, then under none', () => {
    const first = under(garden(), SEEDS, SOIL, 60)
    expect(changes(first, SEEDS)).toEqual([{ kind: 'group', at: at(60), by: LEAD, title: 'Soil for the beds', via: 'said' }])
    const second = under(first, SEEDS, FENCE, 70)
    expect(the(second, SEEDS).branchBefore).toEqual({ to: FENCE, was: the(first, SEEDS).branchOf })
    const back = regrouped(second, SEEDS, 'human', at(80))
    expect(the(back, SEEDS).branchOf).toMatchObject({ id: SOIL, by: LEAD, at: at(60), via: 'said' })
    expect(the(back, SEEDS).branchBefore).toBeUndefined()
    expect(the(regrouped(back, SEEDS, 'human', at(81)), SEEDS).branchOf).toBeUndefined()
  })

  it('a parent closed since takes it back; one that is gone does not: under none', () => {
    const second = under(under(garden(), SEEDS, SOIL, 60), SEEDS, FENCE, 70)
    const closed = { ...second, threads: second.threads.map((t) => (t.id === SOIL ? { ...t, closed: { how: 'acked', at: at(75), by: 'human' } } as OrgThread : t)) }
    expect(the(regrouped(closed, SEEDS, 'human', at(80)), SEEDS).branchOf).toMatchObject({ id: SOIL })
    const gone = { ...second, threads: second.threads.filter((t) => t.id !== SOIL) }
    expect(the(regrouped(gone, SEEDS, 'human', at(80)), SEEDS).branchOf).toBeUndefined()
  })

  it('taken out by an agent is named with who did it, and goes back under it', () => {
    const first = under(garden(), SEEDS, SOIL, 60)
    const was = the(first, SEEDS).branchOf!
    const out = takenOut(withBranch(first, SEEDS, null, { by: LEAD, at: at(70) }), SEEDS, was, LEAD, at(70))
    expect(changes(out, SEEDS)).toEqual([{ kind: 'out', at: at(70), by: LEAD, title: 'Soil for the beds' }])
    expect(the(regrouped(out, SEEDS, 'human', at(80)), SEEDS).branchOf).toMatchObject({ id: SOIL })
  })
})

describe('the records are kept', () => {
  it('through a read of the file', () => {
    const s = splitThreadMessage(garden(), FENCE, F2, LEAD, at(60))
    const read = normalizeThreads(JSON.parse(JSON.stringify(s.file)))
    expect(changes(read, s.thread.id)).toEqual(changes(s.file, s.thread.id))
    const took = splitMessageInto(garden(), FENCE, F2, SOIL, LEAD, at(60))
    expect(changes(normalizeThreads(JSON.parse(JSON.stringify(took.file))), SOIL)).toEqual(changes(took.file, SOIL))
  })

  it('a move by a session is named for a week; one that followed its task is not', () => {
    const f = garden()
    f.threads[1] = { ...f.threads[1]!, movedFrom: { task: 'node-orchard', title: 'Orchard', at: at(50), by: LEAD, kind: 'hand' } } as OrgThread
    expect(changes(f, SOIL)).toEqual([{ kind: 'move', at: at(50), by: LEAD, title: 'Orchard' }])
    f.threads[1] = { ...f.threads[1]!, movedFrom: { task: 'node-orchard', title: 'Orchard', at: at(50), by: LEAD, kind: 'follow' } } as unknown as OrgThread
    expect(changes(f, SOIL)).toEqual([])
  })
})

describe('what the node is told of an Undo', () => {
  it('names the change with its ids, and not to do it again', () => {
    expect(undoneLine(SOIL, { kind: 'merge', at: at(60), by: LEAD, thread: SEEDS, title: 'Seed order' })).toBe(`The user undid your merge of ${SEEDS} into ${SOIL}: they are two threads again. Leave it so unless the user asks for it again.`)
  })

  it('goes to the node that made the change, the one that loses the thread and the one it is back on, never to who took it back', () => {
    const c = { kind: 'move', at: at(60), by: LEAD, title: 'Orchard' } as const
    const back = { thread: { id: SOIL, title: 'Soil for the beds' }, node: 'node-orchard' }
    const told = undoTold('node-shed', SOIL, c, back, 'human')
    expect(told.map((x) => x.node)).toEqual(['node-garden-lead', 'node-shed', 'node-orchard'])
    expect(told[1]!.line).toBe(`Thread ${SOIL} "Soil for the beds" left your Threads: the user undid its move here, so it is on task node-orchard again and no longer yours.`)
    expect(told[2]!.line).toContain('is back on your Threads, yours to keep current')
    expect(undoTold('node-shed', SOIL, c, back, 'task:node-shed').map((x) => x.node)).toEqual(['node-garden-lead', 'node-orchard'])
    expect(undoTold('node-shed', SOIL, { ...c, by: 'agent' }, { ...back, node: 'node-shed' }, 'human')).toEqual([])
  })
})
