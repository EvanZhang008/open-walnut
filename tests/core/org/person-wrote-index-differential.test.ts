/**
 * personWroteAt (src/core/org/node-view-compute.ts) after any run of session writes is what a pass
 * over the session store gives.
 *
 * 2026-12-23: its index files again only the sessions whose row is a new object, instead of the
 * whole store on every generation of it. node-view-differential.test.ts only ever adds a person's
 * word; this run also takes the word off, moves a session to another task or to none, adds and
 * deletes sessions, writes a field the index does not read, and writes more sessions between two
 * reads than are filed one by one (FILED_AGAIN_MAX).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-person-wrote-index'))
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { personIndexBuilds, personWroteAt } from '../../../src/core/org/node-view-compute.js'
import { createSessionRecord, deleteSessionRecords, sessionStoreView, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { ENGINE_SWITCHED_PREFIX } from '../../../src/core/sessions/engine-switch-marker.js'

beforeAll(async () => { await fsp.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => undefined) })

/** mulberry32: the same run from the same seed. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p }
}

const TASKS = ['orchard-a', 'orchard-b', 'orchard-c', 'orchard-d', 'orchard-e']
const task = (id: string, sids: string[] = []) => ({ id, session_id: sids[0], session_ids: sids }) as unknown as Task

/** The answer from every row of the store, with no index. */
async function byPass(tasks: readonly Task[]): Promise<Record<string, string>> {
  const ids = new Set(tasks.map((t) => t.id))
  const named = new Map<string, string>()
  for (const t of tasks) for (const sid of [t.session_id, ...(t.session_ids ?? [])]) if (sid) named.set(sid, t.id)
  const out: Record<string, string> = {}
  for (const rec of await sessionStoreView()) {
    const id = rec.taskId && ids.has(rec.taskId) ? rec.taskId : named.get(rec.claudeSessionId)
    for (const at of [rec.humanInputAt, rec.chatInputAt]) if (id && at && at > (out[id] ?? '')) out[id] = at
  }
  return out
}

