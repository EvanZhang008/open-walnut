/**
 * Every place that tests a card's state against `needs` is listed with what it asks. A question he has not decided
 * waits on him whatever state the agent gives its card later (src/core/org/undecided.ts), so "does he still owe a decision"
 * is asked of asksDecision or keptDecisions alone: a reader of the state only took a card he still owed for settled (it no
 * longer buzzed, a question another task followed read as gone, and Walnut could merge the card away by itself).
 *
 * Read from the source, by file, with how many lines there read the state. A new reader fails here: ask the judge, or count it
 * with what else it asks.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { sitesIn, sourceFiles } from '../../helpers/source-sites.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
/** A state tested against needs, but a task's report or status: those are no card. */
const READ = /\b(?!(?:report|r|s|status|user_status|status_report|it|item|i|live)\b)(\w+(?:\.\w+)?)\??\.state\s*[!=]==\s*'needs'/
export const stateReads = (rel: string, source: string) => sitesIn(rel, source, (code) => READ.test(code) && !/(user_status|status_report)\??\.state/.test(code.match(READ)![0]))

/**
 * What a listed read asks, none of it "does he still owe a decision" with no other test beside it:
 *  - judge: the judge itself, or a rule that reads it beside the state;
 *  - own: the question the card itself asks now (its ask, options, id, needsAt go with the state);
 *  - line: what a card line or a patch says, no stored card;
 *  - move: what a write did or does to the state;
 *  - words: how the card's words are drawn or kept while they are its question;
 *  - task: a task's own status or report under another name;
 *  - old: data of before the mark, or a step over it.
 */
