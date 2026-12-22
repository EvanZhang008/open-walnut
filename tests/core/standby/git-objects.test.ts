/**
 * Git's object store in a batch (src/core/standby/change-rules.ts `content-addressed`,
 * batch-place.ts, git-tips.ts): an object git moves into a pack around the batch's moment is
 * never left out, a repack while a round reads the store is taken in that round (it fails no
 * round, however often it comes), and every object a ref of the batch names is in the batch.
 *
 * MACHINE SAFETY: every home and target is a temp dir; the readdir spy only adds files to the
 * test's own home and is restored after each test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { snapshotTo } from '../../../src/core/standby/index.js'
import { idxHas, missingRefTips, unpackedObjects } from '../../../src/core/standby/git-tips.js'
import type { BatchFile } from '../../../src/core/standby/types.js'
import { sandbox, write, type Sandbox } from './helpers.js'

let sb: Sandbox | null = null
afterEach(async () => { vi.restoreAllMocks(); await sb?.cleanup(); sb = null })

const sha1 = (b: Buffer | string) => crypto.createHash('sha1').update(b).digest('hex')
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** git's idx version 2 as far as a lookup reads it (git-tips.ts idxHas): magic, version, fanout, sorted names. */
function idxV2(ids: string[]): Buffer {
  const head = Buffer.alloc(8 + 256 * 4)
  head.writeUInt32BE(0xff744f63, 0)
  head.writeUInt32BE(2, 4)
  const names = ids.map((id) => Buffer.from(id, 'hex')).sort(Buffer.compare)
  for (let b = 0, n = 0; b < 256; b++) {
    while (n < names.length && names[n]![0]! <= b) n++
    head.writeUInt32BE(n, 8 + b * 4)
  }
  return Buffer.concat([head, ...names])
}

/** A body whose sha1 starts like `prefix`, so its loose object lands in a dir the walk listed. */
function objectIn(prefix: string): { id: string; body: Buffer } {
  for (let n = 0; ; n++) {
    const body = Buffer.from(`object ${n} ${crypto.randomUUID()}`)
    const id = sha1(body)
    if (id.startsWith(prefix)) return { id, body }
  }
}

async function homeWithRepo(name: string): Promise<{ home: string; oldId: string }> {
  sb = await sandbox(name)
  const old = Buffer.from('old object')
  const oldId = sha1(old)
  write(sb.home, `.git/objects/${oldId.slice(0, 2)}/${oldId.slice(2)}`, old)
  write(sb.home, `.git/objects/pack/pack-${'0'.repeat(40)}.pack`, 'p0')
  write(sb.home, `.git/objects/pack/pack-${'0'.repeat(40)}.idx`, 'i0')
  write(sb.home, '.git/HEAD', 'ref: refs/heads/main\n')
  write(sb.home, '.git/refs/heads/main', `${oldId}\n`)
  write(sb.home, 'notes/a.md', 'a\n')
  await pause(50)
  const first = await snapshotTo(sb.home, sb.target)
  expect(first.ok, first.ok ? '' : first.reason).toBe(true)
  await pause(50)
  return { home: sb.home, oldId }
}

