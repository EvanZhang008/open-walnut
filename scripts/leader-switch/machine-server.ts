/**
 * A real, NOT ephemeral Walnut server of a rehearsal machine, on a synthetic home, started by the
 * switch's LocalSide (leader_switch.machines[].start_command) like rehearsal-server.ts: the console
 * rehearsal's new leader (console-world.ts) and both leaders of the cross-machine rehearsal
 * (remote-world.ts). It is not ephemeral because a leader must reach other machines' daemons as its
 * hosts (an ephemeral server only reads remote hosts), and its whole world stays inside the rehearsal
 * folder (HOME, the data home, the daemon dirs; checked below).
 *
 * The test seams: the other machines' daemons are reached on loopback ports (daemon-routes.ts,
 * WALNUT_REHEARSAL_DAEMON_ROUTES), never ssh, and this server's own code decides when it dials; the
 * rehearsal's witness links (witness-links.ts); a host's one service, as the host-server manager would run it
 * (host-services.ts); and a net host that misses the member lists (below).
 *
 *   bun scripts/leader-switch/machine-server.ts --port <n> [--dev]
 */
import path from 'node:path'
import type { Mode, PathLike, PathOrFileDescriptor, WriteFileOptions } from 'node:fs'

const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : NaN
if (!Number.isInteger(port) || port <= 0 || port === 3456) {
  console.error('machine-server: --port <n> (never 3456)')
  process.exit(2)
}
const home = process.env.HOME ?? ''
// Never the account's own home: a rehearsal machine's HOME is a folder of the rehearsal. The
// account's home comes from its user record (Bun's os.userInfo().homedir follows $HOME).
const accountHome = await (async () => {
  const { execFileSync } = await import('node:child_process')
  try {
    // id -P: the entry of this process's uid (a name from Bun's userInfo would be $USER's). The home is next to last.
    if (process.platform === 'darwin') return execFileSync('/usr/bin/id', ['-P'], { encoding: 'utf8' }).trim().split(':').slice(-2)[0]!.trim()
    return execFileSync('getent', ['passwd', String(process.getuid?.() ?? '')], { encoding: 'utf8' }).split(':')[5]!.trim()
  } catch {
    return ''
  }
})()
if (!home || (accountHome && path.resolve(home) === path.resolve(accountHome))) {
  console.error('machine-server: HOME must be a folder of the rehearsal, never the account\'s own home')
  process.exit(2)
}
const inside = (p: string | undefined) => !!p && !!home && path.resolve(p).startsWith(path.resolve(home) + path.sep)
if (!inside(process.env.OPEN_WALNUT_HOME) || !inside(process.env.WALNUT_DAEMON_DIR) || !inside(process.env.WALNUT_STREAMS_DIR)) {
  console.error('machine-server: OPEN_WALNUT_HOME, WALNUT_DAEMON_DIR and WALNUT_STREAMS_DIR must be set inside HOME (the rehearsal folder)')
  process.exit(2)
}
process.env.WALNUT_DISABLE_SEARCH ??= '1'
process.env.WALNUT_DISABLE_BACKGROUND_AI ??= '1'
process.env.WALNUT_LOCAL_CLAUDE_PROBE ??= '0'
process.env.WALNUT_NO_AUTO_UPDATE ??= '1'
// Nothing outside this computer is asked: no newer release (registry.npmjs.org), no newer price list (raw.githubusercontent.com).
process.env.WALNUT_NO_UPDATE_CHECK ??= '1'
process.env.WALNUT_PRICE_REFRESH ??= '0'

const c = await import('../../src/constants.js')
if (c.WALNUT_HOME !== path.resolve(process.env.OPEN_WALNUT_HOME!) || c.CLOUD_MODE || c.IS_EPHEMERAL) {
  console.error(`machine-server: REFUSING the home ${c.WALNUT_HOME}`)
  process.exit(3)
}

