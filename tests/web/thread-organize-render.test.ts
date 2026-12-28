/**
 * Organize on the Threads page as it is drawn (experiment threads_organize), with real React on a DOM
 * and no call leaving the page (web/src/api/org-organize.ts is mocked, its pure helpers kept):
 *
 *   - the menu: "Loading…" until both reads are in, then one row per action with TWO controls, each
 *     with its own name; a row with nobody to ask does nothing when pressed but is still read
 *     (aria-disabled), while its "View prompt" still works; only the rows are inside role="menu",
 *     the lines around them its description; Compact switched off and the "Merges" row; a failed
 *     read says so with a Retry that reads again; a preview the server cut short can be pressed;
 *   - the confirm of every press: whom it asks, whose cards it leaves out, and that a message sent
 *     cannot be taken back;
 *   - the panel: asking, whom it asked, a failure with its Retry, the agents it was not delivered to;
 *   - the merges: each with one Undo, a refused Undo says why and stays, from the server's list;
 *   - the prompt dialog: whose words are in force, what the server never allows, a refused save in
 *     the server's sentence with the typed words kept, a draft that outlives the dialog, and an
 *     emptied field that cannot be saved;
 *   - the Outdated mark, only while the flag holds;
 *   - the key wired to a press: it asks first, then makes ONE call, whichever row; a Retry sends the
 *     same id again; with the switch off nothing of it exists.
 *
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { scanCss } from './css-scan'
import { createElement, act } from '../../web/node_modules/react/index.js'

const page = vi.hoisted(() => ({
  flags: {} as Record<string, boolean>,
  /** The draft store of the test: text per key, kept across mounts. */
  drafts: new Map<string, string>(),
  actions: vi.fn(), preview: vi.fn(), runAction: vi.fn(), merges: vi.fn(), undoMerge: vi.fn(), save: vi.fn(), reset: vi.fn(),
  confirm: vi.fn(),
}))

// No call goes out: every call of the module is the test's, its pure helpers stay the product's.
vi.mock('../../web/src/api/org-organize', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchOrganizeActions: page.actions, fetchOrganizePreview: page.preview, runOrganize: page.runAction,
  fetchOrganizeMerges: page.merges,
  saveOrganizePrompt: page.save, resetOrganizePrompt: page.reset,
}))
// A merge is undone by the card's one door (ThreadUndoLine.tsx), never by a call of Organize's own.
vi.mock('../../web/src/api/org-threads', async (orig) => ({ ...(await orig<Record<string, unknown>>()), undoOrgThreadChange: page.undoMerge }))
// The socket is never reached: every method of it a no-op (one that subscribes hands back its own undo).
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => page.flags, useExperimental: (k: string) => !!page.flags[k], experimentalOn: (k: string) => !!page.flags[k] }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
// What needs a laid out page: the menu's place, the overlay layers, the dialog's focus trap and scroll lock.
vi.mock('../../web/src/hooks/useMenuPlacement', () => ({
  useMenuPlacement: () => ({ top: 40, right: 16, maxHeight: 480, side: 'down' }),
  menuPlacementStyle: (p: { top: number; right: number; maxHeight: number } | null) => (p ? { position: 'fixed', top: p.top, right: p.right, maxHeight: p.maxHeight } : {}),
}))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {}, registerModalOrder: () => () => {}, hasOpenOverlayLayer: () => false, overlayLayerDepth: () => 0 }))
vi.mock('../../web/src/hooks/useModalOverlay', () => ({ useModalOverlay: () => ({ current: () => {}, parent: null }), lockScroll: () => {}, unlockScroll: () => {}, hasActiveModalOverlay: () => false, closeModalOverlays: () => {} }))
vi.mock('../../web/src/hooks/useDialogFocus', () => ({ useDialogFocus: () => {}, tabStops: () => [], nextTabStop: () => null }))
vi.mock('../../web/src/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => false, isPhoneLayout: () => false, markNotAPhone: () => {}, homeColumnsField: () => 'homeColumns', PHONE_LAYOUT_QUERY: '' }))
// The product's dialog is not mounted here: an ask is the test's to answer.
vi.mock('../../web/src/hooks/useConfirm', () => ({ useConfirm: () => page.confirm, useAlert: () => async () => {}, usePrompt: () => async () => null }))
// The draft store needs the browser's storage: a small one in memory, with the hook's contract
// (text per key, text equal to the baseline is no draft, a clear goes back to the baseline).
vi.mock('../../web/src/hooks/useDraft', async () => {
  const { useState } = await import('../../web/node_modules/react/index.js')
  return {
    useDraft: (key: string | null | undefined, opts: { baseline?: string } = {}) => {
      const k = key || null
      const baseline = opts.baseline ?? ''
      const [, redraw] = useState(0)
      const text = k !== null && page.drafts.has(k) ? page.drafts.get(k)! : baseline
      return {
        key: k, text,
        setText: (next: string | ((prev: string) => string)) => {
          const value = typeof next === 'function' ? next(text) : next
          if (k !== null) { if (value === baseline) page.drafts.delete(k); else page.drafts.set(k, value) }
          redraw((n: number) => n + 1)
        },
        clear: () => { if (k !== null) page.drafts.delete(k); redraw((n: number) => n + 1) },
        flush: () => {},
      }
    },
  }
})
// The mic needs a recorder: the field stands without it here. Save's gate (useSendAfterDictation) is
// the real one, with no dictation to wait for.
vi.mock('../../web/src/components/common/BoxMic', async () => {
  const { createElement } = await import('../../web/node_modules/react/index.js')
  return { MicField: (props: { children?: unknown }) => createElement('span', { className: 'mic-field mic-field-area' }, props.children as never) }
})

// The DOM stands before React DOM loads, so React takes a typed character the way it does in a browser.
const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
const g = globalThis as unknown as Record<string, unknown>
g.window = dom.window
g.document = dom.document
g.Element = (dom as unknown as { Element: unknown }).Element
if (!('navigator' in globalThis)) g.navigator = { userAgent: 'linkedom' }
g.IS_REACT_ACT_ENVIRONMENT = true
// What a browser has and this DOM does not: an element's size and style read empty, the page knows
// which element holds the keys, a document can hear `input`, and a textarea's first words are its text.
g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
let focused: Element | null = null
Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused ?? dom.document.body })
;(dom as unknown as { Element: { prototype: { focus: () => void } } }).Element.prototype.focus = function focus(this: Element) { focused = this }
;(dom.document as unknown as Record<string, unknown>).oninput = null
Object.defineProperty(Object.getPrototypeOf(dom.document.createElement('textarea')), 'defaultValue', {
  configurable: true,
  get(this: Element) { return this.textContent },
  set(this: Element, text: string) { this.textContent = text },
})

const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { ApiError } = await import('../../web/src/api/api-error')
const { NEVER_ALWAYS } = await import('../../src/core/org/organize/types')
const { ThreadOrganizeMenu, MENU_UNREACHED_WORDS, MENU_BUSY_WORDS } = await import('../../web/src/components/org/ThreadOrganizeMenu')
const { ThreadOrganizeRun, OrganizeConfirm } = await import('../../web/src/components/org/ThreadOrganizeRun')
const { ThreadOrganizePrompt } = await import('../../web/src/components/org/ThreadOrganizePrompt')
const { ThreadOutdated } = await import('../../web/src/components/org/ThreadOutdated')
const { ThreadOrganize } = await import('../../web/src/components/org/ThreadOrganize')
const { closedReason } = await import('../../web/src/components/org/closed-reason')
const { ThreadListBar } = await import('../../web/src/components/org/ThreadListBar')
const { reduceRun, runBusy } = await import('../../web/src/components/org/thread-organize-run')
const { COMPACT_OFF_LINE, CONFIRM_THEN_WORDS, NONE_SEEN_WORDS, PARTIAL_NOTE, RESEND_NOTE } = await import('../../web/src/components/org/thread-organize-model')
const { resetOrganizeRunsForTests, NO_ANSWER_WORDS } = await import('../../web/src/components/org/useThreadOrganize')
const { resetOrganizeMergesForTests } = await import('../../web/src/components/org/useThreadOrganizeMerges')

type Run = NonNullable<ReturnType<typeof reduceRun>>
/** The list's bar row as a list with no sweep and no List / Tree draws it (ThreadListBar.tsx), holding the key Organize hands it. */
const plainBar = (key: unknown) => createElement(ThreadListBar, {} as never, key as never)
const testIds = (el: Element | null) => Array.from(el?.children ?? []).map((c) => c.getAttribute('data-testid'))
type RunEvent = Parameters<typeof reduceRun>[1]
type ActionId = 'compact' | 'close' | 'merge' | 'stale'

