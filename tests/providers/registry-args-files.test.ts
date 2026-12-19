/**
 * The session registry writes only what changed in size: each live CLI's inline args ride an args
 * file of their own, written once per session (src/providers/registry-writer-core.ts packArgs,
 * cli-argv-files-core.ts registryPack), and the entry keeps the argv the CLI runs.
 *
 * Why (2026-12-19): the registry held every live CLI's inline command line (its settings with the
 * hook scripts, its prompt: about 300 KB a session, 4.6 MB for 14 sessions on the maintainer's
 * Mac) and was written whole with an fsync at every start, stop and mark: 1.4 to 2.3 GB a day.
 *
 * Both directions with made-up sessions: an older process manager reads the new file (its `args`
 * is what the CLI runs, so an identity check and a re-spawn work as they did), the new one reads
 * an old file (inline args, as before), and a host that updates in place keeps every session and
 * gets the inline args back after it moved them to args files.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRegistryWriter, registryArgsDir, type RegistrySessionLike } from '../../src/providers/registry-writer-core.js'
import { createCliArgvFiles } from '../../src/providers/cli-argv-files-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'
import { buildDeps, createDaemonCore } from '../helpers/daemon-core-fixtures.js'

let dir: string
let file: string
let argv: ReturnType<typeof createCliArgvFiles>
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-args-'))
  file = path.join(dir, 'sessions.json')
  argv = createCliArgvFiles({ fs, path, crypto, dir: path.join(dir, 'streams', 'argv') })
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** A made-up session's inline args of real size: settings with long hook scripts, a long prompt. */
function inlineArgs(sid: string): string[] {
  const hook = (n: number) => ({ type: 'command', command: `echo hook-${sid}-${n} ${'x'.repeat(40_000)}` })
  const settings = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [hook(1), hook(2), hook(3)] }], Stop: [{ hooks: [hook(4)] }] } })
  return ['claude', '-p', '--output-format', 'stream-json', '--settings', settings, '--mcp-config', JSON.stringify({ mcpServers: { walnut: { command: 'walnut', args: ['mcp'] } } }),
    '--append-system-prompt', `You work on task ${sid}. ${'p'.repeat(120_000)}`, '--session-id', sid]
}

/** A live session as its spawn left it: its content files written (toFiles), its inline args recorded. */
function spawn(pid: number): RegistrySessionLike & { stderrAtLastResult?: number } {
  const sid = `0000000${pid}-aaaa-4bbb-8ccc-${String(pid).padStart(12, '0')}`
  const args = inlineArgs(sid)
  argv.toFiles(args)
  return { state: 'running', pid, startTime: String(pid), jsonlPath: `/streams/${sid}.jsonl`, pipePath: `/streams/${sid}.pipe`, cwd: '/work', args }
}

function writer(sessions: Map<string, RegistrySessionLike>) {
  const bytes = new Map<string, number[]>()
  const w = createRegistryWriter({
    fs, dirname: path.dirname, file, sessions, now: () => Date.now(), strict: () => false, log: () => {},
    armDeadline: armFilePoolDeadline,
    packArgs: (args) => argv.registryPack(args),
    noteWrite: (f, n) => { const k = path.basename(path.dirname(f)) === 'sessions-args' ? 'args' : 'registry'; bytes.set(k, [...(bytes.get(k) ?? []), n]) },
  })
  return { w, bytes }
}

const argsFiles = () => { try { return fs.readdirSync(registryArgsDir(dir)).filter((n) => n.endsWith('.json')) } catch { return [] } }

