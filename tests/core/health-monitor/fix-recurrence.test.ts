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
  let n = 0
  const deps = {
    fixMode: async () => mode,
    openFixTask: async (input: FixTaskInput) => { opened.push(input); const id = `fix-${++n}`; open.add(id); exists.add(id); return { taskId: id, started: mode === 'start' } },
    isTaskOpen: async (id: string) => { if (io.failRead) throw new Error('task store busy'); return open.has(id) },
    tellTask: async (input: TellTaskInput) => { told.push(input); return { delivered: true, started: false, detail: 'told' } },
    reopenFixTask: async (input: TellTaskInput) => {
      if (!exists.has(input.taskId)) return { delivered: false, started: false, gone: true, detail: 'gone' }
      reopened.push(input); open.add(input.taskId)
      return { delivered: false, started: true, detail: `reopened ${input.taskId}` }
    },
  } as unknown as EngineDeps
  const fixes = new FixTasks(deps, () => state, (def, inst, reason, now) => ({ def, inst, reason, now, rows: [], hours: {} }))
  return { state, open, exists, opened, reopened, told, io, fixes }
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
    await w.fixes.fixTask(def, first, 'crossed', T0)
    expect(w.opened).toHaveLength(1)
    const taskId = first.fixTaskId!
    w.open.delete(taskId) // its task finished
    // The next episode: a fresh instance record (the engine clears actions on a new episode;
    // a forgotten log alarm comes back with no record at all).
    const again = ringing(def, T0 + 8 * HOUR, 32)
    await w.fixes.fixTask(def, again, 'crossed again', T0 + 8 * HOUR)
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
    await w.fixes.fixTask(def, inst, 'crossed', T0)
    w.open.delete(inst.fixTaskId!)
    await w.fixes.fixTask(def, inst, 'crossed', T0 + 5 * HOUR)
    expect(w.reopened).toHaveLength(0)
    await w.fixes.fixTask(def, inst, 'crossed', T0 + 7 * HOUR)
    expect(w.reopened.map((r) => r.taskId)).toEqual(['fix-1'])
    expect(w.opened).toHaveLength(1)
  })

  it('still open: the new episode is told to it; gone: a new task; a failed read: nothing filed', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    await w.fixes.fixTask(def, ringing(def, T0, 4), 'crossed', T0)
    await w.fixes.fixTask(def, ringing(def, T0 + HOUR, 5), 'crossed', T0 + HOUR)
    expect(w.told.map((t) => t.taskId)).toEqual(['fix-1'])
    expect(w.opened).toHaveLength(1)
    // A read that fails: no second task on a guess.
    w.io.failRead = true
    const unread = ringing(def, T0 + 2 * HOUR, 6)
    await w.fixes.fixTask(def, unread, 'crossed', T0 + 2 * HOUR)
    expect(w.opened).toHaveLength(1)
    expect(unread.actions.at(-1)).toMatchObject({ ok: false })
    w.io.failRead = false
    // Deleted meanwhile: the only case that files a new one.
    w.open.delete('fix-1'); w.exists.delete('fix-1')
    await w.fixes.fixTask(def, ringing(def, T0 + 3 * HOUR, 7), 'crossed', T0 + 3 * HOUR)
    expect(w.opened).toHaveLength(2)
    expect(w.state.lastFix?.['session.hung']?.taskId).toBe('fix-2')
  })

  it('a reopen that fails is a failed step: no cap used, nothing remembered, tried again later', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    await w.fixes.fixTask(def, ringing(def, T0, 4), 'crossed', T0)
    w.open.delete('fix-1')
    const failing = Object.assign((w.fixes as unknown as { deps: EngineDeps }).deps, {
      reopenFixTask: async () => { throw new Error('its earlier fix task stayed closed') },
    })
    void failing
    const again = ringing(def, T0 + 8 * HOUR, 5)
    await w.fixes.fixTask(def, again, 'crossed', T0 + 8 * HOUR)
    expect(again.actions.at(-1)).toMatchObject({ ok: false, taskId: 'fix-1' })
    expect(w.state.fixes).toHaveLength(1)
    expect(w.opened).toHaveLength(1)
  })

  it('the last fix is kept on disk state, not only on the alarm record, and a fix filed before it was kept still counts', async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'session.hung')!
    const w = world()
    await w.fixes.fixTask(def, ringing(def, T0, 4), 'crossed', T0)
    expect(w.state.lastFix?.['session.hung']).toMatchObject({ taskId: 'fix-1', value: 4 })
    // An older state: the task only on the instance (fixTaskId), no lastFix.
    const old = world()
    const inst = { ...ringing(def, T0, 4), fixTaskId: 'mxodvipl-73c7' }
    old.exists.add('mxodvipl-73c7')
    await old.fixes.fixTask(def, inst, 'crossed', T0)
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
    await w.fixes.fixTask(def, again, 'crossed', T0 + 8 * HOUR)
    expect(w.reopened).toHaveLength(0)
    expect(w.opened).toHaveLength(1)
    expect(again.fixTaskIsOwner).toBeUndefined()
  })

  it("the task that owns an alarm is never reopened for it: its finished owner hands over to a fix task", async () => {
    const def = BUILTIN_ALARMS.find((d) => d.id === 'disk.free')!
    const w = world()
    const inst = { ...ringing(def, T0, 20), fixTaskId: 'owner-1' }
    w.exists.add('owner-1')
    await w.fixes.fixTask(def, inst, 'crossed', T0, 'owner-1')
    expect(w.reopened).toHaveLength(0)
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
    expect(callers).toEqual(['core/health-monitor/fix-tasks.ts'])
    const src = fs.readFileSync(path.join(root, 'core/health-monitor/fix-tasks.ts'), 'utf8')
    const body = src.slice(src.indexOf('async fixTask('))
    expect(body.indexOf('this.lastFixOf(')).toBeGreaterThan(0)
    expect(body.indexOf('this.lastFixOf(')).toBeLessThan(body.indexOf('this.deps.openFixTask('))
    expect(src.match(/this\.deps\.openFixTask\(/g)).toHaveLength(1)
  })
})
