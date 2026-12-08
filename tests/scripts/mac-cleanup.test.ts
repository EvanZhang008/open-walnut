/**
 * The Mac cleanup's rules (scripts/leader-switch/real/mac/cleanup.ts) with real processes on this machine (the Linux provider
 * reads /proc: the same rules as real/cleanup.sh and, on a Mac, the ps and lsof provider): only a process of this account
 * whose cwd or program is under the root, started after the root was made, with no terminal, and still the same process at the
 * moment of the signal, is signalled; nothing by name; the root goes only when nothing of the run is left.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { cleanupRoot } from '../../scripts/leader-switch/real/mac/cleanup.js'
import { linuxProvider, startKeyOf } from '../../scripts/leader-switch/mac-proc.js'

const kids: ChildProcess[] = []
const dirs: string[] = []
afterEach(() => { for (const k of kids.splice(0)) try { k.kill('SIGKILL') } catch { /* gone */ }; for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function makeRoot(started = 1): string {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-')))
  dirs.push(base)
  const root = path.join(base, 'wrb-test')
  fs.mkdirSync(path.join(root, 'run'), { recursive: true })
  fs.mkdirSync(path.join(root, 'code'))
  fs.writeFileSync(path.join(root, 'run/started'), String(started))
  fs.writeFileSync(path.join(root, 'run/id'), 'test\n')
  fs.writeFileSync(path.join(root, 'run/pids.jsonl'), '')
  return root
}
// A process that says `up` once it is set up (its signal handlers are in): the test waits on that, not on a clock.
const sleeper = (cwd: string, script = 'process.stdout.write("up\\n");setTimeout(()=>{},60000)'): ChildProcess => { const c = spawn(process.execPath, ['-e', script], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }); kids.push(c); return c }
const up = (...cs: ChildProcess[]) => Promise.all(cs.map((c) => new Promise<void>((res) => c.stdout!.once('data', () => res()))))
const gone = (pid: number) => { try { process.kill(pid, 0); return false } catch { return true } }
const quick = { graceMs: 3000, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 100))) }

