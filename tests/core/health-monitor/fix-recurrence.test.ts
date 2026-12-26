/**
 * One problem, one task (core/health-monitor/fix-tasks.ts; 2026-12-15: host.busy on a dev host
 * came back two hours after its fix task closed and got a second task with the same title).
 *
 * Over every alarm kind (each built-in definition, a log spike and a log constant, a person's own
 * metric), an alarm that comes back after its fix task finished reopens THAT task, told it recurred
 * with both readings, and files no second one; a task that is gone gets a new one; a read that
 * fails files nothing. A new alarm definition is in the list by itself. And no path in src/ files
 * a fix task but the one in fix-tasks.ts, after its look for the last one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js'
import { customAlarmDefs } from '../../../src/core/health-monitor/custom-metrics.js'
import { FixTasks } from '../../../src/core/health-monitor/fix-tasks.js'
import { logDef } from '../../../src/core/health-monitor/log-alarms.js'
import { emptyState, type StateFile } from '../../../src/core/health-monitor/store.js'
import type { AlarmDef, AlarmInstanceState, EngineDeps, FixTaskInput, TellTaskInput } from '../../../src/core/health-monitor/types.js'

const T0 = Date.parse('2026-12-15T07:32:00Z')
const HOUR = 3_600_000

function world(mode: 'record' | 'start' = 'start') {
  const state: StateFile = emptyState()
  const open = new Set<string>()
  const exists = new Set<string>()
  const opened: FixTaskInput[] = []
  const reopened: TellTaskInput[] = []
  const told: TellTaskInput[] = []
  const io = { failRead: false }
  const closedAt = new Map<string, number>()
  const byPerson = new Set<string>()
  const asked: { taskId: string; text: string }[] = []
  const lead = { id: 'lead-1' as string | undefined, closed: false }
  const cards: string[] = []
  let n = 0
  const deps = {
    fixMode: async () => mode,
    openFixTask: async (input: FixTaskInput) => { opened.push(input); const id = `fix-${++n}`; open.add(id); exists.add(id); return { taskId: id, started: mode === 'start' } },
    isTaskOpen: async (id: string) => { if (io.failRead) throw new Error('task store busy'); return open.has(id) },
    taskState: async (id: string) => {
      if (io.failRead) throw new Error('task store busy')
      if (open.has(id)) return { state: 'open' }
      if (!exists.has(id)) return { state: 'gone' }
      const who = byPerson.has(id) ? { byPerson: true } : {}
      return closedAt.has(id) ? { state: 'closed', closedAt: closedAt.get(id), ...who } : { state: 'closed', ...who }
    },
    tellLead: async (input: { taskId: string; text: string; start: boolean }) => {
      if (!lead.id) return { delivered: false, started: false, detail: 'its owner task has no lead' }
      asked.push(input)
      if (lead.closed) return { delivered: false, started: false, detail: 'the task is closed', leadId: lead.id }
      return { delivered: true, started: false, detail: 'told', leadId: lead.id }
    },
    notify: (id: string) => { cards.push(id) },
    tellTask: async (input: TellTaskInput) => { told.push(input); return { delivered: true, started: false, detail: 'told' } },
    reopenFixTask: async (input: TellTaskInput) => {
      if (!exists.has(input.taskId)) return { delivered: false, started: false, gone: true, detail: 'gone' }
      reopened.push(input); open.add(input.taskId)
      return { delivered: false, started: true, detail: `reopened ${input.taskId}` }
    },
  } as unknown as EngineDeps
  const fixes = new FixTasks(deps, () => state, (def, inst, reason, now) => ({ def, inst, reason, now, rows: [], hours: {} }))
  return { state, open, exists, opened, reopened, told, io, fixes, closedAt, byPerson, asked, lead, cards }
}

function ringing(def: AlarmDef, at: number, value: number): AlarmInstanceState {
  // The ids the engine gives: a host's instance, a log line's alarm by its signature id.
  const id = def.metric.includes('=*') ? `${def.id}{host=devbox}` : def.id.startsWith('log.') ? `${def.id}:sig-${def.id.length}` : def.id
  return { id, defId: def.id, state: 'ALARM', since: at, value, evaluatedAt: at, history: [], actions: [], ...(def.metric.includes('=*') ? { labels: { host: 'devbox' } } : {}) }
}

/**
 * Every kind of alarm that can reach a fix task (its action files one, or a real-use route falls
 * back to one): a new built-in definition joins this list by itself.
 */
