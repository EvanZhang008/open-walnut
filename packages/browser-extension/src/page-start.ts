/**
 * The page script's first question to the background (`page-init`), asked until it is answered.
 * Until then the script is off: it draws nothing and refuses every fill. It asked once, so one
 * question lost left the page off until the person loaded it again, while the popup's Fill said
 * "No login form found on this page" of a page with one. Safari drops the messages to a background
 * page that is unloaded while it still loads (WebKit bug 333771), and on 2026-12-22 the popup's
 * Fill filled nothing on a tab of the user's Safari until that tab was loaded again.
 */

/** When it asks again after a question that came to nothing. */
export const ASK_AGAIN_MS = [1000, 4000, 15_000]
/** A question with no answer in this long counts as lost (its promise may never settle); a late answer still counts. */
export const LOST_MS = 5000

/**
 * `ask` until `answered` says its answer is one, at the times of ASK_AGAIN_MS, while `live`. Each
 * call of what this returns asks at once and takes over the asking (the page came back from the
 * back/forward cache; the person wants something of the page now): it resolves once that first
 * question settled. An answer to an older question starts the page too, but never after a newer one's.
 */
export function pageStarter<R>(ask: () => Promise<R>, answered: (r: R) => boolean, onAnswer: (r: R) => void, live: () => boolean): () => Promise<void> {
  let round = 0
  let startedBy = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    const mine = ++round
    clearTimeout(timer)
    const go = async (n: number): Promise<void> => {
      let went = false
      const again = () => {
        if (went || mine !== round || startedBy >= mine) return
        went = true
        if (n < ASK_AGAIN_MS.length && live()) timer = setTimeout(() => void go(n + 1), ASK_AGAIN_MS[n])
      }
      const lost = setTimeout(again, LOST_MS)
      const r = await ask()
      clearTimeout(lost)
      if (!answered(r)) { again(); return }
      if (startedBy >= mine) return
      startedBy = mine
      if (mine === round) clearTimeout(timer)
      onAnswer(r)
    }
    return go(0)
  }
}