const routes = process.env.WALNUT_REHEARSAL_DAEMON_ROUTES
if (routes) await (await import('./daemon-routes.js')).routeDaemonLinks(JSON.parse(routes))
// The witness route cut comes first: a reach registered later is never asked for a host it names.
await (await import('./witness-links.js')).cutRehearsalWitnessRoutes()
await (await import('./witness-links.js')).linkRehearsalWitnesses()
// A host's one service where the rehearsal names one (host-services.ts): what the host-server manager would run there.
await (await import('./host-services.js')).keepRehearsalHostServices()
// A net host that misses the member lists, as the rehearsal asks: while <HOME>/rehearsal-retell-miss names a
// host, the handover's retell says it missed that host (host-follow-steps.ts retellNetMembers), so the switch
// waits and then takes its handover back. The real step runs whenever the file is not there.
{
  const fs = await import('node:fs')
  const { hostFollowSteps } = await import('../../src/core/leader/switch/host-follow-steps.js')
  const real = hostFollowSteps.retellNetMembers.bind(hostFollowSteps)
  const missFile = path.join(home, 'rehearsal-retell-miss')
  hostFollowSteps.retellNetMembers = async (o) => {
    const missed = (() => { try { return fs.readFileSync(missFile, 'utf8').trim() } catch { return '' } })()
    return missed ? { ok: false, why: `not told: ${missed} (a net host the rehearsal keeps from the lists)` } : real(o)
  }
}

// The exit trace stays in the rehearsal folder. A server that is neither ephemeral nor a host replica appends it
// to /tmp/open-walnut-exit.log whenever the account's production daemon dir is /tmp/open-walnut, even with its
// own WALNUT_DAEMON_DIR (server.ts exitTraceFile, daemon-dir.ts localProductionDaemonDir): on rehearsal (b)'s
// other machine that is the real service's own exit log. Here it goes to this machine's daemon dir instead, and is read there
// (health-monitor/exit-trace.ts at a start; on an upgraded Mac the shared name links into the account's state folder).
{
  const fs = (await import('node:fs')).default
  const { SHARED_DAEMON_DIR } = await import('../../src/lib/daemon-dir.js')
  const shared = `${SHARED_DAEMON_DIR}-exit.log`
  const own = path.join(process.env.WALNUT_DAEMON_DIR!, 'exit.log')
  const append = fs.appendFileSync.bind(fs)
  fs.appendFileSync = ((file: PathOrFileDescriptor, data: string | Uint8Array, o?: WriteFileOptions) =>
    append(typeof file === 'string' && path.resolve(file) === shared ? own : file, data, o)) as typeof fs.appendFileSync
  const open = fs.promises.open.bind(fs.promises)
  fs.promises.open = ((file: PathLike, ...r: [(string | number)?, Mode?]) => open(typeof file === 'string' && path.resolve(file) === shared ? own : file, ...r)) as typeof fs.promises.open
}

const { startServer, armGracefulSignalExit, standbyEnded } = await import('../../src/web/server.js')
const { stop, restart } = await (await import('./server-stops.js')).wireServerStops({ bailMs: 15_000 })
armGracefulSignalExit()
// WALNUT_REHEARSAL_RESTART=1: this server restarts itself as a supervised `walnut web` does (exit 75), and the rehearsal
// starts it again, as the supervisor would. Nothing in production sets it.
if (process.env.WALNUT_REHEARSAL_RESTART === '1') {
  const { setRestartHandler } = await import('../../src/core/self-update/live-update.js')
  setRestartHandler(() => { console.log('REHEARSAL_SERVER_RESTART'); void restart() })
}
try {
  await startServer({ port, dev: process.argv.includes('--dev') })
  console.log(`REHEARSAL_SERVER_READY ${JSON.stringify({ pid: process.pid, port, home: process.env.OPEN_WALNUT_HOME })}`)
  void standbyEnded()?.then((line) => { console.log(line); void stop() })
} catch (err) {
  console.error(`machine-server: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
