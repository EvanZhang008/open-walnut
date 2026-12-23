/**
 * Whether the installed Walnut.app (bundle id com.local.walnut-desktop) runs now. The system-wide keys
 * are its own: this app registers one only while it does not run. Who watches it sets the source;
 * until one is set and has reported, the installed app counts as running, so every key stays off.
 */
type Report = (running: boolean) => void

let running = true
let current: symbol | null = null
const listeners = new Set<Report>()

/** `cb` hears the state now, then every change. Returns what ends that. */
export function onInstalledApp(cb: Report): () => void {
  listeners.add(cb)
  cb(running)
  return () => { listeners.delete(cb) }
}

/** `source` gets the function to report with, for as long as it is the last one set. */
export function setInstalledAppSource(source: (report: Report) => void): void {
  const mine = current = Symbol('source')
  source((now) => {
    if (current !== mine || now === running) return
    running = now
    for (const cb of listeners) cb(now)
  })
}
