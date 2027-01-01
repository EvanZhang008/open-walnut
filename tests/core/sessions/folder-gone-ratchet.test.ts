/**
 * Every path that can refuse a session's start, resume, Retry or delivery because its
 * working folder is gone records that fact (src/core/sessions/folder-gone.ts), so the
 * session panel, the message row and the toast offer to continue in a new folder.
 *
 * 2026-10-30: the server's pre-flight parked a peer's message on a gone folder, the
 * Retry button spawned into the same folder, and nothing offered a way on. Each path had
 * its own check and none said "the history is still here". This test enumerates, from the
 * source, every place a gone-folder refusal is made or a delivery failure is classified,
 * and fails when a new one appears until it is listed here with how it reports the folder.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { FOLDER_GONE_RE as SERVER_RE, isFolderGoneReason } from '../../../src/core/sessions/folder-gone-words.js'
import { FOLDER_GONE_RE as WEB_RE } from '../../../web/src/utils/folder-gone.js'
import { classifyDeliveryFailure } from '../../../src/providers/delivery-failure.js'
import { parkMeansNeverRan } from '../../../src/core/sessions/undelivered-requests.js'
import { taskDirPlaceOf } from '../../../src/core/sessions/task-dir-place.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')

/** A gone-folder refusal is made, or a failure that may be one is consumed. */
const MARKERS = [
  /new CwdMissingError\(/,
  /cwd does not exist on this host/,
  /Working directory no longer exists/,
  /deps\.cwdExists\(/,
  /classifyDeliveryFailure\(/,
]

/** How each file's members report a gone folder. `records`: the file itself calls the recorder. */
const KNOWN: Record<string, { count: number; how: string; records: boolean }> = {
  'src/providers/cwd-check.ts': { count: 2, how: 'the pre-flight: makes the refusal (CwdMissingError); its callers record it', records: false },
  'src/providers/claude-code-session.ts': { count: 5, how: 'spawn catch, settleResumeFailure, processNextNow catch and the ACP drain all call noteFolderGoneOnce; the ACP drain classifies its failure once, which also covers a paused budget and a setting that refuses the engine (engine_config), neither of them a folder, and parks a gone folder with parkOnGoneFolder', records: true },
  'src/providers/delivery-failure.ts': { count: 3, how: 'the classifier (its words, its definition, its permanent shorthand): reads the words as cwd_missing (permanent)', records: false },
  'src/providers/daemon-session-start.ts': { count: 1, how: "the daemon's start check: words the classifier reads as cwd_missing", records: false },
  'src/core/session-auto-recover.ts': { count: 1, how: 'restart recovery: deps.noteFolderGone on the cwd_missing verdict', records: true },
  'src/core/sessions/delivery-retry.ts': { count: 1, how: 'reads an old park\'s words as a verdict: a gone folder (cwd_missing) is left for a person, never tried again by the clock; recorded where the park was made', records: false },
  'src/core/sessions/undelivered-requests.ts': { count: 1, how: 'reads a gone-folder park as a message that never ran, so its asker is told it was not delivered', records: false },
  'src/providers/host-judged-runner.ts': { count: 2, how: 'a start or a Restart of a host-run session whose folder the leader could not make ready (session-folder-prep.ts) fails as the spawn fails it; the Restart records it with noteFolderGone, the host-judged send parks and records it (claude-code-session.ts parkOnGoneFolder)', records: true },
  'src/core/sessions/task-start.ts': { count: 1, how: 'reads a failed start only for engine_config (a setting refuses it: 422, retry after the setting changes); a gone folder there was recorded by the spawn catch (claude-code-session.ts noteFolderGoneOnce)', records: false },
  'src/core/session-hooks/builtins.ts': { count: 1, how: "the turn-end detector's notification names the way on (Open the session to continue it in a new folder)", records: false },
}

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* sourceFiles(p)
    else if (/\.(ts|tsx|mjs|cjs)$/.test(entry.name)) yield p
  }
}

/** Code lines only: a comment that names the words is not a path. */
function codeLines(text: string): string[] {
  return text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
}

describe('every gone-folder refusal is recorded', () => {
  it('the source has exactly the known members, each reporting the folder', () => {
    const found: Record<string, number> = {}
    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file)
      if (rel.startsWith('src/core/sessions/folder-gone')) continue
      const n = codeLines(fs.readFileSync(file, 'utf8')).filter((l) => MARKERS.some((m) => m.test(l))).length
      if (n > 0) found[rel] = n
    }
    const unknown = Object.keys(found).filter((f) => !KNOWN[f])
    expect(unknown, `a new path can fail on a gone folder: make it record the folder (noteFolderGone in src/core/sessions/folder-gone.ts) and list it here: ${unknown.join(', ')}`).toEqual([])
    for (const [file, known] of Object.entries(KNOWN)) {
      expect(found[file] ?? 0, `${file}: ${known.how}. The count changed: check the new member records the gone folder, then update this list`).toBe(known.count)
      if (known.records) expect(fs.readFileSync(path.join(ROOT, file), 'utf8')).toMatch(/noteFolderGone/)
    }
  })

  it('the session controls that would spawn into a gone folder ask first', () => {
    const lifecycle = fs.readFileSync(path.join(ROOT, 'src/core/sessions/session-lifecycle.ts'), 'utf8')
    // Retry (both of its spawning branches) and Restart.
    expect(lifecycle.match(/folderGoneForRetry\(sessionId, record\)/g)?.length).toBe(2)
    expect(lifecycle).toMatch(/restartSession[\s\S]*noteFolderGone\(sessionId\)[\s\S]*code: 'folder_gone'/)
  })

  it('a gone folder inside the task\'s own workspace is made again, never offered away (workspaces/remake.ts)', () => {
    // 2026-11-16: a completed task's cleaned-up workspace stopped every later message at the
    // gone folder. The one recorder and the button hand such a folder to the remake, and the
    // spawn's folder check waits for it before it refuses.
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    const gone = read('src/core/sessions/folder-gone.ts')
    expect(gone).toMatch(/async function noteFolderGoneNow[\s\S]*?kickRemake\(/)
    expect(gone).toMatch(/async function continueNow[\s\S]*?remakeForGoneFolder\(/)
    // One preparation for every start (session-folder-prep.ts): the runner's spawn and every hand to a host.
    const prep = read('src/providers/session-folder-prep.ts')
    expect(prep).toMatch(/export async function prepareSessionFolder[\s\S]*?checkCwdExists\([\s\S]{0,900}remakeForGoneFolder\(/)
    const spawn = read('src/providers/claude-code-session.ts')
    expect(spawn).toMatch(/prepareSessionFolder\(\{ taskId: this\.taskId, cwd: resolvedCwd[\s\S]{0,2500}new CwdMissingError\(/)
    // The host path's refusals take the same way: parked and recorded on the leader.
    expect(read('src/providers/host-judged-send.ts')).toMatch(/async function parkWaitingOnGoneFolder[\s\S]*?parkOnGoneFolder\(/)
    expect(spawn).toMatch(/export async function parkOnGoneFolder[\s\S]*?noteFolderGoneOnce\(/)
  })

  it('every way a remake ends without the folder sends the session on, and only a folder of the user\'s own keeps the button (2026-12-24)', () => {
    // A workspace that could not be made again (an expired sign-in) kept its message 2 h 55 min, then gave it up.
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    const remake = read('src/core/workspaces/remake.ts')
    const kick = remake.slice(remake.indexOf('export async function kickRemake('), remake.indexOf('export async function gaveUpWorkspace('))
    // The one end of a followed remake: gone on where it was made again, else moved, and a wait ends only when neither can.
    expect(kick).toMatch(/outcome === 'present'\) return resumeAfterRemake\([\s\S]*?noteFolderGone\(sid, \{[^}]*remake: false \}\)[\s\S]*?if \(await walnutBringsBack\(sid\)[^\n]*\) continue[\s\S]*?endFolderWaits\(/)
    // No other way out of it: a new early return would leave its messages waiting.
    const end = kick.slice(kick.indexOf('const outcome = await'), kick.indexOf('})().catch('))
    expect(end.match(/\breturn\b/g)).toHaveLength(1)
    expect(end.match(/\bcontinue\b/g)).toHaveLength(1)
    const gone = read('src/core/sessions/folder-gone.ts')
    // Its code lines only, so the two blocks are read next to each other whatever is said between them.
    const note = gone.slice(gone.indexOf('async function noteFolderGoneNow(')).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')).join('\n')
    // The remake's end (remake: false) reaches the move too, not only a first refusal.
    expect(note).toMatch(/if \(record\.taskId && opts\.remake !== false\) \{\n[^\n]*\nif \(await kickRemake\([^\n]*return null\n\}\nif \(record\.taskId\) \{\n[^\n]*\nback = await bringBackOwnTaskDir\(/)
    // The delivery clock asks in the same order after a restart.
    expect(read('src/core/sessions/folder-wait.ts')).toMatch(/export async function folderIsBackFor[\s\S]*?kickRemake\([\s\S]*?bringBackOwnTaskDir\(/)
    // Moved by itself: the task's own directory and its workspace, nothing else.
    expect(read('src/core/sessions/task-dir-bring-back.ts')).toMatch(/if \(\(place !== 'inside' && !lost\) \|\| !\(await movesSessionsHere\(sessionId\)\)\) return 'no'/)
  })

  it('a gone folder that is the task\'s own directory, or in it, is brought back, never offered away (task-dir-place.ts)', () => {
    // 2026-12-07: a completed task reopened a week later refused a message, its task directory gone
    // (the sweep removes it 7 days after completion); another task's session ran in a clone inside its
    // task directory, gone with it. The recorder and the delivery clock bring both back, and the asker
    // hears its message is on its way (walnutBringsBack).
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    const gone = read('src/core/sessions/folder-gone.ts')
    const bring = read('src/core/sessions/task-dir-bring-back.ts')
    expect(gone).toMatch(/async function noteFolderGoneNow[\s\S]*?kickRemake\([\s\S]{0,1200}bringBackOwnTaskDir\(/)
    const wait = read('src/core/sessions/folder-wait.ts')
    expect(wait).toMatch(/export async function folderIsBackFor[\s\S]*?folderState\([\s\S]*?bringBackOwnTaskDir\(/)
    expect(wait).toMatch(/export async function waitsForFolderNow[\s\S]*?walnutBringsBack\(/)
    // A session goes on in another folder by itself only where its whole row is written: never on a
    // follower's copy, never a row its host judges (its folder fields are the host's).
    expect(bring).toMatch(/export async function bringBackOwnTaskDir[\s\S]*?movesSessionsHere\(sessionId\)[\s\S]*?continueInNewFolder\(/)
    // The move waits for the refused batch to park: the spawn's error notes the folder before the
    // queue's settle parks it, and a move before that sent nothing (2026-12-08, on prod: the row
    // waited 90 s for the clock and its asker heard it was not delivered).
    expect(bring).toMatch(/export async function bringBackOwnTaskDir[\s\S]*?if \(o\.afterRefusal\) await batchSettled\(sessionId\)\s*\n(\s*\/\/[^\n]*\n)*\s*const r = await continueInNewFolder\(sessionId, \{[^}]*expectFrom: cwd \}\)/)
    // A follower moves only a row it judges itself (a host's own service); a row its host judges is
    // moved by that host, where the row is written (continueOnJudgingHost), never here.
    expect(bring).toMatch(/export async function movesSessionsHere[\s\S]*?isFollower\(\)[\s\S]*?rowOwnedHere\(record, thisHostKey\(\)\)/)
    expect(gone).toMatch(/async function continueWhereWritten[\s\S]*?!isFollower\(\) && judgingHostOf\(sessionId\)[\s\S]*?continueOnJudgingHost\(/)
    expect(read('src/core/session-channel/host-calls.ts')).toMatch(/'continueFolderHere'/)
    expect(read('src/core/sessions/host-lifecycle.ts')).toMatch(/export \{ continueFolderHere \} from '\.\/task-dir-bring-back\.js'/)
    // On the host, its own row's files are on its own disk (its follower link to itself only reads), it
    // never starts a new conversation by itself (its leader's), and it moves only from the folder its
    // leader saw (review, 2026-12-08).
    expect(gone).toMatch(/async function continueNow[\s\S]*?const record = ownRowHere\(raw\)[\s\S]*?opts\.expectFrom !== undefined && record\.cwd !== opts\.expectFrom[\s\S]*?isSessionProcessAlive\(raw\)/)
    expect(gone).toMatch(/function ownRowHere[\s\S]*?!execHostOf\(record\)/)
    expect(gone).toMatch(/moved === 'missing' && \(by\.startsWith\('walnut:'\) \|\| opts\.noFresh\)/)
    expect(bring).toMatch(/export async function continueFolderHere[\s\S]*?noFresh: true/)
    expect(bring).toMatch(/export async function continueOnJudgingHost[\s\S]*?expectFrom: from[\s\S]*?updateSessionRecordConditionally\(/)
    expect(wait).toMatch(/export async function walnutBringsBack[\s\S]*?cannotBringBack\([\s\S]*?movesSessionsHere\(sessionId\)/)
    // One answer to "does Walnut bring this folder back": nothing reads the workspace half alone.
    const readers = new Set<string>()
    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
      if (codeLines(fs.readFileSync(file, 'utf8')).some((l) => /remakeBringsBack\(/.test(l))) readers.add(path.relative(ROOT, file))
    }
    expect([...readers].sort()).toEqual(['src/core/sessions/folder-wait.ts', 'src/core/workspaces/remake.ts'])
    // Where a folder sits in a task's directory, segment by segment.
    const own = '/home/me/.local/state/open-walnut/tasks/mab122cd-a122'
    const cases: Array<[string, 'self' | 'inside' | null]> = [
      [own, 'self'],
      [`${own}/`, 'self'],
      [`${own}/walnut`, 'inside'],
      [`${own}/walnut/web/src`, 'inside'],
      [`${own}-old`, null],
      [`${own}/../mab122cd-3970`, null],
      ['/home/me/.local/state/open-walnut/tasks', null],
      ['/home/me/notes/Projects/garden', null],
      ['relative/path', null],
    ]
    for (const [cwd, want] of cases) expect(taskDirPlaceOf(own, cwd), cwd).toBe(want)
  })

  it('every daemon command that removes folders in task directories is listed with the way its sessions come back', () => {
    // A new way to remove a task directory, or folders in one, is a new member of this class: list it
    // here once a session that worked there gets its folder back (bringBackOwnTaskDir).
    const KNOWN_TASKDIR_COMMANDS: Record<string, string> = {
      'taskdir.ensure': 'makes one; what brings a removed one back',
      'taskdir.list': 'reads',
      'taskdir.sizes': 'reads',
      'taskdir.remove': 'removes a completed task\'s whole directory (task-dir-sweep.ts): ownTaskDirPlace self or inside',
      'taskdir.prune': 'removes a finished task\'s clean clones and build output: a session in a clone is inside, it goes on in the directory',
      'taskdir.pruneBuilds': 'removes build output only, never a folder a live session works in',
      'taskdir.pruneCaches': 'removes package caches, outside any task directory',
      'taskdir.packFiles': 'keeps idle files compressed in place, removes no folder',
      'taskdir.pruneRepos': 'removes an open task\'s idle clean clones, never its latest, one a live session or process works in or has a file open',
    }
    const found = new Set<string>()
    // Every daemon module, so a command that moves to another file is still found.
    const dir = path.join(ROOT, 'src/providers')
    for (const f of fs.readdirSync(dir).filter((n) => n.startsWith('daemon') && n.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8')
      for (const m of text.matchAll(/case '(taskdir\.[A-Za-z]+)'/g)) found.add(m[1])
    }
    expect([...found].sort()).toEqual(Object.keys(KNOWN_TASKDIR_COMMANDS).sort())
  })

  it('the server, the web copy, the classifier and the never-ran test read the same words', () => {
    expect(WEB_RE.source).toBe(SERVER_RE.source)
    expect(WEB_RE.flags).toBe(SERVER_RE.flags)
    const reasons = [
      'Working directory no longer exists: /Users/me/notes/Projects/garden',
      'Working directory no longer exists on devbox: /home/me/gone',
      'start: cwd does not exist on this host (devbox): /home/me/gone',
    ]
    for (const r of reasons) {
      expect(isFolderGoneReason(r)).toBe(true)
      expect(classifyDeliveryFailure(new Error(r))).toMatchObject({ kind: 'permanent', code: 'cwd_missing' })
      expect(parkMeansNeverRan(r)).toBe(true)
    }
    // Not set is a different problem: no folder to be gone.
    expect(isFolderGoneReason('Working directory not set')).toBe(false)
  })
})