const EVERY_KIND: AlarmDef[] = [
  ...BUILTIN_ALARMS,
  logDef('spike', 'session: send failed <id>', 'warn'),
  logDef('chronic', 'host: lost <id>', 'error'),
  ...customAlarmDefs([{ id: 'queue-wait', command: 'true', alarm: { threshold: 60, minutes: 5 } }]),
].filter((d) => d.action.then === 'fix-task' || d.action.then === 'route')

it('the list holds the kinds that file fix tasks', () => {
  expect(EVERY_KIND.length).toBeGreaterThan(5)
  expect(EVERY_KIND.some((d) => d.id === 'log.spike') && EVERY_KIND.some((d) => d.id.startsWith('custom.'))).toBe(true)
})

describe('an alarm that comes back goes to the task that fixed it', () => {
  it.each(EVERY_KIND.map((d) => [d.id, d] as const))('%s: reopened with "recurred" and both readings, no second task', async (_id, def) => {
    const w = world()
    const first = ringing(def, T0, 30)
    await w.fixes.take(def, first, 'crossed', T0, undefined)
    expect(w.opened).toHaveLength(1)
    const taskId = first.fixTaskId!
    w.open.delete(taskId) // its task finished
    // The next episode: a fresh instance record (the engine clears actions on a new episode;
    // a forgotten log alarm comes back with no record at all).
    const again = ringing(def, T0 + 8 * HOUR, 32)
    await w.fixes.take(def, again, 'crossed again', T0 + 8 * HOUR, undefined)
    expect(w.opened).toHaveLength(1)
    expect(w.reopened.map((r) => r.taskId)).toEqual([taskId])
    const text = w.reopened[0]!.text
    expect(text).toMatch(/^Recurred:/)
    expect(text).toContain(`: 30${def.unit ? ` ${def.unit}` : ''}.`)
    expect(text).toContain(`: 32${def.unit ? ` ${def.unit}` : ''}.`)
    expect(again.fixTaskId).toBe(taskId)
    expect(again.actions.at(-1)).toMatchObject({ kind: 'fix-task', ok: true, taskId })
  })

  it('a task that closed while its alarm rings on is reopened after the wait, never replaced', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    const inst = ringing(def, T0, 4)
    await w.fixes.take(def, inst, 'crossed', T0, undefined)
    w.open.delete(inst.fixTaskId!)
    await w.fixes.take(def, inst, 'crossed', T0 + 5 * HOUR, undefined)
    expect(w.reopened).toHaveLength(0)
    await w.fixes.take(def, inst, 'crossed', T0 + 7 * HOUR, undefined)
    expect(w.reopened.map((r) => r.taskId)).toEqual(['fix-1'])
    expect(w.opened).toHaveLength(1)
  })

  it('still open: the new episode is told to it; gone: a new task; a failed read: nothing filed', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    await w.fixes.take(def, ringing(def, T0, 4), 'crossed', T0, undefined)
    await w.fixes.take(def, ringing(def, T0 + HOUR, 5), 'crossed', T0 + HOUR, undefined)
    expect(w.told.map((t) => t.taskId)).toEqual(['fix-1'])
    expect(w.opened).toHaveLength(1)
    // A read that fails: no second task on a guess.
    w.io.failRead = true
    const unread = ringing(def, T0 + 2 * HOUR, 6)
    await w.fixes.take(def, unread, 'crossed', T0 + 2 * HOUR, undefined)
    expect(w.opened).toHaveLength(1)
    expect(unread.actions.at(-1)).toMatchObject({ ok: false })
    w.io.failRead = false
    // Deleted meanwhile: the only case that files a new one.
    w.open.delete('fix-1'); w.exists.delete('fix-1')
    await w.fixes.take(def, ringing(def, T0 + 3 * HOUR, 7), 'crossed', T0 + 3 * HOUR, undefined)
    expect(w.opened).toHaveLength(2)
    expect(w.state.lastFix?.['session.hung']?.taskId).toBe('fix-2')
  })

  it('a reopen that fails is a failed step: no cap used, nothing remembered, tried again later', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    await w.fixes.take(def, ringing(def, T0, 4), 'crossed', T0, undefined)
    w.open.delete('fix-1')
    const failing = Object.assign((w.fixes as unknown as { deps: EngineDeps }).deps, {
      reopenFixTask: async () => { throw new Error('its earlier fix task stayed closed') },
    })
    void failing
    const again = ringing(def, T0 + 8 * HOUR, 5)
    await w.fixes.take(def, again, 'crossed', T0 + 8 * HOUR, undefined)
    expect(again.actions.at(-1)).toMatchObject({ ok: false, taskId: 'fix-1' })
    expect(w.state.fixes).toHaveLength(1)
    expect(w.opened).toHaveLength(1)
  })

  it('the last fix is kept on disk state, not only on the alarm record, and a fix filed before it was kept still counts', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    await w.fixes.take(def, ringing(def, T0, 4), 'crossed', T0, undefined)
    expect(w.state.lastFix?.['session.hung']).toMatchObject({ taskId: 'fix-1', value: 4 })
    // An older state: the task only on the instance (fixTaskId), no lastFix.
    const old = world()
    const inst = { ...ringing(def, T0, 4), fixTaskId: 'mxodvipl-73c7' }
    old.exists.add('mxodvipl-73c7')
    await old.fixes.take(def, inst, 'crossed', T0, undefined)
    expect(old.opened).toHaveLength(0)
    expect(old.reopened[0]?.text).toContain('not recorded')
  })

  it('an owner told once and dropped later is never taken for the fix task', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'disk.free')!
    const w = world()
    w.open.add('owner-1'); w.exists.add('owner-1')
    const inst = ringing(def, T0, 20)
    expect(await w.fixes.toOwner(def, inst, 'owner-1', 'crossed', T0)).toBe(true)
    expect(inst.fixTaskId).toBe('owner-1')
    // the override is gone and the owner finished; the alarm comes back
    w.open.delete('owner-1')
    const again = { ...ringing(def, T0 + 8 * HOUR, 18), fixTaskId: inst.fixTaskId, fixTaskIsOwner: inst.fixTaskIsOwner }
    await w.fixes.take(def, again, 'crossed', T0 + 8 * HOUR, undefined)
    expect(w.reopened).toHaveLength(0)
    expect(w.opened).toHaveLength(1)
    expect(again.fixTaskIsOwner).toBeUndefined()
  })

  it("a deleted owner hands over to a fix task, and the owner left on the alarm is never taken for its earlier fix task", async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'disk.free')!
    const w = world()
    const inst = { ...ringing(def, T0, 20), fixTaskId: 'owner-1' }
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    expect(w.reopened).toHaveLength(0)
    expect(w.opened).toHaveLength(1)
  })
})

