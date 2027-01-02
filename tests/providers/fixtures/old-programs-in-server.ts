/**
 * Run by tests/providers/old-programs-e2e.test.ts with bun: a process that holds two runtimes inside it, as a cloud
 * companion's server does (its own sessions' in WALNUT_DAEMON_DIR, the paired Walnut's in the dir named by argv[2]).
 * Prints the door's port of each on one line of JSON, then serves until it is killed.
 * MACHINE SAFETY: the test's temp dirs only.
 */
import fs from 'node:fs'
import path from 'node:path'

const { startInProcessDaemon } = await import('../../../src/providers/in-process-daemon.ts')
const dir = process.env.WALNUT_DAEMON_DIR!
const beside = process.argv[2]!
const port = (d: string) => Number(fs.readFileSync(path.join(d, 'daemon.port'), 'utf8'))
await startInProcessDaemon({ dir, env: { ...process.env } })
await startInProcessDaemon({ dir: beside, env: { ...process.env, WALNUT_DAEMON_DIR: beside, WALNUT_STREAMS_DIR: `${beside}-streams` }, beside: true })
console.log(JSON.stringify({ main: port(dir), beside: port(beside) }))
setInterval(() => {}, 60_000)
