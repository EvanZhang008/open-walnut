/**
 * A reworded ask whose task names it by its id is the same ask, never news. A task can word one question differently at
 * every turn; if new words counted as a change, a waiting ask would read as new at every refresh and a Brief
 * refresh would list changes that carry no new fact. With no id only the very same words are it: words only alike are another
 * question: with one id for two questions that both begin with "which", an answer to one would be kept as the other's.
 *
 * Two halves:
 *  1. The corpus: invented asks, each reworded in a common way (a question tacked on, a time
 *     estimate added, clauses moved, synonyms), go through the
 *     report writer and then every path that tells someone an ask changed. Each must read no change.
 *     The facts that are news (another decision, a new fact named, new options, a new deadline, new
 *     evidence) must read as change on the same paths.
 *  2. The paths, enumerated from the source: every caller of a primitive that judges an ask moved is
 *     listed with the decision check it runs, every file that compares ask WORDS is listed with why
 *     words are right there, and every writer of a task's report stamps the decision. A new path, a
 *     new comparison of words, or a new writer fails here until it compares the decision.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import path from 'node:path'
import { loadSources, type SourceSet } from '../helpers/source-files.js'
import type { Task } from '../../src/core/types.js'
import { deriveUserStatus, type StatusReport } from '../../src/core/user-status.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { askDecisionQuestion, stampSaidDecision, taskDecision } from '../../src/core/ask-decision.js'
import { askNews, seenOf } from '../../src/core/sessions/status-push.js'
import { briefFreshness, briefLineMark, briefSnapshot, lineMoved } from '../../src/core/sessions/brief-fresh.js'
import { briefHintStateOf } from '../../src/core/sessions/brief-hint.js'
import { briefRefreshDue, needsChanges, refreshBody } from '../../src/core/sessions/brief-refresh.js'
import { briefNeedsAsks, briefNeedsDecisions } from '../../src/core/sessions/brief.js'
import { nextRecheckCount } from '../../src/core/sessions/needs-recheck.js'
import { clearRiding, decisionToldTo, pendingRiding, rideLine, rideNotice } from '../../src/core/sessions/status-riding.js'
import { emptyThreads, openThread, updateThread } from '../../src/core/org/threads-model.js'
import { askCheckedAtOf } from '../../src/core/user-status-sync.js'
import { reportOfChange } from '../../src/core/sessions/report-set.js'
import { exactWords as SAME_KEY, answerHolds, answeredAbove, answersOf, keptAnswers, type AskAnswer } from '../../src/core/same-ask.js'

const ROOT = path.resolve(__dirname, '../..')
const NOW = Date.parse('2026-11-08T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

/** Ways one ask can be reworded without becoming a new decision. Every subject is invented; each
 *  group covers one shape of rewording. */
