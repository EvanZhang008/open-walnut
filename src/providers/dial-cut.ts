/**
 * A dial of a link with no SSH (a host network machine, the cloud box) that this machine's wake or
 * network change cuts, so it is made again at once on the network as it is now (daemon-connection.ts
 * dialNetHost, dialCloudTunnel; cutDialsAfterSignal runs on every signal, host-connect-action.ts).
 *
 * A dial begun before the signal waits on a path that may be gone: the forward port's upgrade waits
 * up to its 30 s, and the signal's redial (host-wake-signal.ts) only ran a pending backoff timer, never
 * an attempt in flight. 2026-12-14 18:27Z: a dial begun 0.6 s after a wake waited its whole 30 s
 * through two network changes, and the next dial came up 4 s later; at 17:33Z another waited 24 s.
 * A dial that began less than DIAL_CUT_MIN_AGE_MS before the signal is left alone: it already rides
 * what the signal saw. A host network dial cut after its forward port opened leaves the port: walnut-net
 * keeps one port per member (control op `forward` answers the same one again) and has no op to
 * release it, so the next dial reuses it.
 */

export const DIAL_CUT_MIN_AGE_MS = 1_000
/**
 * The most cuts one reconnect attempt takes: a network that flaps every few seconds would otherwise
 * cut every dial before it could finish, and the attempt would never fail, back off or say why.
 */
export const MAX_CUTS_PER_ATTEMPT = 2

/** The cut's own error: the reconnect attempt dials again at once instead of failing (runReconnectAttempt). */
export class DialCutError extends Error {
  constructor(host: string, public dialMs: number) {
    super(`the dial to ${host} began before this machine woke or its network changed, so Walnut dials it again now`)
    this.name = 'DialCutError'
  }
}

export interface DialCut {
  readonly startedAt: number
  /** Rejects with DialCutError once cut; never settles otherwise. */
  readonly cut: Promise<never>
  /** Cut it when it began DIAL_CUT_MIN_AGE_MS or more before `signalAt`; whether it was cut now. */
  cutIfBefore(signalAt: number): boolean
  /** `p`, or the cut's rejection when that comes first. */
  race<T>(p: Promise<T>): Promise<T>
}

export function openDialCut(host: string, now: () => number = Date.now): DialCut {
  const startedAt = now()
  let reject: (err: Error) => void = () => {}
  let cutDone = false
  const cut = new Promise<never>((_, r) => { reject = r })
  // Never an unhandled rejection: a cut nobody races is only a note.
  cut.catch(() => {})
  return {
    startedAt,
    cut,
    cutIfBefore(signalAt: number): boolean {
      if (cutDone || signalAt - startedAt < DIAL_CUT_MIN_AGE_MS) return false
      cutDone = true
      reject(new DialCutError(host, now() - startedAt))
      return true
    },
    race<T>(p: Promise<T>): Promise<T> {
      // The raced step's own later failure is nobody's once the cut won.
      p.catch(() => {})
      return Promise.race([p, cut])
    },
  }
}
