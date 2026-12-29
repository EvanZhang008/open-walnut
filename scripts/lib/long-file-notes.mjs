/**
 * Says, while a tier runs, which test file has run long and what its last failed try said. A leg of
 * CI is cut at its job limit and then has no report: on 2026-12-29 one file took 19 minutes where it
 * takes four, and nothing in the log named it, its test or its error (the servers it starts write
 * their logs elsewhere). Told by scripts/lib/file-errors-reporter.mjs; written to stderr.
 */
export const LONG_FILE_MS = 5 * 60_000

export class LongFileNotes {
  constructor({ now = Date.now, write = (line) => process.stderr.write(`${line}\n`), longMs = Number(process.env.WALNUT_LONG_FILE_MS) || LONG_FILE_MS } = {}) {
    this.now = now
    this.write = write
    this.longMs = longMs
    /** file -> { since, said, test, error } of each file that runs now. */
    this.running = new Map()
  }

  started(file) {
    this.running.set(file, { since: this.now(), said: 0, test: null, error: null })
    this.timer ??= setInterval(() => this.look(), this.longMs / 5)
    this.timer.unref?.()
  }

  test(file, name) {
    const f = this.running.get(file)
    if (f) f.test = name
  }

  /** A try that failed, also one that is tried again: the report keeps the last try alone. */
  failedTry(file, name, message) {
    const f = this.running.get(file)
    if (f) f.error = `"${name}": ${message.split('\n')[0].slice(0, 300)}`
  }

  ended(file) {
    const f = this.running.get(file)
    this.running.delete(file)
    if (f?.said) this.write(`[long file] ${file} ended after ${Math.round((this.now() - f.since) / 1000)} s`)
    if (!this.running.size) { clearInterval(this.timer); this.timer = undefined }
  }

  /** One line for each further `longMs` a file has run. */
  look() {
    for (const [file, f] of this.running) {
      const times = Math.floor((this.now() - f.since) / this.longMs)
      if (times <= f.said) continue
      f.said = times
      this.write(`[long file] ${file} has run ${Math.round((this.now() - f.since) / 1000)} s${f.test ? `, now in "${f.test}"` : ''}${f.error ? `; last failed try ${f.error}` : ''}`)
    }
  }
}