const REWORDINGS: Array<{ name: string; asks: string[] }> = [
  // Additions only: a question tacked on, a time estimate added, a "go with the recommendation?" added.
  { name: 'a deadline question tacked on', asks: [
    '11 \u6708 20 \u65e5\u524d\u53bb\u7eb8\u8239\u8d5b\u7f51\u7ad9\u770b\u5b8c\u7ea6 7 \u5206\u949f\u7684\u6298\u8239\u4ecb\u7ecd\u89c6\u9891\uff0c\u518d\u505a\u5b8c\u5c0f\u7eb8\u8239\u3002',
    '11 \u6708 20 \u65e5\u524d\u53bb\u7eb8\u8239\u8d5b\u7f51\u7ad9\u770b\u5b8c\u7ea6 7 \u5206\u949f\u7684\u6298\u8239\u4ecb\u7ecd\u89c6\u9891\uff0c\u518d\u505a\u5b8c\u5c0f\u7eb8\u8239\u3002\u505a\u5b8c\u4e86\u5417\uff1f',
    '\u7eb8\u8239\u8d5b\u6298\u8239\u4ecb\u7ecd 11 \u6708 20 \u65e5\u622a\u6b62\uff1a\u8bf7\u5728\u7eb8\u8239\u8d5b\u7f51\u7ad9\u770b\u5b8c\u7ea6 7 \u5206\u949f\u7684\u89c6\u9891\uff0c\u518d\u505a\u5b8c\u5c0f\u7eb8\u8239\u3002\u505a\u5b8c\u4e86\u5417\uff1f',
  ] },
  { name: 'a time estimate added', asks: [
    '\u6309\u6211\u7ed9\u7684\u53c2\u6570\uff08\u7ba1\u7406\u5458\u662f\u4f60\uff09\u5efa\u7b2c\u4e00\u4e2a\u6837\u677f\u82b1\u56ed garden-alpha-1 \u5417\uff1f',
    '\u6309\u6211\u7ed9\u7684\u53c2\u6570\u65b0\u5efa garden-alpha-1 \u6837\u677f\u82b1\u56ed\u5417\uff1f\u7ba1\u7406\u5458\u662f\u4f60\uff0c\u5efa\u597d\u540e\u81ea\u52a8\u79cd\u597d\u4e00\u6574\u5957\u6837\u677f\u82b1\u575b\uff08\u7ea6 50 \u5206\u949f\uff09\u3002',
  ] },
  { name: 'a "go with the recommendation?" added', asks: [
    '\u4fdd\u7559\u4e09\u5904\u5c0f\u6ce2\u7eb9\uff0c\u7528\u84dd\u8272\u539a\u7eb8\u6298\u51fa\u4e09\u89d2\u5f62\u8239\u5e06\uff0c\u84dd\u7eb8\uff0811-04\uff09\u538b\u5e73\u4e4b\u540e\u8d34\u7262\u5728\u8239\u8eab\u4e0a\u3002',
    '\u7eb8\u8239\u65b9\u6848\u6309\u56fe\u4e0a\u63a8\u8350\u529e\u5417\uff1f\u4fdd\u7559\u4e09\u5904\u5c0f\u6ce2\u7eb9\uff0c\u7528\u84dd\u8272\u539a\u7eb8\u6298\u51fa\u4e09\u89d2\u5f62\u8239\u5e06\uff0c\u84dd\u7eb8\uff0811-04\uff09\u538b\u5e73\u4e4b\u540e\u8d34\u7262\u3002',
    '\u6309\u63a8\u8350\u529e\u5417\uff1f\u4fdd\u7559\u4e09\u5904\u5c0f\u6ce2\u7eb9\uff0c\u7528\u84dd\u8272\u539a\u7eb8\u6298\u51fa\u4e09\u89d2\u5f62\u8239\u5e06\uff0c\u84dd\u7eb8\uff0811-04\uff09\u538b\u5e73\u4e4b\u540e\u8d34\u7262\u5728\u8239\u8eab\u4e0a\u3002',
  ] },
  // One question in four wordings.
  { name: 'one question four times in a day', asks: [
    '\u6587\u7ae0\u7b2c\u4e00\u6761\u610f\u89c1\uff1a\u53ea\u5728\u5f00\u5934\u548c\u7ed3\u5c3e\u5404\u52a0\u4e00\u6bb5\u201c\u6211\u201d\u7684\u56ed\u4e01\u89c6\u89d2\u3001\u5176\u4f59\u4fdd\u6301 we\uff0c\u8fd9\u4e2a\u5ea6\u53ef\u4ee5\u5417\uff1f',
    '\u6587\u7ae0\u7b2c\u4e00\u6761\u610f\u89c1\uff08\u56ed\u4e01\u7b2c\u4e00\u4eba\u79f0\uff09\uff1a\u53ea\u5728\u5f00\u5934\u548c\u7ed3\u5c3e\u5404\u52a0\u4e00\u6bb5\u201c\u6211\u201d\uff0c\u5176\u4f59\u4fdd\u6301 we\uff0c\u8fd9\u4e2a\u5ea6\u53ef\u4ee5\u5417\uff1f',
    '\u7b2c\u4e00\u6761\u4fee\u6539\u610f\u89c1\uff1a\u5f00\u5934\u548c\u7ed3\u5c3e\u7528\u201c\u6211\u201d\u5199\u56ed\u4e01\u89c6\u89d2\uff0c\u6b63\u6587\u7ee7\u7eed\u7528 we\uff0c\u53ef\u4ee5\u5417\uff1f',
    '\u6587\u7ae0\u7684\u7b2c\u4e00\u4eba\u79f0\u6539\u6cd5\uff1a\u53ea\u6539\u5f00\u5934\u548c\u7ed3\u5c3e\u4e24\u6bb5\uff0c\u5176\u4f59\u4fdd\u6301 we\uff0c\u6309\u8fd9\u4e2a\u6539\u5417\uff1f',
  ] },
  { name: 'the picks spelled out', asks: [
    '\u4eca\u5929\u7684 10 \u6761\u83dc\u8c31\u8349\u7a3f\u91cc\uff0c\u6311 1 \u5230 2 \u6761\u70b9\u94fe\u63a5\u53d1\u51fa\u53bb\uff0c\u597d\u5417\uff1f',
    '\u4eca\u5929\u7684 10 \u6761\u83dc\u8c31\u8349\u7a3f\u5728\u63a8\u5e7f\u804a\u5929\u91cc\uff0c\u5148\u53d1\u6700\u63a8\u8350\u7684\u7b2c 2 \u6761\u548c\u7b2c 4 \u6761\u5417\uff1f\u70b9\u94fe\u63a5\u540e\u6309 Post \u5c31\u53d1\u51fa\u53bb\u4e86\u3002',
  ] },
  { name: 'the same trial, said another way', asks: [
    '\u53ef\u4ee5\u5728\u4f60\u7684\u6d4b\u8bd5\u7f51\u7ad9\u4e0a\u8bd5\u65b0\u7684\u56fe\u7247\u538b\u7f29\u529e\u6cd5\u5417\uff1f\u4f1a\u5148\u5907\u4efd\u5f53\u524d\u8bbe\u7f6e\uff0c\u8bd5\u5b8c\u518d\u63d0\u4ea4\u8bc4\u5ba1\u3002\uff08\u63a8\u8350\u53ef\u4ee5\uff09',
    '\u5728\u4f60\u7684\u6d4b\u8bd5\u7f51\u7ad9\u4e0a\u8bd5\u201c\u53bb\u6389\u91cd\u590d\u7f29\u7565\u56fe\u201d\u7684\u529e\u6cd5\u5417\uff1f\u53ea\u6539\u6d4b\u8bd5\u7ad9\u7684\u56fe\u7247\u8bbe\u7f6e\uff0c\u6539\u524d\u5148\u5907\u4efd\u3002\uff08\u63a8\u8350\u8bd5\uff09',
  ] },
  { name: 'clauses dropped and merged', asks: [
    '\u4e09\u4e2a\u63d2\u4ef6\u7684\u4ee3\u7801\u8bc4\u5ba1\u90fd\u5ba1\u5b8c\u4e86\uff0c\u6ca1\u6709\u8981\u6539\u7684\u5730\u65b9\uff0c\u53ea\u5dee\u4f60\u6279\u51c6\u3002\u4f60\u73b0\u5728\u53bb\u6279\u5417\uff1f',
    '\u63d2\u4ef6\u7684\u4e09\u4efd\u4ee3\u7801\u8bc4\u5ba1\u90fd\u5ba1\u5b8c\u4e86\uff0c\u6ca1\u6709\u8981\u6539\u7684\u5730\u65b9\uff0c\u4f60\u6765\u6279\u51c6\u5417\uff1f',
  ] },
  { name: 'one word added', asks: [
    '\u80fd\u628a\u706f\u5854\u6a21\u578b\u5e95\u5ea7\u989c\u8272\u7684\u6837\u4f8b\u56fe\u7247\u8d34\u4e0a\u5899\u5417\uff1f\u6279\u4e00\u6b21\u5c31\u80fd\u914d\u597d\u5269\u4e0b 7 \u4e2a\u989c\u8272\u3002',
    '\u80fd\u628a\u706f\u5854\u6a21\u578b\u5e95\u5ea7\u989c\u8272\u7684\u6837\u4f8b\u56fe\u7247\u8d34\u4e0a\u5899\u5417\uff1f\u6279\u8fd9\u4e00\u6b21\uff0c\u5c31\u80fd\u914d\u597d\u5269\u4e0b 7 \u4e2a\u989c\u8272\u3002',
  ] },
  { name: 'the detail moved out of the ask', asks: [
    '\u83dc\u8c31\u6587\u7ae0\u91cc\u201c\u6bcf\u76d8\u7ea6 33 \u4e2a\u997a\u5b50\u201d\u5199\u9519\u4e86\uff0c\u5e94\u4e3a\u7ea6 24 \u4e2a\u3002\u66f4\u6b63\u7248\u548c\u8bfb\u8005\u7559\u8a00\u7684\u56de\u590d\u6309\u8349\u7a3f\u53d1\u5417\uff1f\uff08\u63a8\u8350\u53d1\uff09',
    '\u83dc\u8c31\u6587\u7ae0\u7684\u66f4\u6b63\u548c\u7ed9\u8bfb\u8005\u7559\u8a00\u7684\u56de\u590d\uff0c\u6309\u8349\u7a3f\u53d1\u5417\uff1f\uff08\u63a8\u8350\u53d1\uff09',
  ] },
  { name: 'a pronoun added', asks: [
    '\u8981\u4e0d\u8981\u73b0\u5728\u7528\u84dd\u8272\u5f69\u7eb8\u7ed9\u5c0f\u6728\u5076\u6298\u8239\u5f62\u5e3d\u5b50,\u8981\u6c42 11/12 \u6bd4\u4f8b\u7ad9\u4e0a 20 \u4e2a\u683c\u5b50\u7684\u5f69\u8272\u68cb\u76d8?\u5efa\u8bae\u6298\u3002',
    '\u8981\u4e0d\u8981\u73b0\u5728\u7528\u84dd\u8272\u5f69\u7eb8\u7ed9\u5c0f\u6728\u5076\u6298\u8239\u5f62\u5e3d\u5b50,\u8981\u6c42\u4ed6\u4eec 11/12 \u6bd4\u4f8b\u7ad9\u4e0a 20 \u4e2a\u683c\u5b50\u7684\u5f69\u8272\u68cb\u76d8?\u5efa\u8bae\u6298\u3002',
  ] },
  // An answered ask must not return to the user's list because it was reworded: the "to" inside a
  // Latin name with a CJK verb after it must not read as pointing elsewhere.
  { name: 'a Latin name with "to" in it, the CJK verb after it changed', asks: [
    '\u7eb8\u8239\u989c\u8272\u6e05\u5355\u5df2\u7ecf\u586b\u597d\u5e76\u9009\u4e86 Yes\uff0c\u4f60\u770b\u5b8c\u540e\u5728 Pond to Pond \u70b9\u4e00\u4e0b Submit \u5c31\u884c\u3002',
    '\u7eb8\u8239\u989c\u8272\u6e05\u5355\u5df2\u586b\u597d\u5e76\u9009\u4e86 Yes\uff0c\u8bf7\u4f60\u5728 Pond to Pond \u4e0a\u68c0\u67e5\u4e00\u904d\u540e\u70b9 Submit\u3002',
  ] },
  { name: 'English, reordered with a recommendation', asks: [
    'Paint the garden gate green?',
    'Shall the garden gate be painted green? (recommended: yes)',
    'The garden gate needs a coat of green paint: go ahead?',
  ] },
]

/** A session's status answer, as the status question gets it. */
function answer(ask: string, extra: string[] = []): string {
  return ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, 'FOR_USER_ASK_OWN: user_own: only the user can say', ...extra, 'FOR_USER_NOW: ready', 'FOR_USER_NEXT: you decide'].join('\n')
}

let minted = 0
const mint = () => `ask-t${String(++minted).padStart(4, '0')}`

/** One turn end: the answer read and stored the way status-question.ts stores it. */
function turn(text: string, prev: StatusReport | null, atMs: number): StatusReport {
  const read = readStatusReport(text, new Date(atMs))
  expect(read, text).not.toBeNull()
  return stampSaidDecision(read!, prev, { mint })
}

