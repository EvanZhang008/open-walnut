/**
 * A write the cloud companion forwards to the Mac names who made it (user-ask-park.ts TaskWriter,
 * the op's `by`), so the Mac lets only a person's park of a task that asks the user through.
 *
 * An op that names no writer is read as the user's own pick, so without `by` a session or Walnut
 * parking a task that waits on the user through the companion would leave it Waiting with a clock.
 * The ratchets at the end fail when a new way of forwarding a task write appears that does not
 * carry its writer.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fss from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-park-writer'))

import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { bus } from '../../src/core/event-bus.js'
import { closeDb } from '../../src/core/task-db.js'
import { applyTaskOp, _resetAppliedOpIdsForTesting, type TaskOp } from '../../src/core/task-outbox.js'
import { buildTaskOp, companionFieldWrites, noteKnownTaskRows, _resetKnownTaskRowsForTesting } from '../../src/core/task-queue.js'
import { closeCompanionDrains, _setCompanionClockForTesting } from '../../src/core/offline-merge/companion-op.js'
import { _closeCompanionBasesForTesting } from '../../src/core/companion-bases.js'
import { opByPerson, parseTaskWriter, personWrote, writerOf, type TaskWriter } from '../../src/core/user-ask-park.js'
import type { UserStatus } from '../../src/core/user-status.js'
import type { Task } from '../../src/core/types.js'

const ROOT = path.resolve(__dirname, '../..')
const threadNeeds: UserStatus = { state: 'needs', source: 'thread', ask: 'Pick a color for the shed', threads: { shown: 1, needs: 1, title: 'Paint for the garden shed' } }
type UpdateOp = Extract<TaskOp, { type: 'update' }>

beforeEach(() => { _resetAppliedOpIdsForTesting(); _resetKnownTaskRowsForTesting(); _setCompanionClockForTesting(null) })
afterAll(async () => { await closeCompanionDrains(); _closeCompanionBasesForTesting(); closeDb() })

/** A task that waits on the user's answer, as the Mac holds it. */
async function asking(): Promise<Task> {
  const id = (await addTask({ title: 'Repaint the garden shed', project: 'Garden' })).task.id
  await updateTaskRaw(id, { phase: 'NEED_ACTION', user_status: threadNeeds }, { source: 'test', byPerson: true })
  return getTask(id)
}

/** The companion's park of it, built as the server.ts subscriber builds it: by field, or a whole row. */
function companionPark(seen: Task, by: TaskWriter | undefined, byField: boolean): UpdateOp {
  noteKnownTaskRows([seen])
  const at = Date.now() + 1000
  const after = { ...seen, phase: 'WAITING', updated_at: new Date(at).toISOString(), field_at: { ...(seen.field_at ?? {}), phase: new Date(at).toISOString() } } as Task
  const fields = byField ? companionFieldWrites(after, ['phase']) : undefined
  if (byField) expect(fields, 'the phase is a field the Mac merges').toBeTruthy()
  return buildTaskOp({ type: 'update', task: after, touched: ['phase'], ...(fields ? { fields } : {}), ...(by ? { by } : {}) }) as UpdateOp
}

describe('a park the companion forwards', () => {
  for (const byField of [true, false]) {
    const way = byField ? 'merged by field' : 'as a whole row'
    it(`${way}: a session's or Walnut's park is Needs you; a person's parks, and so does an older companion's`, async () => {
      for (const [by, phase] of [
        [{ kind: 'session', sid: 'sid-of-its-session' }, 'NEED_ACTION'],
        [{ kind: 'walnut' }, 'NEED_ACTION'],
        [{ kind: 'person' }, 'WAITING'],
        // An older companion names no writer and judged its own writers' parks: read as before.
        [undefined, 'WAITING'],
      ] as const) {
        const t = await asking()
        const op = companionPark(t, by as TaskWriter | undefined, byField)
        expect(op.by, 'the op carries its writer').toEqual(by)
        await applyTaskOp(op)
        expect((await getTask(t.id)).phase, `${way}, by ${by?.kind ?? 'nobody named'}`).toBe(phase)
      }
    })
  }
})

