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
import { WENT_MAX, keepWent, lastWentFor, wentWordsFor, wentWordsOf, wordlessRecord } from '../../../src/core/org/thread-went-words'
import { mergedRecord } from '../../../src/core/org/thread-merged-record'
import type { OrgThread } from '../../../src/core/org/threads-model'

const AT = '2026-12-18T08:00:00.000Z'
const his = (id: string, title: string, answer: string, more: Partial<OrgThread> = {}): OrgThread => ({
  id, title, state: 'answered', createdAt: AT, updatedAt: AT,
  messages: [{ id: `tm-${id}`, at: AT, text: title, via: 'chat', answer: { at: AT, text: answer } }],
  ...more,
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
  it('its words: the latest with its time, the summary with its time, its own description; each cut short; never a message\'s words', () => {
    const t = { ...his('th-f', 'Prune the apple', 'Late January, on a dry day.'), latest: 'Waiting on the frost', latest_at: AT, reply: 'Prune in late January. ' + 'Start with the crossing branches. '.repeat(20), replyAt: AT, description: 'The old apple by the shed.' } as OrgThread
    const w = wentWordsOf(t)!
    expect(w.latest).toBe('Waiting on the frost')
    expect(w.latest_at).toBe(AT)
    expect(w.reply_at).toBe(AT)
    expect(w.description).toBe('The old apple by the shed.')
    expect(Array.from(w.reply!).length).toBe(WENT_MAX + 1)
    expect(Object.keys(w).sort()).toEqual(['description', 'latest', 'latest_at', 'reply', 'reply_at'])
    expect(JSON.stringify(w)).not.toContain('Late January, on a dry day.')
    expect(wentWordsOf({ messages: [] } as unknown as OrgThread)).toBe(null)
    // A thread with only his message and an answer lends no words at all (2026-12-19: no message's words on a head line).
    expect(wentWordsOf(his('th-f2', 'Prune the pear', 'In February.'))).toBe(null)
  })
  it('a summary that is one of its messages filed again is no word of its own (review r1 of 2026-12-19): its time stays', () => {
    const answer = 'Yes, prune it in late February. Take out the crossing branches first.'
    // The answer stored again as the summary, at another time than the answer.
    const again = his('th-r1', 'Prune the quince?', answer, { reply: answer, replyAt: '2026-12-19T08:00:00.000Z', latest: 'Pruning planned', latest_at: AT })
    expect(wentWordsOf(again)).toEqual({ latest: 'Pruning planned', latest_at: AT, reply_at: '2026-12-19T08:00:00.000Z' })
    // A part of a chat reply (replyIs): the reply's words too.
    expect(wentWordsOf(his('th-r2', 'Prune the quince?', answer, { reply: 'Take out the crossing branches first.', replyIs: 'reply', replyAt: AT }))).toBe(null)
    // The node's first post stored again as the summary.
    expect(wentWordsOf({ ...his('th-r3', 'Quince', 'x'), messages: [], opener: { text: 'The quince blocks the gate.', at: AT, from: 'chat', by: 'agent' }, reply: 'The quince blocks the gate.', replyAt: AT } as unknown as OrgThread)).toBe(null)
    // A summary in its own words stays.
    expect(wentWordsOf(his('th-r4', 'Prune the quince?', answer, { reply: 'Pruned in February.', replyAt: AT }))?.reply).toBe('Pruned in February.')
  })
  it('the credential rule first, its lines kept, then the cut: a code on its own line is out, a password never halved', () => {
    // FAKE_PASSWORD is invented test data, never a real secret.
    const FAKE_PASSWORD = 'fake-Tr0ub4dor&3'
    const t = { ...his('th-g', 'Shed', 'Padlock for the shed\n4839'), reply: 'The shed sits by the hedge, '.repeat(10).slice(0, WENT_MAX - 3) + ' the password ' + FAKE_PASSWORD, description: 'Padlock for the shed\n4839' } as OrgThread
    const w = wentWordsOf(t)!
    expect(w.description).toBe('Padlock for the shed')
    expect(w.reply).not.toContain('Tr0ub')
    expect(w.reply!.endsWith('\u2026')).toBe(true)
    expect(wentWordsOf({ ...his('th-h', 'Shed', 'x'), description: 'Padlock for the shed\nand the gate' } as OrgThread)!.description).toBe('Padlock for the shed\nand the gate')
    // A text that is only a code gives no word field at all.
    expect(wentWordsOf({ id: 'th-i', title: 'x', messages: [], reply: '4839' } as unknown as OrgThread)).toBe(null)
  })
})

