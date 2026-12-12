/**
 * The rest of the logs a reboot used to take (src/lib/kept-log-dir.ts): the incident bundles and
 * the browser's evidence (folders, a bundle is a folder of its own), the incident list and the
 * exit trace (single files). Each is moved out of the scratch dir once and linked from its old
 * place; the folders are bounded by age and size, the exit trace by size.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { keptEntryName, keptExitTrace } from '../../../src/lib/kept-log-dir.js'
import {
  excludeFromTimeMachine, prepareKeptFile, prepareKeptFolder, pruneKeptFolder, trimLineLog,
} from '../../../src/core/observability/kept-logs.js'

const DAY = 24 * 60 * 60 * 1000

let root: string
let scratch: string
let kept: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-files-'))
  scratch = path.join(root, 'tmp', 'open-walnut')
  kept = path.join(root, 'state', 'open-walnut', 'logs')
  await fsp.mkdir(scratch, { recursive: true })
})
afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }) })

describe('incident bundles: a folder of folders', () => {
  it('moves every bundle with its files and links the old folder, so a recorded bundlePath still opens', async () => {
    const bundle = path.join(scratch, 'incidents', 'sid-a-1796000000000')
    await fsp.mkdir(bundle, { recursive: true })
    await fsp.writeFile(path.join(bundle, 'meta.json'), '{"sessionId":"sid-a"}')
    await fsp.writeFile(path.join(bundle, 'server.log.txt'), 'line\n')
    const to = path.join(kept, 'incidents')

    expect(await prepareKeptFolder(path.join(scratch, 'incidents'), to)).toBe(to)

    expect(await fsp.readFile(path.join(to, 'sid-a-1796000000000', 'meta.json'), 'utf8')).toBe('{"sessionId":"sid-a"}')
    expect(await fsp.readlink(path.join(scratch, 'incidents'))).toBe(to)
    // The path incidents.json recorded before the move reads the moved file.
    expect(await fsp.readFile(path.join(bundle, 'server.log.txt'), 'utf8')).toBe('line\n')
  })

  it('keeps a moved bundle\'s time, so the prune ages it from its capture, not from the move', async () => {
    const bundle = path.join(scratch, 'incidents', 'sid-old-1')
    await fsp.mkdir(bundle, { recursive: true })
    await fsp.writeFile(path.join(bundle, 'meta.json'), '{}')
    const t = new Date(Date.now() - 20 * DAY)
    await fsp.utimes(bundle, t, t)
    const to = path.join(kept, 'incidents')
    await prepareKeptFolder(path.join(scratch, 'incidents'), to)
    expect(Math.floor((await fsp.stat(path.join(to, 'sid-old-1'))).mtimeMs / 1000)).toBe(Math.floor(t.getTime() / 1000))
  })

  it('moves nothing when the scratch dir is the kept dir through a link: no file is taken for its own copy', async () => {
    const to = path.join(kept, 'incidents')
    await fsp.mkdir(path.join(to, 'sid-a-1'), { recursive: true })
    await fsp.writeFile(path.join(to, 'sid-a-1', 'meta.json'), '{"keep":true}')
    await fsp.writeFile(path.join(kept, 'incidents.json'), '{"version":1,"incidents":[]}')
    const linkedScratch = path.join(root, 'tmp', 'linked')
    await fsp.symlink(kept, linkedScratch)

    await prepareKeptFolder(path.join(linkedScratch, 'incidents'), to)
    await prepareKeptFile(path.join(linkedScratch, 'incidents.json'), path.join(kept, 'incidents.json'), 'newer')

    expect(await fsp.readFile(path.join(to, 'sid-a-1', 'meta.json'), 'utf8')).toBe('{"keep":true}')
    expect(await fsp.readFile(path.join(kept, 'incidents.json'), 'utf8')).toBe('{"version":1,"incidents":[]}')
  })

  it('removes a part file a killed move left a day ago, never one being written now', async () => {
    const dir = path.join(kept, 'ios-client')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, '.iphone-2026-12-01.log.part-123'), 'x')
    await fsp.writeFile(path.join(dir, '.iphone-2026-12-12.log.part-456'), 'y')
    const t = new Date(Date.now() - 2 * DAY)
    await fsp.utimes(path.join(dir, '.iphone-2026-12-01.log.part-123'), t, t)
    await pruneKeptFolder(dir)
    expect((await fsp.readdir(dir)).sort()).toEqual(['.iphone-2026-12-12.log.part-456'])
  })

  it('prunes a whole bundle past the age, counting its files toward the size, and never the newest', async () => {
    const dir = path.join(kept, 'incidents')
    for (const [name, age] of [['old-1', 40], ['mid-2', 5], ['new-3', 0]] as const) {
      const b = path.join(dir, name)
      await fsp.mkdir(b, { recursive: true })
      await fsp.writeFile(path.join(b, 'server.log.txt'), 'x'.repeat(1000))
      const t = new Date(Date.now() - age * DAY)
      await fsp.utimes(b, t, t)
    }
    const r = await pruneKeptFolder(dir)
    expect(r.removed).toEqual([path.join(dir, 'old-1')])
    expect(r.keptBytes).toBe(2000)
    // By size: the oldest goes first; the newest stays even alone over the cap.
    const bySize = await pruneKeptFolder(dir, { maxBytes: 500 })
    expect(bySize.removed).toEqual([path.join(dir, 'mid-2')])
    expect((await fsp.readdir(dir)).sort()).toEqual(['new-3'])
  })
})

describe('incidents.json: one file, kept beside the folders', () => {
  it('moves the old list in and links it; a second run finds it moved', async () => {
    const from = path.join(scratch, 'incidents.json')
    const to = path.join(kept, 'incidents.json')
    await fsp.writeFile(from, '{"version":1,"incidents":[{"id":"inc-1"}]}')

    expect(await prepareKeptFile(from, to, 'newer')).toBe(to)
    expect(await fsp.readFile(to, 'utf8')).toContain('inc-1')
    expect(await fsp.readlink(from)).toBe(to)

    expect(await prepareKeptFile(from, to, 'newer')).toBe(to)
    expect((await fsp.readdir(kept)).sort()).toEqual(['incidents.json'])
  })

  it('a rollback\'s newer list (its atomic write replaced the link) becomes the list; the kept one stays beside', async () => {
    const from = path.join(scratch, 'incidents.json')
    const to = path.join(kept, 'incidents.json')
    await fsp.mkdir(kept, { recursive: true })
    await fsp.writeFile(to, '{"version":1,"incidents":[{"id":"inc-kept"}]}')
    await fsp.writeFile(from, '{"version":1,"incidents":[{"id":"inc-kept"},{"id":"inc-rollback"}]}')
    const older = new Date(Date.now() - DAY)
    await fsp.utimes(to, older, older)

    await prepareKeptFile(from, to, 'newer')

    expect(await fsp.readFile(to, 'utf8')).toContain('inc-rollback')
    const beside = (await fsp.readdir(kept)).filter((f) => f.startsWith('incidents.from-tmp-'))
    expect(beside).toHaveLength(1)
    expect(await fsp.readFile(path.join(kept, beside[0]), 'utf8')).not.toContain('inc-rollback')
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('an older file at the old place goes beside the kept list, never over it', async () => {
    const from = path.join(scratch, 'incidents.json')
    const to = path.join(kept, 'incidents.json')
    await fsp.mkdir(kept, { recursive: true })
    await fsp.writeFile(to, '{"version":1,"incidents":[{"id":"inc-kept"}]}')
    await fsp.writeFile(from, '{"version":1,"incidents":[{"id":"inc-stale"}]}')
    const older = new Date(Date.now() - DAY)
    await fsp.utimes(from, older, older)

    await prepareKeptFile(from, to, 'newer')

    expect(await fsp.readFile(to, 'utf8')).toContain('inc-kept')
    const beside = (await fsp.readdir(kept)).filter((f) => f.startsWith('incidents.from-tmp-'))
    expect(await fsp.readFile(path.join(kept, beside[0]), 'utf8')).toContain('inc-stale')
  })

  it('links the place even before the first incident, and never makes a missing scratch dir for it', async () => {
    const to = path.join(kept, 'incidents.json')
    await prepareKeptFile(path.join(scratch, 'incidents.json'), to, 'newer')
    expect(await fsp.readlink(path.join(scratch, 'incidents.json'))).toBe(to)

    const gone = path.join(root, 'no-such-scratch')
    await prepareKeptFile(path.join(gone, 'incidents.json'), to, 'newer')
    expect(await fsp.stat(gone).catch(() => null)).toBeNull()
  })
})

describe('the exit trace', () => {
  it('a server that keeps its logs writes the kept exit.log; an isolated one keeps its old file', () => {
    expect(keptExitTrace('/tmp/open-walnut-exit.log', '/tmp/open-walnut', '/home/u/.local/state/open-walnut/logs'))
      .toBe('/home/u/.local/state/open-walnut/logs/exit.log')
    expect(keptExitTrace('/tmp/iso-1/exit.log', '/tmp/iso-1', '/tmp/iso-1')).toBe('/tmp/iso-1/exit.log')
  })

  it('adds an old trace to the end of the kept one, then links it, so a writer of the old path reaches the kept file', async () => {
    const from = path.join(root, 'tmp', 'open-walnut-exit.log')
    const to = path.join(kept, 'exit.log')
    await fsp.mkdir(kept, { recursive: true })
    await fsp.writeFile(to, '[2026-12-10] SERVER EXIT: code=0\n')
    await fsp.writeFile(from, '[2026-12-11] SERVER EXIT: code=1\n')

    expect(await prepareKeptFile(from, to, 'append')).toBe(to)
    expect(await fsp.readFile(to, 'utf8')).toBe('[2026-12-10] SERVER EXIT: code=0\n[2026-12-11] SERVER EXIT: code=1\n')
    expect(await fsp.readlink(from)).toBe(to)

    // An ephemeral server's exit record still names the old path: it lands in the kept file.
    await fsp.appendFile(from, '[2026-12-12] EPHEMERAL EXIT\n')
    expect((await fsp.readFile(to, 'utf8')).split('\n').filter(Boolean)).toHaveLength(3)
    // The upkeep's second run moves nothing again.
    await prepareKeptFile(from, to, 'append')
    expect((await fsp.readFile(to, 'utf8')).split('\n').filter(Boolean)).toHaveLength(3)
  })

  it('past its cap keeps its newest half, cut at a line', async () => {
    const file = path.join(root, 'exit.log')
    const lines = Array.from({ length: 100 }, (_, i) => `[t${String(i).padStart(3, '0')}] SERVER EXIT: code=0`)
    await fsp.writeFile(file, lines.join('\n') + '\n')
    expect(await trimLineLog(file, 1_000_000)).toBe(false)
    expect(await trimLineLog(file, 1000)).toBe(true)
    const kept = (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean)
    expect(kept.at(-1)).toBe(lines.at(-1))
    expect(kept.every((l) => lines.includes(l))).toBe(true) // whole lines only
    expect((await fsp.stat(file)).size).toBeLessThanOrEqual(500)
  })
})

describe('Time Machine', () => {
  it('on a Mac asks tmutil for the sticky exclusion of the kept dir; elsewhere runs nothing', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
    expect(await excludeFromTimeMachine('/Users/u/.local/state/open-walnut/logs', 'darwin', run)).toBe(true)
    expect(run).toHaveBeenCalledWith('tmutil', ['addexclusion', '/Users/u/.local/state/open-walnut/logs'], { timeout: 15_000 })
    run.mockClear()
    expect(await excludeFromTimeMachine('/home/u/.local/state/open-walnut/logs', 'linux', run)).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('a tmutil that fails is a warning, never a failed start', async () => {
    const run = vi.fn(async () => { throw new Error('tmutil: not permitted') })
    expect(await excludeFromTimeMachine('/Users/u/x', 'darwin', run)).toBe(false)
  })
})

describe('names made from a session id', () => {
  it('stay one entry inside their folder', () => {
    expect(keptEntryName('0cdd8a05-1b02-4157-a50d-ae75bb81583d')).toBe('0cdd8a05-1b02-4157-a50d-ae75bb81583d')
    for (const bad of ['../../../x', '..', '.hidden', 'a/b', 'a\\b', '']) {
      const name = keptEntryName(bad)
      expect(name, bad).not.toMatch(/[/\\]/)
      expect(name.startsWith('.'), bad).toBe(false)
      expect(name.length, bad).toBeGreaterThan(0)
    }
  })
})
