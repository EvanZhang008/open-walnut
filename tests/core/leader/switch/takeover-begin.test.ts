/**
 * One takeover begins at a time on a standby folder, whichever process asks (src/core/leader/switch/takeover-watch.ts
 * claimTakeoverBegin): the daemon's watch, one a person runs and `walnut leader takeover` could otherwise each verify
 * the copy and write a ticket of their own, and two jobs would promote one copy.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { beginTakeover, BEGIN_CLAIM_NAME, BEGIN_CLAIM_STALE_MS, claimTakeoverBegin } from '../../../../src/core/leader/switch/takeover-watch.js'
import { switchFolder } from '../../../../src/core/leader/switch/ticket.js'
import type { LeaderSwitchSettings, MachinePlace } from '../../../../src/core/leader/switch/settings.js'

let root = ''
const standby = () => path.join(root, 'standby')
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-begin-')); fs.mkdirSync(standby()) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('claimTakeoverBegin', () => {
  it('is held by one at a time, released by its holder, and taken over once a dead holder left it stale', () => {
    const release = claimTakeoverBegin(standby())
    expect(release).toBeTypeOf('function')
    expect(claimTakeoverBegin(standby())).toBeNull()
    release!()
    const again = claimTakeoverBegin(standby())
    expect(again).toBeTypeOf('function')
    // Left by a process that died: past its bound, the next one takes it.
    const file = path.join(switchFolder(standby()), BEGIN_CLAIM_NAME)
    expect(claimTakeoverBegin(standby(), Date.now() + BEGIN_CLAIM_STALE_MS - 60_000)).toBeNull()
    expect(claimTakeoverBegin(standby(), fs.statSync(file).mtimeMs + BEGIN_CLAIM_STALE_MS)).toBeTypeOf('function')
  })

  it('a claim whose process ended is taken at once; one of another host name waits for its age; a release removes only its own', () => {
    const file = path.join(switchFolder(standby()), BEGIN_CLAIM_NAME)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // A process of this machine that has ended (its pid is free now).
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!
    fs.writeFileSync(file, JSON.stringify({ pid: dead, host: os.hostname(), at: new Date().toISOString(), token: 'gone' }))
    const mine = claimTakeoverBegin(standby())
    expect(mine).toBeTypeOf('function')
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBe(process.pid)
    // Mine was taken as stale by another and replaced (past the bound): my release leaves theirs.
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString(), token: 'theirs' }))
    mine!()
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).token).toBe('theirs')
    // A container's claim (another host name, its pid not this machine's): only its age makes it stale.
    fs.writeFileSync(file, JSON.stringify({ pid: dead, host: `${os.hostname()}-other`, at: new Date().toISOString(), token: 'box' }))
    expect(claimTakeoverBegin(standby())).toBeNull()
    expect(claimTakeoverBegin(standby(), fs.statSync(file).mtimeMs + BEGIN_CLAIM_STALE_MS)).toBeTypeOf('function')
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.stale'))).toEqual([])
    // One left by a process that died between its rename and its removal goes at the next claim, a minute on.
    const left = `${file}.4242.x.stale`
    fs.writeFileSync(left, '{}')
    fs.rmSync(file, { force: true })
    claimTakeoverBegin(standby(), fs.statSync(left).mtimeMs + 61_000)!()
    expect(fs.existsSync(left)).toBe(false)
  })
})

describe('beginTakeover', () => {
  it('two at once on one folder: the second begins nothing while the first verifies the copy', async () => {
    let verified!: () => void
    const verifying = new Promise<void>((r) => { verified = r })
    let began!: () => void
    const inVerify = new Promise<void>((r) => { began = r })
    const started: string[] = []
    const base = {
      me: { id: 'machine-b', home: path.join(root, 'home'), standbyDir: standby() } as MachinePlace,
      settings: {} as LeaderSwitchSettings, copyConfig: {} as never, standbyDir: standby(), env: {},
      info: { record: 7, from: 'machine-a', goneForMs: 20_000, by: 'watch' as const },
      start: async (o: { switchId: string }) => { started.push(o.switchId); return { ok: true } },
    }
    const first = beginTakeover({ ...base, verify: async () => { began(); await verifying; return { drift: 0 } } })
    await inVerify
    const second = await beginTakeover({ ...base, verify: async () => ({ drift: 0 }) })
    expect(second).toMatchObject({ ok: false, why: expect.stringMatching(/another takeover begins/) })
    verified()
    // This folder holds no copy: the first ends there, having started nothing; the claim is free again.
    expect(await first).toMatchObject({ ok: false, why: expect.stringMatching(/no complete batch/) })
    expect(started).toEqual([])
    expect(claimTakeoverBegin(standby())).toBeTypeOf('function')
  })
})
