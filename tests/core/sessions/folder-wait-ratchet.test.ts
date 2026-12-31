/**
 * A message parked because its session's folder was gone is sent once the folder is back, whichever
 * way it came back (src/core/sessions/folder-wait.ts). 2026-11-24: a host's rows parked on a
 * released workspace stayed parked for hours after the workspace was made again, because only the
 * one remake path that asked the host sent them; every other way back (Continue in a new folder, a
 * restored task directory, a folder made again by hand, a host restart, the CLI simply resuming in
 * that folder) left them behind.
 *
 * The release therefore sits where every way back ends, not on each way back:
 *  1. every delivery take (a row leaves the queue for a CLI) is preceded by unparkRowsAhead, so the
 *     rows that waited on the folder ride ahead of the row going out. A new take fails here until it
 *     calls it or is listed with why it needs none;
 *  2. every way a folder comes back (or a session moves to another one) is listed with the release
 *     that covers it. A new caller of one of those fails here until it is listed;
 *  3. only a person's press releases rows Walnut did not mark: `pick: 'all'` comes from the press (and
 *     from a remake's end only for a press it recorded while on its way);
 *  4. no reader tells an asker or a person "not delivered" of a row that waits on its folder, and a
 *     reader that tells drops the row's mark, so a row told it failed never goes by itself.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* sourceFiles(p)
    else if (/\.(ts|tsx|mjs)$/.test(entry.name)) yield p
  }
}

const codeLines = (text: string) => text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))

function callsOf(re: RegExp, defs: RegExp): Record<string, number> {
  const found: Record<string, number> = {}
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    const n = codeLines(fs.readFileSync(file, 'utf8')).filter((l) => re.test(l) && !defs.test(l)).length
    if (n > 0) found[rel] = n
  }
  return found
}

/** A row leaves the queue for a CLI (or for the host that runs the CLI). */
const TAKE = /\b(markProcessing|markNextProcessing|takeLinesForHost)\(/
const TAKE_DEF = /function (markProcessing|markNextProcessing|takeLinesForHost)\b/

/** The queue's own takes ask themselves again (spokeMeanwhile: a person's word ended a Stop as they ran): no new take. */
const TAKES_AGAIN = 'src/core/session-message-queue.ts'

/** Each file's takes, and how the rows that waited on the folder ride ahead of each. */
const TAKES: Record<string, { count: number; how: string }> = {
  'src/providers/claude-code-session.ts': { count: 4, how: 'processNextNow and the mid-turn write call unparkRowsAhead right before markProcessing; drainAcpQueue calls it before the ACP drain and the steer (both markNextProcessing)' },
  'src/providers/host-judged-send.ts': { count: 1, how: 'deliver calls unparkRowsAhead before takeLinesForHost when the send wakes the CLI' },
  'src/providers/host-resume.ts': { count: 1, how: 'takes by id the lines it peeked after unparkWaiting (the runner\'s unparkRowsAhead)' },
}

/** A folder made again, or a session or task pointed at a folder. */
const RETURN = /\b(remakeForGoneFolder|restoreOwnTaskDir|ensureTaskDirOnHost|adoptNewCwd|continueInNewFolder|moveTaskCwd)\(/
const RETURN_DEF = /function (remakeForGoneFolder|restoreOwnTaskDir|ensureTaskDirOnHost|adoptNewCwd|continueInNewFolder|moveTaskCwd)\b/

const RIDES = 'the next delivery takes the waiting rows with it (unparkRowsAhead), and the delivery clock sends them once the folder is there (folderIsBackFor)'
/** Each file's ways back, and what releases the rows that waited when one ends. */
const RETURNS: Record<string, { count: number; how: string }> = {
  'src/providers/claude-code-session.ts': { count: 1, how: `adoptNewCwd's definition site is a method; ${RIDES}` },
  'src/providers/session-folder-prep.ts': { count: 2, how: `a spawn's own preparation: the delivery it prepares is a take; ${RIDES}` },
  'src/web/routes/sessions.ts': { count: 1, how: "the person's button: continueInNewFolder sends every row on the folder (pick 'all')" },
  'src/web/routes/api-v1.ts': { count: 1, how: `makes the caller's own task directory; ${RIDES}` },
  'src/core/sessions/start-placement.ts': { count: 2, how: `a start's folder: a new session has no row parked on it; ${RIDES}` },
  'src/core/sessions/task-dir-bring-back.ts': { count: 3, how: 'a session in a folder inside its task directory goes on in the directory by the button\'s own way (continueInNewFolder, which sends what waited), on the host that judges it when it is a host\'s; its leader remakes a workspace first (the remake\'s end sends what waited, else folderIsBack)' },
  'src/core/sessions/task-dir-place.ts': { count: 2, how: `restores or makes the task directory; ${RIDES}` },
  'src/core/sessions/engine-switch.ts': { count: 1, how: `a new session's folder; ${RIDES}` },
  'src/core/sessions/quick-start.ts': { count: 3, how: `a start's folder; ${RIDES}` },
  'src/core/sessions/task-start.ts': { count: 2, how: `a start's folder; ${RIDES}` },
  'src/core/sessions/folder-gone.ts': { count: 6, how: 'the button itself: it sends what waited (folderIsBack / sendWaiting), with the pick of who pressed it; the recorder and the clock send what waited on a directory made again' },
  'src/core/sessions/org-own-folder.ts': { count: 1, how: `a VP's move into its own folder; ${RIDES}` },
  'src/core/transfer/move-unstarted.ts': { count: 1, how: `a task with no session moved to another host: a session it gets later has no row parked on it; ${RIDES}` },
  'src/core/transfer/task-work.ts': { count: 1, how: `a task moved to another host starts there; ${RIDES}` },
  'src/core/workspaces/remake.ts': { count: 2, how: "a remake's end calls continueInNewFolder as Walnut (pick 'waited'); kickRemake's remake ends there too" },
  'src/core/pods/host.ts': { count: 1, how: `the task's folder in its new pod, before a session runs there; one opened again sends what waited itself (manager.ts sendPending); ${RIDES}` },
  'src/core/pods/checks.ts': { count: 1, how: `the task's folder on the machine its trigger checks run on, where no session is, and on its own pod, where it stands already; ${RIDES}` },
  'src/core/hosts/host-mcp-images.ts': { count: 1, how: 'a folder for images, no session moves; nothing waits on it' },
}

describe('a message that waited on a gone folder goes once the folder is back, whichever way', () => {
  it('every delivery take lets the rows that waited on the folder ride ahead', () => {
    const { [TAKES_AGAIN]: again, ...found } = callsOf(TAKE, TAKE_DEF)
    expect(again, 'only the two re-asks').toBe(2)
    expect(found, 'a new delivery take must call unparkRowsAhead first (core/session-queue-park.ts), or be listed here with why it needs none').toEqual(
      Object.fromEntries(Object.entries(TAKES).map(([f, k]) => [f, k.count])),
    )
    for (const file of Object.keys(TAKES)) {
      if (file === 'src/providers/host-resume.ts') continue
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(/unparkRowsAhead\(/)
    }
    expect(fs.readFileSync(path.join(ROOT, 'src/providers/host-resume.ts'), 'utf8')).toMatch(/unparkWaiting\(sid\)/)
    expect(fs.readFileSync(path.join(ROOT, 'src/providers/claude-code-session.ts'), 'utf8')).toMatch(/unparkWaiting: \(sid\) => unparkRowsAhead\(sid, stopFence\)/)
  })

  it('every way a folder comes back is listed with the release that covers it', () => {
    const found = callsOf(RETURN, RETURN_DEF)
    expect(found, 'a new way a folder comes back (or a session moves) must be listed here with what sends the rows that waited').toEqual(
      Object.fromEntries(Object.entries(RETURNS).map(([f, k]) => [f, k.count])),
    )
  })

  it('every reader that calls a park "never ran" first asks whether it waits on the folder', () => {
    // 2026-11-24: a row waiting 21 s for its workspace was reported to its sender as not delivered.
    const found = callsOf(/\bparkMeansNeverRan\(/, /function parkMeansNeverRan\b/)
    expect(Object.keys(found).sort(), 'a new reader of parkMeansNeverRan must ask waitsForFolderNow (folder-wait.ts) before it says "not delivered"').toEqual([
      'src/core/sessions/session-request-notify.ts', 'src/core/sessions/undelivered-requests.ts', 'src/core/user-status-sync.ts',
    ])
    for (const file of Object.keys(found)) expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(/waitsForFolderNow\(/)
    // Each tells someone (an asker, or the user's status) and drops the mark when it does.
    for (const file of Object.keys(found)) expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(/noteToldUndelivered\(/)
  })

  it("only a person's press sends rows Walnut did not mark", () => {
    const all: string[] = []
    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      codeLines(fs.readFileSync(file, 'utf8')).forEach((l) => { if (/'all'/.test(l) && /pick|FolderWaitPick/.test(l)) all.push(rel) })
    }
    // folder-gone.ts derives it from who pressed (and passes a host's own 'all' on); folder-wait.ts
    // defines the type and reads it; remake.ts passes it for a press it recorded (notePressedDuringRemake);
    // task-dir-bring-back.ts takes the leader's pick on the host that moves its own session (continueFolderHere).
    expect([...new Set(all)].sort()).toEqual(['src/core/sessions/folder-gone.ts', 'src/core/sessions/folder-wait.ts', 'src/core/sessions/task-dir-bring-back.ts', 'src/core/workspaces/remake.ts'])
    const gone = fs.readFileSync(path.join(ROOT, 'src/core/sessions/folder-gone.ts'), 'utf8')
    expect(gone).toMatch(/const pick: FolderWaitPick = opts\.pick \?\? \(by\.startsWith\('walnut:'\) \? 'waited' : 'all'\)/)
    const remake = codeLines(fs.readFileSync(path.join(ROOT, 'src/core/workspaces/remake.ts'), 'utf8')).filter((l) => /'all'/.test(l))
    expect(remake).toHaveLength(1)
    expect(remake[0]).toMatch(/pressed\.has\(/)
  })
})

describe('a gone folder Walnut brings back is a wait, never a failure (2026-12-23)', () => {
  // Ten messages to reopened tasks were recorded as failed while their released workspace was made
  // again. The one park every path uses decides it, so a new path that parks on a gone folder has it.
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  /** A top-level function, whole: from `head` to the brace that closes it at the line's start. */
  const bodyOf = (src: string, head: string): string => {
    const at = src.indexOf(head)
    expect(at, head).toBeGreaterThanOrEqual(0)
    return src.slice(at, src.indexOf('\n}\n', at))
  }

  it('every batch park asks whether the folder comes back, and nothing else parks on a gone folder', () => {
    expect(bodyOf(read('src/core/session-queue-park.ts'), 'export async function parkMessages(')).toContain('await folderParkReason(messages[0].sessionId,')
    const parks: string[] = []
    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file)
      if (codeLines(fs.readFileSync(file, 'utf8')).some((l) => /parkIfQueued\([^\n]*(no longer exists|folderGone|goneCwd)/.test(l))) parks.push(rel)
    }
    expect(parks, 'park a gone folder through parkMessages, which says a wait when Walnut brings the folder back').toEqual([])
  })

  it('a session at rest is moved out of its gone folder before anything starts it', () => {
    const runner = read('src/providers/claude-code-session.ts')
    const next = runner.slice(runner.indexOf('private async processNextNow('))
    const moved = next.indexOf('await moveOutOfGoneFolder(sessionId)')
    expect(moved).toBeGreaterThan(0)
    // Before the host's resume, an ACP attach and the Claude resume: whichever starts it.
    for (const start of ['resumeAtRestOnHost(', 'maybeAttachAcpSession(', 'nativeResumeWrapper(']) expect(moved, start).toBeLessThan(next.indexOf(start))
    const prep = bodyOf(read('src/providers/session-folder-prep.ts'), 'export async function prepareHostSessionFolder(')
    const left = prep.indexOf('await moveOutOfGoneFolder(sid)')
    expect(left).toBeGreaterThan(0)
    expect(left).toBeLessThan(prep.indexOf('prepareFolderForHost('))
  })

  it('every queue view shows it as waiting', () => {
    for (const f of ['src/web/routes/session-chat.ts', 'src/core/sessions/host-queue-rows.ts']) expect(read(f), f).toMatch(/presentFolderWait\(presentAfterTurn\(r\)\)/)
  })

  it('the mark is dropped only where the words of the park go with it', () => {
    // 2026-12-24: a reader dropped the mark alone, and the row stood under "it goes by itself" with nothing to send it.
    expect(callsOf(/delete \w+\.folderWait\b|folderWait: undefined|\.folderWait = (?!true)/, /^$/), 'end the wait through dropFolderWait (sessions/folder-wait.ts), which rewrites the reason in the same write').toEqual({
      // parkRow (a new reason) and leaveParked (the row is parked no more).
      'src/core/queue-held-spans.ts': 2,
      'src/core/sessions/folder-wait.ts': 1,
    })
    const text = fs.readFileSync(path.join(ROOT, 'src/core/sessions/folder-wait.ts'), 'utf8')
    const drop = text.slice(text.indexOf('export async function dropFolderWait('))
    expect(drop.slice(0, drop.indexOf('\n}\n'))).toContain('if (m.parkedReason === FOLDER_COMING_REASON) parkRow(m, gone)')
    // A read of the user's status ends no wait: it would tell nobody (the remake's end and the clock do).
    expect(fs.readFileSync(path.join(ROOT, 'src/core/user-status-sync.ts'), 'utf8')).toContain('if (m.parkedReason === FOLDER_COMING_REASON || await waitsForFolderNow(m)) continue;')
  })
})
