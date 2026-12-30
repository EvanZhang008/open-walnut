/**
 * A finished move's packs leave both hosts, and nothing that may be the only copy goes with them
 * (src/core/transfer/pack-cleanup.ts, records-held.ts). 2026-12-26: finished task moves kept 1 GB of
 * packs on one machine for a week and 3 GB on a remote host for two months.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Host { files: Map<string, number>; down?: boolean }
const hosts = new Map<string, Host>()
const removed: string[] = []
/** A remote host's listing, from its files' paths. */
function ls(host: string, dir: string): Array<{ name: string; type: string; size?: number }> {
  const h = hosts.get(host)
  if (!h || h.down) throw new Error('unreachable')
  const out = new Map<string, { name: string; type: string; size?: number }>()
  for (const [p, size] of h.files) {
    if (!p.startsWith(`${dir}/`)) continue
    const [name, ...rest] = p.slice(dir.length + 1).split('/')
    out.set(name!, rest.length ? { name: name!, type: 'directory' } : { name: name!, type: 'file', size })
  }
  return [...out.values()]
}
vi.mock('../../../src/core/daemon-file-reader.js', () => ({
  DaemonFileReader: class {
    constructor(public host: string) {}
    async listDirStrict(dir: string) { return ls(this.host, dir).map((e) => e.name) }
    async listDirDetailed(dir: string) { return ls(this.host, dir) }
    async removePath(p: string) {
      const h = hosts.get(this.host)
      if (!h || h.down) throw new Error('unreachable')
      removed.push(`${this.host}:${p}`)
      for (const f of [...h.files.keys()]) if (f === p || f.startsWith(`${p}/`)) h.files.delete(f)
    }
  },
}))
vi.mock('../../../src/core/transfer/daemon-transfer-client.js', () => ({
  findTranscript: async (host: string, sid: string) => {
    const hit = [...hosts.get(host)?.files.keys() ?? []].filter((p) => p.startsWith('/fake-engine/') && p.endsWith(`/${sid}.jsonl`))
    return hit.length === 1 ? { kind: 'one', path: hit[0] } : { kind: 'none' }
  },
}))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ listConnectedDaemonsByHost: () => new Map([...hosts.keys()].map((h) => [h, []])) }))
let tasks: unknown[] = []
vi.mock('../../../src/core/task-manager.js', () => ({ taskStoreSnapshot: async () => tasks }))
let runs: Array<{ dirs: Array<{ host: string; dir: string }> }> = []
vi.mock('../../../src/core/subagents/left-runs.js', () => ({ listLeftRuns: () => runs }))
const flags = vi.hoisted(() => ({ ephemeral: false }))
vi.mock('../../../src/constants.js', async (orig) => {
  const real = await orig<typeof import('../../../src/constants.js')>()
  return { ...real, get IS_EPHEMERAL() { return flags.ephemeral } }
})

const { transfersDir } = await import('../../../src/core/transfer/workspace.js')
const { moveFilesOn, pruneLocalTransfers, pruneTransfers, releaseMove, releasePieces } = await import('../../../src/core/transfer/pack-cleanup.js')
const { describeMovedWork } = await import('../../../src/core/transfer/task-work.js')

const DAY = 86_400_000
const ID = '6f1c2a9e-3b4d-4c5e-8f70-1a2b3c4d5e6f'
const SID = '0b0b0b0b-1111-4222-8333-444444444444'
const MOVE = `xf-${ID}`
const LOCAL = transfersDir('__local__')
const REMOTE = transfersDir('devbox')
const at = (...p: string[]) => path.join(LOCAL, MOVE, ...p)

/** Files of the move's folder on this machine, `ageDays` old. */
function here(files: Record<string, string>, ageDays = 1): void {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true })
    fs.writeFileSync(at(rel), text)
  }
  const t = new Date(Date.now() - ageDays * DAY)
  fs.utimesSync(at(), t, t)
}
const there = (files: Record<string, number>) => { hosts.set('devbox', { files: new Map(Object.entries(files)) }) }
const has = (...rel: string[]) => fs.existsSync(at(...rel))

