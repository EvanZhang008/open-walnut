/**
 * A chat panel that mounts sets few of its states to the value they already hold, and its first
 * run after the mount is for values that moved.
 *
 * React starts no render for a setter called with the value its state holds, but it keeps the call
 * in the hook's queue (web/src/hooks/useSetOnChange.ts tells the rule). A panel that mounts made
 * dozens of them: "clear this when the session changes" written as an effect on the session id,
 * which also runs at mount, and reads that say "not loading, no error" to states that say so.
 * And where the cleared thing is a list, the mount handed the panel a new empty list for the empty
 * list it held: a value that did change, so the body (over a thousand hooks) ran for it and every
 * part that takes the list drew again.
 *
 * Counted on the rig of tests/web/session-panel-draws.test.ts (real React over linkedom, the fake
 * server of helpers/panel-net.ts), an Org node's panel mounting behind Home's two columns:
 *  - the setter calls of the panel's body and of its chat history that gave the value held
 *    (helpers/draw-cause.ts `traceSets`: every state of the two components is handed out with its
 *    setter wrapped). 2026-12-22: 58 on the body and 25 on the history, now 3 and 6;
 *  - the same for a setter called with a function that hands back the value last rendered, which
 *    React keeps in the queue all the same (the watch asks the function what it would make of
 *    that value): 2 on the body and 4 on the history, none taken away yet;
 *  - the hook values that differ in the body's first run after its mount: 16 then, 6 of them an
 *    empty list for an empty list and 4 an object for an object with the same content. Now the 6
 *    that moved (the slash commands and the history loading, the title row's element, the thread
 *    tree read, the viewed times).
 * All three are ceilings, only ever lowered, in the commit that takes a call away. The lines of
 * what is left are printed when one is passed, by the state's place and the call's.
 *
 * What is left, by name:
 *  - the body: the session's record set to the copy it started from and the fetched task set to
 *    none (SessionPanel.tsx, both states are also set with a function of the state), and the title
 *    row's measure (useTitleRowTight.ts);
 *  - the history: five states of SessionChatHistory.tsx itself and the stream's "not streaming"
 *    (useSessionStream.ts, set with a function elsewhere);
 *  - with a function: the saved messages' list emptied while empty (useSavedMessages.ts) and the
 *    title row's band on the body, the stream's blocks and flag on the history (useSessionStream.ts).
 */
import { afterAll, expect, it, vi } from 'vitest'

vi.mock('../../web/node_modules/react/index.js', async (orig) => (await import('./helpers/draw-cause')).wrapReact(await orig<Record<string, unknown>>()))
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet } from './helpers/panel-net'
import { causesSince, drawMark, resetSets, setsMade, stopWatchingDraws, traceSets, watchDraws } from './helpers/draw-cause'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'

const A = 'sess-garden-a'
const B = 'sess-garden-b'
const N1 = 'sess-garden-n1'
const SHED = 'sess-garden-shed'

/** The most setter calls that give the value held, as an Org node's panel mounts: by the component whose state it is. */
const EQUAL_SETS_AT_MOUNT = { SessionPanelBody: 3, SessionChatHistory: 6 }
/** The same for a setter called with a function that hands back the value last rendered. */
const HANDED_BACK_AT_MOUNT = { SessionPanelBody: 2, SessionChatHistory: 4 }
/** The most hook values that differ in the body's first run after its mount. */
const CHANGED_IN_FIRST_RUN = 6

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
await loadPanelModules()

// Before any panel mounts: a watched component's setters are handed out wrapped from here on.
watchDraws(/^(SessionPanelBody|SessionChatHistory)\d*$/)
traceSets(true)

let rig: PanelRig | null = null

afterAll(async () => {
  traceSets(false)
  stopWatchingDraws()
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

it('an Org node\'s panel mounting: the setter calls that give the value held, and the values that differ in the body\'s first run after', async () => {
  resetNet()
  addSession(A, 'tomato'); addSession(B, 'bean'); addSession(N1, 'leek'); addSession(SHED, 'chard')
  net.linked = SHED
  rig = await mountPanelRig({ columns: [A, B] })
  await rig.go('/org')
  resetSets()
  const mark = drawMark()
  await rig.go(`/org?node=${N1}`)

  const made = setsMade()
  const equal = made.filter((set) => set.same === true)
  const of = (sets: typeof made, component: string) => sets.filter((set) => set.where.startsWith(`${component}:`)).map((set) => `${set.where} | set from ${set.from}`).sort()
  const read = { SessionPanelBody: of(equal, 'SessionPanelBody'), SessionChatHistory: of(equal, 'SessionChatHistory') }
  const back = made.filter((set) => set.same === 'fn same')
  const handed = { SessionPanelBody: of(back, 'SessionPanelBody'), SessionChatHistory: of(back, 'SessionChatHistory') }
  const firstRun = causesSince(mark).find((draw) => draw.component.replace(/\d+$/, '') === 'SessionPanelBody')
  console.log(`\n=====EQUAL-SETS-AT-MOUNT=====\nbody ${read.SessionPanelBody.length}, history ${read.SessionChatHistory.length}; with a function that hands the value back: body ${handed.SessionPanelBody.length}, history ${handed.SessionChatHistory.length}; values that differ in the body's first run after its mount: ${firstRun?.changed.length ?? '(no run)'}\n`
    + `${[...read.SessionPanelBody, ...read.SessionChatHistory].map((line) => `  ${line}`).join('\n')}\n-- with a function that hands the value back --\n${[...handed.SessionPanelBody, ...handed.SessionChatHistory].map((line) => `  ${line}`).join('\n')}\n`
    + `-- the body's first run after its mount --\n${(firstRun?.changed ?? []).map((line) => `  ${line}`).join('\n')}\n=====END=====`)

  expect(equal.length, 'the watch saw the mount\'s setter calls').toBeGreaterThan(0)
  for (const [component, most] of Object.entries(EQUAL_SETS_AT_MOUNT)) {
    const lines = read[component as keyof typeof read]
    expect(lines.length > most ? lines : [], `${component}: ${lines.length} setter calls gave the value held as the panel mounted (at most ${most})`).toEqual([])
  }
  for (const [component, most] of Object.entries(HANDED_BACK_AT_MOUNT)) {
    const lines = handed[component as keyof typeof handed]
    expect(lines.length > most ? lines : [], `${component}: ${lines.length} setter calls gave a function that hands the value back as the panel mounted (at most ${most})`).toEqual([])
  }
  expect(firstRun, 'the body ran again after its mount').toBeTruthy()
  const changed = firstRun!.changed
  expect(changed.length > CHANGED_IN_FIRST_RUN ? changed : [], `${changed.length} hook values differ in the body's first run after its mount (at most ${CHANGED_IN_FIRST_RUN})`).toEqual([])
}, 120_000)
