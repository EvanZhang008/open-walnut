/**
 * Every place that finds, lists or opens a Claude Code transcript must still
 * work once old sessions are archived (`<sid>.jsonl.gz`, src/providers/transcript-archive.ts).
 * The files are found from the source (the name patterns and the path helpers
 * below); each is listed with how it copes. A new file that touches
 * transcripts fails here until it is listed, so the archive never silently
 * hides a session from a reader nobody thought of.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const ROOT = path.resolve(__dirname, '../..')

/** How each file copes with an archived session. */
const SITES: Record<string, string> = {
  // Restore at the point of reading.
  'src/providers/daemon-standalone.ts': 'restores: fs.read/readRange/readBounded/stat/ls/find and a start restores first (restoreForRead, plainFindResults, restoreForStart)',
  'src/providers/daemon-session-start.ts': 'the daemon\'s own stream file (STREAMS_DIR), never a transcript; a start restores its source first (restoreForStart)',
  'src/providers/daemon-session-commands.ts': 'the daemon\'s own stream file (STREAMS_DIR) an attach folds, never a transcript',
  'src/providers/daemon-session-state.ts': 'the daemon\'s own stream files (STREAMS_DIR: getState\'s rebuild, rename, read-history and its subagent files), never a transcript',
  'src/providers/daemon-agent-subs.ts': 'an agent\'s subagent files under the daemon\'s own stream dir (STREAMS_DIR), never a transcript',
  'src/providers/daemon-idle-scan.ts': 'the daemon\'s own stream files (STREAMS_DIR) the boot adoption folds, never a transcript',
  'src/providers/daemon-spawn-journal.ts': 'the daemon\'s own stream files (STREAMS_DIR) the boot backfill journals, never a transcript',
  'src/providers/daemon-stream-compaction.ts': 'the daemon\'s own stream files (STREAMS_DIR) it compacts, never a transcript',
  'src/providers/daemon-session-resume.ts': 'the daemon\'s own stream file (STREAMS_DIR), never a transcript; the resumed CLI\'s start restores first (restoreForStart)',
  'src/providers/transcript-archive.ts': 'the archive itself',
  'src/providers/codex-thread-provider.ts': 'reads the first line of a Codex rollout under CODEX_HOME/sessions (Codex\'s own file, which the archive never moves), never a Claude transcript',
  'src/providers/history-ready-core.ts': 'reads bounded .jsonl.gz tails through gunzip without restoring; an offloaded transcript or archived rewind answers none',
  'src/core/sessions/host-history-kept-disk.ts': 'its own copies of host history answers under cache/host-answers (`<sha1>.jsonl`), never a transcript; a read of the session itself goes to its host, which restores',
  'src/core/sessions/host-history-kept-side.ts': 'the side records (`<sha1>.ver`) beside those copies under cache/host-answers, never a transcript',
  'src/core/history-remote/loading.ts': 'reads only the manifest (is the session kept remotely?) and a stat of its transcript and .gz',
  'src/core/session-file-reader.ts': 'restores: findLocalJsonlPath restores a session archived on this machine; every other read goes through the daemon file commands',
  'src/providers/session-changes-core.ts': 'restores: resolveJsonlPathHostLocal restores on a miss (changes, rewind, path resolution)',
  'src/providers/daemon-changes.ts': 'ledger.scan finds a transcript with resolveJsonlPathHostLocal({ restore: false }): an archived session answers missing, never restored for a search read',
  'src/core/session-jsonl-migration.ts': 'restores before it moves a transcript to a new cwd',
  'src/core/stream-retention.ts': 'counts an archived transcript as the copy that makes a stream capture recoverable',
  'src/core/sessions/cli-prompt-record.ts': 'reads the tail of a canonical transcript for the CLI\'s prompt record without restoring: an archived one answers unknown, and the row keeps its prompt',
  'src/core/sessions/adopt-search-session.ts': 'counts an archived transcript as present (a resume restores it)',
  'src/core/leader/switch/session-carry.ts': 'carries and places an archived session as it is (`<sid>.jsonl.gz`, its manifest, its sidecar `.gz` files: historyIn counts it present), so it restores on open in the new folder',
  // Read through the daemon file commands, which restore.
  'src/core/daemon-file-reader.ts': 'daemon fs.* (restores)',
  'src/core/session-changes.ts': 'daemon fs.* (restores)',
  'src/core/history-anchor-reach.ts': 'daemon fs.* (restores)',
  'src/core/session-history.ts': 'daemon fs.* (restores)',
  'src/core/sessions/engine-switch-context.ts': 'daemon fs.* (restores)',
  'src/core/sessions/folder-gone.ts': 'findLocalJsonlPath / fs.find (both restore)',
  'src/core/sessions/session-extras.ts': 'findLocalJsonlPath (restores)',
  'src/core/sessions/session-lifecycle.ts': 'findLocalJsonlPath / fs.find (both restore)',
  'src/core/sessions/session-record-recovery.ts': 'daemon fs.* (restores)',
  'src/core/session-health-monitor.ts': 'findLocalJsonlPath (restores); reads live sessions only',
  'src/core/transfer/daemon-transfer-client.ts': 'fs.find (restores)',
  'src/core/transfer/engine-records.ts': 'findTranscript, fs.find (restores); a moved session\'s raw transcript is copied to the move\'s archive',
  'src/core/transfer/transfer.ts': 'fs.find / fs.readRange (restore)',
  'src/providers/claude-code-session.ts': 'probeSessionPath is fs.stat / fs.find (restore); the rest reads live sessions',
  'src/utils/plan-message.ts': 'readSessionJsonlContent, daemon fs.* (restores)',
  'src/providers/path-resolve-core.ts': 'resolveJsonlPathHostLocal (restores)',
  'src/providers/transcript-rewind-core.ts': 'resolveJsonlPathHostLocal (restores)',
  'src/core/subagents/on-host.ts': 'fs.find (restores) of its own session\'s transcript, a few minutes old, to remove it',
  'src/core/team-reader.ts': 'reads a session the history read already restored (the panel opens history first)',
  // Live sessions only: never older than the archive age.
  'src/providers/stream-fold-core.ts': 'live or resuming sessions; a resume restores before the fold reads the transcript',
  'src/providers/daemon-cron-host.ts': 'a session with an armed cron, which expires after 7 days',
  'src/providers/follower-reads-core.ts': 'a gate on the plain path; the read behind it restores',
  'src/utils/session-liveness.ts': 'stream captures of live sessions',
  // Usage and cost read an archive through gunzip, never restoring it (usage-archived-history.test.ts).
  'src/providers/usage-scan-core.ts': 'reads `.jsonl.gz` through gunzip: canonicalFiles, readObjects, the cost state, foldTail',
  'src/providers/usage-scan-index.ts': 'reads `.jsonl.gz` whole through gunzip, once per archive',
  'src/providers/session-cost-core.ts': 'reads `.jsonl.gz` for a session and its subagents',
  'src/providers/claude-outside-core.ts': 'lists `.jsonl.gz` and reads its head through gunzip',
  'src/providers/external-session-scan-core.ts': 'import lists only recent sessions; an archived one is older than its window',
  // Not Claude Code transcripts.
  'src/core/health-monitor/store.ts': 'not a transcript (health log)',
  'src/core/leader/switch/home-paths.ts': 'not a transcript (the kind of a data-home file the path scan reads; transcripts are not in the data home)',
  'src/core/home-manifest/home-nested-entries.ts': 'not a transcript (data-location patterns of time-tracking and browser replay logs)',
  'src/core/observability/bundle.ts': 'not a transcript (stream capture tail, debug log)',
  'src/core/session-reaper.ts': 'not a transcript (session archive log, stream captures)',
  'src/core/session-reconcile.ts': 'not a transcript (stream captures)',
  'src/core/time-tracking/calls-store.ts': 'not a transcript',
  'src/core/time-tracking/detail-store.ts': 'not a transcript',
  'src/core/time-tracking/outside-store.ts': 'not a transcript',
  'src/core/time-tracking/screentime-store.ts': 'not a transcript',
  'src/core/time-tracking/store.ts': 'not a transcript',
  'src/core/time-tracking/store-read.ts': 'not a transcript',
  'src/providers/transfer-core.ts': 'writes a transferred transcript into its own transfer folder; the sending side reads it through fs.find (restores)',
  'src/web/routes/time.ts': 'not a transcript',
  'src/providers/codex-outside-core.ts': 'Codex sessions, not Claude Code',
  'src/providers/ephemeral-session-gate.ts': 'argument gate, no file access',
  'src/providers/host-vitals-core.ts': 'not a transcript (vitals log)',
  'src/providers/session-io.ts': 'not a transcript (stream captures)',
  'src/providers/stream-compact-core.ts': 'not a transcript (stream captures)',
  'src/providers/usage-budget-store.ts': 'not a transcript (budget journals)',
}