describe('an alarm with an owner task goes to it, open or closed, never to a task beside it', () => {
  it.each(EVERY_KIND.map((d) => [d.id, d] as const))('%s: its closed owner is reopened, no fix task filed', async (_id, def) => {
    const w = world()
    w.exists.add('owner-1') // the owner exists and is closed
    const inst = ringing(def, T0, 30)
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    expect(w.opened).toHaveLength(0)
    expect(w.reopened.map((r) => r.taskId)).toEqual(['owner-1'])
    expect(w.reopened[0]!.text).toMatch(/^Reopened: .* this task owns is in ALARM/)
    expect(w.reopened[0]!.text).toContain(`Reading now (${new Date(T0).toISOString()}): 30${def.unit ? ` ${def.unit}` : ''}.`)
    expect(inst.fixTaskId).toBe('owner-1')
    // Open now: the next look tells nobody else and files nothing.
    await w.fixes.take(def, inst, 'crossed', T0 + 8 * HOUR, 'owner-1')
    expect(w.opened).toHaveLength(0)
    expect(w.told).toHaveLength(0)
    expect(w.reopened).toHaveLength(1)
  })

  it('an owner closed while its alarm rings waits 6 hours from its close, then is reopened with the reading it was told; no fix task meanwhile', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'disk.free')!
    const w = world()
    w.open.add('owner-1'); w.exists.add('owner-1')
    const inst = ringing(def, T0, 14)
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    expect(w.told.map((t) => t.taskId)).toEqual(['owner-1'])
    // It closes 7 hours into the episode (later than the wait after the tell), the alarm rings on.
    w.open.delete('owner-1'); w.closedAt.set('owner-1', T0 + 7 * HOUR)
    inst.value = 12
    await w.fixes.take(def, inst, 'crossed', T0 + 7 * HOUR + 60_000, 'owner-1')
    await w.fixes.take(def, inst, 'crossed', T0 + 12 * HOUR, 'owner-1')
    expect(w.reopened).toHaveLength(0)
    expect(w.opened).toHaveLength(0)
    await w.fixes.take(def, inst, 'crossed', T0 + 13 * HOUR + 60_000, 'owner-1')
    expect(w.reopened.map((r) => r.taskId)).toEqual(['owner-1'])
    expect(w.reopened[0]!.text).toContain(`Reading when this task last had it (${new Date(T0).toISOString()}): 14 GB.`)
    expect(w.reopened[0]!.text).toContain(': 12 GB.')
    expect(w.opened).toHaveLength(0)
    // An owner's reopen adds no task: no daily room used.
    expect(w.state.fixes).toHaveLength(0)
  })

  it('a gap of no data inside the episode does not cut the wait: the episode starts at its first ring', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'disk.free')!
    const w = world()
    w.open.add('owner-1'); w.exists.add('owner-1')
    const inst = ringing(def, T0, 14)
    inst.history = [{ at: T0, from: 'OK', to: 'ALARM', value: 14, reason: 'crossed' }]
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    w.open.delete('owner-1'); w.closedAt.set('owner-1', T0 + HOUR)
    // A check failed, then it rang again: the engine moved since; the episode is the same one.
    inst.history.push({ at: T0 + 2 * HOUR, from: 'ALARM', to: 'INSUFFICIENT_DATA', value: null, reason: 'no data' })
    inst.history.push({ at: T0 + 2 * HOUR + 600_000, from: 'INSUFFICIENT_DATA', to: 'ALARM', value: 13, reason: 'crossed' })
    inst.since = T0 + 2 * HOUR + 600_000
    await w.fixes.take(def, inst, 'crossed', T0 + 3 * HOUR, 'owner-1')
    expect(w.reopened).toHaveLength(0)
    await w.fixes.take(def, inst, 'crossed', T0 + 7 * HOUR + 60_000, 'owner-1')
    expect(w.reopened.map((r) => r.taskId)).toEqual(['owner-1'])
  })

  it('a reopen of the owner that failed is tried again after 30 minutes, not after the long wait', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    w.exists.add('owner-1')
    let fail = true
    const deps = (w.fixes as unknown as { deps: EngineDeps }).deps
    const real = deps.reopenFixTask
    deps.reopenFixTask = async (input) => {
      // A failed start puts it back closed now, with a new close time.
      if (fail) { w.closedAt.set('owner-1', Date.parse('2026-12-15T07:32:00Z')); throw new Error('409 hosts_full') }
      return real(input)
    }
    const inst = ringing(def, T0, 4)
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    expect(inst.actions.at(-1)).toMatchObject({ ok: false, taskId: 'owner-1' })
    fail = false
    await w.fixes.take(def, inst, 'crossed', T0 + 20 * 60_000, 'owner-1')
    expect(w.reopened).toHaveLength(0)
    await w.fixes.take(def, inst, 'crossed', T0 + 31 * 60_000, 'owner-1')
    expect(w.reopened.map((r) => r.taskId)).toEqual(['owner-1'])
    expect(w.opened).toHaveLength(0)
  })

  it.each(EVERY_KIND.map((d) => [d.id, d] as const))('%s: an owner the person closed is never reopened: its lead is asked once, with the alarm, the reading and when he closed it', async (_id, def) => {
    const w = world()
    w.exists.add('owner-1'); w.byPerson.add('owner-1'); w.closedAt.set('owner-1', T0 - HOUR)
    const inst = ringing(def, T0, 30)
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    await w.fixes.take(def, inst, 'crossed', T0 + 8 * HOUR, 'owner-1')
    expect(w.reopened).toHaveLength(0)
    expect(w.opened).toHaveLength(0)
    expect(w.asked.map((a) => a.taskId)).toEqual(['owner-1'])
    const text = w.asked[0]!.text
    expect(text).toContain(`(${inst.id}) is in ALARM`)
    expect(text).toContain(`: 30${def.unit ? ` ${def.unit}` : ''}.`)
    expect(text).toContain(`closed by the person at ${new Date(T0 - HOUR).toISOString()}`)
    // Closed again later (a new close): asked again, once.
    w.closedAt.set('owner-1', T0 + 9 * HOUR)
    await w.fixes.take(def, inst, 'crossed', T0 + 9 * HOUR + 60_000, 'owner-1')
    expect(w.asked).toHaveLength(2)
  })

  it('an owner the person closed with no lead: the person gets the card, nothing reopened or filed; an agent close is reopened', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'disk.free')!
    const w = world()
    w.lead.id = undefined
    w.exists.add('owner-1'); w.byPerson.add('owner-1')
    const inst = ringing(def, T0, 12)
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    expect(w.cards).toEqual([inst.id])
    expect(w.reopened).toHaveLength(0)
    expect(w.opened).toHaveLength(0)
    // A lead it cannot reach (closed): the person's card too, and the card goes when the alarm clears.
    const u = world()
    u.lead.closed = true
    u.exists.add('owner-3'); u.byPerson.add('owner-3')
    const ui = ringing(def, T0, 12)
    await u.fixes.take(def, ui, 'crossed', T0, 'owner-3')
    expect(u.asked).toHaveLength(1)
    expect(u.cards).toEqual([ui.id])
    expect(ui.actions.some((a) => a.kind === 'notify')).toBe(true)
    expect(u.reopened).toHaveLength(0)
    expect(u.opened).toHaveLength(0)
    // The same task closed by an agent: reopened as before.
    const v = world()
    v.exists.add('owner-2')
    await v.fixes.take(def, ringing(def, T0, 12), 'crossed', T0, 'owner-2')
    expect(v.reopened.map((r) => r.taskId)).toEqual(['owner-2'])
    expect(v.asked).toHaveLength(0)
  })

  it('a read that failed once does not hold the next good read', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    w.exists.add('owner-1')
    w.io.failRead = true
    const inst = ringing(def, T0, 4)
    await w.fixes.take(def, inst, 'crossed', T0, 'owner-1')
    w.io.failRead = false
    await w.fixes.take(def, inst, 'crossed', T0 + 60_000, 'owner-1')
    expect(w.reopened.map((r) => r.taskId)).toEqual(['owner-1'])
    expect(w.opened).toHaveLength(0)
  })

  it('an open owner is told, a read that fails files nothing, a deleted owner hands over to a fix task', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    w.open.add('owner-1'); w.exists.add('owner-1')
    await w.fixes.take(def, ringing(def, T0, 4), 'crossed', T0, 'owner-1')
    expect(w.told.map((t) => t.taskId)).toEqual(['owner-1'])
    w.io.failRead = true
    const unread = ringing(def, T0 + HOUR, 5)
    await w.fixes.take(def, unread, 'crossed', T0 + HOUR, 'owner-1')
    expect(w.opened).toHaveLength(0)
    expect(unread.actions.at(-1)).toMatchObject({ ok: false, taskId: 'owner-1' })
    w.io.failRead = false
    w.open.delete('owner-1'); w.exists.delete('owner-1')
    await w.fixes.take(def, ringing(def, T0 + 2 * HOUR, 6), 'crossed', T0 + 2 * HOUR, 'owner-1')
    expect(w.reopened).toHaveLength(0)
    expect(w.opened).toHaveLength(1)
  })
})

