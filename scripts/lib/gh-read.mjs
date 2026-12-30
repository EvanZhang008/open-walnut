/**
 * One read of GitHub through `gh`, tried again after a failure: gh-retry.sh for a script. The same settings
 * (GH_RETRY_TRIES, 5; GH_RETRY_SECS, 10, times the try), and any failure counts: GitHub's own (a 502 now and
 * then) comes in too many words to name, and a real "no" only takes longer. Reads only: a write whose answer
 * was lost may have been done. Of a try that failed nothing is kept: `gh api` prints an error's body to stdout.
 */
import { execFileSync } from 'node:child_process'

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** What `gh <args>` printed. A download must overwrite (`--clobber`). */
export function ghRead(args) {
  const tries = Number(process.env.GH_RETRY_TRIES || 5)
  const seconds = Number(process.env.GH_RETRY_SECS || 10)
  for (let i = 1; ; i++) {
    try {
      return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 256 << 20 })
    } catch (err) {
      if (i >= tries) throw new Error(`gh ${args.slice(0, 3).join(' ')} failed ${i} times (exit ${err?.status ?? err?.code})`, { cause: err })
      process.stderr.write(`gh ${args.slice(0, 3).join(' ')}: try ${i} of ${tries} failed (exit ${err?.status ?? err?.code}), again in ${seconds * i} s\n`)
      pause(seconds * i * 1000)
    }
  }
}
