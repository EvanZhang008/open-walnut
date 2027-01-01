/**
 * A task can hold a question open to the user beside what its last turn said of the work (src/core/turn-said.ts). Every file
 * that reads the state of a task's report or status is here once, by which of the two it wants: "what did the task just tell
 * its lead, where does the work stand" (WORK, through workReportOf or workStatusOf), or "what is open to the user" (QUESTION).
 * A lead's note that reads only the question hides a finished task from its lead, so the two are kept apart.
 * A new reader fails here until it chooses.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const NAMES_ONE = /\b(?:status_report|StatusReport|user_status|UserStatus)\b/
const READS = /\b(?:status_report|user_status|report|rep|r|s|us|status|prev|said|next|own|derived)\b[?!]*\.(?:state|waiting_kind|waiting_on|waitingOn)\b/

/** Reads the work: by which of the two ways in, or why neither. */
const WORK: Record<string, string> = {
  'core/turn-said.ts': 'makes and reads the two',
  'core/user-status-sync.ts': 'makes UserStatus.work, and tells a session that nothing wakes its work; the rest makes the user\'s Needs you',
  'core/user-status.ts': 'the types and workStatusOf; its derivation is run once for each of the two (statusOf)',
  'core/org/lead-waits.ts': 'wakes the lead for work that is done, waits on it, or is stuck',
  'core/org/team-note.ts': 'the lead\'s note: what the task asks the user, and beside it where its work stands',
  'core/org/own-turns.ts': 'whether the wait its lead was told of is still the same',
  'core/org/ask-taken-report.ts': 'a card takes the question off the report or gives it back: the turn\'s own word stays',
  'core/sessions/machine-wake.ts': 'work that waits on the machine is woken when it is back',
  'core/sessions/session-request-notify.ts': 'whether a request\'s target still works, before "ended without a reply"',
  'core/sessions/status-push.ts': 'the line a follower or an asker hears of a move: both',
  'core/sessions/subtask-batch.ts': 'whether a parent\'s subtasks have settled; the line names the question',
  'core/sessions/subtask-waits.ts': 'what a parked subtask waits on, as its lead hears it',
  'core/sessions/task-watch.ts': 'the line a watcher reads: both',
  'ops/task-answers.ts': 'the short status an agent reads in a tool\'s answer: both',
}
/** Reads the work from the report its caller hands it, which is workReportOf's. */
const WORK_GIVEN = ['core/sessions/nothing-wakes.ts']

/** Reads the question, by why. */
const QUESTION: Record<string, readonly string[]> = {
  'writes, keeps, stamps, judges or ends the question itself': [
    'core/ask-decision.ts', 'core/report-written.ts', 'core/ask-repeat.ts', 'core/recent-answers.ts', 'core/open-ask-kept.ts', 'core/asks-through-turn.ts', 'core/handed-asks.ts', 'core/sessions/own-ask-write.ts', 'core/sessions/report-set.ts',
    'core/sessions/status-question.ts', 'core/sessions/turn-end-ask.ts', 'core/sessions/user-spoke.ts', 'core/sessions/ask-answer.ts',
    'core/sessions/ask-withdraw.ts', 'core/sessions/status-threads.ts', 'core/sessions/needs-recheck.ts', 'core/routines/trigger-api.ts', 'core/sessions/owed-to-user.ts',
    'core/sessions/outside-wait.ts', 'core/sessions/status-reconcile.ts', 'core/sessions/hold-items.ts', 'core/sessions/hold-box.ts', 'core/org/ask-named-again.ts',
  ],
  'whether the same question is asked in two places, and which place holds it': [
    'core/org/ask-apart.ts', 'core/decision-owner.ts', 'core/same-ask-tree.ts', 'core/same-ask.ts', 'core/sessions/owner-answered.ts', 'core/sessions/standing-asks.ts',
    'core/sessions/standing-pointer.ts', 'core/sessions/pointer-follows.ts', 'core/sessions/letter-pointer.ts', 'core/sessions/letter-answered.ts', 'core/sessions/matter-news.ts', 'core/sessions/decision-twins.ts',
  ],
  'the question\'s card': [
    'core/org/ask-threads.ts', 'core/org/card-decision.ts', 'core/org/held-send.ts', 'core/org/held-through-box.ts', 'core/org/reply-card-decision.ts', 'core/org/thread-ack-outcome.ts',
    'core/org/thread-popup.ts', 'core/org/thread-report-ask.ts', 'core/org/thread-settle.ts', 'core/org/thread-subject-pairs.ts', 'core/org/thread-task-ask.ts',
    'core/sessions/card-answered.ts', 'core/sessions/card-end.ts', 'web/routes/org-threads-v1.ts',
  ],
  'the user\'s screens: a task with a question open reads Needs you there': [
    'core/action-needed.ts', 'core/board-status-facts.ts', 'core/human-inbox/item-status.ts', 'core/org/morning-report.ts', 'core/org/node-view-compute.ts',
    'core/org/team-news.ts', 'core/org/reflection/day-words.ts', 'core/sessions/brief.ts', 'core/sessions/brief-fresh.ts', 'core/sessions/brief-source.ts', 'core/task-lines.ts', 'core/worker-status.ts', 'core/task-deliverable.ts',
    'core/sessions/related-open-tasks.ts', 'core/sessions/voice-state.ts', 'web/routes/quick-people.ts', 'core/leader/stopped-turns.ts',
  ],
  'a task that asks the user is not parked, closed or passed over: an open ask needs an answer, so it reads Needs you, never Waiting': [
    'core/sessions/report-phase.ts', 'core/user-ask-park.ts', 'core/status-consistency.ts', 'core/routines/run-close.ts', 'core/sessions/held-for-user.ts', 'core/sessions/held-notices-sweep.ts',
    'core/sessions/last-words.ts', 'core/sessions/user-asks-model.ts',
  ],
  'a finished task\'s status only, or another thing\'s state': ['core/phase.ts', 'core/task-manager.ts', 'core/sessions/brief-structure.ts'],
}

const files = readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => f.split(path.sep).join('/'))
const text = (f: string) => readFileSync(path.join(ROOT, 'src', f), 'utf8')

it('every reader of what a task said chose the work or the question', () => {
  const readers = files.filter((f) => { const s = text(f); return NAMES_ONE.test(s) && READS.test(s) })
  const listed = [...Object.keys(WORK), ...WORK_GIVEN, ...Object.values(QUESTION).flat()]
  expect(listed.filter((f, i) => listed.indexOf(f) !== i), 'listed twice').toEqual([])
  expect(readers.filter((f) => !listed.includes(f)), 'reads the state of a report or a status: list it as WORK (workReportOf, workStatusOf) or QUESTION, with why').toEqual([])
  expect(listed.filter((f) => !readers.includes(f) && f !== 'core/turn-said.ts'), 'listed, and reads none now').toEqual([])
})

it('a reader of the work reads it through the one way in', () => {
  expect(Object.keys(WORK).filter((f) => !/\b(?:workReportOf|workStatusOf)\b|\.work\b/.test(text(f)))).toEqual([])
  // Nobody else makes or reads the field itself.
  expect(files.filter((f) => /\bturn_said\b/.test(text(f))).sort()).toEqual(['core/turn-said.ts', 'core/user-status.ts'])
})
