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
 *
 * The callers of the sync walkers (walkJournalSync, readJournal, journalOpenStateSync) are an
 * allow-list too. Known gaps, by design of a text check: a call through a wrapper of another module,
 * a re-export of a walker, or a dynamic import is not seen; review catches those.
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
  // +1 (2026-12-06): readProcStartTime reads /proc/<pid>/status for Tgid, a few hundred bytes, not a line walk.
  'src/providers/daemon-core.ts': 8,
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

/**
 * The sync walkers block whoever calls them for the whole file: only a process with no event loop to
 * share (the worker) or a path that must finish before it returns (a worker crash: its subscribers
 * are told right after) calls them. Calls per file; a new caller walks with walkJournal (async).
 */
const SYNC_WALKERS = ['walkJournalSync', 'readJournal', 'journalOpenStateSync']
const SYNC_WALK_CALLERS: Record<string, number> = {
  'src/providers/acp-worker/worker.ts': 3, // the worker's own process: rebuild, resume errors, conversation check
  'src/providers/acp-daemon.ts': 1, // reapWorker's crash repair
}

/**
 * Calls of the sync walkers, by the names `text` imports them under from the walker's module
 * (`./journal.js` is that module only for a file beside it, in src/providers/acp-worker/).
 */
function syncWalkerCalls(text: string, file = 'src/providers/acp-worker/x.ts'): number {
  let n = 0
  const beside = file.startsWith('src/providers/acp-worker/') ? String.raw`\.\/|` : ''
  const from = String.raw`from\s+'(?:` + beside + String.raw`(?:\.\.\/)+(?:providers\/)?acp-worker\/|\.\/acp-worker\/)journal\.js'`
  for (const m of text.matchAll(new RegExp(String.raw`import\s*\{([^}]*)\}\s*` + from, 'g'))) {
    for (const spec of m[1]!.split(',')) {
      const [name, alias] = spec.replace(/^\s*type\s+/, '').trim().split(/\s+as\s+/)
      if (!SYNC_WALKERS.includes(name ?? '')) continue
      n += text.match(new RegExp(String.raw`(?<![\w.])` + (alias ?? name) + String.raw`\s*\(`, 'g'))?.length ?? 0
    }
  }
  for (const m of text.matchAll(new RegExp(String.raw`import\s*\*\s*as\s+(\w+)\s*` + from, 'g'))) {
    n += text.match(new RegExp(m[1] + String.raw`\.(?:` + SYNC_WALKERS.join('|') + String.raw`)\s*\(`, 'g'))?.length ?? 0
  }
  return n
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

  it('counts sync walker calls by their imported names', () => {
    expect(syncWalkerCalls("import { readJournal, META_ONLY } from './journal.js'\nreadJournal(p)\nreadJournal(p, 0, META_ONLY)")).toBe(2)
    expect(syncWalkerCalls("import { walkJournalSync as walk } from '../providers/acp-worker/journal.js'\nwalk(p, v)")).toBe(1)
    expect(syncWalkerCalls("import * as j from './acp-worker/journal.js'\nj.journalOpenStateSync(p); j.journalOpenState(p)")).toBe(1)
    // The async walker, and a same-named function of another module: not counted.
    expect(syncWalkerCalls("import { journalOpenState } from './acp-worker/journal.js'\nawait journalOpenState(p)")).toBe(0)
    expect(syncWalkerCalls("import { readJournal } from './git-sync-apply-journal.js'\nawait readJournal(d)")).toBe(0)
    expect(syncWalkerCalls("import { readJournal } from './journal.js'\nreadJournal(d)", 'src/core/notes/x.ts')).toBe(0)
  })

  it('the sync walkers are called only where they are allowed', () => {
    const counts: Record<string, number> = {}
    for (const f of execFileSync('git', ['ls-files', '--', 'src/'], { cwd: ROOT, encoding: 'utf8' }).split('\n')) {
      if (!/\.tsx?$/.test(f) || f === HELPER || !fs.existsSync(path.join(ROOT, f))) continue
      const n = syncWalkerCalls(fs.readFileSync(path.join(ROOT, f), 'utf8'), f)
      if (n) counts[f] = n
    }
    expect(counts, `A sync journal walk blocks its caller for the whole file: use walkJournal / journalOpenState (${HELPER})`).toEqual(SYNC_WALK_CALLERS)
  })

  it('the daemon walks ACP journals only through the walker', () => {
    const daemon = fs.readFileSync(path.join(ROOT, 'src/providers/acp-daemon.ts'), 'utf8')
    expect(daemon).not.toMatch(/forEachCompleteJournalLine|StringDecoder/)
    // Appends go through appendJournalLines, which ends a torn tail first.
    expect(daemon).not.toMatch(/appendFileSync\(/)
    expect(daemon).toMatch(/journalOpenState\(/)
  })
})
