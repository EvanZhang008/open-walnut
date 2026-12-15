/**
 * The server's event loop stays free while a transcript restore takes its session's lock and while
 * a host_exec run starts, however slow the disk answers.
 *
 * 2026-12-14, a stall flight record of the production server: its loop thread was late by
 * 1,466 ms, off CPU, and 98% of the hold's profile samples were inside synchronous file calls
 * (openSync 30%, writeFileSync 14%, appendFileSync 14%), under tryLock < lockWait <
 * restoreSessionNow, and under a host_exec run's start (writeMarker < ensureTaskDir, audit,
 * openRunLog). A synchronous call holds the loop for as long as the disk takes to answer it.
 *
 * Here the file calls those paths make (the archive's lock file, the task directory's marker, the
 * host_exec audit and run log) are made slow, for this file's module graph only (vi.mock of
 * node:fs and node:fs/promises; node:fs itself is never patched): a synchronous one blocks for
 * 400 ms, an asynchronous one answers 400 ms later. A 10 ms timer ticks on the loop meanwhile, and
 * every slow call must have seen it tick while the call was out: a synchronous call never can (the
 * loop runs nothing until it returns), so this holds no number of milliseconds and no load can
 * pass or fail it by itself. Red before the change (a synchronous call), green after.
 *
 * MACHINE SAFETY: every path is a temp dir; the one command is `echo`.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const slow = vi.hoisted(() => ({
  on: false,
  ms: 400,
  /** Ticks of the loop's timer so far. */
  ticks: 0,
  /** Each slow call, the file it named, and how many times the loop's timer ticked while it was out. */
  calls: [] as Array<{ call: string; file: string; ticks: number }>,
  /**
   * The files whose calls the stall records named: the archive lock, the task marker, the audit, a
   * run log (2026-12-14); the browser extension's folder and the build it ships, the fd table
   * (2026-12-15); the static dir's walk that finds the shipped builds (static-dir.ts).
   */
  path: (p: unknown): boolean => typeof p === 'string' && /\.walnut-archive\.lock$|\.walnut-task\.json|host-exec-audit\.jsonl$|[\\/]host-exec[\\/][^\\/]+\.log$|[\\/]ext-root[\\/]|[\\/]ext-dl-[^\\/]+[\\/]walnut-extension\.json$|^\/proc\/self\/fd$|^\/dev\/fd$|[\\/]static[\\/]index\.html$/.test(p),
}))

/** The same functions, the ones on a slow path made slow: sync ones block, async ones answer later. */
function slowFs<T extends Record<string, unknown>>(real: T, kind: 'fs' | 'promises'): T {
  const out: Record<string, unknown> = { ...real }
  const busy = (ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { /* the disk takes this long */ } }
  for (const [k, f] of Object.entries(real)) {
    if (typeof f !== 'function' || /^[A-Z]/.test(k)) continue
    const fn = f as (...a: unknown[]) => unknown
    if (kind === 'fs' && k.endsWith('Sync')) {
      out[k] = (...a: unknown[]) => {
        if (!(slow.on && slow.path(a[0]))) return fn.apply(real, a)
        const at = slow.ticks
        busy(slow.ms)
        try { return fn.apply(real, a) } finally { slow.calls.push({ call: k, file: String(a[0]), ticks: slow.ticks - at }) }
      }
    } else if (kind === 'fs' && /^(open|readFile|writeFile|appendFile|stat|lstat|unlink|utimes|rename|mkdir|access)$/.test(k)) {
      // Node's callback form: the call goes out 400 ms later.
      out[k] = (...a: unknown[]) => {
        if (!(slow.on && slow.path(a[0]))) return fn.apply(real, a)
        const at = slow.ticks
        setTimeout(() => { slow.calls.push({ call: k, file: String(a[0]), ticks: slow.ticks - at }); fn.apply(real, a) }, slow.ms)
      }
    } else if (kind === 'promises') {
      out[k] = async (...a: unknown[]) => {
        if (slow.on && slow.path(a[0])) {
          const at = slow.ticks
          await new Promise((r) => setTimeout(r, slow.ms))
          slow.calls.push({ call: `promises.${k}`, file: String(a[0]), ticks: slow.ticks - at })
        }
        return fn.apply(real, a)
      }
    }
  }
  return out as T
}

vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  const promises = slowFs(real.promises as unknown as Record<string, unknown>, 'promises')
  const wrapped = { ...slowFs(real as unknown as Record<string, unknown>, 'fs'), promises }
  return { ...wrapped, default: wrapped }
})
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  const wrapped = slowFs(real, 'promises')
  return { ...wrapped, default: wrapped }
})

const { archiveTranscripts, restoreSession, MANIFEST_SUFFIX } = await import('../../src/providers/transcript-archive.js')
const { createHostExec } = await import('../../src/providers/host-exec-core.js')
const { guardedPath } = await import('../setup/exec-guard.js')
const ext = await import('../../src/core/browser-control/extension-install.js')
const { getFdCount } = await import('../../src/core/observability/process-health.js')
const { manifestFor, writeZip } = await import('../../scripts/build-extension.mjs')

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-sync-fs-loop-free-')))
const cores: Array<ReturnType<typeof createHostExec>> = []
afterAll(() => {
  slow.on = false
  for (const c of cores) c.close()
  if (root.includes('walnut-sync-fs-loop-free-')) fs.rmSync(root, { recursive: true, force: true })
})

/** The slow calls `work` made with the slow disk on, each with the loop's ticks while it was out. */
async function slowCallsOf(work: () => Promise<unknown>): Promise<{ calls: Array<{ call: string; file: string; ticks: number }>; held: string[] }> {
  slow.calls = []
  slow.ticks = 0
  const tick = setInterval(() => { slow.ticks++ }, 10)
  slow.on = true
  try { await work() } finally {
    slow.on = false
    clearInterval(tick)
  }
  const calls = [...slow.calls]
  return { calls, held: calls.filter((c) => c.ticks === 0).map((c) => c.call) }
}

/** Which of the stall record's files each slow call was on. */
function kindsOf(calls: Array<{ file: string }>): string[] {
  const kind = (f: string) => /\.walnut-archive\.lock$/.test(f) ? 'lock' : /\.walnut-task\.json/.test(f) ? 'marker' : /host-exec-audit\.jsonl$/.test(f) ? 'audit' : /[\\/]host-exec[\\/][^\\/]+\.log$/.test(f) ? 'run log'
    : /[\\/]ext-root[\\/]/.test(f) ? 'extension folder' : /walnut-extension\.json$/.test(f) ? 'shipped build' : /^\/(proc\/self|dev)\/fd$/.test(f) ? 'fd table' : /[\\/]static[\\/]index\.html$/.test(f) ? 'static dir' : 'other'
  return [...new Set(calls.map((c) => kind(c.file)))].sort()
}

