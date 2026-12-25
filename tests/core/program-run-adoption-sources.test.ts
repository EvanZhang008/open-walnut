/**
 * Which side of a plugin program run's adoption a message is on (phase.ts inputAdoptsPluginRun, types.ts
 * PLUGIN_RUN_TAG). Only a person's own message makes the run a regular task; another task's message, the
 * program's own send and everything Walnut sends by itself do not (2026-12-17: a lead's note and a reply
 * made 11 finished runs read To read). The code is an allowlist of a person's sources, so a source nobody
 * thought of stays on the program's side: no list of every call site is kept here.
 */
import { describe, it, expect } from 'vitest'
import { inputAdoptsPluginRun, OFFLINE_PEER_DELIVERY_SOURCE, PROGRAM_RUN_SEND_SOURCE, REOPENING_SEND_SOURCES } from '../../src/core/phase.js'
import { RUN_WRITERS } from '../helpers/program-run-writers.js'

type Side = 'adopts' | 'not'

/** Written out here, never read from the code under test. */
const SIDE: Record<string, Side> = {
  // A person typed it (the console, the phone, the terminal, a chat surface, a letter's answer, a button).
  ui: 'adopts', mobile: 'adopts', cli: 'adopts', 'web-api': 'adopts', 'api-v1': 'adopts', chat: 'adopts', 'human-inbox': 'adopts',
  // Another task: its task_send and its answer to a request ('peer'; an outside caller's plain send
  // rides it too), a task calling a person's route, and a host's delivery of a session's message
  // replayed after the Mac was away. Nobody took the run over: it stays the program's.
  peer: 'not', 'api-agent': 'not', [OFFLINE_PEER_DELIVERY_SOURCE]: 'not',
  // A host's replayed delivery with no recorded sender: into a plugin's run it is the program's
  // (plugin-run.ts programRunDelivery), and a start the host made is no person's message.
  'offline-handover': 'not',
  // The program's own message into its run.
  [PROGRAM_RUN_SEND_SOURCE]: 'not',
  // Walnut by itself: notices, kicks that re-deliver a row whose own send already counted, recovery,
  // compaction, waits and triggers, routines, the router's reopen, a start's first line.
  'walnut-notify': 'not', 'auto-recover': 'not', 'auto-continue': 'not', restart: 'not', retry: 'not', 'web-ui-retry': 'not',
  'cold-hold': 'not', 'held-notes': 'not', 'delivery-retry': 'not', 'lane-redeliver': 'not', 'folder-moved': 'not', 'engine-switch': 'not', 'queue-transit': 'not', 'queue-spool': 'not', 'agent-ready': 'not', 'stop-refused': 'not',
  'session-runner': 'not', 'idle-compact': 'not', 'context-compact': 'not', 'context-recovery': 'not', 'safeguard-switch': 'not', 'usage-limit-wait': 'not', 'cloud-fallback': 'not',
  'wait-until': 'not', 'trigger-host-delivery': 'not', 'routine-trigger': 'not', 'routine-watcher': 'not',
  'router-delivery': 'not', 'router-runtime': 'not', 'start-queue': 'not', 'task-description': 'not', 'session-start': 'not',
  'brief-refresh': 'not', 'choice-recheck': 'not', 'thread-recheck': 'not', 'title-topic': 'not', 'direction-notice': 'not', 'follow-up-answer': 'not', topic: 'not',
  'app-state': 'not', subagent: 'not', 'subagent-runner': 'not', transfer: 'not', 'notification-fix': 'not', 'health-alarm': 'not',
  'background-work-ended': 'not', 'pr-watch': 'not', 'change-watch': 'not', 'machine-recovered': 'not', 'nothing-wakes': 'not', 'org-reflection': 'not', 'thread-audit': 'not', 'card-check': 'not', 'organize-stale': 'not',
  'org-autostart': 'not', 'browser-automation': 'not', 'test-run': 'not', 'side-thread-digest': 'not', workspace: 'not',
  // A person's words that never reach the run's own session as a send (a side question goes to its
  // fork; a start's first line is no session:input), so they cannot adopt it there.
  'side-thread': 'not', 'quick-start': 'not',
  // Not send sources: a sentBy value, a log label or a fallback name found inside a send call.
  agent: 'not', human: 'not', person: 'not', unknown: 'not', 'web-ui': 'not', 'session.ts:handleSend': 'not', 'session.ts:handleSendSdk': 'not',
  // The label of a stop's own status event, beside the send that a refused stop makes (session-stop.ts).
  'session-stop': 'not',
  // The leader's label for the task side of a send its host ran (leader-tasks.ts); the send's own
  // source rides `sendSource`, which is what adoption reads, as for handleSend's label.
  'host-judged:send': 'not',
  // A Retry or Send now of a row its host keeps, asked from the leader's panel (host-lifecycle.ts): the
  // asker's own source when it names one, else this fallback; and a row an engine setting held, sent
  // again once the config changed or its copy arrived (sessions/engine-config-resend.ts).
  'leader-retry': 'not', 'config-changed': 'not', 'config-copy': 'not',
  // Walnut's own kick of a session's queued rows: a leader switch's restart of a session it moved
  // (session-lifecycle.ts), and a resume held for a Mac that may go on where it is (mac-resume-hold.ts).
  // Each row's own send already counted.
  'leader-switch-restart': 'not', 'mac-hold-continue': 'not',
}

describe('every source of a message into a session is on one side of a program run\'s adoption', () => {
  it.each(Object.entries(SIDE))('"%s" is on the side the table says', (source, side) => {
    expect(inputAdoptsPluginRun(source)).toBe(side === 'adopts')
  })

  it('every reopening source is classified a person\'s or not, and only a person\'s adopts', () => {
    // Written out per member: a new reopening source fails here until someone says whose it is.
    const PERSONS: Record<string, boolean> = {
      ui: true, mobile: true, cli: true, 'web-api': true, 'api-v1': true, chat: true, 'human-inbox': true,
      peer: false, 'api-agent': false, [PROGRAM_RUN_SEND_SOURCE]: false,
    }
    expect([...REOPENING_SEND_SOURCES].sort()).toEqual(Object.keys(PERSONS).sort())
    for (const s of REOPENING_SEND_SOURCES) expect(SIDE[s], s).toBe(PERSONS[s] ? 'adopts' : 'not')
    expect(inputAdoptsPluginRun(undefined)).toBe(false)
    expect(inputAdoptsPluginRun('something-new')).toBe(false)
  })
})

describe('what the tiers after a land expect of a program run\'s adoption', () => {
  it.each(Object.entries(RUN_WRITERS))('the end-to-end test\'s writer "%s" is on the side the rule gives its source', (_name, writer) => {
    expect(SIDE[writer.source], `"${writer.source}" is not a source this guard classifies`).toBeDefined()
    expect(writer.adopts, 'tests/helpers/program-run-writers.ts and SIDE disagree: the end-to-end test reads that table').toBe(SIDE[writer.source] === 'adopts')
    expect(inputAdoptsPluginRun(writer.source)).toBe(writer.adopts)
  })
})