describe('git objects in a batch', () => {
  it('an object written after the walk and packed and pruned inside the hold is in the batch, in its pack', async () => {
    const { home, oldId } = await homeWithRepo('git-pack-in-hold')
    const { id, body } = objectIn(oldId.slice(0, 2))
    const objAbs = path.join(home, '.git/objects', id.slice(0, 2), id.slice(2))
    const pack = `.git/objects/pack/pack-${'1'.repeat(40)}`
    let afterWalk = false
    let packed = false
    const readdir = fsp.readdir.bind(fsp)
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: fs.PathLike, o?: unknown) => {
      // The hold lists the object's dir again (it changed since the walk): just before, git's
      // repack renames its pack in and prunes the loose object. The pack dir was stat'ed
      // before, unchanged, so the hold does not list it.
      if (String(p) === path.dirname(objAbs) && afterWalk && !packed) {
        packed = true
        fs.writeFileSync(path.join(home, `${pack}.pack`), body)
        fs.writeFileSync(path.join(home, `${pack}.idx`), `${id}\n`)
        fs.rmSync(objAbs)
      }
      return readdir(p as string, o as never)
    }) as never)
    const out = await snapshotTo(home, sb!.target, {
      hooks: {
        afterScan: async () => {
          if (afterWalk) return
          afterWalk = true
          fs.writeFileSync(objAbs, body)
          fs.writeFileSync(path.join(home, '.git/refs/heads/main'), `${id}\n`)
          await pause(30)
        },
      },
    })
    expect(packed, 'the repack ran inside the hold').toBe(true)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    const copy = path.join(sb!.target, 'copy')
    expect(fs.readFileSync(path.join(copy, '.git/refs/heads/main'), 'utf8').trim()).toBe(id)
    const loose = fs.existsSync(path.join(copy, '.git/objects', id.slice(0, 2), id.slice(2)))
    const inPack = fs.existsSync(path.join(copy, `${pack}.idx`)) && fs.readFileSync(path.join(copy, `${pack}.pack`)).equals(body)
    expect(loose || inPack, 'the object the branch names is in the copy').toBe(true)
  })

  it('packs that come while the round reads the store, again and again, are taken in that round', async () => {
    const { home } = await homeWithRepo('git-pack-during-place')
    const packDir = path.join(home, '.git/objects/pack')
    const made: string[] = []
    let lists = 0
    const readdir = fsp.readdir.bind(fsp)
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: fs.PathLike, o?: unknown) => {
      const got = await readdir(p as string, o as never)
      // From the second walk on, every listing of the pack dir is followed by a repack renaming
      // a new pack in: a round that failed over one would fail every round.
      if (String(p) === packDir && ++lists >= 2 && made.length < 4) {
        const name = `pack-${String(made.length + 2).repeat(40)}`
        fs.writeFileSync(path.join(packDir, `${name}.pack`), `p${made.length}`)
        fs.writeFileSync(path.join(packDir, `${name}.idx`), idxV2([]))
        made.push(name)
      }
      return got
    }) as never)
    const out = await snapshotTo(home, sb!.target, { maxRounds: 2 })
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (!out.ok) return
    expect(out.stats.rounds).toBe(1)
    expect(out.stats.roundFailures).toEqual([])
    expect(made).toHaveLength(4)
    // The round listed the dir again after each one came, until it held still: each is in the copy.
    for (const name of made) {
      expect(fs.existsSync(path.join(sb!.target, 'copy', `.git/objects/pack/${name}.pack`)), name).toBe(true)
      expect(fs.existsSync(path.join(sb!.target, 'copy', `.git/objects/pack/${name}.idx`)), name).toBe(true)
    }
  })

  it('a loose object a repack moves into a new pack before the round read it is in the batch, in that pack, every round', async () => {
    const { home, oldId } = await homeWithRepo('git-pruned-into-pack')
    const moved: Array<{ id: string; pack: string }> = []
    let pending: { id: string; body: Buffer; abs: string } | null = null
    const out = await snapshotTo(home, sb!.target, {
      maxRounds: 3,
      hooks: {
        // Before each round's moment: git writes an object and moves the branch to it.
        afterCatchUp: async () => {
          const { id, body } = objectIn(oldId.slice(0, 2))
          const abs = path.join(home, '.git/objects', id.slice(0, 2), id.slice(2))
          fs.writeFileSync(abs, body)
          fs.writeFileSync(path.join(home, '.git/refs/heads/main'), `${id}\n`)
          pending = { id, body, abs }
          await pause(30)
        },
        // Right after the moment, before the round reads the new object: a repack moves it into a
        // new pack (pack, then idx) and deletes the loose one.
        afterHold: () => {
          if (!pending) return
          const pack = `.git/objects/pack/pack-${sha1(pending.id)}`
          fs.writeFileSync(path.join(home, `${pack}.pack`), pending.body)
          fs.writeFileSync(path.join(home, `${pack}.idx`), idxV2([pending.id]))
          fs.rmSync(pending.abs)
          moved.push({ id: pending.id, pack })
          pending = null
        },
      },
    })
    expect(moved.length, 'the repack ran after the moment').toBeGreaterThan(0)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    if (!out.ok) return
    expect(out.stats.roundFailures).toEqual([])
    const copy = path.join(sb!.target, 'copy')
    const head = fs.readFileSync(path.join(copy, '.git/refs/heads/main'), 'utf8').trim()
    const { pack } = moved.find((m) => m.id === head)!
    expect(await idxHas(path.join(copy, `${pack}.idx`), head), 'the object the branch names is in a pack of the copy').toBe(true)
    expect(fs.existsSync(path.join(copy, `${pack}.pack`))).toBe(true)
  })

  it('a pack whose .pack a repack removes while the round takes it leaves no .idx of nothing in the copy', async () => {
    const { home } = await homeWithRepo('git-pack-orphan-idx')
    const packDir = path.join(home, '.git/objects/pack')
    const name = `pack-${'9'.repeat(40)}`
    let lists = 0
    const readdir = fsp.readdir.bind(fsp)
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: fs.PathLike, o?: unknown) => {
      const got = await readdir(p as string, o as never)
      if (String(p) !== packDir) return got
      lists++
      // Right after the second walk lists the dir, a repack renames a pack in (pack, then idx).
      if (lists === 2) {
        fs.writeFileSync(path.join(packDir, `${name}.pack`), 'p9')
        fs.writeFileSync(path.join(packDir, `${name}.idx`), idxV2([]))
      }
      // The round's next listing names both; a later repack then removes the .pack before its .idx.
      if (lists === 3) fs.rmSync(path.join(packDir, `${name}.pack`))
      return got
    }) as never)
    const out = await snapshotTo(home, sb!.target, { maxRounds: 1 })
    expect(lists, 'the round listed the dir again').toBeGreaterThanOrEqual(3)
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
    const copy = path.join(sb!.target, 'copy', '.git/objects/pack')
    expect(fs.existsSync(path.join(copy, `${name}.pack`))).toBe(false)
    expect(fs.existsSync(path.join(copy, `${name}.idx`)), 'no .idx without its .pack').toBe(false)
  })

  it('the objects a repack pruned are looked up with one open of each pack index, however many', async () => {
    sb = await sandbox('git-unpacked-opens')
    const ids = (n: number, tag: string) => Array.from({ length: n }, (_, k) => sha1(`${tag} ${k}`))
    const packs = [ids(400, 'a'), ids(400, 'b'), ids(400, 'c')]
    const files = new Map<string, BatchFile>()
    const entry = (p: string): BatchFile => ({ p, size: 1, h: '0'.repeat(64), src: { s: 1, m: 0, c: 0, i: 0 } })
    packs.forEach((list, k) => {
      const pack = `.git/objects/pack/pack-${String(k).repeat(40)}`
      write(sb!.home, `${pack}.idx`, idxV2(list))
      write(sb!.home, `${pack}.pack`, 'p')
      files.set(`${pack}.idx`, entry(`${pack}.idx`))
      files.set(`${pack}.pack`, entry(`${pack}.pack`))
    })
    const loose = (id: string) => `.git/objects/${id.slice(0, 2)}/${id.slice(2)}`
    const lost = sha1('in no pack')
    const gone = [...packs.flat(), lost].map(loose)
    const open = vi.spyOn(fsp, 'open')
    expect(await unpackedObjects(sb.home, files, gone)).toEqual([loose(lost)])
    expect(open.mock.calls.length, 'one open per pack index').toBeLessThanOrEqual(packs.length)
  })

  it('a loose object that went before the round read it, in no pack of the batch, fails the round', async () => {
    const { home, oldId } = await homeWithRepo('git-pruned-unpacked')
    let made = 0
    let next: string | null = null
    const out = await snapshotTo(home, sb!.target, {
      maxRounds: 2,
      hooks: {
        afterCatchUp: () => {
          const { id, body } = objectIn(oldId.slice(0, 2))
          next = path.join(home, '.git/objects', id.slice(0, 2), id.slice(2))
          fs.writeFileSync(next, body)
          made++
        },
        // Gone right after the moment, into no pack (a prune): the round cannot tell it is kept.
        afterHold: () => { if (next) fs.rmSync(next); next = null },
      },
    })
    expect(made).toBe(2)
    expect(out.ok).toBe(false)
    expect(!out.ok && out.reason).toMatch(/^\.git\/objects\/[0-9a-f]{2}\/[0-9a-f]{38}: gone/)
  })

  it('a branch naming an object no listing showed fails the round: the ref check under the rules', async () => {
    const { home, oldId } = await homeWithRepo('git-tip-unseen')
    const { id, body } = objectIn(oldId.slice(0, 2))
    const objAbs = path.join(home, '.git/objects', id.slice(0, 2), id.slice(2))
    fs.writeFileSync(objAbs, body)
    fs.writeFileSync(path.join(home, '.git/refs/heads/main'), `${id}\n`)
    await pause(30)
    // Every listing of its dir misses it (a listing racing a repack can, in principle).
    const readdir = fsp.readdir.bind(fsp)
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: fs.PathLike, o?: unknown) => {
      const got = (await readdir(p as string, o as never)) as Array<string | fs.Dirent>
      if (String(p) !== path.dirname(objAbs)) return got
      return got.filter((e) => (typeof e === 'string' ? e : e.name) !== id.slice(2))
    }) as never)
    const out = await snapshotTo(home, sb!.target, { maxRounds: 2 })
    expect(out.ok).toBe(false)
    expect(!out.ok && out.reason).toBe(`git's .git/refs/heads/main names ${id}, which the batch does not hold`)
  })

  const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'pipe' }); return true } catch { return false } })()
  it.skipIf(!hasGit)('the ref check finds a branch whose object the batch lacks, in a real repo and its packs', async () => {
    sb = await sandbox('git-tips')
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
    const git = (...a: string[]) => execFileSync('git', a, { cwd: sb!.home, env, stdio: 'pipe' }).toString().trim()
    git('init', '-q', '-b', 'main')
    write(sb.home, 'a.md', 'a\n')
    git('add', '-A')
    git('commit', '-qm', 'one')
    git('repack', '-adq')
    write(sb.home, 'b.md', 'b\n')
    git('add', '-A')
    git('commit', '-qm', 'two')
    const head = git('rev-parse', 'HEAD')
    const first = git('rev-parse', 'HEAD~1')
    const idx = fs.readdirSync(path.join(sb.home, '.git/objects/pack')).find((n) => n.endsWith('.idx'))!
    expect(await idxHas(path.join(sb.home, '.git/objects/pack', idx), first)).toBe(true)
    expect(await idxHas(path.join(sb.home, '.git/objects/pack', idx), head)).toBe(false)
    expect(await idxHas(path.join(sb.home, 'a.md'), head)).toBe(null)

    const entry = (rel: string): BatchFile => {
      const buf = fs.readFileSync(path.join(sb!.home, rel))
      return { p: rel, size: buf.length, h: crypto.createHash('sha256').update(buf).digest('hex'), src: { s: buf.length, m: 0, c: 0, i: 0 } }
    }
    const looseHead = `.git/objects/${head.slice(0, 2)}/${head.slice(2)}`
    const refs = ['.git/HEAD', '.git/refs/heads/main']
    const files = (extra: string[]) => new Map([...refs, ...extra].map((rel) => [rel, entry(rel)]))
    expect(await missingRefTips(sb.home, files([looseHead]))).toEqual([])
    expect(await missingRefTips(sb.home, files([]))).toEqual([`.git/refs/heads/main names ${head}`])
    // Packed: found in the batch's pack.
    git('repack', '-adq')
    const packIdx = `.git/objects/pack/${fs.readdirSync(path.join(sb.home, '.git/objects/pack')).find((n) => n.endsWith('.idx'))!}`
    expect(await missingRefTips(sb.home, files([packIdx, packIdx.replace(/\.idx$/, '.pack')]))).toEqual([])
    // An index without its pack holds nothing: git could not read the object from it.
    expect(await missingRefTips(sb.home, files([packIdx]))).toEqual([`.git/refs/heads/main names ${head}`])
    // A ref that moved since the batch read it is not checked (its content at the moment is the batch's).
    const moved = files([])
    write(sb.home, '.git/refs/heads/main', `${first}\n`)
    expect(await missingRefTips(sb.home, moved)).toEqual([])
    // An object the home lacks too is the leader's own state, not the batch's miss.
    write(sb.home, '.git/refs/heads/main', `${'f'.repeat(40)}\n`)
    expect(await missingRefTips(sb.home, files([]))).toEqual([])
  })
})