describe('cleanupRoot', () => {
  it('ends a process under the root by pid, leaves one outside it alone, and removes the root', async () => {
    const root = makeRoot()
    const inside = sleeper(path.join(root, 'code'))
    const outside = sleeper(os.tmpdir())
    await up(inside, outside)
    const r = await cleanupRoot(root, quick)
    expect(r.code).toBe(0)
    expect(r.lines.some((l) => l.startsWith(`TERM pid ${inside.pid} `))).toBe(true)
    expect(r.lines.some((l) => l.includes(`pid ${outside.pid}`))).toBe(false)
    expect(r.lines.at(-1)).toMatch(/removed$/)
    expect(fs.existsSync(root)).toBe(false)
    await vi.waitFor(() => expect(gone(inside.pid!)).toBe(true))
    expect(gone(outside.pid!)).toBe(false)
  })

  it('sends SIGKILL to one that ignores SIGTERM, only after checking it is still the same process', async () => {
    const root = makeRoot()
    const stubborn = sleeper(path.join(root, 'code'), "process.on('SIGTERM',()=>{});process.stdout.write('up\\n');setTimeout(()=>{},60000)")
    await up(stubborn)
    const r = await cleanupRoot(root, { graceMs: 1000, sleep: (ms) => new Promise<void>((res) => setTimeout(res, Math.min(ms, 300))) })
    expect(r.lines.some((l) => l.startsWith('KILL '))).toBe(true)
    expect(r.code).toBe(0)
    expect(gone(stubborn.pid!)).toBe(true)
  })

  it('leaves a process under the root that started before the root was made, names it, and keeps the root (exit 3)', async () => {
    const root = makeRoot(2 ** 52)
    const old = sleeper(path.join(root, 'code'))
    await up(old)
    const r = await cleanupRoot(root, quick)
    expect(r.code).toBe(3)
    expect(r.lines.some((l) => l.startsWith('LEFT ALONE (under') && l.includes(`pid ${old.pid}`))).toBe(true)
    expect(r.lines.some((l) => l.startsWith('TERM'))).toBe(false)
    expect(fs.existsSync(root)).toBe(true)
    expect(gone(old.pid!)).toBe(false)
  })

  it('names a recorded pid that still runs outside the root, signals nothing of it, and keeps the root', async () => {
    const root = makeRoot()
    const away = sleeper(os.tmpdir())
    await up(away)
    fs.writeFileSync(path.join(root, 'run/pids.jsonl'), `${JSON.stringify({ pid: away.pid, tick: startKeyOf(away.pid!, linuxProvider()), what: 'daemon' })}\n`)
    const r = await cleanupRoot(root, quick)
    expect(r.code).toBe(3)
    expect(r.lines.some((l) => l.startsWith('LEFT ALONE (recorded and still running'))).toBe(true)
    expect(gone(away.pid!)).toBe(false)
  })

  it('a recorded pid that is now another process (its tick differs) is left alone and does not keep the root', async () => {
    const root = makeRoot()
    const other = sleeper(os.tmpdir())
    await up(other)
    fs.writeFileSync(path.join(root, 'run/pids.jsonl'), `${JSON.stringify({ pid: other.pid, tick: 7 })}\n`)
    const r = await cleanupRoot(root, quick)
    expect(r.lines.some((l) => l.startsWith("LEFT ALONE (a recorded pid now another process's)"))).toBe(true)
    expect(r.code).toBe(0)
    expect(gone(other.pid!)).toBe(false)
  })

  it('red: reads the process list once for all the records, not once a record (review r2: the agent records a descendant every 2 s, so a run has hundreds)', async () => {
    const counted = () => { const p = linuxProvider(); const c = { n: 0 }; return { c, provider: { ...p, list: () => { c.n++; return p.list() } } } }
    const records = (n: number) => Array.from({ length: n }, (_, i) => `${JSON.stringify({ pid: 4_000_000 + i, tick: 5, what: 'descendant' })}\n`).join('')
    const few = makeRoot()
    fs.writeFileSync(path.join(few, 'run/pids.jsonl'), records(1))
    const a = counted()
    expect((await cleanupRoot(few, { ...quick, provider: a.provider })).code).toBe(0)
    const many = makeRoot()
    fs.writeFileSync(path.join(many, 'run/pids.jsonl'), records(40))
    const b = counted()
    const r = await cleanupRoot(many, { ...quick, provider: b.provider })
    expect(r.code).toBe(0)
    expect(b.c.n).toBe(a.c.n)
  })

  it('never signals a pid named in spare (the operator\'s own shell or the ssh master it keeps for the last step)', async () => {
    const root = makeRoot()
    const spared = sleeper(path.join(root, 'code'))
    await up(spared)
    const r = await cleanupRoot(root, { ...quick, spare: [spared.pid!], keepRoot: true })
    expect(r.lines.some((l) => l.includes(`pid ${spared.pid}`) && l.startsWith('TERM'))).toBe(false)
    expect(gone(spared.pid!)).toBe(false)
  })

  it('red: removes the self test\'s write decoy beside the root (<root>-decoy-w) when prepare left it', async () => {
    const root = makeRoot()
    fs.mkdirSync(`${root}-decoy-w`)
    fs.writeFileSync(`${root}-decoy-w/control`, 'x')
    const r = await cleanupRoot(root, quick)
    expect(r.code).toBe(0)
    expect(fs.existsSync(`${root}-decoy-w`)).toBe(false)
    expect(r.lines.at(-1)).toBe(`cleanup: ${root}-decoy-w removed (the self test's write decoy)`)
  })
  it('red: a preference decoy whose clear throws keeps every line of the cleanup, says so, and exits non-zero', async () => {
    const root = makeRoot()
    const r = await cleanupRoot(root, { ...quick, prefDecoy: { refused: () => null, exists: () => true, clear: async () => { throw new Error('CFPreferences: no such symbol') } } })
    expect(r.lines).toContain('cleanup: no process of the rehearsal left')
    expect(r.lines).toContain(`cleanup: ${root} removed`)
    expect(r.lines.at(-1)).toBe(`cleanup: preference decoy not cleared: CFPreferences: no such symbol`)
    expect(r.code).toBe(4)
    const ok = await cleanupRoot(makeRoot(), { ...quick, prefDecoy: { refused: () => null, exists: () => true, clear: async () => ({ synced: true }) } })
    expect(ok.code).toBe(0)
    expect(ok.lines.at(-1)).toMatch(/^cleanup: the preference decoy .*-decoy-p cleared \(the self test's\)$/)
  })
  it('keeps the root with --keep-root', async () => {
    const root = makeRoot()
    const r = await cleanupRoot(root, { ...quick, keepRoot: true })
    expect(r.code).toBe(0)
    expect(fs.existsSync(root)).toBe(true)
  })

  it.each([
    ['a root that is too shallow', '/tmp'],
    ['a root with a .. part', '/tmp/a/../b'],
    ['a relative root', 'wrb-x'],
  ])('refuses %s without touching anything (exit 2)', async (_n, root) => {
    expect((await cleanupRoot(root, quick)).code).toBe(2)
  })

  it('refuses a folder this rehearsal did not make (no run/started)', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-')))
    dirs.push(base)
    fs.mkdirSync(path.join(base, 'x/y'), { recursive: true })
    const r = await cleanupRoot(path.join(base, 'x/y'), quick)
    expect(r.code).toBe(2)
    expect(fs.existsSync(path.join(base, 'x/y'))).toBe(true)
  })
})