const line = (applied: boolean) => describeMovedWork([{ kind: 'repo', source: '/a', dest: '/b', applied, bytes: 1, branch: 'main' }], [])
/** The task's record of the move. */
function record(sw: Record<string, unknown>, task: Record<string, unknown> = {}): void {
  tasks = [{ id: 't', phase: 'IN_PROGRESS', engine_switch: { id: `es-${ID}`, state: 'done', move: true, from_host: 'devbox', to: { engine: 'claude', host: '__local__' }, moved: line(true), ...sw }, ...task }]
}

beforeEach(() => {
  expect(LOCAL).not.toBe(path.join(process.env.HOME ?? '', '.open-walnut-transfers'))
  hosts.clear(); removed.length = 0; tasks = []; runs = []; flags.ephemeral = false
})
afterEach(() => { fs.rmSync(at(), { recursive: true, force: true }) })

describe('a move that is done', () => {
  it('leaves neither host a pack, and keeps the records it carried', async () => {
    here({ '0/pack/repo.bundle': 'x', '12/pack/meta.json': 'x', [`claude/${SID}.jsonl`]: 'x' })
    there({ [`${REMOTE}/${MOVE}/0/pack/repo.bundle`]: 1, [`${REMOTE}/${MOVE}/1/pack/meta.json`]: 1, [`${REMOTE}/other/keep`]: 1 })
    const before = fs.statSync(at()).mtimeMs
    await releaseMove({ moveId: MOVE, sourceHost: 'devbox', targetHost: '__local__', waiting: [] })
    expect(fs.readdirSync(at())).toEqual(['claude'])
    // The week its records are kept counts from the move, not from this.
    expect(Math.abs(fs.statSync(at()).mtimeMs - before)).toBeLessThan(5)
    expect([...hosts.get('devbox')!.files.keys()]).toEqual([`${REMOTE}/other/keep`])
  })

  it('keeps on the new host the pack of a piece its session still sets up', async () => {
    here({ '0/pack/repo.bundle': 'x', '1/pack/repo.bundle': 'x' })
    there({ [`${REMOTE}/${MOVE}/1/pack/repo.bundle`]: 1 })
    await releaseMove({ moveId: MOVE, sourceHost: 'devbox', targetHost: '__local__', waiting: ['1'] })
    expect(has('0')).toBe(false)
    expect(has('1', 'pack', 'repo.bundle')).toBe(true)
    // The old host's stay too: nothing here tells whether it is the same machine under another name.
    expect(hosts.get('devbox')!.files.size).toBe(1)
  })

  it('goes on to the other host when one is out of reach, and the sweep takes what was missed', async () => {
    here({ '0/pack/repo.bundle': 'x' })
    there({ [`${REMOTE}/${MOVE}/0/pack/repo.bundle`]: 1 })
    hosts.get('devbox')!.down = true
    await releaseMove({ moveId: MOVE, sourceHost: 'devbox', targetHost: '__local__', waiting: [] })
    expect(has()).toBe(false)
    hosts.get('devbox')!.down = false
    record({})
    expect(await pruneTransfers()).toBe(1)
    expect(hosts.get('devbox')!.files.size).toBe(0)
  })

  it('removes nothing under a name that is not a move', async () => {
    there({ [`${REMOTE}/${MOVE}/0/pack/repo.bundle`]: 1 })
    expect(await releasePieces('devbox', '..')).toBe(0)
    expect(await releasePieces('devbox', `${MOVE}/../x`)).toBe(0)
    expect(removed).toEqual([])
  })

  it('two names of one machine: the shared folder keeps what the new session still sets up', async () => {
    there({ [`${REMOTE}/${MOVE}/0/pack/repo.bundle`]: 1, [`${REMOTE}/${MOVE}/1/pack/repo.bundle`]: 1 })
    hosts.set('devbox-net', hosts.get('devbox')!)
    await releaseMove({ moveId: MOVE, sourceHost: 'devbox', targetHost: 'devbox-net', waiting: ['0'] })
    expect([...hosts.get('devbox')!.files.keys()]).toEqual([`${REMOTE}/${MOVE}/0/pack/repo.bundle`])
    // The sweep knows no alias either.
    record({ to: { engine: 'claude', host: 'devbox-net' }, moved: line(false) })
    await pruneTransfers()
    expect(hosts.get('devbox')!.files.size).toBe(1)
  })

  it('an isolated server never reaches into another host in a sweep', async () => {
    there({ [`${REMOTE}/${MOVE}/0/pack/repo.bundle`]: 1 })
    record({})
    flags.ephemeral = true
    await pruneTransfers()
    expect(removed).toEqual([])
  })
})