describe('registry args files', () => {
  it('N changes of one session write bytes bounded by the small entries, never the inline args again', async () => {
    const sessions = new Map<string, RegistrySessionLike & { stderrAtLastResult?: number }>()
    for (let i = 0; i < 14; i++) sessions.set(`s${i}`, spawn(100 + i))
    const { w, bytes } = writer(sessions)
    // The first write carries the args inline (no args file is on disk yet), and writes the files beside it.
    await w.durable()
    const inlineSize = fs.statSync(file).size
    expect(inlineSize).toBeGreaterThan(14 * 280_000)
    await vi.waitFor(() => expect(argsFiles()).toHaveLength(14))
    await w.durable()
    const packedSize = fs.statSync(file).size
    expect(packedSize).toBeLessThan(14 * 4096)
    const argsWritten = bytes.get('args')!.length
    expect(argsWritten).toBe(14)
    const before = bytes.get('registry')!.length
    const N = 50
    for (let n = 1; n <= N; n++) {
      sessions.get('s3')!.stderrAtLastResult = n
      w.request()
      await w.durable()
    }
    const writes = bytes.get('registry')!.slice(before)
    // The guard: each write is the small entries (bounded by 4 KB a session), and no args file again.
    expect(writes.length).toBeGreaterThan(0)
    for (const n of writes) expect(n).toBeLessThanOrEqual(14 * 4096)
    expect(writes.reduce((a, b) => a + b, 0)).toBeLessThan(N * 14 * 4096)
    expect(bytes.get('args')!.length).toBe(argsWritten)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).sessions.s3.stderrAtLastResult).toBe(N)
  })

  it('an older process manager reads the new file: each entry\'s args is the argv its CLI runs, ready to re-run', async () => {
    const sessions = new Map<string, RegistrySessionLike>([['a', spawn(201)], ['b', spawn(202)]])
    const { w } = writer(sessions)
    await w.durable()
    await vi.waitFor(() => expect(argsFiles()).toHaveLength(2))
    await w.durable()
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    // What an older reader asks of it: version 1, a sessions object, every field it knew.
    expect(data.version).toBe(1)
    for (const [sid, s] of sessions) {
      const entry = data.sessions[sid]
      expect(entry).toMatchObject({ pid: s.pid, startTime: s.startTime, jsonlPath: s.jsonlPath, pipePath: s.pipePath, cwd: '/work' })
      expect(entry.args.every((a: unknown) => typeof a === 'string')).toBe(true)
      // Its identity check compares the live process's argv with spawnedForms(args): the CLI's own argv.
      const ran = argv.spawnedForms(s.args!).forms[0]
      expect(argv.spawnedForms(entry.args).forms[0]).toEqual(ran)
      // Its re-spawn runs toFiles(args): the same argv, and every file it names is there.
      expect(argv.toFiles(entry.args).slice(1)).toEqual(ran)
      for (const name of argv.spawnedForms(s.args!).files) expect(fs.existsSync(path.join(dir, 'streams', 'argv', name))).toBe(true)
      expect(entry.args.join(' ').length).toBeLessThan(2048)
    }
  })

  it('a host that updates in place: an old registry is read as it was, its sessions kept, and their inline args come back after the move', async () => {
    const ctx = await buildDeps()
    try {
      // The old process manager's file: inline args, no args file.
      const old = new Map<string, RegistrySessionLike>([['a', spawn(301)], ['b', spawn(302)], ['c', spawn(303)]])
      const oldText = JSON.stringify({ version: 1, sessions: Object.fromEntries([...old].map(([sid, s]) => [sid, { ...s, state: undefined, spawnedAt: '2026-12-19T00:00:00.000Z', parented: false }])) })
      fs.writeFileSync(ctx.registryFile, oldText)
      const regDir = path.dirname(ctx.registryFile)
      const core = createDaemonCore({ ...ctx.deps, packRegistryArgs: (args: string[]) => argv.registryPack(args) })
      const read = core.readRegistry()
      expect(Object.keys(read).sort()).toEqual(['a', 'b', 'c'])
      for (const [sid, s] of old) expect(read[sid].args).toEqual(s.args)
      // It goes on with those sessions (adopted), and its writes move the inline args to args files.
      const { w } = (() => {
        const sessions = new Map<string, RegistrySessionLike>([...old])
        return { w: createRegistryWriter({ fs, dirname: path.dirname, file: ctx.registryFile, sessions, now: () => Date.now(), strict: () => false, log: () => {}, armDeadline: armFilePoolDeadline, packArgs: (args) => argv.registryPack(args) }) }
      })()
      await w.durable()
      await vi.waitFor(() => expect(fs.readdirSync(registryArgsDir(regDir)).filter((n) => n.endsWith('.json'))).toHaveLength(3))
      await w.durable()
      const written = JSON.parse(fs.readFileSync(ctx.registryFile, 'utf8'))
      for (const sid of ['a', 'b', 'c']) expect(typeof written.sessions[sid].argsFile).toBe('string')
      // The next start of the new process manager (a restart) gets every session with its inline args.
      const again = createDaemonCore({ ...ctx.deps, packRegistryArgs: (args: string[]) => argv.registryPack(args) }).readRegistry()
      expect(Object.keys(again).sort()).toEqual(['a', 'b', 'c'])
      for (const [sid, s] of old) {
        expect(again[sid].args).toEqual(s.args)
        expect(again[sid]).not.toHaveProperty('argsFile')
      }
      // A rollback's older writer puts back what it read (the argv its CLI runs) with no args file:
      // the new one reads that too, and keeps the session.
      const rolled = { version: 1, sessions: Object.fromEntries(Object.entries(written.sessions).map(([sid, e]) => { const { argsFile: _drop, ...rest } = e as Record<string, unknown>; return [sid, rest] })) }
      fs.writeFileSync(ctx.registryFile, JSON.stringify(rolled))
      const afterRollback = createDaemonCore(ctx.deps).readRegistry()
      expect(Object.keys(afterRollback).sort()).toEqual(['a', 'b', 'c'])
      expect(afterRollback.a.args).toEqual(written.sessions.a.args)
    } finally {
      await ctx.cleanup()
    }
  })

  it('an args file that is gone or not args never loses the session: it keeps the argv its CLI runs', async () => {
    const ctx = await buildDeps()
    try {
      const regDir = path.dirname(ctx.registryFile)
      fs.mkdirSync(registryArgsDir(regDir), { recursive: true })
      fs.writeFileSync(path.join(registryArgsDir(regDir), `${'b'.repeat(32)}.json`), '{"v":1,"args":[1,2]}')
      const runs = ['claude', '-p', '--settings', '/argv/x.json']
      fs.writeFileSync(ctx.registryFile, JSON.stringify({ version: 1, sessions: {
        gone: { pid: 1, startTime: '1', args: runs, argsFile: `${'a'.repeat(32)}.json` },
        bad: { pid: 2, startTime: '2', args: runs, argsFile: `${'b'.repeat(32)}.json` },
        odd: { pid: 3, startTime: '3', args: runs, argsFile: '../../etc/passwd' },
      } }))
      const read = createDaemonCore(ctx.deps).readRegistry()
      expect(Object.keys(read).sort()).toEqual(['bad', 'gone', 'odd'])
      for (const sid of ['bad', 'gone', 'odd']) expect(read[sid].args).toEqual(runs)
      expect(ctx.deps.logger).toHaveBeenCalledWith('warn', expect.stringContaining('args file'), expect.objectContaining({ sid: 'gone' }))
    } finally {
      await ctx.cleanup()
    }
  })

  it('a session whose content files are not on disk (its spawn ran it inline) stays inline', async () => {
    const s = spawn(401)
    for (const name of argv.spawnedForms(s.args!).files) fs.rmSync(path.join(dir, 'streams', 'argv', name))
    expect(argv.registryPack(s.args!)).toBeNull()
    const { w } = writer(new Map([['a', s]]))
    await w.durable()
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).sessions.a.args).toEqual(s.args)
    expect(argsFiles()).toEqual([])
  })
})
