// A module outside the cycles that imports their modules only when called, as the send path
// does (core/session-message-queue.ts sendMessageToSession: import('./sessions/engine-switch.js')).
export async function countLater(): Promise<number> {
  const { inFlightCount } = await import('./held-a.js')
  return inFlightCount()
}

export async function pairCountLater(): Promise<number> {
  const { pairCount } = await import('./held-pair-a.js')
  return pairCount()
}

export async function farCountLater(): Promise<number> {
  const { farCount } = await import('./held-far-mid.js')
  return farCount()
}

export async function waitLongLater(): Promise<number> {
  const { waitValue } = await import('./held-wait-long.js')
  return waitValue
}

export async function waitShortLater(): Promise<number> {
  const { waitValue } = await import('./held-wait-short.js')
  return waitValue
}
