/**
 * A closed record that keeps no words of its own reads them from the thread it went into
 * (src/core/org/thread-went-words.ts; 2026-12-18, QA: 44 cards of the Closed, Archived and Done groups
 * drew their name and nothing else). Both kinds of record: a merge's (thread-merged-record.ts) and a
 * move's pointer (threads-model.ts moveThreadOut with pointerOnly), each followed a few hops. The list
 * route hands each such row `went` (src/web/routes/org-threads-v1.ts). Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { WENT_MAX, wentWordsFor, wentWordsOf, wordlessRecord } from '../../../src/core/org/thread-went-words'
import { mergedRecord } from '../../../src/core/org/thread-merged-record'
import type { OrgThread } from '../../../src/core/org/threads-model'

const AT = '2026-12-18T08:00:00.000Z'
const his = (id: string, title: string, answer: string): OrgThread => ({
  id, title, state: 'answered', createdAt: AT, updatedAt: AT,
  messages: [{ id: `tm-${id}`, at: AT, text: title, via: 'chat', answer: { at: AT, text: answer } }],
} as OrgThread)
const pointer = (id: string, title: string, task: string, merged?: string): OrgThread => ({
  id, title, state: 'answered', messages: [], createdAt: AT, updatedAt: AT,
  closed: { how: 'dropped', at: AT, by: 'agent', told: true },
  movedTo: { task, title: 'Seed crew', at: AT, by: 'agent', kind: 'hand', ...(merged ? { merged } : {}) },
} as OrgThread)

/** Nodes and their threads, read as threadHolder reads them (it follows a moved thread's movedTo). */
function holderOver(nodes: Record<string, OrgThread[]>) {
  const reads: string[] = []
  const holder = async (node: string, id: string) => {
    let at = node
    for (let hop = 0; hop < 4; hop++) {
      reads.push(`${at}/${id}`)
      const t = (nodes[at] ?? []).find((x) => x.id === id)
      if (!t) return null
      if (!t.closed || !t.movedTo || t.movedTo.task === at) return { node: at, thread: t }
      at = t.movedTo.task
    }
    return null
  }
  return { holder, reads }
}

describe('a record with no words of its own', () => {
  it('a merge\'s record and a move\'s pointer are wordless; a closed thread with its words, or a move that kept its copy, is not', () => {
    const into = his('th-b', 'Mulch the roses', 'Bark mulch, five centimetres deep.')
    expect(wordlessRecord(mergedRecord(his('th-a', 'Mulch the roses?', 'Yes.'), into, 'human', AT))).toBe(true)
    expect(wordlessRecord(pointer('th-c', 'Sow the beans', 'task-crew'))).toBe(true)
    expect(wordlessRecord({ ...his('th-d', 'Sow the peas', 'In March.'), closed: { how: 'acked', at: AT, by: 'human' } } as OrgThread)).toBe(false)
    expect(wordlessRecord({ ...his('th-e', 'Sow the peas', 'In March.'), closed: { how: 'dropped', at: AT, by: 'agent' }, movedTo: pointer('x', 'x', 't').movedTo } as OrgThread)).toBe(false)
  })
  it('its words: the latest with its time, the description with its time, the first words, the newest answer; each cut short', () => {
    const t = { ...his('th-f', 'Prune the apple', 'Late January, on a dry day.'), latest: 'Waiting on the frost', latest_at: AT, reply: 'Prune in late January. ' + 'Start with the crossing branches. '.repeat(20), replyAt: AT } as OrgThread
    const w = wentWordsOf(t)!
    expect(w.latest).toBe('Waiting on the frost')
    expect(w.latest_at).toBe(AT)
    expect(w.reply_at).toBe(AT)
    expect(w.first).toBe('Prune the apple')
    expect(w.answer).toBe('Late January, on a dry day.')
    expect(Array.from(w.reply!).length).toBe(WENT_MAX + 1)
    expect(wentWordsOf({ messages: [] } as unknown as OrgThread)).toBe(null)
    // Holding words are no answer: the newest real one is.
    expect(wentWordsOf({ messages: [{ text: 'Mulch?', answer: { text: 'Bark, five centimetres.' } }, { text: 'Which bark?', answer: { text: 'On it.', interim: true, part: true } }] } as unknown as OrgThread)?.answer).toBe('Bark, five centimetres.')
  })
})

