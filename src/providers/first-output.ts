/**
 * When a new process's model begins to answer, for a side question that can wait for it.
 *
 * A side question carries the session's whole prompt. Anthropic's prompt cache can be read only once
 * the request that writes it has begun to answer, so one sent beside a process's very first request
 * finds no cache and writes the same prefix a second time, at the cache-write price. Sent after the
 * first line of output, it reads that prefix instead, at about a tenth of the input price.
 */

/** The longest a side question waits for the first output before it goes anyway. */
export const FIRST_OUTPUT_WAIT_MS = 20_000

/** The wait within an asker's own budget: at most a third of it, so the answer keeps its time. */
export function firstOutputWait(budgetMs: number): number {
  return Math.min(FIRST_OUTPUT_WAIT_MS, Math.floor(budgetMs / 3))
}

export class FirstOutput {
  /** Nothing is awaited until a process starts: a session attached again is asked at once. */
  private pending = false
  private waiters = new Set<() => void>()

  /** A new process: its first request is still to come. */
  expect(): void {
    this.pending = true
  }

  seen(): void {
    if (!this.pending) return
    this.pending = false
    for (const wake of [...this.waiters]) wake()
  }

  /** Undefined when there is nothing to wait for, so the caller goes on in the same tick. */
  wait(timeoutMs: number): Promise<void> | undefined {
    if (!this.pending) return undefined
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer)
        this.waiters.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, timeoutMs)
      timer.unref?.()
      this.waiters.add(wake)
    })
  }
}
