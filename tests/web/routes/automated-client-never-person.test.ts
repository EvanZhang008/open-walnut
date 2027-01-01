/**
 * Guard: a browser under automation is never the person, through every form of the person rule
 * (an answer to a thread card from an automated browser must not be recorded `by: 'human'`; the writer
 * rule, changed-by.ts callerSidOrOutside, must read automation itself, because a route can omit an
 * `{ automated: true }` option).
 *
 * The class is every reader that decides "this caller is the person": the routes reach it only
 * through the forms listed below (no-sid-is-not-person-ratchet.test.ts makes every route that reads
 * the caller's session use one of them), so each form must read automation itself, in every local
 * proof mode, and a route can no longer forget it. A new exported form fails here until it is probed.
 *
 * The same table holds a session's bare `curl localhost` on a personal install: no form takes it for
 * the person (model-restore.ts, this-machine.ts isPersonAtThisMachine and the calendar's confirm must
 * share the rule: a separate copy could read any request without a session header as the person).
 *
 * The automated scope is what the server sets on a personal install (middleware/automated-client.ts,
 * gated by automatedClientIsAgent); a throwaway server sets none, and there the automation still
 * stands in for the person (the control rows below).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Request } from 'express'
import { withAutomatedClient } from '../../../src/core/sessions/automated-client.js'
import { withTestRun } from '../../../src/core/test-run.js'
import { routeIsPerson, routeSource, routeStopper, socketIsPerson, socketSource, socketStopper, startRouteSource } from '../../../src/core/sessions/send-sent-by.js'
import { requestCaller } from '../../../src/core/sessions/request-caller.js'
import { callerSidOrOutside, changedBy, stopAskerOf, wordsCallerSid } from '../../../src/web/routes/changed-by.js'
import { isPersonCaller, isPersonInOwnWindow, isPersonWriting, noSessionIsPerson, noSessionReaches } from '../../../src/web/routes/person-caller.js'
import { setLocalProofModeForTest, stampUnproven, type LocalProofMode } from '../../../src/web/routes/local-person-proof.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'
import { isPersonAtLeaderMachine, isPersonAtThisMachine } from '../../../src/web/middleware/this-machine.js'
import { modelChoiceOf } from '../../../src/core/sessions/model-restore.js'
import { pluginOpCallerOf } from '../../../src/web/routes/plugin-runtime.js'
import { fromPersonHere } from '../../../src/integrations/calendar/routes.js'
import { rpcCallerIsPerson, withRpcCaller } from '../../../src/web/ws/rpc-caller.js'

const ROOT = path.resolve(__dirname, '../../..')

type Req = { headers: Record<string, string>; socket: { remoteAddress: string; localPort: number }; url: string; method: string }
const at = (headers: Record<string, string>): Req => ({
  headers: { host: 'localhost:3456', ...headers }, socket: { remoteAddress: '127.0.0.1', localPort: 3456 }, url: '/api/v1/tasks/t/threads/th-1/messages', method: 'POST',
})
/** The person's own browser on this computer: loopback with a browser's fetch metadata. */
const PERSON = () => at({ 'sec-fetch-site': 'same-origin' })
/**
 * A session's bare `curl localhost`: no session header, no proof of the person's client, stamped as
 * the server's /api middleware stamps it on a personal install (local-person-proof.ts stampUnproven).
 */
function bareCurl(): Req {
  const req = at({ 'user-agent': 'curl/8.7.1' })
  stampUnproven(req, LOCAL_ORIGIN, true)
  return req
}
const asReq = (r: Req) => r as unknown as Request

/**
 * Each form, read on a request (or the socket call of a socket opened with it): true when it says "the
 * person". The readers outside the rule's files (modelChoiceOf, pluginOpCallerOf, fromPersonHere) are
 * probed with them: each must read the shared rule.
 */
