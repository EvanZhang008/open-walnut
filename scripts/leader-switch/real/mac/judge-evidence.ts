/**
 * After the operator's cleanup (design/mac-step-commands.md C1, C2): judge what the Mac looked like before and after.
 *
 *   bun scripts/leader-switch/real/mac/judge-evidence.ts <evidence dir> [--production-update <deploy shape>] [--known-written <globs>] [--task <the rehearsal's task id>]
 *
 * Prints PASS or FAIL per check, NOTE for what a person reads (the sandbox denials of processes outside the run's pid list: written to unattributed.txt, never a finding), VOID when a deploy of the Mac's production happened (exit 4, never a pass, never run again), exit 1 on a
 * failure, 0 when all passed. The dir holds the operator's saved outputs (preflight.txt = gate.sh before, post.txt = gate.sh
 * after the cleanup, cleanup.txt, written-since.txt, selftest.txt) and the driver's (tunnels.txt, nat.txt, procs-during.txt).
 */
import fs from 'node:fs'
import path from 'node:path'
import { judgeMacEvidence, unattributedLines, type EvidenceFiles } from '../../mac-evidence.js'
import { parseDeployShape } from '../../mac-judge.js'
import { macKnownPatterns } from '../../mac-written.js'

const args = process.argv.slice(2)
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
const dir = args.find((a) => !a.startsWith('--') && a !== flag('--production-update') && a !== flag('--known-written') && a !== flag('--task'))
if (!dir || !fs.existsSync(dir)) { console.error('usage: judge-evidence.ts <evidence dir> [--production-update <file>] [--known-written <file>] [--task <id>]'); process.exit(2) }
const files: EvidenceFiles = {}
for (const n of ['preflight.txt', 'post.txt', 'cleanup.txt', 'written-since.txt', 'selftest.txt', 'sandbox-denials.txt', 'tunnels.txt', 'nat.txt', 'operator-steps.txt']) {
  try { files[n] = fs.readFileSync(path.join(dir, n), 'utf8') } catch { /* absent */ }
}
const during = (() => { try { return fs.readFileSync(path.join(dir, 'procs-changed.txt'), 'utf8') } catch { return null } })()
const pu = flag('--production-update')
const kw = flag('--known-written')
const task = flag('--task')
const checks = judgeMacEvidence(files, { deploy: pu ? parseDeployShape(fs.readFileSync(pu, 'utf8')) : null, known: kw ? macKnownPatterns(fs.readFileSync(kw, 'utf8')) : [], during: during ? [during] : [], ...(task ? { task } : {}) })
// The unattributed denials, for a person to read (never a finding): written next to the other evidence.
const unattributed = files['sandbox-denials.txt'] !== undefined ? unattributedLines(files['sandbox-denials.txt']) : []
if (unattributed.length) fs.writeFileSync(path.join(dir, 'unattributed.txt'), `${unattributed.join('\n')}\n`, { mode: 0o600 })
// Every file the operator's known-written list (not the pipeline's own folders) took as another program's (known-by-list.txt), for a person to read.
// And every file in a per-user temp folder (in-temp.txt), neither known nor a finding.
for (const c of checks) if (c.files?.length && c.filesFile) fs.writeFileSync(path.join(dir, c.filesFile), `${c.files.join('\n')}\n`, { mode: 0o600 })
let failed = 0
let voided = 0
for (const c of checks) {
  console.log(c.note ? `NOTE  ${c.name}` : `${c.ok ? 'PASS' : c.void ? 'VOID' : 'FAIL'}  ${c.name}  (${c.detail})`)
  if (!c.ok) { if (c.void) voided++; else failed++ }
}
process.exit(failed ? 1 : voided ? 4 : 0)