type Asks = 'judge' | 'own' | 'line' | 'move' | 'words' | 'task' | 'old'
const LISTED: Readonly<Record<string, readonly [number, Asks]>> = {
  'src/core/ask-decision.ts': [5, 'task'],
  // A task's status as the companion shows it: one that needs him in the copy stays that.
  'src/core/leader/status-here.ts': [1, 'task'],
  'src/core/org/reflection/day-words.ts': [1, 'task'],
  'src/core/org/answered-in-turn.ts': [2, 'line'],
  'src/core/org/answered-twins.ts': [1, 'judge'],
  'src/core/org/answers-too.ts': [1, 'line'],
  // A report that only asked keeps no state once its question ended.
  'src/core/sessions/ask-answer.ts': [3, 'task'],
  'src/core/sessions/decision-twins.ts': [1, 'judge'],
  'src/core/ask-repeat.ts': [3, 'task'],
  'src/core/open-ask-kept.ts': [1, 'task'],
  // A report that asks, and whether the card Walnut keeps its older question on asks it still.
  'src/core/org/ask-apart.ts': [1, 'task'],
  'src/core/org/ask-named-again.ts': [3, 'own'],
  'src/core/human-inbox/letter-to-thread.ts': [1, 'own'],
  'src/core/human-inbox/sign-in-card.ts': [3, 'own'],
  'src/core/org/ask-alike.ts': [2, 'own'],
  'src/core/org/ask-beside-reply.ts': [1, 'own'],
  // When the question it asks now was put: a press kept through an outage is judged against it.
  'src/core/org/held-press.ts': [1, 'own'],
  // Whether the card asks that question again now, no message of it saying so yet.
  'src/core/org/ack-of-answered.ts': [1, 'own'],
  // Whether the card itself asks now: only then does it take the question of the decision it asks.
  'src/core/org/thread-question-given.ts': [1, 'own'],
  'src/core/org/thread-question-words.ts': [1, 'old'],
  'src/core/org/ask-taken-report.ts': [1, 'task'],
  'src/core/org/card-decision.ts': [1, 'move'],
  'src/core/org/asked-answer.ts': [3, 'own'],
  'src/core/org/card-line-below.ts': [3, 'line'],
  'src/core/org/card-pointer.ts': [2, 'own'],
  'src/core/org/choice-reads.ts': [2, 'own'],
  'src/core/org/held-marks.ts': [1, 'own'],
  // Which question his words on the card are to: the one it asked itself before they came.
  'src/core/org/held-on-card.ts': [1, 'own'],
  'src/core/org/held-over.ts': [2, 'own'],
  'src/core/org/held-thread-model.ts': [2, 'own'],
  'src/core/org/line-threads.ts': [1, 'line'],
  'src/core/org/news-opens-card.ts': [1, 'move'],
  'src/core/org/node-view-compute.ts': [2, 'judge'],
  'src/core/org/one-decision-answered.ts': [3, 'judge'],
  'src/core/org/organize/guards.ts': [1, 'judge'],
  'src/core/org/reads-nothing.ts': [1, 'own'],
  'src/core/org/kept-served.ts': [2, 'own'],
  'src/core/org/reply-card-asks.ts': [2, 'own'],
  'src/core/org/report-said.ts': [3, 'own'],
  'src/core/org/reply-card-decision.ts': [6, 'own'],
  'src/core/org/ask-words.ts': [4, 'own'],
  'src/core/org/reply-card-earlier.ts': [2, 'line'],
  'src/core/org/reply-card-merged.ts': [1, 'line'],
  'src/core/org/reply-card-op.ts': [1, 'own'],
  'src/core/org/reply-card-stop.ts': [1, 'line'],
  'src/core/org/reply-card-told.ts': [1, 'line'],
  'src/core/org/reply-card.ts': [1, 'line'],
  // A line's own state, and whether the card waits on him still: its state, or a question of it that stands.
  'src/core/org/reply-card-lines.ts': [2, 'judge'],
  'src/core/org/reply-held-decision.ts': [2, 'own'],
  'src/core/org/reply-part-answers.ts': [7, 'line'],
  'src/core/org/reply-said.ts': [2, 'line'],
  'src/core/org/still-waits.ts': [1, 'own'],
  'src/core/org/team-note.ts': [1, 'task'],
  'src/core/org/thread-ack.ts': [1, 'move'],
  'src/core/org/thread-benchmark-rules.ts': [1, 'old'],
  'src/core/org/thread-capture.ts': [2, 'judge'],
  'src/core/org/thread-change-undo.ts': [1, 'move'],
  'src/core/org/thread-chat-back.ts': [1, 'line'],
  'src/core/org/thread-chat-first.ts': [2, 'line'],
  'src/core/org/thread-closed-by.ts': [3, 'judge'],
  'src/core/org/thread-compact.ts': [1, 'words'],
  'src/core/org/ask-unfiled.ts': [3, 'move'],
  'src/core/org/thread-covered.ts': [6, 'words'],
  'src/core/org/thread-decision-waits.ts': [1, 'own'],
  'src/core/org/pressed-question.ts': [1, 'own'],
  'src/core/org/held-send.ts': [1, 'own'],
  'src/core/org/thread-for-now-propose.ts': [1, 'words'],
  // threadCounts: how many a card asks beside the one it is counted by.
  'src/core/org/thread-groups.ts': [3, 'judge'],
  'src/core/org/request-replied.ts': [1, 'own'],
  // What this write made of the card: a question put is done with, and one that ended by its own item is no word of the agent's.
  'src/core/org/request-records.ts': [2, 'move'],
  'src/core/org/thread-holds.ts': [2, 'own'],
  'src/core/org/thread-late.ts': [1, 'own'],
  'src/core/org/thread-merge-carry.ts': [1, 'words'],
  'src/core/org/thread-merge-keeps.ts': [1, 'words'],
  'src/core/org/thread-merge-left.ts': [1, 'words'],
  'src/core/org/thread-merge-questions.ts': [1, 'own'],
  'src/core/org/thread-merge-way.ts': [5, 'own'],
  'src/core/org/thread-merged-record.ts': [1, 'move'],
  'src/core/org/thread-message-numbers.ts': [1, 'move'],
  'src/core/org/thread-one-body.ts': [2, 'words'],
  'src/core/org/thread-one-matter.ts': [2, 'judge'],
  'src/core/org/split-ask-id.ts': [1, 'old'],
  'src/core/org/thread-ask-ids.ts': [1, 'old'],
  'src/core/org/thread-one-shape-steps.ts': [1, 'old'],
  'src/core/org/thread-owed.ts': [2, 'judge'],
  'src/core/org/thread-popup-rules.ts': [5, 'move'],
  'src/core/org/thread-questions-lost.ts': [4, 'old'],
  'src/core/org/thread-repick.ts': [1, 'own'],
  'src/core/org/thread-reply.ts': [1, 'own'],
  'src/core/org/thread-requests-ack.ts': [1, 'own'],
  'src/core/org/thread-requests-also.ts': [2, 'line'],
  // One of them: a question asked by this write under words of his own, which are filed as his first, never as its text.
  'src/core/org/thread-requests-replies.ts': [11, 'move'],
  'src/core/org/thread-requests-write.ts': [11, 'move'],
  'src/core/org/thread-requests.ts': [4, 'judge'],
  'src/core/org/thread-return.ts': [4, 'move'],
  'src/core/org/thread-settle.ts': [2, 'judge'],
  'src/core/org/thread-status5.ts': [6, 'judge'],
  'src/core/org/thread-subject-pairs.ts': [3, 'own'],
  // His own words over the question the card itself asks are that question's text, on an old card; over one left open beside them they are not.
  'src/core/org/thread-summary-said.ts': [1, 'words'],
  'src/core/org/thread-supersede.ts': [2, 'judge'],
  'src/core/org/thread-sweep.ts': [1, 'words'],
  'src/core/org/thread-take-back.ts': [1, 'move'],
  'src/core/org/thread-task-ask.ts': [2, 'own'],
  'src/core/org/thread-unmerge.ts': [2, 'move'],
  'src/core/org/thread-view.ts': [8, 'judge'],
  'src/core/org/threads-model.ts': [23, 'move'],
  'src/core/org/threads-store.ts': [6, 'move'],
  'src/core/org/turn-end-late.ts': [1, 'line'],
  'src/core/org/turn-questions.ts': [2, 'line'],
  'src/core/org/turn-words.ts': [2, 'line'],
  'src/core/org/undecided-write.ts': [4, 'judge'],
  'src/core/org/undecided.ts': [5, 'judge'],
  'src/core/recent-answers.ts': [1, 'task'],
  'src/core/same-ask.ts': [2, 'task'],
  'src/core/sessions/hold-items.ts': [4, 'task'],
  'src/core/sessions/owed-waits.ts': [1, 'judge'],
  'src/core/sessions/own-ask-write.ts': [2, 'task'],
  'src/core/sessions/pick-follow.ts': [1, 'own'],
  'src/core/sessions/report-set.ts': [10, 'task'],
  'src/core/sessions/settled-asks.ts': [1, 'judge'],
  'src/core/sessions/status-question.ts': [2, 'task'],
  'src/core/sessions/standing-asks.ts': [1, 'judge'],
  'src/core/sessions/status-push.ts': [9, 'task'],
  'src/core/sessions/status-riding.ts': [1, 'line'],
  'src/core/sessions/status-thread-line.ts': [3, 'judge'],
  'src/core/sessions/status-thread-pick.ts': [1, 'own'],
  'src/core/sessions/status-thread-question.ts': [1, 'own'],
  'src/core/sessions/status-threads.ts': [1, 'words'],
  'src/core/sessions/user-spoke.ts': [2, 'task'],
  'src/core/status-consistency.ts': [1, 'task'],
  'src/core/user-status-sync.ts': [5, 'task'],
  'src/core/user-status.ts': [3, 'task'],
  'src/core/worker-status.ts': [1, 'task'],
  'src/lib/card-chat-pieces.ts': [1, 'line'],
  'src/lib/card-merge-line.ts': [2, 'line'],
  'src/lib/card-tag.ts': [4, 'line'],
  'src/lib/card-turn-blocks.ts': [1, 'line'],
  'src/lib/card-turn.ts': [2, 'line'],
  'src/web/routes/org-threads-v1.ts': [5, 'line'],
  'web/src/components/org/ConversationStatus.tsx': [1, 'words'],
  'web/src/components/org/OrgThreads.tsx': [2, 'words'],
  'web/src/components/org/ThreadChoiceAnswer.tsx': [1, 'own'],
  'web/src/components/org/ThreadLetterAnswer.tsx': [1, 'own'],
  'web/src/components/org/answered-asks-here.ts': [1, 'own'],
  'web/src/components/org/kept-question.ts': [2, 'judge'],
  // The decision a card still draws while a later answer waits behind "1 new": whether he answered that very one.
  'web/src/components/org/news-later.ts': [1, 'own'],
  'web/src/components/org/one-card-things.ts': [1, 'own'],
  'web/src/components/org/sent-on.ts': [1, 'move'],
  'web/src/components/org/thread-card-actions.ts': [1, 'own'],
  'web/src/components/org/thread-card-decision.tsx': [1, 'own'],
  'web/src/components/org/thread-drawn-now.ts': [2, 'move'],
  'web/src/components/org/thread-sweep-page-model.ts': [1, 'words'],
  'web/src/components/org/thread-tldr.ts': [2, 'words'],
  'web/src/components/org/thread-triage.ts': [1, 'own'],
  'web/src/components/sessions/chat-thread-card-model.ts': [1, 'line'],
  'web/src/components/sessions/chat-thread-card.tsx': [3, 'line'],
}

