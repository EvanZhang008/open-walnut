/**
 * "This copy has no such task" is never read as "the task is completed" in code a host runs.
 *
 * A host's copies leave out every task Walnut keeps local, and its sessions run there all the same.
 * 2026-12-23: 45 of 253 open tasks were missing from a dev host's copy; read as completed, their idle
 * sessions were never compacted and work a restart cut was never resumed. Code a host runs asks
 * src/core/sessions/task-standing.ts, which asks the leader. Two checks:
 *
 *  1. Every place in src/ that takes a missing task and a COMPLETE one in one breath is listed below
 *     with why it is right, nearly always that it runs on the leader only (its store is whole, so
 *     missing there is deleted).
 *  2. What a host starts for its sessions (session-channel/host-resend.ts) reads a task only where listed.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')

/** Missing and COMPLETE (or status done) in one condition, in the shapes this repo writes it. */
const SHAPES: RegExp[] = [
  // !t || t.phase === 'COMPLETE'
  /!(\w+)\s*\|\|\s*\(?\s*\1[!?]?\.(?:phase|status)\s*===\s*'(?:COMPLETE|done)'/g,
  // !!t && t.phase !== 'COMPLETE'
  /!!(\w+)\s*&&\s*\1[!?]?\.(?:phase|status)\s*!==\s*'(?:COMPLETE|done)'/g,
  // t && t.phase !== 'COMPLETE'
  /(?<![!\w.])(\w+)\s*&&\s*\1[!?]?\.phase\s*!==\s*'COMPLETE'/g,
  // t?.phase ?? 'COMPLETE'
  /\.phase\s*\?\?\s*'COMPLETE'/g,
  // if (!t) return ...; the next line returns for COMPLETE
  /if \(!(\w+)\) (?:return|continue)\b[^\n]*\n\s*if \(\1\.phase === 'COMPLETE'/g,
]

/** The shapes in one source, comments left out. */
function missingAsComplete(source: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return SHAPES.reduce((n, re) => n + [...code.matchAll(re)].length, 0)
}

const CLOCK = 'its clock starts on the leader only (core/boot-policy.ts)'
const TURN_END = 'the turn-end hooks of a host\'s own sessions run on the leader (session-hooks/dispatcher.ts taskSideOnLeader)'
const ROUTE = 'a write route a host forwards to the leader (replica/route-table.ts)'
const ORG = 'the org and its Threads are written on the leader'
const INBOX = 'letters are written on the leader'
const APART = 'answers a missing task and a completed one apart'

/** file → [how many, why each is right: it runs on the leader only, or takes the two apart]. */
const LISTED: Record<string, [number, string]> = {
  'src/actions/inbox-triage-batch.ts': [1, CLOCK],
  'src/core/boards/choice-threads.ts': [1, ORG],
  'src/core/handed-asks.ts': [1, TURN_END],
  'src/core/health-monitor/fix-task.ts': [3, CLOCK],
  'src/core/hosts/exec-grants.ts': [1, INBOX],
  'src/core/human-inbox/letter-threads.ts': [1, INBOX],
  'src/core/notifications/permission-expiry.ts': [1, CLOCK],
  'src/core/offline-merge/asked-starts.ts': [1, 'the leader takes in what a host asked while it was away'],
  'src/core/org/direction-notice.ts': [1, ORG],
  'src/core/org/handover-close.ts': [1, ORG],
  'src/core/org/held-through-box.ts': [1, ORG],
  'src/core/org/org-node-edit.ts': [1, ORG],
  'src/core/org/org-tree.ts': [2, ORG],
  'src/core/org/reply-card-stop.ts': [1, TURN_END],
  'src/core/org/team-asks.ts': [2, ORG],
  'src/core/org/thread-follow.ts': [1, ORG],
  'src/core/org/thread-report-ask.ts': [1, ORG],
  'src/core/org/thread-snooze-wake.ts': [1, CLOCK],
  'src/core/org/thread-task-ask.ts': [1, ORG],
  'src/core/org/thread-wait-settle.ts': [1, CLOCK],
  'src/core/pods/closing.ts': [1, `${CLOCK}; a store that could not be read throws, and the pod stays`],
  'src/core/pull-requests/pr-watch.ts': [1, CLOCK],
  'src/core/router/leads.ts': [1, 'a router is woken by a routine, and routines never run on a host replica (core/boot-policy.ts)'],
  'src/core/routines/clock-placement.ts': [2, 'the leader places each clock on a host'],
  'src/core/routines/offline-run.ts': [1, 'a routine of a task kept local keeps its clock off the host (routines/clock-kept.ts)'],
  'src/core/routines/run-start.ts': [2, CLOCK],
  'src/core/sessions/answer-taken-back.ts': [1, ORG],
  'src/core/sessions/app-state.ts': [1, 'a plugin\'s app state is kept on the leader'],
  'src/core/sessions/folder-back.ts': [2, CLOCK],
  'src/core/sessions/host-judged-complete.ts': [1, 'a missing task leaves the leader\'s word on the completion as it is'],
  'src/core/sessions/import-project-vp.ts': [2, ORG],
  'src/core/sessions/needs-recheck.ts': [1, CLOCK],
  'src/core/sessions/owed-to-user.ts': [2, ROUTE],
  'src/core/sessions/owed-waits.ts': [1, `read by owed-to-user.ts alone: ${ROUTE}`],
  'src/core/sessions/prompt-refresh-respawn.ts': [1, 'a host hands it the task as the leader said it stands (leader-prompt.ts `open`), never a missing one'],
  'src/core/sessions/reply-handoff.ts': [1, ROUTE],
  'src/core/sessions/session-request-notify.ts': [1, TURN_END],
  'src/core/sessions/start-queue.ts': [1, CLOCK],
  'src/core/sessions/host-admission.ts': [1, 'queuedStartFirst: a queued start whose asker is gone never runs, so it holds up nobody; on a host an asker kept local only lets a message go before that start'],
  'src/core/sessions/status-push.ts': [1, CLOCK],
  'src/core/sessions/status-question.ts': [2, TURN_END],
  'src/core/sessions/subtask-notices.ts': [2, TURN_END],
  'src/core/sessions/task-watch.ts': [1, CLOCK],
  'src/core/sessions/team-stop.ts': [1, ROUTE],
  'src/core/sessions/unanswered-at-stop.ts': [1, 'a host forwards the Stop check; while the leader is away its copy holds no request of such a task either'],
  'src/core/sessions/user-spoke.ts': [1, ROUTE],
  'src/core/sessions/woken-prompt-notice.ts': [2, TURN_END],
  'src/core/sessions/worker-question.ts': [1, 'runs on a host too: a question it cannot route is shown to the user, never dropped'],
  'src/core/task-manager.ts': [1, 'whether a dependency blocks, written on the leader'],
  'src/core/task-news.ts': [1, CLOCK],
  'src/core/topics/topic-delivery.ts': [1, APART],
  'src/core/usage-watch/runtime.ts': [1, CLOCK],
  'src/core/user-status-sync.ts': [1, CLOCK],
  'src/ops/tasks.ts': [1, ROUTE],
  'src/providers/host-judged-send.ts': [1, 'the leader\'s side of a send to a host'],
  'src/replica/away-triggers.ts': [1, APART],
  'src/web/routes/api-v1.ts': [1, ROUTE],
  'src/web/routes/notifications.ts': [1, ROUTE],
  'src/web/routes/task-v1.ts': [2, ROUTE],
  'src/web/routes/triage-rules-v1.ts': [1, ROUTE],
}

function sources(dir = SRC): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).map((f) => `src/${f.split(path.sep).join('/')}`)
}

