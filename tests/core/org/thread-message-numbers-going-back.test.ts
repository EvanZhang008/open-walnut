/**
 * Going back (experiment threads_requests; stage 1 of his thread design): a thread this build wrote,
 * with every field the message numbering adds (src/core/org/thread-message-fields.ts), rewritten by
 * the published release (main 1f0aca2229): its normalizer (threads-model.ts normalizeThreads, the
 * same code there) and its whole requests write layer, the release's file itself
 * (tests/fixtures/release-1f0aca2229/thread-requests-write.ts). Every field comes back as it was;
 * the message the release filed has no number, and this build's next write numbers it after the
 * mark, never with a number given before. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js'
import { withRequests as releaseWithRequests } from '../../fixtures/release-1f0aca2229/thread-requests-write.js'

const NODE = 'node-garden'
const A = 'th-abcabc000001'
const at = (min: number) => new Date(Date.parse('2026-12-08T08:00:00.000Z') + min * 60_000).toISOString()
const roundTrip = (f: ThreadsFile): ThreadsFile => normalizeThreads(JSON.parse(JSON.stringify(f)), NODE)

/** This build's write of a thread the node opened, his message, its answer, and every field a door sets by id. */
function writtenHere(): ThreadsFile {
  const opened = {
    id: A, title: 'Frost cloth', state: 'working', createdAt: at(0), updatedAt: at(0), by: 'agent', messages: [],
    opener: { text: 'The frost cloth arrived.', at: at(0), from: 'task', by: 'agent' },
  } as unknown as OrgThread
  let f = withRequests({ version: 1, taskId: NODE, threads: [] }, { version: 1, taskId: NODE, threads: [opened] }, { node: NODE, marks: FIRST_MARKS, at: at(0) }).file
  const t = f.threads[0]!
  const asked = { ...t, updatedAt: at(1), by: 'human', messages: [{ id: 'tm-abc0001', at: at(1), text: 'Put it on the dahlias?', via: 'chat', re: 'opener' }] } as OrgThread
  f = withRequests(f, { ...f, threads: [asked] }, { node: NODE, marks: FIRST_MARKS, at: at(1) }).file
  const answered = { ...f.threads[0]!, state: 'answered', messages: f.threads[0]!.messages.map((m) => ({ ...m, answer: { text: 'Yes, tonight.', at: at(2) } })) } as OrgThread
  f = withRequests(f, { ...f, threads: [answered] }, { node: NODE, marks: FIRST_MARKS, at: at(2) }).file
  const reply = f.threads[0]!.messages[0]!.replies![0]!
  return withRequests(f, f, { node: NODE, marks: FIRST_MARKS, at: at(3), items: {
    thread: A, by: 'human',
    replies: [{ id: reply.id!, tldr: 'Cloth on tonight', snooze: { until: at(13) }, replyTo: { thread: A, id: 'tm-abc0001' } }, { id: f.threads[0]!.opener!.id!, tldr: 'Cloth arrived' }],
    artifacts: [{ kind: 'link', ref: 'https://example.org/frost', title: 'Frost dates' }, { kind: 'cr', ref: 'CR-0101' }],
  } }).file
}

/** Every field of the numbering on a thread, as stored. */
function fields(t: OrgThread) {
  const pick = (x: object) => Object.fromEntries(Object.entries(x).filter(([k]) => ['n', 'id', 'was', 'by', 'replyTo', 'tldr', 'snoozed'].includes(k)))
  return {
    nextN: t.nextN, artifacts: t.artifacts,
    opener: t.opener ? { ...pick(t.opener), replies: (t.opener.replies ?? []).map(pick) } : null,
    messages: t.messages.map((m) => ({ id: m.id, ...pick(m), replies: (m.replies ?? []).map(pick) })),
  }
}

describe('the published release reads and rewrites a thread this build numbered', () => {
  it('keeps every field; the message it filed is numbered at this build\'s next write, after the mark', () => {
    const here = writtenHere()
    const before = fields(here.threads[0]!)
    // Every field is there to be kept (the fixture really carries them).
    expect(before.nextN).toBe(4)
    expect(before.artifacts).toHaveLength(2)
    expect(before.opener).toMatchObject({ n: 1, id: expect.stringMatching(/^rp-/), tldr: 'Cloth arrived', by: 'agent' })
    expect(before.messages[0]).toMatchObject({ n: 2, by: 'human', replyTo: { thread: A, id: here.threads[0]!.opener!.id } })
    expect(before.messages[0]!.replies[0]).toMatchObject({ n: 3, id: expect.stringMatching(/^rp-/), tldr: 'Cloth on tonight', snoozed: { until: at(13) }, by: `task:${NODE}`, replyTo: { thread: A, id: 'tm-abc0001' } })

    // The release: read through its normalizer, a write of its own (a title, his next message), its requests layer, stored.
    const read = roundTrip(here)
    const t = read.threads[0]!
    const theirs = releaseWithRequests(read, { ...read, threads: [{ ...t, title: 'Frost cloth on the dahlias', updatedAt: at(20), by: 'human', messages: [...t.messages, { id: 'tm-abc0002', at: at(20), text: 'And the cannas?', via: 'chat' }] } as OrgThread] }, { node: NODE, marks: FIRST_MARKS, at: at(20) }).file
    const back = roundTrip(theirs).threads[0]!
    const after = fields(back)
    expect(back.title).toBe('Frost cloth on the dahlias')
    expect({ ...after, messages: after.messages.slice(0, 1) }).toEqual(before)
    expect(after.messages[1]).toEqual({ id: 'tm-abc0002', replies: [] })

    // This build's next write numbers the release's message after the mark; nothing else moves.
    const again = withRequests(roundTrip(theirs), roundTrip(theirs), { node: NODE, marks: FIRST_MARKS, at: at(21) }).file.threads[0]!
    expect(again.messages[1]!.n).toBe(4)
    expect(again.nextN).toBe(5)
    expect({ ...fields(again), nextN: before.nextN, messages: fields(again).messages.slice(0, 1) }).toEqual(before)
  })
})
