/**
 * S1 on the Mac, its second half: judge the gate's saved output there and print only the whitelisted facts (mac-gate-facts.ts), one
 * JSON object. The output file stays on the Mac (it is the Mac's whole process list); the JSON is what clouddev gets.
 *
 *   ROOT=<root> CD=<alias> OUT=<file on the Mac> <the text of gate.sh>     (host_exec: writes the gate's output to OUT, prints one line)
 *   bun <the Mac's production checkout>/scripts/leader-switch/real/mac/gate-facts.ts <OUT> [--task <the rehearsal's task id>] [--run <run id>]
 *
 * It runs from the production checkout with the account's bun, before anything of the run is staged, so it imports only from this
 * repository. Exit 0 with the JSON whatever the verdict (the verdict is in it); exit 2 when the file cannot be read.
 */
import fs from 'node:fs'
import { gateFactsOf } from '../../mac-gate-facts.js'

const args = process.argv.slice(2)
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
const file = args.find((a, i) => !a.startsWith('--') && !['--task', '--run'].includes(args[i - 1] ?? ''))
const usage = 'usage: gate-facts.ts <the gate output file on this Mac> [--task <id>] [--run <run id>]'
if (!file) { console.error(usage); process.exit(2) }
for (const f of ['--task', '--run']) if (args.includes(f) && (!flag(f) || flag(f)!.startsWith('--'))) { console.error(`${f} names nothing (${usage})`); process.exit(2) }
let raw = ''
try { raw = fs.readFileSync(file, 'utf8') } catch (err) { console.error(`gate-facts: ${(err as NodeJS.ErrnoException).code ?? 'unreadable'}: the gate output file could not be read`); process.exit(2) }
if (!/^@@ \S+\s*$/m.test(raw)) { console.error('gate-facts: the file holds no gate.sh output'); process.exit(2) }
console.log(JSON.stringify(gateFactsOf(raw, { ...(flag('--task') ? { task: flag('--task')! } : {}), ...(flag('--run') ? { run: flag('--run')! } : {}) })))
