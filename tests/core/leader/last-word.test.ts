/**
 * The primary's last word on the companion's task copy, over a restart of the companion (src/core/leader/last-word.ts):
 * it holds where nothing can have been missed while the companion was down, and nowhere else.
 *
 * The real decision loop (backup-leader.ts) over the real leader books of two hosts and one state file; a restart is a
 * new loop over the same three.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBackupLeader, type BackupLeader } from '../../../src/core/leader/backup-leader.js'
import { SHORT_BREAK_MS } from '../../../src/core/leader/protocol.js'
import { createLeaderBook } from '../../../src/providers/leader-core.js'

const HOME = '/fixture/walnut-home', WALNUT = 'wprimary0001', T = 60_000, HOUR = 3_600_000
let dir = '', now = 0
let leader: BackupLeader
let books: Map<string, ReturnType<typeof createLeaderBook>>
/** Runs inside the next call to a host: what happens while a round is under way. */
let during: (() => void) | null = null
const stateFile = () => path.join(dir, 'leader', 'companion.json')
const onDisk = () => JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as { walnutId?: string; word?: { behind: unknown; at: number; away?: { led: string[] } } }

function start(): void {
  leader = createBackupLeader({
    now: () => now, takeoverMs: T, hosts: () => ['__local__', ...books.keys()], stateFile: stateFile(),
    request: async (host, cmd, params) => {
      during?.()
      during = null
      const book = books.get(host)!
      if (cmd === 'leader.witness') return { ok: true, walnuts: book.witness(() => false) }
      const r = book.backupClaim(params.walnutId, params.epoch)
      return r.ok ? { ok: true, epoch: r.record.epoch } : { ok: false, error: r.message }
    },
  })
}
/** Time goes by with the companion up. */
async function pass(ms: number): Promise<void> {
  for (const end = now + ms; now < end;) { now = Math.min(end, now + 5_000); await leader.tick() }
}
/** The companion is down that long, and up again. */
async function restart(downMs: number): Promise<void> { now += downMs; start(); await leader.tick() }
const beat = async (tasksBehind?: string[] | 'many') => {
  for (const b of books.values()) b.noteHeard(HOME)
  leader.noteHeartbeat({ walnutId: WALNUT, backup: true, ...(tasksBehind ? { tasksBehind } : {}) })
  await expect.poll(() => fs.existsSync(stateFile()) && onDisk().word?.at === (tasksBehind ? now : undefined)).toBe(true)
}
const leads = () => leader.status().leading.map((l) => l.host).sort()

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'last-word-'))
  now = 5_000_000
  during = null
  books = new Map(['newdev', 'devbox'].map((name) => {
    const book = createLeaderBook({
      fs, path, dir: path.join(dir, name), now: () => now, keyOf: (h) => createHash('sha1').update(h).digest('hex').slice(0, 12),
      log: () => {}, takeoverMs: T, bootAt: now,
    })
    book.configure({ home: HOME, walnutId: WALNUT, backup: true })
    return [name, book]
  }))
  start()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('the primary\'s last word after a restart of the companion', () => {
  it('down for less than a short break of the link: it holds, and a longer one ends it', async () => {
    await beat(['mtaskword-0001'])
    now += 10_000
    await restart(SHORT_BREAK_MS - 10_001)
    expect(leader.tasksBehind()).toEqual(['mtaskword-0001'])
    // Counted from the beat, not from the restart before.
    await restart(1)
    expect(leader.tasksBehind()).toBeNull()
  })

  it('the primary away before it went down: it holds however long it was down, restart after restart', async () => {
    await beat(['mtaskword-0001'])
    await pass(T + 10_000)
    expect(leads()).toEqual(['devbox', 'newdev'])
    expect(onDisk().word?.away).toEqual({ led: ['devbox', 'newdev'] })
    for (let i = 0; i < 2; i++) {
      await restart(5 * HOUR)
      expect(leader.tasksBehind()).toEqual(['mtaskword-0001'])
      await pass(T + 5_000)
      expect(leads()).toEqual(['devbox', 'newdev'])
      expect(leader.tasksBehind()).toEqual(['mtaskword-0001'])
    }
  })

  it('the primary was back while it was down, as one host\'s own book says: it holds no more, and never again', async () => {
    await beat([])
    await pass(T + 10_000)
    now += HOUR
    expect(books.get('newdev')!.primaryClaim(HOME)).toMatchObject({ holder: 'primary' })
    await restart(HOUR)
    // Known before it leads anything, so before it could start a task.
    for (let i = 0; i < 20 && leads().length === 0; i++) await pass(5_000)
    expect(leads()).toEqual(['devbox', 'newdev'])
    expect(leader.tasksBehind()).toBeNull()
    expect(onDisk().word).toBeUndefined()
    await restart(1_000)
    expect(leader.tasksBehind()).toBeNull()
  })

  it('a host it led and does not reach now is asked when it is back, over another restart too', async () => {
    await beat([])
    await pass(T + 10_000)
    const book = books.get('newdev')!
    book.primaryClaim(HOME)
    books.delete('newdev')
    await restart(HOUR)
    await pass(T + 5_000)
    expect(onDisk().word?.away?.led).toEqual(['devbox', 'newdev'])
    await restart(HOUR)
    expect(leader.tasksBehind()).toEqual([])
    books.set('newdev', book)
    await pass(T + 5_000)
    expect(leader.tasksBehind()).toBeNull()
  })

  it('the primary alive when it went down, for an hour: not known, until the primary says it once more', async () => {
    await beat([])
    await pass(20_000)
    await restart(HOUR)
    expect(leader.tasksBehind()).toBeNull()
    await pass(T + 5_000)
    expect(leader.tasksBehind()).toBeNull()
    await restart(1_000)
    expect(leader.tasksBehind()).toBeNull()
    await beat(['mtaskword-0002'])
    expect(leader.tasksBehind()).toEqual(['mtaskword-0002'])
  })

  it('this box stood still, or lost only its own link: the hosts hear the primary, so it is not away', async () => {
    for (const how of ['stood still', 'its own link']) {
      await beat([])
      if (how === 'stood still') {
        now += T + 10_000
        for (const b of books.values()) b.noteHeard(HOME)
        await leader.tick()
      } else {
        for (let i = 0; i < 30; i++) { for (const b of books.values()) b.noteHeard(HOME); await pass(5_000) }
      }
      expect(leads()).toEqual([])
      expect({ how, word: onDisk().word }).toEqual({ how, word: { behind: [], at: expect.any(Number) } })
      await restart(HOUR)
      expect({ how, word: leader.tasksBehind() }).toEqual({ how, word: null })
    }
  })

  it('no host to ask: the silence this box alone heard is no word of it', async () => {
    await beat([])
    const all = [...books]
    books.clear()
    await pass(T + 10_000)
    expect(onDisk().word?.away).toBeUndefined()
    // A host that is linked again and heard nothing either agrees.
    books.set(...all[0]!)
    await pass(T + 10_000)
    expect(onDisk().word?.away).toEqual({ led: [all[0]![0]] })
  })

  it('a beat in the middle of a round is no beat of a primary that is away', async () => {
    await beat([])
    now += T + 5_000
    during = () => { leader.noteHeartbeat({ walnutId: WALNUT, backup: true, tasksBehind: ['mtaskword-0003'] }) }
    await leader.tick()
    await expect.poll(() => onDisk().word?.behind).toEqual(['mtaskword-0003'])
    expect(onDisk().word?.away).toBeUndefined()
    await restart(HOUR)
    expect(leader.tasksBehind()).toBeNull()
  })

  it('a primary that says nothing of the copy leaves no older word behind', async () => {
    await beat([])
    now += 1_000
    await beat()
    expect(onDisk()).toEqual({ walnutId: WALNUT })
    await restart(1_000)
    expect(leader.tasksBehind()).toBeNull()
  })
})
