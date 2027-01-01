/**
 * The starts a leader made here, by task, as the spawn journal keeps them (daemon-spawn-journal.ts
 * startedForTask): never this host's own, never one that failed, the same after the process manager starts
 * again, and with the first line of a session still the one every other reader goes by.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonSpawnJournal } from '../../src/providers/daemon-spawn-journal.js'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import { parseSpawnJournal } from '../../src/providers/external-session-scan-core.js'

const HOME = '/fixture/marina-home'
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsj-'))
  dirs.push(dir)
  const file = path.join(dir, 'spawn-journal.jsonl')
  const open = () => createDaemonSpawnJournal({
    daemonEnv: { WALNUT_SPAWN_JOURNAL: file } as never, HOME_DIR: dir, STREAMS_DIR: path.join(dir, 'streams'), ISOLATED_FOR: () => '',
    walnutScope: createWalnutScope({ path, keyOf: (h) => Buffer.from(h).toString('hex').slice(0, 16) }), hostServers: { walnutOf: () => undefined, dataDirs: () => [] },
  })
  const start = (j: ReturnType<typeof open>, sid: string, origin: Record<string, unknown> = {}) => j.appendSpawnJournal(sid, j.spawnInfoFor(['cli'], dir, false, { home: HOME, task: 'bed-1', ...origin }), true)
  return { file, open, start }
}
type Journal = { startedForTask: (home: string, taskId: string, held: (sid: string) => boolean) => Array<{ sid: string }> }
const sids = (j: Journal, held = (_sid: string) => true) => j.startedForTask(HOME, 'bed-1', held).map((s) => s.sid)

describe('the starts a leader made here for a task', () => {
  it('holds the leader\'s, with their time; not this host\'s own, another task\'s, or another Walnut\'s', () => {
    const began = Date.now()
    const r = rig(); const j = r.open()
    r.start(j, 'led-1')
    r.start(j, 'own-1', { own: true })
    r.start(j, 'led-2', { task: 'bed-2' })
    r.start(j, 'led-3', { home: '/fixture/other-home' })
    for (const x of [j, r.open()]) expect(sids(x)).toEqual(['led-1'])
    expect(j.startedForTask(HOME, 'bed-1', () => true)[0]!.at).toBeGreaterThanOrEqual(began)
  })

  it('a failed one is out, after a restart too, until a start of it comes up; an init line read late brings nothing back', () => {
    const r = rig(); const j = r.open()
    r.start(j, 'led-1')
    j.noteFailedStart('led-1')
    j.noteFailedStart('led-1')
    j.noteFailedStart('never-started')
    j.appendSpawnJournal('led-1', { kind: 'new' })
    for (const x of [j, r.open()]) expect(sids(x)).toEqual([])
    expect(fs.readFileSync(r.file, 'utf8').trim().split('\n')).toHaveLength(2)
    r.start(j, 'led-1')
    for (const x of [j, r.open()]) expect(sids(x)).toEqual(['led-1'])
    // Every other reader: one session, its first line.
    expect([...parseSpawnJournal(fs.readFileSync(r.file, 'utf8'))]).toEqual([['led-1', expect.objectContaining({ kind: 'new', task: 'bed-1' })]])
  })

  it('one that never came up is out: not held here, and nothing in its stream', () => {
    const r = rig(); const j = r.open()
    r.start(j, 'led-1')
    expect(sids(j, () => false)).toEqual([])
    const stream = path.join(path.dirname(r.file), 'streams', 'led-1.jsonl')
    fs.mkdirSync(path.dirname(stream), { recursive: true })
    fs.writeFileSync(stream, '')
    expect(sids(j, () => false)).toEqual([])
    expect(sids(j, (sid) => sid === 'led-1')).toEqual(['led-1'])
    fs.appendFileSync(stream, '{"type":"system"}\n')
    expect(sids(j, () => false)).toEqual(['led-1'])
  })
})