describe('who a person wrote to, after session writes', () => {
  it('is what a pass over the store gives, after every step of a random run', async () => {
    const r = rng(23)
    let seq = 0, minute = 0, taken = 0
    const live: string[] = []
    const at = () => new Date(Date.parse('2026-12-20T08:00:00.000Z') + 60_000 * minute++).toISOString()
    // The session written last: the next read names it by id, so its row filed under its id is read too.
    let written = ''
    const write = (sid: string, updates: Record<string, unknown>) => { written = sid; return updateSessionRecord(sid, updates as never) }
    // A task has one active session; the ones before it stay as its history, as an engine switch leaves them.
    const free = async (taskId: string) => {
      for (const rec of [...await sessionStoreView()]) if (rec.taskId === taskId && !rec.archive_reason) await write(rec.claudeSessionId, { archived: true, archive_reason: `${ENGINE_SWITCHED_PREFIX}another` })
    }
    const add = async () => { const sid = `sess-wrote-${seq++}`, on = r.pick(TASKS); await free(on); await createSessionRecord(sid, on, 'Orchard', '/tmp'); live.push(sid) }
    for (let i = 0; i < 90; i++) await add()
    const field = () => (r.chance(0.5) ? 'humanInputAt' : 'chatInputAt')
    const steps: Record<string, () => Promise<unknown>> = {
      word: () => write(r.pick(live), { [field()]: at() }),
      'an older word': () => write(r.pick(live), { [field()]: new Date(Date.parse('2026-12-01T00:00:00.000Z') + r.int(1000) * 1000).toISOString() }),
      'word taken off': async () => {
        // The newest word of all, so its task's answer changes with it.
        const word = (x: { humanInputAt?: string; chatInputAt?: string }) => [x.humanInputAt ?? '', x.chatInputAt ?? ''].sort()[1]!
        const [newest] = [...await sessionStoreView()].filter(word).sort((a, b) => word(b).localeCompare(word(a)))
        const sid = newest?.claudeSessionId
        if (!sid) return
        await write(sid, { humanInputAt: undefined, chatInputAt: undefined })
        const now = (await sessionStoreView()).find((x) => x.claudeSessionId === sid)!
        expect([now.humanInputAt, now.chatInputAt]).toEqual([undefined, undefined])
        taken++
      },
      'another field': () => write(r.pick(live), { activity: `step ${minute++}` }),
      'another task': async () => { const on = r.pick(TASKS); await free(on); await write(r.pick(live), { taskId: on }) },
      'no task': () => write(r.pick(live), { taskId: '' }),
      added: add,
      deleted: () => deleteSessionRecords(new Set(live.splice(r.int(live.length), 1))),
      'one deleted, one added': async () => { await deleteSessionRecords(new Set(live.splice(r.int(live.length), 1))); await add() },
      'a few at once': async () => { for (let i = 0; i < 5; i++) await write(r.pick(live), r.chance(0.6) ? { [field()]: at() } : { humanInputAt: undefined }) },
      'many at once': async () => { for (const sid of live) await write(sid, r.chance(0.5) ? { [field()]: at() } : { humanInputAt: undefined }) },
    }
    const did = new Set<string>()
    let found = 0, linked = 0
    const check = async (label: string) => {
      // Sessions a task names by id too, theirs or another task's.
      const tasks = TASKS.filter(() => r.chance(0.7)).map((id) => task(id, r.chance(0.5) ? [r.pick(live), r.pick(live)] : []))
      tasks.push(task('names-it', written ? [written] : []))
      const got = await personWroteAt(tasks)
      expect(got.ok).toBe(true)
      const want = await byPass(tasks)
      expect(Object.fromEntries([...got.at].sort()), label).toEqual(Object.fromEntries(Object.entries(want).sort()))
      found += Object.keys(want).length
      linked += tasks.filter((t) => t.session_id).length
    }
    await check('the first read')
    const names = Object.keys(steps)
    for (let step = 0; step < 160; step++) {
      // The steps that write every session are slow and few.
      const name = step % 40 === 39 ? 'many at once' : r.pick(names.filter((n) => n !== 'many at once'))
      await steps[name]!()
      did.add(name)
      await check(`step ${step}: ${name}`)
    }
    expect([...did].sort()).toEqual(names.sort())
    expect(taken).toBeGreaterThan(3)
    expect(found).toBeGreaterThan(100)
    expect(linked).toBeGreaterThan(50)
  }, 120_000)

  it('forgets a deleted session whose place in the list another session of the same task took', async () => {
    const on = 'mill-b', gone = 'sess-wrote-gone', word = '2027-02-01T00:00:00.000Z'
    await createSessionRecord(gone, on, 'Mill', '/tmp')
    await updateSessionRecord(gone, { humanInputAt: word } as never)
    // The task elsewhere names it by id, so only the index's own record of the session can answer.
    const named = [task('names-gone', [gone])]
    expect((await personWroteAt([task(on)])).at.get(on)).toBe(word)
    await deleteSessionRecords(new Set([gone]))
    await createSessionRecord('sess-wrote-next', on, 'Mill', '/tmp')
    expect((await personWroteAt([task(on), ...named])).at.size).toBe(0)
  })

  it('a write to one session files that session alone, never the store again', async () => {
    const sid = 'sess-wrote-one', on = 'mill-a'
    await createSessionRecord(sid, on, 'Mill', '/tmp')
    await personWroteAt([task(on)])
    const built = personIndexBuilds()
    for (let i = 0; i < 5; i++) {
      const at = `2027-01-01T00:00:0${i}.000Z`
      await updateSessionRecord(sid, { humanInputAt: at } as never)
      expect((await personWroteAt([task(on)])).at.get(on)).toBe(at)
    }
    expect(personIndexBuilds() - built).toBe(0)
  })
})
