/**
 * The ps broker of a Mac rehearsal (the sheet's S4b: a host_exec background job outside the sandbox, cwd <root>/run, the root's
 * own bun): `bun ps-broker.ts <root>`. Listens on <root>/run/ps.sock (0600) and runs /bin/ps for the sandboxed side, each request's
 * argv checked first (mac-ps-broker.ts judgePsArgv; a refused one is not run). Writes nothing but its socket and <root>/run/ps-broker.pid
 * (its pid, which run-pids.sh leaves out of the run's processes: it is not sandboxed); ends when the root is gone (the cleanup removes
 * it) or on SIGTERM (C1's host_exec_stop), and removes both then.
 */
import fs from 'node:fs'
import { psBrokerPidFile, psSocketOf, removeSocket, startPsBroker } from '../../mac-ps-broker.js'

const root = (process.argv[2] ?? '').replace(/\/+$/, '')
// The Mac's run roots (/private/tmp/wrb-<run>), or the fake Mac's B root on Linux (<folder>/b2b-real); never anything else.
if (!/^\/private\/tmp\/wrb-[0-9a-f]+$/.test(root) && !/^\/.+\/b2b-real$/.test(root)) { console.error(`ps-broker: refusing root '${root}'`); process.exit(2) }
if (!fs.existsSync(`${root}/run`)) { console.error(`ps-broker: ${root} is not a root of this rehearsal (no run folder)`); process.exit(2) }
const ps = '/bin/ps'
const socket = psSocketOf(root)
const b = await startPsBroker({ root, socket, ps, log: (s) => console.log(s) }).catch((err: Error) => { console.error(`ps-broker: ${err.message}`); process.exit(1) })
const pidFile = psBrokerPidFile(root)
fs.writeFileSync(pidFile, `${process.pid}\n`, { mode: 0o600 })
// The first signal closes (every open connection destroyed, the socket removed); a second one exits at once. On any exit both files go.
// Armed before the listening line: whoever reads that line may stop the broker at once (a signal before the handlers would kill it
// with both files left behind).
process.on('exit', () => { removeSocket(socket); removeSocket(pidFile) })
let signalled = false
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => { if (signalled) process.exit(1); signalled = true; void b.close() })
console.log(`ps-broker: listening on ${socket} (runs ${ps}, pid ${process.pid} in ${pidFile})`)
await b.closed
console.log('ps-broker: ended')
process.exit(0)
