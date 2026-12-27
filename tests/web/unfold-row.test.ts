/**
 * A jump to a row in a fold asks for the row; the fold that holds it opens as it is drawn (useUnfoldRow.ts). 2026-12-27:
 * the folds were looked up in a list of the ones drawn so far, so a fold never drawn before stayed shut, 104 presses of 104.
 * And it is asked for only as long as the jump is on its way: a fold he shuts stays shut.
 * The chat's own part, in a browser: tests/e2e/browser/session-outline-window.spec.ts.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { JumpLanding } from '../../web/src/components/sessions/jump-landing'

const { useUnfoldRow } = await import('../../web/src/components/sessions/useUnfoldRow')
const { _clearTurnFolds, foldIsOpen, useTurnFold } = await import('../../web/src/components/sessions/TurnFolds')

type Folds = Record<string, string[]>
let root: ReturnType<typeof createRoot>
let ask: ReturnType<typeof useUnfoldRow>['ask']
/** A timeline that draws these folds, each with the rows it holds. */
function Timeline({ folds }: { folds: Folds }) {
  const unfold = useUnfoldRow()
  ask = unfold.ask
  for (const [key, rows] of Object.entries(folds)) for (const id of rows) unfold.holds(id, key)
  return Object.keys(folds).map((key) => createElement(FoldRow, { key, foldKey: key }))
}
/** How each fold's row stood in each commit that drew it. */
let drawnAs: string[] = []
function FoldRow({ foldKey }: { foldKey: string }) {
  const [isOpen] = useTurnFold(foldKey)
  useLayoutEffect(() => { drawnAs.push(`${foldKey} ${isOpen ? 'open' : 'shut'}`) })
  return null
}
const draw = (folds: Folds) => act(async () => { root.render(createElement(Timeline, { folds })) })
const open = (key: string) => foldIsOpen(key, null)
const jump = () => { let on = true; return { wanted: () => on, end: () => { on = false } } as unknown as JumpLanding }

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(() => { _clearTurnFolds(); drawnAs = []; root = createRoot(document.createElement('div')) })
afterEach(async () => { await act(async () => root.unmount()) })

describe('the folds a row asked for is in', () => {
  it('open as they are drawn, one in another as well, and no other', async () => {
    await draw({ late: ['z'] })
    await act(async () => ask('a', jump()))
    await draw({ late: ['z'], turn: ['a', 'b'], words: ['a'] })
    expect([open('turn'), open('words'), open('late')]).toEqual([true, true, false])
  })

  it('open when they are drawn already', async () => {
    await draw({ turn: ['a'] })
    expect(open('turn')).toBe(false)
    await act(async () => ask('a', jump()))
    expect(open('turn')).toBe(true)
  })

  it('open under the name a fold takes on the way, as rows above join it', async () => {
    await draw({ 'turn:b': ['b', 'a'] })
    await act(async () => ask('a', jump()))
    await draw({ 'turn:0': ['0', 'b', 'a'] })
    expect(open('turn:0')).toBe(true)
    // Never shut for a commit: the place kept through it is measured with the rows in.
    expect(drawnAs).not.toContain('turn:0 shut')
  })

  it.each([
    ['the jump is over, there or stopped by him', (j: JumpLanding) => j.end()],
    ['another row is asked for', () => ask('z', jump())],
    ['the find bar asked, and that commit is drawn', () => ask('a', null)],
  ] as const)('stay as he leaves them once %s', async (_when, over) => {
    await draw({ turn: ['a'] })
    const j = jump()
    await act(async () => ask('a', j))
    await act(async () => { over(j) })
    // He shuts it: it is drawn again, for anything that happens in the chat.
    _clearTurnFolds()
    await draw({ turn: ['a', 'b'] })
    expect(open('turn')).toBe(false)
  })

  it('open for the find bar in the commit that draws the row', async () => {
    await draw({})
    await act(async () => { ask('a', null); root.render(createElement(Timeline, { folds: { turn: ['a'] } })) })
    expect(open('turn')).toBe(true)
  })
})
