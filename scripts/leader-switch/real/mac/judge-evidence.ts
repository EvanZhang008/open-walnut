/**
 * After the operator's cleanup (the stage's sheet, C0 to C2): judge, ON the Mac, what the Mac looked like before and after.
 *
 *   bun <the Mac's production checkout>/scripts/leader-switch/real/mac/judge-evidence.ts <the Mac's evidence folder> [--production-update <deploy shape>] [--known-written <globs>] [--task <the rehearsal's task id>] [--run-ports <p,p,...|none>]
 *
 * The folder holds the operator's saved outputs on the Mac (preflight.txt = the GO gate, post.txt = gate.sh after the cleanup,
 * cleanup.txt, written-since.txt, selftest.txt, sandbox-denials.txt, operator-steps.txt) and what C0 copied out of the root (the agent's
 * full procs-changed.txt). Those files name the person's processes and files: they stay on the Mac. So does the whole report
 * (judge.txt, beside them, and the lists a person reads: unattributed.txt, known-by-list.txt, ...). What it prints, the only part that
 * leaves the Mac, is one line per check, `PASS|FAIL|VOID|NOTE  <the check's stable id>`, then `RESULT <...>`. `--run-ports`: the run's
 * tunnel ports, as the driver printed them (its tunnels.txt is on clouddev). Exit 1 on a failure, 4 on a VOID only, 0 when all passed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { judgeMacEvidence, unattributedLines, type EvidenceFiles } from '../../mac-evidence.js'
import { parseDeployShape } from '../../mac-judge.js'
import { macKnownPatterns } from '../../mac-written.js'

const args = process.argv.slice(2)
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
const dir = args.find((a, i) => !a.startsWith('--') && !['--production-update', '--known-written', '--task', '--run-ports'].includes(args[i - 1] ?? ''))
if (!dir || !fs.existsSync(dir)) { console.error('usage: judge-evidence.ts <evidence dir> [--production-update <file>] [--known-written <file>] [--task <id>] [--run-ports <p,p,...|none>]'); process.exit(2) }
const rp = flag('--run-ports')
if (rp !== undefined && !/^(none|\d+(,\d+)*)$/.test(rp)) { console.error('--run-ports is a comma list of port numbers, or none'); process.exit(2) }
const files: EvidenceFiles = {}
for (const n of ['preflight.txt', 'post.txt', 'cleanup.txt', 'written-since.txt', 'selftest.txt', 'sandbox-denials.txt', 'tunnels.txt', 'nat.txt', 'operator-steps.txt']) {
  try { files[n] = fs.readFileSync(path.join(dir, n), 'utf8') } catch { /* absent */ }
}
const during = (() => { try { return fs.readFileSync(path.join(dir, 'procs-changed.txt'), 'utf8') } catch { return null } })()
const pu = flag('--production-update')
const kw = flag('--known-written')
const task = flag('--task')
const checks = judgeMacEvidence(files, { deploy: pu ? parseDeployShape(fs.readFileSync(pu, 'utf8')) : null, known: kw ? macKnownPatterns(fs.readFileSync(kw, 'utf8')) : [], during: during ? [during] : [], ...(task ? { task } : {}), ...(rp !== undefined ? { runPorts: rp === 'none' ? [] : rp.split(',').map(Number) } : {}) })
// The unattributed denials, for a person to read (never a finding): written next to the other evidence.
const unattributed = files['sandbox-denials.txt'] !== undefined ? unattributedLines(files['sandbox-denials.txt']) : []
if (unattributed.length) fs.writeFileSync(path.join(dir, 'unattributed.txt'), `${unattributed.join('\n')}\n`, { mode: 0o600 })
// Every file the operator's known-written list (not the pipeline's own folders) took as another program's (known-by-list.txt), for a person to read.
// And every file in a per-user temp folder (in-temp.txt), neither known nor a finding.
for (const c of checks) if (c.files?.length && c.filesFile) fs.writeFileSync(path.join(dir, c.filesFile), `${c.files.join('\n')}\n`, { mode: 0o600 })
let failed = 0
let voided = 0
const report: string[] = []
const brief: string[] = []
for (const c of checks) {
  const status = c.note ? 'NOTE' : c.ok ? 'PASS' : c.void ? 'VOID' : 'FAIL'
  report.push(c.note ? `NOTE  ${c.name}` : `${status}  ${c.name}  (${c.detail})`)
  brief.push(`${status}  ${c.id}`)
  if (!c.ok) { if (c.void) voided++; else failed++ }
}
const result = `RESULT  ${failed ? 'FAIL' : voided ? 'VOID' : 'PASS'} (${checks.filter((c) => !c.note).length} checks, ${failed} failed, ${voided} void)`
// The whole report stays on the Mac, beside the files it judged.
fs.writeFileSync(path.join(dir, 'judge.txt'), `${[...report, result].join('\n')}\n`, { mode: 0o600 })
console.log([...brief, result, `the whole report: ${path.basename(dir)}/judge.txt on this Mac`].join('\n'))
process.exit(failed ? 1 : voided ? 4 : 0)