describe('the event loop while the disk is slow', () => {
  it('stays free while a restore takes, holds and releases its session lock', async () => {
    const projects = path.join(root, 'projects')
    const proj = path.join(projects, '-Users-someone-repo')
    fs.mkdirSync(proj, { recursive: true })
    const body = Array.from({ length: 200 }, (_, i) => JSON.stringify({ type: 'assistant', uuid: `u-${i}`, text: 'x'.repeat(100) }) + '\n').join('')
    const old = Date.now() - 100 * 86_400_000
    fs.writeFileSync(path.join(proj, 's-slow.jsonl'), body)
    fs.utimesSync(path.join(proj, 's-slow.jsonl'), old / 1000, old / 1000)
    const r = await archiveTranscripts([projects], { olderThanMs: 60 * 86_400_000, now: Date.now() + 100 * 86_400_000 })
    expect(r.sessions).toBe(1)
    expect(fs.existsSync(path.join(proj, 's-slow' + MANIFEST_SUFFIX))).toBe(true)

    const { calls, held } = await slowCallsOf(() => restoreSession(proj, 's-slow', { why: 'a test' }))
    // The slow disk was in the way: the lock was taken and released through it.
    expect(kindsOf(calls)).toContain('lock')
    expect(fs.readFileSync(path.join(proj, 's-slow.jsonl'), 'utf8')).toBe(body)
    expect(fs.existsSync(path.join(proj, '.s-slow.walnut-archive.lock'))).toBe(false)
    expect(held, `calls that held the loop during a restore (of ${calls.map((c) => c.call).join(', ')})`).toEqual([])
  })

  it('stays free while a host_exec run starts: its task directory marker, audit line and run log', async () => {
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    const c = createHostExec({
      spawn, killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
      shell: '/bin/sh', home, taskDirRoot: path.join(root, 'tasks'), stateDir: path.join(root, 'state'),
      env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home }, promptProbe: null,
    })
    cores.push(c)
    let reply: { output: string; exitCode: number | null } | null = null
    const { calls, held } = await slowCallsOf(async () => { reply = await c.run({ jobId: 'hx-loop-free-1', taskId: 'loop-free-task', command: 'echo started', cwd: home }) })
    expect(reply).toMatchObject({ output: 'started\n', exitCode: 0 })
    // The marker, the audit and the run log each went through the slow disk.
    expect(kindsOf(calls)).toEqual(expect.arrayContaining(['marker', 'audit', 'run log']))
    expect(held, `calls that held the loop during a run's start (of ${calls.map((c) => c.call).join(', ')})`).toEqual([])
  })

  it('stays free while the extension\'s update check brings its folder up to this build', async () => {
    const shipped = (build: string): string => {
      const dl = path.join(root, `ext-dl-${build}`)
      fs.mkdirSync(dl, { recursive: true })
      for (const b of ['chrome', 'firefox']) {
        const src = path.join(root, `ext-src-${b}-${build}`)
        fs.mkdirSync(src, { recursive: true })
        fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify(manifestFor(b, build)))
        fs.writeFileSync(path.join(src, 'background.js'), `// ${b} ${build}\n`)
        writeZip(src, path.join(dl, `walnut-extension-${b}.zip`))
      }
      fs.writeFileSync(path.join(dl, 'walnut-extension.json'), JSON.stringify({ version: '0.6.25', build }))
      return dl
    }
    const extRoot = path.join(root, 'ext-root')
    await ext.installExtension('chrome', extRoot, shipped('aaaaaa111111'), 'http://localhost:3456')
    const next = shipped('bbbbbb222222')
    let done: string[] = []
    const { calls, held } = await slowCallsOf(async () => { done = await ext.refreshInstalled(extRoot, next, 'http://localhost:3456') })
    expect(done).toEqual(['chrome'])
    expect(await ext.installedBuild('chrome', extRoot)).toBe('bbbbbb222222')
    // The build it ships, the folder's manifest, marker and id each went through the slow disk.
    expect(kindsOf(calls)).toEqual(expect.arrayContaining(['shipped build', 'extension folder']))
    expect(held, `calls that held the loop during the update check (of ${calls.map((c) => c.call).join(', ')})`).toEqual([])
  })

  // The panel route asks with the defaults (browser-v1.ts): the shipped builds' folder is found by
  // walking up for the static dir with sync stats (static-dir.ts), once per process, not per ask.
  it('stays free while the panel\'s update check asks with its defaults', async () => {
    const saved = process.env.WALNUT_EXTENSION_INSTALL_DIR
    process.env.WALNUT_EXTENSION_INSTALL_DIR = path.join(root, 'ext-default-root')
    try {
      // The first ask of this process walks the static dir.
      await ext.bundledExtension()
      const { calls, held } = await slowCallsOf(async () => { await ext.bundledExtension(); await ext.refreshInstalled() })
      expect(held, `calls that held the loop during the panel's update check (of ${calls.map((c) => `${c.call} ${c.file}`).join(', ')})`).toEqual([])
    } finally {
      if (saved === undefined) delete process.env.WALNUT_EXTENSION_INSTALL_DIR
      else process.env.WALNUT_EXTENSION_INSTALL_DIR = saved
    }
  })

  it('stays free while the health tick counts the process\'s open files', async () => {
    let n: number | null = null
    const { calls, held } = await slowCallsOf(async () => { n = await getFdCount() })
    expect(n).toBeGreaterThan(2)
    // The host_exec run above may still write its exit audit line in this window (seen under
    // load): that call is checked by `held` like any other, so only the fd table must be present.
    expect(kindsOf(calls)).toContain('fd table')
    expect(held, `calls that held the loop during the fd count (of ${calls.map((c) => c.call).join(', ')})`).toEqual([])
  })
})
