/**
 * S1 on the Mac, its second half: judge the gate's saved output there and print only the whitelisted facts (mac-gate-facts.ts), one
 * JSON object. The output file stays on the Mac (it is the Mac's whole process list); the JSON is what clouddev gets.
 *
 *   ROOT=<root> CD=<alias> OUT=<file on the Mac> <the text of gate.sh>     (host_exec: writes the gate's output to OUT, prints one line)
 *   bun <the Mac's production checkout>/scripts/leader-switch/real/mac/gate-facts.ts <OUT> [--task <the rehearsal's task id>] [--run <run id>]
 *
 * `--run`: the gate's root must be exactly that run's; without it, only the first gate's placeholder (wrb-none) passes.
 * It runs from the production checkout with the account's bun, before anything of the run is staged, so it imports only from this
 * repository. Exit 0 with the JSON whatever the verdict (the verdict is in it). Any error is one line, `gate-facts: error <code>`
 * (mac-codes.ts), exit 2: never its text, never a key outside the whitelist.
 */
import fs from 'node:fs'
import { CodedError, errorCodeOf } from '../../mac-codes.js'
import { gateFactsOf, keysOutsideWhitelist, RUN_ID } from '../../mac-gate-facts.js'

try {
  const args = process.argv.slice(2)
  const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
  const file = args.find((a, i) => !a.startsWith('--') && !['--task', '--run'].includes(args[i - 1] ?? ''))
  for (const f of ['--task', '--run']) if (args.includes(f) && (!flag(f) || flag(f)!.startsWith('--'))) throw new CodedError('bad-arguments', `${f} names nothing`)
  if (!file || (flag('--run') !== undefined && !RUN_ID.test(flag('--run')!))) throw new CodedError('bad-arguments', 'usage')
  const raw = fs.readFileSync(file, 'utf8')
  if (!/^@@ \S+\s*$/m.test(raw)) throw new CodedError('gate-unreadable', 'the file holds no gate.sh output')
  const facts = gateFactsOf(raw, { ...(flag('--task') ? { task: flag('--task')! } : {}), ...(flag('--run') ? { run: flag('--run')! } : {}) })
  // Filtered again at the moment of printing: a key a later change adds stops here, not on clouddev.
  if (keysOutsideWhitelist(facts).length) throw new CodedError('not-whitelisted', 'a key outside the whitelist')
  console.log(JSON.stringify(facts))
} catch (err) {
  console.log(`gate-facts: error ${errorCodeOf(err)}`)
  process.exitCode = 2
}
