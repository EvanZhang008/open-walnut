/**
 * The Apple Health store (~/.open-walnut/health/personal-apple-health.sqlite) never rides the
 * git data plane: a fresh install ignores it, an existing install gets the rule
 * appended, a store that was somehow tracked is dropped from the index but kept on
 * disk, and a folder inside notes/ with the same name as the store folder keeps
 * syncing (the rule is root-anchored).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { execSync } from 'node:child_process'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-git-sync-health'))

import { ensureCriticalIgnores, ensureMachineLocalUntracked, initSync } from '../../src/integrations/git-sync.js'
import { WALNUT_HOME } from '../../src/constants.js'

let dir: string
const lines = async (): Promise<string[]> => (await fsp.readFile(path.join(dir, '.gitignore'), 'utf-8')).split('\n')
const tracked = (): string[] => execSync('git ls-files', { cwd: dir, encoding: 'utf-8' }).split('\n')

beforeEach(async () => {
  dir = WALNUT_HOME
  await fsp.rm(dir, { recursive: true, force: true })
  await fsp.mkdir(dir, { recursive: true })
})

afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true })
})

describe('git-sync keeps the Apple Health store on this Mac', () => {
  it('a fresh install ignores /health/ (root-anchored) from the first commit', async () => {
    initSync()
    expect(await lines()).toContain('/health/')
    await fsp.mkdir(path.join(dir, 'health'), { recursive: true })
    await fsp.writeFile(path.join(dir, 'health', 'personal-apple-health.sqlite'), 'sqlite-bytes')
    await fsp.writeFile(path.join(dir, 'health', 'personal-apple-health.sqlite-wal'), 'wal-bytes')
    execSync('git add -A', { cwd: dir })
    const staged = execSync('git diff --cached --name-only', { cwd: dir, encoding: 'utf-8' })
    expect(staged).not.toContain('health/')
  })

  it('repairs an old .gitignore, untracks a tracked store, keeps it on disk, and leaves notes alone', async () => {
    initSync()
    await fsp.writeFile(path.join(dir, '.gitignore'), 'images/\n', 'utf-8')
    const store = path.join(dir, 'health', 'personal-apple-health.sqlite')
    // Same folder name as the store, nested under notes/: a root-anchored rule must not match it.
    const sameName = path.basename(path.dirname(store))
    const note = path.join(dir, 'notes', 'garden', sameName, 'seed-list.md')
    await fsp.mkdir(path.dirname(store), { recursive: true })
    await fsp.mkdir(path.dirname(note), { recursive: true })
    await fsp.writeFile(store, 'sqlite-bytes')
    await fsp.writeFile(note, '# seed list for the beds\n')
    execSync('git add -A && git commit -q -m "legacy: store tracked"', { cwd: dir })

    ensureCriticalIgnores()
    expect(await lines()).toContain('/health/')
    expect(await lines()).not.toContain('health/')
    ensureCriticalIgnores()
    expect((await lines()).filter((l) => l === '/health/')).toHaveLength(1)

    expect(ensureMachineLocalUntracked()).toEqual(['health/personal-apple-health.sqlite'])
    expect(tracked()).not.toContain('health/personal-apple-health.sqlite')
    expect(tracked()).toContain(`notes/garden/${sameName}/seed-list.md`)
    await expect(fsp.readFile(store, 'utf-8')).resolves.toBe('sqlite-bytes')

    await fsp.writeFile(path.join(path.dirname(note), 'water-the-beds.md'), 'new\n')
    execSync('git add -A', { cwd: dir })
    expect(execSync('git diff --cached --name-only', { cwd: dir, encoding: 'utf-8' })).toContain(`notes/garden/${sameName}/water-the-beds.md`)
  })
})

describe('git-sync keeps the Places store on this Mac', () => {
  it('ignores /places/ (root-anchored), untracks a tracked store, and leaves a notes folder called places alone', async () => {
    initSync()
    expect(await lines()).toContain('/places/')
    await fsp.writeFile(path.join(dir, '.gitignore'), 'images/\n', 'utf-8')
    const store = path.join(dir, 'places', 'places.sqlite')
    const note = path.join(dir, 'notes', 'library', 'places', 'returns-box.md')
    await fsp.mkdir(path.dirname(store), { recursive: true })
    await fsp.mkdir(path.dirname(note), { recursive: true })
    await fsp.writeFile(store, 'sqlite-bytes')
    await fsp.writeFile(note, '# shelf labels\n')
    execSync('git add -A && git commit -q -m "legacy: places tracked"', { cwd: dir })

    ensureCriticalIgnores()
    expect(await lines()).toContain('/places/')
    expect(await lines()).not.toContain('places/')
    expect(ensureMachineLocalUntracked()).toEqual(['places/places.sqlite'])
    expect(tracked()).not.toContain('places/places.sqlite')
    expect(tracked()).toContain('notes/library/places/returns-box.md')
    await expect(fsp.readFile(store, 'utf-8')).resolves.toBe('sqlite-bytes')
  })
})