describe('a note of an alarm nobody could be told', () => {
  const note = { alarmId: 'usage.errors{op=y}', title: 'Real use: A tool keeps failing: y', brief: 'Real use: an alarm rang.' }

  it('is kept on that alarm\'s one task: filed once, then added to it, open or closed; gone: a new one', async () => {
    const w = world('start')
    expect(await w.fixes.fileUntold(note, T0)).toBe('fix-1')
    // Filed only, with fix tasks set to start sessions too, and out of the day's room.
    expect(w.opened).toEqual([{ ...note, mode: 'record' }])
    expect(w.state.fixes).toEqual([])
    expect(await w.fixes.fileUntold(note, T0 + HOUR)).toBe('fix-1')
    w.open.delete('fix-1')
    expect(await w.fixes.fileUntold({ ...note, brief: 'It rang again.' }, T0 + 2 * HOUR)).toBe('fix-1')
    expect(w.reopened.at(-1)).toEqual({ taskId: 'fix-1', text: 'It rang again.', start: false })
    expect(w.opened).toHaveLength(1)
    w.open.delete('fix-1'); w.exists.delete('fix-1')
    expect(await w.fixes.fileUntold(note, T0 + 3 * HOUR)).toBe('fix-2')
  })

  it.each([['ringing when it was kept', true], ['forgotten by then', false]] as const)('the alarm (%s) comes back with nobody to tell: Health goes on in that task', async (_what, known) => {
    const def = BUILTIN_ALARMS.find((d) => d.action.then === 'route')!
    const w = world()
    const inst = ringing(def, T0, 4)
    if (known) w.state.alarms[inst.id] = inst
    const kept = await w.fixes.fileUntold({ ...note, alarmId: inst.id }, T0)
    await w.fixes.take(def, ringing(def, T0 + HOUR, 5), 'crossed', T0 + HOUR, undefined)
    expect(w.told.map((t) => t.taskId)).toEqual([kept])
    expect(w.opened).toHaveLength(1)
  })

  it('two at once, or one beside Health\'s own step: one task', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.action.then === 'route')!
    const w = world()
    const inst = ringing(def, T0, 4)
    w.state.alarms[inst.id] = inst
    const mine = { ...note, alarmId: inst.id }
    const [a, , b] = await Promise.all([w.fixes.fileUntold(mine, T0), w.fixes.take(def, inst, 'crossed', T0, undefined), w.fixes.fileUntold(mine, T0)])
    expect([a, b, inst.fixTaskId]).toEqual(['fix-1', 'fix-1', 'fix-1'])
    expect(w.opened).toHaveLength(1)
  })

  it('its task cannot be read or reopened: it says so, and files no second one', async () => {
    const w = world()
    await w.fixes.fileUntold(note, T0)
    Object.assign((w.fixes as unknown as { deps: EngineDeps }).deps, { reopenFixTask: async () => { throw new Error('task store busy') } })
    await expect(w.fixes.fileUntold(note, T0 + HOUR)).rejects.toThrow('task store busy')
    // A failed one holds up nothing after it.
    await expect(w.fixes.fileUntold(note, T0 + HOUR)).rejects.toThrow('task store busy')
    expect(w.opened).toHaveLength(1)
  })
})

