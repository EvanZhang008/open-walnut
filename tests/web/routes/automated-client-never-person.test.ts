/**
 * Guard: a browser under automation is never the person, through every form of the person rule
 * (2026-12-15: on the user's own install an automated browser answered a thread card and the answer
 * was recorded `by: 'human'`; the writer rule, changed-by.ts callerSidOrOutside, read automation only
 * when a route passed `{ automated: true }`, and the thread routes did not).
 *
 * The class is every reader that decides "this caller is the person": the routes reach it only
 * through the forms listed below (no-sid-is-not-person-ratchet.test.ts makes every route that reads
 * the caller's session use one of them), so each form must read automation itself, in every local
 * proof mode, and a route can no longer forget it. A new exported form fails here until it is probed.
 *
 * The automated scope is what the server sets on the user's own install (middleware/automated-client.ts,
 * gated by automatedClientIsAgent); a throwaway server sets none, and there the automation still
 * stands in for the person (the control rows below).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Request } from 'express'
import { withAutomatedClient } from '../../../src/core/sessions/automated-client.js'
import { routeIsPerson, routeSource, socketIsPerson, startRouteSource } from '../../../src/core/sessions/send-sent-by.js'
import { requestCaller } from '../../../src/core/sessions/request-caller.js'
import { callerSidOrOutside, changedBy, wordsCallerSid } from '../../../src/web/routes/changed-by.js'
import { isPersonCaller, isPersonInOwnWindow, noSessionIsPerson } from '../../../src/web/routes/person-caller.js'
import { setLocalProofModeForTest, type LocalProofMode } from '../../../src/web/routes/local-person-proof.js'
import { rpcCallerIsPerson, withRpcCaller } from '../../../src/web/ws/rpc-caller.js'

const ROOT = path.resolve(__dirname, '../../..')

/** The person's own browser on this computer: loopback with a browser's fetch metadata. */
const PERSON = {
  headers: { host: 'localhost:3456', 'sec-fetch-site': 'same-origin' },
  socket: { remoteAddress: '127.0.0.1', localPort: 3456 },
  url: '/api/v1/tasks/t/threads/th-1/messages',
  method: 'POST',
}
const asReq = PERSON as unknown as Request

/** Each form, read on the person's own request (or socket call): true when it says "the person". */
const FORMS: Record<string, () => boolean | Promise<boolean>> = {
  isPersonCaller: () => isPersonCaller(PERSON),
  noSessionIsPerson: () => noSessionIsPerson(PERSON),
  isPersonInOwnWindow: () => isPersonInOwnWindow(asReq),
  callerSidOrOutside: () => callerSidOrOutside(PERSON) === undefined,
  wordsCallerSid: () => wordsCallerSid(PERSON) === undefined,
  changedBy: async () => (await changedBy(asReq)) === 'human',
  requestCaller: () => requestCaller(PERSON).callerSid === undefined,
  routeSource: () => routeSource('mobile', PERSON) === 'mobile',
  routeIsPerson: () => routeIsPerson(PERSON),
  startRouteSource: () => startRouteSource('quick-start', PERSON) === 'quick-start',
  rpcCallerIsPerson: () => withRpcCaller(true, () => rpcCallerIsPerson()),
  socketIsPerson: () => withRpcCaller(true, () => socketIsPerson()),
}

/** Exports of the rule's files that decide nothing about the person by themselves, and why. */
const NOT_A_FORM: Record<string, string> = {
  callerMarkedNotPerson: 'the caller\'s own mark only; every person decision goes on through a form above',
  callerSidHeader: 'the raw header; the ratchet refuses a route that decides the person from it alone',
  withRpcCaller: 'sets the socket scope the forms read',
}

/** The files whose exported functions are the rule (every route reaches the person decision through them). */
const RULE_FILES = [
  'src/web/routes/person-caller.ts',
  'src/web/routes/changed-by.ts',
  'src/web/ws/rpc-caller.ts',
  'src/core/sessions/request-caller.ts',
]
/** send-sent-by.ts also exports source tables: its forms are the ones that read a request or a socket. */
const SEND_SENT_BY = 'src/core/sessions/send-sent-by.ts'

function exportedFunctions(file: string): string[] {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
  return [...src.matchAll(/^export (?:async )?function (\w+)\s*(?:<[^>]*>)?\(([^)]*)\)/gm)].map((m) => ({ name: m[1], params: m[2] }))
    .filter(({ params }) => file !== SEND_SENT_BY || /\breq\b/.test(params) || params.trim() === '')
    .map(({ name }) => name)
}

const MODES: LocalProofMode[] = ['enforce', 'observe', 'off']
afterEach(() => setLocalProofModeForTest('off'))

describe('a browser under automation is never the person, in every form of the rule', () => {
  it('every exported function of the rule\'s files is probed here, or says why it decides nothing', () => {
    const missing = [...RULE_FILES, SEND_SENT_BY].flatMap((f) => exportedFunctions(f).map((name) => ({ f, name })))
      .filter(({ name }) => !(name in FORMS) && !(name in NOT_A_FORM))
      .map(({ f, name }) => `${f}: ${name}`)
    expect(missing, 'a new form of the person rule: add it to FORMS (it must refuse a browser under automation)').toEqual([])
  })

  it('every form the routes ratchet accepts is probed here', () => {
    const ratchet = fs.readFileSync(path.join(ROOT, 'tests/web/routes/no-sid-is-not-person-ratchet.test.ts'), 'utf8')
    const applies = /const APPLIES_RULE = \/\\b\(([^)]+)\)/.exec(ratchet)?.[1]
    expect(applies, 'the ratchet\'s APPLIES_RULE moved: read its forms here again').toBeTruthy()
    expect(applies!.split('|').filter((name) => !(name in FORMS))).toEqual([])
  })

  for (const mode of MODES) {
    it(`${mode}: the person's own request reads as the person, and the same request from an automated browser never does`, async () => {
      setLocalProofModeForTest(mode)
      for (const [name, read] of Object.entries(FORMS)) {
        expect(await read(), `${name}: the person's own request (control)`).toBe(true)
        for (const kind of ['webdriver', 'headless'] as const) {
          expect(await withAutomatedClient(kind, () => read()), `${name}: a ${kind} browser under automation`).toBe(false)
        }
      }
    })
  }
})
