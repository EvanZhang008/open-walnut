/**
 * `stop`, then a start again (a restart), on the real session daemon (daemon-standalone.ts under bun,
 * `--service` as on a host) when the CLI exited by itself and left a child in its process group.
 *
 * 2026-12-14: a host-resumed CLI exited with code 1, a restart's stop came 0.4 s later and was refused,
 * "process group still exists without its original leader; stop confirmation is pending". A service
 * daemon's reap never ends such a group (it cannot read the gone leader's start time), so nothing ever
 * did, and every later stop and restart of the session was refused too. Pinned here:
 *  - the group, proven the session's own, is ended and the stop answers stopped; a start then runs;
 *  - a group the daemon cannot prove its own (its .pgid file names another group) is not signalled,
 *    and the stop still answers, naming the pid it left, so the start runs.
 *
 * MACHINE SAFETY: every dir is under this file's temp dir; PATH is the exec guard's. The CLI is a
 * detached `sh` the daemon spawns, its child a `sleep 117` that ends by itself. Signals: the daemon's
 * own (its stop), killTriggerDaemons (the daemon groups this file started), and in cleanup SIGKILL
 * only to a pid this file recorded that still runs `sleep 117` in that CLI's group.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { TRIGGER_BUN as BUN, TriggerDaemon, killTriggerDaemons, waitFor } from '../helpers/trigger-daemon.js'

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-leftover-group-')))
afterAll(() => { if (base.includes('walnut-leftover-group-')) fs.rmSync(base, { recursive: true, force: true }) })

/** [child pid, its group] pairs this file recorded. */
const children: Array<[number, number]> = []
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const groupAlive = (pgid: number) => { try { process.kill(-pgid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' } }
/** True while `pid` still runs this file's `sleep 117` in group `pgid` (read-only ps). */
const ourChild = (pid: number, pgid: number) => {
  const out = spawnSync('ps', ['-o', 'pgid=', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? ''
  const m = /^\s*(\d+)\s+(.*)$/.exec(out.trim())
  return !!m && Number(m[1]) === pgid && m[2]!.trim() === 'sleep 117'
}
afterEach(async () => {
  for (const [pid, pgid] of children.splice(0)) {
    if (pid > 1 && alive(pid) && ourChild(pid, pgid)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  }
  killTriggerDaemons()
})

const SID = 'dddddddd-0000-4000-8000-0000000000d4'

async function boot() {
  const t = fs.mkdtempSync(path.join(base, 'case-'))
  const dir = (name: string) => path.join(t, name)
  const home = dir('h')
  fs.mkdirSync(home)
  fs.mkdirSync(dir('tmp'))
  const run = path.join(home, '.cache', 'open-walnut')
  const env: Record<string, string> = {
    HOME: home, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), TMPDIR: dir('tmp'), LANG: 'C',
    WALNUT_DAEMON_DIR: run, WALNUT_DAEMON_STATE_DIR: dir('install-root'), WALNUT_DAEMON_SUPERVISOR: 'cron',
    WALNUT_STREAMS_DIR: dir('st'), WALNUT_LEGACY_STREAMS_DIR: dir('ls'), WALNUT_SPAWN_JOURNAL: dir('sj.jsonl'),
    WALNUT_JOURNAL_DIR: dir('j'), WALNUT_TASK_DIR_ROOT: dir('t'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'), XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
  }
  const d = await TriggerDaemon.start('standalone', { mode: '--service', env, runDir: run, cwd: home })
  return { d, dir, home, streams: dir('st') }
}

/**
 * The stand-in CLI: a shell that starts `sleep 117` in its own group (no job control: same group,
 * stdio away from the daemon's files), writes its pid, and exits 1 once `go` exists, as a resume
 * that fails does, two seconds later: start times read in whole seconds, so the proof counts a
 * member only a whole second before the exit. The child ends by itself after 117 s.
 */
function leavingCli(childFile: string, go: string): string[] {
  const q = JSON.stringify
  const sh = `sleep 117 </dev/null >/dev/null 2>&1 & echo $! > ${q(childFile)}.tmp && mv ${q(childFile)}.tmp ${q(childFile)}; while [ ! -e ${q(go)} ]; do sleep 0.05; done; sleep 2; exit 1`
  return ['/bin/sh', '-c', sh, 'sh', '--session-id', SID]
}

/** Start the CLI, let it exit, and return its pid and its child's, the child alive in the leaderless group. */
async function leaveGroup(d: TriggerDaemon, dir: (name: string) => string, cwd: string) {
  const childFile = dir('child.pid')
  const go = dir('go')
  const started = await d.rpc({ cmd: 'start', sid: SID, cwd, message: '', mode: 'default', resume: false, args: leavingCli(childFile, go) })
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true })
  const cliPid = started.pid as number
  expect(cliPid).toBeGreaterThan(1)
  const childPid = await waitFor(() => (fs.existsSync(childFile) ? Number(fs.readFileSync(childFile, 'utf8').trim()) : undefined), 20_000, 'the child pid')
  children.push([childPid, cliPid])
  fs.writeFileSync(go, '')
  await waitFor(() => (!alive(cliPid) ? true : undefined), 20_000, 'the CLI to exit')
  // The scenario really ran: the leader is gone, its group lives on in the child.
  expect(alive(childPid)).toBe(true)
  expect(groupAlive(cliPid)).toBe(true)
  return { cliPid, childPid }
}

/** A start again of the same session (a restart's second half), then its own stop. */
async function restartWorks(d: TriggerDaemon, cwd: string, oldPid: number) {
  const again = await d.rpc({ cmd: 'start', sid: SID, cwd, message: '', mode: 'default', resume: false, args: ['/bin/sh', '-c', 'exec sleep 60', 'sh', '--session-id', SID] })
  expect(again, JSON.stringify(again)).toMatchObject({ ok: true })
  expect(again.pid).not.toBe(oldPid)
  const stopped = await d.rpc({ cmd: 'stop', sid: SID, reason: 'user' })
  expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, stopped: true })
  expect(alive(again.pid as number)).toBe(false)
}

describe.skipIf(!BUN)('stop of a CLI whose group outlived it (service daemon)', () => {
  it('ends the group proven the session\'s own, answers stopped, and the restart runs', async () => {
    const { d, dir, home } = await boot()
    const { cliPid, childPid } = await leaveGroup(d, dir, home)

    const stopped = await d.rpc({ cmd: 'stop', sid: SID, reason: 'user' })
    expect(String(stopped.error ?? '')).not.toMatch(/without its original leader/)
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, stopped: true, reason: 'leftover_group_ended' })
    expect(stopped.endedPids).toContain(childPid)
    // Confirmed: the answer came once the group was empty.
    expect(alive(childPid)).toBe(false)
    expect(groupAlive(cliPid)).toBe(false)

    await restartWorks(d, home, cliPid)
  }, 120_000)

  it('leaves a group it cannot prove its own unsignalled, names it, and the restart still runs', async () => {
    const { d, dir, home, streams } = await boot()
    const { cliPid, childPid } = await leaveGroup(d, dir, home)
    // The group id the daemon recorded at spawn now names another group: the proof fails at its first step.
    const pgidFile = path.join(streams, `${SID}.pgid`)
    expect(fs.readFileSync(pgidFile, 'utf8').trim()).toBe(String(cliPid))
    fs.writeFileSync(pgidFile, '999999999\n')

    const stopped = await d.rpc({ cmd: 'stop', sid: SID, reason: 'user' })
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, stopped: true, noop: true, reason: 'leftover_group_not_proven', detail: 'pgid_file_mismatch' })
    expect(stopped.leftoverPids).toContain(childPid)
    expect(alive(childPid)).toBe(true)
    // Asked again (the lead retries): that reap watched no exit and confirmed nothing, so still nothing is signalled.
    const again = await d.rpc({ cmd: 'stop', sid: SID, reason: 'user' })
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true, stopped: true })
    expect(alive(childPid)).toBe(true)

    await restartWorks(d, home, cliPid)
    // Still not signalled by anything since: this file's cleanup ends it.
    expect(alive(childPid)).toBe(true)
  }, 120_000)
})
