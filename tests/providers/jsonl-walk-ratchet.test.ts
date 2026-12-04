/**
 * Ratchet: no new whole-file sync walk of a JSONL journal outside the one walker.
 *
 * 2026-12-04: on every boot the daemon (in the server's process) read each of 47 ACP journals
 * (155.7 MB, the largest 79 MB) with readSync, split it into lines and JSON.parsed every line,
 * in one blocking pass; 98% of the bytes were frame lines the walk never used (a burst of
 * +834 MB at 7 s uptime). The fix is src/providers/acp-worker/journal.ts walkJournal (async) and
 * walkJournalSync: bounded chunks, lines cut on raw bytes, `skip` prefixes never decoded.
 *
 * A hit is a `readFileSync(` / `readSync(` call in a file of src/providers or src/core that also
 * splits text into lines, JSON.parses, and names a journal (jsonl, ndjson, journal). The count per
 * file is grandfathered below. A NEW one fails: walk the journal with walkJournal (META_ONLY or your
 * own `skip` prefixes). A read that is not a line walk (a small JSON file in such a file)? Move it
 * out, or raise its number with a comment saying what it reads. Fixed one? Lower the number.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(__dirname, '../..')
/** The walker itself. */
const HELPER = 'src/providers/acp-worker/journal.ts'

const SPLIT_LINES = /split\(\s*(?:'\\n'|"\\n"|\/\\r\?\\n\/|\/\\n\/)|0x0a/
const NAMES_JOURNAL = /jsonl|ndjson|journal/i
const SYNC_READ = /\b(?:readFileSync|readSync)\s*\(/g

/** Grandfathered sites per file (2026-12-04). */
const BASELINE: Record<string, number> = {
  'src/core/leader/switch/home-paths.ts': 3,
  'src/core/leader/switch/records.ts': 5,
  'src/core/offline-merge/conflict-log.ts': 2,
  'src/core/team-reader.ts': 5,
  // pushJournal and replayTo (a range of lines sent on as text, in order with the pushes), and the pid file.
  'src/providers/acp-daemon.ts': 3,
  'src/providers/acp-session.ts': 1,
  // The worker's request pipe (a non-blocking stream in the worker's own process), not a journal file.
  'src/providers/acp-worker/worker.ts': 1,
  'src/providers/claude-code-session.ts': 3,
  'src/providers/cli-owner-core.ts': 2,
  'src/providers/daemon-connection.ts': 2,
  'src/providers/daemon-core.ts': 7,
  'src/providers/daemon-session-tailer.ts': 1,
  'src/providers/daemon-spawn-journal.ts': 2,
  'src/providers/daemon-standalone.ts': 21,
  'src/providers/daemon-usage-budget.ts': 1,
  'src/providers/external-session-scan-core.ts': 1,
  'src/providers/fold-prewarm.ts': 1,
  'src/providers/host-exec-recall.ts': 1,
  'src/providers/offline-host-core.ts': 1,
  'src/providers/replica-logs-core.ts': 1,
  'src/providers/subagent-poller.ts': 2,
  'src/providers/transcript-archive.ts': 3,
}

function syncJournalReads(text: string): number {
  if (!text.includes('JSON.parse') || !SPLIT_LINES.test(text) || !NAMES_JOURNAL.test(text)) return 0
  return text.match(SYNC_READ)?.length ?? 0
}

function sourceFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '--', 'src/providers', 'src/core'], { cwd: ROOT, encoding: 'utf8' })
  return out.split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/\.d\.ts$/.test(f) && f !== HELPER)
    .filter((f) => fs.existsSync(path.join(ROOT, f)))
}

describe('JSONL journal walks go through the one walker', () => {
  it('finds the shape it is meant to find, and nothing else', () => {
    const walk = [
      "const text = fs.readFileSync(p + '.jsonl', 'utf8')",
      "for (const line of text.split('\\n')) JSON.parse(line)",
    ].join('\n')
    expect(syncJournalReads(walk)).toBe(1)
    expect(syncJournalReads(walk.replace("split('\\n')", 'split(/\\r?\\n/)'))).toBe(1)
    const bytes = 'fs.readSync(fd, buf, 0, n, 0); if (buf[i] === 0x0a) JSON.parse(s) // journal'
    expect(syncJournalReads(bytes)).toBe(1)
    // A JSON config read with no line walk, and an async walk: not this class.
    expect(syncJournalReads("JSON.parse(fs.readFileSync('config.json', 'utf8')) // journal")).toBe(0)
    expect(syncJournalReads("const t = await fs.promises.readFile(p); t.split('\\n').map(JSON.parse) // jsonl")).toBe(0)
  })

  it('no file has more sites than its grandfathered count', () => {
    const over: string[] = []
    for (const f of sourceFiles()) {
      const n = syncJournalReads(fs.readFileSync(path.join(ROOT, f), 'utf8'))
      if (n > (BASELINE[f] ?? 0)) over.push(`${f}: ${n} > ${BASELINE[f] ?? 0}`)
    }
    expect(over, `New sync whole-file JSONL walks. Walk the journal with walkJournal (${HELPER}) instead:\n${over.join('\n')}`).toEqual([])
  })

  it('the daemon walks ACP journals only through the walker', () => {
    const daemon = fs.readFileSync(path.join(ROOT, 'src/providers/acp-daemon.ts'), 'utf8')
    expect(daemon).not.toMatch(/forEachCompleteJournalLine|StringDecoder/)
    // Appends go through appendJournalLines, which ends a torn tail first.
    expect(daemon).not.toMatch(/appendFileSync\(/)
    expect(daemon).toMatch(/journalOpenState\(/)
  })
})
