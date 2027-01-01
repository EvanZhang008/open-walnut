/**
 * A grants file past the size at which only its changed blocks are written (utils/changed-blocks.ts): a
 * grant or a revoke is on disk whole, readable by its owner alone, whatever happens to the clone it starts from.
 * The clone is a plain copy here: the system's own exists on macOS only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as grants from '../../../src/core/hosts/exec-grants.js'
import { _setBlockCloneForTesting } from '../../../src/utils/changed-blocks.js'

let dir: string
let file: string
let clones = 0
const copy = async (from: string, to: string): Promise<void> => { clones += 1; await fs.promises.copyFile(from, to) }

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grants-large-'))
  file = path.join(dir, 'exec-grants.json')
  clones = 0
  _setBlockCloneForTesting(copy)
  fs.writeFileSync(file, JSON.stringify({
    grants: Array.from({ length: 1_000 }, (_, i) => ({ id: `xg-made-${i}`, taskId: `t${i}`, host: 'macbox', grantedAt: 1, via: 'letter', runs: 0 })), asks: [],
  }), { mode: 0o644 })
  grants.setExecGrantsFileForTest(file)
})
afterEach(() => {
  _setBlockCloneForTesting(undefined)
  grants.setExecGrantsFileForTest(null)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** What a server started now would say. */
async function checkRevokedOnDisk(id: string): Promise<void> {
  grants.setExecGrantsFileForTest(file)
  expect(grants.grantById(id)?.revokedAt).toEqual(expect.any(Number))
  expect((JSON.parse(fs.readFileSync(file, 'utf8')) as { grants: unknown[] }).grants).toHaveLength(1_000)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([])
}

describe('a large grants file', () => {
  it('a revoke near its start and one near its end are both on disk', async () => {
    await grants.revokeGrant('xg-made-3')
    await grants.revokeGrant('xg-made-990')
    expect(clones).toBe(2)
    await checkRevokedOnDisk('xg-made-3')
    await checkRevokedOnDisk('xg-made-990')
    expect(grants.findGrant('t3', 'macbox')).toBeUndefined()
    expect(grants.findGrant('t4', 'macbox')?.id).toBe('xg-made-4')
  })

  it('a clone that fails half way is written whole', async () => {
    _setBlockCloneForTesting(async (_from, to) => { clones += 1; await fs.promises.writeFile(to, 'half'); throw new Error('no clone') })
    await grants.revokeGrant('xg-made-3')
    expect(clones).toBe(1)
    await checkRevokedOnDisk('xg-made-3')
  })

  it.each(['before it has its new time', 'while it is written'])('a temp file swept away %s is written again, and the revoke holds', async (when) => {
    let swept = 0
    const sweep = (p: unknown): void => { if (String(p).endsWith('.tmp')) { fs.rmSync(String(p), { force: true }); swept += 1 } }
    const { utimes, open } = fs.promises
    if (when === 'while it is written') {
      fs.promises.open = (async (...a: Parameters<typeof open>) => { const h = await open(...a); sweep(a[0]); return h }) as typeof open
    } else {
      fs.promises.utimes = (async (...a: Parameters<typeof utimes>) => { sweep(a[0]); await utimes(...a) }) as typeof utimes
    }
    try { await grants.revokeGrant('xg-made-3') } finally { fs.promises.utimes = utimes; fs.promises.open = open }
    expect(swept).toBe(1)
    await checkRevokedOnDisk('xg-made-3')
  })
})
