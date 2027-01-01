/**
 * What a person typed around a switch of the engine is never dropped by the page: words edited in a
 * queued message that went out meanwhile, a message a failed switch held when its line is dismissed,
 * and the Transfer window's first instruction when the window is closed by a stray click. And a second
 * pick is never locked out while the first one is under way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { imageContextBlock } from '../../src/lib/attachment-headers'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
const PICTURE = imageContextBlock(['/up/fern.png'])
const calls: object[] = []
const BACK = { messageIds: ['es-1'], messages: ['Water the ferns.'], asSent: ['Water the ferns.'] }
vi.mock('@/api/engine-switch', async (orig) => ({
  ...(await orig<object>()),
  cancelEngineSwitch: async (_task: string, opts: { deliver?: boolean }) => { calls.push(opts); return { cancelled: true, ...(opts.deliver ? { delivered: true } : { back: BACK }) } },
}))

const store = new Map<string, string>()
const storage = {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) }, key: (i: number) => [...store.keys()][i] ?? null, clear: () => store.clear(),
  get length() { return store.size },
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let el: HTMLElement

const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
const g = globalThis as unknown as Record<string, unknown>
Object.defineProperty(dom.window, 'location', { value: { pathname: '/', href: 'http://localhost/', search: '' }, configurable: true })
Object.assign(g, { window: dom.window, document: dom.document, localStorage: storage, IS_REACT_ACT_ENVIRONMENT: true })
const doc = dom.document as unknown as Document
// Loaded while the file is collected, after the document they need: a hook's time limit never cuts them.
const M = await import('../../web/src/components/sessions/EngineSwitch')
const R = await import('../../web/src/hooks/useQueuedEditRescue')
const D = await import('../../web/src/utils/drafts')
const T = await import('../../web/src/components/transfer/TransferDialog')
const { sessionDraftKey } = await import('../../web/src/utils/composer-insert')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')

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

describe('the same while the person already writes in that box', () => {
  it('types the edited words in front, and leaves the caret where it was', () => {
    const key = sessionDraftKey('sid-new')
    D.writeDraft(D.draftKey('queued-edit', 'qm-3', 'h'), 'Water the ferns twice.')
    const sel = { from: 8, to: 8 }
    const box = { tagName: 'TEXTAREA', value: 'and the moss', getAttribute: (n: string) => (n === 'data-draft-key' ? key : null),
      get selectionStart() { return sel.from }, get selectionEnd() { return sel.to }, setSelectionRange: (a: number, b: number) => { sel.from = a; sel.to = b } }
    const d = doc as unknown as Record<string, unknown>
    Object.defineProperty(d, 'activeElement', { value: box, configurable: true })
    // As the box's own change handler does: what it holds is its draft.
    d.execCommand = (_c: string, _u: boolean, text: string) => { box.value = box.value.slice(0, sel.from) + text + box.value.slice(sel.to); D.writeDraft(key, box.value); return true }
    try {
      expect(R.rescueQueuedEdits('sid-new', ['qm-3'])).toBe(1)
      expect(box.value).toBe('Water the ferns twice.\n\nand the moss')
      expect(sel).toEqual({ from: 32, to: 32 })
    } finally { delete d.activeElement; delete d.execCommand }
  })
})

const CATALOG = [{ id: 'codex', displayName: 'Codex' }, { id: 'pi', displayName: 'Pi' }] as never
const server = (more: object) => ({ id: 'es-1', at: '2026-11-24T00:00:00.000Z', from_session_id: 'sid-old', to: { engine: 'codex' }, by: 'human', ...more }) as never
const line = (props: object) => createElement(MemoryRouter, null, createElement(M.EngineSwitchLine, {
  pick: null, catalog: CATALOG, taskId: 't-1', onUndo: () => {}, server: undefined, ...props,
} as never))

describe('a queued message handed back to the box while it was edited', () => {
  it('comes back with the edited words, and what was attached to it stays', () => {
    D.writeDraft(D.draftKey('queued-edit', 'qm-5', 'h'), 'Water the ferns twice.')
    const back = R.withOpenEdits({
      messageIds: ['qm-4', 'qm-5'], messages: ['Feed the hens.', `${PICTURE}Water the ferns.`],
      asSent: ['Feed the hens.', `${PICTURE}Water the ferns.`],
    })
    expect(back.asSent).toEqual(['Feed the hens.', `${PICTURE}Water the ferns twice.`])
    expect(D.shownDraft(D.draftKey('queued-edit', 'qm-5', 'h'))).toBe('')
  })
})

describe('the line over the message box', () => {
  const buttons = () => [...el.querySelectorAll('button')].map((b) => b.textContent)
  const press = (text: string) => act(async () => { [...el.querySelectorAll('button')].find((b) => b.textContent === text)!.click() })
  const show = (props: object) => act(async () => { root!.render(line(props)) })

  it('Dismiss of a switch that did not start gives its message back to the box', async () => {
    const given: object[] = []
    await show({ server: server({ state: 'failed', error: 'Codex is not installed', message: 'Water the ferns.' }), onHandBack: (d: object) => given.push(d) })
    await press('Dismiss')
    expect(calls).toEqual([{ only: 'es-1' }])
    expect(given).toEqual([BACK])
  })

  it('Cancel gives the message back to the box; Send here instead sends it and gives nothing back', async () => {
    const given: object[] = []
    await show({ server: server({ state: 'switching', step: 'writing_summary', message: 'Water the ferns.' }), onHandBack: (d: object) => given.push(d) })
    expect(buttons()).toEqual(['Send here instead', 'Cancel'])
    await press('Send here instead')
    expect([calls, given]).toEqual([[{ deliver: true }], []])
    await press('Cancel')
    expect(calls.at(-1)).toEqual({ only: 'es-1' })
    expect(given).toEqual([BACK])
  })

  it('a switch the person called off, or a later pick replaced, is no failure: no line at all', async () => {
    for (const error of ['cancelled', 'replaced by a newer switch']) {
      await show({ server: server({ state: 'failed', error }) })
      expect(el.textContent).toBe('')
    }
  })

  it('with two waiting each has its own button, and it stops that one alone', async () => {
    const waiting = [{ id: 'ep-1', at: '', source: 'ui', to: { engine: 'pi' }, message: 'And the moss.' }]
    await show({ server: server({ state: 'switching', step: 'writing_summary', message: 'Water the ferns.' }), waiting })
    expect(buttons()).toEqual(['Cancel Codex', 'Cancel Pi'])
    await press('Cancel Pi')
    await press('Cancel Codex')
    expect(calls).toEqual([{ only: 'ep-1' }, { only: 'es-1' }])
    // Past the point where the first can be stopped, the second still can.
    await show({ server: server({ state: 'switching' }), waiting })
    expect(buttons()).toEqual(['Cancel Pi'])
  })

  it('starts with what happens first, with its Cancel, before and after Walnut answers', async () => {
    await show({ sending: 'codex' })
    expect(el.textContent).toContain('Reading this conversation. Then Codex goes on from it.')
    expect(buttons()).toEqual(['Cancel'])
    for (const state of ['pending', 'switching']) {
      await show({ sending: 'codex', server: server({ state, step: 'reading' }) })
      expect(el.textContent).toContain('Reading this conversation. Then Codex goes on from it.')
      expect(buttons()).toEqual(['Cancel'])
    }
    await show({ server: server({ state: 'switching', step: 'writing_summary' }) })
    expect(el.textContent).toContain('Writing a summary of this conversation. Then Codex goes on from it.')
    await show({ server: server({ state: 'switching' }) })
    expect(el.textContent).toContain('Starting Codex')
    expect(buttons()).toEqual([])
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
