// What a take (harness.mjs) and the walk (walk.mjs) both use on a page of the app: the small tools that
// read and wait on it, and the check of the loop guard that says whether its sound was a test at all.

/** Reads and waits on a page of the app (`page`: a handle of cdp.mjs). */
export function pageTools(page) {
  const ev = (expr) => page.evaluate(expr).catch(() => null)
  /** Waits in the page until `expr` holds; false when it does not within `timeout`. */
  const until = (expr, timeout) => page.evaluate(`new Promise((ok) => { const t0 = Date.now(); const tick = () => { let v = false; try { v = !!(${expr}) } catch { /* not yet */ } if (v) ok(true); else if (Date.now() - t0 > ${timeout}) ok(false); else setTimeout(tick, 40) }; tick() })`).catch(() => false)
  const PHASE = `document.querySelector('[data-testid="voice-bar"]')?.getAttribute('data-phase')`
  return {
    ev, until,
    phase: () => ev(`${PHASE} ?? null`),
    reach: (phase, timeout) => until(`${PHASE} === ${JSON.stringify(phase)}`, timeout),
    leave: (phase, timeout) => until(`${PHASE} !== ${JSON.stringify(phase)}`, timeout),
    /** Every phase the voice bar had, with its time: [{ t, phase }]. */
    phases: async () => (await ev('window.__phases')) ?? [],
    /** The texts the page sent to the session. */
    sends: async () => (await ev('(window.__voiceSends ?? []).map((x) => typeof x?.message === "string" ? x.message : typeof x?.text === "string" ? x.text : null)')) ?? [],
    /** An event of the server, handed to the page through its own socket. */
    event: (name, data) => page.evaluate(`(() => { const ws = window.__capturedWs; if (!ws) throw new Error('No captured WebSocket'); ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: ${JSON.stringify(name)}, data: ${JSON.stringify(data)}, seq: Date.now() }) })) })()`),
  }
}

/**
 * Why the loop guard of a page (`window.__loopGuard`, app-init.js) says its sound was no test, or null:
 * a sound that missed the loop device, a microphone refused, the device's own voice asked for, sound on
 * the loop with headphones (`muted`), or none on it where `pieces` of speech were played.
 */
export function guardBroken(g, { muted, pieces }) {
  if (!g) return 'the loop guard could not be read'
  if (g.failed || g.refusedMics || g.speech) return `the loop guard: ${JSON.stringify(g)}`
  if (muted && g.onLoop !== 0) return `the loop guard: headphones, and a context of the page was on the loop device: ${JSON.stringify(g)}`
  if (!muted && g.onLoop === 0 && pieces > 0) return `the loop guard: sound was expected and no context was on the loop device: ${JSON.stringify(g)}`
  return null
}