const FORMS: Record<string, (r: Req) => boolean | Promise<boolean>> = {
  isPersonCaller: (r) => isPersonCaller(r),
  isPersonWriting: (r) => isPersonWriting(r),
  noSessionIsPerson: (r) => noSessionIsPerson(r),
  noSessionReaches: (r) => noSessionReaches(r),
  isPersonInOwnWindow: (r) => isPersonInOwnWindow(asReq(r)),
  callerSidOrOutside: (r) => callerSidOrOutside(r) === undefined,
  wordsCallerSid: (r) => wordsCallerSid(r) === undefined,
  changedBy: async (r) => (await changedBy(asReq(r))) === 'human',
  stopAskerOf: async (r) => (await stopAskerOf(asReq(r))) === 'human',
  requestCaller: (r) => requestCaller(r).callerSid === undefined,
  routeSource: (r) => routeSource('mobile', r) === 'mobile',
  routeIsPerson: (r) => routeIsPerson(r),
  startRouteSource: (r) => startRouteSource('quick-start', r) === 'quick-start',
  rpcCallerIsPerson: (r) => withRpcCaller(isPersonCaller(r), () => rpcCallerIsPerson()),
  socketIsPerson: (r) => withRpcCaller(isPersonCaller(r), () => socketIsPerson()),
  routeStopper: (r) => routeStopper(r) === 'person',
  socketStopper: (r) => withRpcCaller(isPersonCaller(r), () => socketStopper() === 'person'),
  socketSource: (r) => withRpcCaller(isPersonCaller(r), () => socketSource('ui') === 'ui'),
  isPersonAtThisMachine: (r) => isPersonAtThisMachine(r),
  isPersonAtLeaderMachine: (r) => isPersonAtLeaderMachine(r),
  modelChoiceOf: async (r) => (await modelChoiceOf(r, { model: 'sonnet' }, 'no-such-session')) === 'person',
  pluginOpCallerOf: (r) => pluginOpCallerOf(r)?.kind === 'person',
  fromPersonHere: (r) => fromPersonHere({ headers: r.headers }),
}

/**
 * The forms that say what a caller may reach, not whose words it writes, and why a test run
 * (core/test-run.ts) passes each: it sees and reaches what the person does, and each route has its own
 * test-run handling. Every other form reads whose words or acts these are, and a test run's are never
 * the person's (a labelled script's questions must not be recorded as the person's own typing). A new
 * form is a "whose words" one until it is listed here.
 */
const TEST_RUN_REACHES: Record<string, string> = {
  isPersonCaller: 'the person-only gates: a route that gives a test run its own lane, or refuses it by name, asks this first',
  noSessionReaches: 'the reading callerSidOrOutside takes',
  callerSidOrOutside: 'the caller a core gate or placement reads; the writer doors read the test run themselves (tests/core/test-run-words-never-his.test.ts)',
  requestCaller: 'the same, for a task start and its check',
  isPersonAtThisMachine: 'a gate on this machine\'s own buttons',
  isPersonAtLeaderMachine: 'the same, for the leader set',
  fromPersonHere: 'the calendar\'s yes at this Mac: a gate',
  pluginOpCallerOf: 'a plugin op\'s caller: a test page reads the plain answer it renders; the label goes on with each nested call, and that route judges the words',
}

/** Exports of the rule's files that decide nothing about the person by themselves, and why. */
const NOT_A_FORM: Record<string, string> = {
  callerMarkedNotPerson: 'the caller\'s own mark only; every person decision goes on through a form above',
  callerSidHeader: 'the raw header; the ratchet refuses a route that decides the person from it alone',
  withRpcCaller: 'sets the socket scope the forms read',
  routeSenderLabel: 'names a sender a form above already judged; it decides nobody',
  // send-sent-by.ts: readers of a source a form already chose, never of a request or a socket.
  queueSentBy: 'reads a source; the source came from a form above',
  sentByPerson: 'reads a source; the source came from a form above',
  sendSourceOf: 'reads a source; the source came from a form above',
  isPersonSendSource: 'reads a source; the source came from a form above',
  isPersonSource: 'reads a source; the source came from a form above',
  resendSource: 'names a Retry or a Send now from a person flag a form above already read; told no person, it names the stand-in or a task (session-send-socket-person.test.ts)',
  releasedRowSource: 'reads a queued row, long after its request: who sent it was written on the row from a source a form above chose; a stand-in\'s row goes as its own (stand-in-client.test.ts, queue-after-turn.test.ts)',
  // this-machine.ts
  isOnThisMachine: 'this machine, person or session: for a button that grants nothing (a Retry)',
  isOnLeaderMachine: 'a machine of the leader set, person or session: for a button that grants nothing (a Retry)',
  isPersonAtLeaderConsole: 'needs the console device of another machine of the leader set; probed through isPersonAtLeaderMachine',
}

