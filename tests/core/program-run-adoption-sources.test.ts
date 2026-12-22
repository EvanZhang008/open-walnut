/**
 * Class guard: every source a message into a session can carry is on one side of a plugin program
 * run's adoption (phase.ts inputAdoptsPluginRun, types.ts PLUGIN_RUN_TAG). Only a person's own message
 * makes the run a regular task; another task's message (a reply to a request the run asked included),
 * the program's own send and everything Walnut sends by itself (notices, the restart, retry and
 * recovery kicks, a compaction, a trigger's or a routine's delivery) do not (2026-12-17: a lead's note
 * and a reply made 11 finished runs read To read). The sources are enumerated from the code: every `source:` of a call that puts a
 * line into a session (tests/helpers/send-call-sites.ts), of a SESSION_SEND emit and of a send-now,
 * and every positional source of an applySessionPhase(..., 'session:input', ...). A source found
 * there and missing from SIDE fails until someone writes down which side it is on.
 *
 * A land runs this file and none of the tiers after it, so it also holds what those tiers expect of
 * the rule: the end-to-end test's writers (tests/helpers/program-run-writers.ts) are each on the side
 * the rule gives their source, and a test outside a land's tier that names a program run's marker
 * reads that table (2026-12-18: the end-to-end test kept the rule of the day before, no land ran it,
 * and main's CI went red).
 */
import { describe, it, expect } from 'vitest'
import { quotedStrings } from '../helpers/source-literals.js'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, SRC, callSites, walk } from '../helpers/send-call-sites.js'
import { inputAdoptsPluginRun, OFFLINE_PEER_DELIVERY_SOURCE, PROGRAM_RUN_SEND_SOURCE, REOPENING_SEND_SOURCES } from '../../src/core/phase.js'
import { RUN_WRITERS } from '../helpers/program-run-writers.js'
// @ts-expect-error plain .mjs without types
import { quickUniverse } from '../../scripts/test-layers.mjs'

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
  'org-autostart': 'not', 'browser-automation': 'not', 'side-thread-digest': 'not', workspace: 'not',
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

/** `const NAME = '...'` constants of src whose name says SOURCE, so a send naming one is read too. */
function sourceConstants(files: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bconst ([A-Z_]*SOURCE[A-Z_]*) = '([^']+)'/g)) out.set(m[1], m[2])
  }
  return out
}

function foundSources(): Map<string, string[]> {
  const files = walk(SRC)
  const consts = sourceConstants(files)
  const found = new Map<string, string[]>()
  const note = (source: string, where: string) => found.set(source, [...(found.get(source) ?? []), where])
  // The literals and named constants in an expression that gives a source (`a ? 'x' : 'y'`, `r.source ?? 'z'`).
  const read = (expr: string, where: string) => {
    for (const s of quotedStrings(expr)) note(s, where)
    for (const m of expr.matchAll(/\b([A-Z_]*SOURCE[A-Z_]*)\b/g)) if (consts.has(m[1])) note(consts.get(m[1])!, where)
  }
  for (const s of callSites()) for (const x of s.sources) if (!x.startsWith('<') && !x.includes('${')) note(x, `${s.file}:${s.line}`)
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const rel = path.relative(ROOT, f)
    for (const m of text.matchAll(/\b(?:sendMessageToSession|deliverToSession|continueTaskConversation|performSessionSend|sendQueuedNow|startSessionForTask)\(|EventNames\.SESSION_SEND,/g)) {
      for (const s of [...text.slice(m.index!, m.index! + 900).matchAll(/\bsource:\s*([^,}\n]+)/g)].slice(0, 3)) read(s[1], rel)
    }
    for (const m of text.matchAll(/applySessionPhase\([^,()]+,\s*'session:input',\s*([^,)]+)/g)) read(m[1], rel)
  }
  // The bus sources session-send-core.ts computes for a send (a person's own CLI, a caller's, the program's).
  for (const s of ['cli', 'peer', PROGRAM_RUN_SEND_SOURCE]) note(s, 'src/core/sessions/session-send-core.ts')
  // The sources a host's replayed delivery computes from the sender it recorded.
  for (const s of [PROGRAM_RUN_SEND_SOURCE, OFFLINE_PEER_DELIVERY_SOURCE, 'offline-handover']) note(s, 'src/core/offline-handover.ts')
  return found
}

describe('every source of a message into a session is on one side of a program run\'s adoption', () => {
  const found = foundSources()

  it('every source found in the code is classified', () => {
    const missing = [...found.keys()].filter((s) => !(s in SIDE)).map((s) => `${s} (${found.get(s)!.slice(0, 2).join(', ')})`)
    expect(missing, 'a source this guard does not know: add it to SIDE with its side').toEqual([])
    // The scan still finds the ones that matter.
    expect([...found.keys()]).toEqual(expect.arrayContaining(['ui', 'mobile', 'peer', 'walnut-notify', 'restart', 'retry', 'auto-recover', 'offline-handover', 'trigger-host-delivery', 'router-delivery', 'program-run']))
  })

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

/** A test's import of the table the tiers after a land read who adopts from (a mention in a comment is none). */
const READS_WRITERS_TABLE = /^import [^\n]*\/helpers\/program-run-writers(?:\.js)?['"]/m
/** What marks a program run in a test's text (types.ts PLUGIN_RUN_TAG, PROGRAM_RUN_TAG). */
const RUN_MARKER = /PLUGIN_RUN_TAG|PROGRAM_RUN_TAG|walnut:plugin-run|walnut:program-run/
/**
 * A test outside a land's tier that names a program run's marker and expects nothing of who adopts
 * it: its path, and why. Written out per file, so a new one fails until someone reads it.
 */
const EXPECTS_NO_SIDE: Record<string, string> = {}

describe('what the tiers after a land expect of a program run\'s adoption', () => {
  it.each(Object.entries(RUN_WRITERS))('the end-to-end test\'s writer "%s" is on the side the rule gives its source', (_name, writer) => {
    expect(SIDE[writer.source], `"${writer.source}" is not a source this guard classifies`).toBeDefined()
    expect(writer.adopts, 'tests/helpers/program-run-writers.ts and SIDE disagree: the end-to-end test reads that table').toBe(SIDE[writer.source] === 'adopts')
    expect(inputAdoptsPluginRun(writer.source)).toBe(writer.adopts)
  })

  it('a test no land runs reads who adopts from the writers table, never from itself', () => {
    // A land runs tests of the quick tier only (scripts/test-layers.mjs), and a file of a later tier
    // only when the change edits it: what such a file expects of the rule goes stale unseen.
    const inLand = new Set<string>(quickUniverse())
    const naming = walk(path.join(ROOT, 'tests'))
      .map((f) => path.relative(ROOT, f))
      .filter((f) => f.endsWith('.test.ts') && !inLand.has(f) && RUN_MARKER.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    const readsTable = (f: string) => READS_WRITERS_TABLE.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))
    const own = naming.filter((f) => !readsTable(f) && !(f in EXPECTS_NO_SIDE))
    expect(own, 'a test no land runs names a program run: read who adopts from tests/helpers/program-run-writers.ts (add a writer there), or list it in EXPECTS_NO_SIDE with why').toEqual([])
    // The scan still finds the one that exists, and the list names no file that is gone or reads the table.
    expect(naming).toContain('tests/e2e/program-run-job-e2e.test.ts')
    expect(Object.keys(EXPECTS_NO_SIDE).filter((f) => !naming.includes(f) || readsTable(f))).toEqual([])
  })
})
