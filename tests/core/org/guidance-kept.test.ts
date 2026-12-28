/**
 * The team guidance a send's hint shows (team-guidance-hint.ts) is read with readGuidanceKept: the
 * file's text is kept while the file is the same file, unchanged (src/core/file-stamp.ts: device,
 * inode, size, mtime, ctime), so a warm send stats it and reads nothing. An edit, a replace or a
 * delete is seen by the next read, even one that kept the old mtime; a file changed a moment ago is
 * never kept; at most GUIDANCE_TEXTS_KEPT files are. Every other reader (the reflection, which reads
 * the file and then writes it) reads the file. Calls counted with spies, no clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-guidance-kept'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { GUIDANCE_TEXTS_KEPT, GUIDANCE_TEXT_KEPT_MAX_BYTES, _resetGuidanceTextsForTest, guidanceFileOf, readGuidance, readGuidanceKept } from '../../../src/core/org/reflection/guidance-file.js'
import { _setStampSettledForTest } from '../../../src/core/file-stamp.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const NODE = 'lead-orchard'
const OLD = new Date('2026-01-02T03:04:05Z')
let calls: Record<string, number> = {}

const file = (node = NODE) => guidanceFileOf(node)
/** Write `text`, then put the mtime back to OLD: an edit no mtime shows. */
function writeKeepingMtime(at: string, text: string): void {
  fs.mkdirSync(path.dirname(at), { recursive: true })
  fs.writeFileSync(at, text)
  fs.utimesSync(at, OLD, OLD)
}
const texts = async (node = NODE) => (await readGuidanceKept(node)).map((l) => l.text)

/**
 * Wait until the filesystem's clock has passed `at`'s ctime (a few ms at most): an edit from here on
 * gets a later ctime, as every edit made after a kept text settled does in use (file-stamp.ts). Here
 * the texts are kept a moment after they were written (settled 0), within one timestamp tick. Each
 * round grows the probe by a byte, so every filesystem moves its times; past 2 s the test fails.
 */
function afterCtimeOf(at: string): void {
  const probe = path.join(path.dirname(at), '.tick')
  const was = fs.statSync(at).ctimeMs
  const start = Date.now()
  do {
    if (Date.now() - start > 2_000) throw new Error(`the filesystem's clock did not move past the ctime of ${at} in 2 s`)
    fs.appendFileSync(probe, 'x')
  } while (fs.statSync(probe).ctimeMs <= was)
}