describe('no other way to a new fix task', () => {
  it('only fix-tasks.ts files one, and only after it looked for the last one', () => {
    const root = path.resolve(__dirname, '../../../src')
    const callers: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) {
          // Any call shape (a member, a destructured name, an optional or a bracket call), never the definition.
          const text = fs.readFileSync(p, 'utf8').replace(/export async function openFixTask\(/g, '')
          if (/\bopenFixTask\s*(\?\.)?\(|\[['"]openFixTask['"]\]\s*(\?\.)?\(/.test(text)) callers.push(path.relative(root, p))
          // The fix tasks' project is fix-task.ts's: a task filed elsewhere under it skips the look.
          if (/\bFIX_PROJECT\b/.test(text) && !p.endsWith('health-monitor/fix-task.ts')) callers.push(`${path.relative(root, p)} (FIX_PROJECT)`)
        }
      }
    }
    walk(root)
    // A machine whose sessions all stopped is no alarm: its one task is kept by machine-stop.ts, which asks its last one first.
    expect(callers.sort()).toEqual(['core/health-monitor/fix-tasks.ts', 'core/sessions/machine-stop.ts'])
    const stops = fs.readFileSync(path.join(root, 'core/sessions/machine-stop.ts'), 'utf8')
    expect(stops.match(/this\.deps\.openFixTask\(/g)).toHaveLength(1)
    const openFix = stops.slice(stops.indexOf('private async openFix('))
    expect(openFix.indexOf('this.goOnInLast(')).toBeGreaterThan(0)
    expect(openFix.indexOf('this.goOnInLast(')).toBeLessThan(openFix.indexOf('this.deps.openFixTask('))
    const src = fs.readFileSync(path.join(root, 'core/health-monitor/fix-tasks.ts'), 'utf8')
    const body = src.slice(src.indexOf('async fixTask('))
    expect(body.indexOf('this.lastFixOf(')).toBeGreaterThan(0)
    expect(body.indexOf('this.lastFixOf(')).toBeLessThan(body.indexOf('this.deps.openFixTask('))
    // The note of an alarm nobody could be told asks for the last one too, before it files.
    const untold = src.slice(src.indexOf('  fileUntold('), src.indexOf('private adopt('))
    expect(untold.indexOf('this.lastFixOf(')).toBeGreaterThan(0)
    expect(untold.indexOf('this.deps.reopenFixTask(')).toBeGreaterThan(untold.indexOf('this.lastFixOf('))
    expect(untold.indexOf('this.deps.reopenFixTask(')).toBeLessThan(untold.indexOf('this.deps.openFixTask('))
    expect(src.match(/this\.deps\.openFixTask\(/g)).toHaveLength(2)
    // Every alarm reaches the fix-task way through take, which asks its owner first.
    const take = src.slice(src.indexOf('async take('), src.indexOf('async toOwner('))
    expect(take.indexOf('this.toOwner(')).toBeGreaterThan(0)
    expect(take.indexOf('this.toOwner(')).toBeLessThan(take.indexOf('this.fixTask('))
    const engine = fs.readFileSync(path.join(root, 'core/health-monitor/engine.ts'), 'utf8')
    expect(engine).not.toMatch(/\.fixTask\(/)
    expect(engine.match(/this\.fixes\.take\(/g)?.length).toBeGreaterThan(0)
  })
})