const NAME_PATTERN = /endsWith\(['"]\.jsonl['"]\)|\}\.jsonl`|\.jsonl\$\/|'\.jsonl'/
// locateTranscript (session-history.ts): 2026-12-14 the search ledger found transcripts through it
// (locateSessionTranscript, removed), unlisted here, and its walk restored every archived session it met.
const HELPER_PATTERN = /canonicalJsonlPath\(|findLocalJsonlPath\(|findSessionJsonlPath\(|resolveJsonlPathHostLocal\(|findSessionPath\(|remoteJsonlPath\(|probeSessionPath\(|findTranscript\(|locateSessionTranscript\(|locateTranscript\(/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/**
 * Search reads every session: on each change, in its ledger walk over all of them, and in a whole
 * rebuild. A read there that restores brings every archived session back plain, from remote storage
 * too (2026-12-14: the ledger walk found this machine's transcripts through the daemon's fs.stat, 328
 * sessions in 45 minutes, about 4 GB written in 10 minutes, 24,672 queued). Each search module that
 * reaches a transcript reader is listed with how it keeps archived sessions as they are.
 */
const SEARCH_READERS: Record<string, string> = {
  // Open member: a sync reads one changed session (restores that one); a whole rebuild (manual, or an
  // empty index) reads every session and so restores every archived one.
  'src/core/search/build.ts': 'readSessionHistoryTail (restores): one changed session per sync; a whole rebuild restores every archived session',
}
const SEARCH_DIRS = ['src/core/search', 'src/lib/hybrid-search']
const RESTORING_READERS = /session-history\.js|daemon-file-reader\.js|session-file-reader\.js|locateSessionTranscript\(|readSessionHistory\w*\(/

describe('transcript archive: search never restores an archived session', () => {
  const files = SEARCH_DIRS.flatMap((d) => sourceFiles(path.join(ROOT, d)))
    .map((p) => path.relative(ROOT, p).split(path.sep).join('/'))
  const reaching = files.filter((f) => RESTORING_READERS.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))

  it('a search module that reaches a transcript reader is listed', () => {
    expect(reaching.filter((f) => !(f in SEARCH_READERS))).toEqual([])
    expect(Object.keys(SEARCH_READERS).filter((f) => !reaching.includes(f))).toEqual([])
  })

  it('the ledger reads only through ledger.scan, which finds a transcript without restoring', () => {
    const ledger = fs.readFileSync(path.join(ROOT, 'src/core/search/session-ledger.ts'), 'utf8')
    expect(ledger).toMatch(/conn\.send\('ledger\.scan'/)
    expect(ledger).not.toMatch(RESTORING_READERS)
    expect(fs.readFileSync(path.join(ROOT, 'src/providers/daemon-changes.ts'), 'utf8'))
      .toMatch(/resolveJsonlPathHostLocal\(sid, cwd, CLAUDE_CONFIG_HOME, \{ restore: false \}\)/)
  })
})

describe('transcript archive: every transcript site is listed', () => {
  const found = sourceFiles(path.join(ROOT, 'src'))
    .filter((p) => { const s = fs.readFileSync(p, 'utf8'); return NAME_PATTERN.test(s) || HELPER_PATTERN.test(s) })
    .map((p) => path.relative(ROOT, p).split(path.sep).join('/'))

  it('a file that touches transcripts says how it copes with an archived session', () => {
    expect(found.filter((f) => !(f in SITES))).toEqual([])
  })

  it('every listed file still exists and still touches transcripts', () => {
    expect(Object.keys(SITES).filter((f) => !found.includes(f))).toEqual([])
  })

  it('the restoring sites really call the archive', () => {
    const calls: Record<string, RegExp> = {
      'src/providers/daemon-standalone.ts': /restoreForRead\(filePath, CLAUDE_PROJECTS_DIRS, 'fs\.read'\)[\s\S]*plainFindResults\(found, name\)[\s\S]*restoreForStart\(CLAUDE_PROJECTS_DIRS, archivedSource\)|restoreForStart\(CLAUDE_PROJECTS_DIRS, archivedSource\)[\s\S]*restoreForRead\(filePath, CLAUDE_PROJECTS_DIRS, 'fs\.read'\)/,
      'src/core/session-file-reader.ts': /restoreArchivedAt\(/,
      'src/providers/session-changes-core.ts': /restoreArchivedAt\(/,
      'src/core/session-jsonl-migration.ts': /restoreArchivedAt\(/,
      'src/core/stream-retention.ts': /transcriptSessionId\(/,
    }
    // The daemon reads as its whole runtime: daemon-standalone.ts and its area modules (the fs commands are daemon-fs-read.ts).
    const textOf = (file: string) => (file === 'src/providers/daemon-standalone.ts' ? daemonRuntimeText() : fs.readFileSync(path.join(ROOT, file), 'utf8'))
    for (const [file, re] of Object.entries(calls)) expect(textOf(file), file).toMatch(re)
    // The daemon restores in each file command.
    const sa = daemonRuntimeText()
    // fs.readRange's read is readRangeBytes, which its command and the server in this process call (daemon-fs-read.ts).
    for (const fn of ['cmdFsRead', 'cmdFsStat', 'readRangeBytes', 'cmdFsLs', 'cmdFsReadBounded']) {
      const body = sa.slice(sa.indexOf(`async function ${fn}(`), sa.indexOf('\n}\n', sa.indexOf(`async function ${fn}(`)))
      expect(body, fn).toMatch(/await restoreForRead\(/)
    }
    const range = sa.slice(sa.indexOf('async function cmdFsReadRange('))
    expect(range.slice(0, range.indexOf('\n  }\n')), 'cmdFsReadRange reads through readRangeBytes').toMatch(/await readRangeBytes\(/)
  })
})
