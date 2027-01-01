/**
 * What a transfer tells the page once its window is gone: which column the task has (one, whichever of its sessions stands
 * there), what the line over the message box says of a switch the panel itself has not taken in yet, and how the watch of
 * a transfer ends when Walnut goes away under it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
const heard = new Map<string, Set<(data: unknown) => void>>()
vi.mock('@/hooks/useWebSocket', async () => {
  const { useEffect } = await import('../../web/node_modules/react/index.js')
  return { useEvent: (name: string, fn: (data: unknown) => void) => {
    useEffect(() => {
      const set = heard.get(name) ?? heard.set(name, new Set()).get(name)!
      set.add(fn)
      return () => { set.delete(fn) }
    })
  } }
})
const answers: Array<() => unknown> = []
let first: object
vi.mock('@/api/client', async (orig) => ({
  ...(await orig<object>()),
  apiPost: async () => first,
  apiGet: async () => answers.shift()!(),
}))

const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
Object.defineProperty(dom.window, 'location', { value: { pathname: '/', href: 'http://localhost/', search: '' }, configurable: true })
Object.assign(globalThis as object, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
const { columnShowing, noteGoesOn } = await import('../../web/src/utils/open-session')
const { standingColumn } = await import('../../web/src/pages/task-column')
const { EngineSwitchLine } = await import('../../web/src/components/sessions/EngineSwitch')
const { ApiError } = await import('../../web/src/api/client')
const { transferTask } = await import('../../web/src/api/transfer')
const { deliveryMeta } = await import('../../web/src/components/sessions/delivery-meta')
const { waitsForNextSession, wokenFor } = await import('../../web/src/components/sessions/queued-wait')
const { beingDialed, foundAway } = await import('../../web/src/components/transfer/hosts-asked')
const { MOVE_HELD_REASON, SWITCH_HELD_REASON, EDIT_HELD_REASON, COLD_HOLD_REASON } = await import('../../src/core/relay-fates')

describe('which column a task has', () => {
  const strip = [{ id: 's-one' }, { id: 'neighbour' }]
  afterEach(() => noteGoesOn('s-one', undefined))

  it('is the one that shows the session, before the one it came from', () => {
    expect(columnShowing(strip, 's-two', 's-one')).toBe('s-one')
    expect(columnShowing([...strip, { id: 's-two' }], 's-two', 's-one')).toBe('s-two')
    expect(columnShowing(strip, 's-two')).toBeUndefined()
  })

  it('is the one still on the session before, while that one waits for its reader', () => {
    noteGoesOn('s-one', 's-two')
    expect(columnShowing(strip, 's-two')).toBe('s-one')
    // A second transfer, from a session no column ever showed.
    expect(columnShowing(strip, 's-three', 's-two')).toBe('s-one')
    noteGoesOn('s-one', undefined)
    expect(columnShowing(strip, 's-two')).toBeUndefined()
  })
})

describe('where a transferred task stands', () => {
  const strip = [{ id: 's-one', locked: false }, { id: 'neighbour', locked: false }]
  const on = (session_id: string) => ({ id: 't-1', session_id, session_ids: [session_id] }) as never
  afterEach(() => noteGoesOn('s-one', undefined))

  it('its column goes on to the new session', () => {
    expect(standingColumn(strip, on('s-one'), 's-two', 's-one')).toEqual({ id: 's-one', goesOn: true })
    expect(standingColumn([{ id: 'neighbour', locked: false }], on('s-one'), 's-two', 's-one')).toBeNull()
  })

  it('a column held for its reader goes on to the newest, though it never showed the one before', () => {
    noteGoesOn('s-one', 's-two')
    expect(standingColumn(strip, on('s-two'), 's-three', 's-two')).toEqual({ id: 's-one', goesOn: true })
  })

  it('a column that went on before Walnut said it took the transfer is the task\'s, and never goes back', () => {
    const went = [{ id: 's-two', locked: false }, { id: 'neighbour', locked: false }]
    expect(standingColumn(went, on('s-two'), 's-one', 's-one')).toEqual({ id: 's-two', goesOn: false })
    const further = [{ id: 's-three', locked: false }]
    expect(standingColumn(further, on('s-three'), 's-two', 's-one')).toEqual({ id: 's-three', goesOn: false })
  })
})

describe('the watch of a transfer', () => {
  beforeEach(() => { vi.useFakeTimers(); answers.length = 0; first = { state: 'running', transferId: 'xf-1' } })
  afterEach(() => { vi.useRealTimers() })

  it('goes on through a Walnut that does not answer, and hears the result', async () => {
    answers.push(() => { throw new TypeError('Failed to fetch') }, () => ({ state: 'running', transferId: 'xf-1' }), () => ({ state: 'done', taskId: 't-1', sessionId: 's-2' }))
    const taken = vi.fn()
    const end = transferTask('t-1', {}, taken)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(await end).toMatchObject({ sessionId: 's-2' })
    expect(taken).toHaveBeenCalledTimes(1)
  })

  it('is taken only once the task shows it: a target still being asked keeps the window, where a refusal is read', async () => {
    answers.push(() => ({ state: 'running', transferId: 'xf-1', checking: true }), () => { throw new TypeError('Failed to fetch') }, () => { throw new ApiError('Attic cannot be reached now.', 502) })
    first = { state: 'running', transferId: 'xf-1', checking: true }
    const taken = vi.fn()
    const end = transferTask('t-1', {}, taken).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(await end).toBeInstanceOf(ApiError)
    expect(taken).not.toHaveBeenCalled()
  })

  it('ends with the answer of a Walnut that no longer knows it', async () => {
    answers.push(() => { throw new TypeError('Failed to fetch') }, () => { throw new ApiError('No such transfer', 404, { code: 'transfer_not_found' } as never) })
    const end = transferTask('t-1', {}).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await end).toBeInstanceOf(ApiError)
  })
})

describe('the line over the message box', () => {
  const catalog = [{ id: 'claude', displayName: 'Claude' }, { id: 'codex', displayName: 'Codex' }] as never
  const base = { pick: null, waiting: undefined, catalog, taskId: 't-1', sessionId: 's-1', engine: 'claude', onUndo: () => {} }
  const writing = { id: 'es-1', state: 'switching', step: 'writing_summary', from_session_id: 's-1', to: { engine: 'codex' } } as never
  let root: { render: (n: unknown) => void; unmount: () => void }
  let el: HTMLElement
  beforeEach(() => { el = (dom.document as unknown as Document).createElement('div'); root = createRoot(el) })
  afterEach(async () => { await act(async () => { root.unmount() }) })
  const draw = (props: object) => act(async () => { root.render(createElement(EngineSwitchLine as never, { ...base, ...props } as never)) })
  const line = () => el.querySelector('[data-testid="engine-switch-line"]')
  const keys = () => [...el.querySelectorAll('button')].map((b) => b.textContent)

  it('offers no Cancel once the switch is done, though the panel still holds the task as it was when typing began', async () => {
    await draw({ server: writing })
    expect(line()?.textContent).toContain('Writing a summary')
    expect(keys()).toEqual(['Cancel'])
    await act(async () => { for (const fn of heard.get('task:updated') ?? []) fn({ task: { id: 't-1', engine_switch: { ...(writing as object), state: 'done', step: undefined, session_id: 's-2' } } }) })
    expect(line()?.textContent).toBe('Starting Codex from this task\'s conversation\u2026')
    expect(keys()).toEqual([])
  })

  it('leaves another task\'s news alone', async () => {
    await draw({ server: writing })
    await act(async () => { for (const fn of heard.get('task:updated') ?? []) fn({ task: { id: 't-2', engine_switch: { ...(writing as object), state: 'done' } } }) })
    expect(keys()).toEqual(['Cancel'])
  })

  it('names who has the task only when the panel does not show that engine already', async () => {
    await draw({ ready: true, readyOn: { id: 'es-2', state: 'done', from_session_id: 's-2', session_id: 's-3', to: { engine: 'codex' } } })
    expect(line()?.textContent).toContain('Codex has taken this task over.')
    await draw({ ready: true, readyOn: { id: 'es-2', state: 'done', from_session_id: 's-2', session_id: 's-3', to: { engine: 'claude' } } })
    expect(line()?.textContent).toContain('This task goes on in a newer session.')
    expect(line()?.textContent).not.toContain('Claude')
  })

  it('says of an earlier session where its words go', async () => {
    await draw({ earlierOf: { engine: 'codex' } })
    expect(line()?.textContent).toBe('Earlier session. What you send goes to the current one, Codex.')
  })

  it('tells how a transfer whose window was gone ended, a move as a move', async () => {
    await draw({ refused: { engine: 'codex', error: 'Codex is not installed there.' } })
    expect(line()?.textContent).toContain('The switch to Codex did not start: Codex is not installed there.')
    await draw({ refused: { engine: 'claude', host: 'workshop', error: 'If the task stays here, transfer it again.', unconfirmed: true } })
    expect(line()?.textContent).toMatch(/^The move to workshop is not confirmed:/)
  })
})

describe('one short text under a message that waits for the next session', () => {
  it('reads Queued, on a phone too, and only the two reasons of a switch do', () => {
    expect([SWITCH_HELD_REASON, MOVE_HELD_REASON].map(waitsForNextSession)).toEqual([true, true])
    expect([EDIT_HELD_REASON, COLD_HOLD_REASON, undefined].map(waitsForNextSession)).toEqual([false, false, false])
    expect(deliveryMeta({ status: 'received', turnRunning: false, ageMs: 60_000, forNextSession: true })?.text).toBe('Queued')
  })
})

describe('a message that waits for the engine its task just came back to', () => {
  it('is one sent around the takeover, not a later one, nor one of a session no switch brought', () => {
    const at = '2026-10-20T10:00:00.000Z'
    expect(wokenFor('2026-10-20T10:00:01.000Z', at)).toBe(true)
    expect(wokenFor('2026-10-20T09:59:40.000Z', at)).toBe(true)
    expect(wokenFor('2026-10-20T10:05:00.000Z', at)).toBe(false)
    expect(wokenFor('2026-10-20T10:00:01.000Z', undefined)).toBe(false)
    expect(wokenFor(undefined, at)).toBe(false)
  })
})

describe('a machine being asked', () => {
  it('is one on its way: not one that is up, never dialed, or known to be away', () => {
    const at = (phase: string, more: object = {}) => beingDialed({ connected: false, phase, ...more } as never)
    expect(['ssh', 'probe', 'queued'].map((p) => at(p))).toEqual([true, true, true])
    expect([at('idle'), at('failed'), at('off'), at('ssh', { connected: true }), at('reconnecting', { lastError: 'timed out' })]).toEqual([false, false, false, false, false])
  })

  it('is one just found away too, until the window\'s options say so', () => {
    const at = (phase: string, more: object = {}) => foundAway({ connected: false, phase, ...more } as never)
    expect([at('failed'), at('reconnecting', { lastError: 'timed out' })]).toEqual([true, true])
    // One whose link only just dropped, or that the machine's own sleep cut, can be picked: a transfer waits for it.
    expect([at('reconnecting'), at('idle'), at('failed', { connected: true }), at('reconnecting', { lastError: 'timed out', lastWoke: '2026-10-20T10:00:00Z' })]).toEqual([false, false, false, false])
  })
})
