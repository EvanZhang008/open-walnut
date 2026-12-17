/**
 * A process that starts the gated detached wrapper and then only waits, for
 * tests/helpers/detached-gate-probe.ts: the probe kills it (SIGKILL) and looks whether its wrapper
 * went. Usage: bun detached-gate-holder.ts <wrapper shell> <login shell> <dir>. It prints
 * `HOLDER <the wrapper's pid>` once the wrapper runs, and never tells it to go.
 */
import { startWrapper } from './detached-gate-probe.js'

const [wrapperShell, loginShell, dir] = process.argv.slice(2)
const child = startWrapper({ wrapperShell: wrapperShell!, loginShell: loginShell!, dir: dir!, gate: true })
child.stdin!.on('error', () => {})
child.once('spawn', () => { process.stdout.write(`HOLDER ${child.pid}\n`) })
// Stays until it is killed: the pipe to the wrapper is open as long as this process is.
setInterval(() => {}, 60_000)
