/**
 * A test that mocks `fs` itself keeps the fixed listing order where its mock calls through
 * (tests/setup/dir-order-mock.ts, routed by bun-compat.ts): a factory that spreads
 * `await importOriginal()`, one built on `vi.importActual`, and `vi.doMock`. A function the test
 * wrote itself (a stub) is its own and is left alone.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const OPTED_OUT = process.env.WALNUT_TEST_DIR_ORDER === 'native'
const FIXED = ['foxtrot', 'echo', 'delta']

vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:fs')>()) }))
vi.mock('node:fs/promises', async () => ({ ...(await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')) }))

let dir = ''
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dir-order-mock-'))
  for (const n of ['delta', 'echo', 'foxtrot']) fs.writeFileSync(path.join(dir, n), '')
})
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe.skipIf(OPTED_OUT)('a test that mocks fs itself and calls through', () => {
  it('named, namespace and default listings of a spread importOriginal keep the order', async () => {
    const named = await import('node:fs')
    expect(named.readdirSync(dir)).toEqual(FIXED)
    expect(named.default.readdirSync(dir)).toEqual(FIXED)
    expect(fs.readdirSync(dir)).toEqual(FIXED)
    expect(await new Promise((resolve) => named.readdir(dir, (_e, list) => resolve(list)))).toEqual(FIXED)
    expect(await named.promises.readdir(dir)).toEqual(FIXED)
  })

  it('fs/promises made from vi.importActual keeps it', async () => {
    const mod = await import('node:fs/promises')
    expect(await mod.readdir(dir)).toEqual(FIXED)
    expect(await fsp.readdir(dir)).toEqual(FIXED)
  })

  it('a doMock factory that spreads the original keeps it, and its stub stays its own', async () => {
    vi.doMock('fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('fs')>()), existsSync: () => 'stub' }))
    vi.resetModules()
    const mod = await import('fs') as unknown as { readdirSync: (p: string) => string[]; existsSync: () => string }
    expect(mod.readdirSync(dir)).toEqual(FIXED)
    expect(mod.existsSync()).toBe('stub')
    vi.doUnmock('fs')
  })

  it('a stub the test wrote as readdirSync is left alone', async () => {
    vi.doMock('node:fs', () => ({ readdirSync: () => ['mine'] }))
    vi.resetModules()
    const mod = await import('node:fs') as unknown as { readdirSync: () => string[] }
    expect(mod.readdirSync()).toEqual(['mine'])
    vi.doUnmock('node:fs')
  })
})