beforeEach(() => {
  _resetGuidanceTextsForTest()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  _setStampSettledForTest(0)
  writeKeepingMtime(file(), '- Water before noon.\n')
  calls = {}
  for (const fn of ['stat', 'readFile', 'open'] as const) {
    const real = (fsp[fn] as (...a: unknown[]) => Promise<unknown>).bind(fsp)
    vi.spyOn(fsp, fn as 'stat').mockImplementation((async (...args: unknown[]) => {
      if (path.basename(String(args[0])) === 'guidance.md') calls[fn] = (calls[fn] ?? 0) + 1
      return real(...args)
    }) as never)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  _setStampSettledForTest(null)
})

describe('the guidance a send shows is kept only while the file is the one read', () => {
  it('answers as readGuidance does; a warm read stats the file once and reads nothing', async () => {
    expect(await readGuidanceKept(NODE)).toEqual(await readGuidance(NODE))
    expect(await texts()).toEqual(['Water before noon.'])
    calls = {}
    expect(await texts()).toEqual(['Water before noon.'])
    expect(calls).toEqual({ stat: 1 })
  })

  it('an edit in place of the same size that kept the old mtime is seen by the next read', async () => {
    expect(await texts()).toEqual(['Water before noon.'])
    afterCtimeOf(file())
    writeKeepingMtime(file(), '- Water after noon.\n')
    expect(await texts()).toEqual(['Water after noon.'])
  })

  it('a file replaced by rename that kept the old mtime and size is seen by the next read', async () => {
    expect(await texts()).toEqual(['Water before noon.'])
    const tmp = `${file()}.new`
    writeKeepingMtime(tmp, '- Prune before noon.\n')
    fs.renameSync(tmp, file())
    expect(await texts()).toEqual(['Prune before noon.'])
  })

  it('a deleted file is seen by the next read, as readGuidance answers it', async () => {
    expect(await texts()).toEqual(['Water before noon.'])
    fs.rmSync(file())
    expect(await readGuidanceKept(NODE)).toEqual(await readGuidance(NODE))
    expect(await texts()).toEqual([])
  })

  it('a file larger than GUIDANCE_TEXT_KEPT_MAX_BYTES is read every time; one at the cap is kept', async () => {
    const line = (n: number) => `- ${'w'.repeat(n - 3)}\n`
    writeKeepingMtime(file(), line(GUIDANCE_TEXT_KEPT_MAX_BYTES + 1))
    await texts()
    calls = {}
    await texts()
    expect(calls.readFile).toBe(1)
    writeKeepingMtime(file('lead-cap'), line(GUIDANCE_TEXT_KEPT_MAX_BYTES))
    await texts('lead-cap')
    calls = {}
    await texts('lead-cap')
    expect(calls.readFile ?? 0).toBe(0)
  })

  it('a file changed a moment ago is not kept: each read reads it until it settles', async () => {
    // A minute, so a stalled machine cannot let the file settle between its write and the reads.
    _setStampSettledForTest(60_000)
    fs.writeFileSync(file(), '- Water at dawn.\n')
    expect(await texts()).toEqual(['Water at dawn.'])
    calls = {}
    expect(await texts()).toEqual(['Water at dawn.'])
    expect(calls.readFile).toBe(1)
  })

  it(`keeps at most ${GUIDANCE_TEXTS_KEPT} files: the one read longest ago is read again`, async () => {
    for (let i = 0; i <= GUIDANCE_TEXTS_KEPT; i++) writeKeepingMtime(file(`lead-${i}`), `- Line ${i}.\n`)
    for (let i = 0; i < GUIDANCE_TEXTS_KEPT; i++) await texts(`lead-${i}`)
    // lead-0 was put in first, but is read again now: lead-1 is the one read longest ago.
    await texts('lead-0')
    await texts(`lead-${GUIDANCE_TEXTS_KEPT}`)
    calls = {}
    await texts('lead-0')
    await texts(`lead-${GUIDANCE_TEXTS_KEPT}`)
    expect(calls.readFile ?? 0).toBe(0)
    await texts('lead-1')
    expect(calls.readFile).toBe(1)
  })
})

describe('guard: only the hint a send shows reads the kept guidance', () => {
  it('readGuidanceKept is called in src/core/org/reflection/team-guidance-hint.ts and nowhere else', () => {
    const found: string[] = []
    const walk = (dir: string): void => {
      if (!fs.existsSync(path.join(ROOT, dir))) return
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) {
          if (e.name !== 'node_modules' && e.name !== 'dist' && !e.name.startsWith('.')) walk(rel)
        } else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name) && /\breadGuidanceKept\b/.test(fs.readFileSync(path.join(ROOT, rel), 'utf-8'))) found.push(rel)
      }
    }
    for (const top of ['src', 'scripts', 'packages', 'web/src']) walk(top)
    expect(found.sort()).toEqual(['src/core/org/reflection/guidance-file.ts', 'src/core/org/reflection/team-guidance-hint.ts'])
    const hint = fs.readFileSync(path.join(ROOT, 'src/core/org/reflection/team-guidance-hint.ts'), 'utf-8')
    expect(hint.match(/\breadGuidanceKept\(/g)).toHaveLength(1)
    expect(hint).not.toMatch(/\b(addGuidance|writeGuidance|withFileLock)\b|fsp?\.writeFile/)
  })
})
