/**
 * A session's process that ends while the CLI it ran lives on, on the real session daemon
 * (daemon-standalone.ts under bun, `--service` as on a host). 2026-12-29: a launcher wrapper exited with
 * code 255, the Claude Code it had started stayed in the launcher's process group for 11 days, and every
 * message, stop and restart of the session failed until someone ended that group by hand.
 *
 * Pinned, for each way the session can come to that state:
 *  - the server watched the exit: what was left ends by itself, but for a terminal service of the person's;
 *  - a start right behind the exit, or after a server that was down for it: the CLI left is ended, the start runs;
 *  - a CLI the server cannot prove its own is never signalled, and the refusal names it, not a terminal.
 *
 * MACHINE SAFETY: every dir is under this file's temp dir; PATH is the exec guard's. The launcher is a
 * detached `sh` the daemon spawns, its CLI a script of this file that ends by itself. Signals: the
 * daemon's own, killTriggerDaemons (the daemon groups this file started), and in cleanup SIGKILL only
 * to a pid this file recorded that still runs this file's own script in that launcher's group.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { TRIGGER_BUN as BUN, TriggerDaemon, killTriggerDaemons, waitFor } from '../helpers/trigger-daemon.js'

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-launcher-exit-')))
afterAll(() => { if (base.includes('walnut-launcher-exit-')) fs.rmSync(base, { recursive: true, force: true }) })

/** [pid, its group, a path only its command line has] of what this file started. */
const started: Array<[number, number, string]> = []
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const stillOurs = (pid: number, pgid: number, mark: string) => {
  const m = /^\s*(\d+)\s+(.*)$/.exec((spawnSync('ps', ['-ww', '-o', 'pgid=', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? '').trim())
  return !!m && Number(m[1]) === pgid && m[2]!.includes(mark)
}
afterEach(() => {
  for (const [pid, pgid, mark] of started.splice(0)) {
    if (pid > 1 && alive(pid) && stillOurs(pid, pgid, mark)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  }
  killTriggerDaemons()
})

const SID = 'eeeeeeee-0000-4000-8000-0000000000e5'

/** A daemon with a session whose launcher runs a stand-in CLI and a terminal service, and exits 255 once told. */
async function launched(o: { withoutSessionEnv?: boolean; job?: boolean } = {}) {
  const t = fs.mkdtempSync(path.join(base, 'case-'))
  const dir = (name: string) => path.join(t, name)
  const home = dir('h')
  for (const d of [home, dir('tmp'), dir('bin')]) fs.mkdirSync(d)
  const run = path.join(home, '.cache', 'open-walnut')
  const env: Record<string, string> = {
    HOME: home, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), TMPDIR: dir('tmp'), LANG: 'C',
    WALNUT_DAEMON_DIR: run, WALNUT_DAEMON_STATE_DIR: dir('install-root'), WALNUT_DAEMON_SUPERVISOR: 'cron',
    WALNUT_STREAMS_DIR: dir('st'), WALNUT_LEGACY_STREAMS_DIR: dir('ls'), WALNUT_SPAWN_JOURNAL: dir('sj.jsonl'),
    WALNUT_JOURNAL_DIR: dir('j'), WALNUT_TASK_DIR_ROOT: dir('t'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'), XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
  }
  const cli = dir('bin/claude')
  fs.writeFileSync(cli, 'i=0; while [ $i -lt 110 ]; do sleep 1; i=$((i+1)); done\n')
  // Its program name is what the daemon spares (daemon-process-groups.ts keptMembers).
  const service = dir('bin/shpool')
  fs.copyFileSync(fs.realpathSync('/bin/sleep'), service)
  fs.chmodSync(service, 0o755)
  const boot = () => TriggerDaemon.start('standalone', { mode: '--service', env, runDir: run, cwd: home })
  const start = (d: TriggerDaemon, args: string[]) => d.rpc({ cmd: 'start', sid: SID, cwd: home, message: '', mode: 'default', resume: false, args }, 40_000)

  const pids = dir('pids')
  const go = dir('go')
  const quiet = '</dev/null >/dev/null 2>&1 &'
  // With `job` the launcher leaves a plain job instead of a CLI of the session.
  const left = o.job ? `/bin/sh ${cli} --resume another-session` : `/bin/sh ${cli} --resume ${SID}`
  const script = `${o.withoutSessionEnv ? 'unset WALNUT_SESSION_ID; ' : ''}${left} ${quiet} a=$!; ${service} 117 ${quiet} echo $a $! > ${pids}.tmp && mv ${pids}.tmp ${pids}; `
    + `while [ ! -e ${go} ]; do sleep 0.05; done; sleep 2; exit 255`
  const d = await boot()
  const first = await start(d, ['/bin/sh', '-c', script, 'sh', '--session-id', SID])
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true })
  const launcher = first.pid as number
  expect(launcher).toBeGreaterThan(1)
  const [cliPid, servicePid] = (await waitFor(() => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim() : undefined), 20_000, 'the CLI and the service')).split(' ').map(Number) as [number, number]
  started.push([cliPid, launcher, cli], [servicePid, launcher, service])
  /** The launcher exits; the scenario really ran: its CLI is alive without it. */
  const launcherExits = async () => {
    fs.writeFileSync(go, '')
    await waitFor(() => (!alive(launcher) ? true : undefined), 20_000, 'the launcher to exit')
    expect(alive(cliPid)).toBe(true)
  }
  const startAgain = (on: TriggerDaemon) => start(on, ['/bin/sh', '-c', 'exec sleep 60', 'sh', '--session-id', SID])
  /** The host's one session registry (a service keeps it in its state dir). */
  const registry = () => {
    const files = [path.join(run, 'sessions.json'), path.join(dir('install-root'), 'sessions.json')].filter((f) => fs.existsSync(f))
    expect(files).toHaveLength(1)
    return files[0]!
  }
  return { d, boot, registry, launcher, cliPid, servicePid, launcherExits, startAgain }
}

