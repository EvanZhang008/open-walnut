/**
 * E2E: a deploy's restart by handover through the real service launcher (service-launcher-script.ts,
 * rendered as `walnut __service-launcher-script` renders it for the Mac's own server) and real `walnut web`
 * processes, with the in-process process manager (in_process_daemon, on by default) and sessions run by
 * a mocked Claude CLI (`claude` on the launcher's PATH is tests/providers/mock-claude.mjs).
 *
 * The launcher runs version 1; the test asks it to switch to version 2 the way a deploy does (its
 * request file, mode=handover). While it switches, a prober asks every 50 ms, a writer creates a task
 * every 200 ms with its op id, and a page socket reconnects as the web client does.
 *
 * One owner of the home throughout, sampled every 10 ms: the instance lock names one server at a time;
 * the new server takes it only once the old one has ended (or holds no file of the home open, Linux's
 * /proc); and the two never hold a store of the home (its SQLite files) open at the same moment.
 * Pass also: nothing refused, every answer right by the web client's rule, the page's socket closed
 * once (4003) and came back, every task kept once, the session the old server ran (started the moment
 * its ready mark said handover=1) is there, one started on the new server runs, and the launcher
 * committed version 2 with no crash.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { renderLauncherScript } from '../../src/providers/service-launcher-script.js'
import { answered, clientRequest, freePort, loop, pageSocket, request, waitUntil } from '../helpers/handover-servers.js'
import { bunPath } from '../helpers/real-walnut.js'
import { guardedPath } from '../setup/exec-guard.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const MOCK_CLI = path.join(REPO, 'tests/providers/mock-claude.mjs')

const roots: string[] = []
const launchers: ChildProcess[] = []
// Every server pid the launcher's ready mark or the lock named: the only processes the cleanup ends besides the launcher it started.
// Each with what it was when first seen (its start time and command), so a pid reused since is never signalled.
const serverPids = new Map<number, string>()
const identity = (pid: number): string => spawnSync('ps', ['-o', 'lstart=', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
const noteServer = (pid: number) => { if (pid > 1 && !serverPids.has(pid)) { const id = identity(pid); if (id) serverPids.set(pid, id) } }
afterAll(async () => {
  // The launcher it started stops its server, then itself (its own process group).
  for (const l of launchers) {
    if (l.pid) { try { process.kill(-l.pid, 'SIGTERM') } catch { /* gone */ } }
  }
  const until = Date.now() + 15_000
  while ([...serverPids.keys()].some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
  for (const [pid, was] of serverPids) {
    // Still the process this test saw, not another one that got its pid since.
    if (alive(pid) && identity(pid) === was) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  }
  for (const l of launchers) {
    if (l.pid) { try { process.kill(-l.pid, 'SIGKILL') } catch { /* gone */ } }
  }
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

const read = (f: string): string => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
const kv = (f: string): Record<string, string> => Object.fromEntries(read(f).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const alive = (pid: number): boolean => {
  if (!(pid > 1)) return false
  const st = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
  return st !== '' && !st.startsWith('Z')
}

/** The files under `roots` a process holds open (Linux /proc), or null where there is no /proc. */
function openFilesUnder(pid: number, under: string[]): string[] | null {
  const dir = `/proc/${pid}/fd`
  if (!fs.existsSync('/proc/self/fd')) return null
  const out: string[] = []
  let fds: string[] = []
  try { fds = fs.readdirSync(dir) } catch { return [] }
  for (const fd of fds) {
    let target = ''
    try { target = fs.readlinkSync(path.join(dir, fd)) } catch { continue }
    if (under.some((u) => target.startsWith(u))) out.push(target)
  }
  return out
}
const isStore = (f: string) => /\.(sqlite|db)(-wal|-shm)?$/.test(f)

function world(port: number) {
  const root = fs.mkdtempSync(path.join('/tmp', 'hol-'))
  roots.push(root)
  const home = path.join(root, 'h')
  const walnutHome = path.join(home, '.open-walnut')
  const state = path.join(root, 's')
  const bin = path.join(root, 'bin')
  const work = path.join(root, 'work')
  for (const d of [walnutHome, state, bin, work, path.join(root, 'dd'), path.join(root, 'ds')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(walnutHome, 'config.yaml'), 'experimental:\n  restart_handover: true\n')
  const bun = bunPath()
  // `claude` on its PATH is the mocked CLI, answering --version like a current release: no real one is ever started.
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = "--version" ] && { echo "9.9.9 (Claude Code)"; exit 0; }\nexec ${JSON.stringify(bun)} ${JSON.stringify(MOCK_CLI)} "$@"\n`, { mode: 0o700 })
  const bunDir = path.dirname(spawnSync('sh', ['-c', `command -v ${JSON.stringify(bun)}`], { encoding: 'utf8' }).stdout.trim() || bun)
  const PATH = guardedPath([bin, bunDir], '/usr/local/bin:/usr/bin:/bin')
  // The daemon asks `$SHELL -lc` for the user's PATH; a login shell may add a real `claude`. This one answers PATH above.
  const shell = path.join(bin, 'login-sh')
  fs.writeFileSync(shell, `#!/bin/sh\nPATH=${JSON.stringify(PATH)}; export PATH\nif [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$@"; fi\nexec /bin/sh "$@"\n`, { mode: 0o700 })
  // A version's run script, as a deploy writes one (scripts/lib/devprod-launcher.sh svc_write_run): the server's env, then the server.
  const version = (name: string) => {
    const run = path.join(root, `${name}.run`)
    fs.writeFileSync(run, [
      '#!/bin/sh',
      `export OPEN_WALNUT_HOME=${JSON.stringify(walnutHome)}`,
      `export WALNUT_DAEMON_DIR=${JSON.stringify(path.join(root, 'dd'))}`,
      `export WALNUT_STREAMS_DIR=${JSON.stringify(path.join(root, 'ds'))}`,
      `export SHELL=${JSON.stringify(shell)} MOCK_CLAUDE_TRANSCRIPT_DIR=${JSON.stringify(path.join(home, '.claude/projects'))}`,
      'export WALNUT_DISABLE_SEARCH=1 WALNUT_DISABLE_BACKGROUND_AI=1 MOCK_CLAUDE_PLAIN_ECHO=1',
      `cd ${JSON.stringify(REPO)}`,
      `exec ${JSON.stringify(bun)} src/cli.ts web --port ${port} --dev`,
      '',
    ].join('\n'), { mode: 0o700 })
    return run
  }
  const v1 = version('v1')
  const v2 = version('v2')
  const self = path.join(state, 'walnut-launcher.sh')
  fs.writeFileSync(self, renderLauncherScript({
    platform: 'linux', home, executable: v1, args: [], runtimeDir: state, stateDir: state, path: PATH,
  }, { backend: 'launchd', self, clocks: { trial: 300 } }), { mode: 0o700 })
  const L = path.join(state, 'launcher')
  return { root, home, walnutHome, state, L, v1, v2, self, work }
}

describe('a deploy\'s restart by handover, through the real launcher and walnut web', () => {
  it('one owner of the home throughout; nothing refused; every task kept', async () => {
    const port = await freePort()
    const w = world(port)
    const launcher = spawn('/bin/sh', [w.self], { stdio: 'ignore', detached: true, env: { HOME: w.home, PATH: guardedPath([], '/usr/bin:/bin') } })
    launchers.push(launcher)
    const ready = () => kv(path.join(w.L, 'ready'))
    expect(await waitUntil(() => ready().handover === '1', 240_000), read(path.join(w.L, 'launcher.log'))).toBe(true)
    const oldPid = Number(ready().pid)
    noteServer(oldPid)

    // A session the old server runs, started at once (the mocked CLI echoes the message).
    const history = async (id: string) => (await request(port, { path: `/api/sessions/${id}/history` }).catch(() => ({ body: '' }))).body
    const session = async (message: string): Promise<string> => {
      const id = randomUUID()
      const r = await request(port, { method: 'POST', path: '/api/sessions/quick-start', body: { cwd: w.work, engine: 'claude', message, sessionId: id } })
      expect(r.status, r.body).toBeLessThan(300)
      let h = ''
      for (const end = Date.now() + 90_000; Date.now() < end && !h.includes(message); ) {
        h = await history(id)
        if (!h.includes(message)) await new Promise((res) => setTimeout(res, 250))
      }
      const rec = h.includes(message) ? '' : (await request(port, { path: `/api/sessions/${id}` }).catch(() => ({ body: '' }))).body.slice(0, 600)
      expect(h, rec).toContain(message)
      return id
    }
    const sid = await session('before the handover')

    const fresh = loop(50, () => clientRequest(port, { path: '/api/config' }))
    const page = pageSocket(port)
    let n = 0
    const titles: string[] = []
    const writer = loop(200, async () => {
      const title = `launcher handover task ${++n} ${Date.now()}`
      const r = await clientRequest(port, { method: 'POST', path: '/api/tasks', body: { title }, opId: `op-${randomUUID().replace(/-/g, '').slice(0, 16)}` })
      if (answered(r)) titles.push(title)
      return r
    })
    expect(await waitUntil(() => page.opens === 1 && fresh.answers.length >= 5 && titles.length >= 3, 60_000)).toBe(true)

    // The owner sampler: who holds the lock, who is alive, who holds a store of the home open.
    const under = [w.walnutHome, path.join(w.root, 'dd')]
    const lockFile = path.join(w.walnutHome, 'server.lock.json')
    const overlaps: string[] = []
    let newPid = 0
    let tookLockWhileOldLived: string | null = null
    let sampling = true
    const sampler = (async () => {
      while (sampling) {
        let lock = 0
        try { lock = (JSON.parse(read(lockFile)) as { pid: number }).pid } catch { /* between owners */ }
        if (!newPid && lock && lock !== oldPid) newPid = lock
        const cur = Number(ready().pid)
        if (!newPid && cur && cur !== oldPid) newPid = cur
        if (newPid) noteServer(newPid)
        if (newPid) {
          const oldFiles = openFilesUnder(oldPid, under)
          const newFiles = openFilesUnder(newPid, under)
          if (oldFiles && newFiles && oldFiles.some(isStore) && newFiles.some(isStore)) overlaps.push(`old ${oldFiles.filter(isStore).join(',')} / new ${newFiles.filter(isStore).join(',')}`)
          if (lock === newPid && tookLockWhileOldLived === null && alive(oldPid)) {
            const held = openFilesUnder(oldPid, under)
            if (held === null || held.length > 0) tookLockWhileOldLived = held === null ? 'old alive (no /proc to look inside)' : held.join(',')
          }
        }
        await new Promise((r) => setTimeout(r, 10))
      }
    })()

    // The deploy's request (scripts/lib/devprod-launcher.sh svc_request switch ... handover).
    const id = `r${randomUUID().slice(0, 8)}`
    fs.writeFileSync(path.join(w.L, 'request.tmp'), `id=${id}\nop=switch\nexe=${w.v2}\nprepared=1\nat=${Math.floor(Date.now() / 1000)}\nbuild=v2\nmode=handover\n`)
    fs.renameSync(path.join(w.L, 'request.tmp'), path.join(w.L, 'request'))
    const result = () => kv(path.join(w.L, 'result'))
    expect(await waitUntil(() => result().id === id, 300_000), read(path.join(w.L, 'launcher.log'))).toBe(true)
    expect(result().outcome, `${result().reason}\n${read(path.join(w.L, 'launcher.log'))}`).toBe('committed')
    expect(await waitUntil(() => !alive(oldPid), 30_000)).toBe(true)
    await new Promise((r) => setTimeout(r, 1_500))
    sampling = false
    await sampler
    await Promise.all([fresh.stop(), writer.stop()])
    page.stop()

    const log = read(path.join(w.L, 'launcher.log'))
    expect(log).toMatch(/by a handover/)
    expect(log).toMatch(/the previous version \(pid \d+\) ended after the handover/)
    expect(kv(path.join(w.state, 'launcher', 'state'))).toMatchObject({ current: w.v2 })
    // One owner throughout.
    expect(newPid).toBeGreaterThan(0)
    expect(newPid).not.toBe(oldPid)
    expect(overlaps).toEqual([])
    expect(tookLockWhileOldLived).toBeNull()
    expect((JSON.parse(read(lockFile)) as { pid: number }).pid).toBe(newPid)
    // Nothing refused; every answer right by the client's rule; one 4003 and a reconnect.
    const all = [...fresh.answers, ...writer.answers]
    console.log(`launcher handover e2e: ${fresh.answers.length} reads, ${writer.answers.length} writes; reset and asked again: ${all.filter((x) => x.reset).length}; turned away and retried: ${all.filter((x) => x.handover).length}; page closes ${JSON.stringify(page.closes.map((c) => ({ code: c.code, reconnectMs: c.reopenedAt ? c.reopenedAt - c.at : null })))}`)
    expect(all.filter((x) => !answered(x))).toEqual([])
    expect(page.closes.map((c) => c.code)).toEqual([4003])
    expect(page.closes[0]!.reopenedAt).toBeDefined()
    // Every task kept, and none written twice (a write resent after a reset runs once: its op id).
    const list = await request(port, { path: '/api/tasks' })
    const kept = (JSON.parse(list.body) as { tasks: Array<{ title: string }> }).tasks.map((t) => t.title)
    expect(titles.filter((t) => kept.filter((k) => k === t).length !== 1)).toEqual([])
    expect(kept.filter((k) => k.startsWith('launcher handover task ')).length).toBe(titles.length)
    // The session the old server ran is there; one started now runs on the new server.
    expect(await history(sid)).toContain('before the handover')
    await session('after the handover')
  }, 900_000)
})
