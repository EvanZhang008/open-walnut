/**
 * bundleEsm's split mode (src/lib/transpile.ts), the server load of a .ts plugin since
 * 2026-11-29: every output is named after the entry and written beside it, each chunk
 * carries the banner, its code goes through the caller before it is written, and an asset output
 * is refused (two bundles of one plugin would share it, and its path is relative to the
 * working directory).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { bundleEsm } from '../../src/lib/transpile.js'

const BANNER = 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);'
let dir: string

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'transpile-split-'))
  await fsp.mkdir(path.join(dir, 'src'))
  await fsp.mkdir(path.join(dir, 'out'))
})

afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true })
})

const bundle = (stem: string, transform?: (code: string, file: string) => string) => bundleEsm({
  entry: path.join(dir, 'src', 'a.ts'),
  outfile: path.join(dir, 'out', `${stem}.mjs`),
  banner: BANNER,
  resolveParent: () => undefined,
  split: true,
  ...(transform ? { transform } : {}),
})

describe('bundleEsm split', () => {
  it('names every output after the entry, puts the banner in each chunk, and a lazy chunk can require', async () => {
    await fsp.writeFile(path.join(dir, 'src', 'a.ts'), 'export async function activate() { return (await import("./b.ts")).b() }\n')
    await fsp.writeFile(path.join(dir, 'src', 'b.ts'), [
      'declare const require: (id: string) => any',
      "const name = ['node', 'os'].join(':')",
      "export const b = () => ['chunk', typeof require('node:path').join, typeof require(name).cpus].join(':')",
      '',
    ].join('\n'))
    const seen = new Map<string, string>()

    const files = await bundle('plug-p1-one', (code, file) => { seen.set(file, code); return `${code}// seen\n` })

    expect(files[0]).toBe(path.join(dir, 'out', 'plug-p1-one.mjs'))
    expect(files.length).toBeGreaterThan(1)
    for (const file of files) {
      expect(path.basename(file).startsWith('plug-p1-one')).toBe(true)
      expect(await fsp.readFile(file, 'utf8')).toContain(BANNER)
    }
    // The caller saw each code output before it was written (no second read from disk),
    // and what it answered is what was written.
    expect([...seen.keys()].sort()).toEqual([...files].sort())
    for (const file of files) expect(await fsp.readFile(file, 'utf8')).toBe(`${seen.get(file)}// seen\n`)
    // Run where the server runs it: bun itself, not the test runner's module loader.
    const run = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(files[0])}).then(async (m) => console.log(await m.activate()))`], { encoding: 'utf8', timeout: 30_000 })
    expect(run.stderr).toBe('')
    expect(run.stdout.trim()).toBe('chunk:function:function')
  })

  it('refuses an asset output and writes nothing', async () => {
    await fsp.writeFile(path.join(dir, 'src', 'data.bin'), 'BIN')
    await fsp.writeFile(path.join(dir, 'src', 'a.ts'), 'export async function activate() { return (await import("./b.ts")).b }\n')
    await fsp.writeFile(path.join(dir, 'src', 'b.ts'), "import f from './data.bin' with { type: 'file' }\nexport const b = f\n")

    await expect(bundle('plug-p1-two')).rejects.toThrow(/as an asset \(plug-p1-two-data-[a-z0-9]+\.bin\)/)
    expect(await fsp.readdir(path.join(dir, 'out'))).toEqual([])
  })
})
