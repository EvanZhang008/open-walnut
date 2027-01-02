/**
 * Guard: in a leader switch's stop, nothing this server runs still writes the home's leader data while the final
 * batch copies it (src/web/server.ts stopWritersForSwitch, docs/reference/leader-switch.md "The switch stop").
 *
 * Found by a 20 GB rehearsal between machines (2026-11-24): after "the switch stop begins" the old leader's log still
 * had two git-sync lines (a commit of the routine files, and "committed large files {files: 1, waiting: 19}"): the
 * auto-commit's stop() only cleared its timer, its tick and its background `git hash-object -w` lane ran on, the
 * final batch found `.git` changing until the commit window ended, and the switch rolled back after 6 min with no
 * leader, its refusal blaming "a writer outside Walnut".
 *
 * The class, from the source:
 *  - every stop of stopServer that is NOT awaited is listed below with what may still run after it: `settled`
 *    (stopWritersForSwitch stops it at the switch stop's start, and what outlives that, a git child or the forked
 *    rewrite, is waited for before the final batch), `short` (an in-process tick already past its check may land one
 *    store write in leader data; the final batch's next pass carries it), `none` (nothing in flight writes leader
 *    data: timers only, memory, the network, machine or rebuildable places). A new stop fails here until it is
 *    classified; a `settled` one must be in stopWritersForSwitch;
 *  - every git child outside git-sync.ts is pinned with where it runs, and so is every file that builds a git
 *    child's environment (gitChildEnv: a git started through a variable): a git under the home must go through
 *    the spawners of git-children.ts's rule, which refuse a start in a quiet home and let quietGitWriters end it;
 *  - every forked Node child of the server is pinned, and the history rewrite's is tracked for the stop.
 * The classes of the `short` and `none` entries come from a read of each stop and of the work it controls
 * (2026-11-24); where a write lands is the home manifest's (src/core/home-manifest/home-entries.ts).
 */
import { describe, it, expect } from 'vitest'
import { blankComments, sourceLiterals } from '../../../helpers/source-literals.js'
import fs from 'node:fs'
import path from 'node:path'
import { asksAt, clockFiles, clocksIn, codeOf, definitionOf, rearmingFiles, rearmingIn, sourcesUnder, spanAt, starterSpecs, turnAskers } from './clock-scan.js'
import { CLOCKS, REARMING, STARTERS, type Clock } from './clock-table.js'
import { gitArgvWrites } from '../../../../src/lib/leader-home-gate.js'

