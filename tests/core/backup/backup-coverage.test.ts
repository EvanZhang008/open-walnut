/**
 * Every place of the data home that no other copy holds is in every backup.
 *
 * Found 2026-12-18: the backup skipped the whole of cache/ and tmp/, so the offline-merge
 * ledger (cache/applied-ops.sqlite, about 800 MB on the maintainer's Mac), the outward-op
 * ledgers beside it, the voice recordings and the file history had never been in a backup,
 * though the data-location manifest (src/core/home-manifest/) classes each one leader-data.
 *
 * The rule held here: every leader-data place of the manifest is taken by the backup (a
 * database as a consistent snapshot), unless scan.ts LEFT_OUT_BY_DESIGN names it with why.
 * A new database or ledger in the manifest that the backup does not take fails this test.
 * Checked twice: through the backup's one-path rule (backupTakes) and through its real walks
 * (scanDataDir, findCanonicalSqlite) over a home holding one file for every manifest place.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { homeEntries, homePathClass, type HomeEntry } from '../../../src/core/home-manifest/index.js'
import {
  EXCLUDED_DIRS, LEFT_OUT_BY_DESIGN, SQLITE_SNAPSHOT_PREFIX, TAKEN_IN_SKIPPED, backupTakes, findCanonicalSqlite, scanDataDir,
} from '../../../src/core/backup/scan.js'
import { MIRROR_DIR } from '../../../src/core/backup/sqlite-mirror.js'

/** A file for the place: itself, or one file inside a folder. */
const probeOf = (e: HomeEntry): string => (e.kind === 'dir' ? `${e.path}/probe.json` : e.path)
const places = homeEntries().filter((e) => e.path !== '')
const leaderData = places.filter((e) => e.class === 'leader-data')
const inSkipped = (rel: string): boolean => EXCLUDED_DIRS.has(rel.split('/')[0])
/** Files every taken folder may also hold that are not leader data: a write temp, a lock, OS litter. */
const LITTER = ['.open-walnut-probe.tmp', 'probe.lock', '.DS_Store']

describe('the backup takes every leader-data place of the manifest', () => {
  it('by its rule for one path: each is taken, a database as a snapshot, or is left out by design with why', () => {
    const notTaken = leaderData
      .filter((e) => !(e.id in LEFT_OUT_BY_DESIGN))
      .filter((e) => backupTakes(probeOf(e)) === null)
      .map((e) => `${e.id} (${e.path}): ${e.what}`)
    expect(notTaken, 'leader data no backup takes: take it, or name it in scan.ts LEFT_OUT_BY_DESIGN with why').toEqual([])
    const dbsNotSnapshots = leaderData
      .filter((e) => e.kind === 'sqlite' && !(e.id in LEFT_OUT_BY_DESIGN) && backupTakes(e.path) !== 'snapshot')
      .map((e) => e.id)
    expect(dbsNotSnapshots, 'a live database must ride as a consistent snapshot, never raw').toEqual([])
  })

  it('the offline-merge ledger, first among them, is a snapshot', () => {
    expect(backupTakes('cache/applied-ops.sqlite')).toBe('snapshot')
    // Its side files never ride raw: the snapshot is the whole database.
    for (const side of ['-wal', '-shm', '-journal']) expect(backupTakes(`cache/applied-ops.sqlite${side}`)).toBeNull()
  })

  it('each name left out by design is a real leader-data place the backup really leaves out, with a reason', () => {
    const byId = new Map(places.map((e) => [e.id, e]))
    for (const [id, why] of Object.entries(LEFT_OUT_BY_DESIGN)) {
      const e = byId.get(id)
      expect(e, `${id} is no manifest entry`).toBeDefined()
      expect(e!.class, id).toBe('leader-data')
      expect(backupTakes(probeOf(e!)), `${id} is taken after all: drop it from LEFT_OUT_BY_DESIGN`).toBeNull()
      expect(why.length, id).toBeGreaterThan(20)
    }
  })

  it('a family of files in a skipped folder is never taken by its pattern: it needs a walk rule of its own', () => {
    const families = leaderData.filter((e) => e.match && inSkipped(e.path) && !(e.id in LEFT_OUT_BY_DESIGN)).map((e) => e.id)
    expect(families, 'a leader-data pattern entry inside a skipped folder: give scan.ts a rule to find its files').toEqual([])
  })

  it('it takes nothing else in a skipped folder: no rebuildable or machine place, no temp, lock or copy inside a taken one', () => {
    const others = places.filter((e) => e.class !== 'leader-data' && inSkipped(e.path))
    expect(others.length).toBeGreaterThan(20)
    expect(others.filter((e) => backupTakes(probeOf(e)) !== null).map((e) => e.id)).toEqual([])
    for (const t of TAKEN_IN_SKIPPED) {
      const at = t.kind === 'dir' ? t.path : path.posix.dirname(t.path)
      for (const name of LITTER) expect(backupTakes(`${at}/${name}`), `${at}/${name}`).toBeNull()
      if (t.kind !== 'dir') expect(backupTakes(`${t.path}.backup-1`), `${t.path}.backup-1`).toBeNull()
    }
  })

  it('the user\'s rule holds: nothing in health/ or places/ is ever taken, and the backup\'s own copies are not either', () => {
    expect(EXCLUDED_DIRS.has('health') && EXCLUDED_DIRS.has('places')).toBe(true)
    for (const e of places.filter((p) => ['health', 'places'].includes(p.path.split('/')[0]))) {
      expect(backupTakes(probeOf(e)), e.id).toBeNull()
    }
    expect(backupTakes(`${MIRROR_DIR}/cache/applied-ops.sqlite`)).toBeNull()
    expect(backupTakes(`${MIRROR_DIR}/tasks/tasks.sqlite`)).toBeNull()
  })
})