const NODE = 'task-garden-lead'
const AT = '2026-12-14T09:00:00.000Z'
const at = (hhmm: string) => `2026-12-14T${hhmm}:00.000Z`
const IDS: ActionId[] = ['compact', 'close', 'merge', 'stale']
const action = (id: ActionId, name: string, line: string, over: Record<string, unknown> = {}) => ({
  id, name, line, never: [...NEVER_ALWAYS, `Only the ${id} rule of the garden.`],
  prompt: `Read the garden threads and ${id} them.`, default: `Read the garden threads and ${id} them.`, overridden: false, ...over,
})
const ACTIONS = [
  action('compact', 'Compact replies', 'Turn several replies under one question into one card.'),
  action('close', 'Close seen threads', 'Close threads whose every reply was seen.'),
  action('merge', 'Merge one subject', 'Make one card of two threads on one subject.'),
  action('stale', 'Refresh stale cards', 'Ask each agent to bring its old cards up to date.'),
]
const n = (agents: number, cards: number, unreached = 0) => ({ agents, cards, unreached })
const MANY = { compact: n(1, 3), close: n(2, 12), merge: n(1, 9), stale: n(3, 7), all: n(3, 21) }
const NONE = { compact: n(0, 0), close: n(0, 0), merge: n(0, 0), stale: n(0, 0), all: n(0, 0) }
/** A preview the server's deadline cut short: every action it did not finish counts 0. */
const CUT = { ...NONE, partial: true }

const merged = (i: number) => ({ from: `th-compost-${i}a`, into: `th-compost-${i}b`, title: `Compost bins turning ${i}`, intoTitle: `Compost bins by hand ${i}`, at: AT })
/** Another merge, as the node lists it. */
const applied = (i: number) => ({ from: `th-heater-${i}a`, into: `th-heater-${i}b`, title: `Greenhouse heater ${i}`, intoTitle: `Heater trips at night ${i}`, at: AT })
/** What a press answers: three agents asked about 7 cards. */
const SENT = { agents: 3, cards: 7, unreached: [], sent: [3, 2, 2].map((cards, i) => ({ task: `task-plot-${i}`, title: `Plot ${i}`, session: `session-plot-${i}`, cards })), failed: [], at: AT }
const START: RunEvent = { type: 'start', run: 'organize-press-1', ask: 'stale', name: 'Refresh stale cards' }
const done = (result: unknown = SENT): RunEvent => ({ type: 'done', run: 'organize-press-1', result: result as never })
const runOf = (events: RunEvent[]): Run => {
  const s = events.reduce(reduceRun, null as ReturnType<typeof reduceRun>)
  if (!s) throw new Error('the walk left no run')
  return s
}
/** A handle built by hand: the run as given, every control the test's to watch. */
const handleOf = (run: Run | null) => ({ run, busy: runBusy(run), keyRef: { current: null }, start: vi.fn(), retry: vi.fn(), review: vi.fn(), close: vi.fn() })

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let key: HTMLButtonElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  // The key a menu hangs from.
  key = document.createElement('button') as HTMLButtonElement
  document.body.appendChild(key)
  for (const fn of [page.actions, page.preview, page.runAction, page.merges, page.undoMerge, page.save, page.reset, page.confirm]) fn.mockReset()
  page.actions.mockResolvedValue(ACTIONS)
  page.preview.mockResolvedValue(MANY)
  page.runAction.mockResolvedValue(SENT)
  page.merges.mockResolvedValue([])
  page.confirm.mockResolvedValue(true)
})
afterEach(async () => {
  const drawn = shrinks.splice(0)
  if (root) { await act(async () => { root!.unmount() }); root = null }
  await act(async () => { resetOrganizeRunsForTests(); resetOrganizeMergesForTests() })
  document.body.innerHTML = ''
  focused = null
  page.drafts.clear()
  for (const k of Object.keys(page.flags)) delete page.flags[k]
  // Last, so a page that fails it is still taken down for the next test.
  expect([...new Set(drawn)], 'a direct child of the Organize menu or of its prompt dialog that thread-organize.css does not name: it would shrink where the box runs out of room. Give it a class and name it in the box\'s `flex-shrink: 0` rule (not `> *`: tests/web/css-subject-keys.test.ts)').toEqual([])
})

/**
 * No part of the menu or of the prompt dialog shrinks: thread-organize.css names each direct child
 * of the two boxes, since a rule whose subject is `*` is tried on every element of the page
 * (tests/web/css-subject-keys.test.ts). Every draw of this file is read here: a direct child the
 * sheet does not name would be one that shrinks.
 */
