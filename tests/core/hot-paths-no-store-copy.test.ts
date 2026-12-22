/**
 * The readers that run on every change read the stores' own rows and copy only what they keep.
 *
 * A host slice is rebuilt on every task and session change, for every connected host: it reads the
 * stores' own rows and copies only what it ships. 2026-11-24: buildHostSlice copied all ~7.5k
 * session rows (listSessions) and, with a lead in the slice, all ~8k tasks (listTasks) per build;
 * it made 830 whole-table copies in the ten minutes after a restart, most of the server's garbage.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../src/core/host-slice.ts')
/** Hot functions outside host-slice.ts, by file: the status pass's read runs on every task change
 *  (2026-11-24: about 480 copies of the whole board in ten minutes after a restart). */
const HOT_FUNCTIONS: Record<string, string[]> = {
  'src/core/user-status-sync.ts': ['readPass'],
  // Every threads read of a node (routes, the Board's thread states, the status pass): the view's
  // computation, and the shared view that keeps it.
  'src/core/org/node-view-compute.ts': ['computeNodeView', 'withTaskAsks'],
  'src/core/org/node-view.ts': ['nodeThreadsView', 'holds'],
  // GET /api/leader-hosts reads the confirm's and the result's session rows on every poll of every window.
  'src/core/leader/switch/switch-plan-read.ts': ['sessionRows'],
  // 2026-12-15, a 2 GB memory burst: the sample named every task_send's target lookup and every
  // search as the top whole-copy callers of the session store, and the turn end's same-ask question
  // and the card facts as top callers of the task store. Each reads a few fields and hands out a few rows.
  'src/core/sessions/session-send-core.ts': ['sendCandidates', 'resolveSendTargetAddress', 'orgNodeByName', 'openAskBelow', 'decisionAskedIn'],
  // The store reads live in searchInner (search itself is its result memo, which copies its own rows).
  'src/core/search.ts': ['searchInner'],
  'src/core/same-ask-tree.ts': ['readTree', 'refuseSameAsk', 'sameAskQuestionFor', 'refuseSignInLetter'],
  'src/core/boards/board-team.ts': ['teamSnapshot'],
  'src/web/terminal/dtach-lifecycle.ts': ['reapOrphanDtach'],
  'src/core/usage/collection.ts': ['collect'],
  // 2026-12-15, the sample after the read-only views landed: orgTasks itself (every org read), the
  // start sweep, a lead's team note, the turn end's handed asks and the thread audit, 32 copies of
  // the whole task store a sample each. orgTasks is the store's own rows now (no copy of any row).
  'src/core/org/org-store.ts': ['orgTasks'],
  'src/core/org/org-autostart.ts': ['sweepOrgStarts'],
  'src/core/org/team-note.ts': ['pendingTeamNote', 'teamSnapshotText', 'writeState'],
  'src/core/org/lead-waits.ts': ['tellLead', 'scan'],
  'src/core/handed-asks.ts': ['handedAsksOf'],
  'src/core/sessions/status-question.ts': ['turnEndReport'],
  // 2026-12-21: every person's send into a lead or the main agent asks these before its row is
  // stored; each copied the whole board (tests/core/send-before-store-ratchet.test.ts counts the rest).
  'src/core/org/retired-lead.ts': ['retiredLead', 'pendingRetiredLeadNote'],
  'src/core/hints/hint-send.ts': ['briefFor'],
}
/** Hot route handlers (unnamed, so found by their declaration): file -> the line that opens each. */
const HOT_ROUTES: Record<string, string[]> = {
  // A task's detail on every open of it (web and phone); an agent's task_get_bulk.
  'src/web/routes/tasks.ts': ["tasksRouter.get('/:id',", "tasksRouter.get('/bulk',"],
  'src/web/routes/task-v1.ts': ["taskV1Router.get('/tasks/:id',"],
  'src/web/routes/board-v1.ts': ["boardV1Router.get('/tasks/:id/board/open-choice',"],
}
const routeBody = (src: string, opener: string): string => {
  const start = src.indexOf(opener)
  if (start < 0) return ''
  const next = src.slice(start + opener.length).search(/\n\w+Router\.(get|post|put|patch|delete)\(/)
  return src.slice(start, next < 0 ? undefined : start + opener.length + next)
}
const bodyOf = (src: string, fn: string): string => {
  const start = src.search(new RegExp(`(async )?function ${fn}(<[^(]*>)?\\(`))
  if (start < 0) return ''
  const next = src.slice(start + 1).search(/\n(export )?(async )?function /)
  return src.slice(start, next < 0 ? undefined : start + 1 + next)
}
const strip = (src: string) => src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
/** Every reader that hands out a copy of a whole store. orgTasks is not one: it hands out the
 *  store's own rows, read only (org-store.ts; tests/core/org-readers-store-copies.test.ts). */
const WHOLE_STORE_COPIES = ['listSessions', 'listTasks', 'listTasksSlim']
/** The same copy in other words: a filter that keeps every row, or a copy of each row of a view. */
const WHOLE_COPY_SHAPES: Record<string, RegExp> = {
  'listSessionsWhere(() => true)': /\blistSessionsWhere\(\s*\(\s*\w*\s*\)\s*=>\s*true\s*\)/,
  '.map(cloneSession | cloneTask)': /\.map\(\s*clone(Session|Task)\s*\)/,
  '.map((s) => ({ ...s }))': /\.map\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\(\{\s*\.\.\.\1\s*\}\)\s*\)/,
}
/** Every whole-store copy `code` makes, by name or by shape. */
const copiesIn = (code: string): string[] => [
  ...WHOLE_STORE_COPIES.filter((name) => new RegExp(`\\b${name}\\(`).test(code)),
  ...Object.entries(WHOLE_COPY_SHAPES).filter(([, re]) => re.test(code)).map(([label]) => label),
]

