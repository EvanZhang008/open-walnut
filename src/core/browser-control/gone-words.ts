/**
 * What `walnut browser status` and the browser_status op say when no browser lets agents in: a
 * browser the person disconnected or turned off a moment ago is named, so nobody waits for it, and
 * one that went quiet with agents still on (quit, or no window open) is named with when it last
 * reached Walnut, so nobody asks the person to turn on a switch that is on (hub.ts lastGone,
 * `gone` in GET /api/v1/browser/status).
 */
export interface GoneBrowser { label: string; at?: string; why: 'off' | 'disconnected' | 'quiet' }

/*
 * Words for a browser that went quiet. With `wakes` (browser-wake.ts wakeAvailable: a Mac, the
 * experiment on, a local Chrome-family browser with agents on) Walnut opens it by itself on the
 * next step, so the agent runs the step; without, the person opens it. The words that leave it to
 * the person live in this file only (the guard in tests/core/browser-control/browser-wake.test.ts).
 */
/**
 * Safari may be open all the same: on a very busy Mac its extension's background, which Safari runs
 * at the lowest priority between events (WebKit bug 334613, fixed with 334174), gets no time to reach Walnut. Seen
 * 2026-12-22 in Safari 27.3 at a load of 239 on 14 cores: gone for up to four minutes, back by
 * itself. Said only while it reached Walnut a short while ago: later it is closed, and the words end the tries.
 */
const BUSY_MAC_MS = 10 * 60_000
const BUSY_MAC = 'Safari may still be open: on a very busy Mac its extension gets no time for minutes and then comes back by itself. Try the step again for up to five minutes before you tell the user anything.'
const maybeBusy = (gone?: { label: string; at?: string | number }, now = Date.now()) =>
  !!gone?.at && /\bSafari\b/.test(gone.label) && now - new Date(gone.at).getTime() < BUSY_MAC_MS

/**
 * What Walnut opens by itself. It opens only Chrome-family browsers (browser-wake.ts candidate), so
 * when the one that went quiet is Safari or Firefox the words name what does open, never that one.
 */
const opens = (gone?: { label: string }, it = 'it') => gone && /\b(Safari|Firefox)\b/.test(gone.label)
  ? 'Walnut itself opens the Chrome-family browser that had agents on' : `Walnut opens ${it} by itself`

/** The agent's refusal when the browser went quiet (hub.ts); `gone` is that browser. */
export function quietError(wakes: boolean, gone?: { label: string; at?: string | number }): string {
  return 'The browser stopped reaching Walnut with agents still on: it was quit, or no window of it is open (closing a '
    + 'profile\'s last window stops its extensions). ' + (wakes
    ? `${opens(gone)} in the background on a browser step and waits for it; if a step still says this, tell the user in one line.`
    : 'It reconnects by itself once the person opens it; never open it yourself.') + (maybeBusy(gone) ? ` ${BUSY_MAC}` : '')
}

export function noBrowserLine(gone?: GoneBrowser, wakes = false): string {
  if (gone?.why === 'disconnected') return `Not connected: the person disconnected ${gone.label} from Walnut. Ask them to connect it again (the Walnut extension popup, Connect).`
  if (gone?.why === 'off') return `Not connected: the person turned agents off in ${gone.label} (the Walnut extension popup, Settings, "Let Walnut agents use this browser").`
  if (gone?.why === 'quiet') return `Not connected: ${gone.label} last reached Walnut${gone.at ? ` at ${gone.at}` : ''} with agents still on. The browser was quit or has no window open (closing its last window stops the extension); ${wakes ? `${opens(gone)} on the next browser step.` : 'it reconnects by itself once the person opens it.'}${maybeBusy(gone) ? ` ${BUSY_MAC}` : ''}`
  return 'No browser reaches Walnut now: the browser with the Walnut extension is closed or has no window open, or its agents switch is off (the extension popup, Settings).'
}

/** The next step for the agent, by why no browser is there. */
export function noBrowserNext(gone?: GoneBrowser, wakes = false): string {
  if (gone?.why === 'disconnected') return 'Ask the user to connect the Walnut extension again (its popup, Connect).'
  if (gone?.why === 'off') return 'Ask the user to turn on "Let Walnut agents use this browser" in the Walnut extension popup, Settings.'
  if (wakes) return `Just run the browser step: ${opens(gone, 'the browser')} in the background and waits for it. Only if that step still says it is not connected, tell the user in one line.`
  if (gone?.why === 'quiet' && maybeBusy(gone)) return `${BUSY_MAC} If it still says this then, tell the user in one line that Safari does not reach Walnut; never open it yourself.`
  if (gone?.why === 'quiet') return 'Tell the user in one line that their browser is closed (or has no window open) and the step waits until they open it; never open it yourself.'
  return 'Ask the user to open their browser, and turn on "Let Walnut agents use this browser" in the Walnut extension popup, Settings, if it is off.'
}