describe('a missing task is not a completed one', () => {
  it('every place that reads them as one is listed with why no host is misled', () => {
    const found: Record<string, number> = {}
    for (const f of sources()) {
      const n = missingAsComplete(readFileSync(path.join(ROOT, f), 'utf8'))
      if (n) found[f] = n
    }
    const wrong = Object.entries(found).filter(([f, n]) => n > (LISTED[f]?.[0] ?? 0))
      .map(([f, n]) => `${f}: ${n}, listed ${LISTED[f]?.[0] ?? 0}`)
    expect(wrong, 'A host\'s copy leaves out tasks kept local, so a missing task may be open. Code a host can run asks '
      + 'taskStillOpen or taskStanding (src/core/sessions/task-standing.ts); code only the leader runs is listed here with why.').toEqual([])
    const stale = Object.entries(LISTED).filter(([f, [n]]) => (found[f] ?? 0) < n).map(([f, [n]]) => `${f}: ${found[f] ?? 0}, listed ${n}`)
    expect(stale, 'The list only shrinks: lower the count or drop the entry.').toEqual([])
  })

  it('knows the shapes, and leaves alone what reads a missing task as open', () => {
    for (const bad of [
      'if (!task || task.phase === \'COMPLETE\') return', 'return !!t && t.phase !== \'COMPLETE\'', 'const p = task?.phase ?? \'COMPLETE\'', 'return task && task.phase !== \'COMPLETE\' ? task : null',
      'if (!task) return \'task-gone\'\n  if (task.phase === \'COMPLETE\') return \'task-complete\'', 'if (!own || own.status === \'done\') return null',
    ]) expect(missingAsComplete(bad), bad).toBe(1)
    for (const fine of ['if (task?.phase === \'COMPLETE\') return', '// if (!task || task.phase === \'COMPLETE\')', 'if (!task) return null']) {
      expect(missingAsComplete(fine), fine).toBe(0)
    }
  })

  /** Members of the family that read a task, and how a task this copy lacks is taken there. */
  const HOST_READS: Record<string, string> = {
    'src/core/sessions/context-full-recovery.ts': 'taskStillOpen',
    'src/core/sessions/safeguard-switch.ts': 'taskStillOpen',
    'src/core/sessions/idle-compaction.ts': 'taskStanding',
    'src/core/sessions/endpoint-wait.ts': 'taskStanding',
    'src/core/sessions/auto-recover-env.ts': 'taskStanding',
  }
  /** Read a task with no standing check, and why that is right. */
  const HOST_READS_PLAIN: Record<string, string> = {
    'src/core/sessions/prompt-refresh-respawn.ts': 'the leader\'s answer for the prompt says whether the task is open (leader-prompt.ts `open`)',
    'src/core/sessions/delivery-retry.ts': 'only a task read as COMPLETE is left alone: a missing one is tried, as an open one',
    'src/core/sessions/model-restore.ts': 'whose model choice it was, not whether the task is open',
    'src/core/session-auto-recover.ts': 'through its injected getTask, auto-recover-env.ts above',
    'src/providers/claude-code-session.ts': 'the names, folder and settings of a launch; a turn found ended after a restart takes a missing task as open',
    'src/core/session-health-monitor.ts': 'the idle exit reads a missing task as one it must hold',
  }

  it('what a host starts for its sessions asks where the task stands', () => {
    const boot = readFileSync(path.join(SRC, 'core/session-channel/host-resend.ts'), 'utf8')
    const members = [...boot.matchAll(/import\('(\.[^']+)\.js'\)/g)].map((m) => path.posix.join('src/core/session-channel', `${m[1]}.ts`))
    // Its injected defaults live beside it.
    const files = [...new Set([...members, 'src/core/sessions/auto-recover-env.ts'])]
    expect(files.length).toBeGreaterThan(15)
    const reads = files.filter((f) => /\b(?:getTask|listTasksByIds|taskStanding|taskStillOpen)\(/.test(readFileSync(path.join(ROOT, f), 'utf8')))
    const unknown = reads.filter((f) => !HOST_READS[f] && !HOST_READS_PLAIN[f])
    expect(unknown, 'A module a host runs reads a task: ask taskStillOpen or taskStanding (src/core/sessions/task-standing.ts), then list it here.').toEqual([])
    for (const [f, call] of Object.entries(HOST_READS)) expect(readFileSync(path.join(ROOT, f), 'utf8'), f).toContain(call)
  })
})
