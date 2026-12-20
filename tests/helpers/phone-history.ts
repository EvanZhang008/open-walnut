/**
 * The browser history the phone layer tests mount over (web/src/hooks/usePhoneOverlayHistory.ts):
 * a back or a go lands on a later timer turn, as a popstate on the window, as a browser's does.
 * `landing` counts the ones still to come, so a test waits until every one has landed (and the
 * store has nothing of its own still to do) instead of sleeping a fixed time: a 20 ms sleep read
 * history before an unwind that landed one timer turn after it, on a loaded host (2026-12-20,
 * phone-layer-keep-on-breakpoint.test.ts: "expected 3 to be 1").
 */

interface PopstateWindow { dispatchEvent(e: Event): boolean; Event: typeof Event }

export class FakeHistory {
  entries: unknown[] = [null]
  i = 0
  /** Backs and gos asked for whose popstate has not fired yet. */
  landing = 0
  constructor(private readonly win: PopstateWindow) {}
  get state(): unknown { return this.entries[this.i] }
  pushState(s: unknown): void { this.entries.splice(this.i + 1); this.entries.push(s); this.i += 1 }
  replaceState(s: unknown): void { this.entries[this.i] = s }
  back(): void { this.go(-1) }
  go(n: number): void {
    this.landing += 1
    setTimeout(() => {
      this.landing -= 1
      this.i = Math.max(0, Math.min(this.entries.length - 1, this.i + n))
      const ev = new this.win.Event('popstate')
      Object.defineProperty(ev, 'state', { value: this.state })
      this.win.dispatchEvent(ev)
    }, 0)
  }
}

/** One timer turn: what a back or go of FakeHistory lands on. */
export const nextTimerTurn = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/**
 * Run `fn` under React's act, then let every back, go and push it set off land, a timer turn at a
 * time, until `history` has none landing and the store says it is settled (a landing may ask for
 * the next: an unwind after a back).
 */
export async function settlePhoneLayers(
  act: (cb: () => Promise<void>) => Promise<unknown>,
  fn: () => void,
  history: FakeHistory,
  storeSettled: () => boolean,
): Promise<void> {
  await act(async () => { fn() })
  while (history.landing > 0 || !storeSettled()) await act(async () => { await nextTimerTurn() })
}
