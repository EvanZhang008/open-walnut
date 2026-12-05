/**
 * thread_list and thread_get say why a thread is in its group and which of his messages have answers
 * he has not acknowledged (src/ops/org-answer-shapes.ts threadReceipt; the read carries `group`,
 * `stands`, `why` and `unread` from src/core/org/thread-group-fields.ts): 2026-12-04, the user, of a
 * card that read Working yet sat with the cards for him, asked for something that says why. A read
 * that carries none of them (the switch off, an older leader) answers as before. Invented bakery data.
 */
import { describe, expect, it } from 'vitest'
import { getOp } from '../../src/ops/index.js'
import { agentAnswer } from '../../src/ops/answer.js'

const at = (n: number) => new Date(Date.UTC(2026, 11, 4, 9, 0) + n * 60_000).toISOString()

function thread(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, title: 'Morning bake', state: 'working', createdAt: at(0), updatedAt: at(9),
    messages: [
      { id: 'tm-0000000c0011', at: at(0), text: 'Is the starter ready?', via: 'follow-up', answer: { text: 'Yes, it doubled.', at: at(1), part: true } },
      { id: 'tm-0000000c0012', at: at(5), text: 'Which oven then?', via: 'follow-up', answer: { text: 'The second, after eight.', at: at(8), part: true } },
    ],
    ...extra,
  }
}

async function run(name: string, args: Record<string, unknown>, body: unknown) {
  const op = getOp(name)!
  const call = async (_method: string, path: string) => (path === '/me' ? { task: { id: 'lead-1' } } : body)
  const result = await op.handler!(args, call as never)
  return agentAnswer(op, args, result, false, 'mcp') as Record<string, unknown>
}

const WHY = { group: 'read', stands: 'working', why: '1 answer not acknowledged (its work: working)', unread: ['tm-0000000c0012'] }

describe('the reads say why a card is where it is', () => {
  it('thread_list: each row carries its group, the word its card reads, why, and the unread ids', async () => {
    const answer = await run('thread_list', {}, { task_id: 'lead-1', title: 'Bakery lead', threads: [thread('th-0000000c01', WHY), thread('th-0000000c02')] })
    const rows = answer.threads as Array<Record<string, unknown>>
    expect(rows[0]).toMatchObject(WHY)
    // A read with none of them (switch off, an older leader): the row as before.
    for (const k of ['group', 'stands', 'why', 'unread']) expect(rows[1]).not.toHaveProperty(k)
  })

  it('thread_get: the head carries them too, and the one-message form', async () => {
    const t = thread('th-0000000c01', WHY)
    const answer = await run('thread_get', { id: t.id }, { task_id: 'lead-1', thread: t })
    expect(answer.thread).toMatchObject(WHY)
    const one = await run('thread_get', { id: t.id, message: 'tm-0000000c0012' }, { task_id: 'lead-1', thread: t })
    expect(one.thread).toMatchObject({ group: 'read', why: WHY.why, unread: WHY.unread })
  })
})
