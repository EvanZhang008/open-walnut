/**
 * A message is never held back because its session is compacting (2026-12-13, the VP from the daily
 * audit: one of the user's messages took 165 s to be answered while the session auto-compacted).
 * Read at the source: Walnut wrote it to the CLI the same millisecond it arrived; the CLI's own
 * compaction (152 s, 472K tokens to 62K) took 58 s more, and the first model call after it 85 s.
 * Walnut's part is to write at once and let the CLI read it the moment the compaction ends, so this
 * ratchet fails when a delivery or hold path starts to read the compaction:
 *  - the CLI's `status: compacting` line is read in the listed places only, each for what it shows;
 *  - the working line it sets ("compacting context") is never compared anywhere;
 *  - no delivery or hold module names the CLI's compaction status, the working line, or the web
 *    chat's own compaction track.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(rel))
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

const SRC = sourceFiles('src').map((f) => ({ file: f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }))

/** Where the CLI's `status: compacting` line may be read, and what for: shown, never waited on. */
const COMPACTING_STATUS_READERS: Record<string, string> = {
  'src/providers/claude-code-session.ts': 'sets the working line the panels show; nothing reads it back to wait',
  'src/web/ws/bridge-registry.ts': 'tells the phone that the session is compacting, so voice mode can say so; it is sent on and not kept',
}

/**
 * The modules a message goes through on its way to a session, or waits in: every queue module of
 * src/core and every held, hold, quiet, queue, delivery, cold-hold and start module of src/core/sessions,
 * found by name so a new one is in the list by itself, plus the session send core.
 */
/** Named like one, but no message waits in it. */
const NOT_DELIVERY = new Set([
  // The error card a retrier held (turn-run.ts), raised once it gives up: it holds no message.
  'src/core/sessions/held-error.ts',
])
const DELIVERY_PATHS = [
  ...fs.readdirSync(path.join(ROOT, 'src/core')).filter((f) => /^session-.*queue.*\.ts$/.test(f)).map((f) => `src/core/${f}`),
  ...fs.readdirSync(path.join(ROOT, 'src/core/sessions')).filter((f) => /^(held|hold|quiet|queue|deliver|cold|start)[^/]*\.ts$/.test(f)).map((f) => `src/core/sessions/${f}`),
  'src/core/sessions/session-send-core.ts',
].filter((f) => !NOT_DELIVERY.has(f))

const STATUS_READ = /status\s*[!=]==\s*['"]compacting['"]|['"]compacting['"]\s*[!=]==\s*\w*\.?status|case\s+['"]compacting['"]\s*:/
const ACTIVITY_LINE = 'compacting context'

describe('a compaction never holds a message back', () => {
  it('the CLI\'s compacting status is read only where it is shown', () => {
    const readers = SRC.filter((f) => STATUS_READ.test(f.text)).map((f) => f.file).sort()
    expect(readers, 'a new reader of the CLI\'s compacting status: it may show it, never wait on it; list it here with what it does').toEqual(Object.keys(COMPACTING_STATUS_READERS).sort())
  })

  it('the working line it sets is never compared', () => {
    const COMPARED = new RegExp(`(?:[!=]==|\\.(?:startsWith|includes)\\()\\s*['"]${ACTIVITY_LINE}|['"]${ACTIVITY_LINE}['"]\\s*[!=]==`)
    const compared = SRC.filter((f) => COMPARED.test(f.text)).map((f) => f.file)
    expect(compared).toEqual([])
    // Nor the activity in general by a delivery path (a session's working line is for people).
    for (const file of DELIVERY_PATHS) {
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
      expect(/\.activity\b|_activity\b/.test(text), `${file} reads a session's working line`).toBe(false)
    }
  })

  it('no delivery or hold module looks at a compaction', () => {
    expect(DELIVERY_PATHS.length).toBeGreaterThan(30)
    for (const file of DELIVERY_PATHS) {
      expect(fs.existsSync(path.join(ROOT, file)), `${file} moved: list where it went`).toBe(true)
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
      expect(STATUS_READ.test(text), `${file} reads the CLI's compacting status`).toBe(false)
      expect(text.includes(ACTIVITY_LINE), `${file} names the compacting working line`).toBe(false)
      expect(/background-compaction|isCompacting\b|compactionInProgress|CHAT_COMPACTING|chat:compacting|contextRecovery\?*\.state/.test(text), `${file} waits on a compaction`).toBe(false)
    }
  })
})
