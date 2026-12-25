/**
 * The self test's try of what a switch's stop asks (src/lib/home-processes.ts), under the sandbox, before anything leads: start a program
 * in a folder, list the folder's processes, and find it there with its command line (lsof, then ps). Run 3c7e5e met this step for the first time in the
 * switch back, where a refusal costs the whole run. `bun home-processes-check.ts <empty folder of the root>`, with the run's environment.
 * Prints `home-processes: ok` or why not, and lsof's own exit code and counts, never a path.
 */
import { spawn, spawnSync } from 'node:child_process'
import { processesInFolders } from '../../../../src/lib/home-processes.js'
import { lsofProgram } from '../../../../src/utils/lsof-program.js'

const dir = process.argv[2] ?? ''
if (!dir.startsWith('/')) { console.error('usage: home-processes-check.ts <folder>'); process.exit(2) }
const raw = spawnSync(lsofProgram(process.env, 'darwin'), ['-a', '-d', 'cwd', '-u', String(process.getuid!()), '-Fpcn'], { encoding: 'utf8', maxBuffer: 16 << 20, timeout: 20_000 })
console.log(`home-processes: lsof exits ${raw.status ?? raw.signal ?? raw.error?.message}, ${raw.stdout?.match(/^p\d+$/gm)?.length ?? 0} processes, ${raw.stderr?.split('\n').filter(Boolean).length ?? 0} lines on stderr`)
// Ends by itself: the self test signals no process.
const child = spawn('/bin/sleep', ['20'], { cwd: dir, stdio: 'ignore' })
child.unref()
await new Promise((r) => setTimeout(r, 300))
try {
  const found = await processesInFolders([dir])
  // Not told their folder: other processes of the account, outside the sandbox too. The stop passes over them unless a session's.
  console.log(`home-processes: ${found.filter((p) => p.unread).length} process(es) of the account whose folder lsof did not say`)
  const here = found.filter((p) => !p.unread)
  const it = here.find((p) => p.pid === child.pid)
  if (here.length === 1 && it && /sleep 20/.test(it.args)) console.log('home-processes: ok')
  else console.log(`home-processes: found ${here.length} process(es), the one started ${it ? `named "${it.args.slice(0, 40)}"` : 'not among them'}`)
} catch (err) { console.log(`home-processes: ${(err as Error).message.slice(0, 300)}`) }
process.exit(0)