describe('wentWordsFor follows each record to the thread that holds its words', () => {
  it('merged on its node, merged on another task, a pointer, a pointer merged there, a merge into a thread that moved on', async () => {
    // Each target with a summary of its own (a message's words are lent to no record).
    const own = (id: string, title: string, reply: string) => his(id, title, 'Yes.', { reply, replyAt: AT })
    const roses = own('th-b', 'Mulch the roses', 'Bark mulch, five centimetres deep.')
    const beans = own('th-c', 'Sow the beans', 'Two rows by the fence, in May.')
    const peas = own('th-p', 'Peas or beans first?', 'Peas first, they like the cold.')
    const leeks = own('th-l', 'Leeks', 'Plant them out in early May.')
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
    expect(went.get('th-a')?.reply).toBe('Bark mulch, five centimetres deep.')
    expect(went.get('th-x')?.reply).toBe('Peas first, they like the cold.')
    expect(went.get('th-c')?.reply).toBe('Two rows by the fence, in May.')
    expect(went.get('th-q')?.reply).toBe('Peas first, they like the cold.')
    expect(went.get('th-m')?.reply).toBe('Plant them out in early May.')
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

describe('a read past its deadline answers the last words computed for each row', () => {
  it('keeps each wordless row\'s words by node; a row found with none forgets them; other nodes and rows untouched', () => {
    const a = pointer('th-ka', 'Sow the beans', 'task-crew')
    const b = pointer('th-kb', 'Sow the peas', 'task-crew')
    const kept = his('th-kc', 'Leeks', 'In May.')
    keepWent('lead-k', [a, b, kept], new Map([['th-ka', { reply: 'Two rows.' }], ['th-kb', { reply: 'In March.' }], ['th-kc', { reply: 'x' }]]))
    expect([...lastWentFor('lead-k', [a, b, kept]).entries()]).toEqual([['th-ka', { reply: 'Two rows.' }], ['th-kb', { reply: 'In March.' }]])
    expect(lastWentFor('other-node', [a]).size).toBe(0)
    keepWent('lead-k', [a], new Map())
    expect([...lastWentFor('lead-k', [a, b]).keys()]).toEqual(['th-kb'])
  })
})

describe('the list route and the one-thread route hand `went` to each wordless row', () => {
  it('reads it beside the other reads, under a deadline that answers the last words, and spreads it on the row, additive', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/web/routes/org-threads-v1.ts'), 'utf8')
    expect(src).toContain('return withDeadline(fresh, WENT_DEADLINE_MS, () => lastWentFor(node, rows)).catch(() => lastWentFor(node, rows))')
    expect(src).toContain('keepWent(node, rows, went)')
    // Started as soon as the rows are known, awaited where the rows are made.
    const list = src.indexOf('const wentP = wentRead(task.id, threads)')
    expect(list).toBeGreaterThan(src.indexOf('if (limit !== undefined) threads = threads.slice(0, limit)'))
    expect(list).toBeLessThan(src.indexOf('const poppedRead = '))
    expect(src).toContain('const went = await wentP')
    expect(src).toContain("...(went.has(t.id) ? { went: went.get(t.id) } : {}),")
    // The one-thread route the same: started before the first read it waits for, awaited after it.
    const one = src.indexOf('const wentP = wentRead(task.id, [thread])'), next = src.indexOf('await layerFields(task.id, all, undefined, [thread.id])')
    expect(one).toBeGreaterThan(-1)
    expect(next).toBeGreaterThan(one)
    expect(src.slice(one, next), 'nothing is waited for between').not.toContain('await ')
    expect(src.indexOf('const went = (await wentP).get(thread.id)')).toBeGreaterThan(next)
    expect(src).toContain('const went = (await wentP).get(thread.id)')
  })
})