const ORGANIZE_SHEET = readFileSync(path.resolve(__dirname, '../../web/src/styles/thread-organize.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const namedNoShrink = (box: string) => [...ORGANIZE_SHEET.matchAll(/([^{}]+)\{\s*flex-shrink:\s*0;?\s*\}/g)].flatMap((m) => m[1]!.split(',').map((s) => s.trim())).filter((s) => s.startsWith(`${box} > `))
const NO_SHRINK: Record<string, string[]> = { '.org-organize-menu': namedNoShrink('.org-organize-menu'), '.org-organize-prompt': namedNoShrink('.org-organize-prompt') }
/** Direct children drawn that the sheet does not name, and the selectors of the sheet that named one. */
const shrinks: string[] = []
const namedSeen = new Set<string>()
function readNoShrink() {
  for (const [box, named] of Object.entries(NO_SHRINK)) {
    for (const el of Array.from(document.body.querySelectorAll(box))) {
      for (const child of Array.from(el.children)) {
        const by = named.find((selector) => child.matches(selector))
        if (by) namedSeen.add(by)
        else shrinks.push(`${box} > ${child.tagName.toLowerCase()}${child.className ? `.${child.className.split(/\s+/).join('.')}` : ''}`)
      }
    }
  }
}

/** Let every answered call and what it draws settle. */
const settle = async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  readNoShrink()
}
async function draw(node: unknown) {
  await act(async () => { root!.render(node) })
  await settle()
}
/** Take the page down and put it up again, as closing and opening a dialog does. */
async function remount(node: unknown) {
  await act(async () => { root!.unmount() })
  root = createRoot(host)
  await draw(node)
}
const all = (sel: string, from: ParentNode = document.body) => Array.from(from.querySelectorAll(sel))
const one = (sel: string, from: ParentNode = document.body) => from.querySelector(sel)
const tid = (id: string) => `[data-testid="${id}"]`
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const off = (el: Element | null) => !!el && el.hasAttribute('disabled')
/** A row of the menu that does nothing when pressed: read, dimmed, still a stop of the keys. */
const dimmed = (el: Element | null) => !!el && el.getAttribute('aria-disabled') === 'true' && !el.hasAttribute('disabled')
const fire = (el: Element, type: string) => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true })) }
async function click(el: Element | null) {
  if (!el) throw new Error('nothing to click')
  await act(async () => { fire(el, 'click') })
  await settle()
}
const valueOf = (el: Element | null) => (el as unknown as { value: string }).value
/** Type into a field: the element's own value changes, as a keystroke changes it, and the page hears `input`. */
async function type(el: Element, text: string) {
  const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')
  await act(async () => {
    if (own?.set) own.set.call(el, text)
    else (el as unknown as { value: string }).value = text
    fire(el, 'input')
  })
  await settle()
  if (page.drafts.size === 0) {
    // This DOM's `input` did not reach React: hand the change to the field's own handler, and say so.
    console.info('[thread-organize-render] input event not heard; the change was handed to the field')
    const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))?.[1] as { onChange?: (e: unknown) => void } | undefined
    await act(async () => { props?.onChange?.({ target: el, currentTarget: el }) })
    await settle()
  }
}
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('the Organize menu', () => {
  const menuOf = (over: Record<string, unknown> = {}) => {
    const props = { node: NODE, keyRef: { current: key }, busy: false, onRun: vi.fn(), onPrompt: vi.fn(), onClose: vi.fn(), ...over }
    return { props, el: createElement(ThreadOrganizeMenu, props as never) }
  }
  const rows = () => all(tid('thread-organize-row'))

  it('says "Loading…" until BOTH reads are in, then draws the rows', async () => {
    const a = deferred<unknown>()
    const p = deferred<unknown>()
    page.actions.mockReturnValue(a.promise)
    page.preview.mockReturnValue(p.promise)
    await draw(menuOf().el)
    const menu = one(tid('thread-organize-menu'))!
    // The box is named by its heading and says "Loading…" as its description; no menu without rows.
    expect(menu.getAttribute('role')).toBe('group')
    expect(words(document.getElementById(menu.getAttribute('aria-labelledby')!))).toBe('Organize this view')
    expect(menu.getAttribute('aria-busy')).toBe('true')
    expect(words(one(tid('thread-organize-loading')))).toBe('Loading…')
    expect(menu.getAttribute('aria-describedby')!.split(' ')).toContain(one(tid('thread-organize-loading'))!.getAttribute('id'))
    expect(one('[role="menu"]')).toBeNull()
    expect(all('[role="menuitem"]')).toEqual([])
    expect(page.preview).toHaveBeenCalledWith(NODE)
    // One of the two is in: still loading, never half a menu.
    await act(async () => { a.resolve(ACTIONS) })
    await settle()
    expect(words(one(tid('thread-organize-loading')))).toBe('Loading…')
    expect(rows()).toEqual([])
    await act(async () => { p.resolve(MANY) })
    await settle()
    expect(one(tid('thread-organize-loading'))).toBeNull()
    expect(menu.hasAttribute('aria-busy')).toBe(false)
    expect(rows().length).toBe(4)
  })

  it('only the rows are inside role="menu": the heading, the notes and the foot are the box\'s, and the menu\'s description', async () => {
    await draw(menuOf({ busy: true }).el)
    const menu = one('[role="menu"]')!
    expect(menu.getAttribute('data-testid')).toBe('thread-organize-rows')
    expect(words(document.getElementById(menu.getAttribute('aria-labelledby')!))).toBe('Organize this view')
    // Everything a key lands on in it is a menu item; no line of words sits among them.
    expect(all('p, [role="alert"], [role="status"]', menu)).toEqual([])
    expect(all('button', menu).every((b) => b.getAttribute('role') === 'menuitem')).toBe(true)
    const foot = one(tid('thread-organize-foot'))!
    const busy = one(tid('thread-organize-menu-busy'))!
    expect(menu.contains(foot)).toBe(false)
    expect(menu.contains(busy)).toBe(false)
    expect(menu.getAttribute('aria-describedby')!.split(' ')).toEqual([busy.getAttribute('id'), foot.getAttribute('id')])
    // A failed read: its line and its Retry are outside the menu too (there is none then).
    page.preview.mockRejectedValueOnce(new ApiError(500, 'The garden threads could not be counted.'))
    await remount(menuOf().el)
    expect(one('[role="menu"]')).toBeNull()
    expect(one(`${tid('thread-organize-failed')} ${tid('thread-organize-retry')}`)).not.toBeNull()
  })

  it('four rows, each with TWO controls: the action (name, line, count) and "View prompt: <name>"', async () => {
    await draw(menuOf().el)
    expect(rows().map((r) => r.getAttribute('data-organize-row'))).toEqual(IDS)
    const counts = ['1 agent · 3 cards', '2 agents · 12 cards', '1 agent · 9 cards', '3 agents · 7 cards']
    for (const [i, row] of rows().entries()) {
      const items = all('[role="menuitem"]', row)
      expect(items.length).toBe(2)
      const [act1, prompt] = items as [Element, Element]
      expect(act1.tagName.toLowerCase()).toBe('button')
      expect(words(one('.org-organize-act-name', act1))).toBe(ACTIONS[i]!.name)
      expect(words(one('.org-organize-act-line', act1))).toBe(ACTIONS[i]!.line)
      expect(words(one(tid('thread-organize-count'), act1))).toBe(counts[i])
      expect(dimmed(act1)).toBe(false)
      // The second control has its own name, which says whose prompt it opens.
      expect(prompt.tagName.toLowerCase()).toBe('button')
      expect(prompt.getAttribute('aria-label')).toBe(`View prompt: ${ACTIONS[i]!.name}`)
      expect(words(prompt)).toBe('View prompt')
      expect(off(prompt)).toBe(false)
      expect(row.hasAttribute('data-nothing')).toBe(false)
    }
    // Every control has a name of its own: no two the same.
    const names = all('[role="menuitem"]').map((el) => el.getAttribute('aria-label') ?? words(el))
    expect(new Set(names).size).toBe(names.length)
    expect(names.length).toBe(9)
  })

  // 2026-12-22, the user, paraphrased: the menu was full of prose, its small link louder than the action.
  it('is a plain menu: a name and a count are all it draws, and what stands beside an action is the quiet icon key', async () => {
    const drawnOff = scanCss('thread-organize.css', readFileSync('web/src/styles/thread-organize.css', 'utf8')).filter((d) => d.prop === 'clip' && d.value.startsWith('rect(0')).flatMap((d) => d.selectors)
    expect(drawnOff.length).toBeGreaterThan(0)
    await draw(menuOf().el)
    const menu = one(tid('thread-organize-menu'))!
    // Every element with words of its own; what is only read to him by a screen reader is clipped away by the sheet.
    const drawn = all('*', menu).filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && !drawnOff.some((sel) => el.matches(sel)))
    expect(drawn.length).toBeGreaterThan(8)
    expect(drawn.filter((el) => !el.matches('.wn-menu-heading, .org-organize-act-name, .org-organize-act-count')).map((el) => `${el.className}: ${words(el)}`), 'no line of prose').toEqual([])
    const beside = all('button', menu).filter((el) => !el.matches('.org-organize-act'))
    expect(beside.length).toBeGreaterThan(0)
    for (const el of beside) expect([...el.classList].filter((c) => !c.startsWith('org-organize')), words(el)).toEqual(['btn', 'btn-icon', 'btn-sm'])
  })

  it('"Run all four…" is there, and the foot says what no action does', async () => {
    const { props, el } = menuOf()
    await draw(el)
    const runAll = one(tid('thread-organize-run-all'))!
    expect(runAll.getAttribute('role')).toBe('menuitem')
    expect(words(one('.org-organize-act-name', runAll))).toBe('Run all four…')
    expect(dimmed(runAll)).toBe(false)
    expect(words(one(tid('thread-organize-foot')))).toBe(NONE_SEEN_WORDS)
    await click(runAll)
    expect(props.onRun.mock.calls).toEqual([['all', { actions: ACTIONS, preview: MANY }]])
  })

  it('a press on a row tells which action, with what the menu read', async () => {
    const { props, el } = menuOf()
    await draw(el)
    await click(one(`${tid('thread-organize-run')}[data-action="close"]`))
    expect(props.onRun).toHaveBeenCalledTimes(1)
    expect(props.onRun).toHaveBeenCalledWith('close', { actions: ACTIONS, preview: MANY })
    // The menu itself runs nothing.
    expect(page.runAction).not.toHaveBeenCalled()
  })

  it('a zero row is dimmed (aria-disabled, still read), says why, a click on it calls nothing, and its View prompt still works', async () => {
    page.preview.mockResolvedValue({ ...MANY, close: n(0, 0), stale: n(0, 0, 2) })
    const { props, el } = menuOf()
    await draw(el)
    for (const [id, why] of [['close', 'Nothing to do'], ['stale', '2 cards: agent not running']] as const) {
      const row = one(`[data-organize-row="${id}"]`)!
      expect(row.getAttribute('data-nothing')).toBe('true')
      const act1 = one(tid('thread-organize-run'), row)!
      // Not `disabled`: it stays a stop of the arrow keys, so its count is read.
      expect(dimmed(act1)).toBe(true)
      expect(words(one(tid('thread-organize-count'), act1))).toBe(why)
      await click(act1)
    }
    expect(props.onRun).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(page.runAction).not.toHaveBeenCalled()
    const prompt = one(`${tid('thread-organize-view-prompt')}[data-action="close"]`)!
    expect(off(prompt)).toBe(false)
    await click(prompt)
    expect(props.onPrompt).toHaveBeenCalledTimes(1)
    expect(props.onPrompt).toHaveBeenCalledWith(ACTIONS[1])
    // The rows with something to do are untouched, and so is "Run all four…".
    expect(dimmed(one(`${tid('thread-organize-run')}[data-action="compact"]`))).toBe(false)
    expect(dimmed(one(tid('thread-organize-run-all')))).toBe(false)
  })

  it('Compact switched off: its row says so with the name of the switch, and does nothing', async () => {
    const { props, el } = menuOf({ knows: { compactOff: true } })
    await draw(el)
    const act1 = one(`${tid('thread-organize-run')}[data-action="compact"]`)!
    expect(dimmed(act1)).toBe(true)
    expect(words(one(tid('thread-organize-count'), act1))).toBe('Compact is off')
    expect(words(one('.org-organize-act-line', act1))).toBe(COMPACT_OFF_LINE)
    await click(act1)
    expect(props.onRun).not.toHaveBeenCalled()
    // Its prompt can still be read, and the other rows run.
    expect(off(one(`${tid('thread-organize-view-prompt')}[data-action="compact"]`))).toBe(false)
    expect(dimmed(one(`${tid('thread-organize-run')}[data-action="close"]`))).toBe(false)
  })

  it('the "Merges" row: only while the node has a merge to undo, with how many', async () => {
    const { props, el } = menuOf({ onMerges: vi.fn() })
    await draw(el)
    expect(page.merges).toHaveBeenCalledWith(NODE)
    expect(one(tid('thread-organize-merges-row'))).toBeNull()
    page.merges.mockResolvedValue([merged(0), merged(1)])
    const again = menuOf({ onMerges: vi.fn() })
    await remount(again.el)
    const row = one(tid('thread-organize-merges-row'))!
    expect(row.getAttribute('role')).toBe('menuitem')
    expect(words(one('.org-organize-act-name', row))).toBe('Merges')
    expect(words(one(tid('thread-organize-count'), row))).toBe('2 merged')
    await click(row)
    expect(again.props.onMerges).toHaveBeenCalledTimes(1)
    expect(props.onMerges).not.toHaveBeenCalled()
    // A read of the merges that fails hides the row, never the menu.
    page.merges.mockRejectedValue(new Error('the network is down'))
    await remount(menuOf({ onMerges: vi.fn() }).el)
    expect(rows().length).toBe(4)
    expect(one(tid('thread-organize-merges-row'))).toBeNull()
    expect(one(tid('thread-organize-failed'))).toBeNull()
  })

  it('the rows are drawn at once: the "Merges" row comes in when its own read answers, and is never waited for', async () => {
    const m = deferred<unknown>()
    page.merges.mockReturnValue(m.promise)
    const { props, el } = menuOf({ onMerges: vi.fn() })
    await draw(el)
    // The merges are still being read: the menu is whole without them, and a row can be pressed.
    expect(one(tid('thread-organize-loading'))).toBeNull()
    expect(one(tid('thread-organize-menu'))!.hasAttribute('aria-busy')).toBe(false)
    expect(rows().length).toBe(4)
    expect(one(tid('thread-organize-merges-row'))).toBeNull()
    expect(dimmed(one(`${tid('thread-organize-run')}[data-action="close"]`))).toBe(false)
    await act(async () => { m.resolve([merged(0)]) })
    await settle()
    expect(words(one(`${tid('thread-organize-merges-row')} ${tid('thread-organize-count')}`))).toBe('1 merged')
    expect(rows().length).toBe(4)
    await click(one(tid('thread-organize-merges-row')))
    expect(props.onMerges).toHaveBeenCalledTimes(1)
  })

  it('a preview the server cut short: a 0 says "Could not count in time" and CAN be pressed, and one line says the counts were not finished', async () => {
    // The close count was finished, the three others were cut by the deadline.
    page.preview.mockResolvedValue({ ...CUT, close: n(2, 12) })
    const { props, el } = menuOf()
    await draw(el)
    expect(all(tid('thread-organize-count')).map(words)).toEqual(['Could not count in time', '2 agents · 12 cards', 'Could not count in time', 'Could not count in time'])
    expect(document.body.textContent).not.toContain('Nothing to do')
    expect(rows().map((r) => [r.getAttribute('data-uncounted'), r.getAttribute('data-nothing')])).toEqual([['true', null], [null, null], ['true', null], ['true', null]])
    // None is dimmed: each can be pressed, and "Run all four…" too.
    expect(all(tid('thread-organize-run')).map(dimmed)).toEqual([false, false, false, false])
    expect(dimmed(one(tid('thread-organize-run-all')))).toBe(false)
    const note = one(tid('thread-organize-partial'))!
    expect(words(note)).toBe(PARTIAL_NOTE)
    // Said with the box's name and the menu's, as the foot is.
    expect(one(tid('thread-organize-menu'))!.getAttribute('aria-describedby')!.split(' ')).toContain(note.getAttribute('id'))
    expect(one('[role="menu"]')!.getAttribute('aria-describedby')!.split(' ')).toContain(note.getAttribute('id'))
    await click(one(`${tid('thread-organize-run')}[data-action="merge"]`))
    expect(props.onRun).toHaveBeenCalledTimes(1)
    expect(props.onRun.mock.calls[0]![0]).toBe('merge')
    await click(one(tid('thread-organize-run-all')))
    expect(props.onRun).toHaveBeenLastCalledWith('all', expect.anything())
    // A whole preview says no such line.
    page.preview.mockResolvedValue(MANY)
    await remount(menuOf().el)
    expect(one(tid('thread-organize-partial'))).toBeNull()
    expect(all('[data-uncounted]')).toEqual([])
  })

  it('every row at nothing: "Run all four…" cannot be pressed either', async () => {
    page.preview.mockResolvedValue(NONE)
    const { props, el } = menuOf()
    await draw(el)
    expect(all(tid('thread-organize-count')).map(words)).toEqual(['Nothing to do', 'Nothing to do', 'Nothing to do', 'Nothing to do'])
    expect(all(tid('thread-organize-run')).map(dimmed)).toEqual([true, true, true, true])
    const runAll = one(tid('thread-organize-run-all'))!
    expect(dimmed(runAll)).toBe(true)
    await click(runAll)
    expect(all(tid('thread-organize-view-prompt')).map(off)).toEqual([false, false, false, false])
  })

  it('while a run is on its way no row starts another, and it says where the run is', async () => {
    const { props, el } = menuOf({ busy: true })
    await draw(el)
    expect(words(one(tid('thread-organize-menu-busy')))).toBe(MENU_BUSY_WORDS)
    expect(all(tid('thread-organize-run')).map(dimmed)).toEqual([true, true, true, true])
    expect(dimmed(one(tid('thread-organize-run-all')))).toBe(true)
    await click(one(`${tid('thread-organize-run')}[data-action="compact"]`))
    expect(props.onRun).not.toHaveBeenCalled()
    // The counts are still said, and a prompt can still be read.
    expect(words(one(`[data-organize-row="close"] ${tid('thread-organize-count')}`))).toBe('2 agents · 12 cards')
    expect(all(tid('thread-organize-view-prompt')).map(off)).toEqual([false, false, false, false])
  })

  it('a read the server refused: its sentence, and a Retry that reads again', async () => {
    page.preview.mockRejectedValueOnce(new ApiError(500, 'The garden threads could not be counted.'))
    await draw(menuOf().el)
    const failed = one(tid('thread-organize-failed'))!
    expect(failed.getAttribute('role')).toBe('alert')
    expect(words(one('span', failed))).toBe('The garden threads could not be counted.')
    expect(one(tid('thread-organize-loading'))).toBeNull()
    expect(rows()).toEqual([])
    // Never an empty menu: the foot is still there.
    expect(words(one(tid('thread-organize-foot')))).toBe(NONE_SEEN_WORDS)
    expect(page.actions).toHaveBeenCalledTimes(1)
    const retry = one(tid('thread-organize-retry'))!
    expect(words(retry)).toBe('Retry')
    await click(retry)
    expect(page.actions).toHaveBeenCalledTimes(2)
    expect(page.preview).toHaveBeenCalledTimes(2)
    expect(one(tid('thread-organize-failed'))).toBeNull()
    expect(rows().length).toBe(4)
  })

  it('a server that was not reached: said as that, and a Retry that fails again says it again', async () => {
    page.actions.mockRejectedValue(new Error('the network is down'))
    await draw(menuOf().el)
    expect(words(one(`${tid('thread-organize-failed')} span`))).toBe(MENU_UNREACHED_WORDS)
    await click(one(tid('thread-organize-retry')))
    expect(page.actions).toHaveBeenCalledTimes(2)
    expect(words(one(`${tid('thread-organize-failed')} span`))).toBe(MENU_UNREACHED_WORDS)
    expect(rows()).toEqual([])
  })
})

