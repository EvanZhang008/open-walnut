/**
 * The server unpacks the compiled file's runtime tree for session-side runs at
 * boot, so the first ask after a deploy does not wait for it
 * (src/core/sessions/session-runtime-warm.ts; 2026-11-08: the first ask after a
 * deploy waited 14.6 s for its walnut MCP mount, which unpacked and pruned trees
 * before it served).
 *
 * The class: every env key that moves the tree (RUNTIME_PLACE_ENV) must be one a
 * session-side run does not carry, with the place in the source that drops it.
 * A new key in runtime-tree.ts, or a session env that starts carrying one, fails
 * here, because the warm would then fill a tree the sessions never read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RUNTIME_DONOR_ENV, RUNTIME_MARKER, RUNTIME_PLACE_ENV, runtimeRootsFor } from '../../../src/binary/runtime-tree.js'
import { sessionRuntimeEnv, sessionRuntimeRoot, warmSessionRuntime } from '../../../src/core/sessions/session-runtime-warm.js'

const repo = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), 'utf8')

/** Where the source proves a session-side run of the file has no such key. */
const DROPPED_FOR_SESSIONS: Record<(typeof RUNTIME_PLACE_ENV)[number], Array<{ file: string; proof: RegExp }>> = {
  // Every CLI the daemon starts gets no runtime dir, but a service set's own trees dir
  // (setRuntimeTreesDirOf): a set's sessions read the set's trees, never the default's.
  WALNUT_RUNTIME_DIR: [
    { file: 'src/providers/daemon-standalone.ts', proof: /const SESSION_RUNTIME_DIR = setRuntimeTreesDirOf\(daemonEnv, fs\.realpathSync\)/ },
    // The runtime hands it to its session start (daemon-session-start.ts), which puts it in the CLI's env.
    { file: 'src/providers/daemon-standalone.ts', proof: /createDaemonSessionStart\(\{[\s\S]{0,400}\bSESSION_RUNTIME_DIR,/ },
    { file: 'src/providers/daemon-session-start.ts', proof: /WALNUT_RUNTIME_DIR: SESSION_RUNTIME_DIR,/ },
  ],
  // The local daemon starts with no data home of the server's, so neither do its CLIs.
  OPEN_WALNUT_HOME: [
    { file: 'src/providers/local-daemon.ts', proof: /delete env\.OPEN_WALNUT_HOME/ },
  ],
}

describe('which env keys move the runtime tree', () => {
  it('RUNTIME_PLACE_ENV is every env key runtimeRootsFor reads', () => {
    // Only the place: the prune's own keys (prunesRuntimePlace, the trial flag) move no tree.
    const src = read('src/binary/runtime-tree.ts').match(/export function runtimeRootsFor\([\s\S]*?\n\}\n/)?.[0] ?? ''
    expect(src).toContain('WALNUT_RUNTIME_DIR')
    const read_ = new Set([...src.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]))
    expect([...read_].sort()).toEqual([...RUNTIME_PLACE_ENV].sort())
  })

  it.each([...RUNTIME_PLACE_ENV])('a session-side run never carries %s (with the place that drops it)', (key) => {
    const proofs = DROPPED_FOR_SESSIONS[key]
    expect(proofs?.length, `${key} moves the tree: name the code that keeps it out of a session's env`).toBeGreaterThan(0)
    for (const { file, proof } of proofs) expect(read(file), `${file} no longer drops ${key}`).toMatch(proof)
  })

  it('the warm reads the tree a session-side run reads, whatever the server itself carries', () => {
    const server = { HOME: os.homedir(), WALNUT_RUNTIME_DIR: '/stage/runtime', OPEN_WALNUT_HOME: '/custom/home', WALNUT_RUNTIME_DONOR: '/stage/runtime/0.6.28-abc' }
    expect(sessionRuntimeEnv(server)).toEqual({ HOME: os.homedir() })
    expect(sessionRuntimeRoot('0.6.28-abc', server)).toBe(runtimeRootsFor({}, '0.6.28-abc')[0])
    expect(sessionRuntimeRoot('0.6.28-abc', server)).toBe(path.join(os.homedir(), '.open-walnut', 'local', 'runtime', '0.6.28-abc'))
  })
})

describe('a service set\'s server warms the set\'s own trees', () => {
  // 2026-11-24 review: a set's serve service stripped its WALNUT_RUNTIME_DIR here, so its
  // boot warm-up unpacked into, and pruned, the default Walnut's ~/.open-walnut/local/runtime.
  const SET = '0123456789abcdef'
  const setDir = path.join(os.homedir(), '.open-walnut-host', 'walnuts', SET, 'daemon', 'runtime')

  it('keeps the set\'s own trees dir, as the set\'s daemon gives its sessions', () => {
    const server = { HOME: os.homedir(), WALNUT_SERVICE_SET: SET, WALNUT_RUNTIME_DIR: setDir, OPEN_WALNUT_HOME: '/custom/home' }
    expect(sessionRuntimeEnv(server)).toEqual({ HOME: os.homedir(), WALNUT_SERVICE_SET: SET, WALNUT_RUNTIME_DIR: setDir })
    expect(sessionRuntimeRoot('0.6.28-abc', server)).toBe(path.join(setDir, '0.6.28-abc'))
  })

  it.each([
    ['another set\'s dir', { WALNUT_SERVICE_SET: SET, WALNUT_RUNTIME_DIR: setDir.replace(SET, 'fedcba9876543210') }],
    ['a deploy stage', { WALNUT_SERVICE_SET: SET, WALNUT_RUNTIME_DIR: '/stage/runtime' }],
    ['a set dir without a set env', { WALNUT_RUNTIME_DIR: setDir }],
  ])('drops %s', (_label, extra) => {
    expect(sessionRuntimeEnv({ HOME: os.homedir(), ...extra }).WALNUT_RUNTIME_DIR).toBeUndefined()
  })
})

describe('warmSessionRuntime', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-runtime-warm-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  const ID = '0.6.28-feedface'
  const FILE = '/stage/dist-bin/walnut-darwin-arm64'
  const info = { root: `/stage/runtime/${ID}`, daemonVersion: '1', modules: {}, execId: null } as never
  // The mount names a runtime dir of its own here, so the test never touches the real data home.
  const mount = () => ({ command: FILE, args: ['/$bunfs/root/walnut', 'mcp'], env: { WALNUT_RUNTIME_DIR: dir } })

  /** A spawn that does what the file does on start (unpack, marker last) and records the call. */
  function fakeSpawn(calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }>, unpack = true) {
    return ((cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
      calls.push({ cmd, args, env: opts.env })
      const child = new EventEmitter()
      setTimeout(() => {
        if (unpack) {
          const root = path.join(opts.env.WALNUT_RUNTIME_DIR!, ID)
          fs.mkdirSync(root, { recursive: true })
          fs.writeFileSync(path.join(root, RUNTIME_MARKER), `${ID}\n`)
        }
        child.emit('close', 0)
      }, 5)
      return child
    }) as never
  }

  it('runs the mount\'s own command with --version and a session-side env, and the tree is there after', async () => {
    const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = []
    const env = { LANG: 'C', WALNUT_RUNTIME_DIR: '/stage/runtime', OPEN_WALNUT_HOME: '/data' }
    const out = await warmSessionRuntime({ isolated: false, info, mount: mount(), execPath: FILE, env, spawnFn: fakeSpawn(calls) })
    expect(out).toMatchObject({ state: 'warmed', root: path.join(dir, ID), code: 0 })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args.slice(-2)).toEqual(['/$bunfs/root/walnut', '--version'])
    expect(calls[0]!.env.OPEN_WALNUT_HOME).toBeUndefined()
    expect(calls[0]!.env.WALNUT_RUNTIME_DIR).toBe(dir)
  })

  it('a set\'s server unpacks into the set\'s trees dir, never the default tree', async () => {
    const SET = '0123456789abcdef'
    const setDir = path.join(dir, 'home', '.open-walnut-host', 'walnuts', SET, 'daemon', 'runtime')
    const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = []
    const env = { HOME: path.join(dir, 'home'), WALNUT_SERVICE_SET: SET, WALNUT_RUNTIME_DIR: setDir }
    const bare = { command: FILE, args: ['/$bunfs/root/walnut', 'mcp'] }
    const out = await warmSessionRuntime({ isolated: false, info, mount: bare, execPath: FILE, env, spawnFn: fakeSpawn(calls) })
    expect(out).toMatchObject({ state: 'warmed', root: path.join(setDir, ID) })
    expect(calls[0]!.env.WALNUT_RUNTIME_DIR).toBe(setDir)
  })

  it('names the server\'s own tree to the child, which takes every file from it; none when that tree is not whole', async () => {
    const own = path.join(dir, 'stage', 'runtime', ID)
    fs.mkdirSync(own, { recursive: true })
    const ownInfo = { root: own, daemonVersion: '1', modules: {}, execId: null } as never
    const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = []
    // Not whole yet (no marker): nothing is named.
    await warmSessionRuntime({ isolated: false, info: ownInfo, mount: mount(), execPath: FILE, env: {}, spawnFn: fakeSpawn(calls, false) })
    expect(calls[0]!.env[RUNTIME_DONOR_ENV]).toBeUndefined()
    fs.writeFileSync(path.join(own, RUNTIME_MARKER), `${ID}\n`)
    const out = await warmSessionRuntime({ isolated: false, info: ownInfo, mount: mount(), execPath: FILE, env: {}, spawnFn: fakeSpawn(calls) })
    expect(out.state).toBe('warmed')
    expect(calls[1]!.env[RUNTIME_DONOR_ENV]).toBe(own)
  })

  it('starts nothing when the tree is already complete', async () => {
    fs.mkdirSync(path.join(dir, ID), { recursive: true })
    fs.writeFileSync(path.join(dir, ID, RUNTIME_MARKER), `${ID}\n`)
    const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = []
    const out = await warmSessionRuntime({ isolated: false, info, mount: mount(), execPath: FILE, env: {}, spawnFn: fakeSpawn(calls) })
    expect(out).toEqual({ state: 'ready', root: path.join(dir, ID) })
    expect(calls).toHaveLength(0)
  })

  it('reports a run that left no tree as failed', async () => {
    const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = []
    const out = await warmSessionRuntime({ isolated: false, info, mount: mount(), execPath: FILE, env: {}, spawnFn: fakeSpawn(calls, false) })
    expect(out.state).toBe('failed')
  })

  it('reports a child that never started as failed', async () => {
    const spawnFn = (() => {
      const child = new EventEmitter()
      setTimeout(() => child.emit('error', new Error('spawn ENOENT')), 5)
      return child
    }) as never
    const out = await warmSessionRuntime({ isolated: false, info, mount: mount(), execPath: FILE, env: {}, spawnFn })
    expect(out).toMatchObject({ state: 'failed', error: 'spawn ENOENT' })
  })

  it.each([
    ['an isolated server', { isolated: true, info, mount: mount(), execPath: FILE }],
    ['a run that is not the compiled file', { isolated: false, info: null, mount: mount(), execPath: FILE }],
    ['a mount that runs another program', { isolated: false, info, mount: { command: 'open-walnut', args: ['mcp'] }, execPath: FILE }],
  ])('skips %s', async (_label, deps) => {
    const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = []
    const out = await warmSessionRuntime({ ...deps, env: {}, spawnFn: fakeSpawn(calls) })
    expect(out.state).toBe('skipped')
    expect(calls).toHaveLength(0)
  })
})
