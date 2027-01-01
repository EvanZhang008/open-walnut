/**
 * A session's task write on the cloud companion while the Mac is away: a field the Mac never takes
 * from the companion refuses the whole write there, so a write answered as saved is on the Mac when
 * it is back. 2026-12-27 review: `director` was set on the companion's copy, answered as saved, and
 * the Mac's merge left it out.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createBackupGateway, TASK_FIELDS_FOR_PRIMARY, type BackupGatewayDeps, type GatewayRequestFrame } from '../../src/core/leader/backup-gateway.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'
import { CLOSE_OP_INPUTS } from '../../src/ops/close-call.js'
import { PRIMARY_ONLY_UPDATE_FIELDS, WHOLE_ROW_CREATE_FIELDS } from '../../src/core/leader/primary-task-fields.js'
import { QUEUEABLE_TASK_FIELDS } from '../../src/providers/offline-host-core.js'

/** Words of the call itself, no task field: which task, the close gate's, the park gate's. */
const OF_THE_CALL = ['id', 'force', 'reason', 'user_words', 'waiting_on']
/** PATCH /api/v1/tasks/:id body names that are no field of their own (a content version). */
const OF_THE_PATCH = ['expectedHash']

function harness() {
  const leader = { leadFor: () => ({ walnutId: 'wprimary0001', epoch: 2 }), lostHost: () => {} } as unknown as BackupLeader
  const sent: Array<Record<string, any>> = []
  const ran: string[] = []
  const deps: BackupGatewayDeps = {
    leader,
    request: async (_host, cmd, params) => { if (cmd === 'gateway-result') sent.push(params); return { ok: true } },
    sessions: async () => [],
    findTask: async (id) => ({ id, title: 'Worker' }),
    executeOp: async (name) => { ran.push(name); return { ok: true, result: {} } },
  }
  const gw = createBackupGateway(deps)
  const call = async (name: string, args: Record<string, unknown>) => {
    await gw.handle('devbox', { relayId: 9, capability: 'tools.call', callerSid: 'aaaaaaaa-1111-4111-8111-111111111111', payload: { name, args }, walnutId: 'wprimary0001', epoch: 2 } as GatewayRequestFrame)
    return sent.at(-1)!
  }
  return { call, ran }
}

describe('the companion takes a task write only when the Mac will', () => {
  it('a field the Mac never takes refuses the whole write, one call or a row of a bulk one, under any name of the op', async () => {
    for (const [name, args, field] of [
      ['task_update', { id: 'mtaskbbb-0002', title: 'New', director: 'no' }, 'director'],
      ['task_update', { id: 'mtaskbbb-0002', Director: 'no' }, 'director'],
      ['task_update', { id: 'mtaskbbb-0002', report: { state: 'working' } }, 'report'],
      ['task_update_bulk', { updates: [{ id: 'mtaskccc-0003', title: 'x' }, { id: 'mtaskbbb-0002', director: 'yes' }] }, 'director'],
    ] as Array<[string, Record<string, unknown>, string]>) {
      const h = harness()
      expect(await h.call(name, args), JSON.stringify(args)).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'primary_fields', fields: [field] } })
      expect(h.ran).toEqual([])
    }
    const h = harness()
    await h.call('task_update', { id: 'mtaskbbb-0002', title: 'New' })
    expect(h.ran).toEqual(['task_update'])
  })

  it('every input of task_update is one the Mac merges, a word of the call, or refused', () => {
    const keys = [...CLOSE_OP_INPUTS.task_update.keys, ...CLOSE_OP_INPUTS.task_update_bulk.items!.keys]
    const known = new Set<string>([...QUEUEABLE_TASK_FIELDS, ...OF_THE_CALL, ...TASK_FIELDS_FOR_PRIMARY])
    expect(keys.filter((k) => !known.has(k)), 'the Mac would never hear of it: merge it, or refuse it on the companion (TASK_FIELDS_FOR_PRIMARY)').toEqual([])
  })

  it('every body field of PATCH /api/v1/tasks/:id is one the Mac merges, or refused on the companion', () => {
    const src = fs.readFileSync('src/web/routes/api-v1.ts', 'utf8')
    const route = src.slice(src.indexOf("apiV1Router.patch('/tasks/:id',"))
    const body = /const \{([^}]*)\} = \(req\.body \?\? \{\}\)/.exec(route)![1]!
    const names = body.split(',').map((p) => p.trim().split(':')[0]!.trim()).filter(Boolean)
    expect(names).toEqual(expect.arrayContaining(['title', 'director', 'threads_on']))
    const known = new Set<string>([...QUEUEABLE_TASK_FIELDS, ...OF_THE_PATCH, ...Object.keys(PRIMARY_ONLY_UPDATE_FIELDS)])
    expect(names.filter((n) => !known.has(n))).toEqual([])
  })

  it('every field an update of a task may set is one the Mac merges, refused on the companion, or named here', () => {
    const src = fs.readFileSync('src/core/task-manager.ts', 'utf8')
    const body = /export interface UpdateTaskInput \{([\s\S]*?)\n\}/.exec(src)![1]!
    const names = [...body.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]!)
    expect(names).toEqual(expect.arrayContaining(['title', 'director', 'pr_wake']))
    /** Another way to write a merged field. */
    const WRITES_MERGED = ['add_tags', 'remove_tags', 'set_tags', 'add_link_tags', 'remove_link_tags', 'add_link_names', 'made_link_tags', 'made_links_at', 'add_depends_on', 'remove_depends_on', 'set_depends_on']
    const known = new Set<string>([...QUEUEABLE_TASK_FIELDS, ...WRITES_MERGED, ...Object.keys(PRIMARY_ONLY_UPDATE_FIELDS)])
    expect(names.filter((n) => !known.has(n)), 'the Mac would never hear of it: merge it, or add it to PRIMARY_ONLY_UPDATE_FIELDS').toEqual([])
  })

  it('every field a create of a task may set is in the journal record, sends the whole row, or is named here', () => {
    const src = fs.readFileSync('src/core/task-manager.ts', 'utf8')
    const body = /export interface AddTaskInput \{([\s\S]*?)\n\}/.exec(src)![1]!
    const names = [...body.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]!)
    expect(names).toEqual(expect.arrayContaining(['title', 'source', 'director', 'cwd']))
    const ELSEWHERE: Record<string, string> = {
      source: 'a local choice is the row\'s sync_hold here', private_asked: 'with source: the same sync_hold, its `asked: private`', program_run: 'its tag', program_owner: 'stamped on the leader alone',
      cwd: 'the Mac works a session\'s folder out again as it makes the task; the web and the phone send none', cwd_place: 'with cwd',
      localUnknown: 'set by the Mac alone, as it takes a record', localAbove: 'with localUnknown', asyncPush: 'how the call runs', _skipPluginOps: 'how the call runs', explicitId: 'the record\'s task id', createdByOp: 'the record\'s op id', createdAt: 'the record\'s time',
    }
    const known = new Set<string>([...QUEUEABLE_TASK_FIELDS, ...WHOLE_ROW_CREATE_FIELDS, ...Object.keys(ELSEWHERE)])
    expect(names.filter((n) => !known.has(n)), 'a create kept in the journal would lose it: add it to WHOLE_ROW_CREATE_FIELDS').toEqual([])
  })
})