describe('the host slice reads the stores without copying them', () => {
  it('calls no whole-store copy', () => {
    const src = fs.readFileSync(SRC, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    const used = copiesIn(src)
    expect(used, 'read sessionRowsForReplica / taskStoreForReplica (read only) instead').toEqual([])
  })

  it('the status pass and the threads read read the board without copying it', () => {
    for (const [rel, fns] of Object.entries(HOT_FUNCTIONS)) {
      const src = strip(fs.readFileSync(path.resolve(__dirname, '../..', rel), 'utf8'))
      for (const fn of fns) {
        const body = bodyOf(src, fn)
        expect(body, `${rel} ${fn} not found`).not.toBe('')
        const used = copiesIn(body)
        expect(used, `${rel} ${fn}: read taskStoreSnapshot / sessionRowsWhere (read only) and copy only what it hands out`).toEqual([])
      }
    }
  })

  it('the hot routes read the stores without copying them', () => {
    for (const [rel, openers] of Object.entries(HOT_ROUTES)) {
      const src = strip(fs.readFileSync(path.resolve(__dirname, '../..', rel), 'utf8'))
      for (const opener of openers) {
        const body = routeBody(src, opener)
        expect(body, `${rel} ${opener} not found`).not.toBe('')
        const used = copiesIn(body)
        expect(used, `${rel} ${opener}: read taskStoreSnapshot (read only)`).toEqual([])
      }
    }
  })

  it('reads its tasks and boards from the kept rows, never parsed again per build', () => {
    // 2026-11-24: per build, SQLite reads parsed every child row (childTasks, listTasksByIds) and
    // every team board file (getBoard): about a tenth of the CPU in a memory burst after a restart.
    const src = strip(fs.readFileSync(SRC, 'utf8'))
    const used = ['listTasksByIds', 'getBoard', 'getDb', 'rowToTask'].filter((name) => new RegExp(`\\b${name}\\b`).test(src))
    expect(used, 'read taskStoreSnapshot with tasksByIdOf / tasksByParentOf, and getBoardView').toEqual([])
  })

  it('the readers it uses instead exist', () => {
    const tracker = fs.readFileSync(path.resolve(__dirname, '../../src/core/session-tracker.ts'), 'utf8')
    const tasks = fs.readFileSync(path.resolve(__dirname, '../../src/core/task-manager.ts'), 'utf8')
    expect(tracker).toMatch(/export async function sessionRowsForReplica\(/)
    expect(tasks).toMatch(/export async function taskStoreForReplica\(/)
    expect(tasks).toMatch(/export async function taskStoreSnapshot\(/)
  })
})
