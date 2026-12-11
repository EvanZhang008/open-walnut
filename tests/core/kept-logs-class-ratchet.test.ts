/**
 * Every place the server writes under its LOG dir (/tmp/open-walnut, emptied by a reboot where
 * /tmp is a tmpfs and swept by the temp cleanup) says why losing it is fine, and the logs that must
 * outlive a reboot are written to the kept log dir instead (src/lib/kept-log-dir.ts).
 *
 * 2026-12-10 10:50 UTC the cloud companion rebooted and every phone log it held was gone: they were
 * in LOG_DIR/ios-client. A new folder or file under LOG_DIR fails here until it is classified.
 *
 * What it reads: `join(LOG_DIR, '<name>'`, `resolve(LOG_DIR, '<name>'` (also on localProductionLogDir())
 * and `${LOG_DIR}/<name>` in src/, and the server's dated log. What it cannot see: a path built from
 * LOG_DIR held in another variable first, a name computed at run time, and the places beside LOG_DIR
 * (the production server's exit trace /tmp/open-walnut-exit.log, a daemon's own logs when its dir is
 * /tmp/open-walnut): those are the same class and wait with NOT_YET_KEPT's members. The server's dated
 * log is written in the kept folder and linked under LOG_DIR (LINKS_TO_KEPT).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { KEPT_LOG_KINDS } from '../../src/lib/kept-log-dir.js'

const SRC = path.resolve(__dirname, '../../src')

/** Names under LOG_DIR, and why a reboot may take them. */
const SCRATCH: Record<string, string> = {
  streams: 'live session output streams of sessions that ended with the boot',
  term: 'terminal sockets, dead after a reboot',
  images: 'pasted and attached images; gigabytes, the temp cleanup is wanted here',
  pastes: 'oversized pastes spilled to disk, the same lifecycle as images',
  'heap-snapshots': 'heap snapshots, hundreds of MB each, taken for a live look',
  'stall-samples': 'stack samples of one slow call, read while the stall is fresh',
  'stall-profiles': 'CPU profiles held around a stall, read while the stall is fresh',
}

/**
 * Logs someone reads later that are still in the LOG dir. Each is a known gap of the same class
 * as the phone logs, to move into KEPT_LOG_KINDS; the list only shrinks.
 */
const NOT_YET_KEPT: Record<string, string> = {
  'exit.log': 'the exit trace of an isolated or replica server',
  incidents: 'incident bundles, which copy the logs around an incident',
  'incidents.json': 'the incident list the bell and /api/incidents read',
  'client-evidence': 'the browser\'s divergence evidence for an incident',
}

/** Names under LOG_DIR that are links into the kept log dir: readers keep their path, the file outlives a reboot. */
const LINKS_TO_KEPT: Record<string, string> = {
  'open-walnut-<date>.log': 'the server\'s own daily log: written in SERVER_LOG_DIR (logger.ts writePath), linked here',
}

const KEPT = new Set<string>(Object.values(KEPT_LOG_KINDS))

function sources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) out.push({ file: path.relative(SRC, p), text: fs.readFileSync(p, 'utf8') })
    }
  }
  walk(SRC)
  return out
}

/** Every literal first segment joined onto LOG_DIR in src/, plus the server's dated log. */
function logDirMembers(): Map<string, string[]> {
  const found = new Map<string, string[]>()
  const add = (name: string, file: string) => found.set(name, [...(found.get(name) ?? []), file])
  for (const { file, text } of sources()) {
    for (const m of text.matchAll(/(?:join|resolve)\(\s*(?:LOG_DIR|localProductionLogDir\(\))\s*,\s*['"`]([^'"`/$]+)/g)) add(m[1], file)
    for (const m of text.matchAll(/`\$\{(?:LOG_DIR|localProductionLogDir\(\))\}\/([^`/$]+)/g)) add(m[1], file)
    if (file === path.join('logging', 'logger.ts') && /path\.join\(LOG_DIR,\s*todayFileName\(\)\)/.test(text)) add('open-walnut-<date>.log', file)
  }
  return found
}

describe('what the server keeps in its LOG dir may be lost at a reboot', () => {
  it('every name under LOG_DIR is classified', () => {
    const members = logDirMembers()
    const unclassified = [...members.keys()].filter((n) => !(n in SCRATCH) && !(n in NOT_YET_KEPT) && !(n in LINKS_TO_KEPT))
    expect(unclassified, 'a log someone reads later goes in KEPT_LOG_KINDS (src/lib/kept-log-dir.ts); scratch goes in SCRATCH with why a reboot may take it').toEqual([])
  })

  it('no kind of kept log is written under LOG_DIR', () => {
    const members = logDirMembers()
    const misplaced = [...members.entries()].filter(([n]) => KEPT.has(n)).map(([n, files]) => `${n}: ${files.join(', ')}`)
    expect(misplaced, 'write it through keptLogFolder() or a KEPT_LOG_DIR constant').toEqual([])
    // A literal path to the old place is the same mistake.
    for (const { file, text } of sources()) {
      for (const kind of KEPT) {
        const literal = new RegExp(`['"\`]/tmp/open-walnut/${kind}`)
        expect(literal.test(text), `${file} names /tmp/open-walnut/${kind}`).toBe(false)
      }
    }
  })

  it('the not-yet-kept list only shrinks', () => {
    // Lower this number when a member moves to KEPT_LOG_KINDS; never raise it.
    expect(Object.keys(NOT_YET_KEPT).length).toBeLessThanOrEqual(4)
  })

  it('the server log is written in the kept folder, never straight into LOG_DIR', () => {
    const logger = fs.readFileSync(path.join(SRC, 'logging', 'logger.ts'), 'utf8')
    expect(logger).toMatch(/await appendLogBatch\(/)
    expect(logger).toMatch(/appendFileSync\(writePathSync\(\)/)
    expect(logger).toMatch(/symlink\(path\.join\(kept, name\), scratch\)/)
    expect(logger).not.toMatch(/appendFile(Sync)?\(logFilePath\(\)/)
  })

  it('has no stale entry', () => {
    const members = logDirMembers()
    const stale = [...Object.keys(SCRATCH), ...Object.keys(NOT_YET_KEPT), ...Object.keys(LINKS_TO_KEPT)].filter((n) => !members.has(n))
    expect(stale).toEqual([])
  })
})