describe('the confirm of a press', () => {
  const confirmOf = (ask: string, preview: unknown, over: Record<string, unknown> = {}) => createElement(OrganizeConfirm, { ask, preview, ...over } as never)

  it('"Run all four…": each action with whom it asks, one message, and that it cannot be taken back', async () => {
    await draw(confirmOf('all', { ...MANY, close: n(0, 0) }, { actions: ACTIONS, knows: { compactOff: true } }))
    expect(all('.org-organize-confirm-steps li').map((li) => [li.getAttribute('data-action'), words(one('.org-organize-confirm-words', li))])).toEqual([
      ['compact', 'Compact is off'], ['close', 'Nothing to do'], ['merge', '1 agent · 9 cards'], ['stale', '3 agents · 7 cards'],
    ])
    expect(words(one(tid('thread-organize-confirm-send')))).toBe('This sends one message to about 3 agents, on 21 cards. Once sent it cannot be taken back.')
    expect(words(one(tid('thread-organize-confirm')))).toContain(CONFIRM_THEN_WORDS)
  })

  it('one action: no list, who it goes to and whose cards it leaves out by name; a server that names nobody draws neither line', async () => {
    await draw(confirmOf('merge', { ...MANY, who: { merge: { agents: [{ title: 'Garden lead', cards: 9 }], unreached: [{ title: 'Pond', cards: 1, why: 'stopped' }] } } }))
    expect(one('.org-organize-confirm-steps')).toBeNull()
    expect(words(one(tid('thread-organize-confirm-to')))).toBe('Goes to: Garden lead (9 cards).')
    expect(words(one(tid('thread-organize-confirm-not-asked')))).toBe('Not asked: Pond (session stopped).')
    await draw(confirmOf('merge', MANY))
    expect(one(tid('thread-organize-confirm-to'))).toBeNull()
    expect(one(tid('thread-organize-confirm-not-asked'))).toBeNull()
  })

  it('a preview the server cut short says the counts were not finished', async () => {
    await draw(confirmOf('all', CUT, { actions: ACTIONS }))
    expect(words(one(tid('thread-organize-confirm-partial')))).toBe(PARTIAL_NOTE)
    expect(words(one(tid('thread-organize-confirm')))).not.toContain('Nothing to do')
  })
})

