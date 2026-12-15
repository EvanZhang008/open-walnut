/**
 * A dial waited for at most so long: its own module over link.ts, so a test that stands in for
 * link() (vi.mock of link.js) bounds the same stand-in.
 */
import type { DaemonConnection } from '../../providers/daemon-connection.js'
import { markLinkFailure } from '../../providers/link-failure.js'
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js'
import { link } from './link.js'

/** linkWithin's wait ran out: the dial may still come up, nothing was sent. */
export class LinkWaitTimeout extends Error {
  constructor(host: string, ms: number) {
    super(`no link to ${host} within ${Math.round(ms / 1000)} s`)
    this.name = 'LinkWaitTimeout'
  }
}

/**
 * link(host), waited for at most `ms`. The wait running out is the link failure it is, `no-link`
 * (providers/link-failure.ts): nothing was sent, so a caller that logs it is told once per host
 * outage, and a route answers it as the host away. A dial still running goes on in the pool,
 * its late failure kept there. `late` makes the caller's own error for the wait running out (tagged
 * the same); else it is a LinkWaitTimeout. Every caller that bounds a dial waits here, never in a race of
 * its own (2026-12-15: the spawn pre-flight's own "cwd check timed out" was no link failure, and
 * each try of a send to a host that was away warned again, 165 in a day; a log.spike alarm).
 * Ratchet: tests/core/hosts/link-within-ratchet.test.ts.
 */
export async function linkWithin(host: string, ms: number, late?: () => Error): Promise<DaemonConnection> {
  const dial = link(host)
  dial.catch(() => { /* the pool keeps the failure */ })
  let timer: AwakeTimer | undefined
  try {
    return await Promise.race([
      dial,
      new Promise<never>((_, reject) => {
        // Counted awake (lib/awake-deadline.ts): a dial begun before this machine slept keeps its time.
        timer = setAwakeTimeout(() => reject(markLinkFailure(late ? late() : new LinkWaitTimeout(host, ms), 'no-link')), ms).unref()
      }),
    ])
  } finally {
    timer?.clear()
  }
}
