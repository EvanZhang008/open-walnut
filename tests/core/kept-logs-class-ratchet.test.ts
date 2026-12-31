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
 * (a daemon's own logs when its dir is /tmp/open-walnut). The server's dated log is written in the
 * kept folder and linked under LOG_DIR (LINKS_TO_KEPT); the production server's exit trace beside
 * LOG_DIR (/tmp/open-walnut-exit.log) is held by its own case below.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { KEPT_LOG_FILES, KEPT_LOG_KINDS, keptExitTrace } from '../../src/lib/kept-log-dir.js'

const SRC = path.resolve(__dirname, '../../src')

/** Names under LOG_DIR, and why a reboot may take them. */
const SCRATCH: Record<string, string> = {
  streams: 'live session output streams of sessions that ended with the boot',
  term: 'terminal sockets, dead after a reboot',
  images: 'pasted and attached images; gigabytes, the temp cleanup is wanted here',
  pastes: 'oversized pastes spilled to disk, the same lifecycle as images',
  'heap-snapshots': 'heap snapshots, hundreds of MB each, taken for a live look',
  'wake-room': 'space held while the battery runs out, no data in it: a reboot must take it (wake-reserve.ts)',
  'stall-samples': 'stack samples of one slow call, read while the stall is fresh',
  'stall-profiles': 'CPU profiles held around a stall, read while the stall is fresh',
  'exit.log': 'the exit trace of an isolated server (server.ts scratchExitTraceFile): a test or ephemeral server\'s ends with it; a host replica\'s LOG dir is its run dir under $HOME (replica/boot-guard.ts), not /tmp',
}

/**
 * Logs someone reads later that are still in the LOG dir. Each is a known gap of the same class
 * as the phone logs, to move into KEPT_LOG_KINDS; the list only shrinks.
 */
const NOT_YET_KEPT: Record<string, string> = {}

/** Names under LOG_DIR that are links into the kept log dir: readers keep their path, the file outlives a reboot. */
const LINKS_TO_KEPT: Record<string, string> = {
  'open-walnut-<date>.log': 'the server\'s own daily log: written in SERVER_LOG_DIR (logger.ts writePath), linked here',
}

const KEPT = new Set<string>([...Object.values(KEPT_LOG_KINDS), KEPT_LOG_FILES.incidentIndex])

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
    if (file === path.join('logging', 'logger.ts') && /path\.join\(LOG_DIR,\s*todayFileName\(\w*\)\)/.test(text)) add('open-walnut-<date>.log', file)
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
    expect(Object.keys(NOT_YET_KEPT).length).toBeLessThanOrEqual(0)
  })

  it('the exit trace is written in the kept dir and every exit line goes through exitTraceFile()', () => {
    // An account server writes the kept exit.log, whatever its old place was.
    for (const old of ['/tmp/open-walnut-exit.log', '/tmp/open-walnut/exit.log', '/home/u/.cache/open-walnut/exit.log']) {
      expect(keptExitTrace(old, '/tmp/open-walnut', '/home/u/.local/state/open-walnut/logs')).toBe('/home/u/.local/state/open-walnut/logs/exit.log')
    }
    const server = fs.readFileSync(path.join(SRC, 'web', 'server.ts'), 'utf8')
    expect(server).toMatch(/const kept = keptExitTrace\(scratch, LOG_DIR, KEPT_LOG_DIR\)/)
    // No exit line is appended to a place of its own: in a file that writes exit lines, every
    // append names exitTraceFile(), and the old places are named only where the trace is chosen.
    let appends = 0
    for (const { file, text } of sources()) {
      if (!/SERVER EXIT/.test(text)) continue
      for (const m of text.matchAll(/\bappendFile(?:Sync)?\(\s*([^,]+?)\s*,/g)) {
        appends++
        expect(m[1].trim(), `${file} appends to ${m[1]}, not exitTraceFile()`).toMatch(/^(o\.)?exitTraceFile\(\)$/)
      }
      for (const m of text.matchAll(/join\(\s*LOG_DIR\s*,\s*['"`]exit\.log/g)) {
        const before = text.slice(0, m.index)
        const fn = [...before.matchAll(/^(?:export )?function (\w+)/gm)].at(-1)?.[1]
        expect(`${file} ${fn}`, 'the scratch exit trace is named only where the trace is chosen').toBe(`${path.join('web', 'server.ts')} scratchExitTraceFile`)
      }
    }
    expect(appends, 'the scan sees the exit writers (web.ts, web-restart.ts, server.ts)').toBeGreaterThanOrEqual(6)
  })

  it('the server log is written in the kept folder, never straight into LOG_DIR', () => {
    const logger = fs.readFileSync(path.join(SRC, 'logging', 'logger.ts'), 'utf8')
    expect(logger).toMatch(/await appendLogBatch\(/)
    expect(logger).toMatch(/appendFileSync\(writePathSync\(\)/)
    expect(logger).toMatch(/symlink\(path\.join\(kept, name\), scratch\)/)
    expect(logger).not.toMatch(/appendFile(Sync)?\(logFilePath\(\)/)
  })

  it('each kept log is read and written through its kept place', () => {
    // Under the test constants the kept dir is the LOG dir, so a route that went back to LOG_DIR
    // would still pass its own tests: the wiring is held here.
    const read = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8')
    expect(read('core/observability/incidents.ts')).toMatch(/keptLogFile\(KEPT_LOG_FILES\.incidentIndex\)/)
    expect(read('core/observability/bundle.ts')).toMatch(/keptLogFolder\(KEPT_LOG_KINDS\.incidents\)/)
    expect(read('web/routes/client-evidence.ts')).toMatch(/keptLogFolder\(KEPT_LOG_KINDS\.clientEvidence\)/)
    expect(read('web/server.ts')).toMatch(/startKeptLogsUpkeep\(\{ exitTrace: \{ from: scratchExitTraceFile\(\), to: exitTraceFile\(\) \} \}\)/)
  })

  it('has no stale entry', () => {
    const members = logDirMembers()
    const stale = [...Object.keys(SCRATCH), ...Object.keys(NOT_YET_KEPT), ...Object.keys(LINKS_TO_KEPT)].filter((n) => !members.has(n))
    expect(stale).toEqual([])
  })
})