describe('wentWordsFor follows each record to the thread that holds its words', () => {
  it('merged on its node, merged on another task, a pointer, a pointer merged there, a merge into a thread that moved on', async () => {
    const roses = his('th-b', 'Mulch the roses', 'Bark mulch, five centimetres deep.')
    const beans = his('th-c', 'Sow the beans', 'Two rows by the fence, in May.')
    const peas = his('th-p', 'Peas or beans first?', 'Peas first, they like the cold.')
    const leeks = his('th-l', 'Leeks', 'Plant them out in early May.')
    const moved = pointer('th-l', 'Leeks', 'task-crew')
    const nodes = {
      lead: [
        mergedRecord(his('th-a', 'Mulch the roses?', 'Yes.'), roses, 'human', AT), roses,
        { ...mergedRecord(his('th-x', 'Rose mulch', 'Yes.'), { id: 'th-p', title: 'Peas or beans first?' }, 'agent', AT), mergedInto: { id: 'th-p', title: 'Peas or beans first?', at: AT, by: 'agent', task: 'task-crew' } } as OrgThread,
        pointer('th-c', 'Sow the beans', 'task-crew'),
        pointer('th-q', 'Peas?', 'task-crew', 'th-p'),
        mergedRecord(his('th-m', 'Leek bed?', 'Yes.'), { id: 'th-l', title: 'Leeks' }, 'human', AT), moved,
        pointer('th-gone', 'Gone', 'task-crew'),
      ],
      'task-crew': [beans, peas, leeks],
    }
    const { holder, reads } = holderOver(nodes)
    const went = await wentWordsFor('lead', nodes.lead, holder)
    expect(went.get('th-a')?.answer).toBe('Bark mulch, five centimetres deep.')
    expect(went.get('th-x')?.answer).toBe('Peas first, they like the cold.')
    expect(went.get('th-c')?.answer).toBe('Two rows by the fence, in May.')
    expect(went.get('th-q')?.answer).toBe('Peas first, they like the cold.')
    expect(went.get('th-m')?.answer).toBe('Plant them out in early May.')
    // A thread that keeps its words, and a pointer whose thread is gone, get none.
    expect(went.has('th-b')).toBe(false)
    expect(went.has('th-gone')).toBe(false)
    // Each target is read once.
    expect(reads.filter((r) => r === 'task-crew/th-p').length).toBe(1)
  })
  it('a record whose target has no words either gets none', async () => {
    const bare = { id: 'th-z', title: 'Hose', state: 'working', messages: [], createdAt: AT, updatedAt: AT } as unknown as OrgThread
    const { holder } = holderOver({ lead: [mergedRecord(his('th-y', 'Hose?', 'Yes.'), bare, 'human', AT), bare] })
    expect((await wentWordsFor('lead', [mergedRecord(his('th-y', 'Hose?', 'Yes.'), bare, 'human', AT)], holder)).size).toBe(0)
  })
})

describe('the list route and the one-thread route hand `went` to each wordless row', () => {
  it('reads it under a deadline and spreads it on the row, additive', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/web/routes/org-threads-v1.ts'), 'utf8')
    expect(src).toContain('withDeadline(wentWordsFor(node, rows, threadHolder), WENT_DEADLINE_MS, () => new Map())')
    expect(src).toContain('const went = await wentRead(task.id, threads)')
    expect(src).toContain("...(went.has(t.id) ? { went: went.get(t.id) } : {}),")
    expect(src).toContain('const went = (await wentRead(task.id, [thread])).get(thread.id)')
  })
})