describe.skipIf(!BUN)('a launcher that ends while its CLI lives on (service daemon)', () => {
  it('watched: the CLI it left ends by itself, a terminal service of the person\'s does not', async () => {
    const c = await launched()
    await c.launcherExits()
    await waitFor(() => (!alive(c.cliPid) ? true : undefined), 20_000, 'the CLI left behind to end')
    expect(alive(c.servicePid)).toBe(true)
    const again = await c.startAgain(c.d)
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true })
    expect(alive(c.servicePid)).toBe(true)
  }, 120_000)

  it('a message right behind the exit starts the session, with the CLI left behind ended first', async () => {
    const c = await launched()
    await c.launcherExits()
    const again = await c.startAgain(c.d)
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true })
    expect(alive(c.cliPid)).toBe(false)
    expect(alive(again.pid as number)).toBe(true)
    expect(alive(c.servicePid)).toBe(true)
  }, 120_000)

  it('not watched (the server was down for the exit): the next start runs, the CLI left behind ended', async () => {
    const c = await launched()
    await c.d.stop()
    await c.launcherExits()
    const again = await c.startAgain(await c.boot())
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true })
    expect(alive(c.cliPid)).toBe(false)
    expect(alive(c.servicePid)).toBe(true)
  }, 150_000)

  it('not watched, and the session attached first (an entry with no pid): the next start still ends it and runs', async () => {
    const c = await launched()
    await c.d.stop()
    await c.launcherExits()
    fs.rmSync(c.registry())
    const d2 = await c.boot()
    await d2.rpc({ cmd: 'attach', sid: SID })
    const again = await c.startAgain(d2)
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true })
    expect(alive(c.cliPid)).toBe(false)
  }, 150_000)

  it('a job left running that is no CLI of the session is not ended, and a start goes ahead beside it', async () => {
    const c = await launched({ job: true })
    await c.launcherExits()
    const again = await c.startAgain(c.d)
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true })
    expect(alive(c.cliPid)).toBe(true)
  }, 120_000)

  it('left by an older server: a newer one ends it at its start, with nobody asking', async () => {
    const c = await launched()
    await c.d.stop()
    await c.launcherExits()
    // The session is in no registry any more, as after an older server's clean restart: its group file is left.
    fs.rmSync(c.registry())
    await c.boot()
    await waitFor(() => (!alive(c.cliPid) ? true : undefined), 20_000, 'the CLI left behind to end')
    expect(alive(c.servicePid)).toBe(true)
  }, 150_000)

  it('not watched and not provably the session\'s own: never signalled, and the refusal names the process itself', async () => {
    const c = await launched({ withoutSessionEnv: true })
    await c.d.stop()
    await c.launcherExits()
    const d2 = await c.boot()
    const refused = await c.startAgain(d2)
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorKind: 'session_live' })
    expect(String(refused.error)).toContain(`pid ${c.cliPid}, started by an earlier process of this session that has ended`)
    expect(alive(c.cliPid)).toBe(true)
    expect(alive(c.servicePid)).toBe(true)
  }, 150_000)
})
