/**
 * Which installed plugins' code a machine holds (src/replica/installed-code.ts): ids only, read
 * without blocking (unknown until the first read ends), a folder without a manifest is not code.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInstalledCodeReader } from '../../src/replica/installed-code.js'

let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'installed-code-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('the installed code reader', () => {
  it('answers unknown first, then the ids whose folder holds a manifest, and reads again after 10 seconds', async () => {
    fs.mkdirSync(path.join(root, 'plugins', 'acme-relay'), { recursive: true })
    fs.writeFileSync(path.join(root, 'plugins', 'acme-relay', 'manifest.json'), '{}')
    fs.mkdirSync(path.join(root, 'plugins', 'half-copied'), { recursive: true })
    let now = 1_000_000
    const read = createInstalledCodeReader(() => root, () => now)
    expect(read()).toBeNull()
    await expect.poll(() => read()).toEqual(['acme-relay'])
    fs.mkdirSync(path.join(root, 'plugins', 'beta-sync'), { recursive: true })
    fs.writeFileSync(path.join(root, 'plugins', 'beta-sync', 'manifest.json'), '{}')
    expect(read()).toEqual(['acme-relay'])
    now += 11_000
    read()
    await expect.poll(() => read()).toEqual(['acme-relay', 'beta-sync'])
  })

  it('a machine with no plugins folder holds none (an empty list, not unknown)', async () => {
    const read = createInstalledCodeReader(() => root)
    read()
    await expect.poll(() => read()).toEqual([])
  })
})