describe('the writer of a write', () => {
  it('is named from the write options, read back from the wire, and only a person counts', () => {
    expect(writerOf({ byPerson: true })).toEqual({ kind: 'person' })
    expect(writerOf({ byPerson: true, actorSid: 's1' })).toEqual({ kind: 'session', sid: 's1' })
    expect(writerOf(undefined)).toEqual({ kind: 'walnut' })
    expect(parseTaskWriter({ kind: 'person' })).toEqual({ kind: 'person' })
    // A writer named but malformed is Walnut's own, never a person's; none named stays none.
    expect(parseTaskWriter({ kind: 'session', sid: 'a b' })).toEqual({ kind: 'walnut' })
    expect(parseTaskWriter('person')).toEqual({ kind: 'walnut' })
    expect(parseTaskWriter(undefined)).toBeUndefined()
    expect(personWrote({ kind: 'person' })).toBe(true)
    expect(personWrote({ kind: 'walnut' })).toBe(false)
    expect(personWrote(undefined)).toBe(false)
    expect(opByPerson(undefined)).toBe(true)
    expect(opByPerson({ kind: 'walnut' })).toBe(false)
  })

  it('rides the update events of every phase write the companion forwards', async () => {
    const seen: unknown[] = []
    bus.subscribe('test-writer', (e) => { if ((e.data as { task?: Task }).task?.title === 'Water the seedlings') seen.push((e.data as { by?: unknown }).by) }, { global: true, interest: ['task:updated'] })
    try {
      const id = (await addTask({ title: 'Water the seedlings', project: 'Garden' })).task.id
      await updateTask(id, { phase: 'IN_PROGRESS' }, { source: 'api', byPerson: true })
      await updateTask(id, { phase: 'NEED_ACTION' }, { source: 'api', actorSid: 'sid-x' })
      await updateTaskRaw(id, { phase: 'IN_PROGRESS' }, { source: 'status-report', emitEvent: true })
      await vi.waitFor(() => expect(seen).toEqual([{ kind: 'person' }, { kind: 'session', sid: 'sid-x' }, { kind: 'walnut' }]))
    } finally { bus.unsubscribe('test-writer') }
  })
})