describe('the panel', () => {
  const panel = (handle: unknown) => createElement(ThreadOrganizeRun, { node: NODE, handle } as never)
  const head = () => words(one(`${tid('thread-organize-head')} strong`))

  it('no press: nothing is drawn', async () => {
    await draw(panel(handleOf(null)))
    expect(host.innerHTML).toBe('')
  })

  it('on its way: says so, with no way to close it; then whom it asked, and a close', async () => {
    await draw(panel(handleOf(runOf([START]))))
    expect(head()).toBe('Asking the agents')
    expect(one(tid('thread-organize-panel-close'))).toBeNull()
    const handle = handleOf(runOf([START, done()]))
    await draw(panel(handle))
    expect(head()).toBe('Asked 3 agents about 7 cards')
    expect(all(tid('thread-organize-detail')).map(words)[0]).toBe('Asked: Plot 0 (3 cards), Plot 1 (2 cards), Plot 2 (2 cards)')
    expect(one(tid('thread-organize-resend'))).toBeNull()
    await click(one(tid('thread-organize-panel-close')))
    expect(handle.close).toHaveBeenCalledTimes(1)
  })

  it('a failure says why with a Retry', async () => {
    const handle = handleOf(runOf([START, { type: 'failed', run: 'organize-press-1', why: 'The server is stopping.' }]))
    await draw(panel(handle))
    expect(head()).toBe('The message did not go')
    expect(words(one(tid('thread-organize-failure')))).toBe('The server is stopping.')
    await click(one(tid('thread-organize-again')))
    expect(handle.retry).toHaveBeenCalledTimes(1)
  })

  it('the agents it was not delivered to are named, with a Retry that sends to them only', async () => {
    const handle = handleOf(runOf([START, done({ ...SENT, failed: [{ task: 'task-pond', title: 'Pond', error: 'gone' }] })]))
    await draw(panel(handle))
    const line = words(one(tid('thread-organize-undelivered')))
    expect(line).toContain('Not delivered to: Pond')
    expect(line).toContain(RESEND_NOTE)
    await click(one(tid('thread-organize-resend')))
    expect(handle.retry).toHaveBeenCalledTimes(1)
  })
})

describe('the merges', () => {
  const MERGES = runOf([{ type: 'merges' }])
  const pairs = () => all(tid('thread-organize-pair'))
  const panel = (run: Run = MERGES) => createElement(ThreadOrganizeRun, { node: NODE, handle: handleOf(run) } as never)
  /** The server's list, as its routes change it: an Undo takes a merge off. */
  const server = { merged: [] as Array<ReturnType<typeof merged>> }
  beforeEach(() => {
    server.merged = [applied(0), applied(1)]
    page.merges.mockImplementation(async () => [...server.merged])
    page.undoMerge.mockImplementation(async (_node: string, from: string, c: { kind: string; at: string }) => { server.merged = server.merged.filter((x) => !(c.kind === 'merge' && x.from === from && x.at === c.at)) })
  })

  it('the menu\'s "Merges" opens them with no press: each with both titles and one Undo, and no key that merges', async () => {
    await draw(panel())
    expect(page.merges).toHaveBeenCalledTimes(1)
    expect(page.merges).toHaveBeenCalledWith(NODE)
    const section = one(tid('thread-organize-merges'))!
    expect(section.getAttribute('aria-label')).toBe('Merges')
    expect(words(one('.org-organize-result-head strong', section))).toBe('2 merges')
    expect(pairs().map((li) => [li.getAttribute('data-from'), li.getAttribute('data-into'), words(one('.org-organize-pair-titles', li))])).toEqual([
      ['th-heater-0a', 'th-heater-0b', 'Greenhouse heater 0 into Heater trips at night 0'],
      ['th-heater-1a', 'th-heater-1b', 'Greenhouse heater 1 into Heater trips at night 1'],
    ])
    expect([...section.querySelectorAll('button')].map((b) => [words(b), b.getAttribute('aria-label')])).toEqual([
      ['Undo', 'Undo the merge of "Greenhouse heater 0" into "Heater trips at night 0"'],
      ['Undo', 'Undo the merge of "Greenhouse heater 1" into "Heater trips at night 1"'],
    ])
  })

  it('his Undo makes that one two threads again: off the list', async () => {
    await draw(panel())
    await click(all(tid('thread-organize-merge-undo'))[0]!)
    expect(page.undoMerge).toHaveBeenCalledTimes(1)
    expect(page.undoMerge).toHaveBeenCalledWith(NODE, 'th-heater-0a', { kind: 'merge', at: applied(0).at, thread: 'th-heater-0a' })
    // The list was read again: what is left is the server's, not a copy the page kept.
    expect(page.merges).toHaveBeenCalledTimes(2)
    expect(pairs().map((li) => li.getAttribute('data-from'))).toEqual(['th-heater-1a'])
  })

  it('merges made before this page was opened are listed with their Undo: nothing of them is kept in the page', async () => {
    server.merged = [merged(0), merged(1)]
    await draw(panel())
    expect(pairs().map((li) => li.getAttribute('data-from'))).toEqual(['th-compost-0a', 'th-compost-1a'])
    await click(all(tid('thread-organize-merge-undo'))[1]!)
    expect(page.undoMerge).toHaveBeenCalledWith(NODE, 'th-compost-1a', { kind: 'merge', at: merged(1).at, thread: 'th-compost-1a' })
    expect(pairs().map((li) => li.getAttribute('data-from'))).toEqual(['th-compost-0a'])
    // A panel opened again reads the server: no row of an earlier panel comes back.
    await act(async () => { root!.unmount() })
    root = createRoot(host)
    server.merged = []
    await draw(panel())
    expect(pairs()).toEqual([])
    expect(words(one(tid('thread-organize-merges-none')))).toBe('No merge is left to undo.')
  })

  it('an Undo the server refuses says its sentence on that merge, which stays with its key', async () => {
    const REFUSED = 'Not split back. The thread "Heater trips at night 1" stays as it is: it waits on your decision.'
    page.undoMerge.mockImplementation(async () => { throw new ApiError(409, REFUSED, { code: 'organize_refused', rule: 'decision_merged', thread: 'th-heater-1b' }) })
    await draw(panel())
    await click(all(tid('thread-organize-merge-undo'))[1]!)
    const refused = one(tid('thread-organize-pair-refused'), pairs()[1]!)!
    expect(one('[role="alert"]', refused)).not.toBeNull()
    expect(words(refused)).toBe(REFUSED)
    expect(pairs().length).toBe(2)
    expect(off(one(tid('thread-organize-merge-undo'), pairs()[1]!))).toBe(false)
    expect(one(tid('thread-organize-pair-refused'), pairs()[0]!)).toBeNull()
  })

  it('a list that could not be read says so with a Retry, and nothing listed says that', async () => {
    server.merged = []
    page.merges.mockRejectedValueOnce(new ApiError(500, 'The merges are being written.'))
    await draw(panel())
    const failed = one(tid('thread-organize-merges-failed'))!
    expect(words(one('span', failed))).toBe('The merges are being written.')
    expect(one(tid('thread-organize-merges-none'))).toBeNull()
    await click(one('button', failed))
    expect(page.merges).toHaveBeenCalledTimes(2)
    expect(one(tid('thread-organize-merges-failed'))).toBeNull()
    expect(words(one(tid('thread-organize-merges-none')))).toBe('No merge is left to undo.')
  })
})