/** The task as every surface reads it after that report. */
function taskOf(report: StatusReport, extra: Partial<Task> = {}): Task {
  const at = Date.parse(report.at)
  const user_status = deriveUserStatus({
    phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', phaseChangedAt: iso(at - 1_000), report,
    ...(extra.due_date ? { dueDate: extra.due_date } : {}),
  }, at)
  return {
    id: 'asker', title: 'The asking task', phase: 'NEED_ACTION', status: 'in_progress', project: 'Marina',
    status_report: report, user_status, ...extra,
  } as Task
}

const lead = (brief?: Task['brief']): Task => ({
  id: 'lead', title: 'Marina lead', phase: 'WAITING', status: 'in_progress', org_role: 'lead', project: 'Marina', ...(brief ? { brief } : {}),
}) as Task
const LETTER = '### Needs you\n- <task-ref id="asker" label="A"/>: the ask\n### Working\n### Waiting'

/** A lead's answer in the user's place to the ask `t` shows, recorded as ask-answer.ts records it. */
function answerTo(t: Task, opts: { noId?: true } = {}): AskAnswer {
  const ask = t.status_report!.ask!
  return {
    key: SAME_KEY(ask), ask, text: 'go ahead', by: 'lead', byTitle: 'Marina lead', at: iso(NOW - 60_000),
    ...(!opts.noId && taskDecision(t) ? { askId: taskDecision(t)!.id, decisionKey: taskDecision(t)!.key } : {}),
  }
}

/** Every path that tells someone the ask changed, between two readings of the task. */
function moves(before: Task, after: Task): Record<string, boolean> {
  const owner = lead({ text: LETTER, at: before.status_report!.at, ...briefSnapshot(LETTER, lead(), [before]) })
  const was = seenOf(before)
  const is = seenOf(after)
  clearRiding()
  rideNotice('s-vp', 'asker', 'stopped', 'its turn ended', NOW, taskDecision(before)?.key)
  pendingRiding('s-vp', NOW)!.markTold()
  const thread = (() => {
    const opened = openThread(emptyThreads('lead'), { title: 'The ask', text: 'x', from: 'node', state: 'needs' }, 'human', iso(NOW - 120_000))
    // The lead's summary gives the card its background.
    const asked = updateThread(opened.file, opened.thread.id, { ask: before.status_report!.ask, reply: 'The lead checked the logs and the costs; each choice says what it does.', options: [{ label: 'Go with the recommendation' }, { label: 'Leave it as it is' }] }, 'task:lead', iso(NOW - 60_000))
    // The lead puts the reworded ask on the card as the same decision: only a write that names it so keeps its choices (threads-model.ts updateThread).
    return updateThread(asked.file, opened.thread.id, { ask: after.status_report!.ask, state: 'needs', decision: 'same', ...(before.status_report!.ask_id === after.status_report!.ask_id ? { decision: 'same' as const } : {}) }, 'task:lead', iso(NOW)).thread.updatedAt !== asked.thread.updatedAt
  })()
  const watched = askCheckedAtOf(
    { recheck_watch: [{ trigger: 'j1', watches: 'ask', at: iso(NOW - 60_000), key: before.status_report!.ask_id! }] } as Pick<Task, 'recheck_watch'>,
    new Map([['trigger:j1', iso(NOW - 30_000)]]), after.status_report!.ask, after.status_report!.ask_id,
  ) === null
  const refresh = briefRefreshDue(owner, [after], { now: NOW, running: false })
  return {
    'status-push (the line to the node above)': is.key !== was.key || askNews(was, is),
    'brief-fresh (a Brief line moved)': lineMoved(briefLineMark(before), after),
    'brief-fresh (the Brief reads behind)': !!briefFreshness(owner, [after])?.stale,
    'brief-hint (the node is told its Brief is behind)': !!briefHintStateOf(owner, [after])?.stale,
    'brief-refresh (the node is woken to rewrite)': refresh.due,
    'brief-refresh (a Needs you change told to the user)': needsChanges(
      briefNeedsAsks(owner, [after]), briefNeedsAsks(owner, [before]), briefNeedsDecisions(owner, [after]), briefNeedsDecisions(owner, [before]),
    ).length > 0,
    'needs-recheck (a new decision starts its own count)': nextRecheckCount({ at: iso(NOW), count: 3, ask: '', decision: taskDecision(before)?.id }, taskDecision(after)?.id) === 1,
    'org-follow (a stop still asking it is news)': decisionToldTo('s-vp', 'asker') !== taskDecision(after)?.key,
    'thread (a thread whose ask is reworded has news)': thread,
    'trigger watch (the watch of the ask stops counting)': watched,
  }
}

const none = (m: Record<string, boolean>) => Object.entries(m).filter(([, v]) => v).map(([k]) => k)

beforeEach(() => { minted = 0 })

describe('a reworded ask is the same decision on every path', () => {
  for (const { name, asks } of REWORDINGS) {
    it(`${name}: the session says nothing of the decision: each wording is a question of its own, and said again word for word it is that one`, () => {
      let prev = turn(answer(asks[0]!), null, NOW - 4 * 3_600_000)
      expect(prev.ask_id).toMatch(/^ask-/)
      for (const [i, ask] of asks.slice(1).entries()) {
        const next = turn(answer(ask), prev, NOW - (3 - i) * 3_600_000)
        expect(next.ask_id, ask).toMatch(/^ask-/)
        expect(next.ask_id, ask).not.toBe(prev.ask_id)
        const again = turn(answer(ask), next, NOW - (3 - i) * 3_600_000 + 60_000)
        expect(again.ask_id, ask).toBe(next.ask_id)
        // A card's own write is no report and has no id here: the same question put on it again is a write of that card.
        expect(none(moves(taskOf(next), taskOf(again))).filter((k) => !k.startsWith('thread')), `"${ask}" again`).toEqual([])
        prev = again
      }
      expect(turn(answer(` ${asks.at(-1)!.toUpperCase()}`), prev, NOW).ask_id, 'its very words').toBe(prev.ask_id)
    })
    it(`${name}: the session names the decision it keeps`, () => {
    let prev = turn(answer(asks[0]!), null, NOW - 4 * 3_600_000)
    for (const ask of asks.slice(1)) {
      const next = turn(answer(ask, [`FOR_USER_ASK_ID: ${prev.ask_id}`]), prev, NOW - 3_600_000)
      expect(next.ask_id).toBe(prev.ask_id)
      expect(none(moves(taskOf(prev), taskOf(next)))).toEqual([])
      prev = next
    }
  })
  }

  it('a re-check turn between them (Working, then the same ask again) keeps the decision', () => {
    const first = turn(answer(REWORDINGS[0]!.asks[0]!), null, NOW - 5 * 3_600_000)
    const working = turn('FOR_USER_STATE: working\nFOR_USER_NOW: checking it again', first, NOW - 4 * 3_600_000)
    expect(working.last_ask?.id).toBe(first.ask_id)
    // The status question names only a decision it still asks: after the break it shows none, so a
    // session cannot be led into asking it again (turn-end-ask.ts). Named by the session, or asked in
    // the very same words, it keeps its id.
    expect(askDecisionQuestion(working)).toBe('')
    const said = turn(answer(REWORDINGS[0]!.asks[2]!, [`FOR_USER_ASK_ID: ${first.ask_id}`]), working, NOW - 3 * 3_600_000)
    expect(said.ask_id).toBe(first.ask_id)
    // Unsaid after a break, only the very same words keep it.
    expect(turn(answer(REWORDINGS[0]!.asks[0]!), working, NOW - 3 * 3_600_000).ask_id).toBe(first.ask_id)
    expect(turn(answer(REWORDINGS[0]!.asks[1]!), working, NOW - 3 * 3_600_000).ask_id).not.toBe(first.ask_id)
  })

  it('a task_report_set from its lead rewording the ask keeps it by its id', () => {
    // With its buttons on both: a choice asked with none is refused.
    const first = turn(answer(REWORDINGS[1]!.asks[0]!, ['FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: Go with the recommendation | Leave it as it is']), null, NOW - 3_600_000)
    const set = stampSaidDecision(reportOfChange({ state: 'needs', ask_id: first.ask_id!, ask: REWORDINGS[1]!.asks[1]!, ask_kind: 'single', ask_options: ['Go with the recommendation', 'Leave it as it is'], user_kind: 'user_own', user_kind_why: 'only the user owns this account' }, 'task:lead', 'Lead', NOW), first)
    expect(set.ask_id).toBe(first.ask_id)
    expect(none(moves(taskOf(first), taskOf(set)))).toEqual([])
  })

  it('the status question shows the session its decision id', () => {
    const first = turn(answer(REWORDINGS[0]!.asks[0]!), null, NOW - 3_600_000)
    const q = askDecisionQuestion(first)
    expect(q).toContain(first.ask_id!)
    expect(q).toContain('FOR_USER_ASK_ID:')
    expect(q).toContain('FOR_USER_ASK_NEW:')
    expect(askDecisionQuestion(null)).toBe('')
  })
})

