/**
 * Run by tests/providers/in-process-exit-flush.test.ts with bun: an in-process runtime logs an
 * error line and the server's process ends at once, the way its crash paths end it.
 *   exit:  process.exit(1) right after the line (web/server.ts uncaughtException, a rejection at boot).
 *   raw:   flushInProcessDaemonSync(), then an exit that runs no 'exit' listener, as a re-raised
 *          signal does (web/server.ts fatalSignal before its owner is armed); then, in a second
 *          runtime, the hook is gone once the runtime stopped.
 * The parent reads the daemon logs. MACHINE SAFETY: a temp root only; nothing is signalled.
 */
const MODE = process.argv[2]
const DIR = process.env.WALNUT_DAEMON_DIR!
const { startInProcessDaemon, stopInProcessDaemon, inProcessDaemonRuntime, flushInProcessDaemonSync } = await import('../../../src/providers/in-process-daemon.ts')
const exitListenersBefore = process.listenerCount('exit')
await startInProcessDaemon({ dir: DIR, env: { ...process.env } })
const runtime = inProcessDaemonRuntime()!
if (MODE === 'exit') {
  runtime.log('error', 'exit-flush-probe: crash')
  process.exit(1)
}
if (MODE === 'raw') {
  runtime.log('error', 'exit-flush-probe: signal')
  flushInProcessDaemonSync()
  const fs = await import('node:fs')
  const path = await import('node:path')
  const logs = fs.readdirSync(DIR).filter((n) => /^daemon-.*\.log$/.test(n) && !n.startsWith('daemon-exit-'))
  const onDisk = logs.some((n) => fs.readFileSync(path.join(DIR, n), 'utf8').includes('exit-flush-probe: signal'))
  const listenersWhileRunning = process.listenerCount('exit')
  await stopInProcessDaemon('exit-flush test')
  console.log(JSON.stringify({ onDisk, exitListenersBefore, listenersWhileRunning, listenersAfterStop: process.listenerCount('exit') }))
}
