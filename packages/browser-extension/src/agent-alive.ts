/**
 * The background stays loaded while the poll loop runs (agent.ts agentLoop), in every browser.
 *
 * 2026-12-22, the user's Safari 27.3: an agent's `open` never made a window. Safari unloads an
 * extension's background page 30 s after the last EVENT it delivered to it, and nothing the page
 * does itself counts: not a fetch in flight (the 25 s poll), not a timer, not an extension call
 * (`runtime.getPlatformInfo`, the keep-alive Chrome's service worker takes, is answered inside
 * the page's own process there). Read in a trace of the real browser: the page lived 30 s of
 * every minute (the agent alarm loaded it again), so half the time no poll was open
 * (`browser_not_connected`), and a command taken by the second poll of a life died with the page
 * (`browser_timeout`, nothing opened). The popup's own messages kept the page loaded, so passwords
 * worked all along.
 *
 *   - The beat is an event the page sends itself: a write to storage.session that changes a value
 *     fires `storage.onChanged` in the background, which is an event in Safari and Firefox and an
 *     extension call in Chrome. One beat for all three; `getPlatformInfo` stays beside it as the
 *     call Chrome's worker has always been kept by.
 *   - BEAT_MS is a third of the 30 s, so two late beats still keep the page.
 *   - A page that was unloaded anyway (its process got no time for 30 s) comes back with the agent
 *     alarm, every ALARM_MINUTES (30 s: the shortest period Safari and Chrome take).
 *
 * tests/core/browser-control/extension-agent-alive.test.ts runs the loop against a background that
 * unloads the way Safari's does.
 */
import type { ExtApi } from './ext'

/** storage.session: when the loop last beat (session-keys.ts). */
export const BEAT_KEY = 'agentBeat'
/** How often the running loop beats. */
export const BEAT_MS = 10_000
/** How long Safari (and Firefox) keep a background page with no event. */
export const UNLOAD_AFTER_MS = 30_000
/** The agent alarm's period: an unloaded background is back within it. */
export const ALARM_MINUTES = 0.5

type BeatApi = {
  runtime: Pick<ExtApi['runtime'], 'getPlatformInfo'>
  storage: { session: Pick<ExtApi['storage']['session'], 'set'>; onChanged: Pick<ExtApi['storage']['onChanged'], 'addListener'> }
}

let seen = 0
/** When the background last got its own beat back as an event (0: never). */
export const beatSeen = (): number => seen

/**
 * The background listens for its own beat: Safari wakes (and keeps) a background page only for
 * an event it has a listener for. Once, at the background's start.
 */
export function watchBeat(api: BeatApi): void {
  api.storage.onChanged.addListener((changes, area) => { if (area === 'session' && BEAT_KEY in changes) seen = Date.now() })
}

/** One beat: the event (a changed value, so it always fires) and Chrome's call. Never throws. */
export function beat(api: BeatApi, now = Date.now()): void {
  void Promise.resolve().then(() => api.storage.session.set({ [BEAT_KEY]: now })).catch(() => undefined)
  void Promise.resolve().then(() => api.runtime.getPlatformInfo()).catch(() => undefined)
}

/** Beats until `live` says the loop that started it is no longer the running one. */
export function startBeat(api: BeatApi, live: () => boolean): () => void {
  beat(api)
  const t = setInterval(() => { if (live()) beat(api); else clearInterval(t) }, BEAT_MS)
  return () => clearInterval(t)
}

export function _resetAliveForTesting(): void { seen = 0 }