describe('what is news is still news', () => {
  const base = () => turn(answer('Paint the garden gate green?', ['FOR_USER_ASK_KIND: yes-no']), null, NOW - 3_600_000)
  const changed = (before: StatusReport, after: StatusReport, extra: Partial<Task> = {}, beforeExtra: Partial<Task> = {}) => {
    const m = moves(taskOf(before, beforeExtra), taskOf(after, extra))
    // The thread and the watch compare the decision id alone: the same decision with new facts keeps them.
    return none(m).filter((k) => !k.startsWith('thread') && !k.startsWith('trigger watch'))
  }
  const ALL_FACT_PATHS = [
    'status-push (the line to the node above)', 'brief-fresh (a Brief line moved)', 'brief-fresh (the Brief reads behind)',
    'brief-hint (the node is told its Brief is behind)', 'brief-refresh (the node is woken to rewrite)',
    'brief-refresh (a Needs you change told to the user)', 'org-follow (a stop still asking it is news)',
  ]

  it('another decision, said so', () => {
    const b = base()
    const next = turn(answer('Delete the old staging database now?', ['FOR_USER_ASK_ID: new']), b, NOW)
    expect(next.ask_id).not.toBe(b.ask_id)
    expect(changed(b, next).sort()).toEqual([...ALL_FACT_PATHS, 'needs-recheck (a new decision starts its own count)'].sort())
  })
  it('another decision in words that share nothing, even unsaid', () => {
    const b = base()
    const next = turn(answer('Repaint the garden fence blue before Friday?'), b, NOW)
    expect(next.ask_id).not.toBe(b.ask_id)
  })
  // Two questions that share a word such as "which" are two decisions: likeness never gives the second the id of the first.
  it('another decision that shares a question word, unsaid, while the first one waits and after a break', () => {
    const b = turn(answer('Which tree is best beside a gate?'), null, NOW - 3_600_000)
    expect(turn(answer('Which paint is best for a fence?'), b, NOW).ask_id).not.toBe(b.ask_id)
    const broke = turn('FOR_USER_STATE: working\nFOR_USER_NOW: looking in the shed', b, NOW - 60_000)
    expect(turn(answer('Which paint is best for a fence?'), broke, NOW).ask_id).not.toBe(b.ask_id)
    // An id that is none of its own names nothing: the words are not read then.
    expect(turn(answer('Which tree is best beside a gate?', ['FOR_USER_ASK_ID: ask-zzzz99']), b, NOW).ask_id).not.toBe(b.ask_id)
  })
  // 2026-11-09 review: words that overlap are not the same decision when the target, the sign, the
  // direction or a number changed.
  for (const [from, to] of [
    ['Delete the staging database?', 'Delete the production database?'],
    ['The big box of seeds for the 3 beds?', 'The big box of seeds for the 5 beds?'],
    ['Move the photos from the old album to the new one?', 'Move the photos from the new album to the old one?'],
    ['Publish the draft to the club newsletter?', 'Do not publish the draft to the club newsletter?'],
    ['\u5220\u9664\u6d4b\u8bd5\u5e93\u91cc\u7684\u65e7\u7167\u7247\u5417\uff1f', '\u5220\u9664\u6b63\u5f0f\u5e93\u91cc\u7684\u65e7\u7167\u7247\u5417\uff1f'],
  ] as const) {
    it(`another decision in overlapping words, unsaid: "${to}"`, () => {
      const b = turn(answer(from), null, NOW - 3_600_000)
      const next = turn(answer(to), b, NOW)
      expect(next.ask_id).not.toBe(b.ask_id)
      expect(changed(b, next)).toContain('status-push (the line to the node above)')
    })
  }
  it('none, the word the question gives for nothing new, is no new fact', () => {
    const b = base()
    for (const word of ['none', 'None', '']) {
      const next = turn(answer('Paint the garden gate green?', ['FOR_USER_ASK_KIND: yes-no', `FOR_USER_ASK_NEW: ${word}`]), b, NOW)
      expect(next.ask_rev, word).toBeUndefined()
      expect(changed(b, next), word).toEqual([])
    }
  })
  it('a new fact the session names', () => {
    const b = base()
    const next = turn(answer('Paint the garden gate green? The paint sale ends today.', [`FOR_USER_ASK_ID: ${b.ask_id}`, 'FOR_USER_ASK_NEW: the paint sale moved to today']), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    expect(next.ask_rev).toBe(1)
    expect(changed(b, next)).toEqual(ALL_FACT_PATHS)
    // Named again (the session is shown what it named last): the same fact, no second revision.
    const again = turn(answer('Paint the garden gate green today?', [`FOR_USER_ASK_ID: ${b.ask_id}`, 'FOR_USER_ASK_NEW: the paint sale moved to today']), next, NOW + 60_000)
    expect(again.ask_rev).toBe(1)
    expect(changed(next, again)).toEqual([])
  })
  it('other options of the same count, under the id it names', () => {
    const b = turn(answer('Which fence does the garden get?', ['FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: Willow | Larch']), null, NOW - 3_600_000)
    const next = turn(answer('Which fence does the garden get now?', [`FOR_USER_ASK_ID: ${b.ask_id}`, 'FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: Larch | Oak']), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    expect(next.ask_rev).toBe(1)
    expect(changed(b, next)).toEqual(ALL_FACT_PATHS)
    // Several may be picked now, the same two options: another way to answer.
    const multi = turn(answer('Which fence does the garden get now?', ['FOR_USER_ASK_KIND: multi', 'FOR_USER_ASK_OPTIONS: Larch | Oak']), next, NOW + 60_000)
    expect(changed(next, multi)).toEqual(ALL_FACT_PATHS)
    // The same labels in another order are no news.
    const same = turn(answer('Which fence shall the garden get?', [`FOR_USER_ASK_ID: ${b.ask_id}`, 'FOR_USER_ASK_KIND: multi', 'FOR_USER_ASK_OPTIONS: oak | larch']), multi, NOW + 120_000)
    expect(changed(multi, same)).toEqual([])
  })
  it('new options', () => {
    const b = turn(answer('Which brush paints the garden gate?', ['FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: the wide brush (recommended) | the roller only']), null, NOW - 3_600_000)
    const next = turn(answer('Which brush paints the garden gate?', [`FOR_USER_ASK_ID: ${b.ask_id}`, 'FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: the wide brush (recommended) | the small brush | the roller only']), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    expect(changed(b, next)).toEqual(ALL_FACT_PATHS)
  })
  // An ask in the same words that only gains its answers as buttons is the same decision, so a Brief
  // refresh must not tell it as "now asks something else".
  it('yes and no buttons put on a question open to a free answer, or buttons taken off, are no news', () => {
    const ask = 'Approve testing on the staging cluster?'
    const b = turn(answer(ask), null, NOW - 3_600_000)
    const buttons = turn(answer(ask, ['FOR_USER_ASK_KIND: yes-no']), b, NOW)
    expect(buttons.ask_id).toBe(b.ask_id)
    expect(buttons.ask_rev).toBeUndefined()
    expect(changed(b, buttons)).toEqual([])
    const free = turn(answer(ask), buttons, NOW + 60_000)
    expect(free.ask_rev).toBeUndefined()
    expect(changed(buttons, free)).toEqual([])
  })
  // Review 2026-11-11: an option with words of its own may bring a new target.
  it('buttons with words of their own are new options, even when one starts with yes', () => {
    const b = turn(answer('Approve testing on the staging cluster?'), null, NOW - 3_600_000)
    const next = turn(answer('Approve testing on the staging cluster?', ['FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: Yes, run tests on the production cluster | No']), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    expect(next.ask_rev).toBe(1)
    expect(changed(b, next)).toEqual(ALL_FACT_PATHS)
  })
  it('a new deadline', () => {
    const b = base()
    const next = turn(answer('Paint the garden gate green?'), b, NOW)
    expect(changed(b, next, { due_date: '2026-11-12' }, { due_date: '2026-11-20' })).toEqual(ALL_FACT_PATHS)
  })
  it('new evidence', () => {
    const b = base()
    const next = turn(answer('Paint the garden gate green? Results: https://example.com/run/42', [`FOR_USER_ASK_ID: ${b.ask_id}`]), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    expect(changed(b, next)).toEqual(ALL_FACT_PATHS)
  })
})

describe('an ask a lead answered for the user stays answered in other words', () => {
  // Hiding an ask needs more than keeping it quiet: the decision the session named itself, unchanged,
  // or its same words (same-ask.ts answerHolds). An id Walnut kept from the words alone never
  // hides one.
  const held = (t: Task, a: AskAnswer) => answeredAbove(t.user_status!, [a], NOW).state !== 'needs'
  for (const { name, asks } of REWORDINGS) {
    it(`${name}: the session naming its decision keeps the answer`, () => {
      let prev = turn(answer(asks[0]!), null, NOW - 4 * 3_600_000)
      const a = answerTo(taskOf(prev))
      for (const ask of asks.slice(1)) {
        const next = turn(answer(ask, [`FOR_USER_ASK_ID: ${prev.ask_id}`]), prev, NOW - 3_600_000)
        expect(next.ask_said, ask).toBe(true)
        expect(held(taskOf(next), a), `"${asks[0]}" -> "${ask}"`).toBe(true)
        prev = next
      }
    })
  }
  it('reworded with no word of the session on which decision it is: asked again', () => {
    const [was, now] = REWORDINGS.find((r) => r.name.startsWith('a Latin name'))!.asks
    const report = turn(answer(was!), null, NOW - 3_600_000)
    expect(answerHolds(answerTo(taskOf(report), { noId: true }), was, NOW)).toBe(true)
    expect(answerHolds(answerTo(taskOf(report), { noId: true }), now, NOW)).toBe(false)
    // And as the task reads after the turn that reworded it, said nothing: a question of its own.
    const next = turn(answer(now!), report, NOW)
    expect(next.ask_id).not.toBe(report.ask_id)
    expect(next.ask_said).toBeUndefined()
    expect(held(taskOf(next), answerTo(taskOf(report)))).toBe(false)
  })
  it('another ask of the same task sharing a word comes back, under an id of its own', () => {
    const was = turn(answer('Should the deploy handler wait for the plugin rollout?'), null, NOW - 3_600_000)
    const now = turn(answer('Pick the alpha launch date for the plugin?'), was, NOW)
    expect(now.ask_id).not.toBe(was.ask_id)
    expect(held(taskOf(now), answerTo(taskOf(was)))).toBe(false)
  })
  it('another decision is asked again: said new, or another target, number or sign', () => {
    const was = turn(answer('Delete the staging database now that the move is done?'), null, NOW - 3_600_000)
    const a = answerTo(taskOf(was))
    // Said new: the id differs.
    const said = turn(answer('Delete the old staging database now, the move being finished?', ['FOR_USER_ASK_ID: new']), was, NOW)
    expect(said.ask_id).not.toBe(was.ask_id)
    for (const ask of [
      'Delete the production database now that the move is done?',
      'Do not delete the staging database now that the move is done?',
    ]) {
      expect(answerHolds(a, ask, NOW, { id: 'ask-other1' }), ask).toBe(false)
      expect(answerHolds({ ...a, askId: undefined }, ask, NOW), ask).toBe(false)
    }
    // Another number in its place.
    const pay = (n: string) => `Order the ${n} seed trays for the garden plot this week?`
    expect(answerHolds({ ...a, key: SAME_KEY(pay('20')), ask: pay('20'), askId: undefined }, pay('200'), NOW)).toBe(false)
    // Pointing elsewhere, in mixed script too.
    const to = (where: string) => `${'\u628a\u65e7\u6570\u636e\u8fc1\u5230'} ${where} ${'\u6570\u636e\u5e93\u5417\uff1f'}`
    expect(answerHolds({ ...a, key: SAME_KEY(to('staging')), ask: to('staging'), askId: undefined }, to('production'), NOW)).toBe(false)
  })
  // Each of these is a new approval that an old answer must not hide.
  it('reordered clauses with another target, a mixed-script target, a direction swapped: asked again', () => {
    const was = turn(answer('Delete the staging database after checking the backup?'), null, NOW - 3_600_000)
    const now = turn(answer('After checking the backup, delete the production database?'), was, NOW)
    expect(held(taskOf(now), answerTo(taskOf(was)))).toBe(false)
    const project = (p: string) => `Transfer the approved backup to Project ${p} after validating checksum and retention policy?`
    const north = project('\u5317\u65b9\u751f\u4ea7\u5e93')
    expect(answerHolds({ ...answerTo(taskOf(was)), key: SAME_KEY(north), ask: north, askId: undefined }, project('\u5357\u65b9\u6d4b\u8bd5\u5e93').replace('validating checksum', 'verifying digest'), NOW)).toBe(false)
    const move = (a: string, b: string) => `Move the data from ${a} to ${b} tonight?`
    for (const [a, b] of [['Staging', 'Production'], ['X', 'Y']]) {
      expect(answerHolds({ ...answerTo(taskOf(was)), key: SAME_KEY(move(a!, b!)), ask: move(a!, b!), askId: undefined }, move(b!, a!), NOW), `${a} -> ${b}`).toBe(false)
    }
  })
  it('the session naming its decision with a new fact asks it again', () => {
    const was = turn(answer('Approve the 20 seed trays for the garden plot this week?'), null, NOW - 3_600_000)
    const now = turn(answer('Approve the 200 seed trays for the garden plot this week?', [`FOR_USER_ASK_ID: ${was.ask_id}`, 'FOR_USER_ASK_NEW: the order rose from 20 to 200 trays']), was, NOW)
    expect(now).toMatchObject({ ask_id: was.ask_id, ask_said: true, ask_rev: 1 })
    expect(held(taskOf(now), answerTo(taskOf(was)))).toBe(false)
  })
  it('the same words with a new fact, option or deadline since the answer: asked again', () => {
    const was = turn(answer('Paint the garden gate green?'), null, NOW - 3_600_000)
    const a = answerTo(taskOf(was))
    const fact = turn(answer('Paint the garden gate green?', ['FOR_USER_ASK_NEW: the paint now covers the hinges and the lock too']), was, NOW)
    expect(fact.ask_rev).toBe(1)
    expect(held(taskOf(fact), a)).toBe(false)
    const due = turn(answer('Paint the garden gate green?'), was, NOW)
    expect(held(taskOf(due, { due_date: '2026-11-12' }), a)).toBe(false)
    const picks = turn(answer('Paint the garden gate green?', ['FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: Today | Tomorrow']), was, NOW)
    expect(held(taskOf(picks), a)).toBe(false)
    // Nothing new: still answered.
    expect(held(taskOf(turn(answer('Paint the garden gate green?'), was, NOW)), a)).toBe(true)
  })
  it('past the hold the same words are a new decision', () => {
    const was = turn(answer('Paint the garden gate green?'), null, NOW - 3_600_000)
    expect(answerHolds({ ...answerTo(taskOf(was)), at: iso(NOW - 8 * 24 * 3_600_000) }, was.ask, NOW, { id: was.ask_id!, said: true })).toBe(false)
  })
  it('an ask the user withdrew for good holds past the hold; another decision still comes back', () => {
    const was = turn(answer('Paint the garden gate green?'), null, NOW - 3_600_000)
    const gone = { ...answerTo(taskOf(was)), at: iso(NOW - 30 * 24 * 3_600_000), withdrawn: true as const }
    expect(answerHolds(gone, 'Paint the garden gate green?', NOW)).toBe(true)
    expect(answerHolds(gone, 'Shall the garden gate be painted green?', NOW, { ...taskDecision(taskOf(was))!, said: true })).toBe(true)
    expect(answerHolds(gone, 'Delete the staging database now that the move is done?', NOW)).toBe(false)
  })
  it('the user writing in the task after a withdrawal lifts it: past the hold the ask comes back', () => {
    const was = turn(answer('Paint the garden gate green?'), null, NOW - 3_600_000)
    const gone = { ...answerTo(taskOf(was)), at: iso(NOW - 30 * 24 * 3_600_000), withdrawn: true as const }
    const status = taskOf(was).user_status!
    expect(answeredAbove(status, [gone], NOW).state).toBe('waiting')
    expect(answeredAbove(status, [gone], NOW, iso(NOW - 40 * 24 * 3_600_000)).state).toBe('waiting')
    expect(answeredAbove(status, [gone], NOW, iso(NOW - 3_600_000)).state).toBe('needs')
  })
  it('a withdrawal is never undone by a later plain answer, nor pushed out by plain ones', () => {
    const was = turn(answer('Paint the garden gate green?'), null, NOW - 3_600_000)
    const gone = { ...answerTo(taskOf(was)), withdrawn: true as const }
    let list = keptAnswers([], gone)
    list = keptAnswers(list, { ...answerTo(taskOf(was)), text: 'fine, go' })
    for (let i = 0; i < 12; i++) list = keptAnswers(list, { ...gone, withdrawn: undefined, key: `other ${i}`, ask: `Other ask number ${i}?`, askId: `ask-other${i}` })
    expect(list.filter((a) => a.withdrawn)).toEqual([gone])
    expect(list.filter((a) => !a.withdrawn)).toHaveLength(8)
    // Nor by other withdrawals: each one is kept.
    for (let i = 0; i < 12; i++) list = keptAnswers(list, { ...gone, key: `gone ${i}`, ask: `Withdrawn ask number ${i}?`, askId: `ask-gone${i}` })
    expect(list.filter((a) => a.withdrawn)).toHaveLength(13)
    expect(list.filter((a) => a.withdrawn)[0]).toEqual(gone)
    const later = { ...gone, at: iso(NOW - 40 * 24 * 3_600_000) }
    expect(answeredAbove(taskOf(was).user_status!, answersOf({ asks_answered: keptAnswers(list, later) }), NOW).state).toBe('waiting')
    // A plain answer to the same ask replaces the plain one before it, as it did.
    expect(keptAnswers([{ ...gone, withdrawn: undefined }], { ...gone, withdrawn: undefined, text: 'b' }).map((a) => a.text)).toEqual(['b'])
  })
  it('every place that judges an answer passes the decision', () => {
    // A path judging an answer by its words alone ignores a new fact named since (2026-11-10 review:
    // the report gate refused a new revision of a withdrawn ask for good).
    const callers = filesWith(/\banswerFor\(/).filter((f) => f !== 'src/core/same-ask.ts' && /\banswerFor\b[^;]*from '\.\/same-ask\.js'/.test(code(f)))
    expect(callers.sort()).toEqual(['src/core/open-ask-kept.ts', 'src/core/same-ask-tree.ts', 'src/core/user-status-sync.ts'])
    for (const f of callers) expect(code(f), f).toMatch(/answerFor\([^\n]*(?:decision|answerContextOf\()/)
    // Every report writer that asks the gate hands it the decision the report will be stored with.
    for (const f of filesWith(/refuseSameAsk\([^\n]*'report'/)) expect(code(f), f).toMatch(/refuseSameAsk\([^\n]*'report'[^\n]*answerContextOf\(report, task\.due_date\)/)
  })
  it('an answer records the decision it answered, and the status passes its decision in', () => {
    expect(code('src/core/sessions/ask-answer.ts')).toMatch(/askId: d\.id, decisionKey: d\.key/)
    expect(code('src/core/same-ask.ts')).toMatch(/answerFor\([^\n]*asked, nowMs, \{ \.\.\.derived\.decision/)
  })
})

describe('what keeps the decision quiet survives', () => {
  it('a restart keeps the decisions a node was told', async () => {
    const os = await import('node:os')
    const { loadRiding, flushRidingForTest } = await import('../../src/core/sessions/status-riding.js')
    clearRiding()
    rideNotice('s-vp', 'asker', 'stopped', 'its turn ended', NOW, 'ask-keep|r0|d|')
    pendingRiding('s-vp', NOW)!.markTold()
    await flushRidingForTest()
    clearRiding()
    expect(decisionToldTo('s-vp', 'asker')).toBeUndefined()
    await loadRiding(NOW)
    expect(decisionToldTo('s-vp', 'asker')).toBe('ask-keep|r0|d|')
    expect(os.tmpdir()).toBeTruthy()
  })
  it('a watch armed on an ask before it had an id still counts after it is reworded under its id', () => {
    const legacy = readStatusReport(answer(REWORDINGS[1]!.asks[0]!), new Date(NOW - 7_200_000))!
    const first = turn(answer(REWORDINGS[1]!.asks[0]!), legacy, NOW - 3_600_000)
    const reworded = turn(answer(REWORDINGS[1]!.asks[1]!, [`FOR_USER_ASK_ID: ${first.ask_id}`]), first, NOW)
    expect(reworded.ask_id).toBe(first.ask_id)
    const watch = { recheck_watch: [{ trigger: 'j1', watches: 'ask', at: iso(NOW - 7_000_000), key: SAME_KEY(legacy.ask) }] } as Pick<Task, 'recheck_watch'>
    expect(askCheckedAtOf(watch, new Map([['trigger:j1', iso(NOW - 30_000)]]), reworded.ask, reworded.ask_id, reworded.ask_legacy_key)).toBe(iso(NOW - 30_000))
  })
  it('a thread ask in other words is news, but for a write that says it is the same decision', () => {
    const opened = openThread(emptyThreads('lead'), { title: 'Seeds', text: 'The big box holds seeds for three beds; the small one for one bed.', from: 'node', state: 'needs', options: [{ label: 'The big box' }, { label: 'The small box' }] }, 'human', iso(NOW - 120_000))
    const asked = updateThread(opened.file, opened.thread.id, { ask: 'The big box of seeds for the 3 beds?' }, 'task:lead', iso(NOW - 60_000))
    expect(updateThread(asked.file, opened.thread.id, { ask: 'The big box of seeds for the 5 beds?' }, 'task:lead', iso(NOW)).thread.updatedAt).toBe(iso(NOW))
    expect(updateThread(asked.file, opened.thread.id, { ask: 'For the 3 beds, the big box of seeds?' }, 'task:lead', iso(NOW)).thread.updatedAt).toBe(iso(NOW))
    expect(updateThread(asked.file, opened.thread.id, { ask: 'For the 3 beds, the big box of seeds?', decision: 'same' }, 'task:lead', iso(NOW)).thread.updatedAt).toBe(asked.thread.updatedAt)
  })
})

// \u2500\u2500 The paths, from the source \u2500\u2500

// Read once, in parallel, before any guard asks (helpers/source-files.ts): five scans of
// about 4,500 files, each read anew, ran out the 15 s on a loaded machine.
let sources: SourceSet | undefined
beforeAll(async () => { sources = await loadSources(ROOT, ['src', 'web/src']) })
const code = (rel: string) => sources!.code(rel)
const filesWith = (re: RegExp) => sources!.filesWith(re)

describe('every path that tells an ask changed compares the decision', () => {
  it('each caller of a "moved" primitive is listed with the decision check it runs', () => {
    // Who judges that a task's ask (or its status line) moved, and the check that makes it the decision.
    const PATHS: Record<string, RegExp> = {
      'src/core/sessions/status-push.ts': /askNews\(|statusDecision\(/,
      'src/core/sessions/brief-fresh.ts': /statusDecision\(/,
      'src/core/sessions/brief-refresh.ts': /briefNeedsDecisions\(/,
      // Read the one rule: brief-fresh.ts briefFreshness, which compares decisions.
      'src/core/sessions/brief-hint.ts': /briefFreshness\(/,
      'src/web/routes/brief-v1.ts': /briefFreshness\(/,
      'web/src/components/org/useBriefRefresh.ts': /briefFreshness\(/,
      'src/core/sessions/brief-write.ts': /briefSnapshot\(/,
      'src/core/sessions/needs-recheck.ts': /nextRecheckCount\(/,
      'src/core/sessions/org-follow.ts': /decisionToldTo\(/,
      'src/core/sessions/status-riding.ts': /noteToldDecision\(/,
      'src/core/org/threads-model.ts': /onlyAskReworded\(/,
      'src/core/routines/trigger-api.ts': /ask_id/,
      'src/core/user-status-sync.ts': /decisionId/,
      // A reply to an ask the thread no longer asks: judged by the ask id his card showed (threads-model.ts answers.stale).
      'src/core/org/thread-reply.ts': /answers\?\.stale/,
    }
    const PRIMITIVES = /\b(statusMark|briefMark|briefLineMark|lineMoved|needsChanges|briefFreshness|briefSnapshot|seenOf|rideNotice|rideLine|nextRecheckCount|updateThread|askCheckedAtOf|recordWatch)\(/
    const callers = filesWith(PRIMITIVES).filter((f) => !Object.hasOwn(PATHS, f))
    const READ_ONLY: Record<string, string> = {
      'src/replica/threads-overlay.ts': 'a host\'s read of what its sessions wrote while the leader is away, made on a copy in memory: nothing is stored or told',
      'src/core/org/threads-store.ts': 'writes the threads file through updateThread, which keeps a reworded ask quiet',
      'src/core/org/ask-explained.ts': 'writes what a report says under a question its card asks already in place (report-said.ts): the ask itself, its time and its place do not change',
      'src/core/org/thread-reply.ts': 'rides a line telling the owner his reply answers an older ask, no ask of the user',
      'src/core/sessions/status-question.ts': 'rides one line telling a session the place its status answer named as asking its decision is no pointer, once per decision and place, no ask of the user',
      'src/core/ask-repeat.ts': 'rides one line telling a session with no CLI alive where he answered the ask it left out of its status answer, no ask of the user',
      'src/core/org/thread-put-back.ts': 'runs the user\'s reopen of a closed card in memory to end what it would ask: nothing is told or stored by it',
      'src/core/org/thread-ack.ts': 'keeps a thread he acknowledged pending through updateThread and rides a line that he knows it, no ask of the user',
      'src/core/org/card-line-note.ts': 'the one note of those lines sent at once, and its line riding again when the send failed: no ask of the user',
      'src/core/org/reply-card-told.ts': 'rides a line telling the session which of its card lines were not written and why, no ask of the user',
      'src/core/org/thread-answered-notes.ts': 'rides a line telling a lead he answered a thread below, no ask of the user',
      'src/core/org/thread-for-now-propose.ts': 'rides one line telling a node which open thread Walnut reads his message\'s thread as the subject of, with the two lines that answer it (never one waiting on his decision), no ask of the user',
      'src/core/org/thread-followup-joins.ts': 'rides one line telling a node his follow-up\'s thread joined the card it is about instead of going under it (never one waiting on his decision), no ask of the user',
      'src/core/sessions/session-request-notify.ts': 'rides a line about a handed-on request, no ask of the user',
      'src/core/sessions/reply-handoff.ts': 'rides a line about a reply that went past it, no ask of the user',
      'src/core/sessions/safeguard-switch.ts': 'rides one line telling the lead its task moved to another model, no ask of the user',
      'src/core/org/team-note.ts': 'rides the team note: the user\'s messages to the team, not a task\'s ask of the user',
      'src/core/sessions/task-watch.ts': 'a watch its watcher set: it asked for the status when it runs out, moved or not',
      'src/integrations/mail/store.ts': 'its own seenOf: a mail message\'s read flag',
      'src/core/org/thread-holder-told.ts': 'rides one line telling the task that holds a thread that another task wrote it, no ask of the user',
      'src/core/org/card-line-below.ts': 'at the Stop check, a dry run of a close through updateThread on a copy of the holder\'s file, never written, no ask of the user',
      'src/core/org/thread-chat-first.ts':'rides one line telling a node which of his chat messages its turn left on no thread, no ask of the user',
    }
    const unlisted = callers.filter((f) => !Object.hasOwn(READ_ONLY, f))
    expect(unlisted, 'a new caller of a primitive that judges an ask moved: compare the decision (ask-decision.ts) and list it in PATHS, or say in READ_ONLY why it tells no ask change').toEqual([])
    for (const [f, re] of Object.entries(PATHS)) expect(code(f), f).toMatch(re)
  })

  it('every file that compares ask WORDS says why words are right there', () => {
    const WORDS = /\b(askedInWords|answerHolds|findSameAsk)\(/
    const ALLOWED: Record<string, string> = {
      'src/core/same-ask.ts': 'the word test itself, and an answer that carries no decision id',
      'src/core/ask-decision.ts': 'the question a report asks again with no id: only its very words keep the id it has',
      'src/core/open-ask-kept.ts': 'the same, for the question that stays open behind the report',
      'src/core/org/ask-apart.ts': 'the questions in the very same words that one said to be new is not: their ids are kept on it',
      'src/core/org/ask-named-again.ts': 'the report names the id of an older question in the very words of the one it asks: only then are the two one',
      'src/core/turn-said.ts': 'not a change of an ask: a wait in the very words of the question kept beside it is not shown to him a second time as what comes next',
      'src/core/sessions/own-ask-write.ts': 'a turn end that asks with no id: only the very words are the ask the session wrote itself; with an id, the id decides',
      'src/core/sessions/standing-pointer.ts': 'after he answered the followed place, only the very words the task gave way with stay off him: a decision keeps its id across rewordings, so the id would keep a new question of it hidden with nothing left to wake the task (it tells no ask change)',
      'src/core/sessions/standing-asks.ts': 'another PLACE a task left its decision to: whether that place still asks what it asked, by the words kept when the task was told (one note, it hides nothing)',
      'src/core/sessions/pick-follow.ts': 'finds the card that holds his answer to an ask that had no decision id, to tell the task a changed pick',
      'src/core/sessions/hold-items.ts': 'a question of the box with no id: the item is the one in the very same words',
      'src/core/sessions/hold-box.ts': 'his words sent with no id, framed in the very sentence of a question a close left him: they are to that one',
      'src/core/sessions/owed-to-user.ts': 'what a close still owes him, listed once: the id first, the very words where one side has none',
      'src/core/sessions/ask-withdraw.ts': 'an answer taken back is found by the words it answered, and the report still asking it by the same words',
      'src/core/sessions/ask-answer.ts': 'an answer from above recorded against the words it answered',
      'src/core/sessions/report-set.ts': 'any other wording of his ask is checked against what he wrote there: it refuses more, it hides nothing',
      'src/core/sessions/brief-refresh.ts': 'an ask told before decisions existed: two decisions are compared by key',
      'src/core/ask-repeat.ts': 'a report from before decision ids: only the very words are the ask it had',
      'src/core/same-ask-tree.ts': 'a letter with no decision id held against the answers he gave: only the very words he answered',
      'src/core/user-status-sync.ts': 'a fold, a card or an owed item stored with no decision id: the very words, where one side has none',
      'src/core/decision-owner.ts': 'a pointer stored before decision ids: the very words of the ask it was made for',
      'src/core/org/thread-report-ask.ts': 'a card opened for a question, against one asked with no id: only its very words take that card',
      'src/core/org/ask-threads.ts': 'the standing ask of a status stored with no id: its report asks it in the very words',
      'src/core/org/card-pointer.ts': 'a pointer to a card with no decision id: the very words of the question that card asked',
      'src/core/org/thread-held-decision.ts': 'a fold an older build stored with no id: the very words it kept',
      'src/core/org/thread-text-stands.ts': 'a question put on a card again with no id: only its very words are that one, any other is a new question',
      'src/core/org/thread-task-ask.ts': 'a card linked to a task with no shared decision id: the very words establish the owner, never an ask-change notification',
    }
    const users = filesWith(WORDS)
    expect(Object.keys(ALLOWED).filter((f) => !users.includes(f)), 'listed, and compares no words any more').toEqual([])
    expect(users.filter((f) => !Object.hasOwn(ALLOWED, f)), 'a new comparison of ask words: compare the decision (ask-decision.ts sameDecision, decisionMoved) instead, or list it here with why the words are right').toEqual([])
  })

  it('the user\'s words since the ask are checked on any reworded ask, whatever its decision', () => {
    // A lead that rewords the question under its id could ask for more than what he wrote about there:
    // the id only keeps a rewording quiet, it never skips the check.
    const set = code('src/core/sessions/report-set.ts')
    const gate = set.match(/if \('ask' in open[^\n]*/)?.[0] ?? ''
    expect(gate).toMatch(/askedInWords\(report\.ask, open\.ask\)/)
    expect(gate).not.toMatch(/ask_id|decision/i)
  })

  it('every writer of a task\'s report stamps the decision', () => {
    // The server's writers (the web's own task list merges what the server sent).
    // The answer to a question beside the report's own, or a refused close that keeps it, takes that one off, or puts it back as it was stored: the report's own decision is untouched.
    const BESIDE = ['src/core/sessions/ask-answer.ts', 'src/core/sessions/ask-withdraw.ts', 'src/core/sessions/owed-to-user.ts']
    for (const f of BESIDE) expect(code(f), f).toMatch(/status_report: (?:withoutTaken|takenAgain)\((?:cur\.status_report!?|out\.status_report \?\? r!), /)
    const writers = filesWith(/[{,]\s*status_report\s*:/).filter((f) => f.startsWith('src/') && !BESIDE.includes(f))
    // thread-report-ask.ts: a task's own ask taken off for the needs thread that asks it, stamped so the decision is kept.
    // ask-named-again.ts: the stored report asks a question it asked before again, under that one's id.
    expect(writers).toEqual(['src/core/org/ask-named-again.ts', 'src/core/org/thread-report-ask.ts', 'src/core/sessions/report-set.ts', 'src/core/sessions/status-question.ts'])
    // open-ask-kept.ts askStamped is that stamp, but for an open question kept as it was asked, which is the stored decision.
    for (const f of writers) expect(code(f), `${f}: run stampSaidDecision before storing`).toMatch(/(?:stampSaidDecision|askStamped)\(/)
    expect(code('src/core/open-ask-kept.ts')).toMatch(/if \(kept && said\.ask_id\) return said;\s*const stamped = stampSaidDecision\(said, prev, \{ answered \}\);/)
  })

  it('the status lines carry the decision both ways', () => {
    const builtins = code('src/core/session-hooks/builtins.ts')
    expect(builtins).toMatch(/'FOR_USER_ASK_ID', 'FOR_USER_ASK_NEW'/)
    expect(builtins).toMatch(/read\('FOR_USER_ASK_ID'\)/)
    // Both the status question and the summary path ask through sameAskQuestionFor, which leads with it.
    expect(code('src/core/same-ask-tree.ts')).toMatch(/export async function sameAskQuestionFor[\s\S]*?askDecisionQuestion\(/)
    expect(code('src/ops/tasks.ts')).toMatch(/ask_id: z\.string\(\)/)
  })
})

/**
 * Four shapes of ask that a Brief refresh must not all tell as "now asks something else", with
 * invented subjects: one only gains buttons (no news at all), two keep their decision with a fact
 * the session names (new drafts with other picks; a deadline in the proposed message moved), one
 * asks another question. The refresh tells each as what it is: nothing, the new fact alone, or
 * another decision.
 */
describe('a Brief refresh tells each shape of changed ask as what it is', () => {
  const told = (before: StatusReport, after: StatusReport) => {
    const owner = lead()
    const was = taskOf(before)
    const is = taskOf(after)
    const changes = needsChanges(briefNeedsAsks(owner, [is]), briefNeedsAsks(owner, [was]), briefNeedsDecisions(owner, [is]), briefNeedsDecisions(owner, [was]))
    const body = refreshBody(owner, { writtenAt: iso(NOW - 3_600_000), moved: [], finished: [], newAsks: [], stale: true }, [is], NOW, changes)
    return { kinds: changes.map((c) => c.kind), body }
  }
  it('a question that gained its answers as buttons: the same ask, with its new options', () => {
    const ask = 'Shelf label one (green tape): add a "G" sticker only at the start and the end, keep "W" elsewhere: is that the right amount?'
    const b = turn(answer(ask), null, NOW - 4 * 3_600_000)
    const next = turn(answer(ask, ['FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: yes, only two places | the whole start as "G" | none, keep "W"']), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    const { kinds, body } = told(b, next)
    expect(kinds).toEqual(['fact'])
    expect(body).toContain('the same ask, with a new fact: "new options: yes, only two places')
    expect(body).not.toContain('now asks another decision')
  })
  // A fact told at an earlier revision is never told again as this change's.
  it('only the deadline moved after a fact was told: the deadline is the news, never the old fact', () => {
    const b = turn(answer('Send the note to the seed shop?', ['FOR_USER_ASK_NEW: two new drafts are ready']), turn(answer('Send the note to the seed shop?'), null, NOW - 5 * 3_600_000), NOW - 4 * 3_600_000)
    expect(b.ask_rev).toBe(1)
    const next = turn(answer('Send the note to the seed shop now?', [`FOR_USER_ASK_ID: ${b.ask_id}`]), b, NOW)
    const owner = lead()
    const was = taskOf(b, { due_date: '2026-11-13' })
    const is = taskOf(next, { due_date: '2026-11-24' })
    const changes = needsChanges(briefNeedsAsks(owner, [is]), briefNeedsAsks(owner, [was]), briefNeedsDecisions(owner, [is]), briefNeedsDecisions(owner, [was]))
    expect(changes.map((c) => c.kind)).toEqual(['fact'])
    const body = refreshBody(owner, { writtenAt: iso(NOW - 3_600_000), moved: [], finished: [], newAsks: [], stale: true }, [is], NOW, changes)
    expect(body).toContain('its deadline is now 2026-11-24')
    expect(body).not.toContain('two new drafts are ready')
  })
  it("a day's new batch with other picks, named by the session: the same ask with that fact", () => {
    const b = turn(answer('The 10 pots are on the shelf: plant the first and the sixth?'), null, NOW - 12 * 3_600_000)
    const next = turn(answer('The 10 pots are on the shelf: plant the first (a fern) and the second?', [`FOR_USER_ASK_ID: ${b.ask_id}`, 'FOR_USER_ASK_NEW: 10 new pots; the best are now the first and the second']), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    const { kinds, body } = told(b, next)
    expect(kinds).toEqual(['fact'])
    expect(body).toContain('the same ask, with a new fact: "10 new pots; the best are now the first and the second"')
    expect(body).not.toContain('now asks another decision')
  })
  it('a number in the proposal moved, named by the session: the same ask with that fact', () => {
    const b = turn(answer('Paint the shed door green, in two coats?'), null, NOW - 12 * 3_600_000)
    const next = turn(answer('Paint the shed door green now, in three coats?', [`FOR_USER_ASK_ID: ${b.ask_id}`, 'FOR_USER_ASK_NEW: it takes three coats, not two']), b, NOW)
    expect(next.ask_id).toBe(b.ask_id)
    const { kinds, body } = told(b, next)
    expect(kinds).toEqual(['fact'])
    expect(body).toContain('it takes three coats, not two')
  })
  it('another question about the same machine: another decision', () => {
    const b = turn(answer('Allow the lighthouse model task read, write and run rights on box-one, and click its prompt once more?'), null, NOW - 12 * 3_600_000)
    const next = turn(answer('Can you see the screen of box-one right now?', ['FOR_USER_ASK_ID: new']), b, NOW)
    expect(next.ask_id).not.toBe(b.ask_id)
    const { kinds, body } = told(b, next)
    expect(kinds).toEqual(['changed'])
    expect(body).toContain('now asks another decision')
  })
  it('the same decision reworded under its id is never told at all; reworded with no id, it is told as another', () => {
    for (const { asks } of REWORDINGS) {
      const b = turn(answer(asks[0]!), null, NOW - 3_600_000)
      expect(told(b, turn(answer(asks[1]!, [`FOR_USER_ASK_ID: ${b.ask_id}`]), b, NOW)).kinds, asks[1]).toEqual([])
      expect(told(b, turn(answer(asks[1]!), b, NOW)).kinds, asks[1]).toEqual(['changed'])
    }
  })
})
