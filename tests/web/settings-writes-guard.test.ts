/**
 * Who keeps a setting changed on a follower (src/core/settings-writes.ts): every route that writes the config
 * is in its one table, which says who reads that setting there, and asks the rule or refuses by its own answer.
 * What the companion reads from the primary's copy alone is listed too, whichever way it is read.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { READ_FROM_PRIMARY, SETTINGS_ROUTES } from '../../src/core/settings-writes.js'

const SRC = path.resolve(__dirname, '../../src')
const ROUTES = path.join(SRC, 'web/routes')
const text = (file: string) => readFileSync(path.join(ROUTES, file), 'utf8')
const rows = Object.entries(SETTINGS_ROUTES) as Array<[string, { file: string; reads: 'here' | 'primary'; why: string; refuses?: 'itself' }]>

/** The experiments read from the primary's copy that a companion's own page reads from its own file as well: kept there. */
const READ_HERE_TOO: Readonly<Record<string, string>> = {
  switchable_leader: 'the page\'s own views of the machines and its link guard read this server\'s file',
  threads_one_card: 'the page draws its cards by it',
}

describe('the settings writes on a follower', () => {
  it('every route file that writes the config is in the table, and the table names no file that writes none', () => {
    const writes = readdirSync(ROUTES).filter((f) => f.endsWith('.ts')).filter((f) => /\b(updateConfig|writeOrdering)\(/.test(text(f)))
    expect([...new Set(rows.map(([, r]) => r.file))].sort()).toEqual(writes.sort())
  })

  it('a setting the primary owns is refused: by the shared rule, or by the route\'s own answer', () => {
    for (const [route, r] of rows) {
      const asks = text(r.file).includes(`'${route}'`)
      if (r.refuses === 'itself') expect([route, /if \(isFollower\(\)\)/.test(text(r.file))]).toEqual([route, true])
      else if (r.reads === 'primary') expect([route, asks]).toEqual([route, true])
    }
  })

  it('every experiment the companion reads from the primary\'s copy is the primary\'s to change, or is read here as well', () => {
    const ids = new Set<string>()
    const consts = new Map<string, string>()
    const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(path.join(SRC, f), 'utf8'))
    for (const t of files) for (const m of t.matchAll(/const (\w+_EXPERIMENT) = '(\w+)'/g)) consts.set(m[1]!, m[2]!)
    for (const t of files) for (const m of t.matchAll(/leaderExperimentOn\((?:'(\w+)'|(\w+_EXPERIMENT))\)/g)) ids.add(m[1] ?? consts.get(m[2]!) ?? m[2]!)
    expect(ids.size).toBeGreaterThan(4)
    const listed = READ_FROM_PRIMARY.filter((p) => p.startsWith('experimental.')).map((p) => p.slice('experimental.'.length))
    expect([...ids].sort()).toEqual([...listed, ...Object.keys(READ_HERE_TOO)].sort())
  })

  it('the write that takes any setting asks before it writes', () => {
    const put = text('config.ts').split("configRouter.put('/'")[1]!
    expect(put.lastIndexOf('refuseSettingsWriteHere(')).toBeGreaterThan(-1)
    expect(put.lastIndexOf('refuseSettingsWriteHere(')).toBeLessThan(put.indexOf('updateConfig('))
  })
})
