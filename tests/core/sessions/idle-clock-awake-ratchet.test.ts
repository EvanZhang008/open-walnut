/**
 * Ratchet: every stop of a session, a worker or a turn for being quiet counts the time this machine
 * was awake, never the time it slept.
 *
 * 2026-12-12 06:13Z, the Mac: it woke from 123 minutes of sleep, and 15 s later the server's idle
 * timeout stopped eight sessions as idle 126 to 235 minutes, three to twelve of those minutes awake.
 * One was the Walnut VP the user was writing to: each of his next three messages waited 96 to 123 s
 * for it to start again. Every clock below read `now - lastActivity` on the wall clock.
 *
 * The class, found from the source two ways:
 *  - a file whose words say it stops something for being idle or quiet (an "idle timeout", "idle
 *    kill", "killing idle", "reaped idle", "retiring idle", "stopping a quiet", "sent nothing for"
 *    log line or message): listed in STOPS with the awake reads its stop makes, or in NOT_STOPS
 *    with why its words are no such stop;
 *  - a wall clock difference compared with a constant named for quiet (IDLE, QUIET, STALL, ORPHAN,
 *    REAP): such comparisons outside the stops are timers that stop no session (caches, files, UI,
 *    a record's grace), counted per file in WALL_QUIET_TIMERS; the count only falls, so a new one
 *    fails here until it is awake (lib/sleep-ledger.ts awakeBetween) or counted with its reason.
 * In a STOPS file no quiet clock is read as a wall clock difference.
 *
 * Behaviour: the server's idle timeout (tests/core/session-health-monitor-idle-clock.test.ts), the
 * daemon's idle scan (tests/providers/daemon-idle-scan-watched.test.ts), and the turn watch below.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { __resetSleepLedgerForTest, awakeBetween } from '../../../src/lib/sleep-ledger.js'
import { TurnWatch } from '../../../src/providers/engine-turn-watch.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** Words of a stop for being quiet, inside a string literal. */
const STOP_WORDS = /(['"`])(?:(?!\1).){0,160}?\b(idle (?:timeout|kill|stop|reap|process)\w*|killing idle|reaped idle|retiring idle|stopping a quiet|sent nothing for)(?:(?!\1).){0,160}?\1/i

/** Each stop for being quiet, with the awake reads its decision makes. */
const STOPS: Record<string, string[]> = {
  // A host's session counts the wall clock (its always-on host held it all along): quietMsOf.
  'src/core/session-health-monitor.ts': [
    'execHostOf(session) ? Math.max(0, now - from) : awakeBetween(from, now)',
    'const idleDurationMs = quietMsOf(session, lastActiveMs, now)',
    'idleTimeoutMs - quietMsOf(session, episodeBaseMs, now)',
    'quietMsOf(session, statusChangeMs, now) < idleTimeoutMs',
    'quietMs: quietMsOf(session, base, now)',
    'quietMsOf(v.session, v.base, again) >= EVICT_MIN_QUIET_MS',
  ],
  'src/providers/daemon-idle-scan.ts': ['const idleMs = awakeBetween(Math.max(mtimeMs, session.subscribers.watchedAt || 0), now)'],
  'src/providers/acp-daemon.ts': ['const idleMs = awakeBetween(entry.lastActivity, now)'],
  'src/providers/engine-turn-watch.ts': ['const quiet = awakeBetween(this.lastEventAt, f.now)', 'awakeBetween(s.since, f.now)'],
  // The team's idle check ends its keep-alive: the idle timeout may stop the session after it.
  'src/providers/claude-code-session.ts': ['awakeBetween(stat.mtimeMs, now) < ClaudeCodeSession.TEAM_IDLE_TIMEOUT_MS'],
  'src/providers/vscode-server-core.ts': ['awakeBetween(lastAlive, now) >= VSCODE_IDLE_KILL_MS'],
  'src/core/sessions/side-thread-manager.ts': ['awakeBetween(lastActive, now) < THREAD_IDLE_MS'],
  // A task's pod with nothing running in it goes to sleep.
  'src/core/pods/manager.ts': ['awakeBetween(since, Date.now()) >= (b.idle_sleep_minutes ?? DEFAULT_IDLE_SLEEP_MIN) * 60_000'],
  // A worker no daemon wrote to for SURVIVE_ORPHAN_MS exits.
  'src/providers/acp-worker/worker.ts': ['awakeBetween(lastRequestAt, Date.now()) > SURVIVE_ORPHAN_MS'],
}

/** Readers that time themselves by a stop above, and must count as it does. */
const FOLLOWERS: Record<string, string[]> = {
  // Held subtask notices go out before the parent's idle stop.
  'src/core/sessions/subtask-notices.ts': ['awakeBetween(idleSince, now) >= batch.RELEASE_BEFORE_REAP_MS'],
  // The process manager's idle stop refuses a session that wrote lately, on the same clock.
  'src/providers/daemon-session-stop.ts': ['awakeBetween(mtimeMs, now) < SESSION_IDLE_WARNING_MS()'],
  // The process manager reads the sleeps its home's server saw before it started.
  'src/providers/daemon-standalone.ts': ["readSleepsFrom(path.join(HOME_DIR, '.open-walnut', 'cache', 'sleep-ledger.json'))"],
}

/** Files whose words match and that stop nothing for being quiet. */
const NOT_STOPS: Record<string, string> = {
  'src/core/sessions/lifecycle-waits.ts': 'describes the host\'s idle stop in a wait\'s words',
  'src/core/sessions/idle-compaction.ts': 'compacts before an idle stop, on the will-reap event the stop sends',
  'src/core/home-manifest/home-nested-entries.ts': 'a description of a setting',
  'src/core/terminal-reaper.ts': 'reaps a terminal whose session was deleted, never for its quiet',
  'src/core/hosts/remote-read-bound.ts': 'a read\'s degraded answer; its wait is on awake time already (awake-deadline-ratchet.test.ts)',
}

/** A quiet clock read on the wall clock: `now - lastActivity` and its kin. */
const WALL_QUIET = /\b(?:now|again|f\.now|Date\.now\(\))\s*-\s*\(?(?:lastActiveMs|lastActive|episodeBaseMs|statusChangeMs|v\.base|base|entry\.lastActivity|this\.lastEventAt|mgr\.lastEventAt|s\.since|idleSince|lastRequestAt|lastAlive|Math\.max\(mtimeMs|mtimeMs|stat\.mtimeMs)\b/

/** Wall clock reads of those names in a STOPS file that decide no stop: [file, fragment, why]. */
const WALL_OK: Array<[string, string, string]> = [
  ['src/core/session-health-monitor.ts', 'now - mgr.lastEventAt < ACTIVITY_FRESH_MS', 'a stuck-running reconcile skips a tail read while events flow; it stops nothing'],
  ['src/core/session-health-monitor.ts', 'now - (mgr.attachedAt ?? 0) < TRANSCRIPT_SEED_GRACE_MS', 'a grace after an attach before the transcript is read; the idle time itself is quietMsOf'],
  ['src/providers/claude-code-session.ts', 'now - stat.mtimeMs > ONE_HOUR', 'the stream files of sessions not kept: a cleanup of files, no session stopped'],
]

/**
 * Wall clock quiet timers that stop no session, worker or turn, per file (the count only falls):
 * caches and their entries, files on disk, a thread's or card's quiet for the UI, a record's grace
 * after its process ended, a test server's isolated process manager, a link's quiet.
 */
const WALL_QUIET_TIMERS: Record<string, number> = {
  'src/core/backup/repo/prune.ts': 1,
  'src/core/browser-control/hub.ts': 1,
  'src/core/browser-control/sign-in-late.ts': 1,
  'src/core/browser-sign-in.ts': 2,
  'src/core/drawings/render-file.ts': 1,
  'src/core/host-open-hold.ts': 1,
  'src/core/human-inbox/away-thread.ts': 2,
  'src/core/live-activity.ts': 1,
  'src/core/observability/disk-burst.ts': 1,
  // The forced collection's quiet after the latest wake: no sleep lies inside it, and it stops nothing.
  'src/core/observability/gc-nudge-gate.ts': 1,
  'src/core/org/node-view.ts': 1,
  'src/core/org/thread-answer-row-cache.ts': 1,
  'src/core/org/thread-complete-close.ts': 1,
  'src/core/plugins/backend-leader-writes.ts': 1,
  'src/core/push/thread-push.ts': 1,
  'src/core/recording-reaper.ts': 1,
  // A record with no pid left running past its grace: its process is gone already.
  'src/core/session-health-monitor.ts': 1,
  'src/core/sessions/host-history-bases.ts': 1,
  'src/core/sessions/host-history-kept.ts': 1,
  'src/core/sessions/host-probe-stalls.ts': 2,
  'src/core/sessions/idle-stop-declined.ts': 1,
  // A stopped session's leftover CLI, after its grace: the session ended already.
  'src/core/sessions/owner-stop.ts': 1,
  'src/core/sessions/thread-meta.ts': 1,
  'src/core/standby/verify.ts': 1,
  'src/core/stt/live-forward.ts': 1,
  'src/core/stt/live-transcript.ts': 1,
  // A file a take left behind (a server that ended): its age on disk.
  'src/core/stt/take-ahead.ts': 1,
  'src/core/stt/voice-archive-transcribe.ts': 2,
  'src/core/test-run-prefs.ts': 1,
  // When an open task's clones were last looked at (task-dir-sweep pickRepoPrunable): a record's grace, it stops nothing.
  'src/core/task-dir-sweep.ts': 1,
  // A half-written pack: its file's age on disk, read before a repack starts; it stops nothing.
  'src/integrations/git-repack-room.ts': 1,
  'src/lib/hybrid-search/index.ts': 1,
  // Trusted clients' quiet (1; the tiers' own reading moved to relay-link-core.ts linkTier, 2026-12-17)
  // and a test server's isolated process manager with no server (1).
  'src/providers/daemon-standalone.ts': 2,
  // How long a stream file rested before its copies are looked at (1), and before they are counted as a day old (1): it stops nothing.
  'src/providers/daemon-stream-compaction.ts': 2,
  'src/providers/offline-journal-core.ts': 1,
  // Moved from task-dir-core.ts with the build-output code (2026-12-12).
  'src/providers/task-dir-builds.ts': 1,
  'src/web/routes/browser-tab-tidy.ts': 2,
  'src/web/sse-channels.ts': 1,
}

const QUIET_CONST = String.raw`[A-Za-z_]*(?:IDLE|QUIET|STALL|ORPHAN|UNTOUCHED|REAP|Idle|Quiet|Stall|Orphan|killMs)[A-Za-z_]*`
const WALL_NOW = String.raw`(?:\bnow\b|Date\.now\(\)|\bnowMs\b|\bagain\b)`
/** A wall clock difference compared with a quiet constant, either way round, or a quiet deadline compared with now. */
const QUIET_COMPARE = [
  new RegExp(WALL_NOW + String.raw`\s*-\s*[^;]{1,80}?(?:<|>|>=|<=)\s*[^;]{0,40}?\b` + QUIET_CONST),
  new RegExp(String.raw`\b` + QUIET_CONST + String.raw`\b[^;]{0,40}?(?:<|>|>=|<=)\s*` + WALL_NOW + String.raw`\s*-`),
  new RegExp(WALL_NOW + String.raw`\s*-\s*` + QUIET_CONST + String.raw`\b`),
  new RegExp(String.raw`\+\s*` + QUIET_CONST + String.raw`\b\s*(?:<|<=)\s*` + WALL_NOW),
]

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (e.name.endsWith('.ts')) out.push(full)
  }
  return out
}

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const isComment = (line: string) => /^\s*(\*|\/\/|\/\*)/.test(line)

describe('a stop for being quiet counts awake time', () => {
  it('every file whose words say it stops something for being quiet is listed', () => {
    const found = new Set<string>()
    for (const file of walk(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      if (fs.readFileSync(file, 'utf8').split('\n').some((l) => !isComment(l) && STOP_WORDS.test(l))) found.add(rel)
    }
    const listed = new Set([...Object.keys(STOPS), ...Object.keys(NOT_STOPS)])
    expect([...found].filter((f) => !listed.has(f)).sort(), 'a new stop for being quiet: count its quiet in awake time (lib/sleep-ledger.ts awakeBetween) and list it in STOPS').toEqual([])
    // A NOT_STOPS file that no longer has such words leaves the list (a STOPS file may say it in
    // other words: its awake reads are checked below).
    expect(Object.keys(NOT_STOPS).filter((f) => !found.has(f)).sort()).toEqual([])
  })

  it('a wall clock difference compared with a quiet constant is a stop made awake, or a counted timer that stops nothing', () => {
    const counts: Record<string, number> = {}
    for (const file of walk(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (isComment(line) || line.includes('awakeBetween')) continue
        if (QUIET_COMPARE.some((r) => r.test(line))) counts[rel] = (counts[rel] ?? 0) + 1
      }
    }
    // A new one: count it in awake time where it stops something, else count it here with its reason;
    // one removed lowers its count in the same change.
    expect(counts).toEqual(WALL_QUIET_TIMERS)
  })

  it('each stop and each reader timed by one reads awake time where it decides', () => {
    for (const [file, frags] of Object.entries({ ...STOPS, ...FOLLOWERS })) {
      const src = read(file)
      for (const f of frags) expect(src, `${file}: ${f}`).toContain(f)
    }
  })

  it('no quiet clock in those files is read as a wall clock difference', () => {
    const hits: string[] = []
    for (const file of [...Object.keys(STOPS), ...Object.keys(FOLLOWERS)]) {
      read(file).split('\n').forEach((line, i) => {
        if (isComment(line) || !WALL_QUIET.test(line)) return
        if (WALL_OK.some(([f, frag]) => f === file && line.includes(frag))) return
        hits.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(hits).toEqual([])
    for (const [file, frag] of WALL_OK) expect(read(file), `${file}: ${frag}`).toContain(frag)
  })
})

describe('the turn watch counts a turn\'s quiet in awake time', () => {
  afterEach(() => { __resetSleepLedgerForTest(null) })
  const MIN = 60_000

  it('a turn the Mac slept through is not stalled at the wake, and is once it stays quiet awake', () => {
    let wall = Date.UTC(2026, 11, 12, 4, 0, 0)
    let mono = 0
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
    const awake = (ms: number) => { wall += ms; mono += ms }
    const sleep = (ms: number) => { wall += ms }
    const facts = () => ({ now: wall, itemRunning: false, holding: false, env: {}, engine: 'Codex' })
    const watch = new TurnWatch(wall)
    awake(3 * MIN)
    expect(watch.verdict(facts())).toBeNull()
    sleep(123 * MIN)
    // 126 minutes on the wall clock, 3 of them awake.
    expect(awakeBetween(wall - 126 * MIN, wall)).toBe(3 * MIN)
    expect(watch.verdict(facts()), 'stopped at the wake for a sleep').toBeNull()
    awake(13 * MIN)
    expect(watch.verdict(facts())?.kind).toBe('turn_stalled')
  })

  it('a retry streak the Mac slept through keeps its awake budget', () => {
    let wall = Date.UTC(2026, 11, 12, 4, 0, 0)
    let mono = 0
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
    const watch = new TurnWatch(wall)
    watch.retried('connection', wall)
    wall += 120 * MIN
    expect(watch.verdict({ now: wall, itemRunning: true, holding: false, env: {}, engine: 'Codex' })).toBeNull()
    wall += 31 * MIN; mono += 31 * MIN
    expect(watch.verdict({ now: wall, itemRunning: true, holding: false, env: {}, engine: 'Codex' })?.kind).toBe('connection')
  })
})
