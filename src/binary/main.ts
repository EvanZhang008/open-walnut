/**
 * Entry of the compiled Walnut file (scripts/build-binary.mjs). The npm build
 * keeps bin/open-walnut.js; this is the same routing plus the helper programs a
 * Node install runs as separate files.
 *
 *   walnut <command> ...             the CLI (data commands take the slim cli-fast entry)
 *   walnut __daemon --start          the session daemon (src/providers/daemon-standalone.ts);
 *                                    `--start`, `--stop`, `--status` and `--service` alone mean the same;
 *                                    `--service` is the host's one Walnut service instead (the
 *                                    follower or the leader) when its mode file says so
 *                                    (src/binary/service-entry.ts); `__daemon --service-roles`
 *                                    prints the roles this file can take
 *   walnut __selftest                checks the file's own parts without a server (src/binary/selftest.ts)
 *   walnut __plugin-check ...        loads installed plugins without activating them (src/core/plugins/plugin-load-check.ts)
 *   walnut __engine-env              prints the engine settings a server of this file starts with (src/lib/server-engine-env.ts)
 *   walnut __session-host-approve -- <argv...>
 *                                    approves argv under Walnut.app and prints the host executable (the deploy's server launch)
 *   walnut __service-launcher-script --state <dir> --seed <run> --self <file>
 *                                    prints the launcher that keeps this machine's own server (scripts/lib/devprod-launcher.sh)
 *   walnut walnut <args> | wn <args> the on-host `walnut` the daemon's PATH shim runs
 *   walnut <runtime root>/<script>   a program a Node build starts as a file (src/binary/bundled-modules.ts)
 *
 * Excluded from tsc like daemon-standalone.ts, which it imports.
 */
