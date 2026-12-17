/**
 * Playwright's Linux WebKit build has no MediaRecorder, so a spec that records the mic
 * cannot start a recording there: every scenario waited out its 90 s and failed on each
 * CI run (2026-11-01, mic-stall and stt-failure-recovery). macOS WebKit, the Mac app's
 * engine, has it: `walnut-dev webkit <spec>` runs them on the Mac.
 */
import { devices, type Page } from '@playwright/test'

export const NO_RECORDER = 'this WebKit build has no MediaRecorder (Linux): run it on the Mac, walnut-dev webkit'

export async function hasMediaRecorder(page: Page): Promise<boolean> {
  return page.evaluate(() => typeof MediaRecorder !== 'undefined')
}

/** The engine check every recording spec keeps, so it runs wherever the engine can record. */
export const ENGINE_CHECK = 'really runs in WebKit'

/**
 * Desktop Safari's user agent, marked as a voice test. Under automation the Mac's
 * silencer refuses a page's AudioContext in WebKit (it cannot send one to no output
 * device, and one on the speakers woke them at a person's Mac, 2026-11-08); a page
 * whose user agent ends with this mark keeps it, its output still sent through a gain
 * of zero. The synthetic microphone is an AudioContext, so every spec that records
 * uses this agent.
 */
/** Added after Safari's agent; a spec pins `devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK`. */
export const VOICE_TEST_UA_MARK = ' WalnutVoiceTest'
export const VOICE_TEST_USER_AGENT = `${devices['Desktop Safari'].userAgent}${VOICE_TEST_UA_MARK}`

/**
 * A stand-in MediaRecorder for an engine that has none (Playwright's Linux WebKit), so the mic
 * button is on the page and a press starts a take there. Only for a spec about the press and the
 * start (what is drawn, when the microphone is asked for): the take it records holds no sound, so
 * nothing about a recording is judged on it. An engine with its own recorder keeps its own.
 * The page says which it has in `__standInRecorder`.
 */
export async function useStandInRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { MediaRecorder?: unknown; __standInRecorder?: boolean }
    if (typeof win.MediaRecorder !== 'undefined') return
    type Handler = ((e: Event) => void) | null
    class StandInRecorder extends EventTarget {
      static isTypeSupported(): boolean { return true }
      state: 'inactive' | 'recording' = 'inactive'
      mimeType = 'audio/webm;codecs=opus'
      ondataavailable: Handler = null
      onstop: Handler = null
      onerror: Handler = null
      private timer: number | undefined
      constructor(readonly stream: MediaStream, options?: { mimeType?: string }) {
        super()
        if (options?.mimeType) this.mimeType = options.mimeType
      }
      private emit(type: 'dataavailable' | 'stop', init: Record<string, unknown> = {}): void {
        const e = Object.assign(new Event(type), init)
        this[`on${type}`]?.(e)
        this.dispatchEvent(e)
      }
      private part(): void { this.emit('dataavailable', { data: new Blob([new Uint8Array(256)], { type: this.mimeType }) }) }
      start(timeslice?: number): void {
        this.state = 'recording'
        if (timeslice) this.timer = window.setInterval(() => this.part(), timeslice)
      }
      requestData(): void { if (this.state === 'recording') this.part() }
      stop(): void {
        if (this.state === 'inactive') return
        window.clearInterval(this.timer)
        this.state = 'inactive'
        // As an engine does: the last part, then the stop event, after the call returns.
        window.setTimeout(() => { this.part(); this.emit('stop') }, 0)
      }
    }
    win.MediaRecorder = StandInRecorder
    win.__standInRecorder = true
  })
}
