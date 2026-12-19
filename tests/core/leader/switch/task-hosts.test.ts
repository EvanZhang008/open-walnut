/**
 * Where a task's recorded folder and workspace live, after a switch between machines
 * (src/core/leader/switch/task-hosts.ts): a place on the old leader's own machine names the old
 * machine's host row now, a place that named the new leader's own row is `__local__`, a place on any
 * other host keeps it, a folder in the old data home stays `__local__`, the switch back is the same rule
 * with the machines swapped, and a promotion resumed after a kill changes nothing more.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import Database from '../../../../src/lib/sqlite.js'
import { moveTaskHosts, taskHostsFile, taskHostsMarked } from '../../../../src/core/leader/switch/task-hosts.js'
import { describePromotion, promoteCopy } from '../../../../src/core/leader/switch/promote.js'
import { recordedFolderHost } from '../../../../src/core/sessions/folder-record.js'
import { setMachineIdHomeForTest } from '../../../../src/core/machine-id.js'

let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-task-hosts-')) })
afterEach(() => {
  const open = (p: string) => { try { fs.chmodSync(p, 0o700) } catch { /* gone */ } }
  const walk = (p: string) => { open(p); if (fs.statSync(p).isDirectory()) for (const e of fs.readdirSync(p)) walk(path.join(p, e)) }
  if (fs.existsSync(root)) walk(root)
  fs.rmSync(root, { recursive: true, force: true })
})

type Payload = Record<string, unknown>
const OLD = '/srv/a/home'

function writeTasks(home: string, rows: Array<[string, Payload | string | null]>): void {
  const dir = path.join(home, 'tasks')
  fs.mkdirSync(dir, { recursive: true })
  const db = new Database(path.join(dir, 'tasks.sqlite'))
  try {
    db.exec('CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT, payload TEXT)')
    const put = db.prepare('INSERT OR REPLACE INTO tasks (id, title, payload) VALUES (?, ?, ?)')
    for (const [id, p] of rows) put.run(id, id, p === null || typeof p === 'string' ? p : JSON.stringify(p))
  } finally { db.close() }
}

function readTasks(home: string): Record<string, Payload | string | null> {
  const db = new Database(path.join(home, 'tasks', 'tasks.sqlite'))
  try {
    const rows = db.prepare('SELECT id, payload FROM tasks ORDER BY id').all() as Array<{ id: string; payload: string | null }>
    return Object.fromEntries(rows.map((r) => {
      if (r.payload === null) return [r.id, null]
      try { return [r.id, JSON.parse(r.payload) as Payload] } catch { return [r.id, r.payload] }
    }))
  } finally { db.close() }
}

/** Each task's folder host and workspace host, as the store holds them. */
function hostsOf(home: string): Record<string, { folder?: unknown; workspace?: unknown }> {
  const out: Record<string, { folder?: unknown; workspace?: unknown }> = {}
  for (const [id, p] of Object.entries(readTasks(home))) {
    if (!p || typeof p !== 'object') continue
    const place = p.cwd_place as { host?: unknown } | undefined
    const ws = p.workspace as { host?: unknown } | undefined
    out[id] = { ...(place ? { folder: place.host } : {}), ...(ws ? { workspace: ws.host } : {}) }
  }
  return out
}

const at = (cwd: string, host: string) => ({ cwd, cwd_place: { host, cwd } })
const FLEET: Array<[string, Payload | string | null]> = [
  ['own-local', { ...at('/home/a/repo', '__local__'), note: 'kept' }],
  ['own-empty', at('/home/a/x', '')],
  ['own-word', at('/home/a/y', 'local')],
  ['on-b', at('/srv/b/repo', 'machine-b')],
  ['on-h', at('/opt/h', 'machine-h')],
  ['old-row', { cwd: '/home/a/old' }],
  ['ws-local', { cwd: '/home/a/repo', workspace: { host: '__local__', root: '/home/a/ws/1', cwd: '/home/a/ws/1' } }],
  ['ws-on-b', { workspace: { host: 'machine-b', root: '/srv/b/ws/2' } }],
  ['ws-and-folder', { ...at('/home/a/z', '__local__'), workspace: { host: 'machine-b', root: '/srv/b/ws/3' } }],
  ['bad-json', '{ not json'],
  ['no-payload', null],
]

