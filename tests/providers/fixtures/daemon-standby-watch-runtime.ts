/**
 * Run by tests/providers/daemon-standby-watch-runtime.test.ts with bun: a real daemon runtime (createDaemonRuntime) on
 * a "machine" (its own WALNUT_MACHINE_ID_FILE) that receives a standby copy starts `walnut leader watch` by itself and
 * ends it with its stop; a second runtime there, once a takeover of that folder is done, starts nothing. The walnut is
 * a stand-in on the runtime's PATH that writes its argv and sleeps. Prints one JSON line and ends by itself: a clock
 * left behind keeps the process alive, which the test sees as its timeout.
 *
 * argv[2]: a temp root this script may fill (the test removes it). The only process signalled here is the stand-in
 * this script started through the runtime, by the pid its pid file names.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createDaemonRuntime } from '../../../src/providers/daemon-standalone.ts'
import { defaultReadStartTime } from '../../../src/providers/daemon-core.ts'
import { guardedPath } from '../../setup/exec-guard-core.ts'

const root = process.argv[2]!
const home = path.join(root, 'home')
const bin = path.join(root, 'bin')
const machine = path.join(root, 'machine')
const standby = path.join(root, 'standby')
const argvFile = path.join(root, 'argv.txt')
for (const d of [home, bin, machine, path.join(standby, 'copy')]) fs.mkdirSync(d, { recursive: true })
fs.writeFileSync(path.join(bin, 'walnut'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvFile}'\nexec sleep 120\n`, { mode: 0o755 })
fs.writeFileSync(path.join(machine, 'standby-watch.json'), JSON.stringify({ v: 1, standbyDir: standby, at: new Date().toISOString() }))
const pidFile = path.join(machine, 'standby-watch.pid')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(test: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) { if (test()) return true; await sleep(100) }
  return test()
}

function runtimeIn(name: string, exits: Array<number | null>) {
  return createDaemonRuntime({
    env: {
      ...process.env, HOME: home, SHELL: '/bin/sh', PATH: guardedPath([bin], '/usr/bin:/bin'),
      WALNUT_DAEMON_DIR: path.join(root, name, 'daemon'), WALNUT_LEGACY_STREAMS_DIR: path.join(root, name, 'no-legacy'),
      WALNUT_MACHINE_ID_FILE: path.join(machine, 'machine-id'),
    },
    mode: 'start',
    exit: (code) => { exits.push(code) },
  })
}

const out: Record<string, unknown> = {}
const exits: Array<number | null> = []
let pid = 0
let startTime: string | null = null
try {
  const a = await runtimeIn('a', exits)
  await a.start()
  out.started = await until(() => fs.existsSync(pidFile) && fs.existsSync(argvFile), 20_000)
  const held = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as { pid: number; startTime: string | null }
  pid = Number(held.pid)
  startTime = held.startTime
  out.aliveBefore = alive(pid)
  out.argv = fs.readFileSync(argvFile, 'utf8').trim().split('\n')
  out.stopA = await a.stop()
  out.goneAfterStop = await until(() => !alive(pid), 10_000)

  // A takeover of that folder made this machine the leader: the next runtime starts nothing.
  fs.mkdirSync(path.join(standby, 'switch'), { recursive: true })
  fs.writeFileSync(path.join(standby, 'switch', 'takeover-20261129T000000-abcdef.state.json'), JSON.stringify({ step: 'done', takeover: { record: 3 } }))
  fs.rmSync(argvFile)
  const b = await runtimeIn('b', exits)
  await b.start()
  await sleep(1_500)
  out.startedAfterDone = fs.existsSync(argvFile)
  out.stopB = await b.stop()
} catch (err) {
  out.error = err instanceof Error ? (err.stack ?? err.message) : String(err)
} finally {
  // Never leave the stand-in running, whatever failed above: only while its pid is still it (its start time).
  if (pid > 1 && startTime && defaultReadStartTime(fs, pid) === startTime) { try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ } }
}
out.exits = exits
console.log(JSON.stringify(out))