describe('a close or a park a person makes on the companion is theirs on the Mac', () => {
  /** The close routes of the console and the phone, over HTTP: the event each emits, the op the companion builds from it, and the Mac's row. */
  it('from every close route and park route, and only a person\'s: a session\'s is not', async () => {
    const [{ default: express }, { tasksRouter }, { taskV1Router }, { apiV1Router }] = await Promise.all([import('express'), import('../../src/web/routes/tasks.js'), import('../../src/web/routes/task-v1.js'), import('../../src/web/routes/api-v1.js')])
    const app = express()
    app.use(express.json())
    app.use('/api/tasks', tasksRouter)
    app.use('/api/v1', apiV1Router)
    app.use('/api/v1', taskV1Router)
    const server = await new Promise<import('node:http').Server>((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)) })
    const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const seen = new Map<string, { task: Task; fields?: string[]; by?: TaskWriter }>()
    bus.subscribe('test-close-writer', (e) => { const d = e.data as { task?: Task; fields?: string[]; by?: TaskWriter }; if ((d.task?.phase === 'COMPLETE' || d.task?.phase === 'WAITING') && d.fields?.includes('phase')) seen.set(d.task.id, d as never) }, { global: true, interest: ['task:updated', 'task:completed'] })
    try {
      const LATER = new Date(Date.now() + 86_400_000).toISOString()
      const routes: Array<[string, (id: string) => [string, string, unknown?]]> = [
        // What the phone's app calls (ios-native TasksStore.toggleDone and its phase menu).
        ['the phone\'s swipe to done', (id) => ['PATCH', `/api/v1/tasks/${id}`, { status: 'done' }]],
        ['the phone\'s phase pick', (id) => ['PATCH', `/api/v1/tasks/${id}`, { phase: 'COMPLETE' }]],
        ['the v1 complete', (id) => ['POST', `/api/v1/tasks/${id}/complete`, {}]],
        ['the console\'s complete', (id) => ['POST', `/api/tasks/${id}/complete`]],
        ['the console\'s toggle', (id) => ['POST', `/api/tasks/${id}/toggle-complete`]],
        ['a phase edit', (id) => ['PATCH', `/api/tasks/${id}`, { phase: 'COMPLETE' }]],
        ['the phone\'s Later', (id) => ['PATCH', `/api/v1/tasks/${id}`, { phase: 'WAITING', wait_until: LATER }]],
        ['a park by a phase edit', (id) => ['PATCH', `/api/tasks/${id}`, { phase: 'WAITING', wait_until: LATER }]],
        ['a batch', (id) => ['POST', '/api/v1/tasks/batch/phase', { task_ids: [id], phase: 'COMPLETE' }]],
      ]
      for (const [name, call] of routes) for (const byUser of [true, false]) {
        const id = (await addTask({ title: 'Mulch the roses', project: 'Garden' })).task.id
        const before = await getTask(id)
        const [method, url, body] = call(id)
        const res = await fetch(at + url, { method, headers: { 'content-type': 'application/json', ...(byUser ? {} : { 'x-walnut-caller-sid': 'sid-of-a-session' }) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
        expect(res.status, `${name}: ${await res.clone().text()}`).toBeLessThan(300)
        await vi.waitFor(() => expect(seen.has(id), name).toBe(true))
        const ev = seen.get(id)!
        // The Mac's own row, as it was: the same op reaches it as the companion's subscriber sends it.
        const closedThere = ev.task
        await updateTask(id, { phase: 'TODO' }, { source: 'api', byPerson: true })
        await updateTaskRaw(id, { field_at: { ...(before.field_at ?? {}), phase: before.created_at } } as never)
        noteKnownTaskRows([before])
        const fields = companionFieldWrites({ ...closedThere, field_at: { ...(closedThere.field_at ?? {}), phase: new Date(Date.now() + 1000).toISOString() } } as Task, ev.fields)
        // Always by field: the Mac's old whole-row write (task-outbox.ts) knows nothing of a message the user sent since.
        expect(fields?.phase, `${name}: the phase by field`).toBeTruthy()
        await applyTaskOp(buildTaskOp({ type: 'update', task: closedThere, touched: ev.fields, ...(fields ? { fields } : {}), by: ev.by ?? { kind: 'walnut' } } as never))
        const mac = await getTask(id)
        const who = `${name}, by ${byUser ? 'a person' : 'a session'}`
        if (closedThere.phase === 'WAITING') {
          expect(mac, who).toMatchObject({ phase: 'WAITING', wait_until: LATER })
          expect(!!mac.person_parked_at, who).toBe(byUser)
          continue
        }
        expect(mac.phase, name).toBe('COMPLETE')
        expect(mac.completed_by_person ?? false, who).toBe(byUser)
      }
    } finally {
      bus.unsubscribe('test-close-writer')
      await new Promise<void>((ok) => server.close(() => ok()))
    }
  }, 60_000)
})

describe('every way a task write is forwarded carries its writer', () => {
  const read = (f: string) => fss.readFileSync(path.join(ROOT, f), 'utf-8')
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const srcFiles = (): string[] => {
    const out: string[] = []
    const walk = (dir: string) => {
      for (const e of fss.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) walk(rel)
        else if (e.name.endsWith('.ts')) out.push(rel)
      }
    }
    walk('src')
    return out
  }

  it('the update events of the two phase writes name the writer', () => {
    const tm = code(read('src/core/task-manager.ts'))
    expect(tm).toMatch(/bus\.emit\(EventNames\.TASK_UPDATED, \{ task, fields: \[\.\.\.new Set\(touchedFields\)\], by: writerOf\(eventOptions\) \}/)
    expect(tm).toMatch(/bus\.emit\(eventName, \{ task: updated, fields: rawWritten, by: writerOf\(opts\) \}/)
  })

  it('every update op is built by the two known builders, and both keep the writer', () => {
    // buildTaskOp (the companion's send) and parseTaskOpParams (the Mac's relay). recordTaskOp,
    // the retired git lane, builds `type: op.type` and is called by nothing in production.
    const builders = srcFiles().filter((f) => /\btype: 'update', at\b/.test(code(read(f))))
    expect(builders.sort()).toEqual(['src/core/sessions/session-controls.ts', 'src/core/task-queue.ts'])
    expect(read('src/core/task-queue.ts')).toMatch(/\.\.\.\(op\.by \? \{ by: op\.by \} : \{\}\)/)
    expect(read('src/core/sessions/session-controls.ts')).toMatch(/const by = parseTaskWriter\(raw\.by\)[\s\S]{0,600}\.\.\.\(by \? \{ by \} : \{\}\)/)
  })

  it('every update the companion dispatches passes the event\'s writer on', () => {
    const calls = srcFiles().flatMap((f) => [...code(read(f)).matchAll(/dispatchTaskOp\(\{\s*type: 'update'[\s\S]*?\}\)\s*$/gm)].map((m) => ({ f, text: m[0] })))
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(c.text, c.f).toMatch(/\bby: data\.by \?\? \{ kind: 'walnut' \}/)
  })

  it('every route that writes phases in a batch passes its writer and names it on each event', () => {
    const callers = srcFiles().filter((f) => f !== 'src/core/task-manager.ts' && /\bsetPhaseBulk\(/.test(code(read(f))))
    expect(callers.length).toBeGreaterThan(0)
    for (const f of callers) {
      const text = code(read(f))
      expect(text, f).toMatch(/setPhaseBulk\([^()]*(?:\([^()]*\))?[^()]*, writer\)/)
      expect(text, f).toMatch(/bus\.emit\(eventName, \{ task(?:, fields(?:: phaseWriteFields\([^()]*\))?)?, by: writerOf\(writer\) \}/)
    }
  })

  it('every event that says a task was completed names who completed it', () => {
    // A completion that names nobody is forwarded as Walnut's own, and a late record of a user
    // message could then reopen a task a person closed. The phone and console routes must name them.
    const emits = srcFiles().flatMap((f) => {
      const text = code(read(f))
      const named = /\beventName = [^\n]*TASK_COMPLETED/.test(text) ? /bus\.emit\((?:EventNames\.TASK_COMPLETED|eventName), \{[\s\S]*?\}, \[/g : /bus\.emit\(EventNames\.TASK_COMPLETED, \{[\s\S]*?\}, \[/g
      return [...text.matchAll(named)].map((m) => ({ f, text: m[0] }))
    })
    expect(emits.length).toBeGreaterThan(5)
    for (const e of emits) expect(e.text, e.f).toMatch(/\bby: /)
  })

  it('the companion journal records a person\'s write as theirs, and never folds it into another writer\'s', () => {
    const journals = srcFiles().filter((f) => /\bjournalTaskFields\(\{/.test(code(read(f))))
    // The other takes over what a session's own process manager kept: a session's write, always with its id, never a person's.
    expect(journals.sort()).toEqual(['src/core/leader/own-machine-writes.ts', 'src/core/task-queue.ts'])
    expect(read('src/core/leader/own-machine-writes.ts')).toMatch(/journalTaskFields\(\{[^\n]*made: \{[^\n]*sid: w\.sid \}/)
    expect(read('src/core/leader/own-machine-writes.ts')).toContain("typeof w.sid === 'string' && !!w.sid")
    expect(read('src/core/task-queue.ts')).toMatch(/journalTaskFields\(\{[^\n]*personWrote\(op\.by\)/)
    expect(read('src/core/companion-journal.ts')).toMatch(/\.\.\.\(input\.person \? \{ person: true \} : \{\}\)/)
    expect(read('src/providers/offline-journal-core.ts')).toMatch(/\(last\.person === true\) !== \(body\.person === true\)\) return \{ kind: 'none' \}/)
  })

  it('the Mac reads a forwarded write as a person\'s only from its writer', () => {
    const outbox = code(read('src/core/task-outbox.ts'))
    expect(outbox).toMatch(/const person = op\.type === 'update' && opByPerson\(op\.by\)/)
    // The one other: the projection reopen on the companion, a copy of the Mac's own phase.
    expect([...outbox.matchAll(/byPerson: true/g)]).toHaveLength(1)
    expect(outbox).toMatch(/byPerson: person \}\)/)
    expect(outbox).toMatch(/source: 'cloud-outbox', byPerson: person,/)
    expect(read('src/core/offline-merge/companion-op.ts')).toMatch(/opByPerson\(op\.by\) \? \{ person: true \} : \{\}/)
    expect(read('src/core/offline-merge/apply-fields.ts')).toMatch(/const byPerson = record\.actor\?\.kind === 'device' \|\| record\.person === true;[\s\S]*\.\.\.\(byPerson \? \{ byPerson: true \} : \{\}\)/)
  })
})