describe('what the task records of a move says of its files', () => {
  const sw = (over: Record<string, unknown>) => ({ id: `es-${ID}`, state: 'done', move: true, from_host: 'devbox', to: { engine: 'claude', host: '__local__' }, moved: line(true), ...over }) as never
  const open = { phase: 'IN_PROGRESS' }
  it.each([
    ['queued', { state: 'pending' }, open, 'moving', 'moving'],
    ['running, or cut by a restart', { state: 'switching' }, open, 'moving', 'moving'],
    ['failed', { state: 'failed' }, open, undefined, undefined],
    ['an engine switch, not a move', { move: undefined }, open, undefined, undefined],
    ['done, all set up', {}, open, 'settled', 'settled'],
    ['done, a piece left to the session', { moved: line(false) }, open, 'waiting', undefined],
    ['the same, its task just complete', { moved: line(false) }, { phase: 'COMPLETE', completed_at: new Date().toISOString() }, 'waiting', undefined],
    ['the same, complete at an unknown time', { moved: line(false) }, { phase: 'COMPLETE' }, 'waiting', undefined],
    ['done by a boot after a restart, which does not know what was set up', { moved: undefined }, open, 'waiting', undefined],
    ['the same, complete for a week', { moved: line(false) }, { phase: 'COMPLETE', completed_at: new Date(Date.now() - 8 * DAY).toISOString() }, 'settled', 'settled'],
  ])('%s', (_name, over, task, onNew, onOld) => {
    expect(moveFilesOn(sw(over), task as never, '__local__')).toBe(onNew)
    expect(moveFilesOn(sw(over), task as never, 'devbox')).toBe(onOld)
  })
  it('says nothing of a third host', () => {
    expect(moveFilesOn(sw({}), open as never, 'third')).toBeUndefined()
  })
})

