/**
 * What a person typed around a switch of the engine is never dropped by the page: words edited in a
 * queued message that went out meanwhile, a message a failed switch held when its line is dismissed,
 * and the Transfer window's first instruction when the window is closed by a stray click. And a second
 * pick is never locked out while the first one is under way.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
const calls: boolean[] = []
vi.mock('@/api/engine-switch', async (orig) => ({
  ...(await orig<object>()),
  cancelEngineSwitch: async (_task: string, deliver: boolean) => { calls.push(deliver); return { cancelled: true, words: 'Water the ferns.' } },
}))

const store = new Map<string, string>()
const storage = {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) }, key: (i: number) => [...store.keys()][i] ?? null, clear: () => store.clear(),
  get length() { return store.size },
}

let M: typeof import('../../web/src/components/sessions/EngineSwitch')
let R: typeof import('../../web/src/hooks/useQueuedEditRescue')
let D: typeof import('../../web/src/utils/drafts')
let T: typeof import('../../web/src/components/transfer/TransferDialog')
let sessionDraftKey: typeof import('../../web/src/utils/composer-insert').sessionDraftKey
let MemoryRouter: typeof import('../../web/node_modules/react-router-dom').MemoryRouter
let doc: Document
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let el: HTMLElement

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(dom.window, 'location', { value: { pathname: '/', href: 'http://localhost/', search: '' }, configurable: true })
  g.window = dom.window
  g.document = dom.document
  g.localStorage = storage
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  M = await import('../../web/src/components/sessions/EngineSwitch')
  R = await import('../../web/src/hooks/useQueuedEditRescue')
  D = await import('../../web/src/utils/drafts')
  T = await import('../../web/src/components/transfer/TransferDialog')
  ;({ sessionDraftKey } = await import('../../web/src/utils/composer-insert'))
  ;({ MemoryRouter } = await import('../../web/node_modules/react-router-dom'))
})
beforeEach(() => { store.clear(); calls.length = 0; el = doc.createElement('div'); doc.body.appendChild(el); root = createRoot(el) })
afterEach(async () => { await act(async () => { root!.unmount() }); doc.body.innerHTML = '' })

describe('a queued message that went out while it was edited', () => {
  it('leaves the edited words in the box of the session it went to, ahead of what is typed there', () => {
    D.writeDraft(D.draftKey('queued-edit', 'qm-1', 'h'), 'Water the ferns twice.')
    D.writeDraft(D.draftKey('queued-edit', 'qm-2', 'h'), 'Another row, still waiting.')
    D.writeDraft(sessionDraftKey('sid-new'), 'and the moss')
    expect(R.rescueQueuedEdits('sid-new', ['qm-1', 'qm-9'])).toBe(1)
    expect(D.shownDraft(sessionDraftKey('sid-new'))).toBe('Water the ferns twice.\n\nand the moss')
    expect(D.shownDraft(D.draftKey('queued-edit', 'qm-1', 'h'))).toBe('')
    expect(D.shownDraft(D.draftKey('queued-edit', 'qm-2', 'h'))).toBe('Another row, still waiting.')
    expect(R.rescueQueuedEdits('sid-new', ['qm-1'])).toBe(0)
  })
})

const CATALOG = [{ id: 'codex', displayName: 'Codex' }, { id: 'pi', displayName: 'Pi' }] as never
const server = (more: object) => ({ id: 'es-1', at: '2026-11-24T00:00:00.000Z', from_session_id: 'sid-old', to: { engine: 'codex' }, by: 'human', ...more }) as never
const line = (props: object) => createElement(MemoryRouter, null, createElement(M.EngineSwitchLine, {
  pick: null, catalog: CATALOG, taskId: 't-1', sessionId: 'sid-old', onUndo: () => {}, server: undefined, ...props,
} as never))

describe('the line over the message box', () => {
  it('Dismiss of a switch that did not start gives its message back to the box', async () => {
    await act(async () => { root!.render(line({ server: server({ state: 'failed', error: 'Codex is not installed', message: 'Water the ferns.' }) })) })
    const dismiss = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss')!
    await act(async () => { dismiss.click() })
    expect(calls).toEqual([false])
    expect(D.shownDraft(sessionDraftKey('sid-old'))).toBe('Water the ferns.')
  })

  it('names the engine the running switch goes to, not one picked after it', () => {
    const html = renderToStaticMarkup(line({ sending: 'pi', server: server({ state: 'switching', step: 'writing_summary' }) }))
    expect(html.replace(/<[^>]+>/g, '')).toContain('Then Codex goes on from it.')
  })
})

describe('a second pick', () => {
  it('is open while the first switch replaces this session, also once it stopped its turn and retired it', () => {
    const session = { claudeSessionId: 'sid-old', taskId: 't-1', archive_reason: 'engine_switched:codex' } as never
    const task = (state: string, from = 'sid-old') => ({ engine_switch: server({ state, from_session_id: from }) }) as never
    expect(M.switchesEngine(session, task('switching'))).toBe(true)
    expect(M.switchesEngine(session, task('done'))).toBe(false)
    expect(M.switchesEngine(session, task('switching', 'sid-other'))).toBe(false)
    expect(M.switchesEngine({ claudeSessionId: 'sid-old', taskId: 't-1' } as never, undefined)).toBe(true)
  })
})

describe('the Transfer window', () => {
  it('opened again, asks its form for the first instruction that was typed there', async () => {
    D.writeDraft(D.draftKey('transfer', 't-1', 'message'), 'Water the ferns first.')
    const patches: object[] = []
    const props = (ready: boolean) => ({
      options: ready ? { taskId: 't-1', source: { engine: 'claude', host: '__local__' }, hosts: [], engines: [] } : null,
      form: ready ? { message: '', customPath: '', dir: 'same', engine: 'claude', host: '__local__' } : null,
      loadError: null, busy: false, error: null, onChange: (p: object) => { patches.push(p) }, onSubmit: () => {}, onClose: () => {}, onRetryLoad: () => {},
    })
    // The window opens with nothing loaded; the task's id and the form then come in one render.
    const Probe = ({ ready }: { ready: boolean }) => { T.useKeptWords(props(ready) as never); return null }
    await act(async () => { root!.render(createElement(Probe, { ready: false })) })
    await act(async () => { root!.render(createElement(Probe, { ready: true })) })
    expect(patches).toEqual([{ message: 'Water the ferns first.' }])
  })
})
