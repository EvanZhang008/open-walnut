/**
 * host_exec's caps (src/core/hosts/host-exec-slots.ts): a run that only waits (resumable) takes one
 * of its caller's places for waits and one of its host's, never one for work. Otherwise runs that only wait
 * for a result could fill a host's places, and calls with real work would be refused as busy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BESIDE_MAX_MS, MAX_CALLS_BESIDE_PER_HOST, MAX_CALLS_BESIDE_PER_TASK, MAX_RUNNING_PER_CLOUD_HOST, MAX_RUNNING_PER_HOST, MAX_RUNNING_PER_TASK, MAX_WAITING_PER_HOST, MAX_WAITING_PER_TASK, besideSaid, capPlaces, capReached, placeFor, countRunning, noteCloudHost, notePodHost, holdersOf, holdersSaid, noteSeen, onHost, otherTasksRun, placeOwner, TEST_RUN_PREFIX, TRIGGER_CALLER_SID, refreshHostOnce, resetRefreshesForTest, running, type Slot } from '../../../src/core/hosts/host-exec-slots.js'

function take(id: string, taskId: string, host: string, waitOnly: boolean, until = Date.now() + 60_000, owner = taskId): void {
  const slot: Slot = { taskId, owner, host, until, at: 0, waitOnly }
  running.set(id, slot)
}

afterEach(() => { running.clear(); resetRefreshesForTest() })

describe('host_exec places', () => {
  it('a full host refuses work, and still starts a run that only waits', () => {
    for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`w${i}`, `t${i % 2}`, 'big', false)
    expect(capReached('t9', 'big', false)).toBe('host')
    expect(capReached('t9', 'big', true)).toBeNull()
    // Another host is not full.
    expect(capReached('t9', 'small', false)).toBeNull()
  })

  it('a cloud machine takes many more runs than a person\'s computer, one task no more, and it too gets full', () => {
    noteCloudHost('cloud', true)
    try {
      for (const host of ['cloud', 'big']) for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`${host}${i}`, `t${i}`, host, false)
      expect(placeFor('t-new', 'big', false, false)).toBe('host')
      expect(placeFor('t-new', 'cloud', false, false)).toMatchObject({ full: null })
      for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`one${i}`, 'greedy', 'cloud', false)
      expect(placeFor('greedy', 'cloud', false, false)).toBe('task')
      for (let i = countRunning(onHost('cloud')); i < MAX_RUNNING_PER_CLOUD_HOST; i++) take(`more${i}`, `m${i}`, 'cloud', false)
      expect(placeFor('t-new', 'cloud', false, false)).toBe('host')
    } finally { noteCloudHost('cloud', false) }
    expect(capReached('t-new', 'cloud', false)).toBe('host')
  })

  it('one caller\'s runs on a pod take none of its places on the next pod or on any other host, and still end at 4 on each', () => {
    const pods = Array.from({ length: 40 }, (_, i) => `pod-check-${i}`)
    pods.forEach((p) => notePodHost(p, true))
    try {
      // One run and one wait on each, all by one caller, over 40 pods.
      for (const p of pods) {
        expect(placeFor('lands', p, false, false)).toMatchObject({ full: null })
        expect(placeFor('lands', p, true, false)).toMatchObject({ full: null })
        take(`r-${p}`, 'lands', p, false)
        take(`w-${p}`, 'lands', p, true)
      }
      // They leave its places on machines that are no pod alone, and those leave the pods' alone.
      for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) {
        expect(capReached('lands', 'big', false)).toBeNull()
        take(`b${i}`, 'lands', i % 2 ? 'big' : 'other', false)
      }
      expect(capReached('lands', 'big', false)).toBe('task')
      expect(placeFor('lands', pods[0], false, false)).toMatchObject({ full: null })
      // On one pod it ends at 4, short ones beside it at 2, and the refusal names that pod's runs alone.
      for (let i = 1; i < MAX_RUNNING_PER_TASK; i++) take(`more${i}`, 'lands', pods[0], false)
      expect(placeFor('lands', pods[0], false, false)).toBe('task')
      expect(placeFor('lands', pods[0], false, true)).toMatchObject({ besideTask: true })
      expect(new Set(holdersOf(capPlaces('task', 'lands', pods[0]), '').map((h) => h.host))).toEqual(new Set([pods[0]]))
      expect(placeFor('lands', pods[1], false, false)).toMatchObject({ full: null })
    } finally { pods.forEach((p) => notePodHost(p, false)) }
  })

  it('waits never fill their host: work starts beside any number of them', () => {
    for (let i = 0; i < 3 * MAX_RUNNING_PER_HOST; i++) take(`p${i}`, `t${i}`, 'big', true)
    expect(countRunning(onHost('big'))).toBe(0)
    expect(capReached('t-new', 'big', false)).toBeNull()
  })

  it('waits have a host cap of their own: a host full of waits refuses another wait, never work', () => {
    for (let i = 0; i < MAX_WAITING_PER_HOST; i++) take(`q${i}`, `t${i}`, 'big', true)
    expect(capReached('t-new', 'big', true)).toBe('host-waits')
    expect(capReached('t-new', 'big', false)).toBeNull()
  })

  // 2026-12-22: waits and work shared a caller's 4, and 65 of 73 calls refused there in a day were
  // that alone (the land relay's polls behind its own lands; a fifth follower behind four).
  it('a caller\'s waits and its work never hold each other\'s places, whichever fills up', () => {
    for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`l${i}`, 'mine', 'big', false)
    expect(capReached('mine', 'big', false)).toBe('task')
    expect(placeFor('mine', 'big', true, false)).toMatchObject({ full: null })
    running.clear()
    for (let i = 0; i < MAX_WAITING_PER_TASK; i++) take(`m${i}`, 'mine', 'big', true)
    expect(capReached('mine', 'big', false)).toBeNull()
    // Its waits still end somewhere: one task cannot start waits without end, on any host.
    expect(capReached('mine', 'big', true)).toBe('task-waits')
    expect(placeFor('mine', 'other', true, false)).toBe('task-waits')
    expect(capReached('else', 'big', true)).toBeNull()
  })

  // A trigger's check acts for a task. If it shared one set of places with that task's own sessions,
  // each could starve the other (host.busy with cap=task), so the two are counted apart.
  it('a trigger\'s check has places of its own, apart from its task\'s sessions', () => {
    const session = { sid: 'sess-1', taskId: 'land' }
    const check = { sid: `${TRIGGER_CALLER_SID}relay`, taskId: 'land' }
    for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`r${i}`, 'land', 'big', false, undefined, placeOwner(check))
    expect(capReached(placeOwner(check), 'big', false)).toBe('task')
    expect(capReached(placeOwner(session), 'big', false)).toBeNull()
    running.clear()
    for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`s${i}`, 'land', 'big', false, undefined, placeOwner(session))
    expect(capReached(placeOwner(session), 'big', false)).toBe('task')
    expect(capReached(placeOwner(check), 'big', false)).toBeNull()
  })

  it('every session of a task shares its places, and each trigger of it has its own', () => {
    expect(placeOwner({ sid: 'sess-a', taskId: 'T' })).toBe(placeOwner({ sid: 'sess-b', taskId: 'T' }))
    expect(placeOwner({ sid: `${TRIGGER_CALLER_SID}one`, taskId: 'T' })).not.toBe(placeOwner({ sid: `${TRIGGER_CALLER_SID}two`, taskId: 'T' }))
    expect(placeOwner({ sid: `${TRIGGER_CALLER_SID}one`, taskId: 'T' })).not.toBe('T')
    // A test of a check gets a new id each time: it shares its task's places, or tests would be places without end.
    expect(placeOwner({ sid: `${TRIGGER_CALLER_SID}${TEST_RUN_PREFIX}0123456789abcdef`, taskId: 'T' })).toBe('T')
  })

  // 2026-12-14 host.busy{cap=task,host=clouddev}: a task's four long test runs held all its places,
  // and its own sub-second polls of their logs were refused 81 times in four hours (627 on 12-12).
  // The class: a caller's foreground command refused because runs no call waits on fill a cap. For
  // every kind of caller (placeOwner) and every cap a foreground run meets for work, such runs that
  // fill it leave places beside it; a new caller kind or cap that loses them fails here.
  describe('a foreground run finds a place beside long runs that fill a cap', () => {
    const IN = { besideTask: false, besideHost: false, full: null }
    const callers = [{ sid: 'sess-1', taskId: 'ci' }, { sid: `${TRIGGER_CALLER_SID}relay`, taskId: 'ci' }, { sid: `${TRIGGER_CALLER_SID}${TEST_RUN_PREFIX}0123`, taskId: 'ci' }]
    const fills: Record<'task' | 'host', (owner: string) => void> = {
      task: (owner) => { for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`own${i}`, 'ci', i % 2 ? 'big' : 'other', false, undefined, owner) },
      host: () => { for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`all${i}`, `t${i}`, 'big', false) },
    }
    const besideAt = { task: { besideTask: true, besideHost: false, full: 'task' }, host: { besideTask: false, besideHost: true, full: 'host' } }
    it.each(callers.flatMap((c) => (['task', 'host'] as const).map((cap) => [c.sid, cap, c] as const)))('%s at a full %s cap', (_sid, cap, caller) => {
      const owner = placeOwner(caller)
      fills[cap](owner)
      expect(placeFor(owner, 'big', false, true)).toEqual(besideAt[cap])
      // Only a short run its call waits on goes beside: a background, long or waiting run still meets the cap.
      expect(placeFor(owner, 'big', false, false)).toBe(cap)
      // A wait has places of its own, its caller's and its host's.
      expect(placeFor(owner, 'big', true, false)).toEqual(IN)
      expect(capReached(owner, 'big', false)).toBe(cap)
    })

    it('a caller has MAX_CALLS_BESIDE_PER_TASK places beside its cap, kept until each run ends, then waits like any call', () => {
      fills.task('ci')
      for (let i = 0; i < MAX_CALLS_BESIDE_PER_TASK; i++) {
        expect(placeFor('ci', 'big', false, true)).toEqual(besideAt.task)
        // Its call answered and the run goes on: the place beside stays taken.
        running.set(`b${i}`, { taskId: 'ci', owner: 'ci', host: 'big', until: Date.now() + 60_000, at: 0, waitOnly: false, inCall: false, besideTask: true })
      }
      expect(placeFor('ci', 'big', false, true)).toBe('task')
      expect(besideSaid('task', 'ci', 'big')).toBe(` and ${MAX_CALLS_BESIDE_PER_TASK} short ones beside them`)
      // Another caller is untouched, and a run beside a cap takes none of the cap's own places.
      expect(placeFor('other', 'big', false, true)).toEqual(IN)
      running.delete('own0')
      expect(placeFor('ci', 'big', false, false)).toEqual(IN)
    })

    it('a host has MAX_CALLS_BESIDE_PER_HOST places beside its cap, every caller\'s together; a caller beside its own cap takes the host\'s own place', () => {
      fills.host('')
      for (let i = 0; i < MAX_CALLS_BESIDE_PER_HOST; i++) {
        expect(placeFor(`c${i}`, 'big', false, true)).toEqual(besideAt.host)
        running.set(`b${i}`, { taskId: `c${i}`, owner: `c${i}`, host: 'big', until: Date.now() + 60_000, at: 0, waitOnly: false, inCall: true, besideHost: true })
      }
      expect(placeFor('late', 'big', false, true)).toBe('host')
      expect(besideSaid('host', 'late', 'big')).toBe(` and ${MAX_CALLS_BESIDE_PER_HOST} short ones beside them`)
      expect(placeFor('late', 'small', false, true)).toEqual(IN)
      // Beside a caller's cap is not beside the host's: it counts in the host's own places, so places
      // beside callers' caps never pile up on one host, and one caller takes at most 2 of the host's.
      running.clear()
      for (let t = 0; t < 8; t++) for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`t${t}-${i}`, `t${t}`, 'elsewhere', false)
      const placed: string[] = []
      for (let t = 0; t < 8; t++) for (let i = 0; i < 2; i++) {
        const p = placeFor(`t${t}`, 'big', false, true)
        if (typeof p !== 'object') { placed.push(`t${t}:${p}`); continue }
        placed.push(`t${t}:${p.besideTask ? 'T' : ''}${p.besideHost ? 'H' : ''}`)
        running.set(`x${t}-${i}`, { taskId: `t${t}`, owner: `t${t}`, host: 'big', until: Date.now() + 60_000, at: 0, waitOnly: false, inCall: false, besideTask: p.besideTask, besideHost: p.besideHost })
      }
      // Tasks t0..t3 fill the host's own 8 (beside their own caps); t4 and t5 take the host's 4 places beside; the rest are refused.
      expect(placed).toEqual([...Array(8).fill(0).map((_, k) => `t${k >> 1}:T`), 't4:TH', 't4:TH', 't5:TH', 't5:TH', 't6:host', 't6:host', 't7:host', 't7:host'])
      expect(countRunning(onHost('big'))).toBe(MAX_RUNNING_PER_HOST + MAX_CALLS_BESIDE_PER_HOST)
    })

    it('one caller takes at most MAX_CALLS_BESIDE_PER_TASK of a host\'s places beside it', () => {
      fills.host('')
      for (let i = 0; i < MAX_CALLS_BESIDE_PER_TASK; i++) {
        expect(placeFor('x', 'big', false, true)).toEqual(besideAt.host)
        running.set(`b${i}`, { taskId: 'x', owner: 'x', host: 'big', until: Date.now() + 60_000, at: 0, waitOnly: false, inCall: false, besideHost: true })
      }
      expect(placeFor('x', 'big', false, true)).toBe('host')
      expect(placeFor('y', 'big', false, true)).toEqual(besideAt.host)
    })

    it('a cap its own waited-on calls fill refuses beside it: a burst of foreground calls still runs at most the cap at once', () => {
      for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) running.set(`f${i}`, { taskId: 'ci', owner: 'ci', host: 'big', until: Date.now() + 60_000, at: 0, waitOnly: false, inCall: true })
      expect(placeFor('ci', 'big', false, true)).toBe('task')
      // One of those calls answered while its run goes on: a short call goes beside.
      running.get('f0')!.inCall = false
      expect(placeFor('ci', 'big', false, true)).toEqual(besideAt.task)
    })
  })

  // 2026-12-15 host.busy{cap=host,host=clouddev}: the land queue's polls (a second each, up to two
  // minutes at load 138) went under a deadline of 2 hours, so clouddev's 8 test runs refused them 30
  // times in an hour. The class: a run its caller calls quick, refused at a cap full of long runs.
  // For each cap a run for work meets, a quick run goes beside it, its place beside ends after
  // BESIDE_MAX_MS, and quick runs that went on never fill a host without end.
  describe('a quick run with a long deadline finds a place beside, for BESIDE_MAX_MS', () => {
    const fills: Record<'task' | 'host', () => void> = {
      task: () => { for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`own${i}`, 'relay', 'other', false, Date.now() + 7_200_000) },
      host: () => { for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`all${i}`, `t${i}`, 'big', false, Date.now() + 7_200_000) },
    }
    const place = (owner: string) => placeFor(owner, 'big', false, false, true)
    const put = (id: string, owner: string, p: ReturnType<typeof placeFor>) => {
      if (typeof p !== 'object') throw new Error(`refused: ${p}`)
      running.set(id, { taskId: owner, owner, host: 'big', until: Date.now() + 7_200_000, at: 0, waitOnly: false, inCall: false, besideTask: p.besideTask, besideHost: p.besideHost, ...(p.besideUntil !== undefined ? { besideUntil: p.besideUntil } : {}) })
    }
    it.each(['task', 'host'] as const)('at a full %s cap', (cap) => {
      fills[cap]()
      const p = place('relay')
      expect(p).toMatchObject({ full: cap, [cap === 'task' ? 'besideTask' : 'besideHost']: true })
      expect((p as { besideUntil: number }).besideUntil).toBeGreaterThan(Date.now() + BESIDE_MAX_MS - 1_000)
      // Not quick, the same long run meets the cap; a short one's place beside has no end of its own.
      expect(placeFor('relay', 'big', false, false)).toBe(cap)
      expect(placeFor('relay', 'big', false, true)).not.toHaveProperty('besideUntil')
      // A quick wait is a wait: it never goes beside.
      expect(placeFor('relay', 'big', true, false, true)).toEqual({ besideTask: false, besideHost: false, full: null })
    })

    it('past BESIDE_MAX_MS a quick run counts in the cap it was beside, and frees its place beside', () => {
      vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
      try {
        fills.host()
        for (let i = 0; i < MAX_CALLS_BESIDE_PER_TASK; i++) put(`q${i}`, 'relay', place('relay'))
        expect(place('relay')).toBe('host')
        expect(countRunning(onHost('big'))).toBe(MAX_RUNNING_PER_HOST + MAX_CALLS_BESIDE_PER_TASK)
        vi.advanceTimersByTime(BESIDE_MAX_MS + 1)
        // Both went on: they count in the host's 8 now (10 of 8), and their places beside are free again.
        expect(capReached('new', 'big', false)).toBe('host')
        expect(place('relay')).toMatchObject({ besideHost: true })
      } finally { vi.useRealTimers() }
    })

    it('quick runs that went on never fill a host past its cap and its places beside', () => {
      vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
      try {
        fills.host()
        let n = 0
        for (let round = 0; round < 10; round++) {
          for (let i = 0; i < MAX_CALLS_BESIDE_PER_HOST; i++) {
            const owner = `c${n}`
            const p = place(owner)
            if (typeof p === 'object') put(`q${n++}`, owner, p)
          }
          vi.advanceTimersByTime(BESIDE_MAX_MS + 1)
        }
        // At most cap + places beside, all counted in the cap now; a short run still finds a place beside.
        expect(countRunning(onHost('big'))).toBe(MAX_RUNNING_PER_HOST + MAX_CALLS_BESIDE_PER_HOST)
        expect(place('fresh')).toBe('host')
        expect(placeFor('fresh', 'big', false, true)).toMatchObject({ besideHost: true })
      } finally { vi.useRealTimers() }
    })

    it('quick runs that went on and quick runs beside now count together: a host never holds more than its cap and its places beside', () => {
      vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
      try {
        fills.host()
        let n = 0
        const tryOne = () => { const owner = `c${n}`; const p = place(owner); if (typeof p === 'object') put(`q${n++}`, owner, p); return p }
        // Three go beside and go on past BESIDE_MAX_MS (11 in the cap), then quick runs arrive between expiries.
        for (let i = 0; i < 3; i++) tryOne()
        vi.advanceTimersByTime(BESIDE_MAX_MS + 1)
        for (let step = 0; step < 20; step++) {
          tryOne()
          expect(countRunning(onHost('big'))).toBeLessThanOrEqual(MAX_RUNNING_PER_HOST + MAX_CALLS_BESIDE_PER_HOST)
          vi.advanceTimersByTime(BESIDE_MAX_MS / 3)
        }
        expect(countRunning(onHost('big'))).toBe(MAX_RUNNING_PER_HOST + MAX_CALLS_BESIDE_PER_HOST)
        // A caller's own cap the same way: 4 + 2 at most.
        running.clear()
        fills.task()
        for (let step = 0; step < 20; step++) {
          const p = placeFor('relay', 'big', false, false, true)
          if (typeof p === 'object') put(`r${step}`, 'relay', p)
          expect(countRunning((r) => r.owner === 'relay')).toBeLessThanOrEqual(MAX_RUNNING_PER_TASK + MAX_CALLS_BESIDE_PER_TASK)
          vi.advanceTimersByTime(BESIDE_MAX_MS / 3)
        }
      } finally { vi.useRealTimers() }
    })
  })

  it('a refusal names a run of the same task under another owner as that one\'s, never as the caller\'s to stop', () => {
    const now = Date.now()
    running.set('hx-relay', { taskId: 'land', owner: `${TRIGGER_CALLER_SID}relay`, host: 'big', until: now + 60_000, at: 0, waitOnly: false })
    running.set('hx-scan', { taskId: 'land', owner: 'land', host: 'big', until: now + 60_000, at: 0, waitOnly: false })
    const held = holdersOf((r) => r.host === 'big', '', now)
    const bySession = holdersSaid(held, 'land')
    expect(bySession).toContain(`hx-relay on big (this task's check ${TRIGGER_CALLER_SID}relay)`)
    expect(bySession).toContain('hx-scan on big (this task)')
    expect(bySession).toContain('leave it running')
    const byCheck = holdersSaid(held, 'land', 8, `${TRIGGER_CALLER_SID}relay`)
    expect(byCheck).toContain('hx-relay on big (this check)')
    expect(byCheck).toContain("hx-scan on big (this task's session)")
    expect(byCheck).toContain("stop one of this check's")
  })

  it('a host\'s cap still counts every caller\'s runs together', () => {
    for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`h${i}`, 'land', 'big', false, undefined, i % 2 ? 'land' : `${TRIGGER_CALLER_SID}relay`)
    expect(capReached(`${TRIGGER_CALLER_SID}other`, 'big', false)).toBe('host')
  })

  it('a place past its deadline is freed when counted', () => {
    for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`e${i}`, `t${i}`, 'big', false, Date.now() - 1)
    expect(capReached('t9', 'big', false)).toBeNull()
    expect(running.size).toBe(0)
  })
})

describe('a full cap says who holds it (2026-12-09: 471 refusals of a full host named none)', () => {
  const MIN = 60_000

  it('names every sent run on the host, the longest silent first, and leaves out the call\'s own and unsent places', () => {
    const now = Date.now()
    running.set('hx-new', { taskId: 'alpha', owner: 'alpha', host: 'big', until: now + MIN, at: 0, waitOnly: false, startedAt: now - 2 * MIN, quietSince: now - MIN })
    running.set('hx-stuck', { taskId: 'beta', owner: 'beta', host: 'big', until: now + MIN, at: 0, waitOnly: false, startedAt: now - 120 * MIN, quietSince: now - 110 * MIN })
    running.set('hx-wait', { taskId: 'alpha', owner: 'alpha', host: 'big', until: now + MIN, at: 0, waitOnly: true, startedAt: now - 30 * MIN })
    running.set('hx-unsent', { taskId: 'gamma', owner: 'gamma', host: 'big', until: now + MIN, at: now, pending: true, waitOnly: false })
    running.set('hx-mine', { taskId: 'alpha', owner: 'alpha', host: 'big', until: now + MIN, at: now, waitOnly: false })
    running.set('hx-elsewhere', { taskId: 'beta', owner: 'beta', host: 'small', until: now + MIN, at: 0, waitOnly: false })
    const held = holdersOf((r) => r.host === 'big', 'hx-mine', now)
    expect(held.map((h) => h.jobId)).toEqual(['hx-stuck', 'hx-new', 'hx-wait'])
    expect(held[0]).toEqual({ jobId: 'hx-stuck', host: 'big', taskId: 'beta', owner: 'beta', waitOnly: false, ranMs: 120 * MIN, quietMs: 110 * MIN })
    expect(holdersSaid(held, 'alpha')).toBe(' Held by: hx-stuck on big (task beta, running 120 min, no output for 110 min); hx-new on big (this task, running 2 min);'
      + ' hx-wait on big (this task, running 30 min, only waits). To free one: stop one of this task\'s with host_exec_stop (or wait for it with host_exec_read);'
      + ' another task\'s run is that task\'s to stop: task_send it if it looks stuck.')
  })

  it('says at most eight, counting the rest, and nothing with no sent run known', () => {
    const now = Date.now()
    for (let i = 0; i < 12; i++) running.set(`hx-${i}`, { taskId: 'alpha', owner: 'alpha', host: 'big', until: now + MIN, at: 0, waitOnly: true })
    const said = holdersSaid(holdersOf((r) => r.host === 'big', '', now), 'alpha')
    expect(said).toContain('; and 4 more.')
    expect(said).not.toContain('another task')
    expect(holdersSaid([], 'alpha')).toBe('')
  })

  it('a run is silent from the first look that repeats its size; output that grows starts the count again; a detached run is never silent', () => {
    const slot: Slot = { taskId: 't', owner: 't', host: 'big', until: Date.now() + MIN, at: 0, waitOnly: false }
    noteSeen(slot, { ms: 4_000, outputBytes: 10 }, 5_000)
    // How long it ran is the host's own count, so no clock between two machines enters it.
    expect(slot).toMatchObject({ startedAt: 1_000, bytes: 10, quietSince: 5_000 })
    noteSeen(slot, { ms: 8_000, outputBytes: 10 }, 9_000)
    expect(slot.quietSince).toBe(5_000)
    noteSeen(slot, { ms: 11_000, outputBytes: 11 }, 12_000)
    expect(slot).toMatchObject({ bytes: 11, quietSince: 12_000 })
    // A detached run's size is known only at its end.
    const detached: Slot = { taskId: 't', owner: 't', host: 'big', until: Date.now() + MIN, at: 0, waitOnly: false }
    noteSeen(detached, { ms: 1_000, outputBytes: 0, detached: true }, 5_000)
    expect(detached.quietSince).toBeUndefined()
  })

  it('a named run of another task is that task\'s: this server says whose it is', () => {
    running.set('hx-theirs', { taskId: 'beta', owner: 'beta', host: 'big', until: Date.now() + MIN, at: 0, waitOnly: false })
    expect(otherTasksRun('hx-theirs', 'alpha')).toBe('beta')
    expect(otherTasksRun('hx-theirs', 'beta')).toBeNull()
    expect(otherTasksRun('hx-unknown', 'alpha')).toBeNull()
  })
})

describe('one look at a host\'s list at a time (2026-12-09: every waiting call asked the host every 2 s)', () => {
  it('calls at once share one look, a call soon after reuses it, and a later one looks again', async () => {
    let looks = 0
    let open!: () => void
    const look = () => { looks++; return new Promise<void>((r) => { open = r }) }
    const all = Promise.all([0, 1, 2, 3].map(() => refreshHostOnce('big', 5_000, 1_000, 10_000, look)))
    expect(looks).toBe(1)
    open()
    await all
    await refreshHostOnce('big', 5_000, 1_000, 10_000, look)
    expect(looks).toBe(1)
    // Another host has a look of its own.
    await refreshHostOnce('small', 5_000, 1_000, 10_000, async () => { looks++ })
    expect(looks).toBe(2)
    // Past the fresh window (none here), a new look.
    await refreshHostOnce('big', 5_000, 0, 10_000, async () => { looks++ })
    expect(looks).toBe(3)
  })

  it('a failed look serves nobody: the next call looks again at once', async () => {
    await refreshHostOnce('big', 1_000, 60_000, 10_000, async () => { throw new Error('host away') })
    let ran = false
    await refreshHostOnce('big', 1_000, 60_000, 10_000, async () => { ran = true })
    expect(ran).toBe(true)
  })

  it('a caller waits for a shared look only as long as it has, and a look stuck past its bound holds no one back', async () => {
    // The shared look never ends: a caller that waited for it would outlast this test.
    void refreshHostOnce('big', 5_000, 1_000, 60_000, () => new Promise<void>(() => {}))
    let joined = false
    await refreshHostOnce('big', 50, 1_000, 60_000, async () => { joined = true })
    expect(joined, 'it shared the look in flight').toBe(false)
    // Past its bound (none here), the stuck look holds no one back: the next call looks itself.
    let ran = false
    await refreshHostOnce('big', 1_000, 1_000, 0, async () => { ran = true })
    expect(ran).toBe(true)
  })
})