describe('the sweep of this machine', () => {
  it('takes the packs of a finished move at once, a day old', async () => {
    here({ '0/pack/repo.bundle': 'x', [`claude/${SID}.jsonl`]: 'x' })
    record({})
    expect(await pruneLocalTransfers()).toBe(1)
    expect(fs.readdirSync(at())).toEqual(['claude'])
    expect(await pruneLocalTransfers()).toBe(0)
  })

  it.each([
    ['a move cut by a restart', () => record({ state: 'switching' })],
    ['a piece the session still sets up', () => record({ moved: line(false) })],
    ['a piece not set up, its task completed today', () => record({ moved: line(false) }, { phase: 'COMPLETE', completed_at: new Date().toISOString() })],
    ['a move whose record a boot finished', () => record({ moved: undefined })],
    ['a subagent run still in the ledger', () => { runs = [{ dirs: [{ host: '__local__', dir: at() }] }] }],
  ])('keeps %s past the week', async (_name, given) => {
    here({ '0/pack/repo.bundle': 'x', 'work/a': 'x' }, 9)
    given()
    expect(await pruneLocalTransfers()).toBe(0)
    expect(has('0', 'pack', 'repo.bundle')).toBe(true)
  })

  it('a failed move keeps its files for the week', async () => {
    here({ '0/pack/repo.bundle': 'x' }, 6)
    record({ state: 'failed' })
    expect(await pruneLocalTransfers()).toBe(0)
    expect(has('0', 'pack', 'repo.bundle')).toBe(true)
  })

  const FOLDER = '/fake-engine/projects/-w-app'
  const records = { '0/pack/repo.bundle': 'x', [`claude/${SID}.jsonl`]: 'four', [`claude/${SID}/subagents/agent-1.jsonl`]: 'abc' }

  it('a week-old folder goes whole once the old host is seen to hold the same records', async () => {
    here(records, 8)
    there({ [`${FOLDER}/${SID}.jsonl`]: 9, [`${FOLDER}/${SID}/subagents/agent-1.jsonl`]: 3 })
    expect(await pruneLocalTransfers()).toBe(1)
    expect(has()).toBe(false)
  })

  it.each([
    ['no host holds the transcript', {}],
    ['the original is shorter', { [`${FOLDER}/${SID}.jsonl`]: 3, [`${FOLDER}/${SID}/subagents/agent-1.jsonl`]: 3 }],
    ['a subagent transcript is only here', { [`${FOLDER}/${SID}.jsonl`]: 4 }],
  ])('keeps the records, not the packs, when %s', async (_name, files) => {
    here(records, 8)
    there(files as Record<string, number>)
    expect(await pruneLocalTransfers()).toBe(1)
    expect(has('0')).toBe(false)
    expect(has('claude', `${SID}.jsonl`)).toBe(true)
    expect(has('claude', SID, 'subagents', 'agent-1.jsonl')).toBe(true)
    expect(await pruneLocalTransfers()).toBe(0)
  })

  it('a low disk\'s round asks no host: the packs go, the records stay for the everyday round', async () => {
    here(records, 8)
    there({ [`${FOLDER}/${SID}.jsonl`]: 9, [`${FOLDER}/${SID}/subagents/agent-1.jsonl`]: 3 })
    expect(await pruneLocalTransfers({ hereOnly: true })).toBe(1)
    expect(fs.readdirSync(at())).toEqual(['claude'])
    await pruneLocalTransfers()
    expect(has()).toBe(false)
  })

  it('keeps pictures the conversation named: no original of them is known', async () => {
    here({ ...records, 'claude/images/1-shot.png': 'x' }, 8)
    there({ [`${FOLDER}/${SID}.jsonl`]: 4, [`${FOLDER}/${SID}/subagents/agent-1.jsonl`]: 3 })
    await pruneLocalTransfers()
    expect(fs.readdirSync(at('claude'))).toEqual(['images'])
  })
})

describe('everything Walnut puts in a transfers folder has someone who takes it out', () => {
  // A new writer fails here until it says what removes its files.
  const REMOVED_BY: Record<string, string> = {
    'core/transfer/workspace.ts': 'names the folder only',
    'core/transfer/pack-cleanup.ts': 'removes only',
    'core/transfer/task-work.ts': 'releaseMove once the move is done (engine-switch.ts), else pruneTransfers',
    'core/transfer/work-plan.ts': 'the same move\'s packs on the old host: releaseMove once it is done, else pruneTransfers; a look writes none',
    'core/transfer/move-unstarted.ts': 'releaseMove: the work\'s packs once the task says where it starts, the clone\'s at once unless its session still reads them',
    'core/transfer/engine-records.ts': 'this machine: pruneLocalTransfers after a week, once another place holds the records; another host: nobody',
    'core/subagents/work-copy.ts': 'dropPack once set up; the folder with the run (removeWorkCopy, left-runs.ts)',
    'core/sessions/start-placement.ts': 'dropDir on both hosts; this machine\'s week for a miss',
    'core/sessions/engine-switch-io.ts': 'nothing: transcript.md, a few MB, is what the task\'s sessions are pointed at',
  }
  it('lists every caller of transfersDir', () => {
    const src = path.resolve(__dirname, '../../../src')
    const callers = fs.readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && /\btransfersDir\(/.test(fs.readFileSync(path.join(src, f), 'utf8')))
    expect(callers.sort()).toEqual(Object.keys(REMOVED_BY).sort())
    expect(fs.readFileSync(path.join(src, 'core/sessions/engine-switch.ts'), 'utf8')).toContain('releaseMoveLater({')
  })
})
