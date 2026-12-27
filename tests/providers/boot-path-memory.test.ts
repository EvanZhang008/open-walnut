/**
 * The PATH a host's service starts with (boot-path-memory.ts): the last start's at once, the login
 * shell's own answer beside it. 2026-12-27: a login shell of 2 s held every start of a dev host's
 * Walnut service, in which the host answers nobody.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BOOT_PATH_FILE, BOOT_PATH_KEEP_MS, bootPathOf } from '../../src/providers/boot-path-memory.js'
import type { DaemonPath } from '../../src/providers/host-runtime-types.js'

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-boot-path-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const login = (p: string): DaemonPath => ({ path: p, source: 'login-shell' })
/** A shell that answers when told. */
function shell() {
  let answer!: (p: DaemonPath | null) => void
  const said = new Promise<DaemonPath | null>((r) => { answer = r })
  return { ask: () => said, answer }
}

describe('bootPathOf', () => {
  it('a first start waits for the shell; the next one starts with that PATH and hears the shell later', async () => {
    const first = bootPathOf(dir, async () => login('/a:/b'))
    expect(await first.now).toEqual(login('/a:/b'))
    expect(first.later).toBeUndefined()

    const slow = shell()
    const next = bootPathOf(dir, slow.ask)
    // The shell has said nothing yet.
    expect(await next.now).toEqual(login('/a:/b'))
    slow.answer(login('/new:/a:/b'))
    expect(await next.later).toEqual(login('/new:/a:/b'))
    expect(await bootPathOf(dir, shell().ask).now).toEqual(login('/new:/a:/b'))
  })

  it('a shell that failed or fell back changes nothing remembered, and is never remembered itself', async () => {
    expect(await bootPathOf(dir, async () => ({ path: '/rc', source: 'rc' })).now).toEqual({ path: '/rc', source: 'rc' })
    expect(fs.existsSync(path.join(dir, BOOT_PATH_FILE))).toBe(false)
    await bootPathOf(dir, async () => login('/a')).now
    for (const ask of [async () => null, async (): Promise<DaemonPath> => ({ path: '', source: 'none' }), async () => { throw new Error('no shell') }]) {
      const b = bootPathOf(dir, ask)
      expect(await b.now).toEqual(login('/a'))
      expect(await b.later).toBeNull()
    }
  })

  it('an old or torn memory is no memory: the shell is waited for', async () => {
    await bootPathOf(dir, async () => login('/a')).now
    const old = bootPathOf(dir, async () => login('/b'), () => Date.now() + BOOT_PATH_KEEP_MS)
    expect(old.later).toBeUndefined()
    expect(await old.now).toEqual(login('/b'))
    fs.writeFileSync(path.join(dir, BOOT_PATH_FILE), '{"pa')
    const torn = bootPathOf(dir, async () => login('/c'))
    expect(torn.later).toBeUndefined()
    expect(await torn.now).toEqual(login('/c'))
  })
})
