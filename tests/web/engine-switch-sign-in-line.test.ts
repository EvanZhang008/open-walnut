/**
 * A switch refused for want of the engine's sign-in (server: core/sessions/engine-switch.ts
 * signInRefusal, which records the one not-signed-in sentence as the switch's error) reads as
 * that sign-in on the composer's switch line, with the way to it: "Open Settings to sign in". Any
 * other failure still reads its own error, as before.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { notSignedInSentence } from '../../src/core/agents/engine-sign-in-words.js'

let EngineSwitchLine: typeof import('../../web/src/components/sessions/EngineSwitch').EngineSwitchLine
let MemoryRouter: typeof import('../../web/node_modules/react-router-dom').MemoryRouter
beforeAll(async () => {
  ;({ EngineSwitchLine } = await import('../../web/src/components/sessions/EngineSwitch'))
  ;({ MemoryRouter } = await import('../../web/node_modules/react-router-dom'))
})

const CATALOG = [{ id: 'antigravity', displayName: 'Antigravity' }] as never

function line(error: string): string {
  const server = {
    id: 'es-1', state: 'failed', at: '2026-11-24T00:00:00.000Z', from_session_id: 'sid-old',
    to: { engine: 'antigravity', host: '__local__' }, by: 'human', error, message: 'are you there?',
  }
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(EngineSwitchLine, { pick: null, server: server as never, catalog: CATALOG, taskId: 't-1', onUndo: () => {} })))
}

const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;|&#39;/g, "'")

describe('the line while the summary is written', () => {
  const writing = (more: Record<string, unknown>) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(EngineSwitchLine, {
    pick: null, catalog: CATALOG, taskId: 't-1', onUndo: () => {},
    server: { id: 'es-2', state: 'switching', step: 'writing_summary', at: '2026-11-24T00:00:00.000Z', from_session_id: 'sid-old', to: { engine: 'antigravity' }, by: 'human', ...more } as never,
  })))

  it('names what comes next, with Cancel; a message sent with the pick is shown and can go here instead', () => {
    expect(text(writing({}))).toBe('Writing a summary of this conversation. Then Antigravity goes on from it.Cancel')
    expect(text(writing({ message: 'Water the seedlings.' }))).toBe('Writing a summary of this conversation. Then Antigravity goes on from it, with: Water the seedlings.Send here insteadCancel')
  })
})

describe('the line of a move', () => {
  it('names the machine as the page does, by its label', async () => {
    const { seedHostStatus, __resetHostStatusForTests } = await import('../../web/src/hooks/useHostStatus')
    seedHostStatus({ host: 'shed-box', label: 'Shed box', state: 'ready' } as never)
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(EngineSwitchLine, {
      pick: null, catalog: CATALOG, taskId: 't-1', onUndo: () => {},
      server: { id: 'es-3', state: 'switching', move: true, at: '2026-11-24T00:00:00.000Z', from_session_id: 'sid-old', to: { engine: 'antigravity', host: 'shed-box' }, by: 'human' } as never,
    })))
    __resetHostStatusForTests()
    expect(text(html)).toContain('conversation to Shed box')
  })
})

describe('a panel whose switch was followed at once by another', () => {
  it('goes to the task\'s session, and stays while its own switch is the task\'s', async () => {
    const { switchedPast } = await import('../../web/src/components/sessions/EngineSwitch')
    const task = (from: string, now: string) => ({ session_id: now, engine_switch: { from_session_id: from } }) as never
    expect(switchedPast(task('sid-second', 'sid-second'), 'sid-first')).toBe('sid-second')
    expect(switchedPast(task('sid-second', 'sid-third'), 'sid-first')).toBe('sid-third')
    expect(switchedPast(task('sid-first', 'sid-second'), 'sid-first')).toBeUndefined()
    expect(switchedPast(task('sid-zero', 'sid-first'), 'sid-first')).toBeUndefined()
    expect(switchedPast(undefined, 'sid-first')).toBeUndefined()
  })
})

describe('a pick that waits behind another switch', () => {
  const at = '2026-11-24T00:00:00.000Z'
  const waiting = [{ id: 'ep-1', at, source: 'ui', to: { engine: 'antigravity' }, message: 'Water the seedlings.' }]
  const shown = (server: Record<string, unknown> | undefined) => text(renderToStaticMarkup(createElement(MemoryRouter, null, createElement(EngineSwitchLine, {
    pick: null, catalog: CATALOG, taskId: 't-1', sessionId: 'sid-old', onUndo: () => {}, waiting: waiting as never,
    server: server && { id: 'es-2', at, from_session_id: 'sid-old', to: { engine: 'antigravity' }, by: 'human', ...server } as never,
  }))))

  it('is named with its message in every state, and can be called off', () => {
    const next = 'Next it switches to Antigravity, with: Water the seedlings.'
    for (const server of [undefined, { state: 'pending' }, { state: 'switching', step: 'writing_summary' }, { state: 'switching' }, { state: 'done' }, { state: 'failed', error: 'x' }]) {
      expect(shown(server), JSON.stringify(server)).toContain(next)
      expect(shown(server), JSON.stringify(server)).toContain('Cancel')
    }
  })
})

describe('the failed engine switch line', () => {
  it('a missing sign-in says so once, and leads to Settings', () => {
    const html = line(notSignedInSentence('antigravity', 'this Mac'))
    expect(text(html)).toContain('The switch to Antigravity did not start: Antigravity is not signed in on this Mac. The task stays on this session.')
    expect(text(html)).not.toContain('..')
    expect(html).toContain('data-testid="engine-sign-in-open-settings"')
    // The held message still offers Send here and Dismiss.
    expect(text(html)).toContain('Your message was not sent: are you there?')
    expect(text(html)).toContain('Send here')
    expect(text(html)).toContain('Dismiss')
  })

  it('while the summary is written it says so, names the host, and can be called off', () => {
    const at = (to: Record<string, unknown>, move?: true) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(EngineSwitchLine, {
      pick: null, catalog: CATALOG, taskId: 't-1', onUndo: () => {},
      server: { id: 'es-2', state: 'switching', step: 'writing_summary', at: '2026-12-31T00:00:00.000Z', from_session_id: 'sid-old', to, by: 'human', ...(move ? { move } : {}) } as never,
    })))
    expect(text(at({ engine: 'claude', host: 'devbox' }, true))).toBe('Writing a summary of this conversation. Then this task moves to devbox and goes on from it.Cancel move')
    expect(text(at({ engine: 'antigravity' }))).toBe('Writing a summary of this conversation. Then Antigravity goes on from it.Cancel')
  })

  it('any other failure reads its own error, with no sign-in way', () => {
    const html = line('engine would not start')
    expect(text(html)).toContain('The switch to Antigravity did not start: engine would not start. The task stays on this session.')
    expect(html).not.toContain('engine-sign-in-open-settings')
  })
})
