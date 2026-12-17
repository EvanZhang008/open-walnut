/**
 * When a change ended, as the watcher stamps it on the snapshot (src/core/changes/ends.ts,
 * ChangeSnapshot.ends): the read that first shows a review merged or closed after another state,
 * and the read that first shows the deploy done after a good read that did not. A first read that
 * is already ended gets no stamp. The review's stamp names the end state it is of (`reviewIs`): the
 * same end read again after a flap keeps its first time, and a review closed, reopened and merged
 * is stamped again at the merge. The stamp rides the snapshot the watcher stores for the state
 * change: it costs no write of its own, is no news for the task's session, is not lost on the next
 * read, and is not part of the card.
 *
 * The pure rule first, then the same reads through the real watcher with an in-memory task store
 * and a neutral review service registered the way a plugin's is.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-change-ends'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import type { ChangeSnapshot, ChangeStage } from '../../../src/core/changes/model.js'
import { endsAfter } from '../../../src/core/changes/ends.js'
import { changeNews } from '../../../src/core/changes/cadence.js'
import { toldAfter, untoldNews } from '../../../src/core/changes/told.js'
import { _resetChangeProvidersForTesting, registerChangeProvider, type ChangeReadResult } from '../../../src/core/changes/registry.js'
import { _resetChangeWatchForTesting, changeWatchTick, taskChangeView, type ChangeWatchDeps } from '../../../src/core/changes/watch.js'

const CR = 'https://review.acme.dev/r/2001'
const MIN = 60_000
const T0 = Date.parse('2026-12-10T10:00:00Z')
const at = (min: number) => new Date(T0 + min * MIN).toISOString()

const base = (over: Partial<ChangeSnapshot> = {}): ChangeSnapshot => ({ provider: 'acme:reviews', url: CR, label: 'CR-2001', checkedAt: at(0), ...over })
const stages = (...status: ChangeStage['status'][]): ChangeStage[] => status.map((s, i) => ({ name: `bed-${i + 1}`, status: s }))
const deploy = (...status: ChangeStage['status'][]) => ({ pipeline: 'beds', stages: stages(...status), done: status.every((s) => s === 'done') })

describe('the stamps a read leaves', () => {
  it('a first read that is already merged, closed or deployed gets none: when it ended is not known', () => {
    expect(endsAfter(undefined, { review: { state: 'merged' } }, at(1))).toBeUndefined()
    expect(endsAfter(undefined, { review: { state: 'closed' } }, at(1))).toBeUndefined()
    expect(endsAfter(undefined, { review: { state: 'merged' }, deploy: deploy('done') }, at(1))).toBeUndefined()
    // Never read (the placeholder a failed first read leaves): the same.
    expect(endsAfter(base({ checkedAt: '', error: { code: 'unreachable', message: 'no answer' } }), { review: { state: 'merged' }, deploy: deploy('done') }, at(1))).toBeUndefined()
    // A snapshot that had no review at all gives no "state before".
    expect(endsAfter(base(), { review: { state: 'merged' } }, at(1))).toBeUndefined()
  })

  it.each(['draft', 'open', 'approved', 'changes_requested'] as const)('a review read %s and then merged or closed is stamped at that read, with the end state the stamp is of', (was) => {
    expect(endsAfter(base({ review: { state: was } }), { review: { state: 'merged' } }, at(10))).toEqual({ review: at(10), reviewIs: 'merged' })
    expect(endsAfter(base({ review: { state: was } }), { review: { state: 'closed' } }, at(10))).toEqual({ review: at(10), reviewIs: 'closed' })
  })

  it('the first stamp stands: through later reads, a read that shows the end undone, and the same end read again', () => {
    const stamp = { review: at(10), reviewIs: 'merged' } as const
    const merged = base({ review: { state: 'merged' }, ends: stamp })
    expect(endsAfter(merged, { review: { state: 'merged' } }, at(20))).toEqual(stamp)
    // Merged, then read closed with no open read between: nothing changes, the stamp stays the merge's.
    expect(endsAfter(merged, { review: { state: 'closed' } }, at(20))).toEqual(stamp)
    // A read that shows it open again (a provider's flap, or a real reopen) keeps the stamp...
    expect(endsAfter(merged, { review: { state: 'open' } }, at(20))).toEqual(stamp)
    // ...so the same end read again is the same end, never a second one at a later time.
    const flapped = base({ review: { state: 'open' }, ends: stamp })
    expect(endsAfter(flapped, { review: { state: 'merged' } }, at(30))).toEqual(stamp)
    const undone = base({ review: { state: 'merged' }, deploy: deploy('done', 'running'), ends: { ...stamp, deploy: at(40) } })
    expect(endsAfter(undone, { review: { state: 'merged' }, deploy: deploy('done', 'done') }, at(60))).toEqual({ ...stamp, deploy: at(40) })
    // Merged on the first read stays without one, however many reads follow.
    expect(endsAfter(base({ review: { state: 'merged' } }), { review: { state: 'merged' } }, at(20))).toBeUndefined()
  })

  it('the stamp is of one end state: closed, reopened, then merged is stamped again at the merge', () => {
    const closed = endsAfter(base({ review: { state: 'open' } }), { review: { state: 'closed' } }, at(10))
    expect(closed).toEqual({ review: at(10), reviewIs: 'closed' })
    const reopened = endsAfter(base({ review: { state: 'closed' }, ends: closed }), { review: { state: 'open' } }, at(20))
    expect(reopened).toEqual({ review: at(10), reviewIs: 'closed' })
    // The merge is its own end: a new time, and the state it is of.
    const merged = endsAfter(base({ review: { state: 'open' }, ends: reopened }), { review: { state: 'merged' } }, at(30))
    expect(merged).toEqual({ review: at(30), reviewIs: 'merged' })
    // Closed again after the reopen is the end it already has: its first time.
    expect(endsAfter(base({ review: { state: 'open' }, ends: reopened }), { review: { state: 'closed' } }, at(30))).toEqual({ review: at(10), reviewIs: 'closed' })
    // The other way round too, and the deploy's stamp rides through each.
    const wasMerged = base({ review: { state: 'approved' }, ends: { review: at(10), reviewIs: 'merged', deploy: at(15) } })
    expect(endsAfter(wasMerged, { review: { state: 'closed' } }, at(40))).toEqual({ review: at(40), reviewIs: 'closed', deploy: at(15) })
    // Closed, then read merged with no open read between: no read showed it not ended, so nothing changes.
    expect(endsAfter(base({ review: { state: 'closed' }, ends: closed }), { review: { state: 'merged' } }, at(30))).toEqual({ review: at(10), reviewIs: 'closed' })
  })

  it('a deploy read not done and then done to the end is stamped; one stage done is not the end', () => {
    const review = { review: at(10), reviewIs: 'merged' } as const
    const merged = base({ review: { state: 'merged' }, ends: review })
    expect(endsAfter(merged, { review: { state: 'merged' }, deploy: deploy('done', 'running') }, at(20))).toEqual(review)
    const running = base({ review: { state: 'merged' }, deploy: deploy('done', 'running'), ends: review })
    expect(endsAfter(running, { review: { state: 'merged' }, deploy: deploy('done', 'done') }, at(40))).toEqual({ ...review, deploy: at(40) })
    const done = base({ review: { state: 'merged' }, deploy: deploy('done', 'done'), ends: { ...review, deploy: at(40) } })
    expect(endsAfter(done, { review: { state: 'merged' }, deploy: deploy('done', 'done') }, at(60))).toEqual({ ...review, deploy: at(40) })
    // The provider's own `done` is never the end (model.ts deployDone reads the stages).
    expect(endsAfter(running, { review: { state: 'merged' }, deploy: { ...deploy('done', 'waiting'), done: true } }, at(40))).toEqual(review)
    // A good read with no deploy yet, then one already done: it ended between the two reads. No review stamp, so no state for one.
    expect(endsAfter(base({ review: { state: 'merged' } }), { review: { state: 'merged' }, deploy: deploy('done') }, at(15))).toEqual({ deploy: at(15) })
  })

  it('is no news and changes nothing a session was told: the readers of a read never see it', () => {
    const prev = base({ review: { state: 'merged' }, told: { 'review@?:merged': ['merged'] } })
    const withStamp = { ...prev, ends: { review: at(10), reviewIs: 'merged' as const }, checkedAt: at(20) }
    expect(changeNews(prev, withStamp)).toEqual([])
    expect(changeNews({ ...prev, ends: { review: at(5), reviewIs: 'closed' } }, { ...prev, checkedAt: at(20) })).toEqual([])
    expect(untoldNews(withStamp, withStamp, [{ kind: 'merged', text: 'merged' }])).toEqual([])
    expect(toldAfter(withStamp, withStamp, [])).toEqual({ 'review@?:merged': ['merged'] })
  })
})

describe('the watcher stamps the snapshot it stores', () => {
  let answers: Map<string, ChangeReadResult>
  let tasks: Map<string, Task>
  let writes: number
  let sent: string[]
  let clock: number

  const deps: ChangeWatchDeps = {
    openTasks: async () => [...tasks.values()],
    writeTask: async (id, patch) => {
      const cur = tasks.get(id)!
      const p = patch(cur)
      if (!p) return
      writes++
      const next = { ...cur, ...p }
      if ((p.change_status as unknown) === null) delete next.change_status
      tasks.set(id, next)
    },
    deliveryTarget: async () => ({ sessionId: 'sess-beds', running: false }),
    send: async (_sid, text) => { sent.push(text) },
    enabled: async () => true,
    config: async () => undefined,
    now: () => clock,
  }
  const answer = (snapshot: Extract<ChangeReadResult, { ok: true }>['snapshot']): void => { answers.set(CR, { ok: true, snapshot }) }
  const snap = (): ChangeSnapshot | undefined => tasks.get('task-beds')!.change_status?.[CR]
  const read = async (min: number) => { clock = T0 + min * MIN; return changeWatchTick(deps, { force: true }) }

  async function freshHome(): Promise<void> {
    if (!WALNUT_HOME.includes('walnut-change-ends')) throw new Error(`refusing to run against ${WALNUT_HOME}`)
    await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }

  beforeEach(async () => {
    await freshHome()
    _resetChangeProvidersForTesting()
    _resetChangeWatchForTesting()
    answers = new Map()
    tasks = new Map([['task-beds', { id: 'task-beds', title: 'Raised beds', phase: 'IN_PROGRESS', tags: [`cr:${CR}`], project: 'Garden', source: 'local', note: '', created_at: '', updated_at: '' } as unknown as Task]])
    writes = 0
    sent = []
    clock = T0
    registerChangeProvider('acme', {
      id: 'acme:reviews',
      handles: (link) => link.url.startsWith('https://review.acme.dev/'),
      read: async (links) => new Map(links.filter((l) => answers.has(l.url)).map((l) => [l.url, answers.get(l.url)!])),
    })
  })
  afterEach(freshHome)

  it('open, then merged: stamped in the one write that stores the merge; the same state read again writes nothing and keeps it', async () => {
    answer({ label: 'CR-2001', review: { state: 'open' } })
    await read(0)
    expect(snap()?.ends).toBeUndefined()
    expect(writes).toBe(1)

    answer({ label: 'CR-2001', review: { state: 'merged' } })
    await read(10)
    expect(snap()).toMatchObject({ review: { state: 'merged' }, ends: { review: at(10), reviewIs: 'merged' } })
    expect(writes).toBe(2)
    expect(sent).toHaveLength(1)

    await read(25)
    await read(40)
    expect(snap()?.ends).toEqual({ review: at(10), reviewIs: 'merged' })
    expect(writes).toBe(2)
    expect(sent).toHaveLength(1)
  })

  it('merged on the first read: no stamp, then the deploy\'s end is stamped when it is read done', async () => {
    answer({ label: 'CR-2001', review: { state: 'merged' }, deploy: deploy('running', 'pending') })
    await read(0)
    expect(snap()?.ends).toBeUndefined()

    answer({ label: 'CR-2001', review: { state: 'merged' }, deploy: deploy('done', 'running') })
    await read(15)
    expect(snap()?.ends).toBeUndefined()

    answer({ label: 'CR-2001', review: { state: 'merged' }, deploy: deploy('done', 'done') })
    await read(30)
    expect(snap()?.ends).toEqual({ deploy: at(30) })
    const stored = writes

    await read(45)
    expect(snap()?.ends).toEqual({ deploy: at(30) })
    expect(writes).toBe(stored)
  })

  it('a failed read keeps what was found, and a review read open again keeps its first stamp', async () => {
    answer({ label: 'CR-2001', review: { state: 'open' } })
    await read(0)
    answer({ label: 'CR-2001', review: { state: 'closed' } })
    await read(10)
    expect(snap()?.ends).toEqual({ review: at(10), reviewIs: 'closed' })

    answers.set(CR, { ok: false, code: 'unreachable', message: 'no answer' })
    await read(20)
    expect(snap()).toMatchObject({ review: { state: 'closed' }, ends: { review: at(10), reviewIs: 'closed' }, error: { code: 'unreachable' } })

    answer({ label: 'CR-2001', review: { state: 'open' } })
    await read(30)
    expect(snap()?.review?.state).toBe('open')
    expect(snap()?.ends).toEqual({ review: at(10), reviewIs: 'closed' })

    // Closed again on a later read: the same end, at its first time.
    answer({ label: 'CR-2001', review: { state: 'closed' } })
    await read(40)
    expect(snap()?.ends).toEqual({ review: at(10), reviewIs: 'closed' })
  })

  it('closed, reopened, then merged: the merge is stamped as its own end, in the write that stores it', async () => {
    answer({ label: 'CR-2001', review: { state: 'open' } })
    await read(0)
    answer({ label: 'CR-2001', review: { state: 'closed' } })
    await read(10)
    answer({ label: 'CR-2001', review: { state: 'open' } })
    await read(20)
    expect(snap()?.ends).toEqual({ review: at(10), reviewIs: 'closed' })
    const stored = writes

    answer({ label: 'CR-2001', review: { state: 'merged' } })
    await read(30)
    expect(snap()).toMatchObject({ review: { state: 'merged' }, ends: { review: at(30), reviewIs: 'merged' } })
    expect(writes).toBe(stored + 1)

    // Merged, a flap to open, merged again: the merge keeps its first time.
    answer({ label: 'CR-2001', review: { state: 'open' } })
    await read(40)
    answer({ label: 'CR-2001', review: { state: 'merged' } })
    await read(50)
    expect(snap()?.ends).toEqual({ review: at(30), reviewIs: 'merged' })
  })

  it('a provider cannot set it, and the card never shows it', async () => {
    answer({ label: 'CR-2001', review: { state: 'merged' }, ends: { review: at(-600), reviewIs: 'merged' } } as never)
    await read(0)
    expect(snap()?.ends).toBeUndefined()

    answer({ label: 'CR-2001', review: { state: 'open' } })
    await read(10)
    answer({ label: 'CR-2001', review: { state: 'merged' } })
    await read(20)
    expect(snap()?.ends).toEqual({ review: at(20), reviewIs: 'merged' })
    const view = await taskChangeView(tasks.get('task-beds')!, { enabled: async () => true })
    expect(view.changes).toHaveLength(1)
    expect(view.changes[0]).toMatchObject({ label: 'CR-2001', review: { state: 'merged' } })
    expect('ends' in view.changes[0]).toBe(false)
    expect('told' in view.changes[0]).toBe(false)
  })
})
