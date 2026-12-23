/**
 * One run of Organize on a node's Threads, the pure reducer and its words (experiment
 * threads_organize; web/src/components/org/thread-organize-run.ts), as whole walks: a list of events
 * folded over `reduceRun`, and every state a run of all four can be in read back.
 *
 *   - all done; stopped after each step (a stop while a call is out waits for that call);
 *   - continued with the SAME run id, so the request to agents can never go out twice;
 *   - a refused step says the server's sentence and the run goes on; a failed one ends it with Retry;
 *   - nothing to do; a second Run beside the first starts nothing; the panel closes only at the end;
 *   - the step that sends reads "not sent yet" until its call, and "not sent" after a stop; with no
 *     agent to ask it is left out of the run from the start, and no continue promises a send;
 *   - a step that gave NO answer is never run again blind: Refresh reads what is left for it (nothing:
 *     it ended, its changes unlisted; work: he may run it again; no answer again, or a count the
 *     server could not finish: Refresh stays), and only the step that sends is retried as it is;
 *   - a request whose count was not finished at his press: the row names no number and a continue
 *     still says the request may go;
 *   - the send again for the agents it failed for, under the same run id;
 *   - the merges opened with no run;
 *   - the result's own marks: each change taken back, the list of changes open, the closed list shown
 *     whole, the proposals open; and a close taken back only while it is still Organize's, who closed
 *     it read from the shared rule (a merged or moved thread never reads "You closed it since"); a
 *     change the server refused to take back has no key and is left by Undo all; the request counts
 *     as sent only by this run's own rows; the merges Undo all's note counts are this run's; a new
 *     run over a result with changes still to undo says what goes
 *     (web/src/components/org/thread-organize-undo.ts).
 *
 * The page makes one call per step and asks this reducer which is next
 * (web/src/components/org/useThreadOrganize.ts), so these walks are the order of its calls.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrganizeActionId, OrganizeResults } from '../../web/src/api/org-organize'
import {
  REFRESH_NOTE, STILL_NO_ANSWER_WORDS, STILL_UNCOUNTED_WORDS, UNLISTED_HEAD_WORDS, UNLISTED_WORDS, continueOf, doneOf, endedWhole, nextStep, reduceRun, runBusy, runHead, stepLine, stepName, stepsEnded, stepsLeft, stillToDoWords,
  type OrganizeRun, type RunEvent,
} from '../../web/src/components/org/thread-organize-run'
import {
  COMPACT_AGAIN_WORDS, REPLACE_TITLE, closeAtOf, closeKey, closeNowOf, compactKey, doneNow, newlySeen, outdatedDropped, proposalsOf, readsMerges, refusedWords, replaceWords, requestSent, runMerges, undoLeft, undoable,
  type ListedPair, type LiveThread,
} from '../../web/src/components/org/thread-organize-undo'
import { NO_AGENT_WORDS, type RequestCount } from '../../web/src/components/org/thread-organize-model'
import { CLOSED_BY, closedBy } from '../../src/core/org/thread-closed-by'

const AT = '2026-12-14T09:00:00.000Z'
const IDS: OrganizeActionId[] = ['compact', 'close', 'merge', 'stale']
const NAMES: Record<OrganizeActionId, string> = { compact: 'Compact replies', close: 'Close seen threads', merge: 'Merge one subject', stale: 'Refresh stale cards' }
const STEPS = IDS.map((id) => ({ id, name: NAMES[id] }))
const REQUEST = { agents: 3, cards: 7 }

const closeItem = (i: number) => ({ thread: `th-seeds-${i}`, title: `Seed tray ${i}`, why: 'Every reply seen; nothing waits on anyone' })
const proposal = (i: number) => ({ from: { id: `th-heater-${i}a`, title: 'Greenhouse heater', task: 'task-garden' }, into: { id: `th-heater-${i}b`, title: 'Heater trips at night', task: 'task-garden' }, sure: true, why: 'Both are about the greenhouse heater', keeps: 'The newer card' })
/** What each step answers when it had work: 9 replies into 3, 12 closed and 1 kept, 2 proposals, 3 agents asked. */
const FULL: { [A in OrganizeActionId]: OrganizeResults[A] } = {
  compact: { compacted: [4, 3, 2].map((parts, i) => ({ thread: `th-compost-${i}`, title: `Compost bin ${i}`, parts, model: true })), skipped: [] },
  close: { closed: Array.from({ length: 12 }, (_, i) => closeItem(i)), kept: [closeItem(100)] },
  merge: { proposals: [proposal(0), proposal(1)], read: 5 },
  stale: { agents: 3, cards: 7, unreached: [], sent: [0, 1, 2].map((i) => ({ task: `task-plot-${i}`, title: `Plot ${i}`, session: `session-plot-${i}`, cards: 2 })), failed: [], at: AT },
}
/** What each step answers when it found nothing. */
const EMPTY: { [A in OrganizeActionId]: OrganizeResults[A] } = {
  compact: { compacted: [], skipped: [] },
  close: { closed: [], kept: [] },
  merge: { proposals: [], read: 0 },
  stale: { agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: AT },
}

/** A press of Run. `request`: the stale pile as the preview counted it; null for a press that carries none. */
const start = (run = 'organize-press-1', kind: 'all' | 'one' = 'all', steps = STEPS, request: RequestCount | null = REQUEST): RunEvent => ({ type: 'start', run, kind, steps, ...(request ? { request } : {}) })
const began = (id: OrganizeActionId): RunEvent => ({ type: 'began', id })
const done = (id: OrganizeActionId, from = FULL): RunEvent => ({ type: 'done', id, result: from[id] })
/** One step from its call to its answer. */
const ran = (id: OrganizeActionId, from = FULL): RunEvent[] => [began(id), done(id, from)]
const STOP: RunEvent = { type: 'stop' }
const CONTINUE: RunEvent = { type: 'continue' }
const CLOSE: RunEvent = { type: 'close' }

/** The run after every event, in order. */
const walk = (events: RunEvent[], from: OrganizeRun | null = null): OrganizeRun | null => events.reduce(reduceRun, from)
/** The same, for a walk that must leave a run. */
const run = (events: RunEvent[], from: OrganizeRun | null = null): OrganizeRun => {
  const s = walk(events, from)
  if (!s) throw new Error('the walk left no run')
  return s
}
const statuses = (s: OrganizeRun) => s.steps.map((x) => x.status)
const stepOf = (s: OrganizeRun, id: OrganizeActionId) => s.steps.find((x) => x.id === id)!
const lineOf = (s: OrganizeRun, id: OrganizeActionId) => stepLine(s, stepOf(s, id))

describe('a run of all four, to the end', () => {
  it('starts with every step next, and the first one is the next call', () => {
    const s = run([start()])
    expect(s).toEqual({ run: 'organize-press-1', kind: 'all', phase: 'running', steps: STEPS.map((x) => ({ ...x, status: 'next' })), request: REQUEST, undo: {}, changes: false, allClosed: false, merges: false, saw: {} })
    expect(nextStep(s)).toBe('compact')
    expect(runBusy(s)).toBe(true)
    expect(runHead(s)).toEqual({ title: 'Organizing', note: '0 of 4 done' })
  })

  it('one call at a time, in the registry\'s order', () => {
    let s = run([start()])
    for (const [i, id] of IDS.entries()) {
      expect(nextStep(s)).toBe(id)
      s = run([began(id)], s)
      // A call is out: no other is made, and the row says it runs.
      expect(nextStep(s)).toBeNull()
      expect(lineOf(s, id)).toEqual({ mark: 'running', words: id === 'stale' ? 'sending the request' : 'running', details: [] })
      expect(runHead(s)).toEqual({ title: 'Organizing', note: `${i} of 4 done` })
      s = run([done(id)], s)
      expect(stepsEnded(s)).toBe(i + 1)
    }
    expect(s.phase).toBe('done')
  })

  it('all done: phase done, no next call, and the head says what every step did', () => {
    const s = run([start(), ...IDS.flatMap((id) => ran(id))])
    expect(s.phase).toBe('done')
    expect(statuses(s)).toEqual(['done', 'done', 'done', 'done'])
    expect(nextStep(s)).toBeNull()
    expect(runBusy(s)).toBe(false)
    expect(continueOf(s)).toBeNull()
    expect(stepsLeft(s)).toBe(0)
    expect(runHead(s)).toEqual({ title: 'Combined 9 replies into 3. Closed 12 threads. 2 merges proposed. Request sent to 3 agents about 6 cards · cannot be taken back.', note: '' })
    expect(IDS.map((id) => lineOf(s, id))).toEqual([
      { mark: 'done', words: 'Combined 9 replies into 3', details: [] },
      { mark: 'done', words: 'Closed 12 threads', details: ['Kept 1 thread open'] },
      { mark: 'done', words: '2 merges proposed', details: [] },
      { mark: 'done', words: 'Request sent to 3 agents about 6 cards · cannot be taken back', details: [] },
    ])
    // The answer of each step is kept on it.
    expect(IDS.map((id) => stepOf(s, id).result)).toEqual(IDS.map((id) => FULL[id]))
  })

  it('nothing to do: every step done with an empty answer reads "Nothing to do."', () => {
    const s = run([start(), ...IDS.flatMap((id) => ran(id, EMPTY))])
    expect(s.phase).toBe('done')
    expect(runHead(s)).toEqual({ title: 'Nothing to do.', note: '' })
    expect(IDS.map((id) => doneOf(stepOf(s, id))?.quiet)).toEqual([true, true, true, true])
    expect(continueOf(s)).toBeNull()
    expect(requestSent(s)).toBe(false)
  })

  it('a quiet step is left out of the head, the others are said', () => {
    const s = run([start(), ...ran('compact', EMPTY), ...ran('close'), ...ran('merge', EMPTY), ...ran('stale', EMPTY)])
    expect(runHead(s)).toEqual({ title: 'Closed 12 threads.', note: '' })
  })

  it('threads the close step left unread or kept open are the head, never "Nothing to do."', () => {
    const closeOnly = (close: OrganizeResults['close']) => run([start(), ...ran('compact', EMPTY), ...ran('close', { ...EMPTY, close }), ...ran('merge', EMPTY), ...ran('stale', EMPTY)])
    // The model's answer could not be read: every thread the menu counted is left, and the step says why.
    const unread = closeOnly({ closed: [], kept: [], left: 3, model: false, unreadable: 3 })
    expect(runHead(unread)).toEqual({ title: 'None closed: the model\'s answer could not be read.', note: '' })
    expect(lineOf(unread, 'close')).toEqual({ mark: 'done', words: 'None closed: the model\'s answer could not be read', details: ['3 threads left for the next run'], unfinished: true })
    // Nothing of it is done: neither the step nor the head carries the check mark.
    expect(endedWhole(unread)).toBe(false)
    // What an older server answered for the same thing: every thread left.
    const left = closeOnly({ closed: [], kept: [], left: 3, model: true })
    expect(runHead(left)).toEqual({ title: 'None closed: 3 threads left for the next run.', note: '' })
    expect(lineOf(left, 'close')).toEqual({ mark: 'done', words: 'None closed: 3 threads left for the next run', details: [], unfinished: true })
    expect(endedWhole(left)).toBe(false)
    const kept = closeOnly({ closed: [], kept: [closeItem(1), closeItem(2)], left: 0, model: true })
    expect(runHead(kept)).toEqual({ title: 'Kept 2 threads open.', note: '' })
    expect(lineOf(kept, 'close')).toEqual({ mark: 'done', words: 'Kept 2 threads open', details: [] })
    expect(endedWhole(kept)).toBe(true)
  })
})