describe('the prompt dialog', () => {
  const PROMPT_ID = 'thread-organize-prompt'
  const dialogOf = (a: unknown, onClose = vi.fn()) => ({ onClose, el: createElement(ThreadOrganizePrompt, { action: a, onClose } as never) })
  const OWN = action('close', 'Close seen threads', ACTIONS[1]!.line, { prompt: 'Close only the seed threads.', overridden: true, at: AT, by: 'human' })
  const field = () => one(tid('thread-organize-prompt-field'))
  const TOO_LONG = 'The prompt is 4500 characters; at most 4000 fit.'

  it('the default prompt: says it is the default, shows the words, and has no Reset', async () => {
    const { onClose, el } = dialogOf(ACTIONS[0])
    await draw(el)
    const dialog = one(tid(PROMPT_ID))!
    expect(dialog.getAttribute('role')).toBe('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('Compact replies: the prompt')
    expect(dialog.getAttribute('data-action')).toBe('compact')
    expect(words(one(tid('thread-organize-prompt-name')))).toBe('Compact replies')
    const owner = one(tid('thread-organize-prompt-owner'))!
    expect(owner.getAttribute('data-own')).toBe('false')
    expect(words(owner)).toMatch(/default\.$/)
    expect(words(owner)).not.toContain('your own version')
    expect(words(one(tid('thread-organize-prompt-text')))).toBe(ACTIONS[0]!.prompt)
    expect(field()).toBeNull()
    expect(one(tid('thread-organize-prompt-reset'))).toBeNull()
    expect(words(one(tid('thread-organize-prompt-edit')))).toBe('Edit')
    await click(one(tid('thread-organize-prompt-close')))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('his own version: says so, and offers "Reset to default"', async () => {
    await draw(dialogOf(OWN).el)
    const owner = one(tid('thread-organize-prompt-owner'))!
    expect(owner.getAttribute('data-own')).toBe('true')
    expect(words(owner)).toContain('This is your own version, saved ')
    expect(words(owner)).not.toMatch(/default\.$/)
    expect(words(one(tid('thread-organize-prompt-text')))).toBe('Close only the seed threads.')
    expect(words(one(tid('thread-organize-prompt-reset')))).toBe('Reset to default')
  })

  it('what the server never lets the action do is drawn, with the line that the prompt does not change it', async () => {
    await draw(dialogOf(ACTIONS[0]).el)
    const never = one(tid('thread-organize-never'))!
    expect(words(one('h4', never))).toBe('What holds whatever the prompt says')
    expect(all('li', never).map(words)).toEqual([...NEVER_ALWAYS, 'Only the compact rule of the garden.'])
    expect(words(one('.org-organize-never-note', never))).toContain('Changing the prompt does not change these')
    // Read-only: nothing to press or type in it.
    expect(all('button, textarea, input', never)).toEqual([])
  })

  it('Edit shows a field holding the prompt, with Save and a way out', async () => {
    await draw(dialogOf(ACTIONS[0]).el)
    await click(one(tid('thread-organize-prompt-edit')))
    expect(one(tid(PROMPT_ID))!.getAttribute('data-editing')).toBe('true')
    expect(field()!.tagName.toLowerCase()).toBe('textarea')
    expect(valueOf(field())).toBe(ACTIONS[0]!.prompt)
    expect(field()!.getAttribute('aria-label')).toBe('Your version of the prompt of Compact replies')
    expect(field()!.getAttribute('data-draft-key')).toBe('draft:organize-prompt:compact')
    expect(one(tid('thread-organize-prompt-text'))).toBeNull()
    expect(words(one(tid('thread-organize-prompt-save')))).toBe('Save')
    expect(words(one(tid('thread-organize-prompt-cancel')))).toBe('Discard changes')
    expect(one(tid('thread-organize-prompt-edit'))).toBeNull()
    // The rules stay in view while he writes.
    expect(one(tid('thread-organize-never'))).not.toBeNull()
  })

  it('a save the server refuses: its sentence under the field, and the field keeps the typed text', async () => {
    page.save.mockRejectedValue(new ApiError(400, TOO_LONG))
    await draw(dialogOf(ACTIONS[0]).el)
    await click(one(tid('thread-organize-prompt-edit')))
    const typed = 'Combine the compost replies, and keep every number.'
    await type(field()!, typed)
    expect(valueOf(field())).toBe(typed)
    await click(one(tid('thread-organize-prompt-save')))
    expect(page.save).toHaveBeenCalledTimes(1)
    expect(page.save).toHaveBeenCalledWith('compact', typed)
    const failed = one(tid('thread-organize-prompt-failed'))!
    expect(failed.getAttribute('role')).toBe('alert')
    expect(words(failed)).toBe(TOO_LONG)
    // Under the field: the next thing after its box (the field with its mic).
    expect(field()!.parentElement!.className).toContain('mic-field')
    expect(field()!.parentElement!.nextElementSibling).toBe(failed)
    expect(field()!.getAttribute('aria-invalid')).toBe('true')
    // His words are still in the field, and the field is still open and can be typed in.
    expect(valueOf(field())).toBe(typed)
    expect(one(tid(PROMPT_ID))!.getAttribute('data-editing')).toBe('true')
    expect(off(one(tid('thread-organize-prompt-save')))).toBe(false)
    // Still Walnut's default in force: nothing was saved.
    expect(one(tid('thread-organize-prompt-owner'))!.getAttribute('data-own')).toBe('false')
    // Typing again takes the sentence away.
    await type(field()!, `${typed} Shorter.`)
    expect(one(tid('thread-organize-prompt-failed'))).toBeNull()
    expect(valueOf(field())).toBe(`${typed} Shorter.`)
  })

  it('an emptied field cannot be saved: Save is off, one line says why, and nothing is sent', async () => {
    // His own version: an empty save would remove it without the question Reset asks.
    await draw(dialogOf(OWN).el)
    await click(one(tid('thread-organize-prompt-edit')))
    expect(one(tid('thread-organize-prompt-empty'))).toBeNull()
    expect(off(one(tid('thread-organize-prompt-save')))).toBe(false)
    for (const text of ['', '   \n ']) {
      await type(field()!, text)
      const line = one(tid('thread-organize-prompt-empty'))!
      expect(words(line)).toBe('Empty: use Reset to default.')
      expect(field()!.getAttribute('aria-describedby')).toBe(line.getAttribute('id'))
      const save = one(tid('thread-organize-prompt-save'))!
      expect(off(save)).toBe(true)
      await click(save)
    }
    expect(page.save).not.toHaveBeenCalled()
    // The way it points at is right there, and asks once.
    page.confirm.mockResolvedValueOnce(false)
    await click(one(tid('thread-organize-prompt-reset')))
    expect(page.confirm).toHaveBeenCalledTimes(1)
    expect(page.reset).not.toHaveBeenCalled()
    // Words again: the line goes and Save is back.
    await type(field()!, 'Close only the seed threads of this year.')
    expect(one(tid('thread-organize-prompt-empty'))).toBeNull()
    expect(off(one(tid('thread-organize-prompt-save')))).toBe(false)
  })

  it('an emptied field over Walnut\'s default: nothing to save, and no Reset to point at', async () => {
    await draw(dialogOf(ACTIONS[0]).el)
    await click(one(tid('thread-organize-prompt-edit')))
    await type(field()!, '')
    expect(words(one(tid('thread-organize-prompt-empty')))).toBe('Empty: nothing to save. Walnut’s default stays in force.')
    expect(off(one(tid('thread-organize-prompt-save')))).toBe(true)
    expect(one(tid('thread-organize-prompt-reset'))).toBeNull()
    await click(one(tid('thread-organize-prompt-save')))
    expect(page.save).not.toHaveBeenCalled()
  })

  it('typed words outlive the dialog: closed and opened again, the field is open with them', async () => {
    const typed = 'Combine the greenhouse replies only.'
    await draw(dialogOf(ACTIONS[0]).el)
    await click(one(tid('thread-organize-prompt-edit')))
    await type(field()!, typed)
    await act(async () => { root!.unmount() })
    expect(one(tid(PROMPT_ID))).toBeNull()
    root = createRoot(host)
    await draw(dialogOf(ACTIONS[0]).el)
    expect(one(tid(PROMPT_ID))!.getAttribute('data-editing')).toBe('true')
    expect(valueOf(field())).toBe(typed)
    expect(one(tid('thread-organize-prompt-text'))).toBeNull()
    // Another action's prompt is its own draft: it opens as text.
    await remount(dialogOf(ACTIONS[1]).el)
    expect(one(tid(PROMPT_ID))!.hasAttribute('data-editing')).toBe(false)
    expect(words(one(tid('thread-organize-prompt-text')))).toBe(ACTIONS[1]!.prompt)
  })

  it('a save that goes: his version is in force, the field closes, and Reset is offered', async () => {
    const typed = 'Combine the compost replies, and keep every number.'
    page.save.mockResolvedValue({ text: typed, default: ACTIONS[0]!.default, overridden: true, at: AT, by: 'human' })
    await draw(dialogOf(ACTIONS[0]).el)
    await click(one(tid('thread-organize-prompt-edit')))
    await type(field()!, typed)
    await click(one(tid('thread-organize-prompt-save')))
    expect(page.save).toHaveBeenCalledWith('compact', typed)
    expect(field()).toBeNull()
    expect(one(tid('thread-organize-prompt-failed'))).toBeNull()
    expect(words(one(tid('thread-organize-prompt-text')))).toBe(typed)
    expect(one(tid('thread-organize-prompt-owner'))!.getAttribute('data-own')).toBe('true')
    expect(words(one(tid('thread-organize-prompt-reset')))).toBe('Reset to default')
    // Saved words are no draft.
    expect(page.drafts.size).toBe(0)
  })

  it('"Discard changes" drops the typed words and shows the prompt in force again', async () => {
    await draw(dialogOf(ACTIONS[0]).el)
    await click(one(tid('thread-organize-prompt-edit')))
    await type(field()!, 'Something he will not keep.')
    await click(one(tid('thread-organize-prompt-cancel')))
    expect(field()).toBeNull()
    expect(words(one(tid('thread-organize-prompt-text')))).toBe(ACTIONS[0]!.prompt)
    expect(page.drafts.size).toBe(0)
    expect(page.save).not.toHaveBeenCalled()
  })

  it('"Reset to default" asks once: kept on a no, and the default again on a yes', async () => {
    page.reset.mockResolvedValue({ text: OWN.default, default: OWN.default, overridden: false })
    page.confirm.mockResolvedValueOnce(false)
    await draw(dialogOf(OWN).el)
    await click(one(tid('thread-organize-prompt-reset')))
    expect(page.confirm).toHaveBeenCalledTimes(1)
    expect(page.confirm.mock.calls[0]![0]).toMatchObject({ confirmLabel: 'Reset to default', cancelLabel: 'Keep mine', focusCancel: true })
    expect(page.reset).not.toHaveBeenCalled()
    expect(one(tid('thread-organize-prompt-owner'))!.getAttribute('data-own')).toBe('true')
    await click(one(tid('thread-organize-prompt-reset')))
    expect(page.reset).toHaveBeenCalledTimes(1)
    expect(page.reset).toHaveBeenCalledWith('close')
    expect(one(tid('thread-organize-prompt-owner'))!.getAttribute('data-own')).toBe('false')
    expect(words(one(tid('thread-organize-prompt-text')))).toBe(OWN.default)
    expect(one(tid('thread-organize-prompt-reset'))).toBeNull()
  })
})

describe('the Outdated mark on a card', () => {
  const WHY = 'The old bin was replaced in spring.'
  const card = (over: Record<string, unknown> = {}) => ({
    id: 'th-compost-smell', title: 'Compost bin smells', titled: true, state: 'answered', createdAt: at('07:00'), updatedAt: at('09:00'),
    messages: [{ id: 'tm-compost-1', at: at('08:00'), text: 'Why does the compost bin smell?', via: 'chat', answer: { text: 'It is too wet.', at: at('08:05') } }],
    outdated: { why: WHY, at: at('09:00'), by: 'task:task-compost' }, ...over,
  })
  const mark = (t: unknown) => createElement(ThreadOutdated, { t } as never)

  it('flagged, and its node wrote nothing since: "Outdated" and the sentence', async () => {
    page.flags.threads_organize = true
    await draw(mark(card()))
    const line = one(tid('org-thread-outdated'))!
    expect(words(one('strong', line))).toBe('Outdated')
    expect(words(one(tid('org-thread-outdated-why'), line))).toBe(WHY)
    expect(words(line)).toBe(`Outdated ${WHY}`)
    // A quiet line: nothing on it to press.
    expect(all('button, a', line)).toEqual([])
  })

  const gone: Array<[string, Record<string, unknown>, boolean]> = [
    ['a node answer after the flag', { messages: [{ id: 'tm-compost-1', at: at('08:00'), text: 'Why does the compost bin smell?', via: 'chat', answer: { text: 'The new bin has no smell.', at: at('09:30') } }] }, true],
    ['a node summary after the flag', { replyAt: at('09:30') }, true],
    ['the card closed', { closed: { how: 'acked', at: at('09:10'), by: 'human' } }, true],
    ['no flag on the card', { outdated: undefined }, true],
    ['the experiment off', {}, false],
  ]
  for (const [name, over, on] of gone) {
    it(`${name}: nothing`, async () => {
      if (on) page.flags.threads_organize = true
      await draw(mark(card(over)))
      expect(one(tid('org-thread-outdated'))).toBeNull()
      expect(host.innerHTML).toBe('')
    })
  }
})

describe('Organize at the top of a node\'s Threads', () => {
  const organize = (node: string | undefined) => createElement(ThreadOrganize, { node, bar: plainBar } as never)
  const nothingDrawn = () => {
    expect(host.innerHTML).toBe('')
    expect(one('[data-thread-list-bar]')).toBeNull()
    expect(one(tid('thread-organize-key'))).toBeNull()
    expect(one(tid('thread-organize-panel'))).toBeNull()
    expect(one(tid('thread-organize-menu'))).toBeNull()
  }

  it('the switch off: nothing of it exists, and nothing is read', async () => {
    await draw(organize(NODE))
    nothingDrawn()
    expect(page.actions).not.toHaveBeenCalled()
    expect(page.preview).not.toHaveBeenCalled()
  })

  it('the switch on and no node: nothing', async () => {
    page.flags.threads_organize = true
    await draw(organize(undefined))
    nothingDrawn()
  })

  it('another experiment on, this one off: nothing', async () => {
    page.flags.threads_compact = true
    await draw(organize(NODE))
    nothingDrawn()
  })

  it('the switch on and a node: the bar with the key "Organize" at its right, and nothing read until it is pressed', async () => {
    page.flags.threads_organize = true
    await draw(organize(NODE))
    const bar = one('[data-thread-list-bar]')!
    const k = one(tid('thread-organize-key'), bar)!
    expect(k.parentElement!.getAttribute('data-testid')).toBe('thread-list-bar-keys')
    expect(words(k)).toBe('Organize')
    expect(k.getAttribute('aria-haspopup')).toBe('menu')
    expect(k.getAttribute('aria-expanded')).toBe('false')
    expect(k.hasAttribute('aria-busy')).toBe(false)
    expect(one(tid('thread-organize-panel'))).toBeNull()
    expect(one(tid('thread-organize-menu'))).toBeNull()
    expect(page.actions).not.toHaveBeenCalled()
    await click(k)
    expect(k.getAttribute('aria-expanded')).toBe('true')
    expect(all(tid('thread-organize-row')).length).toBe(4)
    expect(page.preview).toHaveBeenCalledWith(NODE)
    // A second press closes it.
    await click(k)
    expect(one(tid('thread-organize-menu'))).toBeNull()
    expect(k.getAttribute('aria-expanded')).toBe('false')
  })

  it.each([['merge', 'Merge one subject?'], ['all', 'Run all four?']])('%s asks first: nothing goes on a no; on a yes ONE call with a press id, and its panel stays', async (ask, title) => {
    page.flags.threads_organize = true; page.flags.threads_compact = true
    page.confirm.mockResolvedValueOnce(false)
    await draw(organize(NODE))
    const press = async () => {
      await click(one(tid('thread-organize-key')))
      await click(ask === 'all' ? one(tid('thread-organize-run-all')) : one(`${tid('thread-organize-run')}[data-action="${ask}"]`))
    }
    await press()
    const said = page.confirm.mock.calls[0]![0] as { title: string; message: { type: unknown; props: { ask: string; preview: unknown } }; confirmLabel: string }
    expect([said.title, said.message.type, said.message.props.ask, said.message.props.preview, said.confirmLabel]).toEqual([title, OrganizeConfirm, ask, MANY, 'Send'])
    expect(page.runAction).not.toHaveBeenCalled()
    expect(one(tid('thread-organize-panel'))).toBeNull()

    await press()
    expect(page.runAction).toHaveBeenCalledTimes(1)
    const [node, id, run] = page.runAction.mock.calls[0]!
    expect([node, id]).toEqual([NODE, ask])
    expect(run).toMatch(/^organize-[A-Za-z0-9]+$/)
    expect(words(one(`${tid('thread-organize-head')} strong`))).toBe('Asked 3 agents about 7 cards')
    // He closes it; the keys go back to the Organize key.
    focused = null
    await click(one('[aria-label="Close the Organize result"]'))
    expect(one(tid('thread-organize-panel'))).toBeNull()
    expect(focused).toBe(one(tid('thread-organize-key')))
  })

  it('no answer from the server: said as that, and its Retry sends the SAME id again', async () => {
    page.flags.threads_organize = true
    page.runAction.mockRejectedValueOnce(new Error('the network is down'))
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="stale"]`))
    expect(words(one(tid('thread-organize-failure')))).toBe(NO_ANSWER_WORDS)
    await click(one(tid('thread-organize-again')))
    expect(page.runAction).toHaveBeenCalledTimes(2)
    expect(page.runAction.mock.calls[1]).toEqual(page.runAction.mock.calls[0])
    expect(words(one(`${tid('thread-organize-head')} strong`))).toBe('Asked 3 agents about 7 cards')
  })

  it('"Merges" in the menu opens the node\'s merges with no press, and nobody is asked', async () => {
    page.flags.threads_organize = true
    page.merges.mockResolvedValue([merged(0)])
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-merges-row')))
    expect(all(tid('thread-organize-pair')).length).toBe(1)
    expect(page.runAction).not.toHaveBeenCalled()
  })
})

describe('the list\'s one bar, drawn by the list with what Organize hands it', () => {
  /** A bar of the list's own (as the sweep's is), with a place for what stands at its right. */
  const ownBar = (right: unknown) => createElement('div', { 'data-thread-list-bar': '', 'data-testid': 'own-bar' }, createElement('span', null, '3 need you'), right ? createElement('span', { 'data-testid': 'own-bar-right' }, right as never) : null)
  const organize = (node: string | undefined) => createElement(ThreadOrganize, { node, bar: ownBar } as never)

  it('the switch off, or no node: the list\'s bar alone, with nothing at its right', async () => {
    await draw(organize(NODE))
    expect(all('[data-thread-list-bar]')).toHaveLength(1)
    expect(words(one(tid('own-bar')))).toBe('3 need you')
    expect(one(tid('own-bar-right'))).toBeNull()
    expect(one(tid('thread-organize-key'))).toBeNull()
    page.flags.threads_organize = true
    await remount(organize(undefined))
    expect(all('[data-thread-list-bar]')).toHaveLength(1)
    expect(one(tid('own-bar-right'))).toBeNull()
    expect(page.actions).not.toHaveBeenCalled()
  })

  it('the switch on: the key stands in that bar, no second bar is drawn, and the panel of a run is under it', async () => {
    page.flags.threads_organize = true
    await draw(organize(NODE))
    expect(all('[data-thread-list-bar]')).toHaveLength(1)
    const k = one(tid('thread-organize-key'), one(tid('own-bar-right'))!)!
    expect(words(k)).toBe('Organize')
    expect(one(tid('thread-list-bar'))).toBeNull()
  })
})

describe('the Organize key in the list\'s bar row (ThreadListBar.tsx)', () => {
  /** The row as the list draws it: List / Tree first (null: its switch off), then what Organize hands it. */
  const inRow = (node: string | undefined) => createElement(ThreadOrganize, {
    node, bar: (key: unknown) => createElement(ThreadListBar, {} as never, null as never, key as never),
  } as never)

  it('the switch off and nothing else in the row: no row at all', async () => {
    await draw(inRow(NODE))
    expect(host.innerHTML).toBe('')
    page.flags.threads_organize = true
    await remount(inRow(undefined))
    expect(host.innerHTML).toBe('')
  })

  it('only this switch on: the row holds just the Organize key', async () => {
    page.flags.threads_organize = true
    await draw(inRow(NODE))
    const row = one(tid('thread-list-bar'))!
    expect(row.hasAttribute('data-thread-list-bar')).toBe(true)
    expect(all('[data-thread-list-bar]')).toHaveLength(1)
    expect(testIds(row)).toEqual(['thread-list-bar-keys'])
    expect(testIds(one(tid('thread-list-bar-keys')))).toEqual(['thread-organize-key'])
  })

  it('Clear all is never a key of the row: it stands on the greyed cards, so the row has none, with Organize on or off', async () => {
    page.flags.threads_organize = true
    await draw(inRow(NODE))
    expect(one(tid('thread-list-clear'))).toBeNull()
    expect(testIds(one(tid('thread-list-bar-keys')))).toEqual(['thread-organize-key'])
    page.flags.threads_organize = false
    await remount(inRow(NODE))
    expect(one(tid('thread-list-clear'))).toBeNull()
    expect(one(tid('thread-list-bar-keys'))).toBeNull()
    expect(host.innerHTML).toBe('')
  })
})

describe('why a closed thread is closed', () => {
  const W = { name: 'Garden lead', node: NODE }

  it('closed by Organize: "Closed by Organize: <why>"', () => {
    expect(closedReason({ closed: { how: 'acked', at: AT, by: 'agent', settled: 'organize', why: 'Every reply seen; nothing waits on anyone' } }, W)).toBe('Closed by Organize: Every reply seen; nothing waits on anyone')
    // Whoever pressed the key, the row names the action.
    expect(closedReason({ closed: { how: 'acked', at: AT, by: 'human', settled: 'organize', why: 'All four replies were seen' } }, W)).toBe('Closed by Organize: All four replies were seen')
    // A close of the action that carries no line still says who closed it.
    expect(closedReason({ closed: { how: 'acked', at: AT, by: 'agent', settled: 'organize' } }, W)).toMatch(/^Closed by Organize: \S/)
  })

  it('the other closes read as before', () => {
    expect(closedReason({ closed: { how: 'acked', at: AT, by: 'agent', settled: 'chat' } }, W)).toBe('Answered in the chat')
    expect(closedReason({ closed: { how: 'acked', at: AT, by: 'agent', settled: 'chat', why: 'He answered in the chat' } }, W)).toBe('Answered in the chat')
    expect(closedReason({ closed: { how: 'acked', at: AT, by: 'agent', settled: 'day' } }, W)).toBe('Done, a day passed')
    expect(closedReason({ closed: { how: 'acked', at: AT, by: 'human' } }, W)).toBe('You acknowledged it')
    expect(closedReason({ closed: { how: 'dropped', at: AT, by: 'human' } }, W)).toBe('You dropped it')
    expect(closedReason({ closed: { how: 'acked', at: AT, by: `task:${NODE}`, why: 'The heater is fixed' } }, W)).toBe('Closed by Garden lead: The heater is fixed')
    expect(closedReason({}, W)).toBe('')
  })

  it('a merged or moved thread says where it went, even when Organize closed it', () => {
    const closed = { how: 'acked' as const, at: AT, by: 'human', settled: 'organize' as const, why: 'One subject' }
    expect(closedReason({ closed, mergedInto: { id: 'th-heater-0b', title: 'Heater trips at night', by: 'human' } as never }, W)).toBe('Merged into “Heater trips at night” by you')
    expect(closedReason({ closed, movedTo: { title: 'Seeds' } as never }, W)).toBe('Moved to Seeds')
  })
})

describe('no part of the Organize menu or of its prompt dialog shrinks', () => {
  it('names every direct child the two boxes draw, in every state, and names nothing they do not draw', async () => {
    expect(NO_SHRINK['.org-organize-menu']!.length, 'thread-organize.css names the parts of the menu').toBeGreaterThan(0)
    expect(NO_SHRINK['.org-organize-prompt']!.length, 'thread-organize.css names the parts of the dialog').toBeGreaterThan(0)
    namedSeen.clear()
    const menu = (over: Record<string, unknown> = {}) => createElement(ThreadOrganizeMenu, { node: NODE, keyRef: { current: key }, busy: false, onRun: vi.fn(), onPrompt: vi.fn(), onClose: vi.fn(), ...over } as never)
    // The menu while it loads (the heading, the loading line, the foot).
    page.actions.mockReturnValueOnce(new Promise(() => {}))
    await draw(menu())
    expect(one(tid('thread-organize-loading'))).not.toBeNull()
    // A read that failed: the note as a <div> with its Retry.
    page.preview.mockRejectedValueOnce(new ApiError(500, 'The garden threads could not be counted.'))
    await remount(menu())
    expect(one(tid('thread-organize-failed'))!.tagName).toBe('DIV')
    // Read, while a run is busy: the rows, and the note as a <p>.
    await remount(menu({ busy: true }))
    expect(one(tid('thread-organize-menu-busy'))!.tagName).toBe('P')
    expect(one(tid('thread-organize-rows'))).not.toBeNull()
    // The dialog as read (the head, whose prompt, the words, what is never allowed, the foot).
    page.save.mockRejectedValue(new ApiError(400, 'The prompt is too long.'))
    await remount(createElement(ThreadOrganizePrompt, { action: ACTIONS[0], onClose: vi.fn() } as never))
    expect(one(tid('thread-organize-prompt-text'))).not.toBeNull()
    expect(one(tid('thread-organize-never'))).not.toBeNull()
    // Edited: the field in its mic box takes the place of the words; a refused save; then the emptied field's note.
    await click(one(tid('thread-organize-prompt-edit')))
    const field = () => one(tid('thread-organize-prompt-field'))!
    expect(field().parentElement!.className).toContain('mic-field')
    await type(field(), 'Combine the compost replies.')
    await click(one(tid('thread-organize-prompt-save')))
    expect(one(tid('thread-organize-prompt-failed'))).not.toBeNull()
    await type(field(), '')
    expect(one(tid('thread-organize-prompt-empty'))).not.toBeNull()
    expect([...namedSeen].sort()).toEqual([...NO_SHRINK['.org-organize-menu']!, ...NO_SHRINK['.org-organize-prompt']!].sort())
  })
})
