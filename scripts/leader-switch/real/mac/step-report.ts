/**
 * What a step's saved output says, in fixed words (mac-step-report.ts): the sheet's F1, F2, S3 and S5 print this instead of the output.
 *
 *   step-report.ts freeze <the saved deploy-freeze.sh output> <the deploy queue's runner.log> --run <run id>
 *   step-report.ts selftest <the saved prepare.sh output>
 *   step-report.ts ssh <the saved ssh master output>
 *
 * Imports only from this repository: F1 runs it from the Mac's production checkout. An error is one code (mac-codes.ts), exit 2.
 */
import fs from 'node:fs'
import { CodedError, errorCodeOf } from '../../mac-codes.js'
import { freezeReport, selftestReport, sshState } from '../../mac-step-report.js'

/** The last line of a log, from its last 64 KB; null when there is no such file. */
function lastLine(file: string): string | null {
  let fd: number
  try { fd = fs.openSync(file, 'r') } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err }
  try {
    const size = fs.fstatSync(fd).size
    const buf = Buffer.alloc(Math.min(size, 65_536))
    fs.readSync(fd, buf, 0, buf.length, size - buf.length)
    return buf.toString('utf8').trimEnd().split('\n').pop() ?? ''
  } finally { fs.closeSync(fd) }
}

try {
  const [kind, file, log, flag, run] = process.argv.slice(2)
  if (kind === 'freeze' && file && log && flag === '--run' && /^[0-9a-f]{6}$/.test(run ?? '')) {
    console.log(freezeReport(fs.readFileSync(file, 'utf8'), lastLine(log), run!).join('\n'))
  } else if (kind === 'selftest' && file) {
    const r = selftestReport(fs.readFileSync(file, 'utf8'))
    console.log(r.lines.join('\n'))
    process.exitCode = r.ok ? 0 : 1
  } else if (kind === 'ssh' && file) console.log(`ssh: ${sshState(fs.readFileSync(file, 'utf8'))}`)
  else throw new CodedError('bad-arguments', 'usage')
} catch (err) {
  console.log(`step-report: error ${errorCodeOf(err)}`)
  process.exitCode = 2
}
