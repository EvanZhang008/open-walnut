/**
 * The rehearsal's `ps` under the sandbox (<root>/psbin/ps runs it): `bun ps-client.ts <socket> [ps args...]`. Sends the args and
 * LC_ALL, LANG, TZ, COLUMNS to the ps broker (ps-broker.ts, outside the sandbox), writes back its stdout and stderr, exits with
 * ps's code. No broker: a clear line on stderr and exit 1; /bin/ps is never run here (mac-ps-broker.ts says why).
 * `bun ps-client.ts --install <root>` writes <root>/psbin/ps (and links <root>/bin/ps): both prepare.sh run it.
 */
import { installPsClient, runPsClient } from '../../mac-ps-broker.js'

const [socket, ...argv] = process.argv.slice(2)
if (socket === '--install') {
  // prepare.sh (outside the sandbox): write <root>/psbin/ps from the one source of its text (mac-ps-broker.ts psClientScript).
  try { console.log(`ps-client: wrote ${installPsClient(argv[0] ?? '')}`) } catch (err) { console.error(`ps-client: ${(err as Error).message}`); process.exitCode = 1 }
} else if (!socket || !socket.startsWith('/')) {
  process.stderr.write('usage: ps-client.ts <the ps broker\'s socket> [ps args...]\n')
  process.exitCode = 1
} else {
  process.exitCode = await runPsClient(socket, argv, process.env, process.stdout, process.stderr)
}
