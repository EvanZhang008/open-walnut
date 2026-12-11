/**
 * ops/close-call.ts reads a call the way the op executor reads it (round 1 review of the held close,
 * 2026-12-08: `task_complete {task_id: <own task>, result}` passed the host's hold and the cloud
 * companion's refusal, which read only `id`, and the companion completed the task at once).
 *
 *   pins     each close op's keys, its own other names and retired keys, and a strict list's item keys
 *            are the registry's; the keys the executor takes out before it reads a call are its own
 *   samples  each generated sample (tests/helpers/close-call-samples.ts: every name the executor's
 *            renaming rules read) closes what the executor closes with it, or nothing when the
 *            executor refuses the call
 *   api      a close route in another letter case, with escapes or a doubled `/`, is a close (the
 *            server's routers take a path in any case); other routes and methods are not
 *   bulk     a bulk call with rows taken out is the rest as the executor reads it
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { getOp } from '../../src/ops/index.js'
import { CALL_ID_ARG } from '../../src/lib/op-call-id.js'
import { FULL_ALIAS, FULL_ARG } from '../../src/ops/answer.js'
import { CALL_META_KEYS, CLOSE_OPS, CLOSE_OP_INPUTS, bulkWithout, closesOfCall, readAsExecutor } from '../../src/ops/close-call.js'
import { closeSamples, executorCloses, spellingsOf, taskIdNames } from '../helpers/close-call-samples.js'

const OWN = 'mtaskaaa-0001'
const OTHER = 'mtaskbbb-0002'

type Def = { type: string; innerType?: unknown; in?: unknown; element?: unknown; shape?: Record<string, unknown> }
const defOf = (s: unknown): Def => (s as { _zod: { def: Def } })._zod.def
function unwrapped(s: unknown): unknown {
  for (let d = defOf(s); ['optional', 'nullable', 'default', 'prefault', 'readonly', 'pipe'].includes(d.type); d = defOf(s)) s = d.type === 'pipe' ? d.in : d.innerType
  return s
}
/** The keys of a list's object items, when the schema is a list of objects. */
function itemKeys(schema: unknown): string[] | null {
  const d = defOf(unwrapped(schema))
  if (d.type !== 'array') return null
  const el = defOf(unwrapped(d.element))
  return el.type === 'object' ? Object.keys(el.shape ?? {}) : null
}

describe('close-call.ts holds each close op as the registry declares it', () => {
  it('the keys, other names, retired keys and list items of every close op are the registry\'s', () => {
    for (const name of CLOSE_OPS) {
      const op = getOp(name)
      expect(op, name).toBeTruthy()
      const spec = CLOSE_OP_INPUTS[name]
      expect([...spec.keys].sort(), `${name}: its keys`).toEqual(Object.keys(op!.input).sort())
      expect(spec.renamedInput ?? [], `${name}: renamedInput`).toEqual(op!.renamedInput ?? [])
      expect(spec.retiredInput ?? [], `${name}: retiredInput`).toEqual(op!.retiredInput ?? [])
      const lists = Object.entries(op!.input).flatMap(([k, s]) => { const keys = itemKeys(s); return keys ? [{ list: k, keys: keys.sort() }] : [] })
      expect(lists, `${name}: a list of objects the op validates`).toEqual(spec.items ? [{ list: spec.items.list, keys: [...spec.items.keys].sort() }] : [])
    }
  })

  it('the keys taken out before a call is read are the ones executeOp takes out', () => {
    expect(CALL_META_KEYS).toEqual([CALL_ID_ARG, FULL_ARG, FULL_ALIAS])
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/ops/executor.ts'), 'utf8')
    const body = src.slice(src.indexOf('export async function executeOp('))
    const before = body.slice(0, body.indexOf('parseOpArgs(op, given)'))
    const taken = [...before.matchAll(/Object\.hasOwn\(\w+, ([^)]+)\)/g)].map((m) => m[1]!)
    expect([...new Set(taken)].sort(), 'executeOp takes another key out of a call before it reads it: add it to CALL_META_KEYS').toEqual(["'_call_id'", 'FULL_ALIAS', 'FULL_ARG'])
  })
})

