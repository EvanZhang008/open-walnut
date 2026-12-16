/**
 * Run by tests/providers/launcher-facts-in-process.test.ts with bun: a real daemon runtime inside this process
 * (createDaemonRuntime with listen: false, the way a host's one Walnut service runs it, in-process-daemon.ts)
 * whose launcher facts come from its host program (options.launcherFacts, serve-launcher-beat.ts). An in-process
 * client says hello, the facts change as a launcher's commit changes them, then go away; the client hears each
 * change as `launcher-facts`. Prints one JSON line and ends by itself.
 *
 * argv[2]: a temp root this script may fill (the test removes it). No process is signalled; nothing is spawned
 * beyond what a runtime starts on its own in its temp dir.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createDaemonRuntime } from '../../../src/providers/daemon-standalone.ts'
import { guardedPath } from '../../setup/exec-guard-core.ts'

const root = process.argv[2]!
const home = path.join(root, 'home')
fs.mkdirSync(home, { recursive: true })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const probation = { current: '/v/new/walnut', good: '/v/old/walnut', phase: 'probation', since: 100, build: 'walnut-daemon-new', goodBuild: 'walnut-daemon-old' }
const committed = { ...probation, good: '/v/new/walnut', goodBuild: 'walnut-daemon-new', phase: 'committed', since: 1000 }
let facts: Record<string, unknown> | null = probation

const out: Record<string, unknown> = {}
const exits: Array<number | null> = []
const frames: Array<Record<string, unknown>> = []
async function until(test: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) { if (test()) return true; await sleep(100) }
  return test()
}
const pushed = () => frames.filter((f) => f.ev === 'launcher-facts').map((f) => f.launcher as Record<string, unknown> | null)
try {
  const runtime = await createDaemonRuntime({
    env: { ...process.env, HOME: home, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), WALNUT_DAEMON_DIR: path.join(root, 'daemon'), WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy') },
    mode: 'start',
    listen: false,
    launcherFacts: () => facts,
    exit: (code) => { exits.push(code) },
  })
  await runtime.start()
  const client = runtime.connect((frame) => { frames.push(frame as Record<string, unknown>) })
  client.send({ id: 1, cmd: 'hello' })
  await until(() => frames.some((f) => f.id === 1), 10_000)
  out.helloPhase = (frames.find((f) => f.id === 1)?.launcher as { phase?: string } | undefined)?.phase ?? null
  // The first watch tick may repeat what hello said; only changes after it matter here.
  await sleep(6_000)
  const before = pushed().length
  out.repeatsBefore = pushed().filter((f) => f?.phase !== 'probation').length
  facts = committed
  out.committedHeard = await until(() => pushed().slice(before).some((f) => f?.phase === 'committed' && f.goodBuild === 'walnut-daemon-new'), 15_000)
  facts = null
  out.goneHeard = await until(() => pushed().slice(before).includes(null), 15_000)
  out.stop = await runtime.stop()
} catch (err) {
  out.error = err instanceof Error ? (err.stack ?? err.message) : String(err)
}
out.exits = exits
console.log(JSON.stringify(out))
process.exit(0)
