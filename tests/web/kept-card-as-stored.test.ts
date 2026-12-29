/**
 * A card that keeps a decision is served as the card that asks it, for the installed phone app (core/org/kept-served.ts). The
 * page draws the stored card, the agent's newer words in a box of their own, so every call of its Threads door that brings a
 * card home reads it back as it is stored, exactly. Invented garden data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const answers = vi.hoisted(() => ({ next: {} as unknown }))
vi.mock('../../web/src/api/client', async (orig) => ({ ...await orig<object>(), apiGet: vi.fn(async () => answers.next), apiPost: vi.fn(async () => answers.next), apiPatch: vi.fn(async () => answers.next) }))

import { fetchOrgThread, fetchOrgThreads, forgetHeldThreads, patchOrgThread, replyOnOrgThread, type OrgThread } from '../../web/src/api/org-threads'
import { keptQuestionOf } from '../../web/src/components/org/kept-question'
import { servedAsking } from '../../src/core/org/kept-served'

const at = (min: number) => new Date(Date.parse('2026-11-10T09:00:00.000Z') + min * 60_000).toISOString()
const stored = { id: 'th-000000000001', title: 'Raised bed', state: 'answered', createdAt: at(0), updatedAt: at(9), reply: 'The soil came today.', replyAt: at(9), messages: [{ id: 'tm-1', at: at(1), text: 'How is it?', via: 'chat', replies: [
  { name: 'A1', id: 'rp-1', at: at(5), filedAt: at(5), kind: 'ask', from: 'ask', text: 'Larch is cheaper.', ask: 'Larch or oak?', askId: 'ask-1', options: ['Larch', 'Oak'], undecided: true, keptOpen: at(9) }] }] } as unknown as OrgThread
const served = servedAsking(stored)

describe('the page\'s Threads door on a served card that asks the question it keeps', () => {
  beforeEach(() => forgetHeldThreads())
  it('is served as asking, or there is nothing to read back', () => expect(served).toMatchObject({ state: 'needs', ask: 'Larch or oak?' }))
  it.each([
    ['the list', { threads: [served], digest: 'd1' }, async () => (await fetchOrgThreads('t-1'))[0]],
    ['one thread', { thread: served }, () => fetchOrgThread('t-1', stored.id)],
    ['his press', { thread: served }, async () => (await patchOrgThread('t-1', stored.id, { watch: true })).thread],
    ['his reply', { thread: served }, async () => (await replyOnOrgThread('t-1', stored.id, 'Thanks')).thread],
  ])('%s: the stored card, which keeps its question', async (_what, answer, read) => {
    answers.next = answer
    const t = await read() as OrgThread
    expect(t).toEqual(stored)
    expect(keptQuestionOf(t)?.ask).toBe('Larch or oak?')
  })
  // Each word the list alone says (LIST_SAYS), left on a row, makes it differ from a write's answer: a press draws the whole list again.
  it.each([
    ['stands', { stands: 'working' }],
    ['atWork', { atWork: true }],
    ['a named group', { group: 'read' }],
  ])('%s comes home from neither the list nor one thread', async (_what, said) => {
    answers.next = { threads: [{ ...stored, ...said }], digest: 'd1' }
    expect((await fetchOrgThreads('t-1'))[0]).toEqual(stored)
    answers.next = { thread: { ...stored, ...said } }
    expect(await fetchOrgThread('t-1', stored.id)).toEqual(stored)
  })
  it('the stored mark of a named parent thread stays on the row in both', async () => {
    const parent = { ...stored, group: true }
    answers.next = { threads: [parent], digest: 'd1' }
    expect((await fetchOrgThreads('t-1'))[0]).toEqual(parent)
    answers.next = { thread: parent }
    expect(await fetchOrgThread('t-1', stored.id)).toEqual(parent)
  })
  it('an answer that brings only what changed is read back too', async () => {
    answers.next = { threads: [{ ...stored, id: 'th-000000000002' }, { ...stored, title: 'Before' }], digest: 'd1' }
    await fetchOrgThreads('t-1')
    answers.next = { base: 'd1', digest: 'd2', order: ['th-000000000002', stored.id], threads: [served] }
    expect((await fetchOrgThreads('t-1'))[1]).toEqual(stored)
  })
})