describe('moveTaskHosts', () => {
  it('a place on the old leader\'s own machine names the old machine, a place on the new machine\'s row is local, any other host stays', () => {
    const home = path.join(root, 'home')
    writeTasks(home, FLEET)
    const r = moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    expect(r).toEqual({ toOldMachine: 5, toOwnDaemon: 3, alreadyDone: false })
    expect(hostsOf(home)).toEqual({
      'own-local': { folder: 'machine-a' }, 'own-empty': { folder: 'machine-a' }, 'own-word': { folder: 'machine-a' },
      'on-b': { folder: '__local__' }, 'on-h': { folder: 'machine-h' }, 'old-row': {},
      'ws-local': { workspace: 'machine-a' }, 'ws-on-b': { workspace: '__local__' },
      'ws-and-folder': { folder: 'machine-a', workspace: '__local__' },
    })
    const tasks = readTasks(home)
    // Only the host changes: the folder, the rest of the payload and the rows it cannot read stay.
    expect(tasks['own-local']).toEqual({ cwd: '/home/a/repo', cwd_place: { host: 'machine-a', cwd: '/home/a/repo' }, note: 'kept' })
    expect(tasks['old-row']).toEqual({ cwd: '/home/a/old' })
    expect(tasks['bad-json']).toBe('{ not json')
    expect(tasks['no-payload']).toBeNull()
    expect(taskHostsMarked(home, 's1')).toBe(true)
    // The reader sees the old machine as the folder's host now.
    expect(recordedFolderHost(tasks['own-local'] as Payload)).toBe('machine-a')
    expect(recordedFolderHost(tasks['on-b'] as Payload)).toBe('__local__')
  })

  it('the switch back is the same rule the other way, and each switch runs once', () => {
    const home = path.join(root, 'home')
    writeTasks(home, FLEET)
    const before = hostsOf(home)
    moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    const after = hostsOf(home)
    expect(moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, alreadyDone: true })
    expect(hostsOf(home)).toEqual(after)
    // Back on A: B is the old leader now, and the places that named A's row are A's own again.
    expect(moveTaskHosts(home, 's2', { oldMachine: 'machine-b', newMachine: 'machine-a' })).toEqual({ toOldMachine: 3, toOwnDaemon: 5, alreadyDone: false })
    const back = hostsOf(home)
    // '' and 'local' come back as '__local__': the same machine, named the one way.
    expect(back).toEqual({ ...before, 'own-empty': { folder: '__local__' }, 'own-word': { folder: '__local__' }, 'on-b': { folder: 'machine-b' }, 'ws-on-b': { workspace: 'machine-b' } })
  })

  it('a folder in the old data home stays local: the data home moves with the leader', () => {
    const home = path.join(root, 'home')
    writeTasks(home, [
      ['ask', at(OLD, '__local__')],
      ['in-home', at(`${OLD}/tasks/t1`, '__local__')],
      ['sibling', at(`${OLD}-other/x`, '__local__')],
      ['ws-in-home', { workspace: { host: '__local__', root: `${OLD}/ws/1` } }],
      ['elsewhere', at('/home/a/repo', '__local__')],
    ])
    expect(moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b', homeFrom: OLD })).toEqual({ toOldMachine: 2, toOwnDaemon: 0, alreadyDone: false })
    expect(hostsOf(home)).toEqual({
      ask: { folder: '__local__' }, 'in-home': { folder: '__local__' }, sibling: { folder: 'machine-a' },
      'ws-in-home': { workspace: '__local__' }, elsewhere: { folder: 'machine-a' },
    })
  })

  it('a folder that is this machine\'s after the switch names this machine; one moved to the old machine names none', () => {
    const home = path.join(root, 'home')
    const stamped = (cwd: string, host: string, machine?: string) => ({ cwd, cwd_place: { host, cwd, ...(machine ? { machine } : {}) } })
    writeTasks(home, [
      ['own', stamped('/home/a/repo', '__local__', 'id-a')],
      ['on-b', stamped('/srv/b/repo', 'machine-b')],
      ['ask', stamped(OLD, '__local__', 'id-a')],
      ['ws-on-b', { workspace: { host: 'machine-b', root: '/srv/b/ws/2' } }],
    ])
    moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b', homeFrom: OLD, here: 'id-b' })
    const tasks = readTasks(home)
    expect(tasks['own']).toEqual(stamped('/home/a/repo', 'machine-a'))
    expect(tasks['on-b']).toEqual(stamped('/srv/b/repo', '__local__', 'id-b'))
    expect(tasks['ask']).toEqual(stamped(OLD, '__local__', 'id-b'))
    // A workspace carries no stamp.
    expect(tasks['ws-on-b']).toEqual({ workspace: { host: '__local__', root: '/srv/b/ws/2' } })
    // Read on the new leader (id-b): each is known where it is.
    expect(['own', 'on-b', 'ask'].map((id) => recordedFolderHost(tasks[id] as Payload, { here: 'id-b' }))).toEqual(['machine-a', '__local__', '__local__'])
  })

  it('a \'__local__\' an older Walnut\'s switch left goes by the machine that wrote it (2026-12-19 review)', () => {
    // An older switch A to B kept A's rows '__local__' (stamped id-a) on B; this switch is B back to A.
    const home = path.join(root, 'home')
    const stamped = (cwd: string, host: string, machine?: string) => ({ cwd, cwd_place: { host, cwd, ...(machine ? { machine } : {}) } })
    writeTasks(home, [
      ['written-here', stamped('/Users/me/proj', '__local__', 'id-a')],
      ['written-by-old', stamped('/srv/b/repo', '__local__', 'id-b')],
      ['unstamped', stamped('/srv/b/other', '__local__')],
      ['written-by-third', stamped('/opt/c/repo', '__local__', 'id-c')],
    ])
    const r = moveTaskHosts(home, 's2', { oldMachine: 'machine-b', newMachine: 'machine-a', here: 'id-a', oldMachineId: 'id-b' })
    expect(r).toEqual({ toOldMachine: 2, toOwnDaemon: 0, alreadyDone: false })
    const tasks = readTasks(home)
    // This machine wrote it: still this machine's, known again here.
    expect(tasks['written-here']).toEqual(stamped('/Users/me/proj', '__local__', 'id-a'))
    expect(recordedFolderHost(tasks['written-here'] as Payload, { here: 'id-a' })).toBe('__local__')
    // The old leader wrote it, or no one said: the old machine's row, as before.
    expect(tasks['written-by-old']).toEqual(stamped('/srv/b/repo', 'machine-b'))
    expect(tasks['unstamped']).toEqual(stamped('/srv/b/other', 'machine-b'))
    // A third machine wrote it: left as it is, not known here rather than a wrong host.
    expect(tasks['written-by-third']).toEqual(stamped('/opt/c/repo', '__local__', 'id-c'))
    expect(recordedFolderHost(tasks['written-by-third'] as Payload, { here: 'id-a' })).toBeUndefined()
  })

  it('a switch an older Walnut made moves no host: its folders stamped with the old machine are not known on the new one', () => {
    // No task-hosts step ran: '__local__' still names the machine that wrote it, which no longer leads.
    const row = { cwd: '/home/a/repo', cwd_place: { host: '__local__', cwd: '/home/a/repo', machine: 'id-a' } }
    expect(recordedFolderHost(row, { here: 'id-b' })).toBeUndefined()
    expect(recordedFolderHost(row, { here: 'id-a' })).toBe('__local__')
  })

  it('every host field of the row follows the same rule (task-host-fields.ts)', () => {
    const home = path.join(root, 'home')
    const row = (local: string, b: string) => ({
      cwd: '/home/a/repo', cwd_place: { host: local, cwd: '/home/a/repo' },
      node_place: { host: b },
      workspace: { host: b, root: '/srv/b/ws', left: { to_host: local, at: 'x' }, pending_start: { caller_job: { plugin: 'p', job: 'j', host: local }, caller_program: { label: 'l', host: b, key_hash: 'h' } } },
      last_start: { id: 's', at: 'x', state: 'started', host: local },
      start_queue: { at: 'x', parent_id: 'p', caller_sid: 's', host: b, params: { host: local }, routine: { host: '' }, caller_program: { label: 'l', host: local, key_hash: 'h' } },
      routine_start: { launch: { host: b } },
      engine_switch: { id: 'e', state: 'done', at: 'x', from_session_id: 's', from_host: local, to: { engine: 'claude', host: b } },
      engine_fallback: { from: 'claude', to: 'codex', at: 'x' },
      program_owner: { label: 'l', host: local, key_hash: 'h', at: 'x' },
      transfer: { id: 't', stage: { host: b, path: '/x' } },
      // Named like a host, naming no machine: untouched.
      result_report: { at: 'x', not_done: [], host: 'local' },
      status_report: { source_host: 'local' },
    })
    writeTasks(home, [['all', row('__local__', 'machine-b')], ['tag', { start_queue: { host: '@gpu', params: { host: '@gpu' }, wait_for_host: true } }]])
    const r = moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    expect(r).toEqual({ toOldMachine: 10, toOwnDaemon: 7, alreadyDone: false })
    const got = readTasks(home)['all'] as Payload
    const want = row('machine-a', '__local__') as Payload
    // The fallback note named no host (this machine): the old machine's now.
    ;(want.engine_fallback as Record<string, unknown>).host = 'machine-a'
    ;((want.start_queue as Record<string, unknown>).routine as Record<string, unknown>).host = 'machine-a'
    expect(got).toEqual(want)
    // A `@tag` selector names no one machine.
    expect(readTasks(home)['tag']).toEqual({ start_queue: { host: '@gpu', params: { host: '@gpu' }, wait_for_host: true } })
  })

  it('a record an earlier version wrote (fields named by their object) still finishes the switch', () => {
    const home = path.join(root, 'home')
    writeTasks(home, [['own', at('/home/a/repo', '__local__')]])
    fs.mkdirSync(path.dirname(taskHostsFile(home, 's1')), { recursive: true })
    fs.writeFileSync(taskHostsFile(home, 's1'), JSON.stringify({ v: 1, oldMachine: 'machine-a', newMachine: null, toOld: [{ id: 'own', field: 'cwd_place' }], toLocal: [], at: 'x' }))
    expect(moveTaskHosts(home, 's1', { oldMachine: 'machine-a' })).toEqual({ toOldMachine: 1, toOwnDaemon: 0, alreadyDone: false })
    expect(hostsOf(home)['own']).toEqual({ folder: 'machine-a' })
  })

  it('without the new machine\'s key only the old leader\'s places move', () => {
    const home = path.join(root, 'home')
    writeTasks(home, FLEET)
    expect(moveTaskHosts(home, 's1', { oldMachine: 'machine-a' })).toMatchObject({ toOldMachine: 5, toOwnDaemon: 0 })
    expect(hostsOf(home)['on-b']).toEqual({ folder: 'machine-b' })
  })

  it('does nothing without the old machine, or when both machines have one key, or without a store', () => {
    const home = path.join(root, 'home')
    writeTasks(home, FLEET)
    const before = readTasks(home)
    const none = { toOldMachine: 0, toOwnDaemon: 0, alreadyDone: false }
    expect(moveTaskHosts(home, 's1', { newMachine: 'machine-b' })).toEqual(none)
    expect(moveTaskHosts(home, 's2', { oldMachine: 'machine-b', newMachine: 'machine-b' })).toEqual(none)
    expect(readTasks(home)).toEqual(before)
    expect(fs.existsSync(taskHostsFile(home, 's1'))).toBe(false)
    expect(moveTaskHosts(path.join(root, 'none'), 's1', { oldMachine: 'machine-a' })).toEqual(none)
  })

  it('a kill after the record or after the write: the rerun gives what one run gives', () => {
    const once = path.join(root, 'once')
    writeTasks(once, FLEET)
    moveTaskHosts(once, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    for (const hook of ['afterRecord', 'afterWrite'] as const) {
      const home = path.join(root, hook)
      writeTasks(home, FLEET)
      const kill = { [hook]: () => { throw new Error('killed') } }
      expect(() => moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' }, kill)).toThrow('killed')
      expect(taskHostsMarked(home, 's1')).toBe(false)
      expect(fs.existsSync(taskHostsFile(home, 's1'))).toBe(true)
      expect(moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })).toEqual({ toOldMachine: 5, toOwnDaemon: 3, alreadyDone: false })
      expect(hostsOf(home)).toEqual(hostsOf(once))
      expect(moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' }).alreadyDone).toBe(true)
      expect(hostsOf(home)).toEqual(hostsOf(once))
    }
  })

  it('a task added between the kill and the rerun is left as it is: the record names the places this switch moved', () => {
    const home = path.join(root, 'home')
    writeTasks(home, FLEET)
    expect(() => moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' }, { afterRecord: () => { throw new Error('killed') } })).toThrow('killed')
    writeTasks(home, [['late', at('/home/b/late', '__local__')]])
    moveTaskHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    expect(hostsOf(home)['late']).toEqual({ folder: '__local__' })
    expect(hostsOf(home)['own-local']).toEqual({ folder: 'machine-a' })
  })
})

describe('promoteCopy between machines: the tasks\' folders', () => {
  // This machine's id from the test's own home, never the account's.
  beforeEach(() => setMachineIdHomeForTest(root))
  afterEach(() => setMachineIdHomeForTest(null))
  function copyWithTasks(standby: string): void {
    const copy = path.join(standby, 'copy')
    fs.mkdirSync(copy, { recursive: true })
    fs.writeFileSync(path.join(copy, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, standby: { dir: '/old/target' } }))
    writeTasks(copy, [
      ['own', at('/home/a/repo', '__local__')],
      ['on-b', at('/srv/b/repo', 'machine-b')],
      ['ask', at(OLD, '__local__')],
    ])
  }
  const input = (dir: string, extra: Record<string, unknown> = {}) => ({
    switchId: 's1', standbyDir: path.join(root, dir, 'standby'), home: path.join(root, dir, 'home'), previousHome: OLD,
    reverseStandbyDir: '/old/standby', ...extra,
  })

  it('swaps the hosts, moves a data-home folder to the new home, and runs once', async () => {
    copyWithTasks(path.join(root, 'b', 'standby'))
    const home = path.join(root, 'b', 'home')
    const r = await promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' }))
    expect(r.taskHosts).toEqual({ toOldMachine: 1, toOwnDaemon: 1, alreadyDone: false })
    expect(describePromotion(r)).toMatch(/1 task folder\(s\) of the old leader's own Walnut server now on host machine-a, 1 of this machine's now on its own Walnut server/)
    const tasks = readTasks(home)
    expect(tasks['own']).toEqual(at('/home/a/repo', 'machine-a'))
    // This machine's now, stamped with this machine's id (the leader that promotes).
    expect(tasks['on-b']).toEqual({ cwd: '/srv/b/repo', cwd_place: { host: '__local__', cwd: '/srv/b/repo', machine: expect.stringMatching(/^[0-9a-f]{32}$/) } })
    // The Ask's folder is the data home: still this machine's, and both copies of the path are the new home's.
    expect(tasks['ask']).toMatchObject(at(home, '__local__'))
    expect(recordedFolderHost(tasks['ask'] as Payload)).toBe('__local__')
    const again = await promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' }))
    expect(again.taskHosts?.alreadyDone).toBe(true)
    expect(readTasks(home)['own']).toEqual(at('/home/a/repo', 'machine-a'))
  })

  it('without a link back (one machine) no host moves', async () => {
    copyWithTasks(path.join(root, 'c', 'standby'))
    const home = path.join(root, 'c', 'home')
    const r = await promoteCopy(input('c'))
    expect(r.taskHosts).toBeUndefined()
    expect(fs.existsSync(taskHostsFile(home, 's1'))).toBe(false)
    expect(readTasks(home)['own']).toEqual(at('/home/a/repo', '__local__'))
  })
})
