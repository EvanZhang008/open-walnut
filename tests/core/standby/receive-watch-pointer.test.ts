/**
 * `walnut standby receive init` keeps this machine's standby pointer (src/core/standby/receive.ts receiveInit, the one
 * write outside its target): beside the machine id, owner-only, written when it names another folder, does not read,
 * or is an hour old, and never the cause of a failed init. The daemon's clock reads it (daemon-standby-watch.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { receiveInit } from '../../../src/core/standby/receive.js'
import * as targetFiles from '../../../src/core/standby/target-files.js'
import { parseStandbyWatchPointer, standbyWatchFiles, STANDBY_POINTER_REFRESH_MS } from '../../../src/providers/standby-watch-files.js'

let root = ''
let env: NodeJS.ProcessEnv = {}
const T = Date.parse('2026-11-29T10:00:00.000Z')
const pointer = () => parseStandbyWatchPointer(fs.readFileSync(standbyWatchFiles(env).pointer, 'utf8'))
/** The leader's config in `dir`'s copy, with the switchable_leader experiment on or off. */
const leaderConfig = (dir: string, on: boolean) => {
  fs.mkdirSync(path.join(dir, 'copy'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'copy', 'config.yaml'), `experimental:\n  switchable_leader: ${on}\n`)
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'receive-pointer-'))
  env = { WALNUT_MACHINE_ID_FILE: path.join(root, 'machine', 'machine-id') }
  for (const d of ['standby', 'standby-2']) leaderConfig(path.join(root, d), true)
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('receive init keeps the standby pointer', () => {
  it('names the target folder, beside the machine id, owner-only', async () => {
    const dir = path.join(root, 'standby')
    await receiveInit(dir, { env, now: T })
    const file = standbyWatchFiles(env).pointer
    expect(path.dirname(file)).toBe(path.join(root, 'machine'))
    expect(pointer()).toEqual({ v: 1, standbyDir: dir, at: new Date(T).toISOString() })
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('a target inside the standby folder (the carry, the org records) leaves the pointer on the folder', async () => {
    const dir = path.join(root, 'standby')
    await receiveInit(dir, { env, now: T })
    for (const nested of targetFiles.nestedTargetDirs(dir)) {
      await receiveInit(nested, { env, now: T + STANDBY_POINTER_REFRESH_MS })
      expect(pointer()).toEqual({ v: 1, standbyDir: dir, at: new Date(T).toISOString() })
    }
  })

  it('every target a standby folder holds inside it is in the one list the fence and the pointer read', () => {
    // A new `<name>TargetDir(dir)` in target-files.ts is a target inside the folder: left out of nestedTargetDirs, a
    // takeover would not fence it and its batches would move the pointer off the folder.
    const dir = path.join(root, 'standby')
    const makers = Object.entries(targetFiles).filter(([name, fn]) => /TargetDir$/.test(name) && typeof fn === 'function')
    expect(makers.map(([name]) => name).sort()).toEqual(['carryOrgTargetDir', 'carryTargetDir'])
    for (const [, fn] of makers) expect(targetFiles.nestedTargetDirs(dir)).toContain((fn as (d: string) => string)(dir))
  })

  it('is written again only when it names another folder, does not read, or is an hour old', async () => {
    const dir = path.join(root, 'standby')
    await receiveInit(dir, { env, now: T })
    await receiveInit(dir, { env, now: T + 10 * 60_000 })
    expect(pointer()?.at).toBe(new Date(T).toISOString())
    await receiveInit(dir, { env, now: T + STANDBY_POINTER_REFRESH_MS })
    expect(pointer()?.at).toBe(new Date(T + STANDBY_POINTER_REFRESH_MS).toISOString())
    const other = path.join(root, 'standby-2')
    await receiveInit(other, { env, now: T + STANDBY_POINTER_REFRESH_MS + 1 })
    expect(pointer()?.standbyDir).toBe(other)
    fs.writeFileSync(standbyWatchFiles(env).pointer, 'torn{')
    await receiveInit(other, { env, now: T + STANDBY_POINTER_REFRESH_MS + 2 })
    expect(pointer()).toMatchObject({ v: 1, standbyDir: other })
  })

  it('with no machine id file named, goes under HOME/.local/state/open-walnut', async () => {
    env = { HOME: path.join(root, 'home') }
    await receiveInit(path.join(root, 'standby'), { env, now: T })
    expect(fs.existsSync(path.join(root, 'home', '.local', 'state', 'open-walnut', 'standby-watch.json'))).toBe(true)
  })

  it('with the experiment off in the leader\'s config, nothing is written, and a pointer to this folder is removed', async () => {
    const dir = path.join(root, 'standby')
    const other = path.join(root, 'standby-2')
    leaderConfig(dir, false)
    await receiveInit(dir, { env, now: T })
    expect(fs.existsSync(standbyWatchFiles(env).pointer)).toBe(false)
    expect(fs.existsSync(path.dirname(standbyWatchFiles(env).pointer))).toBe(false)
    // Turned on: the next batch's init writes it; turned off again: the next one removes it (the daemon ends its watch).
    leaderConfig(dir, true)
    await receiveInit(dir, { env, now: T + 1 })
    expect(pointer()?.standbyDir).toBe(dir)
    leaderConfig(dir, false)
    await receiveInit(dir, { env, now: T + 2 })
    expect(fs.existsSync(standbyWatchFiles(env).pointer)).toBe(false)
    // A pointer naming another folder stays: that folder's leader decides it.
    await receiveInit(other, { env, now: T + 3 })
    await receiveInit(dir, { env, now: T + 4 })
    expect(pointer()?.standbyDir).toBe(other)
  })

  it('a copy with no config yet writes no pointer (the first batch brings it)', async () => {
    const dir = path.join(root, 'fresh')
    await receiveInit(dir, { env, now: T })
    expect(fs.existsSync(standbyWatchFiles(env).pointer)).toBe(false)
  })

  it('a pointer that cannot be written fails no init', async () => {
    // The machine's state dir is a file: nothing can be written in it.
    fs.writeFileSync(path.join(root, 'machine'), 'not a dir')
    const answer = await receiveInit(path.join(root, 'standby'), { env, now: T })
    expect(answer.state.current).toBe(null)
    expect(fs.statSync(path.join(root, 'standby')).isDirectory()).toBe(true)
  })
})