describe('every sample closes what the executor closes with it', () => {
  const samples = closeSamples(OWN, OTHER)

  it('the samples are generated from the executor\'s renaming rules', () => {
    expect(taskIdNames()).toEqual(expect.arrayContaining(['id', 'ID', 'Id', 'task', 'Task', 'task_id', 'taskId', 'TaskId', 'TASK_ID', 'task-id']))
    expect(spellingsOf('not_done')).toEqual(expect.arrayContaining(['notDone', 'NOT_DONE', 'not-done']))
    expect(samples.length).toBeGreaterThan(80)
  })

  it('the same task references, each named as the call names it, or none when the executor refuses the call', () => {
    const wrong: string[] = []
    for (const s of samples) {
      // A call the executor refuses closes nothing.
      const want = executorCloses(s.name, s.args) ?? []
      const got = closesOfCall(s.name, JSON.parse(JSON.stringify(s.args)))?.rows.map((r) => r.ref) ?? []
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${s.label}: the executor closes ${JSON.stringify(want)}, close-call.ts reads ${JSON.stringify(got)}`)
    }
    expect(wrong).toEqual([])
  })

  it('a call the executor refuses for a key is no call close-call.ts reads; one it takes is read with the executor\'s keys', () => {
    for (const s of samples) {
      const want = executorCloses(s.name, s.args)
      const read = readAsExecutor(s.name, JSON.parse(JSON.stringify(s.args)))
      if (want === null) {
        // Refused for a value is the leader's to say; refused for a key is no close here either.
        if (read) expect(Object.keys(read).every((k) => CLOSE_OP_INPUTS[s.name as keyof typeof CLOSE_OP_INPUTS].keys.includes(k)), s.label).toBe(true)
        continue
      }
      expect(read, s.label).not.toBeNull()
      for (const k of Object.keys(read!)) expect(CLOSE_OP_INPUTS[s.name as keyof typeof CLOSE_OP_INPUTS].keys, `${s.label}: ${k}`).toContain(k)
    }
  })

  it('the incident\'s call (task_id) and the other names of the review are closes of the task they name', () => {
    for (const [name, args] of [
      ['task_complete', { task_id: OWN, result: 'Shipped' }], ['task_complete', { taskId: OWN }], ['task_complete', { task: OWN }],
      ['task_complete', { ID: OWN }], ['task_complete', { Id: OWN, summary: 'Shipped' }], ['task_update', { task_id: OWN, Phase: 'COMPLETE' }],
    ] as Array<[string, Record<string, unknown>]>) {
      expect(closesOfCall(name, args)?.rows.map((r) => r.ref), JSON.stringify(args)).toEqual([OWN])
    }
    // task_update takes no `status`: the executor refuses the call, so it closes nothing.
    expect(closesOfCall('task_update', { id: OWN, status: 'done' })).toBeNull()
  })
})

describe('an `api` call to a close route, as the server\'s routers read its path', () => {
  it('in any letter case, with escapes or a doubled slash, POST complete and toggle-complete and PATCH to COMPLETE are closes', () => {
    for (const [args, toggle] of [
      [{ method: 'POST', path: `/api/v1/tasks/${OWN}/complete` }, false],
      [{ method: 'POST', path: `/api/V1/TASKS/${OWN}/Complete` }, false],
      [{ method: 'POST', path: `/api/Tasks/${OWN}/Toggle-Complete` }, true],
      [{ method: 'POST', path: `/api/tasks//${encodeURIComponent(OWN)}/complete/` }, false],
      [{ method: 'POST', path: `/api/tasks/${OWN}/complete?x=1` }, false],
      [{ method: 'PATCH', path: `/api/V1/tasks/${OWN}`, body: { phase: 'COMPLETE' } }, false],
      [{ method: 'PATCH', path: `/api/tasks/${OWN}`, body: { status: 'done' } }, false],
    ] as Array<[Record<string, unknown>, boolean]>) {
      const c = closesOfCall('api', args)
      expect(c?.rows.map((r) => [r.ref, r.op, r.toggle === true]), JSON.stringify(args)).toEqual([[OWN, 'api', toggle]])
    }
  })

  it('a read, another route, a lower-case method (the op refuses it) or a path the op refuses is no close', () => {
    for (const args of [
      { method: 'GET', path: `/api/v1/tasks/${OWN}` },
      { method: 'PATCH', path: `/api/v1/tasks/${OWN}`, body: { title: 'x' } },
      { method: 'PUT', path: `/api/v1/tasks/${OWN}/note`, body: { note: 'COMPLETE' } },
      { method: 'POST', path: `/api/v1/tasks/${OWN}/complete/extra` },
      { method: 'post', path: `/api/v1/tasks/${OWN}/complete` },
      { method: 'POST', path: `/API/v1/tasks/${OWN}/complete` },
      { method: 'POST', path: `/api/v1/tasks/${OWN}/complete`, colour: 'red' },
    ]) expect(closesOfCall('api', args), JSON.stringify(args)).toBeNull()
  })
})

describe('a bulk call with rows taken out', () => {
  it('is the rest as the executor reads it, or nothing when no row is left', () => {
    const c = closesOfCall('task_update_bulk', { Updates: [{ id: OTHER, title: 'x', priority: 'important' }, { id: OWN, phase: 'COMPLETE' }] })!
    expect(c.rows.map((r) => [r.ref, r.index])).toEqual([[OWN, 1]])
    expect(bulkWithout('task_update_bulk', c.read, new Set([1]))).toEqual({ updates: [{ id: OTHER, title: 'x', priority: 'important' }] })
    // A retired key of a row is dropped before the list's other name is read (dropRetiredInput, then the renames): refused whole, as the executor does.
    const late = { Updates: [{ id: OWN, phase: 'COMPLETE', wait_report: 'old words' }] }
    expect(executorCloses('task_update_bulk', late)).toBeNull()
    expect(closesOfCall('task_update_bulk', late)).toBeNull()
    const b = closesOfCall('task_complete_bulk', { IDS: [OWN, OTHER, ` ${OWN}`] })!
    expect(b.rows.map((r) => [r.ref, r.index])).toEqual([[OWN, 0], [OTHER, 1], [OWN, 2]])
    expect(bulkWithout('task_complete_bulk', b.read, new Set([0, 2]))).toEqual({ ids: [OTHER] })
    expect(bulkWithout('task_complete_bulk', b.read, new Set([0, 1, 2]))).toBeNull()
  })
})
