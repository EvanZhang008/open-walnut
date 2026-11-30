/**
 * Run by tests/providers/daemon-restart-mark-kinds.test.ts with bun: for each kind of daemon
 * runtime (a program, one inside a server, a host's one service), a production-like runtime in a
 * temp dir is started and stopped; then a `walnut` call is made while nothing listens on its
 * gateway socket, and a successor runtime starts in the same dir 1.5 s later (two kinds stop with a
 * daemon.pid of a dead process or of another live one). Prints one JSON line:
 * per kind, whether the stop left the restart mark, whether the call waited for the successor and
 * got its answer, and whether the successor took the mark down.
 *
 * argv[2]: a short temp root this script may fill (a unix socket path is at most 104 bytes).
 */
import fs from 'node:fs'
import path from 'node:path'
import { createDaemonRuntime } from '../../../src/providers/daemon-standalone.ts'
import { RESTART_MARK_NAME } from '../../../src/providers/daemon-restart-mark.ts'
import { requestRidingRestart } from '../../../src/providers/wn-cli.ts'
import { gatewayListLine } from '../../../src/providers/gateway-request.ts'
import type { DaemonRuntimeOptions } from '../../../src/providers/daemon-runtime-types.ts'

const root = process.argv[2]!
fs.mkdirSync(root, { recursive: true })

// What decides whether a runtime names itself in daemon.pid (daemon-standalone.ts WRITES_PID_FILE).
const KINDS: Record<string, Partial<DaemonRuntimeOptions>> = {
  program: {},
  server: { listen: false, door: false },
  service: { listen: false, door: false, pidFile: true },
  'server-stale-pid': { listen: false, door: false },
  'server-other-live': { listen: false, door: false },
}

/** A pid nothing runs as now: a child that already exited. */
function deadPid(): number {
  const r = Bun.spawnSync(['/bin/sh', '-c', 'echo $$'])
  return Number(String(r.stdout).trim())
}

/** What daemon.pid names while the runtime stops, for the kinds that say. */
const PID_FILE_AT_STOP: Record<string, () => string> = {
  'server-stale-pid': () => String(deadPid()),
  // This script's parent (the test's runner): alive, and not this runtime's process.
  'server-other-live': () => String(process.ppid),
}

function runtimeIn(dir: string, opts: Partial<DaemonRuntimeOptions>) {
  const home = path.join(dir, 'h')
  fs.mkdirSync(home, { recursive: true })
  return createDaemonRuntime({
    env: {
      ...process.env, HOME: home, SHELL: '/bin/sh',
      WALNUT_DAEMON_DIR: path.join(dir, 'd'), WALNUT_LEGACY_STREAMS_DIR: path.join(dir, 'nl'),
      // A production daemon keeps its sessions for the next one: the kind that leaves the mark.
      WALNUT_DAEMON_KEEP_SESSIONS: '1',
    },
    mode: 'start',
    exit: () => {},
    ...opts,
  })
}

const out: Record<string, unknown> = {}
for (const [kind, opts] of Object.entries(KINDS)) {
  const dir = path.join(root, kind.replace(/[^a-z]/g, '').slice(0, 4))
  const mark = path.join(dir, 'd', RESTART_MARK_NAME)
  const sock = path.join(dir, 'd', 'agent-gateway.sock')
  const first = await runtimeIn(dir, opts)
  await first.start()
  const listened = fs.existsSync(sock)
  const pidAtStop = PID_FILE_AT_STOP[kind]
  if (pidAtStop) fs.writeFileSync(path.join(dir, 'd', 'daemon.pid'), pidAtStop())
  await first.stop()
  if (pidAtStop) fs.rmSync(path.join(dir, 'd', 'daemon.pid'), { force: true })
  const markAfterStop = fs.existsSync(mark)
  // A call made between the two runtimes: it rides the restart only while the mark is fresh.
  const t0 = Date.now()
  const call = requestRidingRestart(sock, gatewayListLine('tools.list', 'external', {}, 8_000), { tell: () => {} })
    .then((r) => ({ answered: true, ok: r.ok, code: r.ok ? null : r.error.code }), (e: unknown) => ({ answered: false, error: String((e as Error)?.message ?? e) }))
  await new Promise((r) => setTimeout(r, 1_500))
  const second = await runtimeIn(dir, opts)
  await second.start()
  const markAfterSuccessor = fs.existsSync(mark)
  const result = await call
  out[kind] = { listened, markAfterStop, markAfterSuccessor, ...result, waitedMs: Date.now() - t0 }
  await second.stop()
}
process.stdout.write(JSON.stringify(out) + '\n')