const found = new Map<string, number>()
for (const p of [...sourceFiles(path.join(ROOT, 'src')), ...sourceFiles(path.join(ROOT, 'web', 'src'))]) {
  const source = readFileSync(p, 'utf8'), rel = path.relative(ROOT, p)
  if (/thread/i.test(source)) for (const s of stateReads(rel, source)) found.set(rel, (found.get(rel) ?? 0) + 1)
}

it('every test of a card\'s state against needs is counted, with what it asks', () => {
  expect(found.size).toBeGreaterThan(50)
  const say = (rel: string, n: number, want: number) => `${rel}: ${n} reads of a state against needs, ${want} listed. "Does he still owe a decision" is asksDecision or keptDecisions (src/core/org/undecided.ts); any other question: count it here`
  const off = [...new Set([...found.keys(), ...Object.keys(LISTED)])].flatMap((rel) => { const n = found.get(rel) ?? 0, want = LISTED[rel]?.[0] ?? 0; return n === want ? [] : [say(rel, n, want)] })
  expect(off).toEqual([])
})

it('the readers that ask it read the judge', () => {
  for (const rel of ['src/core/push/thread-push.ts', 'src/core/sessions/standing-asks.ts', 'src/core/sessions/owed-waits.ts', 'src/core/sessions/status-thread-line.ts', 'src/core/org/his-answers.ts',
    'src/core/org/thread-settle.ts', 'src/core/org/thread-owed.ts', 'src/core/org/thread-one-matter.ts', 'src/core/org/thread-capture.ts', 'src/core/org/thread-groups.ts',
    'web/src/components/org/thread-ask-model.ts']) {
    expect(readFileSync(path.join(ROOT, rel), 'utf8'), rel).toMatch(/import \{[^}]*\b(?:asksDecision|keptDecisions)\b[^}]*\} from '[^']*undecided(?:\.js)?'/)
  }
})

it('a planted reader is seen', () => {
  expect(stateReads('src/planted.ts', "export function owes(card) {\n  return !card.closed && card.state === 'needs'\n}\n")).toHaveLength(1)
  expect(stateReads('src/planted.ts', "export function owes(task) {\n  return task.user_status?.state === 'needs'\n}\n")).toHaveLength(0)
})
