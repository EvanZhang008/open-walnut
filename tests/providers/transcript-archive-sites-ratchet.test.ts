/**
 * Every place that finds, lists or opens a Claude Code transcript must still
 * work once old sessions are archived (`<sid>.jsonl.gz`, src/providers/transcript-archive.ts).
 * The files are found from the source (the name patterns and the path helpers
 * below); each is listed with how it copes. A new file that touches
 * transcripts fails here until it is listed, so the archive never silently
 * hides a session from a reader nobody thought of.
 *
 * And no read may bring an archived session back to disk (2026-12-14: reads restored, and one
 * reader that walked every session brought 664 back plain in a morning, 7.6 GB written). A read
 * answers from the archive (src/providers/transcript-read-through.ts). The last block lists every
 * caller of a restore: a start, the `transcript.restore` command, and a change of the files
 * themselves. A new caller fails it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const ROOT = path.resolve(__dirname, '../..')

/** How each file copes with an archived session. */
const SITES: Record<string, string> = {
  // Read through the archive, restoring nothing (transcript-read-through.ts); a start restores.
  'src/providers/daemon-standalone.ts': 'reads through: fs.read/readRange/readBounded/stat/ls/find answer from the archive (readThrough, plainListing, plainFindResults); a start restores first (restoreForStart)',
  'src/providers/transcript-read-through.ts': 'the read-through itself: an archived file\'s bytes from its `.gz` or from remote storage into memory, never to disk',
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
  'src/core/sessions/host-history-kept-disk.ts': 'its own copies of host history answers under cache/host-answers (`<sha1>.jsonl`), never a transcript; a read of the session itself goes to its host, which reads through',
  'src/core/sessions/host-history-kept-side.ts': 'the side records (`<sha1>.ver`) beside those copies under cache/host-answers, never a transcript',
  'src/core/history-remote/loading.ts': 'reads only the manifest (is the session kept remotely?) and a stat of its transcript and .gz',
  'src/core/session-file-reader.ts': 'findLocalJsonlPath answers an archived session\'s plain path with nothing restored; every read goes through the daemon file commands',
  'src/providers/session-changes-core.ts': 'resolveJsonlPathHostLocal answers an archived session\'s plain path with nothing restored; the changes parse opens it with openForRead / statForRead / readdirPlain',
  'src/providers/daemon-changes.ts': 'ledger.scan finds a transcript with resolveJsonlPathHostLocal({ archived: false }): an archived session answers missing',
  'src/core/session-jsonl-migration.ts': 'restores before it moves a transcript to a new cwd (a change of the files, not a read)',
  'src/core/stream-retention.ts': 'counts an archived transcript as the copy that makes a stream capture recoverable',
  'src/core/sessions/cli-prompt-record.ts': 'reads the tail of a canonical transcript for the CLI\'s prompt record without restoring: an archived one answers unknown, and the row keeps its prompt',
  'src/core/sessions/session-context-layers.ts': 'reads the head of a transcript on this machine for its first request; an archived one (`.jsonl.gz`) is not restored for a look, and the view says it is archived',
  'src/core/sessions/adopt-search-session.ts': 'counts an archived transcript as present (a resume restores it)',
  'src/core/leader/switch/session-carry.ts': 'carries and places an archived session as it is (`<sid>.jsonl.gz`, its manifest, its sidecar `.gz` files: historyIn counts it present), so it restores on open in the new folder',
  // Read through the daemon file commands, which answer from the archive.
  'src/core/daemon-file-reader.ts': 'daemon fs.* (reads through)',
  'src/core/transcript-lookup.ts': 'daemon fs.stat / fs.find through the reader\'s link (reads through); an archive manifest at its own path counts as there',
  'src/core/session-changes.ts': 'daemon fs.* (reads through)',
  'src/core/history-anchor-reach.ts': 'daemon fs.* (reads through)',
  'src/core/session-history.ts': 'daemon fs.* (reads through)',
  'src/core/sessions/engine-switch-context.ts': 'daemon fs.* (reads through)',
  'src/core/sessions/unread-lines.ts': 'daemon fs.* (reads through)',
  'src/core/sessions/engine-switch-io.ts': 'remoteJsonlPath only names the raw file to the new session; the rows come from readSessionHistory* (read through)',
  'src/core/sessions/copy-source.ts': 'probeSessionPath is fs.stat / fs.find (an archived session counts as there); its rewind probe and history read go through the daemon, which reads through',
  'src/core/sessions/folder-gone.ts': 'findLocalJsonlPath / fs.find name the path; a move of the conversation restores it first (restoreArchivedAt, transcript.restore)',
  'src/core/sessions/session-extras.ts': 'findLocalJsonlPath names the path; execute-compact adds a line to the transcript and resumes it, so it restores first (restoreArchivedAt)',
  'src/core/sessions/session-lifecycle.ts': 'findLocalJsonlPath / fs.find: is there a conversation to resume (an archived one counts; the start restores it)',
  'src/core/sessions/session-record-recovery.ts': 'daemon fs.* (reads through)',
  'src/core/session-health-monitor.ts': 'findLocalJsonlPath, then its own tail read: live sessions only, which a start made plain',
  'src/core/transfer/daemon-transfer-client.ts': 'fs.find names the path, fs.readRange reads through; restoreTranscriptOn sends transcript.restore for a move',
  'src/core/transfer/records-held.ts': 'findTranscript, then fs.ls (read through: plain names and sizes), to see whether a carried copy still has its original; no transcript is opened',
  'src/core/transfer/engine-records.ts': 'findTranscript, fs.find, then fs.ls and fs.readRange (read through: plain names and sizes); a moved session\'s raw transcript is copied to the move\'s archive',
  'src/providers/claude-code-session.ts': 'probeSessionPath is fs.stat / fs.find (an archived session counts as there; its start restores it); the rest reads live sessions',
  'src/utils/plan-message.ts': 'readSessionJsonlContent, daemon fs.* (reads through)',
  'src/providers/path-resolve-core.ts': 'resolveJsonlPathHostLocal, then openForRead: an archived transcript\'s tail is read from the archive',
  'src/providers/transcript-rewind-core.ts': 'resolveJsonlPathHostLocal, then statForRead / streamForRead: an archived transcript is streamed from the archive',
  'src/core/subagents/on-host.ts': 'fs.find of its own session\'s transcript, a few minutes old (never archived), to remove it',
  'src/core/team-reader.ts': 'a plain local session in the folder its cwd names by its own files; an archived local session, one in another folder (a long cwd\'s hashed name) and a remote one through the daemon file commands (teamFilesHost), which read through',
  // Live sessions only: never older than the archive age.
  'src/providers/stream-fold-core.ts': 'live or resuming sessions; a resume restores before the fold reads the transcript',
  'src/providers/daemon-cron-host.ts': 'a session with an armed cron, which expires after 7 days',
  'src/providers/follower-reads-core.ts': 'a gate on the plain path; the read behind it reads through',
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
  'src/providers/transfer-core.ts': 'writes a transferred transcript into its own transfer folder; the sending side reads it through fs.find and fs.readRange (read through)',
  'src/web/routes/time.ts': 'not a transcript',
  'src/providers/codex-outside-core.ts': 'Codex sessions, not Claude Code',
  'src/providers/ephemeral-session-gate.ts': 'argument gate, no file access',
  'src/providers/host-vitals-core.ts': 'not a transcript (vitals log)',
  'src/providers/session-io.ts': 'not a transcript (stream captures)',
  'src/providers/stream-compact-core.ts': 'not a transcript (stream captures)',
  'src/providers/stream-copies-core.ts': 'compares a rested stream file with its transcript: an archived one is not found (transcriptPathOf), so that stream keeps every line',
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
 * rebuild. A read there that restored brought every archived session back plain, from remote storage
 * too (2026-12-14: the ledger walk found this machine's transcripts through the daemon's fs.stat, 328
 * sessions in 45 minutes, about 4 GB written in 10 minutes, 24,672 queued). Each search module that
 * reaches a transcript reader is listed with how it keeps archived sessions as they are.
 */
const SEARCH_READERS: Record<string, string> = {
  'src/core/search/build.ts': 'readSessionHistoryTail, through the daemon file commands: an archived session\'s body is read from its archive, so a sync and a whole rebuild restore nothing',
}
const SEARCH_DIRS = ['src/core/search', 'src/lib/hybrid-search']
const TRANSCRIPT_READERS = /session-history\.js|daemon-file-reader\.js|session-file-reader\.js|locateSessionTranscript\(|readSessionHistory\w*\(/

describe('transcript archive: search reads archived sessions as they are', () => {
  const files = SEARCH_DIRS.flatMap((d) => sourceFiles(path.join(ROOT, d)))
    .map((p) => path.relative(ROOT, p).split(path.sep).join('/'))
  const reaching = files.filter((f) => TRANSCRIPT_READERS.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))

  it('a search module that reaches a transcript reader is listed', () => {
    expect(reaching.filter((f) => !(f in SEARCH_READERS))).toEqual([])
    expect(Object.keys(SEARCH_READERS).filter((f) => !reaching.includes(f))).toEqual([])
  })

  it('the ledger reads only through ledger.scan, which takes plain transcripts only', () => {
    const ledger = fs.readFileSync(path.join(ROOT, 'src/core/search/session-ledger.ts'), 'utf8')
    expect(ledger).toMatch(/conn\.send\('ledger\.scan'/)
    expect(ledger).not.toMatch(TRANSCRIPT_READERS)
    expect(fs.readFileSync(path.join(ROOT, 'src/providers/daemon-changes.ts'), 'utf8'))
      .toMatch(/resolveJsonlPathHostLocal\(sid, cwd, CLAUDE_CONFIG_HOME, \{ archived: false \}\)/)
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

  it('the file commands read through the archive, and a start restores', () => {
    const calls: Record<string, RegExp> = {
      'src/providers/daemon-standalone.ts': /plainFindResults\(found, name\)[\s\S]*restoreForStart\(CLAUDE_PROJECTS_DIRS, archivedSource\)|restoreForStart\(CLAUDE_PROJECTS_DIRS, archivedSource\)[\s\S]*plainFindResults\(found, name\)/,
      'src/core/session-jsonl-migration.ts': /restoreArchivedAt\(/,
      'src/core/stream-retention.ts': /transcriptSessionId\(/,
      'src/providers/session-changes-core.ts': /openForRead\([\s\S]*statForRead\([\s\S]*readdirPlain\(/,
      'src/providers/path-resolve-core.ts': /openForRead\(/,
      'src/providers/transcript-rewind-core.ts': /streamForRead\(/,
    }
    // The daemon reads as its whole runtime: daemon-standalone.ts and its area modules (the fs commands are daemon-fs-read.ts).
    const textOf = (file: string) => (file === 'src/providers/daemon-standalone.ts' ? daemonRuntimeText() : fs.readFileSync(path.join(ROOT, file), 'utf8'))
    for (const [file, re] of Object.entries(calls)) expect(textOf(file), file).toMatch(re)
    // Each file command asks the read-through first.
    const sa = daemonRuntimeText()
    // fs.readRange's read is readRangeBytes, which its command and the server in this process call (daemon-fs-read.ts).
    for (const fn of ['cmdFsRead', 'cmdFsStat', 'readRangeBytes', 'cmdFsReadBounded']) {
      const body = sa.slice(sa.indexOf(`async function ${fn}(`), sa.indexOf('\n}\n', sa.indexOf(`async function ${fn}(`)))
      expect(body, fn).toMatch(/await readThrough\(asked, CLAUDE_PROJECTS_DIRS\)/)
      // And looks again when the file its look saw was renamed before the open (a pass, a restore).
      expect(body, fn).toMatch(/look < READ_LOOKS && movedSinceLook\(err, through, asked\)\) continue/)
    }
    const ls = sa.slice(sa.indexOf('async function cmdFsLs('))
    expect(ls.slice(0, ls.indexOf('\n}\n')), 'cmdFsLs').toMatch(/await plainListing\(dirPath, /)
    const range = sa.slice(sa.indexOf('async function cmdFsReadRange('))
    expect(range.slice(0, range.indexOf('\n  }\n')), 'cmdFsReadRange reads through readRangeBytes').toMatch(/await readRangeBytes\(/)
  })
})

/**
 * The class: anything that brings an archived session back to disk. Every CALL in src/ of a
 * function that restores, and every sender of the `transcript.restore` command, is pinned here
 * by the function it is written in and how many times, with why it may. A read is never a
 * reason. What fails: a call in a function not listed (a new restoring `fs.read` handler in a
 * file that already holds an allowed call), one more call in a listed function, a new export of
 * the archive that reaches the restore under any name, and a file that names a restoring
 * function without calling it (an alias or a re-export) and is not listed.
 */
const ARCHIVE = 'src/providers/transcript-archive.ts'
/** The one function that puts an archived session's files back; whatever reaches it restores. */
const RESTORE_ROOT = 'restoreLocked'
/** The archive's exports that reach it, found from its source (the first test below). */
const RESTORING_EXPORTS: Record<string, string> = {
  restoreSession: 'restores one session in one project dir',
  restoreForStart: 'restores a session wherever it is archived, and refuses when it cannot come back',
  restoreArchivedAt: 'restores a session whose files are about to change',
  archiveTranscripts: 'the archive pass: it puts back only a session its own pass found written or opened meanwhile',
}
/** Outside the archive: the sender of the command that restores on another host. */
const REMOTE_RESTORER = 'restoreTranscriptOn'
const RESTORE_COMMAND = "'transcript.restore'"
/**
 * What brings history back from remote storage TO DISK (a restore's download): the fetcher the
 * archive calls, what sets it, and the server's and the process manager's ends of it. A read
 * takes bytes into memory through `history.read` and never one of these.
 */
const DOWNLOADERS = ['remoteFetcher', 'setRemoteFetcher', 'fetchLocalArchive', 'fetchRemoteArchive', 'fetchRemoteHistory']
const FETCH_COMMAND = "'history.fetch'"
/** Gone for good: they restored for reads. */
const REMOVED = ['restoreForRead', 'ensurePlain', 'firstHeldOrRestored', 'restoreSessionAnywhere']
/**
 * `<file>::<the function the use is written in>::<what it names>` → how many uses, and why they
 * may. A use is a call or the function handed on as a value (`.then(restoreForStart)`); only
 * its declaration and import or export lists are not uses.
 */
const MAY_RESTORE: Record<string, { calls: number; why: string }> = {
  [`${ARCHIVE}::archiveTranscripts::restoreLocked`]: { calls: 3, why: 'the pass undoes its own work on a session that was written or opened under it' },
  [`${ARCHIVE}::restoreSessionNow::restoreLocked`]: { calls: 1, why: 'restoreSession, under the session\'s lock' },
  [`${ARCHIVE}::restoreSession::restoreSessionNow`]: { calls: 1, why: 'restoreSession, one at a time per session' },
  [`${ARCHIVE}::restoreSession::restoreSession`]: { calls: 1, why: 'a start asks again after another caller\'s remembered failure' },
  [`${ARCHIVE}::restoreForStart::restoreSession`]: { calls: 1, why: 'a start restores in each project dir that holds the session' },
  [`${ARCHIVE}::restoreArchivedAt::restoreSession`]: { calls: 1, why: 'a change of the session\'s files' },
  'src/providers/daemon-session-start.ts::startSessionProcess::restoreForStart': { calls: 1, why: 'a start, resume or fork runs the session: the CLI needs its plain transcript' },
  'src/providers/daemon-standalone.ts::cmdTranscriptRestore::restoreForStart': { calls: 1, why: 'the explicit `transcript.restore` command' },
  [`src/providers/daemon-standalone.ts::cmdTranscriptRestore::${RESTORE_COMMAND}`]: { calls: 1, why: 'the command names itself as the reason in the restore\'s log line' },
  'src/providers/daemon-standalone.ts::cmdTranscriptArchive::archiveTranscripts': { calls: 1, why: 'the archive pass (`transcript.archive`)' },
  'src/core/session-jsonl-migration.ts::migrateSessionJsonlForCwd::restoreArchivedAt': { calls: 1, why: 'a jsonl migration moves the session\'s files to another folder' },
  'src/core/sessions/folder-gone.ts::restoreToMove::restoreArchivedAt': { calls: 1, why: 'a move of the conversation to another folder moves the session\'s files' },
  'src/core/sessions/folder-gone.ts::restoreToMove::restoreTranscriptOn': { calls: 1, why: 'the same move, of a session on another host' },
  'src/core/sessions/session-extras.ts::executeCompactSession::restoreArchivedAt': { calls: 1, why: 'execute-compact adds a line to the transcript and resumes the session from it' },
  [`src/core/transfer/daemon-transfer-client.ts::restoreTranscriptOn::${RESTORE_COMMAND}`]: { calls: 1, why: 'the one sender of `transcript.restore`, for a move on another host' },
  // The download to disk: only a restore reaches it.
  [`${ARCHIVE}::restoreLocked::remoteFetcher`]: { calls: 2, why: 'a restore fetches the files only remote storage holds (asked whether one is set, then called)' },
  [`${ARCHIVE}::setRemoteFetcher::remoteFetcher`]: { calls: 1, why: 'the host sets how it fetches' },
  'src/core/history-remote/service.ts::installServerFetcher::setRemoteFetcher': { calls: 1, why: 'the server fetches with the storage\'s credentials' },
  'src/core/history-remote/service.ts::installServerFetcher::fetchLocalArchive': { calls: 1, why: 'the server\'s fetcher, for its own restores' },
  'src/core/history-remote/service.ts::fetchLocalArchive::fetchRemoteArchive': { calls: 1, why: 'the download itself' },
  'src/core/peers/capability-router.ts::handleHistoryFetch::fetchLocalArchive': { calls: 1, why: '`history.fetch`: a process manager\'s restore asks its server' },
  'src/providers/daemon-standalone.ts::fetchRemoteHistory::setRemoteFetcher': { calls: 1, why: 'the process manager fetches through its server' },
  'src/providers/daemon-standalone.ts::fetchRemoteHistory::fetchRemoteHistory': { calls: 1, why: 'handed to setRemoteFetcher as the fetcher (written just after its declaration)' },
  [`src/providers/daemon-standalone.ts::fetchRemoteHistory::${FETCH_COMMAND}`]: { calls: 1, why: 'the one sender of `history.fetch`' },
}
/** Files that name a restoring function without calling it. */
const NAMES_ONLY: Record<string, string> = {
  'src/providers/task-dir-core.ts': 're-exports restoreForStart and archiveTranscripts to the process manager\'s modules, whose calls are pinned above',
  'src/providers/transcript-offload.ts': 'declares fetchRemoteArchive, the download itself; its one caller is pinned above',
}
const USE_READ_THROUGH = 'A read must never restore an archived session (2026-12-14: 664 sessions, 7.6 GB written in a morning). '
  + 'Read it through the archive instead: the process manager\'s fs.* commands answer an archived file\'s real bytes, and code on the host uses '
  + 'openForRead / statForRead / readdirPlain / streamForRead (src/providers/transcript-read-through.ts). Only a start, the transcript.restore '
  + 'command and a change of the session\'s files may restore; such a call is added to MAY_RESTORE by its function, with its reason.'

describe('transcript archive: only a start, transcript.restore and a change of the files restore', () => {
  const files = sourceFiles(path.join(ROOT, 'src')).map((p) => path.relative(ROOT, p).split(path.sep).join('/'))
  /** Code only: a name in a comment is not a call. */
  const codeOf = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')
    .split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
  /** The named function a position is written in (the nearest one declared before it), or `(module)`. */
  const enclosing = (code: string, at: number): string => {
    let name = '(module)'
    for (const m of code.slice(0, at).matchAll(/(?:^|\n)[ \t]*(?:export )?(?:async )?function\*? (\w+)\(/g)) name = m[1]!
    return name
  }

  /** The archive's functions that reach RESTORE_ROOT, by what each one's body calls. */
  const restoringInArchive = (): string[] => {
    const code = codeOf(ARCHIVE)
    const heads = [...code.matchAll(/(?:^|\n)(?:export )?(?:async )?function\*? (\w+)\(|(?:^|\n)(?:export )?const (\w+) = /g)]
      .map((m) => ({ name: (m[1] ?? m[2])!, at: m.index! }))
    const bodies = heads.map((h, i) => ({ name: h.name, body: code.slice(h.at, heads[i + 1]?.at ?? code.length) }))
    const reach = new Set([RESTORE_ROOT])
    for (let grew = true; grew;) {
      grew = false
      for (const b of bodies) {
        if (reach.has(b.name)) continue
        // Any use of the name counts (a call, or the function handed on as a value).
        if ([...reach].some((r) => new RegExp(`\\b${r}\\b`).test(b.body.slice(b.body.indexOf('(') + 1)))) { reach.add(b.name); grew = true }
      }
    }
    return [...reach]
  }

  it('the archive exports no restoring function this list does not know, whatever its name', () => {
    const code = codeOf(ARCHIVE)
    const exported = new Set([...code.matchAll(/(?:^|\n)export (?:async )?(?:function\*? |const )(\w+)/g)].map((m) => m[1]!))
    // What the archive hands out as a bundle of internals is an export too.
    const internals = code.slice(code.indexOf('export const archiveInternals = {'))
    const handed = restoringInArchive().filter((n) => new RegExp(`\\b${n}\\b`).test(internals.slice(0, internals.indexOf('\n}\n'))))
    expect(handed, USE_READ_THROUGH).toEqual([])
    expect(restoringInArchive().filter((n) => exported.has(n)).sort(), USE_READ_THROUGH).toEqual(Object.keys(RESTORING_EXPORTS).sort())
  })

  it('every use of a restore or of a download to disk is pinned by the function it is written in', () => {
    const inArchive = restoringInArchive()
    const names = [...new Set([...inArchive, REMOTE_RESTORER, ...DOWNLOADERS])]
    const found: Record<string, number> = {}
    const count = (key: string) => { found[key] = (found[key] ?? 0) + 1 }
    for (const f of files) {
      // Import and export lists name a function without using it (the test after this one covers them).
      const code = codeOf(f).split('\n').map((l) => (/^\s*import\b|\}\s*=\s*await import\(|^\s*export \{/.test(l) ? '' : l)).join('\n')
      for (const fn of names) {
        // Inside the archive every restoring function counts; outside it, only what it exports can be reached.
        if (f !== ARCHIVE && inArchive.includes(fn) && !(fn in RESTORING_EXPORTS)) continue
        // Every use, called or handed on as a value; not the declaration itself.
        for (const m of code.matchAll(new RegExp(`(?<!function\\*? |let |const )(?<![\\w'])\\b${fn}\\b`, 'g'))) count(`${f}::${enclosing(code, m.index!)}::${fn}`)
      }
      for (const m of code.matchAll(/(?<!case )['"`]transcript\.restore['"`]/g)) count(`${f}::${enclosing(code, m.index!)}::${RESTORE_COMMAND}`)
      for (const m of code.matchAll(/(?<!case )['"`]history\.fetch['"`]/g)) count(`${f}::${enclosing(code, m.index!)}::${FETCH_COMMAND}`)
    }
    expect(found, USE_READ_THROUGH).toEqual(Object.fromEntries(Object.entries(MAY_RESTORE).map(([k, v]) => [k, v.calls])))
  })

  it('a file that names a restoring function calls it at a pinned site, or is listed as naming it only', () => {
    const names = [...Object.keys(RESTORING_EXPORTS), REMOTE_RESTORER, ...DOWNLOADERS]
    const naming = files.filter((f) => f !== ARCHIVE && names.some((n) => new RegExp(`\\b${n}\\b`).test(codeOf(f))))
    const calling = new Set(Object.keys(MAY_RESTORE).map((k) => k.split('::')[0]))
    expect(naming.filter((f) => !calling.has(f) && !(f in NAMES_ONLY)), USE_READ_THROUGH).toEqual([])
    expect(Object.keys(NAMES_ONLY).filter((f) => !naming.includes(f) || calling.has(f))).toEqual([])
    // A name taken under another one (`import { restoreForStart as x }`, `const x = restoreForStart`) would pass the call scan.
    const aliased = files.filter((f) => f !== ARCHIVE && names.some((n) => new RegExp(`\\b${n} as \\w|=\\s*${n}\\b(?!\\()|\\b${n}\\s*:`).test(codeOf(f))))
    expect(aliased, USE_READ_THROUGH).toEqual([])
  })

  it('the functions that restored for a read stay gone', () => {
    const back = files.filter((f) => REMOVED.some((n) => new RegExp(`\\b${n}\\b`).test(codeOf(f))))
    expect(back, USE_READ_THROUGH).toEqual([])
  })
})
