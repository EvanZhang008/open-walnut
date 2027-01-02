/** What the process manager says an engine session does now (engine-direct.ts live), from its worker and its journal alone. */
import { expect, it } from 'vitest'
import { createEngineDirect } from '../../src/providers/engine-direct.js'

const ROW = { home: '/fixture/home', sid: '40000000-0000-4000-8000-0000000000c9', runtimeId: 'acp-painter' }
type Turn = { active: boolean; control: boolean; asks?: string; lastEnd?: { isError: boolean; aborted: boolean } } | null
const live = (turn: Turn, known = true) => createEngineDirect({
  turnOf: (id: string) => (turn && id === ROW.runtimeId ? { ended: 0, leftRunning: false, ...turn } : null),
  journalOf: () => ({ path: '/streams/acp-painter.acp.jsonl', known }),
} as never).live(ROW)

it('a worker that runs says its turn, how the last one ended and what it waits on', () => {
  expect(live({ active: true, control: false, asks: 'perm-1' })).toMatchObject({ worker: true, state: 'running', foldState: { turnActive: true }, pendingCtrl: { reqId: 'perm-1' } })
  expect(live({ active: false, control: false, lastEnd: { isError: true, aborted: false } })).toMatchObject({ state: 'running', foldState: { turnActive: false, lastResult: { isError: true } }, pendingCtrl: null })
  // Its journal is not read for it: a start that has written nothing yet runs all the same.
  expect(live({ active: false, control: true }, false)).toMatchObject({ state: 'running', foldState: { turnActive: true } })
})

it('with no worker: ended when it ran here, and not known when it never did or is still being taken over', () => {
  expect(live(null)).toMatchObject({ worker: true, state: 'dead' })
  expect(live(null, false)).toBeUndefined()
})