const ROOT = path.resolve(__dirname, '../../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

type Kind = 'settled' | 'short' | 'none'
const STOPS: Record<string, [Kind, string]> = {
  // ---- settled: outlive their stop, stopped and waited for by stopWritersForSwitch ----
  stopWritersForSwitch: ['settled', 'the switch stop\'s own: git quiet, the auto-commit and the standby stopped at the entry'],
  'gitAutoCommitHandle.stop': ['settled', 'its tick, boot commit, pulls and large-file lane (git children writing .git); no last commit in a switch stop'],
  'gitMaintenanceHandle.stop': ['settled', 'a gc or repack in flight (a git child writing .git)'],
  'standbyHandle.stop': ['settled', 'its periodic batches: stopped at the entry, not waited for (its side here writes only tmp/, rebuildable); an apply of its last batch on the other machine is waited out by the final batch'],
  // ---- awaited later in stopServer ----
  'leaderPermitHandle.stop': ['none', 'its promise is awaited at the end (leader permit release); witness records, never the home'],
  stopDiskWriteTap: ['none', 'puts node\'s fs functions back as they were, in memory; writes nothing'],
  stopInProcessDaemon: ['none', 'its promise is awaited at "in-process daemon"; the daemon dir is daemon state, not leader data'],
  // ---- short: an in-process tick in flight may land one store write in leader data ----
  'leaderLoopHandle.stop': ['short', 'the test-run sweep deletes tasks, the task-dir sweep writes cache/task-dir-size-notices.json'],
  stopOrgDuties: ['short', 'a reflection pass in flight writes org-reflection'],
  stopWalCheckpointer: ['short', 'a WAL checkpoint in flight on its worker moves pages from a -wal into its database file (rows unchanged); its rounds ask homeWritesStopped() first'],
  'healthMonitor.stop': ['short', 'a runPeriodic tick in flight updates a session record'],
  'sideThreadManager.stop': ['short', 'updates a session record'],
  'sessionReaper.stop': ['short', 'deletes session records'],
  stopUserStatusSync: ['short', 'a tick in flight updates a task'],
  stopStatusPush: ['short', 'its returned stopRiding() writes cache/status-riding.json'],
  stopNeedsRecheck: ['short', 'a recheck in flight updates a task'],
  stopStartQueue: ['short', 'a start in flight starts a session (session records)'],
  stopBriefRefreshLooks: ['short', 'a look in flight enqueues text for a session'],
  stopStatusReconcile: ['short', 'a pass in flight writes cache/status-reconcile.json'],
  stopStatusCheck: ['short', 'its tick writes status-check-told.json'],
  stopCompleteArchive: ['short', 'writeJsonFile of the archive state'],
  stopTriggerCompletionPause: ['short', 'writeJsonFile of the pause state'],
  stopLeadWaits: ['short', 'a check in flight updates a task'],
  stopHoldTending: ['short', 'a pass in flight sets a hold or lets a task out; it asks before each task'],
  'triageRunsHandle.stop': ['short', 'a handler in flight completes the task and appends the runs note'],
  'recordingReaperHandle.stop': ['short', 'removes old files under tmp/recordings'],
  'replaySweeperHandle.stop': ['short', 'a sweep in flight removes old browser replays'],
  'diskWatermarkHandle.stop': ['short', 'a poll in flight may write notifications.json'],
  'room.stop': ['none', 'core/wake-reserve.ts: removes its own files in the account\'s state dir (wake-room), nothing of the data home'],
  'restoreDrillHandle.stop': ['short', 'runs in the OS temp dir; its end may write notifications.json'],
  'revokeQueueHandle.stop': ['short', 'a drain in flight writes push tokens into config.yaml'],
  'threadFollowHandle.stop': ['short', 'a sweep in flight writes threads (org/)'],
  'threadRepliesHandle.stop': ['short', 'a sweep in flight writes threads (org/)'],
  'letterThreadsHandle.stop': ['short', 'a sweep in flight writes letters (human-inbox/)'],
  'itemsTakenBackHandle.stop': ['short', 'an answer being taken off writes its letter or Board choice, and may open its task again'],
  'choiceThreadsHandle.stop': ['short', 'a sweep in flight writes threads (org/)'],
  'threadAnswersHandle.stop': ['short', 'a sweep in flight writes threads (org/)'],
  'mergedIdsHandle.stop': ['short', 'its one pass, when in flight, writes threads (org/); it asks homeWritesStopped() before it starts and before each task'],
  'threadBenchmarkHandle.stop': ['short', 'a pass in flight writes org/thread-benchmark.json once at its end; it checks homeWritesStopped() before each node and before that write'],
  'topicsHandle.stop': ['short', 'its live loop stops; a round in flight may write its topics store'],
  'budgetLettersHandle.stop': ['short', 'a runPeriodic sweep in flight writes letters'],
  'staticMirrorEvictHandle.stop': ['short', 'a pass in flight removes old builds under cache/web-static (rebuildable) and stamps their directories'],
  'pinRetirementHandle.stop': ['short', 'a runPeriodic sweep in flight updates tasks'],
  'h.stop': ['short', 'the thread AI handles: a reply in flight writes its thread'],
  'endpointWaitHandle.stop': ['short', 'a session state machine: a step in flight updates a session'],
  'promptRefreshRespawnHandle.stop': ['short', 'a session state machine: a step in flight updates a session'],
  'idleCompactionHandle.stop': ['short', 'a session state machine: a step in flight updates a session'],
  'safeguardSwitchHandle.stop': ['short', 'a session state machine: a step in flight updates a session'],
  'modelRestoreHandle.stop': ['short', 'a session state machine: a step in flight updates a session'],
  'contextFullRecoveryHandle.stop': ['short', 'a session state machine: a step in flight updates a session'],
  'usageLimitWaitHandle.stop': ['short', 'a session state machine: a step in flight updates a session'],
  'autoContinueHandle.stop': ['short', 'a session state machine: a step in flight enqueues a message'],
  'turnRunHandle.stop': ['short', 'a step in flight updates a session'],
  'autoRecoverHandle.stop': ['short', 'a step in flight enqueues or starts a session'],
  'pluginAutoUpdateHandle.stop': ['short', 'a round in flight writes plugin-stores (rebuildable) and reloads a plugin'],
  stopLeaderBackendRunner: ['short', 'a settle in flight loads one plugin again here or holds it (plugin data; never config.yaml)'],
  stopTimeTracking: ['short', 'an async bank() in flight appends to time-tracking/<day>.jsonl'],
  'hookDispatcher.destroy': ['short', 'a hook in flight may write its session\'s records'],
  'sessionRunner.destroy': ['short', 'detaches; a daemon event in flight may update a session record'],
  // ---- none: nothing in flight writes leader data ----
  'localDaemonLane.stop': ['none', 'the local daemon\'s link lane: the network'],
  closeDaemonDials: ['none', 'no daemon link is dialled: the network'],
  'portHold.release': ['none', 'a port'],
  'hostReplicaAway.stop': ['none', 'a timer asking the link'],
  'turnQueuedHandle.stop': ['none', 'a bus subscriber that only tells the pages to read the threads again'],
  stopMemoryPressureMonitor: ['none', 'a timer reading memory'],
  closeApiV1Streams: ['none', 'SSE streams'],
  closeAllBridges: ['none', 'daemon bridge sockets'],
  stopCloudBoxHost: ['none', 'the pairing probe: the network'],
  closeAllDaemonTunnels: ['none', 'tunnels'],
  shutdownGraceMs: ['none', 'reads the clock: the HTTP close\'s drain cut to what the bail leaves, no write'],
  disposeRouterWake: ['none', 'in memory'],
  disposeCoreServices: ['none', 'in memory'],
  'historyReadyRefresher.stop': ['none', 'writes cache/history (rebuildable)'],
  'changesPrewarmer.stop': ['none', 'writes cache/session-changes (rebuildable)'],
  'hostWarmup.stop': ['none', 'warms host links: the network'],
  stopHealthMonitor: ['none', 'timers; reads'],
  stopHealthErrorWatch: ['none', 'a log subscriber'],
  stopHostDownWatch: ['none', 'a gauge in memory'],
  stopRealUse: ['short', 'its stop flushes once into local/usage-watch.sqlite (leader data, home-nested-entries.ts local.usage-watch)'],
  stopBoardReminders: ['none', 'its subscriber and timer; a reminder goes out through a door, which is closed'],
  stopBoardKanbanWatch: ['none', 'a watcher'],
  'routineWakeHandle.stop': ['none', 'a timer'],
  'handedWorkHandle.stop': ['none', 'a bus subscriber and the task list it keeps in memory (core/org/handed-work-feed.ts)'],
  'triageConfigWatcher.stop': ['none', 'a file watcher'],
  'collector.stop': ['none', 'its flush was awaited just before'],
  'terminalReaperHandle.stop': ['none', 'local terminal ptys'],
  'subagentRunner.destroy': ['none', 'clears its maps; the subagents were detached (awaited) before'],
  'notesWatcherHandle.stop': ['none', 'the reindex writes notes-index.sqlite and search.sqlite (rebuildable)'],
  cancelNotesWarmup: ['none', 'the same index (rebuildable)'],
  cancelMarkDone: ['none', 'a deferred markDone check still waiting (deferredMarkDoneTimers): its timer only; one already running reads a session record and writes only the in-memory stream buffer'],
  'searchV2StartWaiting.cancel': ['none', 'a timer of a search start waiting for the index lock; its start opens search.sqlite (rebuildable)'],
  uninstallLogErrorNotifications: ['none', 'a log subscriber'],
  'backupSchedulerHandle.stop': ['none', 'a backup in flight writes tmp/backup-staging, cache/backup-sqlite, local/backup and its destination, never leader data'],
  'keepAwakeHandle.stop': ['none', 'pmset; its release is awaited'],
  'sendPathCanaryHandle.stop': ['none', 'the companion\'s; machine places'],
  'taskProjectionHandle.stop': ['none', 'writes cache/projections (rebuildable; the legacy files only with sync.legacy_projection_files)'],
  'sessionProjectionHandle.stop': ['none', 'writes cache/transcripts (rebuildable)'],
  'projectionSelfHealHandle.stop': ['none', 'the projections above (rebuildable)'],
  'taskQueueFlushHandle.stop': ['none', 'the companion\'s cache/task-queue (machine)'],
  'controlQueueFlushHandle.stop': ['none', 'the companion\'s cache/control-queue (machine)'],
  'sendQueueFlushHandle.stop': ['none', 'the companion\'s cache/send-queue (machine)'],
  'cloudChatOutboxFlushHandle.stop': ['none', 'the companion\'s cache/cloud-chat-outbox (machine)'],
  'humanInboxQueueFlushHandle.stop': ['none', 'the companion\'s queue (machine)'],
  'companionJournalDueHandle.stop': ['none', 'the companion\'s'],
  'companionCardsHandle.stop': ['none', 'the companion\'s'],
  'companionUsesHandle.stop': ['none', 'the companion\'s real-use sends (cloud companion only, never a leader)'],
  stopMobileEventsFeed: ['none', 'a feed in memory'],
  stopQuiet: ['none', 'in memory'],
  'terminalManager.shutdown': ['none', 'local ptys'],
  closeWss: ['none', 'sockets'],
  'foreignWriterWatchdog.stop': ['none', 'a watchdog reading the home'],
  releaseInstanceLock: ['none', 'server.lock.json (machine data)'],
  releaseSelfApiRoot: ['none', 'in memory'],
}

/** The body of a top-level function of `src`, without comments. */
function functionBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  if (start < 0) throw new Error(`${signature} not found`)
  const end = src.indexOf('\n}\n', start)
  return src.slice(start + signature.length, end)
    .split('\n')
    .map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/[^'"`]*$/, '').replace(/\/\*[^*]*\*\//g, ''))
    .join('\n')
}

/** Every stop-like call of stopServer, and whether it is awaited (its line awaits, or it is inside an awaited shutdownStep). */
function stopCalls(): Array<{ key: string; awaited: boolean }> {
  const body = functionBody(read('src/web/server.ts'), 'export async function stopServer(')
  const awaitedSpans: Array<[number, number]> = []
  for (let at = body.indexOf('await shutdownStep('); at >= 0; at = body.indexOf('await shutdownStep(', at + 1)) {
    let depth = 0
    let i = body.indexOf('(', at)
    for (; i < body.length; i++) { if (body[i] === '(') depth++; else if (body[i] === ')' && --depth === 0) break }
    awaitedSpans.push([at, i])
  }
  const out: Array<{ key: string; awaited: boolean }> = []
  for (const m of body.matchAll(/([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\(/g)) {
    const chain = m[1]!.replace(/\?\./g, '.')
    if (!/^(stop|destroy|dispose|shutdown|close|release|uninstall|cancel)/.test(chain.split('.').at(-1)!)) continue
    // shutdownWork only runs the stop it is handed (unawaited): that stop is the one classified.
    if (chain === 'shutdownWork') continue
    const pos = m.index!
    const line = body.slice(body.lastIndexOf('\n', pos) + 1, pos)
    out.push({ key: chain.replace(/^m\./, ''), awaited: /\bawait\b/.test(line) || awaitedSpans.some(([a, b]) => pos > a && pos < b) })
  }
  return out
}

describe('the switch stop\'s writers, from stopServer', () => {
  it('every stop of stopServer that is not awaited is classified (a new one: say what may still write after it)', () => {
    const unawaited = [...new Set(stopCalls().filter((c) => !c.awaited).map((c) => c.key))]
    expect(unawaited.length).toBeGreaterThan(50)
    const unknown = unawaited.filter((k) => !STOPS[k])
    expect(unknown, `classify these in STOPS (settled / short / none, and why): ${unknown.join(', ')}`).toEqual([])
  })

  it('every classified stop is still there (a removed one leaves the table)', () => {
    const found = new Set(stopCalls().map((c) => c.key))
    const stale = Object.keys(STOPS).filter((k) => !found.has(k))
    expect(stale).toEqual([])
  })

  it('each settled one is stopped by stopWritersForSwitch, and the final batch runs only after its settle', () => {
    const server = read('src/web/server.ts')
    const writers = functionBody(server, 'function stopWritersForSwitch(')
    for (const [key, [kind]] of Object.entries(STOPS)) {
      if (kind !== 'settled' || key === 'stopWritersForSwitch') continue
      expect(writers, key).toContain(key.split('.')[0])
    }
    expect(writers).toContain('quietGitWriters(WALNUT_HOME')
    expect(writers).toContain('finalCommit: false')
    expect(writers).toContain('compactionChild')
    const stop = functionBody(server, 'export async function stopServer(')
    // Stopped before the first await of the stop, settled right before the final batch.
    const entry = stop.indexOf('stopWritersForSwitch(')
    expect(entry).toBeGreaterThan(0)
    expect(stop.slice(0, entry)).not.toMatch(/\bawait\b/)
    expect(stop.indexOf('settleWritersForSwitch(')).toBeLessThan(stop.indexOf('finalStop.run('))
  })
})

/** Files with their exact count of git children spawned outside git-sync.ts, and where those run. */
const GIT_CHILDREN: Record<string, [number, string]> = {
  'src/providers/session-changes-core.ts': [1, 'reads a session\'s work dir (git diff), never the home'],
  'src/providers/turn-snapshot-core.ts': [1, 'snapshots a session\'s repo into its own refs; the main agent\'s session works in the home, so it asks the leader home gate (see below)'],
  'src/integrations/git-hub-gc.ts': [1, 'the companion\'s hub repo, never a leader\'s home'],
  'src/web/routes/git-bundle-push.ts': [1, 'the companion\'s hub repo, never a leader\'s home'],
  'src/core/self-repair/walnut-source.ts': [2, '`git --version`, and Walnut\'s own source checkout (self-repair), never the home'],
  'src/hooks/on-stop.ts': [1, 'a session\'s Stop hook: its own process, in the session\'s work dir'],
  'src/core/data-copy-compact.ts': [1, '`git check-ignore` of a copy it may compact: reads the index, takes no lock, writes nothing'],
  'src/providers/task-dir-inspect.ts': [1, 'in a host\'s process manager: reads the repos under a task\'s directory (no optional lock), and `worktree prune` in the checkout a removed work tree came from'],
  'src/providers/checkout-share-run.ts': [1, 'reads a new checkout and its sources, and refreshes the new checkout\'s own index: its own process (a git hook), never the home\'s repo'],
  'src/integrations/git-bundle-client.ts': [1, 'a bundle of the home\'s repo: refused in a quiet home and tracked for the stop (git-children.ts)'],
  'src/integrations/git-compaction-chain.ts': [1, 'the history rewrite\'s chain (cat-file, hash-object): runs in the forked compaction worker, which the switch stop waits for and which starts none in a quiet home'],
}

/** A file's code without its comments (a comment naming a call is not a call). */
function code(file: string): string {
  return fs.readFileSync(file, 'utf8').split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .map((l) => l.replace(/\s\/\/[^'"`]*$/, ''))
    .join('\n')
}

/** Files that build a git child's environment (src/lib/git-env.ts gitChildEnv), and what they run. */
const GIT_ENV_USERS: Record<string, string> = {
  'src/integrations/git-sync.ts': 'the data repo\'s git: its spawners refuse a start in a quiet home and track every child',
  'src/integrations/git-bundle-client.ts': 'a bundle of the home\'s repo: refused in a quiet home and tracked (git-children.ts)',
  'src/integrations/git-compaction-chain.ts': 'the history rewrite\'s chain, in the forked compaction worker (waited for by the switch stop)',
  'src/integrations/git-compaction-deliver.ts': 'the history rewrite\'s delivery to the hub, in the forked compaction worker (waited for by the switch stop)',
  'src/web/routes/git-bundle-push.ts': 'the companion\'s hub repo',
  'src/web/routes/git-http.ts': 'the companion\'s hub repo',
  'src/integrations/git-hub-gc.ts': 'the companion\'s hub repo',
  'src/core/self-repair/walnut-source.ts': 'Walnut\'s own source checkout',
  'src/core/session-git-diff.ts': 'a session\'s work dir (reads)',
  'src/core/host-server/host-file-build.ts': 'a host server build in its own folder',
  'src/core/tailscale-install.ts': 'brew, not git',
  'src/providers/vscode-server-core.ts': 'the editor\'s work dir',
}

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sources(p, out)
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('the switch stop\'s writers, as child processes', () => {
  it('every git child outside git-sync.ts is pinned (a new one under the home must use git-sync.ts\'s spawners)', () => {
    const found: Record<string, number> = {}
    for (const file of sources(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file)
      if (rel === path.join('src', 'integrations', 'git-sync.ts')) continue
      // spawnOffThread: src/lib/spawn-off-thread.ts's spawn under the name a file gives it beside node's own.
      // execFileAwake (src/lib/awake-deadline.ts) takes the execFile it runs first, then the program.
      const n = [...code(file).matchAll(/\b(?:(?:spawn|spawnOffThread|spawnSync|execFile|execFileSync|execSync|exec)\(|execFileAwake\([^,'"`]+,)\s*['"`]git[ '"`]/g)].length
      if (n) found[rel] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(GIT_CHILDREN).map(([k, [n]]) => [k, n])))
  })

  it('every file that builds a git child\'s environment is pinned (a git started through a variable is not missed)', () => {
    const users = sources(path.join(ROOT, 'src')).map((f) => path.relative(ROOT, f))
      .filter((rel) => rel !== path.join('src', 'lib', 'git-env.ts') && /\bgitChildEnv\b/.test(code(path.join(ROOT, rel))))
    expect(users.sort()).toEqual(Object.keys(GIT_ENV_USERS).sort())
  })

  it('git-sync.ts\'s spawners refuse a start in a quiet home and track every child for the stop', () => {
    const sync = read('src/integrations/git-sync.ts')
    for (const sig of ['export async function execGitGroup(', 'export async function execGitArgsRaw(', 'export function git(']) {
      const body = functionBody(sync, sig)
      expect(body, sig).toContain('refuseGitInQuiet(')
      if (/spawn\(/.test(body)) expect(body, sig).toMatch(/trackOwnGit\(/)
    }
    const client = functionBody(read('src/integrations/git-bundle-client.ts'), 'function runGit(')
    expect(client).toContain('refuseGitInQuiet(')
    expect(client).toContain('trackOwnGit(')
  })

  it('the server forks only the history rewrite and the search embedder; the rewrite is tracked for the stop and starts none in a quiet home', () => {
    const forks: Record<string, number> = {}
    for (const file of sources(path.join(ROOT, 'src'))) {
      const n = [...code(file).matchAll(/(?<!\w)fork\(/g)].length
      if (n) forks[path.relative(ROOT, file)] = n
    }
    // The embedder writes the search index (rebuildable); daemon-child-spawn.ts forks the daemon (its own state).
    expect(forks).toEqual({ 'src/web/server.ts': 1, 'src/lib/hybrid-search/embedder.ts': 1, 'src/providers/daemon-child-spawn.ts': 2 })
    const server = read('src/web/server.ts')
    const at = server.indexOf('fork(workerPath')
    expect(server.slice(at - 300, at)).toContain('gitQuietAt(WALNUT_HOME)')
    expect(server.slice(at, at + 300)).toContain('compactionChild = child')
  })
})

/**
 * The leader's clocks, from the source (review 2026-11-25, M1): a writer started by `void import(...).then(start)` with
 * its handle thrown away is in no stop of stopServer, and a link's events reach the server after the stop began. Every
 * periodic timer under src/ is found wherever it is (clock-scan.ts) and so is every module web/server.ts starts, and
 * each one that writes leader data either asks homeWritesStopped() first (stopWritersForSwitch calls
 * stopLeaderClocks() at the switch stop's start) or is stopped by stopServer before the final batch.
 */
const GATE = 'homeWritesStopped()'

/** A clock's tick asks the gate first: in its call, or in a function its call names. */
const gatedAt = (code: string, at: number): boolean => asksAt(code, at, GATE)

/** What stopServer runs before the final batch, and stopWritersForSwitch: where a `stopped` call must be. */
function stoppedBeforeFinalBatch(): string {
  const server = read('src/web/server.ts')
  const stop = functionBody(server, 'export async function stopServer(')
  // `a?.stop(` and `a.stop(` are one call.
  return (stop.slice(0, stop.indexOf('finalStop.run(')) + functionBody(server, 'function stopWritersForSwitch(')).replace(/\?\./g, '.')
}

/** Every module web/server.ts starts with a start* function (clock-scan.ts starterSpecs), as a path under src/. */
function serverStarters(): string[] {
  // The raw text: codeOf would take a glob string's `/*` for a comment's start.
  return starterSpecs(read('src/web/server.ts')).map((spec) => {
    const p = path.normalize(path.join('src/web', spec)).replace(/\.js$/, '.ts')
    return fs.existsSync(path.join(ROOT, p)) ? p : p.replace(/\.ts$/, '/index.ts')
  }).sort()
}

/**
 * Files that ask the gate where no scan of the source finds the writer: an event handler, or a timer armed again
 * through another function (a schedule() that a write calls, a retry a failure arms). A timer that names its own
 * function is found (clock-scan.ts rearmingIn, REARMING in clock-table.ts); these cannot be told from a one-shot by
 * their text. Plugins' own timers are not under src/ at all: their writes go through the plugin API and storage.
 */
const EVENT_GATES: Record<string, string> = {
  'src/core/sessions/away-work.ts': 'the stops that waited for a host\'s journals, sent when a drain is over or a look comes round: sendLateStops',
  'src/core/transfer/left-memory.ts': 'a host\'s connect brings the memory earlier moves left: asked before the look and before each task',
  'src/core/home-limits.ts': 'the bounds on this home\'s caches and logs, part of the task-dir sweep\'s round (or a follower\'s start): a round in flight asks before each store',
  'src/core/plugins/server-api.ts': 'a plugin\'s writes of tasks, config and router items, and its API timers (its own native timers outlive its dispose)',
  // Its gate (mayWrite) is the one the sync poll's and the notices' tables ask (plugin-sync-writes.ts,
  // plugin-notice-writes.ts): every entry of the three, tests/core/plugins/plugin-api-writes-guard.test.ts.
  'src/core/plugins/plugin-walnut-writes.ts': 'a plugin\'s writes of tasks, notes, config, its pull and its notices (one implementation, on this server or on the leader for a placed backend)',
  'src/core/plugins/plugin-storage.ts': 'a plugin\'s data files (plugin-data/), from any timer of the plugin',
  'src/core/plugins/plugin-bundle-warm.ts': 'the background evaluation of a plugin bundle\'s npm packages (a pause awaited in a loop): asked before each package and again once its wake turn is granted, so none is evaluated in a home being handed over; it writes no leader data itself (a package\'s own top level could)',
  'src/providers/daemon-connection.ts': 'a host\'s unsolicited events (session records, the queue, relayed sends, the offline journal): handleFrame',
  'src/core/sessions/engine-switch-watch.ts': 'the one-shot timer that looks again at a cut switch whose resume failed (tasks, sessions, the queue): resumeAgain',
  'src/core/offline-handover.ts': 'the offline journal\'s drain into session-requests.json and tasks (a link event): runOfflineHandover',
  'src/core/offline-merge/hand-back-date.ts': 'the tasks handed back again once the companion\'s journal is read (that drain\'s end): handBackAgainOnceRead',
  'src/core/org/thread-one-shape-notes.ts': 'the notes of that change at the end of a run, their lines read into the whole file: on a stopped home the lines stay, and the next run reads them',
  'src/core/org/thread-one-shape-run.ts': 'the change of every thread to today\'s shape, asked for by hand, writes one node after another: asked before each node, and the next run goes on from there',
  'src/core/org/thread-node-steps.ts': 'what a start gives older cards, one node after another: asked before each write, and the next start goes on from there',
  'src/core/org/thread-benchmark.ts': 'a Threads benchmark pass in flight (counts only, no model), checked before each node and before its one write of rows; a run-now checks before it counts and before it writes; its clock itself is stopped by stopServer',
  'src/web/routes/org-threads-sweep-v1.ts': 'the sweep\'s "Acknowledge all before" in flight writes one node after another (read marks only): asked before each node\'s write, and the answer says what is left',
  'src/core/org/thread-compact-run.ts': 'a compact of a node\'s threads in flight (one model read a thread): asked after each read, before that thread\'s record is written',
  'src/core/org/organize/ask-record.ts': 'the record of what was asked: asked before its file is written',
  'src/core/org/organize/ask.ts': 'the Organize key\'s request to the agents of its cards in flight: asked before each send',
  'src/core/org/thread-snooze-wake.ts': 'the wakes of ended snoozes, run by the thread reminder\'s timer (thread-recheck.ts, stopped before the final batch): a run asks before it reads or marks a thread',
  'src/core/cron/store.ts': 'the write of the triggers\' history that waited for its gap (cron-audit.json, at most one every CRON_AUDIT_WRITE_GAP_MS), checked before it writes; the engine\'s own stop writes it, before the final batch (the step "cron routine checks")',
  'src/core/chat-pending-cards.ts': 'the write of a conversation\'s hidden cards that waited their gap out (one write CARD_WRITE_GAP_MS after the first waiting card), checked before it writes and, held back, asked for again a gap later; the server\'s stop writes them itself (the step "waiting chat cards"). A card\'s journal line is appended in the request that brought it, as the store\'s own write was',
  'src/core/deferred-door-work.ts': 'the retry of deferred outward work (a re-arming timer)',
  'src/core/private-tasks/kept-digest.ts': 'the kept digest\'s two timers (re-arming)',
  'src/core/private-tasks/sync-gate.ts': 'the 2 s timer a config write arms: holds of services no longer shared are given back (task writes); started by wireSyncGate, a name the starter scan does not read',
  'src/core/approvals/store.ts': 'the expiry timer of each pending approval (one a record, armed at boot and at each ask): sweepExpired writes approvals/; started by initApprovals',
  'src/core/sessions/session-stop.ts': 'a session stop\'s retry and its fail deadline (each re-arms)',
  'src/core/sessions/subtask-notices.ts': 'the 3 s coalesce timers that flush edge notices into a session\'s queue',
  'src/core/sessions/turn-end-wait.ts': 'the turn-end wait\'s timer',
  'src/core/sessions/queue-after-turn.ts': 'the per-session release timers',
  'src/core/sessions/edit-hold.ts': 'the end of an open editor\'s lease, a timer per message, set again while its changed words are not saved (that writes nothing): endEditHold asks before it puts the row back in line, and the next server finds it in the queue file',
  'src/core/session-queue-spool.ts': 'the spool watch\'s drain',
  'src/core/pull-requests/pr-watch.ts': 'the task-link follow (an event) besides its clock',
  'src/core/history-ready-refresh.ts': 'a host\'s reconnect pass (a link event), which writes ready history views: asked once its wake turn is granted',
}

describe('the leader\'s clocks, from the source', () => {
  const resolved = (list: Clock[]): Array<Exclude<Clock, 'same'>> => {
    const out: Array<Exclude<Clock, 'same'>> = []
    for (const c of list) out.push(c === 'same' ? out.at(-1)! : c)
    return out
  }

  it('every periodic timer under src/ is classified, one entry a timer (a new one: say how a switch stop ends it)', () => {
    const found = clockFiles(ROOT)
    expect(Object.keys(found).length).toBeGreaterThan(150)
    const want = Object.fromEntries(Object.entries(CLOCKS).map(([f, list]) => [f, list.length]))
    const unknown = Object.keys(found).filter((f) => !(f in want))
    expect(unknown, `classify these in clock-table.ts CLOCKS: ${unknown.join(', ')}`).toEqual([])
    expect(found).toEqual(want)
  })

  it('each gated timer asks homeWritesStopped() first; each stopped one is stopped before the final batch', () => {
    const before = stoppedBeforeFinalBatch()
    for (const [file, list] of Object.entries(CLOCKS)) {
      const code = codeOf(read(file))
      const at = clocksIn(code)
      resolved(list).forEach(([kind, why, stop], i) => {
        if (kind === 'gated') expect(gatedAt(code, at[i]!.at), `${file} timer ${i + 1} (${why})`).toBe(true)
        if (kind === 'stopped') expect(before, `${file} timer ${i + 1}: its stop ${stop}`).toContain(stop!.replace(/\?\./g, '.'))
      })
    }
  })

  it('finds a starter in every shape the server uses, one right after another too', () => {
    // Two starters on neighbouring lines: the scan once took the 240 characters after the first with it and never saw the second.
    const close = "void import('../a.js').then((m) => m.startA()).catch(() => {})\n  void import('../b.js').then((m) => m.startB()).catch(() => {})\n"
    expect(starterSpecs(close)).toEqual(['../a.js', '../b.js'])
    // A module that starts nothing is not charged with the next line's starter.
    expect(starterSpecs("void import('../c.js').then((m) => m.readOnce(), () => {})\nvoid import('../d.js').then((m) => m.startD(), () => {})\n")).toEqual(['../d.js'])
    expect(starterSpecs("const { startE, other } = await import('../e.js')\n")).toEqual(['../e.js'])
    expect(starterSpecs("handle = (await import('../f.js')).startF({ on: true })\n")).toEqual(['../f.js'])
    expect(starterSpecs("const g = await import('../g.js')\n  if (ready) g.startG()\n")).toEqual(['../g.js'])
    expect(starterSpecs("const h = await import('../h.js')\n  h.read()\n")).toEqual([])
    expect(starterSpecs("import { router, startI, stopI } from './routes/i.js'\n")).toEqual(['./routes/i.js'])
    expect(starterSpecs("const [{ startJ, other }, { experimentalEnabled }, tm] = await Promise.all([\n  import('../j.js'), import('../k.js'), import('../l.js'),\n])\n")).toEqual(['../j.js'])
  })

  it('every module the server starts is classified (a starter with no clock of its own: a re-arming timer, a bus handler, a helper)', () => {
    const starters = serverStarters()
    expect(starters.length).toBeGreaterThan(100)
    const missing = starters.filter((f) => !(f in CLOCKS) && !(f in STARTERS))
    expect(missing, `classify these in clock-table.ts STARTERS: ${missing.join(', ')}`).toEqual([])
    const stale = Object.keys(STARTERS).filter((f) => !starters.includes(f) || f in CLOCKS)
    expect(stale).toEqual([])
    const before = stoppedBeforeFinalBatch()
    for (const [file, [kind, why, more]] of Object.entries(STARTERS)) {
      if (kind === 'gated') expect(codeOf(read(file)), `${file} (${why})`).toContain(GATE)
      if (kind === 'stopped') expect(before, `${file}: its stop ${more}`).toContain(more!.replace(/\?\./g, '.'))
      if (kind === 'helper') expect(CLOCKS, `${file}: its timer's file ${more}`).toHaveProperty([more!])
    }
  })

  it('every timer that arms its own function again is classified, one entry a timer; each gated one asks first', () => {
    const found = rearmingFiles(ROOT)
    // A kept timer (src/lib/kept-work.ts armKept) is a timer too.
    expect(rearmingIn('function look() { armKept(w, 10, async () => look()) }')).toHaveLength(1)
    expect(Object.keys(found).length).toBeGreaterThan(50)
    const want = Object.fromEntries(Object.entries(REARMING).map(([f, list]) => [f, list.length]))
    const unknown = Object.keys(found).filter((f) => !(f in want))
    expect(unknown, `classify these in clock-table.ts REARMING: ${unknown.join(', ')}`).toEqual([])
    expect(found).toEqual(want)
    const before = stoppedBeforeFinalBatch()
    for (const [file, list] of Object.entries(REARMING)) {
      const code = codeOf(read(file))
      const at = rearmingIn(code)
      resolved(list).forEach(([kind, why, stop], i) => {
        if (kind === 'gated') expect(gatedAt(code, at[i]!), `${file} re-arming timer ${i + 1} (${why})`).toBe(true)
        if (kind === 'stopped') expect(before, `${file} re-arming timer ${i + 1}: its stop ${stop}`).toContain(stop!.replace(/\?\./g, '.'))
      })
    }
  })

  it('a link\'s events and the re-arming timers ask the gate; every file that asks it is in a table', () => {
    for (const [file, why] of Object.entries(EVENT_GATES)) expect(codeOf(read(file)), `${file}: ${why}`).toContain(GATE)
    const frame = functionBody(read('src/providers/daemon-connection.ts'), '  private handleFrame(')
    const event = frame.indexOf('const event = msg as unknown as DaemonEvent')
    expect(event).toBeGreaterThan(frame.indexOf('this.resolveCommandFrame(msg)'))
    expect(frame.slice(event, event + 400)).toContain(`if (${GATE}) return`)
    // The bulk socket: after a main link's reconnect the daemon's first trusted client may be it (message, launch and
    // trigger events): asked right after the command replies, as handleFrame does.
    const conn = codeOf(read('src/providers/daemon-connection.ts'))
    // The bulk socket hands its data to handleBulkMessage (the main one to handleMessage).
    expect(conn.match(/ws\.on\('message', \(data\) => this\.handleBulkMessage\(/g), 'one bulk socket handler').toHaveLength(1)
    const handler = functionBody(read('src/providers/daemon-connection.ts'), '  private handleBulkMessage(')
    expect(handler.indexOf('this.resolveCommandFrame(msg)')).toBeGreaterThan(0)
    expect(handler.indexOf(`if (${GATE}) return`)).toBeGreaterThan(handler.indexOf('this.resolveCommandFrame(msg)'))
    expect(handler.indexOf(`if (${GATE}) return`)).toBeLessThan(handler.indexOf('this.takeRelay('))
    // The plugin API's writes (one implementation, run on this server or on the leader for a placed backend) are
    // enumerated from the source, each asking the gate under its own name: tests/core/plugins/plugin-api-writes-guard.test.ts.
    const handover = functionBody(read('src/core/offline-handover.ts'), 'export function runOfflineHandover(')
    expect(handover.slice(handover.indexOf('{'))).toMatch(/^\{\s*if \(homeWritesStopped\(\)\) return Promise\.reject/)
    // Two starters whose writer no scan finds (2026-12-06): a one-shot timer a host_exec run arms, and a bus handler.
    const grants = codeOf(read('src/core/hosts/exec-grants.ts'))
    expect(gatedAt(grants, grants.indexOf('runFlushTimer = setTimeout(')), 'the grants\' run flush timer').toBe(true)
    const learn = codeOf(read('src/core/stt/learn-from-sends.ts'))
    const heard = spanAt(learn, learn.indexOf("bus.subscribe('stt-learn-from-sends'"))
    expect(heard.indexOf(`if (${GATE}) return`)).toBeGreaterThan(0)
    expect(heard.indexOf(`if (${GATE}) return`)).toBeLessThan(heard.indexOf('noteSentWithDictations('))
    expect(heard.indexOf(`if (${GATE}) return`)).toBeLessThan(heard.indexOf('learnFromSend('))
    const syncGate = codeOf(read('src/core/private-tasks/sync-gate.ts'))
    expect(gatedAt(syncGate, syncGate.indexOf('pending = setTimeout(')), 'the sync gate\'s timer after a config write').toBe(true)
    const approvals = codeOf(read('src/core/approvals/store.ts'))
    const expiry = definitionOf(approvals, 'armExpiry')
    expect(expiry.indexOf(`if (${GATE}) return`)).toBeGreaterThan(0)
    expect(expiry.indexOf(`if (${GATE}) return`)).toBeLessThan(expiry.indexOf('sweepExpired('))
    // A held hand-back's recheck (a timer armed again through the phase) and a retrier's end both go through one function.
    const release = functionBody(read('src/core/sessions/turn-run.ts'), 'async function releaseHeldHandBack(')
    expect(release.slice(release.indexOf('{'))).toMatch(/^\{\s*if \(homeWritesStopped\(\)\) return/)
    const asking = sourcesUnder(path.join(ROOT, 'src')).map((f) => path.relative(ROOT, f))
      .filter((f) => f !== path.join('src', 'lib', 'leader-clocks.ts') && codeOf(read(f)).includes(GATE))
    const listed = (f: string) => f in EVENT_GATES || STARTERS[f]?.[0] === 'gated' || (CLOCKS[f] && resolved(CLOCKS[f]!).some(([k]) => k === 'gated')) || (REARMING[f] && resolved(REARMING[f]!).some(([k]) => k === 'gated'))
    expect(asking.filter((f) => !listed(f))).toEqual([])
  })

  it('a job that waited for its turn after a wake asks the gate again once the turn is granted', () => {
    // A switch's stop may begin while a job waits (up to the wake window's cap, src/core/background-turns.ts): the
    // gate asked when its timer fired is stale by then. A direct `backgroundTurn(` asks it after `await turn`; a
    // `withBackgroundTurn(` asks it inside the job it hands over, which runs only once granted (clock-scan.ts turnAsksIn).
    const askers = turnAskers(ROOT)
    let asks = 0
    for (const [file, list] of Object.entries(askers)) {
      for (const ask of list) {
        asks++
        expect(ask.gatedAfterGrant(GATE), `${file}: ${ask.call}('${ask.name}') asks ${GATE} once its turn is granted`).toBe(true)
      }
    }
    expect(asks, 'the direct askers (a new one is checked here too)').toBeGreaterThanOrEqual(5)
    // An ask in a shape the scan does not read (a name held in a variable) is not checked: none today.
    for (const file of sourcesUnder(path.join(ROOT, 'src')).map((f) => path.relative(ROOT, f))) {
      if (file.endsWith(path.join('core', 'background-turns.ts')) || file.endsWith(path.join('core', 'periodic-task.ts'))) continue
      const calls = [...codeOf(read(file)).matchAll(/(?<![\w.$])(?:withBackgroundTurn|backgroundTurn)\(/g)].length
      expect(calls, `${file}: every ask names its turn with a literal (clock-scan.ts turnAsksIn)`).toBe(askers[file]?.length ?? 0)
    }
    // runPeriodic hands over its job only after the wait, so each gated periodic clock's own gate (above) is asked
    // once the turn is granted.
    const periodic = codeOf(read('src/core/periodic-task.ts'))
    expect(periodic.indexOf('await turn')).toBeGreaterThan(0)
    expect(periodic.indexOf('await fn(ctx)')).toBeGreaterThan(periodic.indexOf('await turn'))
  })

  it('the switch stop stops the leader\'s clocks first, and a server\'s start runs them again', () => {
    const server = read('src/web/server.ts')
    const writers = functionBody(server, 'function stopWritersForSwitch(')
    expect(writers.indexOf('stopLeaderClocks()')).toBeGreaterThan(0)
    expect(writers.indexOf('stopLeaderClocks()')).toBeLessThan(writers.indexOf('quietGitWriters('))
    const start = functionBody(server, 'export async function startServer(')
    expect(start.indexOf('resumeLeaderClocks()')).toBeGreaterThan(start.indexOf('endGitQuiet(WALNUT_HOME)'))
  })
})

/**
 * No git writes into a data home that a leader switch is taking away or took away (src/lib/leader-home-gate.ts).
 * The 2026-11-26 red: the daemon's turn snapshot of the main agent's session (whose cwd is the home) wrote the empty
 * tree object into a handed-over home, which must stay byte for byte as it was. Every git argv literal of src/ that
 * may write (the gate's fail-closed rule: all but the read subcommands and read forms) is found here; its file is a daemon twin core whose runner asks deps.gitWriteRefused (and whose daemon
 * module hands it daemonGitWriteRefusal), or runs its git through git-sync.ts's spawners (refuseGitInQuiet with the
 * argv), or names why it never runs in a home. A new writing git anywhere fails here until it is one of those.
 */
describe('git writes into a data home under a leader switch', () => {
  /** Daemon twin cores: their runner asks the gate; the factory each daemon module builds them with. */
  const TWIN_GATED: Record<string, string> = {
    'src/providers/turn-snapshot-core.ts': 'createTurnSnapshots',
    'src/providers/git-commit-core.ts': 'createGitCommitCore',
    'src/providers/transfer-pack-core.ts': 'createTransferPack',
    'src/providers/workspace-core.ts': 'createWorkspaceCore',
  }
  /** Parts of a twin core that run its gated runner: the core that builds each, with the call that hands it over. */
  const RUNS_TWIN_GIT: Record<string, [string, string]> = {
    'src/providers/transfer-refs-core.ts': ['src/providers/transfer-pack-core.ts', 'createTransferRefs({ git: git,'],
  }
  /** Writers outside the twins: through git-sync.ts's gated spawners, or never in a home. */
  const OTHER_WRITERS: Record<string, ['git-sync' | 'never-a-home' | 'not-argv', string]> = {
    'src/integrations/git-sync.ts': ['git-sync', 'the data repo\'s own git: its spawners (checked below)'],
    'src/integrations/git-sync-large-files.ts': ['git-sync', 'the large-file lane runs the GitRunner git-sync.ts hands it (gitArgvRunnerAt)'],
    'src/core/plugins/linked-checkout.ts': ['git-sync', 'a linked plugin checkout, through execGitArgsGroup'],
    'src/providers/task-dir-park.ts': ['never-a-home', 'an idle clone in a task\'s own directory, in the host\'s process manager'],
    'src/core/host-server/host-file-build.ts': ['never-a-home', 'a host server build in its own folder'],
    'src/core/self-repair/walnut-source.ts': ['never-a-home', 'Walnut\'s own source checkout'],
    'src/web/routes/git-bundle-push.ts': ['never-a-home', 'the companion\'s hub repo'],
    'src/integrations/git-hub-gc.ts': ['never-a-home', 'the companion\'s hub repo (gc --auto after a push)'],
    'src/web/routes/test-host-fixture.ts': ['never-a-home', 'a test host\'s fixture repository'],
    'src/providers/host-facts-core.ts': ['not-argv', 'a table of tools asked for --version'],
    'src/providers/host-exec-clt.ts': ['not-argv', 'a list of tool names'],
    'src/providers/daemon-standalone.ts': ['not-argv', 'the table of answer handlers'],
    'src/core/plugins/update-status.ts': ['not-argv', 'a list of file suffixes'],
  }

  /**
   * The items of an argv literal's text, read with tests/helpers/source-literals.ts: a quoted
   * string's value (an empty one dropped), `?` for any other item (a variable, a spread).
   */
  function argvItems(text: string): string[] {
    const s = blankComments(text)
    const strings = new Map(sourceLiterals(s).filter((l) => l.quote === "'" || l.quote === '"').map((l) => [l.start, l]))
    const out: string[] = []
    for (let i = 0; i < s.length;) {
      const lit = strings.get(i)
      if (lit) { if (lit.value !== '') out.push(lit.value); i = lit.end; continue }
      if (/[,\s]/.test(s[i]!)) { i++; continue }
      out.push('?')
      const comma = s.indexOf(',', i)
      i = comma < 0 ? s.length : comma
    }
    return out
  }

  /** Every git argv literal of a file's code: `['git', 'x', ...]`, `git(['x', ...])`, `git(cwd, ['x', ...])`, `run('git', ['x', ...])`. */
  function gitArgvLiterals(src: string): string[][] {
    const out: string[][] = []
    const re = /(?:\[\s*(['"])git\1\s*,|\bgit\(\s*(?:[\w.]+\s*,\s*)?\[|\(\s*(['"])git\2\s*,\s*\[)([^\]]*)\]/g
    for (const m of src.matchAll(re)) {
      const argv = argvItems(m[3]!)
      if (argv.length) out.push(argv)
    }
    return out
  }

  it('finds the shapes', () => {
    expect(gitArgvLiterals("run(['git', 'write-tree'], o); git(['mktree'], {}); git(root, ['commit-tree', t]); run('git', ['add', '-A'])"))
      .toEqual([['write-tree'], ['mktree'], ['commit-tree', '?'], ['add', '-A']])
  })

  it('every file with a writing git argv is gated or pinned', () => {
    const found: Record<string, string[]> = {}
    for (const file of sources(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file)
      if (rel === path.join('src', 'lib', 'leader-home-gate.ts')) continue
      const writes = gitArgvLiterals(code(file)).filter((a) => gitArgvWrites(a)).map((a) => a[0]!)
      if (writes.length) found[rel] = [...new Set(writes)].sort()
    }
    expect(Object.keys(found).sort()).toEqual([...Object.keys(TWIN_GATED), ...Object.keys(RUNS_TWIN_GIT), ...Object.keys(OTHER_WRITERS)].sort())
  })

  it('a part of a twin core gets the core\'s own gated runner, and spawns nothing itself', () => {
    for (const [file, [core, call]] of Object.entries(RUNS_TWIN_GIT)) {
      expect(TWIN_GATED[core], file).toBeTruthy()
      expect(code(path.join(ROOT, core)), file).toContain(call)
      expect(code(path.join(ROOT, file)), file).not.toMatch(/\bspawn|\bexec(?:File)?(?:Sync)?\(|child_process/)
    }
  })

  it('each twin core\'s git runner asks the gate, and each daemon module builds it with daemonGitWriteRefusal', () => {
    const modules = sources(path.join(ROOT, 'src', 'providers')).filter((f) => path.basename(f).startsWith('daemon-')).map((f) => code(f))
    for (const [file, factory] of Object.entries(TWIN_GATED)) {
      expect(code(path.join(ROOT, file)), file).toMatch(/deps\.gitWriteRefused\(/)
      expect(code(path.join(ROOT, file)), file).toMatch(/deps\.gitReadEnv\(/)
      const builds = modules.flatMap((m) => [...m.matchAll(new RegExp(`\\b${factory}\\(\\{`, 'g'))].map((x) => m.slice(x.index!, x.index! + 1500)))
      expect(builds.length, factory).toBeGreaterThan(0)
      for (const b of builds) {
        const call = b.slice(0, b.indexOf('\n  })') + 1 || undefined)
        expect(call, factory).toContain('gitWriteRefused: daemonGitWriteRefusal')
        expect(call, factory).toContain('gitReadEnv: readOnlyGitEnv')
      }
    }
  })

  it('git-sync.ts\'s spawners and the bundle client hand the argv to refuseGitInQuiet; the others run through git-sync', () => {
    const sync = read('src/integrations/git-sync.ts')
    expect(functionBody(sync, 'export function git(')).toContain('refuseGitInQuiet(options?.cwd ?? WALNUT_HOME, args)')
    expect(functionBody(sync, 'export async function execGitGroup(')).toContain('refuseGitInQuiet(opts.cwd, command)')
    expect(functionBody(sync, 'export async function execGitArgsRaw(')).toContain('refuseGitInQuiet(opts.cwd, args)')
    expect(functionBody(read('src/integrations/git-bundle-client.ts'), 'function runGit(')).toContain('refuseGitInQuiet(repoDir, args)')
    for (const [file, [how]] of Object.entries(OTHER_WRITERS)) {
      if (how !== 'git-sync' || file === 'src/integrations/git-sync.ts') continue
      const c = code(path.join(ROOT, file))
      expect(c, file).not.toMatch(/\b(?:spawn|spawnSync|execFile|execFileSync|execSync|exec)\(\s*['"`]git[ '"`]/)
      expect(c, file).toMatch(/from '[./]+(?:integrations\/)?git-sync\.js'|\bgit: GitRunner\b/)
    }
  })
})