/**
 * The files whose exported functions are the rule (every route reaches the person decision through
 * them), read from the loaded modules, so an arrow, a re-export or any signature counts.
 */
const RULE_MODULES: Record<string, () => Promise<Record<string, unknown>>> = {
  'src/web/routes/person-caller.ts': () => import('../../../src/web/routes/person-caller.js'),
  'src/web/routes/changed-by.ts': () => import('../../../src/web/routes/changed-by.js'),
  'src/web/ws/rpc-caller.ts': () => import('../../../src/web/ws/rpc-caller.js'),
  'src/core/sessions/request-caller.ts': () => import('../../../src/core/sessions/request-caller.js'),
  'src/core/sessions/send-sent-by.ts': () => import('../../../src/core/sessions/send-sent-by.js'),
  'src/web/middleware/this-machine.ts': () => import('../../../src/web/middleware/this-machine.js'),
}

const MODES: LocalProofMode[] = ['enforce', 'observe', 'off']
afterEach(() => setLocalProofModeForTest('off'))

describe('a browser under automation is never the person, in every form of the rule', () => {
  it('every exported function of the rule\'s files is probed here, or says why it decides nothing', async () => {
    const missing: string[] = []
    for (const [file, load] of Object.entries(RULE_MODULES)) {
      for (const [name, value] of Object.entries(await load())) {
        if (typeof value === 'function' && !(name in FORMS) && !(name in NOT_A_FORM)) missing.push(`${file}: ${name}`)
      }
    }
    expect(missing, 'a new form of the person rule: add it to FORMS (it must refuse a browser under automation)').toEqual([])
  })

  it('every form the routes ratchet accepts is probed here', () => {
    const ratchet = fs.readFileSync(path.join(ROOT, 'tests/web/routes/no-sid-is-not-person-ratchet.test.ts'), 'utf8')
    const applies = /const APPLIES_RULE = \/(?:\(\?<!function\\s\+\))?\\b\(([^)]+)\)/.exec(ratchet)?.[1]
    expect(applies, 'the ratchet\'s APPLIES_RULE moved: read its forms here again').toBeTruthy()
    expect(applies!.split('|').filter((name) => !(name in FORMS))).toEqual([])
  })

  for (const mode of MODES) {
    it(`${mode}: the person's own request reads as the person, and the same request from an automated browser never does`, async () => {
      setLocalProofModeForTest(mode)
      for (const [name, read] of Object.entries(FORMS)) {
        expect(await read(PERSON()), `${name}: the person's own request (control)`).toBe(true)
        for (const kind of ['webdriver', 'headless'] as const) {
          expect(await withAutomatedClient(kind, () => read(PERSON())), `${name}: a ${kind} browser under automation`).toBe(false)
        }
      }
    })
  }

  for (const mode of MODES) {
    it(`${mode}: a request that says it is a test run writes nothing in his name, from his own client too`, async () => {
      setLocalProofModeForTest(mode)
      for (const [name, read] of Object.entries(FORMS)) {
        expect(await withTestRun('garden-check', () => read(PERSON())), `${name}: a labelled test run`).toBe(name in TEST_RUN_REACHES)
      }
    })
  }

  it('enforce (the user\'s install): a session\'s bare `curl localhost` is the person in no form', async () => {
    setLocalProofModeForTest('enforce')
    for (const [name, read] of Object.entries(FORMS)) expect(await read(bareCurl()), `${name}: a bare local curl, stamped`).toBe(false)
    // Unstamped too (a listener with no /api stamp, a reader that would only check the caller mark):
    // every form that reads the request judges it itself. fromPersonHere reads only a plugin request's
    // headers, which the plugin dispatcher stamps (web/plugin-route-dispatcher.ts).
    for (const [name, read] of Object.entries(FORMS)) {
      if (name === 'fromPersonHere') continue
      expect(await read(at({ 'user-agent': 'curl/8.7.1' })), `${name}: a bare local curl, unstamped`).toBe(false)
    }
  })
})
