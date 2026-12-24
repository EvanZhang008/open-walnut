/**
 * The background stays loaded while the poll loop polls (agent.ts agentLoop: agents on, and
 * connected), in every browser, and only then.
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
 *   - BEAT_MS: three beats fit in the 30 s, so two lost ones still keep the page.
 *   - A page unloaded anyway (its process got no time for 30 s) comes back with BACK_ALARM, every
 *     30 s (the shortest period Safari and Chrome take).
 *   - Both end with the loop: with agents off or no Walnut connected the background is unloaded as
 *     before, and only the agent alarm (once a minute) loads it.
 *   - A connected Walnut that does not answer (down, or the machine is offline) is asked again every
 *     30 s at most, and the loop goes on polling, so the beat goes on too: agents on means the
 *     browser is ready the moment Walnut is back, as it always was in Chrome.
 *
 * tests/core/browser-control/extension-agent-alive.test.ts runs the loop against a background that
 * unloads the way Safari's does.
 */
import type { ExtApi } from './ext'

/** storage.session: when the loop last beat (session-keys.ts). */
export const BEAT_KEY = 'agentBeat'
/** How often the polling loop beats. */
export const BEAT_MS = 8000
/** The alarm that loads an unloaded background again while the loop should be polling. */
export const BACK_ALARM = 'walnut-agent-back'
export const BACK_MINUTES = 0.5

type BeatApi = {
  runtime: Pick<ExtApi['runtime'], 'getPlatformInfo'>
  storage: { session: Pick<ExtApi['storage']['session'], 'set'>; onChanged: Pick<ExtApi['storage']['onChanged'], 'addListener'> }
  alarms: Pick<ExtApi['alarms'], 'create' | 'clear' | 'onAlarm'>
}

/**
 * The background listens for storage changes: Safari wakes (and keeps) a background page only for
 * an event it has a listener for, so the beat's own listener is here, doing nothing. And for
 * BACK_ALARM, which starts `loop` again in a background that was unloaded while it polled. Once,
 * at the background's start.
 */
export function watchBeat(api: BeatApi, loop: () => unknown): void {
  api.storage.onChanged.addListener(() => undefined)
  api.alarms.onAlarm.addListener((a) => { if (a.name === BACK_ALARM) void loop() })
}

/** One beat: the event (a changed value, so it always fires) and Chrome's call. Never throws. */
export function beat(api: BeatApi): void {
  void Promise.resolve().then(() => api.storage.session.set({ [BEAT_KEY]: Date.now() })).catch(() => undefined)
  void Promise.resolve().then(() => api.runtime.getPlatformInfo()).catch(() => undefined)
}

/** The loop polls: it beats until `live` says it is no longer the running one. Its stop. */
export function startBeat(api: BeatApi, live: () => boolean): () => void {
  beat(api)
  void Promise.resolve().then(() => api.alarms.create(BACK_ALARM, { periodInMinutes: BACK_MINUTES })).catch(() => undefined)
  const t = setInterval(() => { if (live()) beat(api); else clearInterval(t) }, BEAT_MS)
  return () => clearInterval(t)
}

/**
 * The running loop ended because it should not poll (agents off, not connected): nothing loads the
 * background early any more. A loop that ended on a read that did not answer keeps the alarm: it
 * should be polling. It starts again by itself a few times (agent.ts UNREAD_AGAIN_MS), and the
 * alarm starts the next one within 30 s whatever came of those.
 */
export function endBeat(api: BeatApi): void {
  void Promise.resolve().then(() => api.alarms.clear?.(BACK_ALARM)).catch(() => undefined)
}
