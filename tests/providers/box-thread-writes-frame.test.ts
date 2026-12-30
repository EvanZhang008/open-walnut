/**
 * What a thread read takes along to the cloud companion from its own machine (offline-host-core.ts
 * threadWritesFor): the thread ops held there, nothing else, and never from another host.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { heldPayload } from '../helpers/held-samples.js'
import { JHOME, SID_A, TASK_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterAll(cleanupJournalDirs)

const THREAD = 'th-aaaaaaaaaaaa'
function machine(host: string) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-30T04:00:00Z') }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host }))
  let n = 0
  const hold = (op: string, args: Record<string, unknown>) => expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', heldPayload(op, args, `oc-boxframe${String(++n).padStart(3, '0')}_0001`), undefined, holdOptionsOf())).toMatchObject({ ok: true })
  return { ...h, hold }
}

describe('a thread read asked of the companion', () => {
  it('from its own machine carries the held thread ops in their order, each with its task and the id a new thread got', () => {
    const { host, hold } = machine('__cloudbox__')
    expect(host.threadWritesFor(JHOME, { name: 'thread_list' })).toEqual({ threadWrites: [] })
    hold('thread_update', { id: THREAD, latest: 'The herb bed is first' })
    hold('task_send', { to: 'task-far-away', text: 'not a thread' })
    hold('thread_create', { title: 'Order the seeds', text: 'Two packs' })
    const { threadWrites, threadWritesCut } = host.threadWritesFor(JHOME, { name: 'thread_get' })
    expect(threadWritesCut).toBeUndefined()
    expect(threadWrites!.map((w) => w.op)).toEqual(['thread_update', 'thread_create'])
    expect(threadWrites![0]).toMatchObject({ args: { id: THREAD, latest: 'The herb bed is first' }, forTask: TASK_A, callerSid: SID_A })
    expect(threadWrites![1]!.newThread).toMatch(/^th-[0-9a-f]{12}$/)
    expect(host.threadWritesFor(JHOME, { name: 'task_list' })).toEqual({})
  })

  it('from another host carries none: what its sessions wrote never goes to the companion', () => {
    const { host, hold } = machine('devbox')
    hold('thread_update', { id: THREAD, latest: 'The herb bed is first' })
    expect(host.threadWritesFor(JHOME, { name: 'thread_list' })).toEqual({})
  })

  it('one the leader took goes on being sent, with the leader\'s clock at its ack', () => {
    const { host, hold } = machine('__cloudbox__')
    hold('thread_update', { id: THREAD, latest: 'The herb bed is first' })
    const seq = host.threadWritesFor(JHOME, { name: 'thread_list' }).threadWrites![0]!.seq as number
    host.drain(JHOME, [...MAC_DRAINS])
    host.ack(JHOME, { seqs: [seq], leaderNow: 1_798_600_000_000 })
    hold('thread_update', { id: THREAD, latest: 'The herb bed is planted' })
    const rows = host.threadWritesFor(JHOME, { name: 'thread_list' }).threadWrites!
    expect(rows.map((w) => [(w.args as { latest: string }).latest, w.ackLeaderAt])).toEqual([['The herb bed is first', 1_798_600_000_000], ['The herb bed is planted', undefined]])
  })

  it('one the leader took under a home that then became another name of this one is still sent, once', () => {
    const { host, hold } = machine('__cloudbox__')
    const MOVED = '/fixture/new-box/marina-home'
    hold('thread_update', { id: THREAD, latest: 'The herb bed is first' })
    const seq = host.threadWritesFor(JHOME, { name: 'thread_list' }).threadWrites![0]!.seq as number
    host.drain(JHOME, [...MAC_DRAINS])
    host.ack(JHOME, { seqs: [seq], leaderNow: 1_798_600_000_000 })
    host.configure(jslice({ host: '__cloudbox__', home: MOVED }))
    host.foldHome(JHOME, MOVED)
    host.foldHome(JHOME, MOVED)
    expect(host.threadWritesFor(MOVED, { name: 'thread_list' }).threadWrites!.map((w) => w.ackLeaderAt)).toEqual([1_798_600_000_000])
  })

  it('past the size cap the oldest stay out, counted', () => {
    const { host, hold } = machine('__cloudbox__')
    for (let i = 0; i < 12; i++) hold('thread_update', { id: THREAD, reply: `${i} ${'x'.repeat(120_000)}` })
    const { threadWrites, threadWritesCut } = host.threadWritesFor(JHOME, { name: 'thread_get' })
    expect(threadWrites!.length + threadWritesCut!).toBe(12)
    expect(threadWritesCut).toBeGreaterThan(0)
    expect(String((threadWrites!.at(-1)!.args as { reply: string }).reply)).toMatch(/^11 /)
  })
})