describe('the backup\'s walks agree, over a home with one file for every manifest place', () => {
  let home: string
  const made = new Set<string>()
  let taken = new Set<string>()

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'backup-coverage-'))
    for (const e of places) {
      const rel = probeOf(e)
      try {
        await fs.mkdir(path.dirname(path.join(home, rel)), { recursive: true })
        await fs.writeFile(path.join(home, rel), 'x', { flag: 'wx' })
        made.add(rel)
      } catch {
        // A place whose path is a folder of another place's file (or the other way round): the other one stands for it.
      }
    }
    for (const t of TAKEN_IN_SKIPPED.filter((e) => e.kind === 'dir')) {
      for (const name of LITTER) await fs.writeFile(path.join(home, t.path, name), 'x').catch(() => {})
    }
    // The backup's own kept copies, which must never be walked as databases of their own.
    await fs.mkdir(path.join(home, MIRROR_DIR, 'cache'), { recursive: true })
    await fs.writeFile(path.join(home, MIRROR_DIR, 'cache', 'applied-ops.sqlite'), 'x')
    const raw = (await scanDataDir(home)).map((f) => f.path)
    const dbs = await findCanonicalSqlite(home)
    taken = new Set([...raw, ...dbs])
    // A database rides once, as a snapshot, never also raw.
    expect(raw.filter((p) => p.endsWith('.sqlite'))).toEqual([])
    expect(dbs.every((p) => !p.startsWith(`${SQLITE_SNAPSHOT_PREFIX}/`))).toBe(true)
  })

  afterAll(async () => {
    await fs.rm(home, { recursive: true, force: true })
  })

  it('almost every place could be laid out', () => {
    expect(made.size).toBeGreaterThan(places.length * 0.95)
    expect(made.has('cache/applied-ops.sqlite')).toBe(true)
  })

  it('every leader-data place not left out by design is found by a walk', () => {
    const missed = leaderData
      .filter((e) => !(e.id in LEFT_OUT_BY_DESIGN) && made.has(probeOf(e)) && !taken.has(probeOf(e)))
      .map((e) => `${e.id} (${probeOf(e)})`)
    expect(missed).toEqual([])
    expect(taken.has('cache/applied-ops.sqlite')).toBe(true)
  })

  it('the walks take exactly what the one-path rule takes', () => {
    const disagree = [...made].filter((rel) => taken.has(rel) !== (backupTakes(rel) !== null))
    expect(disagree).toEqual([])
    expect([...taken].filter((rel) => rel.startsWith(`${MIRROR_DIR}/`))).toEqual([])
  })

  it('whatever a walk takes in a skipped folder is leader data', () => {
    expect([...taken].filter((rel) => inSkipped(rel) && homePathClass(rel) !== 'leader-data')).toEqual([])
  })
})
