/**
 * Task pods whose own Walnut server is being brought up to date by itself, a few at a time: each draws
 * tens of MB over the leader's uplink, and pods that opened together come due together (docs/reference/kubernetes-pods.md).
 * The rest wait on the build they run, which goes on serving.
 */
export const POD_UPDATES_AT_ONCE = 3
/** How long one that got no turn waits before it asks again. */
export const POD_UPDATE_WAIT_MS = 2 * 60_000
export const POD_UPDATE_WHY = `${POD_UPDATES_AT_ONCE} other task pods are being updated; this one waits its turn`

let going = 0

/** A turn's end, to call once however the update ended; null: none is free. Any other machine never waits. */
export function takePodUpdateTurn(host: string): (() => void) | null {
  if (!/^pod-/.test(host)) return () => {}
  if (going >= POD_UPDATES_AT_ONCE) return null
  going++
  let ended = false
  return () => { if (!ended) { ended = true; going-- } }
}
