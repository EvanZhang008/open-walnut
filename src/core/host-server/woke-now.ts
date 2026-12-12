/**
 * This machine's label while it just woke (within WAKE_GRACE_MS of its last wake), else null: read
 * when a host server view is shown (status-unanswered.ts withWakeWords), never stored in it, so
 * "just woke" is said only while it is true.
 */
import { lastHostWakeAt, WAKE_GRACE_MS } from '../../providers/daemon-reconnect-cause.js'
import { thisMachineLabel } from '../own-machine.js'

export function wokeLabelNow(now: number = Date.now()): string | null {
  const at = lastHostWakeAt()
  return at > 0 && now - at < WAKE_GRACE_MS ? thisMachineLabel() : null
}
