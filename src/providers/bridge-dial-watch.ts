/**
 * A host answers bridge.configure with the state of its bridge at that instant, and a push that
 * just made it dial always answers "not connected": the dial is a moment old. That answer is
 * "dialing", not "down", so it is asked once more after the dial has had its time, and only a
 * bridge still not connected then is down (a warning, a cross on the host's row).
 *
 * Why: every new host's first push starts its first dial. Read as down, each one logged a warning
 * and showed no bridge until the 5-minute tick, and a batch of new hosts read as an outage.
 *
 * An answer "connected" ends the wait, and so does the link closing (the next one starts afresh).
 */

/** Longer than the host's own dial timeout (BRIDGE_DIAL_TIMEOUT_MS, 20 s), so the dial has ended either way. */
export const BRIDGE_DIAL_GRACE_MS = 25_000

let graceMs = BRIDGE_DIAL_GRACE_MS

/** Tests only: a shorter wait (null: the real one). */
export function _setBridgeDialGraceForTesting(ms: number | null): void {
  graceMs = ms ?? BRIDGE_DIAL_GRACE_MS
}

export class BridgeDialWatch {
  private timer: ReturnType<typeof setTimeout> | null = null
  private waited = false
  private dialed = ''

  /** `askAgain`: push the config once more, whose answer says whether the dial went through. */
  constructor(private readonly askAgain: () => void) {}

  /**
   * An enabled bridge answered "not connected": still dialing, or down. `dialed`: what the push
   * told it to dial with (address, token, name); a changed one makes the host dial anew.
   */
  notConnected(dialed: string): 'dialing' | 'down' {
    if (dialed !== this.dialed) this.clear()
    this.dialed = dialed
    if (this.waited) return 'down'
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null
        this.waited = true
        this.askAgain()
      }, graceMs)
      // Never keep the process alive for a bridge check.
      this.timer.unref?.()
    }
    return 'dialing'
  }

  /** Connected, turned off, or the link closed: the next "not connected" is a new dial. */
  clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.waited = false
  }
}
