/**
 * fold-prewarm.ts run for real against stand-in binaries: a /bin/sh script that
 * plays the new daemon's `--prewarm-folds` (its real fold is pinned by the twins
 * e2e). Pins the one-prewarm-per-dir lock, the deadline and the failure paths.
 *
 * MACHINE SAFETY: every path is a temp dir; the only processes are the scripts
 * this file writes, and the only signal is the deadline's SIGTERM to the child
 * the code under test spawned.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createFoldCheckpoint } from '../../src/providers/fold-checkpoint-core.js'
import { FOLD_PREWARM_LEFT_BYTES, FOLD_PREWARM_MIN_BYTES, foldPrewarmNeed, prewarmCommand, runFoldPrewarm } from '../../src/providers/fold-prewarm.js'
import { FOLD_PREWARM_REGISTRY_ENV, programRegistryFile } from '../../src/providers/session-registry-path.js'
import { guardedPath } from '../setup/exec-guard-core.js'

let dir = ''

function script(name: string, body: string): string {
  const file = path.join(dir, name)
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}

const env = () => ({ PATH: guardedPath([], ['/usr/bin', '/bin'].join(path.delimiter)), HOME: dir })

beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-prewarm-'))) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('foldPrewarmNeed', () => {
  const file = () => programRegistryFile(dir)
  function registry(sessions: Record<string, unknown>): void {
    fs.writeFileSync(file(), JSON.stringify({ sessions }))
  }

  it('needs a prewarm only when a registered stream reaches the checkpoint size', async () => {
    const small = path.join(dir, 'small.jsonl')
    const big = path.join(dir, 'big.jsonl')
    fs.writeFileSync(small, 'x\n')
    fs.writeFileSync(big, '')
    fs.truncateSync(big, FOLD_PREWARM_MIN_BYTES)
    registry({ a: { jsonlPath: small }, b: { jsonlPath: path.join(dir, 'gone.jsonl') } })
    expect(await foldPrewarmNeed(file())).toEqual({ need: false, why: 'no-large-stream' })
    registry({ a: { jsonlPath: small }, b: { jsonlPath: big } })
    expect(await foldPrewarmNeed(file())).toEqual({ need: true, sessions: 2 })
  })

  it('a start of the same build whose folds are nearly all saved needs none; one with much left, or another build, does', async () => {
    const big = path.join(dir, 'big.jsonl')
    fs.writeFileSync(big, '')
    fs.truncateSync(big, FOLD_PREWARM_LEFT_BYTES * 2)
    registry({ a: { jsonlPath: big } })
    expect(await foldPrewarmNeed(file(), { sameBuild: true })).toEqual({ need: true, sessions: 1 })
    // Saved by the real writer, as the stopping server saves it.
    const ck = createFoldCheckpoint({ fs, createHash, pid: process.pid } as never)
    expect(ck.write(big, { v: FOLD_PREWARM_LEFT_BYTES * 2 }, null)).toBe(true)
    expect(await foldPrewarmNeed(file(), { sameBuild: true })).toEqual({ need: false, why: 'checkpoints-fresh' })
    expect(await foldPrewarmNeed(file())).toEqual({ need: true, sessions: 1 })
    // More than the start folds itself in a moment came after it; the prepared one reaches further, so little is left.
    fs.truncateSync(big, FOLD_PREWARM_LEFT_BYTES * 3 + 1)
    expect(await foldPrewarmNeed(file(), { sameBuild: true })).toEqual({ need: true, sessions: 1 })
    expect(ck.write(big, { v: FOLD_PREWARM_LEFT_BYTES * 3 }, null, null, { next: true })).toBe(true)
    expect(await foldPrewarmNeed(file(), { sameBuild: true })).toEqual({ need: false, why: 'checkpoints-fresh' })
    // A checkpoint past the file's end is another file's, and one of another format is no checkpoint here.
    fs.truncateSync(big, FOLD_PREWARM_LEFT_BYTES + FOLD_PREWARM_MIN_BYTES)
    expect(await foldPrewarmNeed(file(), { sameBuild: true })).toEqual({ need: true, sessions: 1 })
  })

  it('no registry, a torn one, or one of the wrong shape needs nothing, and says which', async () => {
    expect(await foldPrewarmNeed(file())).toEqual({ need: false, why: 'no-registry' })
    fs.writeFileSync(file(), '{"sess')
    expect(await foldPrewarmNeed(file())).toEqual({ need: false, why: 'unreadable-registry' })
    fs.writeFileSync(file(), JSON.stringify({ sessions: [] }))
    expect(await foldPrewarmNeed(file())).toEqual({ need: false, why: 'unreadable-registry' })
  })
})

describe('prewarmCommand', () => {
  it('starts the compiled Walnut file as its daemon, a daemon script on this runtime, a daemon binary as itself', () => {
    expect(prewarmCommand('/opt/walnut', '/opt/walnut', true)).toEqual(['/opt/walnut', ['__daemon', '--prewarm-folds']])
    expect(prewarmCommand('/d/daemon-standalone.ts', '/usr/bin/bun', false)).toEqual(['/usr/bin/bun', ['/d/daemon-standalone.ts', '--prewarm-folds']])
    expect(prewarmCommand('/d/daemon-darwin-arm64', '/usr/bin/bun', false)).toEqual(['/d/daemon-darwin-arm64', ['--prewarm-folds']])
    // A compiled file pointed at another daemon binary runs that binary.
    expect(prewarmCommand('/d/daemon-darwin-arm64', '/opt/walnut', true)).toEqual(['/d/daemon-darwin-arm64', ['--prewarm-folds']])
  })
})

describe('runFoldPrewarm', () => {
  it('runs the binary with --prewarm-folds in the daemon dir, reports its counts and clears its lock', async () => {
    const bin = script('daemon', `echo "$1 $PWD $WALNUT_FOLD_PREWARM_DEADLINE" > args.txt; echo "$${FOLD_PREWARM_REGISTRY_ENV}" > registry.txt; echo noise; echo '{"sessions":4,"written":2,"cut":1,"ms":5,"registryFile":"/r/sessions.json"}'`)
    const before = Date.now()
    const result = await runFoldPrewarm({ binaryPath: bin, version: 'v2', daemonDir: dir, registryFile: programRegistryFile(dir), env: env(), maxMs: 60_000 })
    expect(result).toMatchObject({ outcome: 'ran', sessions: 4, written: 2, cut: 1, registryFileRead: '/r/sessions.json' })
    // The child is handed the registry the server resolved (session-registry-path.ts).
    expect(fs.readFileSync(path.join(dir, 'registry.txt'), 'utf8').trim()).toBe(programRegistryFile(dir))
    const [arg, cwd, deadline] = fs.readFileSync(path.join(dir, 'args.txt'), 'utf8').trim().split(' ')
    expect([arg, cwd]).toEqual(['--prewarm-folds', dir])
    // The child's own deadline lands before the backstop kill, so it can save and exit.
    expect(Number(deadline)).toBeGreaterThanOrEqual(before + 30_000)
    expect(Number(deadline)).toBeLessThanOrEqual(Date.now() + 60_000 - 20_000)
    expect(fs.existsSync(path.join(dir, 'fold-prewarm.json'))).toBe(false)
  })

  it('a second caller waits for the running prewarm of the same version instead of starting another', async () => {
    const bin = script('daemon', 'echo run >> runs.txt; sleep 1; echo "{}"')
    const first = runFoldPrewarm({ binaryPath: bin, version: 'v2', daemonDir: dir, registryFile: programRegistryFile(dir), env: env() })
    for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'fold-prewarm.json')); i++) await new Promise((r) => setTimeout(r, 10))
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'fold-prewarm.json'), 'utf8'))
    expect(lock.version).toBe('v2')
    const second = await runFoldPrewarm({ binaryPath: bin, version: 'v2', daemonDir: dir, registryFile: programRegistryFile(dir), env: env() })
    expect(second.outcome).toBe('waited')
    expect((await first).outcome).toBe('ran')
    expect(fs.readFileSync(path.join(dir, 'runs.txt'), 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('a lock of another version, or of a dead pid, is not waited on', async () => {
    const bin = script('daemon', 'echo "{}"')
    fs.writeFileSync(path.join(dir, 'fold-prewarm.json'), JSON.stringify({ pid: process.pid + 100000, version: 'v2', startedAt: Date.now() }))
    expect((await runFoldPrewarm({ binaryPath: bin, version: 'v2', daemonDir: dir, registryFile: programRegistryFile(dir), env: env() })).outcome).toBe('ran')
    // The v1 prewarm runs until the test opens its gate, after the v2 one returned: a v2 that waited on it never returns.
    const sleeper = script('sleeper', 'while [ ! -e gate ]; do sleep 0.05; done; echo "{}"')
    const other = runFoldPrewarm({ binaryPath: sleeper, version: 'v1', daemonDir: dir, registryFile: programRegistryFile(dir), env: env() })
    for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'fold-prewarm.json')); i++) await new Promise((r) => setTimeout(r, 10))
    expect((await runFoldPrewarm({ binaryPath: bin, version: 'v2', daemonDir: dir, registryFile: programRegistryFile(dir), env: env() })).outcome).toBe('ran')
    fs.writeFileSync(path.join(dir, 'gate'), '')
    await other
  })

  it('rejects on a non-zero exit, a missing binary, and past the deadline (ending the child)', async () => {
    const failing = script('failing', 'exit 3')
    await expect(runFoldPrewarm({ binaryPath: failing, version: 'v2', daemonDir: dir, registryFile: programRegistryFile(dir), env: env() })).rejects.toThrow('code 3')
    await expect(runFoldPrewarm({ binaryPath: path.join(dir, 'nope'), version: 'v2', daemonDir: dir, registryFile: programRegistryFile(dir), env: env() })).rejects.toThrow()
    const slow = script('slow', 'echo $$ > slow.pid; exec sleep 30')
    await expect(runFoldPrewarm({ binaryPath: slow, version: 'v3', daemonDir: dir, registryFile: programRegistryFile(dir), env: env(), maxMs: 300 })).rejects.toThrow('exceeded')
    const pid = parseInt(fs.readFileSync(path.join(dir, 'slow.pid'), 'utf8'), 10)
    expect(pid).toBeGreaterThan(1)
    let alive = true
    for (let i = 0; i < 100 && alive; i++) {
      try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 20)) } catch { alive = false }
    }
    expect(alive).toBe(false)
    expect(fs.existsSync(path.join(dir, 'fold-prewarm.json'))).toBe(false)
  })
})