describe('stopped', () => {
  const OTHER = ['Run the other 3', 'Run the other 2', 'Run the other step']
  for (const k of [0, 1, 2]) {
    it(`a stop while step ${k + 1} runs: stopping, then stopped when its call answers, the later steps not run`, () => {
      const before = [start(), ...IDS.slice(0, k).flatMap((id) => ran(id)), began(IDS[k]!)]
      const stopping = run([...before, STOP])
      expect(stopping.phase).toBe('stopping')
      // The call in flight is never cut: its step still runs, and nothing else is called.
      expect(stepOf(stopping, IDS[k]!).status).toBe('running')
      expect(nextStep(stopping)).toBeNull()
      expect(runBusy(stopping)).toBe(true)
      expect(runHead(stopping)).toEqual({ title: 'Organizing', note: 'Stopping after this step' })
      expect(continueOf(stopping)).toBeNull()
      // A second Stop changes nothing.
      expect(reduceRun(stopping, STOP)).toBe(stopping)

      const s = run([done(IDS[k]!)], stopping)
      expect(s.phase).toBe('stopped')
      expect(statuses(s)).toEqual(IDS.map((_, i) => (i <= k ? 'done' : 'next')))
      expect(nextStep(s)).toBeNull()
      expect(runBusy(s)).toBe(false)
      expect(runHead(s).title).toBe(`Stopped after ${k + 1} of 4.`)
      // What was done stays said.
      expect(runHead(s).note).toContain('Combined 9 replies into 3.')
      for (const id of IDS.slice(k + 1)) {
        expect(lineOf(s, id)).toEqual({ mark: 'not-run', words: id === 'stale' ? 'not sent' : 'did not run', details: [] })
      }
      expect(continueOf(s)?.words).toBe(OTHER[k])
      expect(continueOf(s)?.note).toBe(`Skips the ${k === 0 ? '1 step' : `${k + 1} steps`} already done and sends the request once.`)
      expect(stepsLeft(s)).toBe(3 - k)
      expect(requestSent(s)).toBe(false)
    })
  }

  it('a stop while the LAST step runs ends done: nothing is left to run', () => {
    const stopping = run([start(), ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale'), STOP])
    expect(stopping.phase).toBe('stopping')
    const s = run([done('stale')], stopping)
    expect(s.phase).toBe('done')
    expect(statuses(s)).toEqual(['done', 'done', 'done', 'done'])
    expect(continueOf(s)).toBeNull()
    // Its call was out when he pressed: the request went.
    expect(requestSent(s)).toBe(true)
  })

  it('a stop between calls stops at once', () => {
    const s = run([start(), ...ran('compact'), STOP])
    expect(s.phase).toBe('stopped')
    expect(statuses(s)).toEqual(['done', 'next', 'next', 'next'])
    expect(nextStep(s)).toBeNull()
    expect(continueOf(s)?.words).toBe('Run the other 3')
  })

  it('a stop before the first call: stopped with nothing done, and the continue runs all four', () => {
    const s = run([start(), STOP])
    expect(s.phase).toBe('stopped')
    expect(runHead(s)).toEqual({ title: 'Stopped after 0 of 4.', note: '' })
    expect(continueOf(s)?.words).toBe('Run the other 4')
    expect(stepsLeft(s)).toBe(4)
  })

  it('a stop after the end changes nothing', () => {
    const s = run([start(), ...IDS.flatMap((id) => ran(id))])
    expect(reduceRun(s, STOP)).toBe(s)
  })

  it('a step refused while stopping still ends the stop', () => {
    const s = run([start(), began('compact'), STOP, { type: 'refused', id: 'compact', why: 'A reply came in meanwhile.', rule: 'unseen' }])
    expect(s.phase).toBe('stopped')
    expect(statuses(s)).toEqual(['refused', 'next', 'next', 'next'])
  })
})

describe('continued', () => {
  it('from stopped: the same run id, finished steps never run again, and the walk ends done', () => {
    const stopped = run([start('organize-press-7'), ...ran('compact'), began('close'), STOP, done('close')])
    expect(stopped.phase).toBe('stopped')
    let s = run([CONTINUE], stopped)
    expect(s.run).toBe('organize-press-7')
    expect(s.phase).toBe('running')
    expect(statuses(s)).toEqual(['done', 'done', 'next', 'next'])
    expect(nextStep(s)).toBe('merge')
    // The row of the step that sends is on its way again.
    expect(lineOf(s, 'stale').words).toBe('next · not sent yet')
    // A call for a finished step is not taken.
    expect(reduceRun(s, began('compact'))).toBe(s)
    expect(reduceRun(s, began('close'))).toBe(s)
    s = run([...ran('merge')], s)
    expect(nextStep(s)).toBe('stale')
    s = run([...ran('stale')], s)
    expect(s.phase).toBe('done')
    expect(s.run).toBe('organize-press-7')
    expect(statuses(s)).toEqual(['done', 'done', 'done', 'done'])
    expect(nextStep(s)).toBeNull()
    // The answers of the first half are the ones given before the stop.
    expect(stepOf(s, 'compact').result).toBe(stopped.steps[0]!.result)
    expect(stepOf(s, 'close').result).toBe(stopped.steps[1]!.result)
  })

  it('a continue while running, stopping, or after the end changes nothing', () => {
    const running = run([start(), began('compact')])
    expect(reduceRun(running, CONTINUE)).toBe(running)
    const stopping = run([STOP], running)
    expect(reduceRun(stopping, CONTINUE)).toBe(stopping)
    const ended = run([start(), ...IDS.flatMap((id) => ran(id))])
    expect(reduceRun(ended, CONTINUE)).toBe(ended)
  })

  it('stopped again after a continue: the count of what is left goes down', () => {
    const s = run([start(), began('compact'), STOP, done('compact'), CONTINUE, began('close'), STOP, done('close')])
    expect(s.phase).toBe('stopped')
    expect(continueOf(s)?.words).toBe('Run the other 2')
    expect(runHead(s).title).toBe('Stopped after 2 of 4.')
  })
})

describe('a refused step', () => {
  const WHY = 'Not closed: a thread here holds words you have not seen.'
  const refused: RunEvent = { type: 'refused', id: 'close', why: WHY, rule: 'unseen' }

  it('is marked refused with the server\'s sentence and rule, and the run goes on to the next step', () => {
    const s = run([start(), ...ran('compact'), began('close'), refused])
    expect(stepOf(s, 'close')).toEqual({ id: 'close', name: NAMES.close, status: 'refused', why: WHY, rule: 'unseen' })
    expect(s.phase).toBe('running')
    expect(nextStep(s)).toBe('merge')
    expect(lineOf(s, 'close')).toEqual({ mark: 'refused', words: WHY, details: [] })
    // It ended: it counts as done with, and a continue would not run it again.
    expect(stepsEnded(s)).toBe(2)
    expect(stepsLeft(s)).toBe(2)
    expect(doneOf(stepOf(s, 'close'))).toBeNull()
  })

  it('the run ends done, the other steps said in the head', () => {
    const s = run([start(), ...ran('compact'), began('close'), refused, ...ran('merge'), ...ran('stale')])
    expect(s.phase).toBe('done')
    expect(statuses(s)).toEqual(['done', 'refused', 'done', 'done'])
    expect(runHead(s).title).toBe('Combined 9 replies into 3. 2 merges proposed. Request sent to 3 agents about 6 cards · cannot be taken back.')
    expect(undoable(s).closes).toEqual([])
  })

  it('a refusal for a step that is not running is not taken', () => {
    const s = run([start(), ...ran('compact')])
    expect(reduceRun(s, refused)).toBe(s)
  })

  it('refused and nothing else changed: the head says nothing was changed, not "Nothing to do."', () => {
    const s = run([start(), ...ran('compact', EMPTY), began('close'), refused, ...ran('merge', EMPTY), ...ran('stale', EMPTY)])
    expect(runHead(s)).toEqual({ title: 'Nothing was changed.', note: '' })
  })

  it('a refused step with no sentence still says it was refused', () => {
    const s = run([start(), ...ran('compact'), began('close')])
    const noWords: OrganizeRun = { ...s, steps: s.steps.map((x) => (x.id === 'close' ? { id: x.id, name: x.name, status: 'refused' as const } : x)) }
    expect(lineOf(noWords, 'close')).toEqual({ mark: 'refused', words: 'Refused by the server.', details: [] })
  })
})

describe('a failed step', () => {
  const WHY = 'This step did not finish. Nothing else was run.'
  const failed: RunEvent = { type: 'failed', id: 'close', why: WHY }

  it('ends the run there: phase failed, no next call, Retry', () => {
    const s = run([start('organize-press-9'), ...ran('compact'), began('close'), failed])
    expect(s.phase).toBe('failed')
    expect(statuses(s)).toEqual(['done', 'failed', 'next', 'next'])
    expect(stepOf(s, 'close').why).toBe(WHY)
    expect(nextStep(s)).toBeNull()
    expect(runBusy(s)).toBe(false)
    expect(lineOf(s, 'close')).toEqual({ mark: 'failed', words: WHY, details: [] })
    // The steps after it did not run, and the request did not go.
    expect(lineOf(s, 'merge')).toEqual({ mark: 'not-run', words: 'did not run', details: [] })
    expect(lineOf(s, 'stale')).toEqual({ mark: 'not-run', words: 'not sent', details: [] })
    expect(runHead(s)).toEqual({ title: 'Stopped at step 2 of 4: Close seen threads did not finish.', note: 'Combined 9 replies into 3.' })
    expect(continueOf(s)).toEqual({ words: 'Retry', note: 'Skips the 1 step already done and sends the request once.', act: 'resume' })
    expect(stepsLeft(s)).toBe(3)
  })

  it('a continue makes that step next again, with the same run id', () => {
    const was = run([start('organize-press-9'), ...ran('compact'), began('close'), failed])
    let s = run([CONTINUE], was)
    expect(s.run).toBe('organize-press-9')
    expect(s.phase).toBe('running')
    expect(stepOf(s, 'close')).toEqual({ id: 'close', name: NAMES.close, status: 'next' })
    expect(statuses(s)).toEqual(['done', 'next', 'next', 'next'])
    expect(nextStep(s)).toBe('close')
    s = run([...ran('close'), ...ran('merge'), ...ran('stale')], s)
    expect(s.phase).toBe('done')
    expect(s.run).toBe('organize-press-9')
  })

  it('the first step failed: Retry skips nothing, and still says the request goes once', () => {
    const s = run([start(), began('compact'), { type: 'failed', id: 'compact', why: WHY }])
    expect(s.phase).toBe('failed')
    expect(continueOf(s)).toEqual({ words: 'Retry', note: 'Sends the request once.', act: 'resume' })
    expect(runHead(s)).toEqual({ title: 'Stopped at step 1 of 4: Compact replies did not finish.', note: '' })
  })

  it('the step that sends failed: its retry still says the request goes once', () => {
    const s = run([start(), ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale'), { type: 'failed', id: 'stale', why: 'No answer from the server.' }])
    expect(s.phase).toBe('failed')
    expect(requestSent(s)).toBe(false)
    expect(continueOf(s)).toEqual({ words: 'Retry', note: 'Skips the 3 steps already done and sends the request once.', act: 'resume' })
    const again = run([CONTINUE], s)
    expect(again.run).toBe(s.run)
    expect(nextStep(again)).toBe('stale')
  })

  it('a failure while stopping reads failed, not stopped', () => {
    const s = run([start(), began('compact'), STOP, { type: 'failed', id: 'compact', why: WHY }])
    expect(s.phase).toBe('failed')
    expect(continueOf(s)?.words).toBe('Retry')
  })

  it('a run of one step that failed says only that step', () => {
    const s = run([start('organize-press-2', 'one', [STEPS[1]!], null), began('close'), failed])
    expect(runHead(s)).toEqual({ title: 'Close seen threads did not finish.', note: '' })
    expect(continueOf(s)).toEqual({ words: 'Retry', note: '', act: 'resume' })
  })

  it('no agent was counted at his press: the continue promises no send', () => {
    // The step that sends is still to run (a hand-made state: a run of all leaves it out, below), and nothing says a request goes.
    const s = run([start('organize-press-1', 'all', STEPS, { agents: 0, cards: 0 }), began('compact'), STOP, done('compact')])
    expect(continueOf(s)).toEqual({ words: 'Run the other 3', note: 'Skips the 1 step already done.', act: 'resume' })
    const none = run([start('organize-press-1', 'all', STEPS, null), STOP])
    expect(continueOf(none)).toEqual({ words: 'Run the other 4', note: '', act: 'resume' })
  })

  it('a failure for a step that is not running is not taken', () => {
    const s = run([start(), ...ran('compact')])
    expect(reduceRun(s, failed)).toBe(s)
  })
})

describe('no second run beside the first, and the panel closes only at the end', () => {
  it('a second start while running returns the SAME object', () => {
    const s = run([start('organize-press-1'), began('compact')])
    expect(reduceRun(s, start('organize-press-2'))).toBe(s)
    // Between calls too.
    const between = run([done('compact')], s)
    expect(between.phase).toBe('running')
    expect(reduceRun(between, start('organize-press-2'))).toBe(between)
  })

  it('a second start while stopping returns the SAME object', () => {
    const s = run([start('organize-press-1'), began('compact'), STOP])
    expect(s.phase).toBe('stopping')
    const again = reduceRun(s, start('organize-press-2'))
    expect(again).toBe(s)
    expect(again?.run).toBe('organize-press-1')
  })

  it('a close while busy returns the same object', () => {
    const running = run([start(), began('compact')])
    expect(reduceRun(running, CLOSE)).toBe(running)
    const stopping = run([STOP], running)
    expect(reduceRun(stopping, CLOSE)).toBe(stopping)
  })

  it('a close after the end returns null: done, stopped and failed alike', () => {
    expect(walk([start(), ...IDS.flatMap((id) => ran(id)), CLOSE])).toBeNull()
    expect(walk([start(), began('compact'), STOP, done('compact'), CLOSE])).toBeNull()
    expect(walk([start(), began('compact'), { type: 'failed', id: 'compact', why: 'It did not finish.' }, CLOSE])).toBeNull()
  })

  it('a start after the end is a new run, with the new id and nothing of the old result', () => {
    const ended = run([start('organize-press-1'), ...IDS.flatMap((id) => ran(id)), { type: 'undo', key: compactKey('th-compost-0'), mark: 'done' }, { type: 'show', what: 'closed', open: true }])
    const s = run([start('organize-press-2')], ended)
    expect(s.run).toBe('organize-press-2')
    expect(s.phase).toBe('running')
    expect(statuses(s)).toEqual(['next', 'next', 'next', 'next'])
    expect(s.undo).toEqual({})
    expect(s.allClosed).toBe(false)
  })

  it('a start with no steps starts nothing, and no event makes a run out of none', () => {
    expect(walk([start('organize-press-1', 'all', [])])).toBeNull()
    for (const e of [began('compact'), done('compact'), STOP, CONTINUE, CLOSE, { type: 'undo', key: 'compact:x', mark: 'busy' } as RunEvent, { type: 'show', what: 'closed', open: true } as RunEvent]) {
      expect(reduceRun(null, e)).toBeNull()
    }
  })

  it('a call is taken only for the step that is next while nothing else runs', () => {
    const s = run([start(), began('compact')])
    // Another call while one is out.
    expect(reduceRun(s, began('close'))).toBe(s)
    // An answer for a step whose call was never made.
    expect(reduceRun(s, done('close'))).toBe(s)
    // No call starts after a stop.
    const stopped = run([done('compact'), STOP], s)
    expect(reduceRun(stopped, began('close'))).toBe(stopped)
  })
})

describe('the step that sends the request', () => {
  it('reads "next · not sent yet" while the run is on its way, and the other steps "next"', () => {
    const fresh = run([start()])
    expect(lineOf(fresh, 'stale')).toEqual({ mark: 'next', words: 'next · not sent yet', details: [] })
    expect(lineOf(fresh, 'close')).toEqual({ mark: 'next', words: 'next', details: [] })
    const running = run([began('compact')], fresh)
    expect(lineOf(running, 'stale').words).toBe('next · not sent yet')
    // While stopping it still was not sent.
    const stopping = run([STOP], running)
    expect(lineOf(stopping, 'stale')).toEqual({ mark: 'next', words: 'next · not sent yet', details: [] })
    // After merge, right before its own call.
    const last = run([done('compact'), ...ran('close'), ...ran('merge')], running)
    expect(nextStep(last)).toBe('stale')
    expect(lineOf(last, 'stale').words).toBe('next · not sent yet')
  })

  it('names the request on its row until it is done', () => {
    const NAMED = 'Refresh stale cards · the request to about 3 agents for 7 stale cards'
    const fresh = run([start()])
    expect(stepName(fresh, stepOf(fresh, 'stale'))).toBe(NAMED)
    const sending = run([...ran('compact'), ...ran('close'), ...ran('merge'), began('stale')], fresh)
    expect(stepName(sending, stepOf(sending, 'stale'))).toBe(NAMED)
    // Stopped before it: the row still says what did not go.
    const stopped = run([began('compact'), STOP, done('compact')], fresh)
    expect(stepName(stopped, stepOf(stopped, 'stale'))).toBe(NAMED)
    const sent = run([done('stale')], sending)
    expect(stepName(sent, stepOf(sent, 'stale'))).toBe('Refresh stale cards')
    // The other steps are only ever their names.
    expect(IDS.slice(0, 3).map((id) => stepName(fresh, stepOf(fresh, id)))).toEqual([NAMES.compact, NAMES.close, NAMES.merge])
  })

  it('with no request counted, or no agent to ask, the row is only its name', () => {
    const none = run([start('organize-press-1', 'all', STEPS, null)])
    expect(none.request).toBeUndefined()
    expect(stepName(none, stepOf(none, 'stale'))).toBe('Refresh stale cards')
    const noAgent: OrganizeRun = { ...run([start()]), request: { agents: 0, cards: 4 } }
    expect(stepName(noAgent, stepOf(noAgent, 'stale'))).toBe('Refresh stale cards')
  })

  it('a request whose count was not finished at his press: the row names it with no number, and a continue says it may go', () => {
    const UNCOUNTED: RequestCount = { agents: 0, cards: 0, uncounted: true }
    const fresh = run([start('organize-press-1', 'all', STEPS, UNCOUNTED)])
    expect(stepName(fresh, stepOf(fresh, 'stale'))).toBe('Refresh stale cards · the request to agents')
    expect(stepName(fresh, stepOf(fresh, 'stale'))).not.toMatch(/\d/)
    const stopped = run([began('compact'), STOP, done('compact')], fresh)
    expect(continueOf(stopped)).toEqual({ words: 'Run the other 3', note: 'Skips the 1 step already done and sends the request once.', act: 'resume' })
    // Counted, and nobody to ask: the row is only its name and no send is promised.
    const none = run([start('organize-press-1', 'all', STEPS, { agents: 0, cards: 0 }), began('compact'), STOP, done('compact')])
    expect(stepName(none, stepOf(none, 'stale'))).toBe('Refresh stale cards')
    expect(continueOf(none)!.note).toBe('Skips the 1 step already done.')
  })

  it('refused by a rule: it ended, the run is done, and no request went', () => {
    const s = run([start(), began('compact'), STOP, done('compact'), CONTINUE, ...ran('close'), ...ran('merge'), began('stale'), { type: 'refused', id: 'stale', why: 'No agent takes these cards now.', rule: 'no_agent' }])
    expect(s.phase).toBe('done')
    expect(continueOf(s)).toBeNull()
    expect(requestSent(s)).toBe(false)
  })

  it('requestSent: only by the rows of THIS run (handed over, or asked with delivery not confirmed), never by "already" alone', () => {
    const before = run([start(), ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale')])
    const answered = (result: OrganizeResults['stale']) => run([{ type: 'done', id: 'stale', result }], before)
    expect(requestSent(before)).toBe(false)
    expect(requestSent(run([done('stale')], before))).toBe(true)
    expect(requestSent(run([done('stale', EMPTY)], before))).toBe(false)
    // Every card was asked within the hour by another run: this run sent nothing.
    const askedBefore: OrganizeResults['stale'] = { agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: AT, already: true, askedBefore: 7, askedBy: [{ node: 'task-garden-lead', title: 'Garden lead', cards: 7 }] }
    expect(requestSent(answered(askedBefore))).toBe(false)
    expect(lineOf(answered(askedBefore), 'stale').words).toBe('Already asked within the hour: nothing sent')
    // This run id again after a restart: its own rows count, confirmed or not.
    expect(requestSent(answered({ ...FULL.stale, already: true }))).toBe(true)
    const unsure: OrganizeResults['stale'] = { agents: 1, cards: 2, unreached: [], sent: [], unsure: [{ task: 'task-plot-9', title: 'Plot 9', session: 'session-plot-9', cards: 2 }], failed: [], at: AT, already: true }
    expect(requestSent(answered(unsure))).toBe(true)
    // A delivery not confirmed is not a run that ended whole: no check mark on its head.
    expect(endedWhole(answered(unsure))).toBe(false)
    expect(endedWhole(run([done('stale')], before))).toBe(true)
  })
})

describe('the merge proposals', () => {
  it('a run of the merge step alone opens its proposals at once', () => {
    const s = run([start('organize-press-3', 'one', [STEPS[2]!], null), ...ran('merge')])
    expect(s.phase).toBe('done')
    expect(s.merges).toBe(true)
    expect(proposalsOf(s)).toBe(2)
    expect(runHead(s)).toEqual({ title: '2 merges proposed.', note: '' })
  })

  it('a run of the merge step alone with no proposal opens nothing', () => {
    const s = run([start('organize-press-3', 'one', [STEPS[2]!], null), ...ran('merge', EMPTY)])
    expect(s.merges).toBe(false)
    expect(proposalsOf(s)).toBe(0)
    expect(runHead(s)).toEqual({ title: 'Nothing to do.', note: '' })
  })

  it('in a run of all they stay closed until he opens them', () => {
    const s = run([start(), ...IDS.flatMap((id) => ran(id))])
    expect(s.merges).toBe(false)
    expect(proposalsOf(s)).toBe(2)
    const open = run([{ type: 'show', what: 'merges', open: true }], s)
    expect(open.merges).toBe(true)
    expect(run([{ type: 'show', what: 'merges', open: false }], open).merges).toBe(false)
  })

  it('proposalsOf reads only a merge step that answered', () => {
    expect(proposalsOf(run([start(), ...ran('compact'), ...ran('close'), began('merge')]))).toBe(0)
    expect(proposalsOf(run([start(), ...ran('compact'), ...ran('close'), began('merge'), { type: 'refused', id: 'merge', why: 'A thread waits on your decision.', rule: 'decision' }]))).toBe(0)
  })

  it('a run of one step names it in the head while it runs', () => {
    const s = run([start('organize-press-3', 'one', [STEPS[2]!], null), began('merge')])
    expect(runHead(s)).toEqual({ title: 'Organizing', note: 'Merge one subject' })
  })
})

describe('the marks of the result', () => {
  const ENDED = run([start(), ...IDS.flatMap((id) => ran(id))])
  const THREADS = { compacts: ['th-compost-0', 'th-compost-1', 'th-compost-2'], closes: Array.from({ length: 12 }, (_, i) => `th-seeds-${i}`) }

  it('undoable lists every compact, every close and what was kept open', () => {
    const u = undoable(ENDED)
    expect(u.compacts).toEqual([
      { thread: 'th-compost-0', title: 'Compost bin 0', parts: 4 },
      { thread: 'th-compost-1', title: 'Compost bin 1', parts: 3 },
      { thread: 'th-compost-2', title: 'Compost bin 2', parts: 2 },
    ])
    expect(u.closes.map((c) => c.thread)).toEqual(THREADS.closes)
    expect(u.kept).toEqual([closeItem(100)])
  })

  it('undoable is empty while the steps have no answer, when they were refused, and when compact is switched off', () => {
    expect(undoable(run([start(), began('compact')]))).toEqual({ compacts: [], closes: [], kept: [] })
    const off = run([start(), began('compact'), { type: 'done', id: 'compact', result: { off: 'threads_compact' } }, began('close'), { type: 'refused', id: 'close', why: 'Refused.', rule: 'unseen' }])
    expect(undoable(off)).toEqual({ compacts: [], closes: [], kept: [] })
  })

  it('an undo event sets the mark of one change by its key, and null takes it off', () => {
    expect(compactKey('th-compost-0')).toBe('compact:th-compost-0')
    expect(closeKey('th-seeds-0')).toBe('close:th-seeds-0')
    const busy = run([{ type: 'undo', key: compactKey('th-compost-0'), mark: 'busy' }], ENDED)
    expect(busy.undo).toEqual({ 'compact:th-compost-0': 'busy' })
    // The run as it stood is not written into.
    expect(ENDED.undo).toEqual({})
    const marked = run([{ type: 'undo', key: compactKey('th-compost-0'), mark: 'done' }, { type: 'undo', key: closeKey('th-seeds-4'), mark: { failed: 'Not saved. Try again.' } }], busy)
    expect(marked.undo).toEqual({ 'compact:th-compost-0': 'done', 'close:th-seeds-4': { failed: 'Not saved. Try again.' } })
    expect(run([{ type: 'undo', key: closeKey('th-seeds-4'), mark: null }], marked).undo).toEqual({ 'compact:th-compost-0': 'done' })
    // The marks change nothing else of the run.
    expect({ ...marked, undo: {} }).toEqual(ENDED)
  })

  it('undoLeft leaves out what is done or on its way, and keeps what failed', () => {
    expect(undoLeft(ENDED)).toEqual(THREADS)
    const s = run([
      { type: 'undo', key: compactKey('th-compost-0'), mark: 'done' },
      { type: 'undo', key: compactKey('th-compost-1'), mark: 'busy' },
      { type: 'undo', key: compactKey('th-compost-2'), mark: { failed: 'Not undone. Try again.' } },
      { type: 'undo', key: closeKey('th-seeds-0'), mark: 'done' },
      { type: 'undo', key: closeKey('th-seeds-1'), mark: 'busy' },
      { type: 'undo', key: closeKey('th-seeds-2'), mark: { failed: 'Not saved. Try again.' } },
    ], ENDED)
    expect(undoLeft(s)).toEqual({ compacts: ['th-compost-2'], closes: THREADS.closes.slice(2) })
    // A mark under a compact key never hides the close of a thread with the same id, and the reverse.
    const crossed = run([{ type: 'undo', key: closeKey('th-compost-0'), mark: 'done' }], ENDED)
    expect(undoLeft(crossed)).toEqual(THREADS)
  })

  it('every change taken back: nothing is left', () => {
    const all = [...THREADS.compacts.map(compactKey), ...THREADS.closes.map(closeKey)].map((key): RunEvent => ({ type: 'undo', key, mark: 'done' }))
    expect(undoLeft(run(all, ENDED))).toEqual({ compacts: [], closes: [] })
  })

  /**
   * What the panel says is what stands NOW (thread-organize-undo.ts doneNow), from one reader: the
   * head, each step's row and both check marks. 2026-12-23: after "Undo all" the head still said
   * "Combined 2 replies into 1." under its check mark.
   */
  describe('the head, the rows and the check marks say what stands now', () => {
    const undone = (keys: string[], from = ENDED): OrganizeRun => run(keys.map((key): RunEvent => ({ type: 'undo', key, mark: 'done' })), from)
    const nowLine = (s: OrganizeRun, id: OrganizeActionId, live?: LiveThread[]) => stepLine(s, stepOf(s, id), doneNow(s, live))

    it('nothing taken back: the step\'s own words, as before', () => {
      const now = doneNow(ENDED)
      expect(runHead(ENDED, now)).toEqual(runHead(ENDED))
      expect(IDS.map((id) => stepLine(ENDED, stepOf(ENDED, id), now))).toEqual(IDS.map((id) => lineOf(ENDED, id)))
      expect(endedWhole(ENDED, now)).toBe(true)
      // A mark on its way, a failed or a refused one took nothing back.
      const tried = run([{ type: 'undo', key: compactKey('th-compost-0'), mark: 'busy' }, { type: 'undo', key: compactKey('th-compost-1'), mark: { failed: 'Not undone. Try again.' } }, { type: 'undo', key: closeKey('th-seeds-0'), mark: { refused: 'No longer closed by Organize.' } }], ENDED)
      expect(runHead(tried, doneNow(tried))).toEqual(runHead(ENDED))
    })

    it('part taken back: what still stands, and how much went back; the check marks stay', () => {
      const s = undone([compactKey('th-compost-0'), closeKey('th-seeds-0'), closeKey('th-seeds-1')])
      expect(nowLine(s, 'compact')).toEqual({ mark: 'done', words: 'Combined 5 replies into 2 · 1 undone', details: [] })
      expect(nowLine(s, 'close')).toEqual({ mark: 'done', words: 'Closed 10 threads · 2 reopened', details: ['Kept 1 thread open'] })
      expect(runHead(s, doneNow(s)).title).toBe('Combined 5 replies into 2 · 1 undone. Closed 10 threads · 2 reopened. 2 merges proposed. Request sent to 3 agents about 6 cards · cannot be taken back.')
      expect(endedWhole(s, doneNow(s))).toBe(true)
    })

    it('all of a step taken back: it says undone and carries no check mark', () => {
      const s = undone([...THREADS.compacts.map(compactKey), ...THREADS.closes.map(closeKey)])
      expect(nowLine(s, 'compact')).toEqual({ mark: 'undone', words: 'Undone: 9 replies are separate again', details: [] })
      expect(nowLine(s, 'close')).toEqual({ mark: 'undone', words: 'Undone: 12 threads are open again', details: ['Kept 1 thread open'] })
      // What cannot be taken back still stands, so the run is still marked done.
      expect(nowLine(s, 'stale').mark).toBe('done')
      expect(runHead(s, doneNow(s)).title).toBe('Undone: 9 replies are separate again. Undone: 12 threads are open again. 2 merges proposed. Request sent to 3 agents about 6 cards · cannot be taken back.')
      expect(endedWhole(s, doneNow(s))).toBe(true)
    })

    it('a run of one action, undone whole: the head says it was undone, with no check mark', () => {
      const one = run([start('organize-press-2', 'one', [STEPS[0]!], null), began('compact'), { type: 'done', id: 'compact', result: { compacted: [{ thread: 'th-compost-0', title: 'Compost bin 0', parts: 2, model: true }], skipped: [] } }])
      expect(runHead(one, doneNow(one))).toEqual({ title: 'Combined 2 replies into 1.', note: '' })
      expect(endedWhole(one, doneNow(one))).toBe(true)
      const back = undone([compactKey('th-compost-0')], one)
      expect(runHead(back, doneNow(back))).toEqual({ title: 'Undone: 2 replies are separate again.', note: '' })
      expect(stepLine(back, back.steps[0]!, doneNow(back)).mark).toBe('undone')
      expect(endedWhole(back, doneNow(back))).toBe(false)
    })

    it('a thread he reopened on its card is open again too, read from the live list', () => {
      const seen = run([{ type: 'saw', closed: { 'th-seeds-0': AT } }], ENDED)
      const live: LiveThread[] = [{ id: 'th-seeds-0' }]
      expect(nowLine(seen, 'close', live).words).toBe('Closed 11 threads · 1 reopened')
      // The list has not shown the close yet: an open thread there says nothing.
      expect(nowLine(ENDED, 'close', live).words).toBe('Closed 12 threads')
    })

    it('the merges it proposed: proposed, applied and split back each have their words', () => {
      const [a, b] = ['th-heater-0a>th-heater-0b', 'th-heater-1a>th-heater-1b']
      const row = (key: string, status: ListedPair['status']): ListedPair => { const [from, into] = key.split('>') as [string, string]; return { status, pair: { from, into } } }
      const words = (rows: ListedPair[] | null, split: string[] = []) => stepLine(ENDED, stepOf(ENDED, 'merge'), doneNow(ENDED, null, { rows, split }))
      // Not read yet, or both still listed: what the step answered.
      expect(words(null).words).toBe('2 merges proposed')
      expect(words([row(a, 'proposed'), row(b, 'proposed')])).toEqual({ mark: 'done', words: '2 merges proposed', details: [] })
      expect(words([row(a, 'merged'), row(b, 'proposed')]).words).toBe('2 merges proposed · 1 applied')
      expect(words([row(a, 'merged'), row(b, 'merged')]).words).toBe('2 merges applied')
      // Split back, proposed anew or not: said as split back, not as proposed.
      expect(words([row(a, 'proposed'), row(b, 'merged')], [a]).words).toBe('2 merges proposed · 1 applied · 1 split back')
      expect(words([row(b, 'proposed')], [a]).words).toBe('2 merges proposed · 1 split back')
      expect(words([row(a, 'proposed')], [a, b])).toEqual({ mark: 'undone', words: '2 merges split back', details: [] })
      // Applied again after a split back: applied.
      expect(words([row(a, 'merged'), row(b, 'merged')], [a]).words).toBe('2 merges applied')
      // A pair of another run is not this run's.
      expect(words([row('th-x>th-y', 'merged')], ['th-x>th-y']).words).toBe('2 merges proposed')
      // A run of the merge step alone: the head says it.
      const one = run([start('organize-press-3', 'one', [STEPS[2]!], null), began('merge'), { type: 'done', id: 'merge', result: { proposals: [proposal(0)], read: 5 } }])
      expect(runHead(one, doneNow(one, null, { rows: [], split: [a] })).title).toBe('1 merge split back.')
      expect(runHead(one, doneNow(one, null, { rows: [row(a, 'merged')], split: [] })).title).toBe('1 merge applied.')
    })

    it('the panel reads the head, every row and both check marks through that one reader', () => {
      const panel = readFileSync(join(process.cwd(), 'web/src/components/org/ThreadOrganizeRun.tsx'), 'utf8')
      expect(panel).toMatch(/const done = doneNow\(run, handle\.threads, \{ rows: m\.loaded \? m\.rows : null, split: m\.split \}\);/)
      // A new reader of a step's result in the panel takes it too: none is called without it.
      const calls = [...panel.matchAll(/\b(runHead|stepLine|endedWhole)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`)
      expect(calls).toEqual(['stepLine(run, step, done)', 'runHead(run, done)', 'endedWhole(run, done)'])
      expect(panel).not.toMatch(/\bdoneOf\(|\bstepDone\(/)
    })
  })

  it('show: the list of changes starts closed and is its own switch', () => {
    expect(ENDED.changes).toBe(false)
    const open = run([{ type: 'show', what: 'changes', open: true }], ENDED)
    expect([open.changes, open.allClosed, open.merges]).toEqual([true, false, false])
    expect(reduceRun(open, { type: 'show', what: 'changes', open: true })).toBe(open)
    expect(run([{ type: 'show', what: 'changes', open: false }], open).changes).toBe(false)
    // It is the run's: a continue keeps it, a new run starts closed.
    expect(run([start('organize-press-2')], open).changes).toBe(false)
  })

  it('show: the closed list whole and the proposals, each its own switch, the same object when nothing changes', () => {
    const whole = run([{ type: 'show', what: 'closed', open: true }], ENDED)
    expect([whole.allClosed, whole.merges]).toEqual([true, false])
    expect(reduceRun(whole, { type: 'show', what: 'closed', open: true })).toBe(whole)
    const both = run([{ type: 'show', what: 'merges', open: true }], whole)
    expect([both.allClosed, both.merges]).toEqual([true, true])
    expect(reduceRun(both, { type: 'show', what: 'merges', open: true })).toBe(both)
    const fewer = run([{ type: 'show', what: 'closed', open: false }], both)
    expect([fewer.allClosed, fewer.merges]).toEqual([false, true])
    expect(reduceRun(ENDED, { type: 'show', what: 'closed', open: false })).toBe(ENDED)
    expect(reduceRun(ENDED, { type: 'show', what: 'merges', open: false })).toBe(ENDED)
  })

  it('the marks last through a continue: they belong to the result', () => {
    const stopped = run([start(), began('compact'), STOP, done('compact'), { type: 'undo', key: compactKey('th-compost-0'), mark: 'done' }])
    const s = run([CONTINUE], stopped)
    expect(s.undo).toEqual({ 'compact:th-compost-0': 'done' })
  })
})

describe('a step that gave no answer is never run again blind', () => {
  const NO_ANSWER = 'No answer from the server.'
  const lost = (id: OrganizeActionId): RunEvent => ({ type: 'failed', id, why: NO_ANSWER, unsure: true })
  const at = (id: OrganizeActionId) => run([start(), ...IDS.slice(0, IDS.indexOf(id)).flatMap((x) => ran(x)), began(id), lost(id)])

  for (const id of ['compact', 'close', 'merge'] as const) {
    it(`${id}: the key is "Refresh", which only reads; the head says it gave no answer`, () => {
      const s = at(id)
      expect(s.phase).toBe('failed')
      expect(stepOf(s, id)).toMatchObject({ status: 'failed', unsure: true, why: NO_ANSWER })
      expect(continueOf(s)).toEqual({ words: 'Refresh', note: REFRESH_NOTE, act: 'refresh' })
      expect(runHead(s).title).toContain('gave no answer')
      // A read is out: the key says so and cannot be pressed again.
      const reading = run([{ type: 'checking', id }], s)
      expect(continueOf(reading)).toEqual({ words: 'Reading…', note: REFRESH_NOTE, act: 'refresh', busy: true })
      expect(reduceRun(reading, { type: 'checking', id })).toBe(reading)
    })
  }

  it('nothing is left for it: it ended, its changes unlisted, and the steps after it wait for his continue', () => {
    const s = run([{ type: 'checking', id: 'close' }, { type: 'checked', id: 'close', left: null }], at('close'))
    expect(stepOf(s, 'close')).toEqual({ id: 'close', name: NAMES.close, status: 'done', note: UNLISTED_WORDS, unlisted: true })
    expect(s.phase).toBe('stopped')
    expect(nextStep(s)).toBeNull()
    expect(lineOf(s, 'close')).toEqual({ mark: 'not-run', words: UNLISTED_WORDS, details: [] })
    // Nothing of it can be listed for Undo: no answer was ever read.
    expect(undoable(s).closes).toEqual([])
    expect(continueOf(s)).toEqual({ words: 'Run the other 2', note: 'Skips the 2 steps already done and sends the request once.', act: 'resume' })
    const ended = run([CONTINUE, ...ran('merge'), ...ran('stale')], s)
    expect(ended.phase).toBe('done')
    expect(runHead(ended).note).toBe(UNLISTED_HEAD_WORDS)
  })

  it('the last step of a run, with nothing left: the run is done, and the head does not read as whole', () => {
    const s = run([start('organize-press-4', 'one', [STEPS[1]!], null), began('close'), lost('close'), { type: 'checked', id: 'close', left: null }])
    expect(s.phase).toBe('done')
    expect(continueOf(s)).toBeNull()
    expect(runHead(s)).toEqual({ title: 'Finished.', note: UNLISTED_HEAD_WORDS })
  })

  it('work is left for it: it says what, and he may run it again knowing that', () => {
    const s = run([{ type: 'checked', id: 'close', left: '4 threads' }], at('close'))
    expect(s.phase).toBe('failed')
    expect(stepOf(s, 'close')).toEqual({ id: 'close', name: NAMES.close, status: 'failed', why: stillToDoWords('4 threads'), again: true })
    expect(stillToDoWords('4 threads')).toBe('Still to do: 4 threads. What this step already changed may not be listed here.')
    expect(continueOf(s)).toEqual({ words: 'Run it again', note: 'Skips the 1 step already done and sends the request once.', act: 'resume' })
    expect(nextStep(run([CONTINUE], s))).toBe('close')
  })

  it('the read got no answer either: Refresh stays, and nothing is claimed', () => {
    const s = run([{ type: 'checking', id: 'merge' }, { type: 'checked', id: 'merge' }], at('merge'))
    expect(stepOf(s, 'merge')).toEqual({ id: 'merge', name: NAMES.merge, status: 'failed', unsure: true, why: STILL_NO_ANSWER_WORDS })
    expect(continueOf(s)?.act).toBe('refresh')
    expect(continueOf(s)?.busy).toBeUndefined()
  })

  it('the read was answered with the step\'s count not finished: never "nothing is left", Refresh stays', () => {
    const s = run([{ type: 'checking', id: 'close' }, { type: 'checked', id: 'close', uncounted: true }], at('close'))
    expect(stepOf(s, 'close')).toEqual({ id: 'close', name: NAMES.close, status: 'failed', unsure: true, why: STILL_UNCOUNTED_WORDS })
    expect(STILL_UNCOUNTED_WORDS).toBe('Could not count in time: the server could not finish reading what is left for this step. Refresh reads it again; nothing is run.')
    expect(s.phase).toBe('failed')
    expect(stepOf(s, 'close').unlisted).toBeUndefined()
    expect(continueOf(s)).toEqual({ words: 'Refresh', note: REFRESH_NOTE, act: 'refresh' })
    // The next Refresh that counts it ends it as before.
    expect(run([{ type: 'checked', id: 'close', left: null }], s).phase).toBe('stopped')
  })

  it('a merge read with its answer lost and nothing left opens the merges: the list is the node\'s', () => {
    const s = run([{ type: 'checked', id: 'merge', left: null }], at('merge'))
    expect(s.merges).toBe(true)
    expect(readsMerges(s)).toBe(true)
  })

  it('the step that sends is retried as it is: its request id is sent once', () => {
    const s = at('stale')
    expect(continueOf(s)).toEqual({ words: 'Retry', note: 'Skips the 3 steps already done and sends the request once.', act: 'resume' })
    // A check is not for it.
    expect(run([CONTINUE], s).run).toBe(s.run)
  })

  it('a check is taken only for a step that failed with no answer', () => {
    const definite = run([start(), ...ran('compact'), began('close'), { type: 'failed', id: 'close', why: 'The read broke.' }])
    expect(continueOf(definite)?.words).toBe('Retry')
    expect(reduceRun(definite, { type: 'checking', id: 'close' })).toBe(definite)
    expect(reduceRun(definite, { type: 'checked', id: 'close', left: null })).toBe(definite)
    const running = run([start(), began('compact')])
    expect(reduceRun(running, { type: 'checked', id: 'compact', left: null })).toBe(running)
  })
})

describe('with no agent to ask, the step that sends is left out of the run', () => {
  const LEFT_OUT = STEPS.map((x) => (x.id === 'stale' ? { ...x, skip: NO_AGENT_WORDS } : x))
  const NONE = { agents: 0, cards: 0 }

  it('it is ended from the start with its words, and no call is ever made for it', () => {
    let s = run([start('organize-press-1', 'all', LEFT_OUT, NONE)])
    expect(stepOf(s, 'stale')).toEqual({ id: 'stale', name: NAMES.stale, status: 'done', note: NO_AGENT_WORDS })
    expect(lineOf(s, 'stale')).toEqual({ mark: 'not-run', words: NO_AGENT_WORDS, details: [] })
    expect(stepName(s, stepOf(s, 'stale'))).toBe(NAMES.stale)
    expect(reduceRun(s, began('stale'))).toBe(s)
    // It is not one of the steps the run counts: nothing is done yet, of the three that run.
    expect(stepsEnded(s)).toBe(0)
    expect(runHead(s)).toEqual({ title: 'Organizing', note: '0 of 3 done' })
    expect(runHead(run([...ran('compact')], s))).toEqual({ title: 'Organizing', note: '1 of 3 done' })
    s = run([...ran('compact'), ...ran('close'), ...ran('merge')], s)
    expect(s.phase).toBe('done')
    expect(nextStep(s)).toBeNull()
    expect(requestSent(s)).toBe(false)
    expect(runHead(s).title).toBe('Combined 9 replies into 3. Closed 12 threads. 2 merges proposed.')
  })

  it('stopped: the continue says it sends no request, and counts only the steps that ran as done', () => {
    const s = run([start('organize-press-1', 'all', LEFT_OUT, NONE), began('compact'), STOP, done('compact')])
    expect(continueOf(s)).toEqual({ words: 'Run the other 2', note: 'Skips the 1 step already done and sends no request.', act: 'resume' })
    expect(runHead(s).title).toBe('Stopped after 1 of 3.')
    const first = run([start('organize-press-1', 'all', LEFT_OUT, NONE), STOP])
    expect(continueOf(first)).toEqual({ words: 'Run the other 3', note: 'Sends no request.', act: 'resume' })
  })

  it('every step left out: the run is done at once', () => {
    const s = run([start('organize-press-1', 'one', [{ ...STEPS[3]!, skip: NO_AGENT_WORDS }], NONE)])
    expect(s.phase).toBe('done')
    expect(runBusy(s)).toBe(false)
  })
})

describe('the send again for the agents it was not delivered to', () => {
  const failed = [{ task: 'task-seeds', title: 'Seed trays', error: 'the agent did not take it' }]
  const PART: OrganizeResults['stale'] = { agents: 3, cards: 7, unreached: [], sent: FULL.stale.sent.slice(0, 2), failed, at: AT }
  const WHOLE: OrganizeResults['stale'] = { ...PART, sent: [...PART.sent, { task: 'task-seeds', title: 'Seed trays', session: 'session-seeds', cards: 3 }], failed: [] }
  const sent = run([start(), ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale'), { type: 'done', id: 'stale', result: PART }])

  it('the row names them, for its Retry', () => {
    expect(lineOf(sent, 'stale')).toEqual({ mark: 'done', words: 'Request sent to 2 agents about 4 cards · cannot be taken back', details: [], undelivered: 'Not delivered to: Seed trays' })
    // The other rows never carry one.
    expect(lineOf(sent, 'close').undelivered).toBeUndefined()
  })

  it('the run did not end whole while an agent is left to retry, and does once the retry delivered', () => {
    expect(sent.phase).toBe('done')
    expect(endedWhole(sent)).toBe(false)
    expect(endedWhole(run([{ type: 'resend' }, began('stale'), { type: 'done', id: 'stale', result: WHOLE }], sent))).toBe(true)
    // Still going, or with nothing run: no check either.
    expect(endedWhole(run([start(), began('compact')]))).toBe(false)
    expect(endedWhole(run([{ type: 'review' }]))).toBe(false)
  })

  it('resend: the step is next again under the same run id, what went before kept; its answer is the whole', () => {
    let s = run([{ type: 'resend' }], sent)
    expect(s.run).toBe(sent.run)
    expect(s.phase).toBe('running')
    expect(stepOf(s, 'stale')).toEqual({ id: 'stale', name: NAMES.stale, status: 'next', before: PART })
    expect(nextStep(s)).toBe('stale')
    // Part of it went: nothing takes that back while the rest is tried, and the row does not read as a request still to go.
    expect(requestSent(s)).toBe(true)
    expect(stepName(s, stepOf(s, 'stale'))).toBe(NAMES.stale)
    s = run([began('stale'), { type: 'done', id: 'stale', result: WHOLE }], s)
    expect(s.phase).toBe('done')
    expect(stepOf(s, 'stale')).toEqual({ id: 'stale', name: NAMES.stale, status: 'done', result: WHOLE })
    expect(lineOf(s, 'stale')).toEqual({ mark: 'done', words: 'Request sent to 3 agents about 7 cards · cannot be taken back', details: [] })
  })

  it('a resend that fails keeps what went before, through its Retry', () => {
    const s = run([{ type: 'resend' }, began('stale'), { type: 'failed', id: 'stale', why: 'No answer from the server.', unsure: true }], sent)
    expect(s.phase).toBe('failed')
    expect(stepOf(s, 'stale').before).toBe(PART)
    expect(requestSent(s)).toBe(true)
    expect(continueOf(s)?.words).toBe('Retry')
    const again = run([CONTINUE], s)
    expect(stepOf(again, 'stale')).toEqual({ id: 'stale', name: NAMES.stale, status: 'next', before: PART })
  })

  it('a resend is taken only when the send failed for someone, and never beside a run', () => {
    const whole = run([start(), ...IDS.flatMap((id) => ran(id))])
    expect(reduceRun(whole, { type: 'resend' })).toBe(whole)
    const notYet = run([start(), ...ran('compact')])
    expect(reduceRun(notYet, { type: 'resend' })).toBe(notYet)
    expect(reduceRun(null, { type: 'resend' })).toBeNull()
  })
})

describe('the merges opened with no run', () => {
  it('review makes a panel of the merges alone: no steps, nothing running, closed by his close', () => {
    const s = run([{ type: 'review' }])
    expect(s).toEqual({ run: '', kind: 'review', phase: 'done', steps: [], undo: {}, changes: false, allClosed: false, merges: true, saw: {} })
    expect(runBusy(s)).toBe(false)
    expect(nextStep(s)).toBeNull()
    expect(continueOf(s)).toBeNull()
    expect(runHead(s)).toEqual({ title: 'Merges', note: '' })
    expect(readsMerges(s)).toBe(true)
    expect(reduceRun(s, CLOSE)).toBeNull()
  })

  it('over a result still there it opens that result\'s merges and keeps the result', () => {
    const ended = run([start(), ...IDS.flatMap((id) => ran(id))])
    const s = run([{ type: 'review' }], ended)
    expect(s.merges).toBe(true)
    expect(s.steps).toBe(ended.steps)
    expect(reduceRun(s, { type: 'review' })).toBe(s)
    // A result with no merge step holds them too once he opened them.
    const compactOnly = run([start('organize-press-5', 'one', [STEPS[0]!], null), ...ran('compact')])
    expect(readsMerges(compactOnly)).toBe(false)
    expect(readsMerges(run([{ type: 'review' }], compactOnly))).toBe(true)
  })

  it('while a run is on its way it changes nothing; a new run replaces a panel of merges', () => {
    const running = run([start(), began('compact')])
    expect(reduceRun(running, { type: 'review' })).toBe(running)
    const s = run([{ type: 'review' }, start('organize-press-6')])
    expect([s.kind, s.phase, s.merges]).toEqual(['all', 'running', false])
  })
})

describe('a close is taken back only while it is still Organize\'s', () => {
  const ENDED = run([start(), ...IDS.flatMap((id) => ran(id))])
  const T = 'th-seeds-0'
  const CLOSED_AT = '2026-12-14T09:01:00.000Z'
  const byOrganize = (id = T, at = CLOSED_AT): LiveThread => ({ id, closed: { settled: 'organize', by: 'agent', at } })
  const open = (id = T): LiveThread => ({ id })
  /** The run once the node's list showed Organize's close of the thread. */
  const SEEN = run([{ type: 'saw', closed: { [T]: CLOSED_AT } }], ENDED)

  const rows: Array<[string, OrganizeRun, LiveThread[] | null | undefined, string]> = [
    ['the list shows Organize\'s close', SEEN, [byOrganize()], 'organize'],
    ['the list has not caught up: the thread still reads open, never seen closed', ENDED, [open()], 'organize'],
    ['the list is not read yet', ENDED, null, 'organize'],
    ['the thread is not in the list he holds', SEEN, [open('th-other')], 'organize'],
    ['seen closed by Organize, open now: reopened since', SEEN, [open()], 'reopened'],
    ['he closed it himself since', SEEN, [{ id: T, closed: { by: 'human', at: '2026-12-14T09:30:00.000Z' } }], 'yours'],
    ['he closed it himself before the list ever showed Organize\'s close', ENDED, [{ id: T, closed: { by: 'human', at: '2026-12-14T09:30:00.000Z' } }], 'yours'],
    ['its node closed it since', SEEN, [{ id: T, closed: { by: 'task:task-garden', at: '2026-12-14T09:30:00.000Z' } }], 'other'],
    ['Walnut closed it since (a day passed)', SEEN, [{ id: T, closed: { by: 'agent', settled: 'day', at: '2026-12-14T09:30:00.000Z' } }], 'other'],
    ['another Organize close since, not this run\'s', SEEN, [byOrganize(T, '2026-12-14T10:00:00.000Z')], 'other'],
  ]
  for (const [name, s, live, now] of rows) it(name, () => { expect(closeNowOf(s, T, live)).toBe(now) })

  // Who closed it is the shared rule's answer (src/core/org/thread-closed-by.ts), never a copy on the page.
  const LATER = '2026-12-14T09:30:00.000Z'
  const INTO = { id: 'th-seeds-9', title: 'Seed tray 9', at: LATER, by: 'human' }
  const shared: Array<[string, LiveThread, string]> = [
    ['merged into another thread by him: gone, never "You closed it since"', { id: T, closed: { by: 'human', at: LATER }, mergedInto: INTO }, 'merged'],
    ['merged while Organize\'s close still stands on it', { ...byOrganize(), mergedInto: INTO }, 'merged'],
    ['moved to another node by him', { id: T, closed: { by: 'human', at: LATER }, movedTo: { task: 'task-plot-2' } }, 'moved'],
    ['closed for him by a reaction of his elsewhere (a split): not his own close', { id: T, closed: { by: 'human', reacted: true, at: LATER } }, 'other'],
    ['a node\'s close that rests on his word', { id: T, closed: { by: 'task:task-garden', onHisWord: true, at: LATER } }, 'yours'],
  ]
  for (const [name, t, now] of shared) it(`by the shared rule: ${name}`, () => { expect(closeNowOf(SEEN, T, [t])).toBe(now) })

  it('every answer of the shared rule has a word on the row: a new one fails here', () => {
    const said: Record<string, string> = { walnut: 'other', him: 'yours', session: 'other', gone: 'merged' }
    expect(Object.keys(said).sort()).toEqual([...CLOSED_BY].sort())
    const each: Record<string, LiveThread> = {
      walnut: { id: T, closed: { by: 'agent', settled: 'day', at: LATER } },
      him: { id: T, closed: { by: 'human', at: LATER } },
      session: { id: T, closed: { by: 'task:task-garden', at: LATER } },
      gone: { id: T, closed: { by: 'human', at: LATER }, mergedInto: INTO },
    }
    for (const by of CLOSED_BY) {
      expect(closedBy(each[by] as never), by).toBe(by)
      expect(closeNowOf(SEEN, T, [each[by]!]), by).toBe(said[by])
    }
  })

  it('the close\'s time: what the step answered, else what the list showed; "another Organize close" is told by it', () => {
    expect(closeAtOf(ENDED, T)).toBeUndefined()
    expect(closeAtOf(SEEN, T)).toBe(CLOSED_AT)
    // The step's own answer names it (a server that says `at` on each closed row): the list is not needed.
    const closed = FULL.close.closed.map((c, i) => ({ ...c, at: i === 0 ? CLOSED_AT : '2026-12-14T09:02:00.000Z' }))
    const named = run([start(), ...ran('compact'), began('close'), { type: 'done', id: 'close', result: { ...FULL.close, closed } }])
    expect(closeAtOf(named, T)).toBe(CLOSED_AT)
    expect(undoable(named).closes[0]).toEqual({ ...closeItem(0), at: CLOSED_AT })
    expect(closeNowOf(named, T, [byOrganize()])).toBe('organize')
    // Never seen by the list, and still told apart: another run closed it since.
    expect(closeNowOf(named, T, [byOrganize(T, '2026-12-14T10:00:00.000Z')])).toBe('other')
    // A close the list showed with no time is no time to send.
    expect(closeAtOf(run([{ type: 'saw', closed: { [T]: 'seen' } }], ENDED), T)).toBeUndefined()
  })

  it('the sequence: closed by Organize, reopened on its card, closed by him; Undo all leaves it', () => {
    const others = FULL.close.closed.slice(1).map((c) => byOrganize(c.thread))
    // The list catches up: every close of the run is seen as Organize's.
    const first = [byOrganize(), ...others]
    const seen = run([{ type: 'saw', closed: newlySeen(ENDED, first)! }], ENDED)
    expect(Object.keys(seen.saw).length).toBe(12)
    expect(undoLeft(seen, first).closes.length).toBe(12)
    // He reopens it on its card.
    const reopened = [open(), ...others]
    expect(closeNowOf(seen, T, reopened)).toBe('reopened')
    expect(undoLeft(seen, reopened).closes).not.toContain(T)
    // He closes it himself: it is his close now, and nothing of Organize's takes it back.
    const his = [{ id: T, closed: { by: 'human', at: '2026-12-14T11:00:00.000Z' } }, ...others]
    expect(closeNowOf(seen, T, his)).toBe('yours')
    const left = undoLeft(seen, his)
    expect(left.closes).not.toContain(T)
    expect(left.closes.length).toBe(11)
    expect(left.compacts.length).toBe(3)
  })

  it('newlySeen: only this run\'s closes the list shows as Organize\'s, once each', () => {
    expect(newlySeen(ENDED, null)).toBeNull()
    expect(newlySeen(ENDED, [open()])).toBeNull()
    // A thread Organize closed in another run is not this run's.
    expect(newlySeen(ENDED, [byOrganize('th-elsewhere')])).toBeNull()
    expect(newlySeen(ENDED, [byOrganize(), byOrganize('th-seeds-1', '2026-12-14T09:02:00.000Z')])).toEqual({ [T]: CLOSED_AT, 'th-seeds-1': '2026-12-14T09:02:00.000Z' })
    expect(newlySeen(SEEN, [byOrganize()])).toBeNull()
    // Seen once: a later look never moves the time it was seen closed at.
    const again = reduceRun(SEEN, { type: 'saw', closed: { [T]: '2026-12-14T10:00:00.000Z' } })
    expect(again).toBe(SEEN)
  })

  it('undoLeft with no list reads every close as Organize\'s, as before a list is held', () => {
    expect(undoLeft(ENDED).closes.length).toBe(12)
    expect(undoLeft(ENDED, null).closes.length).toBe(12)
  })

  it('a change the server refused to take back: its words, no key, and Undo all leaves it', () => {
    const SENTENCE = 'Not reopened: you closed this thread yourself since.'
    const s = run([
      { type: 'undo', key: closeKey(T), mark: { refused: SENTENCE } },
      { type: 'undo', key: compactKey('th-compost-1'), mark: { refused: COMPACT_AGAIN_WORDS } },
      { type: 'undo', key: closeKey('th-seeds-1'), mark: { failed: 'Not saved. Try again.' } },
    ], ENDED)
    expect(refusedWords(s.undo[closeKey(T)])).toBe(SENTENCE)
    expect(refusedWords(s.undo[compactKey('th-compost-1')])).toBe('Combined again since: not undone')
    // A write that did not go is not a refusal: its key stays.
    expect(refusedWords(s.undo[closeKey('th-seeds-1')])).toBeNull()
    expect([refusedWords('busy'), refusedWords('done'), refusedWords(undefined)]).toEqual([null, null, null])
    const left = undoLeft(s)
    expect(left.closes).not.toContain(T)
    expect(left.closes).toContain('th-seeds-1')
    expect(left.closes.length).toBe(11)
    expect(left.compacts).toEqual(['th-compost-0', 'th-compost-2'])
  })

  it('each compact carries the record the run wrote, for its Undo', () => {
    expect(undoable(ENDED).compacts.every((c) => c.at === undefined)).toBe(true)
    const compacted = (FULL.compact as { compacted: Array<{ thread: string; title: string; parts: number; model: boolean }> }).compacted.map((c, i) => ({ ...c, at: `2026-12-14T09:0${i}:30.000Z` }))
    const s = run([start(), began('compact'), { type: 'done', id: 'compact', result: { compacted, skipped: [] } }])
    expect(undoable(s).compacts).toEqual([
      { thread: 'th-compost-0', title: 'Compost bin 0', parts: 4, at: '2026-12-14T09:00:30.000Z' },
      { thread: 'th-compost-1', title: 'Compost bin 1', parts: 3, at: '2026-12-14T09:01:30.000Z' },
      { thread: 'th-compost-2', title: 'Compost bin 2', parts: 2, at: '2026-12-14T09:02:30.000Z' },
    ])
  })

  it('runMerges: only the pairs THIS run proposed, as the node\'s live list has them', () => {
    const pair = (i: number, status: ListedPair['status'], of = 'heater'): ListedPair => ({ status, pair: { from: `th-${of}-${i}a`, into: `th-${of}-${i}b` } })
    // Not read yet: what the step answered, none applied.
    expect(runMerges(ENDED, null)).toEqual({ proposed: 2, merged: 0 })
    expect(runMerges(ENDED, [pair(0, 'proposed'), pair(1, 'proposed')])).toEqual({ proposed: 2, merged: 0 })
    // He applied one, the other is still listed.
    expect(runMerges(ENDED, [pair(1, 'proposed'), pair(0, 'merged')])).toEqual({ proposed: 1, merged: 1 })
    // Pairs of an earlier run, proposed or merged, are not this run's.
    expect(runMerges(ENDED, [pair(0, 'proposed'), pair(7, 'proposed', 'compost'), pair(8, 'merged', 'compost'), pair(9, 'merged', 'seeds')])).toEqual({ proposed: 1, merged: 0 })
    // He skipped both: nothing of this run is left listed.
    expect(runMerges(ENDED, [])).toEqual({ proposed: 0, merged: 0 })
    // A run with no merge step counts none, whatever the node lists.
    const closeOnly = run([start('organize-press-5', 'one', [STEPS[1]!], null), ...ran('close')])
    expect(runMerges(closeOnly, [pair(0, 'proposed'), pair(1, 'merged')])).toEqual({ proposed: 0, merged: 0 })
    expect(runMerges(closeOnly, null)).toEqual({ proposed: 0, merged: 0 })
  })

  it('a new run over a result with changes still to undo says what goes; with none left, or no result, nothing is asked', () => {
    expect(REPLACE_TITLE).toBe('Start a new run?')
    expect(replaceWords(null)).toBeNull()
    expect(replaceWords(ENDED)).toBe('The undo rows of the last one go: 3 compacts and 12 closes could still be undone here. What it changed stays as it is.')
    // A run on its way starts nothing else, so there is nothing to ask.
    expect(replaceWords(run([start(), began('compact')]))).toBeNull()
    // Counted as "Undo all" counts: what is already back, refused, or no longer Organize's is not lost.
    const some = run([
      { type: 'undo', key: compactKey('th-compost-0'), mark: 'done' },
      { type: 'undo', key: compactKey('th-compost-1'), mark: { refused: COMPACT_AGAIN_WORDS } },
      { type: 'undo', key: compactKey('th-compost-2'), mark: 'done' },
    ], SEEN)
    const his = [{ id: T, closed: { by: 'human', at: '2026-12-14T11:00:00.000Z' } }]
    expect(replaceWords(some, his)).toBe('The undo rows of the last one go: 11 closes could still be undone here. What it changed stays as it is.')
    const one = run([start('organize-press-6', 'one', [STEPS[0]!], null), began('compact'), { type: 'done', id: 'compact', result: { compacted: [{ thread: 'th-compost-0', title: 'Compost bin 0', parts: 2, model: true }], skipped: [] } }])
    expect(replaceWords(one)).toBe('The undo rows of the last one go: 1 compact could still be undone here. What it changed stays as it is.')
    // Everything taken back, a result that changed nothing, the merges alone: no question.
    expect(replaceWords(run([{ type: 'undo', key: compactKey('th-compost-0'), mark: 'done' }], one))).toBeNull()
    expect(replaceWords(run([start(), ...IDS.flatMap((id) => ran(id, EMPTY))]))).toBeNull()
    expect(replaceWords(run([{ type: 'review' }]))).toBeNull()
  })

  it('outdatedDropped: what the close step says it took off, and nothing from an older server', () => {
    expect(outdatedDropped(ENDED)).toBe(0)
    const dropped = run([start(), ...ran('compact'), began('close'), { type: 'done', id: 'close', result: { ...FULL.close, left: 0, model: true, outdatedDropped: 2 } }])
    expect(outdatedDropped(dropped)).toBe(2)
  })
})
