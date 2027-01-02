/**
 * A spec file never starts from the page settings another file left on its worker's fixture server
 * (tests/e2e/browser/pw-own-prefs.ts says why).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FIXTURE_UI_PREFS, fixturePrefsFile, onEachNewFile, seedFixturePrefs } from '../e2e/browser/pw-own-prefs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (f: string) => fs.readFile(path.join(ROOT, f), 'utf8')

describe('page settings of the browser fixture', () => {
  it('are put back before the first context of each file, and carry on within a file', async () => {
    let file: string | undefined
    const resets: Array<string | undefined> = []
    const before = onEachNewFile(() => file, async () => { resets.push(file) })
    await before() // outside any test: nothing to reset for
    file = 'a.spec.ts'
    await before()
    await before()
    file = 'b.spec.ts'
    await before()
    file = 'a.spec.ts'
    await before()
    expect(resets).toEqual(['a.spec.ts', 'b.spec.ts', 'a.spec.ts'])
  })

  it('a second context of the file waits for the reset the first one started', async () => {
    const order: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const before = onEachNewFile(() => 'a.spec.ts', async () => { await held; order.push('reset') })
    const first = before().then(() => order.push('first'))
    const second = before().then(() => order.push('second'))
    release()
    await Promise.all([first, second])
    expect(order[0]).toBe('reset')
  })

  it('the seed replaces everything an earlier file wrote', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-own-prefs-'))
    try {
      await seedFixturePrefs(home)
      await fs.writeFile(fixturePrefsFile(home), JSON.stringify({ 'walnut-todo-active-section': { v: 'focus', ts: 9 } }))
      await seedFixturePrefs(home)
      expect(JSON.parse(await fs.readFile(fixturePrefsFile(home), 'utf8'))).toEqual(FIXTURE_UI_PREFS)
      expect(await fs.readdir(path.dirname(fixturePrefsFile(home)))).toEqual(['ui-prefs.json'])
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })

  it('the run puts the hook in place, and the server starts from the same seed', async () => {
    expect(await read('playwright.config.ts')).toMatch(/^ownPrefsPerSpecFile\(\)$/m)
    const server = await read('tests/e2e/browser/test-server.ts')
    expect(server).toMatch(/^await seedFixturePrefs\(tmpBase\)$/m)
    expect(server, 'a second seed of the page settings belongs in pw-own-prefs.ts').not.toContain("'ui-prefs.json'")
  })
})