// First, always: unpacks the embedded files and points import.meta.url at them.
import { runtimeRoot } from './runtime-root.js'
// Then, before any module reads HOME: a process without one gets the account's.
import '../lib/entry-home.js'
import { bundledModule } from '../lib/single-file.js'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Code written for Node re-runs Walnut as `execPath argv[1] ...` (the MCP mount,
// the ephemeral child, a restart). Here argv[1] is the virtual entry
// (/$bunfs/root/walnut) and execPath is this file: accept that leading self path.
const userArgs = process.argv.slice(2)
if (userArgs[0] !== undefined && (userArgs[0] === process.argv[1] || userArgs[0] === process.execPath)) {
  userArgs.shift()
  process.argv.splice(2, 1)
}

/**
 * A script inside the unpacked runtime tree, run the way node would run it: a
 * bundled helper (placeholder on disk) or JS shipped as a file (the Codex and Pi
 * ACP adapters). Nothing outside the tree is ever run this way.
 */
function runtimeScript(arg: string): boolean {
  if (!path.isAbsolute(arg) || !/\.(c|m)?js$/.test(arg)) return false
  const rel = path.relative(runtimeRoot, arg)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false
  return bundledModule(arg) !== null || fs.existsSync(arg)
}

const first = userArgs[0]
const LITE = new Set(['tools', 'add', 'tasks', 'done', 'recall', 'projects', 'sessions', 'start', 'guide', 'peers', 'trigger-check'])

if (first === '__selftest') {
  const { runSelftest } = await import('./selftest.js')
  process.exit(await runSelftest())
} else if (first === '__plugin-check') {
  const { runPluginLoadCheck } = await import('../core/plugins/plugin-load-check.js')
  process.exit(await runPluginLoadCheck(userArgs.slice(1)))
} else if (first === '__engine-env') {
  const { engineEnvLines } = await import('../lib/server-engine-env.js')
  for (const line of await engineEnvLines(process.execPath)) console.log(line)
  process.exit(0)
} else if (first === '__session-host-approve') {
  const { runSessionHostApprove } = await import('../providers/session-host-approve.js')
  process.exit(await runSessionHostApprove(userArgs.slice(1)))
} else if (first === '__service-launcher-script') {
  const { runServeLauncherScript } = await import('../providers/serve-launcher-script-cli.js')
  process.exit(runServeLauncherScript(userArgs.slice(1)))
} else if (first === '--wait-matcher') {
  // The daemon this file runs as starts it again as wait_for's matcher (host-exec-matcher.ts):
  // `<file> --wait-matcher`, the way a daemon binary is started for it.
  const { runWaitMatcher } = await import('../providers/host-exec-matcher.js')
  await runWaitMatcher()
  process.exit(0)
} else if (first === '--archive-worker') {
  // The same way: the low-priority half of a session history archive pass (transcript-archive-worker.ts).
  const { runArchiveWorker } = await import('../providers/transcript-archive-worker.js')
  await runArchiveWorker()
  process.exit(0)
} else if (first === '__daemon' || first === '--start' || first === '--stop' || first === '--status' || first === '--service' || first === '--prewarm-folds') {
  // The daemon reads its own argv (`--start`, `--stop`, `--status`, `--service`, `--prewarm-folds`, `--version`).
  // Its lifecycle flags also work bare (no CLI meaning as a first word), so the file stands in
  // for a daemon binary wherever one is started and checked that way: the daemon service
  // install, and a remote host's daemon slot (`<dir>/daemon-linux-<arch> --start`, then
  // `--status`, and a remote update's `--prewarm-folds`), which a compiled Mac fills with the host's own walnut file. `--version`
  // stays the CLI's; the daemon's own is `walnut __daemon --version`.
  if (first === '__daemon') process.argv.splice(2, 1)
  // Before the service decides its role: the leader's and the follower's env are built from this one.
  ;(await import('../lib/account-env.js')).fillAccountEnv(process.env)
  if (process.argv[2] === '--service') (await import('../providers/daemon-service-dir-move.js')).applyServiceStartDir(process.env)
  // The launcher's `--service`: the host's one Walnut service, as the follower or the leader, when
  // its mode file says so (service-entry.ts reads it and the spec before anything else loads; the
  // start hooks run first, service-start-hooks.ts), else the daemon.
  const service = process.argv[2] === '--service' ? await (await import('./service-start-hooks.js')).prepareServiceStart(process.env, process.execPath) : null
  if (process.argv[2] === '--service') await (await import('./service-entry.js')).endUnfitHandover(service?.kind ?? null)
  if (service?.kind === 'daemon' && !service.quiet) process.stderr.write(`walnut --service: running as the session daemon (${service.why})\n`)
  const loadRuntime = () => import('../providers/daemon-standalone.js')
  if (service?.kind === 'serve') await (await import('./service-entry.js')).runHostService(service, loadRuntime, runtimeRoot)
  else if (service?.kind === 'lead') await (await import('./service-entry.js')).runLeaderService(service, loadRuntime, runtimeRoot)
  else await (await loadRuntime()).runDaemonProcess()
} else if (first === 'walnut' || first === 'wn') {
  // The daemon copies this file as its shim core and its PATH shim runs `<copy> walnut <args>`.
  const { runWalnutCli } = await import('../providers/wn-cli.js')
  process.exit(await runWalnutCli(userArgs.slice(1), () => import('../providers/daemon-service-cli.js')))
} else if (first !== undefined && runtimeScript(first)) {
  // As under node: argv[1] is the program's own path, its arguments follow.
  process.argv.splice(1, 2, first)
  await (bundledModule(first)?.() ?? import(pathToFileURL(first).href))
} else {
  const sub = userArgs.find((a) => !a.startsWith('-'))
  const fast = process.env.WALNUT_CLI_DIRECT !== '1'
    && ((sub !== undefined && LITE.has(sub)) || (!sub && (userArgs.includes('--version') || userArgs.includes('-V'))))
  if (fast) await import('../cli-fast.js')
  else {
    // A server this file runs can run its daemon in its own process (in-process-daemon.ts): it
    // takes the daemon this file carries, the build `walnut __daemon` runs.
    ;(await import('../providers/in-process-daemon.js')).provideDaemonRuntime(() => import('../providers/daemon-standalone.js'))
    await import('../cli.js')
  }
}
