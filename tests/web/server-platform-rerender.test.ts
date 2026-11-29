/**
 * A component drawn before the server names its platform says "this Mac", and draws again with
 * "this computer" once the first config answer names a Linux server, with nothing else asking it
 * to (web/src/hooks/useHostDisplayLabel.ts useServerPlatform). The class is held by
 * tests/web/server-platform-render-guard.test.ts; this is one real member, mounted: the engine
 * switch line of a task moving to the server's own machine.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { noteServerPlatform } = await import('../../web/src/utils/host-display-label')
const { EngineSwitchLine } = await import('../../web/src/components/sessions/EngineSwitch')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')

/** A move to the server's own machine, queued until this turn ends. */
const MOVE = {
  id: 'es-1', state: 'pending', at: '2026-11-29T00:00:00.000Z', from_session_id: 'sid-old', move: true,
  to: { engine: 'claude', host: '__local__' }, by: 'human',
}

let root: ReturnType<typeof createRoot>
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  noteServerPlatform({ platform: 'darwin' })
})

const lineText = () => host.querySelector('[data-testid="engine-switch-line"]')?.textContent ?? ''

describe('the words for the server\'s machine follow the platform it names', () => {
  it('the engine switch line says "this computer" once a Linux server names itself, with no other render', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null,
        createElement(EngineSwitchLine, { pick: null, server: MOVE as never, catalog: [] as never, taskId: 't-1', onUndo: () => {} })))
    })
    expect(lineText()).toBe('You asked to move this task to this Mac. It moves when this turn ends.Cancel move')

    // Only the platform changes: no prop, state or parent render asks the line to draw again.
    await act(async () => { noteServerPlatform({ platform: 'linux' }) })
    expect(lineText()).toBe('You asked to move this task to this computer. It moves when this turn ends.Cancel move')

    await act(async () => { noteServerPlatform({ platform: 'darwin' }) })
    expect(lineText()).toBe('You asked to move this task to this Mac. It moves when this turn ends.Cancel move')
  })
})
