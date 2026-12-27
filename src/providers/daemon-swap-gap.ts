/**
 * How long a host's commands were refused over a swap of its Walnut server: from the old runtime's
 * first refusal (its drain) to the next one's open door. The old one keeps the time in
 * `<daemon dir>/refused-since`, the next one reads and removes it once it serves and says the span in
 * its start line, so real updates can be compared (docs/reference/production-server.md).
 */
import fs from 'node:fs'
import path from 'node:path'

export const REFUSED_SINCE_NAME = 'refused-since'
/** An older mark belongs to a swap no server came back from: no span is said, and a new drain writes its own time. */
export const REFUSED_SINCE_KEEP_MS = 10 * 60_000

function read(file: string, now: number): number | null {
  try {
    const at = Number(fs.readFileSync(file, 'utf-8').trim())
    return Number.isSafeInteger(at) && at > 0 && at <= now && now - at < REFUSED_SINCE_KEEP_MS ? at : null
  } catch { return null }
}

/** This runtime refuses commands from now on; the drain's time stands when its stop says so again. `noteDiskWrite`: the server's ledger of writes. */
export function noteRefusedSince(dir: string, noteDiskWrite?: (file: string, bytes: number) => void, now = Date.now()): void {
  const file = path.join(dir, REFUSED_SINCE_NAME)
  if (read(file, now) !== null) return
  const text = String(now)
  try { fs.writeFileSync(file, text, { mode: 0o600 }) } catch { return /* a measure only */ }
  if (noteDiskWrite) noteDiskWrite(file, text.length)
}

/** The swap did not happen: this runtime takes commands again. */
export function clearRefusedSince(dir: string): void {
  try { fs.unlinkSync(path.join(dir, REFUSED_SINCE_NAME)) } catch { /* none */ }
}

/** The span a runtime that serves now ended, in ms; null when no swap came before it. */
export function takeRefusedMs(dir: string, now = Date.now()): number | null {
  const at = read(path.join(dir, REFUSED_SINCE_NAME), now)
  clearRefusedSince(dir)
  return at === null ? null : now - at
}
