/**
 * Organize on the Threads page as it is drawn (experiment threads_organize), with real React on a DOM
 * and no call leaving the page (web/src/api/org-organize.ts is mocked, its pure helpers kept):
 *
 *   - the menu: "Loading…" until both reads are in, then one row per action with TWO controls, each
 *     with its own name; a row with nothing to do does nothing when pressed but is still read
 *     (aria-disabled), while its "View prompt" still works; only the rows are inside role="menu",
 *     the lines around them its description; Compact switched off and the "Merges" row; a failed
 *     read says so with a Retry that reads again; the foot says nothing is marked seen; a preview the
 *     server cut short: a 0 says "Could not count in time" and can be pressed, with one line saying
 *     so; the rows are drawn at once and the "Merges" row comes in when its read answers;
 *   - the confirm of "Run all four…": four steps with their counts, and that the request is sent only
 *     at the last step and cannot be taken back;
 *   - the run panel in every phase: Stop while it runs, "Stopping after this step", "Run the other 2"
 *     after a stop, and the result with "Undo all", which says BEFORE any press what it cannot take
 *     back; the changes behind "Each change (n)", closed when the run ends; the closed threads three
 *     at a time with "Show all 12", each with its own Reopen while the close is still Organize's; a
 *     write that did not go said on its own row with its key still there; a change the server
 *     refused to take back says its sentence and has no key; a step with no answer offers Refresh,
 *     never a blind run; the agents a send failed for, with their Retry;
 *   - the merges: nothing merges without a press, a refused pair says why and stays, "Apply all"
 *     from two pairs and never for one just refused, the merges he applied with Split back, from
 *     the server's list;
 *   - the prompt dialog: whose words are in force, what the server never allows, a refused save in
 *     the server's sentence with the typed words kept, a draft that outlives the dialog, and an
 *     emptied field that cannot be saved;
 *   - the Outdated mark, only while the flag holds;
 *   - the key wired to a run: one call per step in order with ONE run id, and the action that sends
 *     asks first; a new run over a result with changes still to undo asks once; Reopen and Undo all
 *     go through the server's own check (never the thread's write), and an Undo of a compact names
 *     the record the run wrote;
 *   - with the switch off nothing of it exists.
 *
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

const page = vi.hoisted(() => ({
  flags: {} as Record<string, boolean>,
  /** The draft store of the test: text per key, kept across mounts. */
  drafts: new Map<string, string>(),
  actions: vi.fn(), preview: vi.fn(), runAction: vi.fn(), merges: vi.fn(), apply: vi.fn(), skip: vi.fn(), splitBack: vi.fn(), save: vi.fn(), reset: vi.fn(),
  reopen: vi.fn(), undoCompact: vi.fn(),
  confirm: vi.fn(),
}))

// No call goes out: every call of the module is the test's, its pure helpers stay the product's.
vi.mock('../../web/src/api/org-organize', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchOrganizeActions: page.actions, fetchOrganizePreview: page.preview, runOrganizeAction: page.runAction,
  fetchOrganizeMerges: page.merges, applyOrganizeMerge: page.apply, skipOrganizeMerge: page.skip, splitBackOrganizeMerge: page.splitBack,
  saveOrganizePrompt: page.save, resetOrganizePrompt: page.reset, reopenOrganizeClose: page.reopen,
}))
vi.mock('../../web/src/api/org-threads-compact', async (orig) => ({ ...(await orig<Record<string, unknown>>()), undoThreadsCompact: page.undoCompact }))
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
const { ThreadOrganizeRun, RunAllConfirm, StaleConfirm } = await import('../../web/src/components/org/ThreadOrganizeRun')
const { ThreadOrganizePrompt } = await import('../../web/src/components/org/ThreadOrganizePrompt')
const { ThreadOutdated } = await import('../../web/src/components/org/ThreadOutdated')
const { ThreadOrganize } = await import('../../web/src/components/org/ThreadOrganize')
const { ThreadListBar } = await import('../../web/src/components/org/ThreadListBar')
const { closedReason } = await import('../../web/src/components/org/closed-reason')
const { reduceRun, runBusy, REFRESH_NOTE, STILL_UNCOUNTED_WORDS } = await import('../../web/src/components/org/thread-organize-run')
const { COMPACT_OFF_LINE, NO_AGENT_WORDS, PARTIAL_NOTE, runAllSteps } = await import('../../web/src/components/org/thread-organize-model')
const { resetOrganizeRunsForTests } = await import('../../web/src/components/org/useThreadOrganize')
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
  id, name, line, undo: id === 'stale' ? 'none' : 'each', never: [...NEVER_ALWAYS, `Only the ${id} rule of the garden.`],
  prompt: `Read the garden threads and ${id} them.`, default: `Read the garden threads and ${id} them.`, overridden: false, ...over,
})
const ACTIONS = [
  action('compact', 'Compact replies', 'Turn several replies under one question into one card.'),
  action('close', 'Close seen threads', 'Close threads whose every reply was seen.'),
  action('merge', 'Merge one subject', 'Propose one card for two threads on one subject.'),
  action('stale', 'Refresh stale cards', 'Ask each agent to bring its old cards up to date.'),
]
const MANY = { compact: { threads: 3, replies: 9 }, close: { threads: 12 }, merge: { pairs: 2 }, stale: { agents: 3, cards: 7 } }
const NONE = { compact: { threads: 0, replies: 0 }, close: { threads: 0 }, merge: { pairs: 0 }, stale: { agents: 0, cards: 0 } }
/** A preview the server's deadline cut short: every action it did not finish counts 0. */
const CUT = { ...NONE, partial: true }

const closeItem = (i: number) => ({ thread: `th-seeds-${i}`, title: `Seed tray ${i}`, why: 'Every reply seen; nothing waits on anyone' })
const merged = (i: number) => ({ from: `th-compost-${i}a`, into: `th-compost-${i}b`, title: `Compost bins turning ${i}`, intoTitle: `Compost bins by hand ${i}`, at: AT })
/** A pair the run proposed (`proposal(i)`), as the node lists it once he applied it. */
const applied = (i: number) => ({ from: `th-heater-${i}a`, into: `th-heater-${i}b`, title: `Greenhouse heater ${i}`, intoTitle: `Heater trips at night ${i}`, at: AT })
/** The node's merges as the server lists them. */
const listOf = (proposals: unknown[] = [], mergedPairs: unknown[] = []) => ({ proposals, merged: mergedPairs })
const proposal = (i: number) => ({ from: { id: `th-heater-${i}a`, title: `Greenhouse heater ${i}`, task: NODE }, into: { id: `th-heater-${i}b`, title: `Heater trips at night ${i}`, task: NODE }, sure: i === 0, why: 'Both are about the greenhouse heater', keeps: 'The newer card' })
/** What each step answers: 9 replies into 3, 12 closed and 1 kept, 2 proposals, 3 agents asked. */
const FULL: Record<ActionId, unknown> = {
  compact: { compacted: [4, 3, 2].map((parts, i) => ({ thread: `th-compost-${i}`, title: `Compost bin ${i}`, parts, model: true })), skipped: [] },
  close: { closed: Array.from({ length: 12 }, (_, i) => closeItem(i)), kept: [closeItem(100)] },
  merge: { proposals: [proposal(0), proposal(1)], read: 5 },
  stale: { agents: 3, cards: 7, unreached: [], sent: [0, 1, 2].map((i) => ({ task: `task-plot-${i}`, title: `Plot ${i}`, session: `session-plot-${i}`, cards: 2 })), failed: [], at: AT },
}

const STEPS = IDS.map((id, i) => ({ id, name: ACTIONS[i]!.name }))
const START: RunEvent = { type: 'start', run: 'organize-press-1', kind: 'all', steps: STEPS, request: MANY.stale }
const began = (id: ActionId): RunEvent => ({ type: 'began', id })
const done = (id: ActionId): RunEvent => ({ type: 'done', id, result: FULL[id] as never })
const ran = (id: ActionId): RunEvent[] => [began(id), done(id)]
const runOf = (events: RunEvent[]): Run => {
  const s = events.reduce(reduceRun, null as ReturnType<typeof reduceRun>)
  if (!s) throw new Error('the walk left no run')
  return s
}
const ENDED = runOf([START, ...IDS.flatMap(ran)])
/** A handle built by hand: the run as given, every control the test's to watch. */
const handleOf = (run: Run | null, threads: unknown[] | null = null) => ({ run, busy: runBusy(run), threads, keyRef: { current: null }, start: vi.fn(() => true), stop: vi.fn(), resume: vi.fn(), refresh: vi.fn(), resend: vi.fn(), review: vi.fn(), close: vi.fn(), show: vi.fn(), undoCompact: vi.fn(), reopen: vi.fn(), undoAll: vi.fn() })
/** "Each change" open: the rows of what the run changed are drawn. */
const OPEN: RunEvent = { type: 'show', what: 'changes', open: true }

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
  for (const fn of [page.actions, page.preview, page.runAction, page.merges, page.apply, page.skip, page.splitBack, page.save, page.reset, page.reopen, page.undoCompact, page.confirm]) fn.mockReset()
  page.reopen.mockResolvedValue(undefined)
  page.undoCompact.mockResolvedValue({ undone: true })
  page.actions.mockResolvedValue(ACTIONS)
  page.preview.mockResolvedValue(MANY)
  page.runAction.mockImplementation(async (_node: string, id: ActionId) => FULL[id])
  page.merges.mockResolvedValue(listOf())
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
    const props = { node: NODE, keyRef: { current: key }, busy: false, onRun: vi.fn(), onRunAll: vi.fn(), onPrompt: vi.fn(), onClose: vi.fn(), ...over }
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
    const counts = ['9 replies in 3 threads', '12 threads', '2 pairs', '3 agents · 7 cards']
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

  it('"Run all four…" is there, and the foot says what no action does', async () => {
    const { props, el } = menuOf()
    await draw(el)
    const runAll = one(tid('thread-organize-run-all'))!
    expect(runAll.getAttribute('role')).toBe('menuitem')
    expect(words(one('.org-organize-act-name', runAll))).toBe('Run all four…')
    expect(dimmed(runAll)).toBe(false)
    expect(words(one(tid('thread-organize-foot')))).toBe('None of these marks anything as seen.')
    await click(runAll)
    expect(props.onRunAll).toHaveBeenCalledTimes(1)
    expect(props.onRunAll).toHaveBeenCalledWith({ actions: ACTIONS, preview: MANY })
    expect(props.onRun).not.toHaveBeenCalled()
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
    page.preview.mockResolvedValue({ ...MANY, close: { threads: 0 }, stale: { agents: 0, cards: 0, unreached: 2 } })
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
    expect(props.onRunAll).not.toHaveBeenCalled()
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

  it('the "Merges" row: only while the node has a proposal or a merge to split back, with what it holds', async () => {
    const { props, el } = menuOf({ onMerges: vi.fn() })
    await draw(el)
    expect(page.merges).toHaveBeenCalledWith(NODE)
    expect(one(tid('thread-organize-merges-row'))).toBeNull()
    page.merges.mockResolvedValue(listOf([proposal(0)], [merged(0), merged(1)]))
    const again = menuOf({ onMerges: vi.fn() })
    await remount(again.el)
    const row = one(tid('thread-organize-merges-row'))!
    expect(row.getAttribute('role')).toBe('menuitem')
    expect(words(one('.org-organize-act-name', row))).toBe('Merges')
    expect(words(one(tid('thread-organize-count'), row))).toBe('1 to check · 2 merged')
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
    await act(async () => { m.resolve(listOf([proposal(0)], [merged(0)])) })
    await settle()
    expect(words(one(`${tid('thread-organize-merges-row')} ${tid('thread-organize-count')}`))).toBe('1 to check · 1 merged')
    expect(rows().length).toBe(4)
    await click(one(tid('thread-organize-merges-row')))
    expect(props.onMerges).toHaveBeenCalledTimes(1)
  })

  it('a preview the server cut short: a 0 says "Could not count in time" and CAN be pressed, and one line says the counts were not finished', async () => {
    // The close count was finished, the three others were cut by the deadline.
    page.preview.mockResolvedValue({ ...CUT, close: { threads: 12 } })
    const { props, el } = menuOf()
    await draw(el)
    expect(all(tid('thread-organize-count')).map(words)).toEqual(['Could not count in time', '12 threads', 'Could not count in time', 'Could not count in time'])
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
    expect(props.onRunAll).toHaveBeenCalledTimes(1)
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
    expect(props.onRunAll).not.toHaveBeenCalled()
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
    expect(words(one(`[data-organize-row="close"] ${tid('thread-organize-count')}`))).toBe('12 threads')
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
    expect(words(one(tid('thread-organize-foot')))).toBe('None of these marks anything as seen.')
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

describe('the confirm of "Run all four…"', () => {
  it('four steps with the counts, and the send sentence: only at the last step, cannot be taken back', async () => {
    await draw(createElement(RunAllConfirm, { actions: ACTIONS, preview: MANY } as never))
    const steps = all(`${tid('thread-organize-confirm')} li`)
    expect(steps.map((li) => li.getAttribute('data-action'))).toEqual(IDS)
    expect(steps.map((li) => words(one('.org-organize-confirm-name', li)))).toEqual(ACTIONS.map((a) => a.name))
    expect(steps.map((li) => words(one('.org-organize-confirm-words', li)))).toEqual([
      '9 replies in 3 threads: one card per thread',
      '12 threads: every reply already seen',
      '2 pairs to read: proposals only',
      '3 agents · 7 cards: asked at the last step',
    ])
    const send = words(one(tid('thread-organize-confirm-send')))
    // "About": counted when the menu opened; who it goes to is decided when the run reaches the step.
    expect(send).toContain('the request to about 3 agents for 7 stale cards')
    expect(send).toContain('only at the last step')
    expect(send).toMatch(/cannot be taken back/i)
    expect(words(one(tid('thread-organize-confirm-undo')))).toMatch(/^Can be undone/)
    expect(words(one(tid('thread-organize-confirm')))).toContain('Nothing is marked seen')
  })

  it('names who the request goes to and whose cards it leaves out, under the send sentence; a server that names nobody draws neither line', async () => {
    const who = { agents: [{ title: 'Garden lead', cards: 5 }, { title: 'Plot 2', cards: 2 }], more: 1, unreached: [{ title: 'Compost bin', cards: 2, why: 'no_session' }] }
    await draw(createElement(RunAllConfirm, { actions: ACTIONS, preview: { ...MANY, who: { stale: who } } } as never))
    expect(words(one(tid('thread-organize-confirm-to')))).toBe('Agents with stale cards now: Garden lead (5 cards), Plot 2 (2 cards), and 1 more.')
    expect(words(one(tid('thread-organize-confirm-not-asked')))).toBe('Not asked: Compost bin (no session).')
    // In the order he reads them: what goes out, to whom, who is left out.
    const lines = all(`${tid('thread-organize-confirm')} > p`).map((p) => p.getAttribute('data-testid'))
    expect(lines.slice(lines.indexOf('thread-organize-confirm-send'), lines.indexOf('thread-organize-confirm-send') + 3)).toEqual(['thread-organize-confirm-send', 'thread-organize-confirm-to', 'thread-organize-confirm-not-asked'])
    await draw(createElement(RunAllConfirm, { actions: ACTIONS, preview: MANY } as never))
    expect([one(tid('thread-organize-confirm-to')), one(tid('thread-organize-confirm-not-asked'))]).toEqual([null, null])
  })

  it('the one action that sends, pressed alone: the same names under its own sentence, and what a new run takes away', async () => {
    const request = { agents: 1, cards: 2, who: { agents: [{ title: 'Garden lead', cards: 2 }], unreached: [{ title: 'Plot 3', cards: 1, why: 'stopped' }] } }
    await draw(createElement(StaleConfirm, { request, replaces: 'Start a new run? The undo rows of the last one go.' } as never))
    expect(all(`${tid('thread-organize-confirm-stale')} > p`).map(words)).toEqual([
      'This sends the request to about 1 agent for 2 stale cards. Once sent it cannot be taken back. Nothing is closed and nothing is marked seen.',
      'Agents with stale cards now: Garden lead (2 cards).',
      'Not asked: Plot 3 (session stopped).',
      'Start a new run? The undo rows of the last one go.',
    ])
    await draw(createElement(StaleConfirm, { request: { agents: 3, cards: 7 } } as never))
    expect(all(`${tid('thread-organize-confirm-stale')} > p`).length).toBe(1)
  })

  it('with no agent to ask: the step says nothing to do and no send is promised', async () => {
    await draw(createElement(RunAllConfirm, { actions: ACTIONS, preview: { ...MANY, stale: { agents: 0, cards: 4 } } } as never))
    expect(words(one(`${tid('thread-organize-confirm')} li[data-action="stale"] .org-organize-confirm-words`))).toBe('Nothing to do')
    const send = words(one(tid('thread-organize-confirm-send')))
    expect(send).toMatch(/^No request to agents will be sent/)
    expect(send).not.toMatch(/cannot be taken back/i)
  })

  it('Compact switched off and an agent not running are said on their steps', async () => {
    await draw(createElement(RunAllConfirm, { actions: ACTIONS, preview: { ...MANY, stale: { agents: 0, cards: 0, unreached: 2 } }, knows: { compactOff: true } } as never))
    expect(words(one(`${tid('thread-organize-confirm')} li[data-action="compact"] .org-organize-confirm-words`))).toBe('Compact is off')
    expect(words(one(`${tid('thread-organize-confirm')} li[data-action="stale"] .org-organize-confirm-words`))).toBe('2 cards: agent not running')
    expect(one(tid('thread-organize-confirm-partial'))).toBeNull()
    expect(one(tid('thread-organize-confirm-replaces'))).toBeNull()
  })

  it('a preview the server cut short: the counts could not be finished, never "Nothing to do", and a request may still go', async () => {
    await draw(createElement(RunAllConfirm, { actions: ACTIONS, preview: { ...CUT, close: { threads: 12 } } } as never))
    expect(all(`${tid('thread-organize-confirm')} li .org-organize-confirm-words`).map(words)).toEqual([
      'Could not count in time: it runs on what it finds',
      '12 threads: every reply already seen',
      'Could not count in time: it runs on what it finds',
      'Could not count in time: asked at the last step',
    ])
    expect(words(one(tid('thread-organize-confirm-partial')))).toBe(PARTIAL_NOTE)
    const send = words(one(tid('thread-organize-confirm-send')))
    expect(send).not.toMatch(/^No request/)
    expect(send).toContain('how many could not be counted in time')
    expect(send).toMatch(/cannot be taken back/i)
    expect(words(one(tid('thread-organize-confirm')))).not.toContain('Nothing to do')
  })

  it('over a result with changes still to undo, the confirm says what the new run takes away', async () => {
    const GONE = 'The undo rows of the last one go: 3 compacts and 12 closes could still be undone here. What it changed stays as it is.'
    await draw(createElement(RunAllConfirm, { actions: ACTIONS, preview: MANY, replaces: GONE } as never))
    expect(words(one(tid('thread-organize-confirm-replaces')))).toBe(GONE)
  })
})

describe('the run panel', () => {
  // The node's merges as its list has them: the two pairs the run proposed, none applied.
  beforeEach(() => { page.merges.mockResolvedValue(listOf([proposal(0), proposal(1)])) })
  const panelOf = (run: Run | null, threads: unknown[] | null = null) => {
    const handle = handleOf(run, threads)
    return { handle, el: createElement(ThreadOrganizeRun, { node: NODE, handle } as never) }
  }
  const stepWords = (id: ActionId) => words(one(`${tid('thread-organize-step')}[data-action="${id}"] ${tid('thread-organize-step-words')}`))
  const stepRow = (id: ActionId) => one(`${tid('thread-organize-step')}[data-action="${id}"]`)!
  // The rows of the closed threads (the panel's own close key carries the same test id: see the li).
  const closes = () => all(`li${tid('thread-organize-close')}`)

  it('no run: nothing is drawn', async () => {
    await draw(panelOf(null).el)
    expect(one(tid('thread-organize-panel'))).toBeNull()
    expect(host.innerHTML).toBe('')
  })

  it('running: Stop, the steps in order, and the step that sends reads "next · not sent yet"', async () => {
    const { handle, el } = panelOf(runOf([START, began('compact')]))
    await draw(el)
    const panel = one(tid('thread-organize-panel'))!
    expect(panel.getAttribute('data-phase')).toBe('running')
    expect(panel.getAttribute('data-run')).toBe('organize-press-1')
    expect(words(one(tid('thread-organize-head')))).toBe('Organizing0 of 4 done')
    expect(all(tid('thread-organize-step')).map((li) => [li.getAttribute('data-action'), li.getAttribute('data-mark')])).toEqual([['compact', 'running'], ['close', 'next'], ['merge', 'next'], ['stale', 'next']])
    expect(stepWords('compact')).toBe('running')
    expect(stepWords('stale')).toBe('next · not sent yet')
    // Its row names the request that has not gone.
    expect(words(one('.org-organize-step-name', stepRow('stale')))).toBe('Refresh stale cards · the request to about 3 agents for 7 stale cards')
    const stop = one(tid('thread-organize-stop'))!
    expect(words(stop)).toBe('Stop')
    expect(off(stop)).toBe(false)
    // While it runs: no close, no continue, no result.
    expect(one(tid('thread-organize-panel-close'))).toBeNull()
    expect(one('[aria-label="Close the Organize result"]')).toBeNull()
    expect(one(tid('thread-organize-continue'))).toBeNull()
    expect(one(tid('thread-organize-result'))).toBeNull()
    await click(stop)
    expect(handle.stop).toHaveBeenCalledTimes(1)
  })

  it('stopping: Stop is disabled and the head says "Stopping after this step"', async () => {
    const { handle, el } = panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'stop' }]))
    await draw(el)
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('stopping')
    expect(words(one(tid('thread-organize-head')))).toContain('Stopping after this step')
    const stop = one(tid('thread-organize-stop'))!
    expect(off(stop)).toBe(true)
    await click(stop)
    expect(handle.stop).not.toHaveBeenCalled()
    // The call in flight still runs, and the request still has not gone.
    expect(stepRow('close').getAttribute('data-mark')).toBe('running')
    expect(stepWords('stale')).toBe('next · not sent yet')
    expect(one(tid('thread-organize-result'))).toBeNull()
  })

  it('stopped: "Run the other 2", the request "not sent", what was done kept with its way back', async () => {
    const { handle, el } = panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'stop' }, done('close'), OPEN]))
    await draw(el)
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('stopped')
    expect(words(one(`${tid('thread-organize-head')} strong`))).toBe('Stopped after 2 of 4.')
    expect(stepWords('compact')).toBe('Combined 9 replies into 3')
    expect(stepWords('close')).toBe('Closed 12 threads')
    expect(stepWords('merge')).toBe('did not run')
    expect(stepWords('stale')).toBe('not sent')
    expect(stepRow('stale').getAttribute('data-mark')).toBe('not-run')
    expect(one(tid('thread-organize-stop'))).toBeNull()
    const go = one(tid('thread-organize-continue'))!
    expect(words(go)).toBe('Run the other 2')
    expect(words(one(tid('thread-organize-continue-note')))).toBe('Skips the 2 steps already done and sends the request once.')
    await click(go)
    expect(handle.resume).toHaveBeenCalledTimes(1)
    // What the first two steps changed can be taken back, and nothing says a request went.
    expect(all(tid('thread-organize-compact')).length).toBe(3)
    expect(closes().length).toBe(3)
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 3 compacts and 12 closes.')
    await click(one('[aria-label="Close the Organize result"]'))
    expect(handle.close).toHaveBeenCalledTimes(1)
  })

  it('done: the result with "Undo all", and beside it BEFORE any press what it cannot take back', async () => {
    const { handle, el } = panelOf(ENDED)
    await draw(el)
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('done')
    expect(words(one(tid('thread-organize-head')))).toBe('Combined 9 replies into 3. Closed 12 threads. 2 merges proposed. Request sent to 3 agents about 6 cards · cannot be taken back.')
    expect(all(tid('thread-organize-step')).map((li) => li.getAttribute('data-mark'))).toEqual(['done', 'done', 'done', 'done'])
    expect(words(one('.org-organize-step-name', stepRow('stale')))).toBe('Refresh stale cards')
    expect(one(tid('thread-organize-stop'))).toBeNull()
    expect(one(tid('thread-organize-continue'))).toBeNull()

    const undoAll = one(tid('thread-organize-undo-all'))!
    expect(words(undoAll)).toBe('Undo all')
    expect(off(undoAll)).toBe(false)
    const note = one(tid('thread-organize-undo-note'))!
    expect(words(note)).toBe('Undoes 3 compacts and 12 closes; the request to agents cannot be taken back, and the 2 merge proposals stay listed.')
    // The note is the key's description, so it is read with the key before he presses.
    expect(note.getAttribute('id')).toBeTruthy()
    expect(undoAll.getAttribute('aria-describedby')).toBe(note.getAttribute('id'))
    for (const fn of [handle.undoAll, handle.undoCompact, handle.reopen, handle.show]) expect(fn).not.toHaveBeenCalled()
    await click(undoAll)
    expect(handle.undoAll).toHaveBeenCalledTimes(1)
  })

  it('done: the changes are behind "Each change (15)", closed, so the result stays short; he opens them', async () => {
    const { handle, el } = panelOf(ENDED)
    await draw(el)
    const each = one(tid('thread-organize-each'))!
    expect(words(each)).toBe('Each change (15)')
    expect(each.getAttribute('aria-expanded')).toBe('false')
    // Closed: no row of a change is drawn, only Undo all with its note, the key, and the merges row.
    expect(one(tid('thread-organize-each-list'))).toBeNull()
    expect(all(tid('thread-organize-compact'))).toEqual([])
    expect(closes()).toEqual([])
    expect(one(tid('thread-organize-kept'))).toBeNull()
    expect(one(tid('thread-organize-undo-all'))).not.toBeNull()
    expect(one(tid('thread-organize-review'))).not.toBeNull()
    await click(each)
    expect(handle.show).toHaveBeenCalledWith('changes', true)
    // Open (the run holds the choice): the rows, under the key that names them.
    const open = panelOf(runOf([START, ...IDS.flatMap(ran), OPEN]))
    await remount(open.el)
    const key = one(tid('thread-organize-each'))!
    expect(key.getAttribute('aria-expanded')).toBe('true')
    expect(key.getAttribute('aria-controls')).toBe(one(tid('thread-organize-each-list'))!.getAttribute('id'))
    expect(all(tid('thread-organize-compact')).length).toBe(3)
    expect(closes().length).toBe(3)
    await click(key)
    expect(open.handle.show).toHaveBeenCalledWith('changes', false)
  })

  it('the Undo all note counts the merges of THIS run from the node\'s live list: applied ones stay merged, and are not counted as proposals', async () => {
    // He applied both proposals since the step answered "2 merges proposed".
    page.merges.mockResolvedValue(listOf([], [applied(0), applied(1)]))
    await draw(panelOf(ENDED).el)
    expect(page.merges).toHaveBeenCalledTimes(1)
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 3 compacts and 12 closes; the request to agents cannot be taken back, and the 2 merges you applied stay merged (Split back each).')
    expect(words(one(tid('thread-organize-merges-words')))).toBe('2 merges applied: Split back takes one back')
    // One applied, one still proposed.
    page.merges.mockResolvedValue(listOf([proposal(1)], [applied(0)]))
    await remount(panelOf(ENDED).el)
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 3 compacts and 12 closes; the request to agents cannot be taken back, the 1 merge proposal stays listed, and the 1 merge you applied stays merged (Split back each).')
    expect(words(one(tid('thread-organize-merges-words')))).toBe('1 merge to check: nothing merges until you apply')
  })

  it('merges of an earlier run are not this run\'s: the note leaves them out, the merges row still counts the node\'s', async () => {
    // The node lists one pair this run proposed, and two merges he applied before this run (other pairs).
    page.merges.mockResolvedValue(listOf([proposal(1)], [merged(0), merged(1)]))
    await draw(panelOf(ENDED).el)
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 3 compacts and 12 closes; the request to agents cannot be taken back, and the 1 merge proposal stays listed.')
    // The row that opens the merges names what is there to check on the node, as before.
    expect(words(one(tid('thread-organize-merges-words')))).toBe('1 merge to check: nothing merges until you apply')
    // A run with no merge step, the merges opened under it: its note names no merge at all.
    const closeOnly = runOf([{ type: 'start', run: 'organize-press-7', kind: 'one', steps: [STEPS[1]!] }, ...ran('close'), { type: 'show', what: 'merges', open: true }])
    await remount(panelOf(closeOnly).el)
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 12 closes.')
  })

  it('a send whose cards were all asked within the hour by another run: said as that, and the note claims no request of this run', async () => {
    const askedBefore = { agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: AT, already: true, askedBefore: 7, askedBy: [{ node: 'task-plot-2', title: 'Plot 2', cards: 7 }] }
    await draw(panelOf(runOf([START, ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale'), { type: 'done', id: 'stale', result: askedBefore as never }])).el)
    expect(stepWords('stale')).toBe('Already asked within the hour: nothing sent')
    expect(all(`${tid('thread-organize-step')}[data-action="stale"] ${tid('thread-organize-step-detail')}`).map(words)).toEqual(['7 cards left out: asked within the hour by Plot 2'])
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 3 compacts and 12 closes; the 2 merge proposals stay listed.')
    // A request recorded as asked whose delivery is not confirmed is this run's, and is said as that.
    const unsure = { agents: 1, cards: 2, unreached: [], sent: [], unsure: [{ task: 'task-plot-9', title: 'Plot 9', session: 'session-plot-9', cards: 2 }], failed: [], at: AT, already: true }
    await remount(panelOf(runOf([START, ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale'), { type: 'done', id: 'stale', result: unsure as never }])).el)
    expect(stepWords('stale')).toBe('Request asked of 1 agent · delivery not confirmed · not sent again')
    expect(all(`${tid('thread-organize-step')}[data-action="stale"] ${tid('thread-organize-step-detail')}`).map(words)).toEqual(['Asked, delivery not confirmed: Plot 9'])
    expect(words(one(tid('thread-organize-undo-note')))).toContain('the request to agents cannot be taken back')
  })

  it('a close that is no longer Organize\'s: its row says so, has no Reopen, and Undo all leaves it', async () => {
    const CLOSED_AT = at('09:01')
    const byOrganize = (i: number) => ({ id: `th-seeds-${i}`, closed: { how: 'acked', by: 'agent', settled: 'organize', at: CLOSED_AT } })
    const saw = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`th-seeds-${i}`, CLOSED_AT]))
    const run = runOf([START, ...IDS.flatMap(ran), OPEN, { type: 'saw', closed: saw }])
    // Seed tray 0: he reopened it and closed it himself. Seed tray 1: reopened on its card. Seed tray 2: still Organize's.
    const threads = [
      { id: 'th-seeds-0', closed: { how: 'acked', by: 'human', at: at('10:00') } },
      { id: 'th-seeds-1' },
      ...Array.from({ length: 10 }, (_, i) => byOrganize(i + 2)),
    ]
    const { handle, el } = panelOf(run, threads)
    await draw(el)
    const [s0, s1, s2] = closes() as [Element, Element, Element]
    expect(words(one(tid('thread-organize-close-since'), s0))).toBe('You closed it since')
    expect(s0.getAttribute('data-undo')).toBe('since')
    expect(one('button', s0)).toBeNull()
    expect(words(one(tid('thread-organize-close-since'), s1))).toBe('Reopened since')
    expect(one('button', s1)).toBeNull()
    expect(words(one(tid('thread-organize-close-key'), s2))).toBe('Reopen')
    expect(one(tid('thread-organize-close-since'), s2)).toBeNull()
    // What Undo all would take back now: the ten closes still Organize's.
    expect(words(one(tid('thread-organize-undo-note')))).toMatch(/^Undoes 3 compacts and 10 closes;/)
    expect(off(one(tid('thread-organize-undo-all')))).toBe(false)
    expect(handle.reopen).not.toHaveBeenCalled()
  })

  it('done: each compact with its own Undo, and the proposals behind "Review", closed until he opens them', async () => {
    const { handle, el } = panelOf(runOf([START, ...IDS.flatMap(ran), OPEN]))
    await draw(el)
    const compacts = all(tid('thread-organize-compact'))
    expect(compacts.map((li) => words(one('.org-organize-change-words', li)))).toEqual(['Combined 4 replies: Compost bin 0', 'Combined 3 replies: Compost bin 1', 'Combined 2 replies: Compost bin 2'])
    const undo = one(tid('thread-organize-compact-key'), compacts[1]!)!
    expect(words(undo)).toBe('Undo')
    expect(undo.getAttribute('aria-label')).toBe('Undo: Combined 3 replies: Compost bin 1')
    await click(undo)
    expect(handle.undoCompact).toHaveBeenCalledTimes(1)
    expect(handle.undoCompact).toHaveBeenCalledWith('th-compost-1')
    // What it kept open is said, with why.
    expect(words(one(tid('thread-organize-kept')))).toContain('Kept 1 thread open')
    expect(words(one(tid('thread-organize-kept')))).toContain('Seed tray 100')
    // A run of all leaves the proposals closed: the node's list is read once, for the counts, and no pair is drawn.
    expect(one(tid('thread-organize-merges'))).toBeNull()
    expect(page.merges).toHaveBeenCalledTimes(1)
    expect(page.merges).toHaveBeenCalledWith(NODE)
    expect(words(one('.org-organize-merges-row .org-organize-change-words'))).toBe('2 merges to check: nothing merges until you apply')
    const review = one(tid('thread-organize-review'))!
    expect(words(review)).toBe('Review')
    expect(review.getAttribute('aria-expanded')).toBe('false')
    await click(review)
    expect(handle.show).toHaveBeenCalledWith('merges', true)
  })

  it('closed threads: 3 listed of 12, and "Show all 12" asks for the whole list', async () => {
    const { handle, el } = panelOf(runOf([START, ...IDS.flatMap(ran), OPEN]))
    await draw(el)
    expect(words(one('.org-organize-closed .org-organize-result-head'))).toBe('Closed 12 threads you had seen')
    expect(closes().map((li) => li.getAttribute('data-thread-id'))).toEqual(['th-seeds-0', 'th-seeds-1', 'th-seeds-2'])
    expect(words(one('.org-organize-more-count'))).toBe('3 of 12 shown')
    const more = one(tid('thread-organize-show-all'))!
    expect(words(more)).toBe('Show all 12')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('aria-controls')).toBe(one(tid('thread-organize-closes'))!.getAttribute('id'))
    await click(more)
    expect(handle.show).toHaveBeenCalledTimes(1)
    expect(handle.show).toHaveBeenCalledWith('closed', true)
  })

  it('closes that took an Outdated mark off: said with the closed list and beside Undo all', async () => {
    const close = { ...(FULL.close as object), left: 0, model: true, outdatedDropped: 1 }
    await draw(panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'done', id: 'close', result: close as never }, ...ran('merge'), ...ran('stale'), OPEN])).el)
    expect(words(one(tid('thread-organize-outdated-dropped')))).toBe('1 of them was marked Outdated: Reopen does not bring the mark back')
    expect(words(one(tid('thread-organize-undo-note')))).toContain('1 Outdated mark a close took off does not come back')
  })

  it('the whole list: all 12, each with a Reopen that names its thread', async () => {
    const { handle, el } = panelOf(runOf([START, ...IDS.flatMap(ran), OPEN, { type: 'show', what: 'closed', open: true }]))
    await draw(el)
    expect(closes().map((li) => li.getAttribute('data-thread-id'))).toEqual(Array.from({ length: 12 }, (_, i) => `th-seeds-${i}`))
    const keys = closes().map((li) => one(tid('thread-organize-close-key'), li))
    expect(keys.map(words)).toEqual(Array.from({ length: 12 }, () => 'Reopen'))
    expect(keys.map((k) => k!.getAttribute('aria-label'))).toEqual(Array.from({ length: 12 }, (_, i) => `Reopen: Seed tray ${i}`))
    expect(words(one('.org-organize-more-count'))).toBe('12 of 12 shown')
    await click(keys[7]!)
    expect(handle.reopen).toHaveBeenCalledTimes(1)
    expect(handle.reopen).toHaveBeenCalledWith('th-seeds-7')
    await click(keys[11]!)
    expect(handle.reopen).toHaveBeenLastCalledWith('th-seeds-11')
    const fewer = one(tid('thread-organize-show-all'))!
    expect(words(fewer)).toBe('Show fewer')
    expect(fewer.getAttribute('aria-expanded')).toBe('true')
    await click(fewer)
    expect(handle.show).toHaveBeenCalledWith('closed', false)
  })

  it('a write that did not go is said on its own row and its key stays; one that went reads "Undone" / "Reopened" with no key', async () => {
    const { handle, el } = panelOf(runOf([
      START, ...IDS.flatMap(ran), OPEN,
      { type: 'undo', key: 'compact:th-compost-0', mark: 'done' },
      { type: 'undo', key: 'compact:th-compost-1', mark: { failed: 'Not undone: this card changed since. Try again.' } },
      { type: 'undo', key: 'close:th-seeds-0', mark: 'done' },
      { type: 'undo', key: 'close:th-seeds-1', mark: { failed: 'Not saved: Walnut could not reach the server. Try again.' } },
    ]))
    await draw(el)
    const [c0, c1, c2] = all(tid('thread-organize-compact')) as [Element, Element, Element]
    // Taken back: the word, and no key left on the row.
    expect(c0.getAttribute('data-undo')).toBe('done')
    expect(words(one(tid('thread-organize-compact-done'), c0))).toBe('Undone')
    expect(one('button', c0)).toBeNull()
    // Not taken back: why, on this row only, and the key still there to press again.
    expect(c1.getAttribute('data-undo')).toBe('failed')
    const c1Failed = one(tid('thread-organize-compact-failed'), c1)!
    // The card family's own failure line (thread-write-failure.tsx CardWriteFailure), inside the row.
    expect(one('[role="alert"][data-how="undo"]', c1Failed)).not.toBeNull()
    expect(words(c1Failed)).toBe('Not undone: this card changed since. Try again.')
    const c1Key = one(tid('thread-organize-compact-key'), c1)!
    expect(words(c1Key)).toBe('Undo')
    expect(off(c1Key)).toBe(false)
    await click(c1Key)
    expect(handle.undoCompact).toHaveBeenCalledWith('th-compost-1')
    expect(c2.hasAttribute('data-undo')).toBe(false)
    expect(one(tid('thread-organize-compact-failed'), c2)).toBeNull()

    const [s0, s1, s2] = closes() as [Element, Element, Element]
    expect(words(one(tid('thread-organize-close-done'), s0))).toBe('Reopened')
    expect(one('button', s0)).toBeNull()
    expect(words(one(tid('thread-organize-close-failed'), s1))).toBe('Not saved: Walnut could not reach the server. Try again.')
    const s1Key = one(tid('thread-organize-close-key'), s1)!
    expect(words(s1Key)).toBe('Reopen')
    expect(off(s1Key)).toBe(false)
    await click(s1Key)
    expect(handle.reopen).toHaveBeenCalledWith('th-seeds-1')
    expect(one(tid('thread-organize-close-failed'), s2)).toBeNull()
    expect(all('[role="alert"]', one(tid('thread-organize-result'))!).length).toBe(2)
    // Something is still left to take back, the failed ones included.
    expect(off(one(tid('thread-organize-undo-all')))).toBe(false)
  })

  it('a change the server refused to take back: the row says its sentence, has no key, and Undo all leaves it', async () => {
    const SENTENCE = 'Not reopened: you closed this thread yourself since Organize closed it.'
    const { handle, el } = panelOf(runOf([
      START, ...IDS.flatMap(ran), OPEN,
      { type: 'undo', key: 'close:th-seeds-0', mark: { refused: SENTENCE } },
      { type: 'undo', key: 'compact:th-compost-1', mark: { refused: 'Combined again since: not undone' } },
    ]))
    await draw(el)
    const s0 = closes()[0]!
    expect(s0.getAttribute('data-undo')).toBe('refused')
    expect(words(one(tid('thread-organize-close-refused'), s0))).toBe(SENTENCE)
    expect(one('button', s0)).toBeNull()
    // Not a write that failed: no failure line, nothing to press again.
    expect(one(tid('thread-organize-close-failed'), s0)).toBeNull()
    const c1 = all(tid('thread-organize-compact'))[1]!
    expect(c1.getAttribute('data-undo')).toBe('refused')
    expect(words(one(tid('thread-organize-compact-refused'), c1))).toBe('Combined again since: not undone')
    expect(one('button', c1)).toBeNull()
    // The rows beside them keep their keys.
    expect(words(one(tid('thread-organize-close-key'), closes()[1]!))).toBe('Reopen')
    expect(words(one(tid('thread-organize-undo-note')))).toMatch(/^Undoes 2 compacts and 11 closes;/)
    expect(handle.reopen).not.toHaveBeenCalled()
  })

  it('a write on its way: its key is off and says so, and "Undo all" waits for it', async () => {
    const { handle, el } = panelOf(runOf([START, ...IDS.flatMap(ran), OPEN, { type: 'undo', key: 'compact:th-compost-0', mark: 'busy' }, { type: 'undo', key: 'close:th-seeds-2', mark: 'busy' }]))
    await draw(el)
    const undo = one(`${tid('thread-organize-compact')}[data-thread-id="th-compost-0"] ${tid('thread-organize-compact-key')}`)!
    expect(words(undo)).toBe('Undoing…')
    expect(off(undo)).toBe(true)
    expect(undo.getAttribute('aria-busy')).toBe('true')
    const reopen = one(`${tid('thread-organize-close')}[data-thread-id="th-seeds-2"] ${tid('thread-organize-close-key')}`)!
    expect(words(reopen)).toBe('Reopening…')
    expect(off(reopen)).toBe(true)
    const undoAll = one(tid('thread-organize-undo-all'))!
    expect(off(undoAll)).toBe(true)
    await click(undoAll)
    expect(handle.undoAll).not.toHaveBeenCalled()
  })

  it('everything taken back: "Undo all" is off, and its note still says what could not be', async () => {
    const marks = [...[0, 1, 2].map((i) => `compact:th-compost-${i}`), ...Array.from({ length: 12 }, (_, i) => `close:th-seeds-${i}`)].map((k): RunEvent => ({ type: 'undo', key: k, mark: 'done' }))
    await draw(panelOf(runOf([START, ...IDS.flatMap(ran), OPEN, ...marks])).el)
    expect(off(one(tid('thread-organize-undo-all')))).toBe(true)
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Nothing is left to undo; the request to agents cannot be taken back, and the 2 merge proposals stay listed.')
    expect(all(tid('thread-organize-compact-done')).map(words)).toEqual(['Undone', 'Undone', 'Undone'])
    expect(all(tid('thread-organize-close-done')).map(words)).toEqual(['Reopened', 'Reopened', 'Reopened'])
    expect(all(`${tid('thread-organize-result')} ${tid('thread-organize-compact-key')}, ${tid('thread-organize-result')} ${tid('thread-organize-close-key')}`)).toEqual([])
  })

  it('a refused step says the server\'s sentence on its row, and a failed one ends the run with Retry', async () => {
    const WHY = 'Not closed: a thread here holds words you have not seen.'
    await draw(panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'refused', id: 'close', why: WHY, rule: 'unseen' }, began('merge')])).el)
    expect(stepRow('close').getAttribute('data-mark')).toBe('refused')
    const said = one(tid('thread-organize-step-words'), stepRow('close'))!
    expect(words(said)).toBe(WHY)
    expect(said.getAttribute('role')).toBe('alert')
    // The run went on.
    expect(stepRow('merge').getAttribute('data-mark')).toBe('running')
    expect(one(tid('thread-organize-continue'))).toBeNull()

    const FAILED = 'This step did not finish. Nothing else was run.'
    const { handle, el } = panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'failed', id: 'close', why: FAILED }]))
    await remount(el)
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('failed')
    expect(words(one(`${tid('thread-organize-head')} strong`))).toBe('Stopped at step 2 of 4: Close seen threads did not finish.')
    expect(stepRow('close').getAttribute('data-mark')).toBe('failed')
    expect(words(one(`${tid('thread-organize-step-words')}[role="alert"]`, stepRow('close')))).toBe(FAILED)
    expect(stepWords('stale')).toBe('not sent')
    const retry = one(tid('thread-organize-continue'))!
    expect(words(retry)).toBe('Retry')
    await click(retry)
    expect(handle.resume).toHaveBeenCalledTimes(1)
  })

  it('nothing to do: the head says so and no result is drawn', async () => {
    page.merges.mockResolvedValue(listOf())
    const empty: Record<ActionId, unknown> = { compact: { compacted: [], skipped: [] }, close: { closed: [], kept: [] }, merge: { proposals: [], read: 0 }, stale: { agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: AT } }
    await draw(panelOf(runOf([START, ...IDS.flatMap((id): RunEvent[] => [began(id), { type: 'done', id, result: empty[id] as never }])])).el)
    expect(words(one(tid('thread-organize-head')))).toBe('Nothing to do.')
    expect(one(tid('thread-organize-result'))).toBeNull()
    expect(one(tid('thread-organize-undo-all'))).toBeNull()
    expect(all(tid('thread-organize-step-words')).map(words)).toEqual(['Nothing to combine', 'Nothing to close', 'No merges proposed', 'No request sent'])
  })

  it('threads the close step left unread or kept open: the head and the step say so, never "Nothing to do."', async () => {
    page.merges.mockResolvedValue(listOf())
    const pressed = (id: ActionId, result: unknown): RunEvent[] => [{ type: 'start', run: 'organize-press-left', kind: 'one', steps: [{ id, name: 'Close threads you have seen' }] }, began(id), { type: 'done', id, result: result as never }]
    // The model's answer could not be read: the three threads the menu counted are all left, and the panel says why.
    await draw(panelOf(runOf(pressed('close', { closed: [], kept: [], left: 3, model: false, unreadable: 3 }))).el)
    expect(words(one(tid('thread-organize-head')))).toBe('None closed: the model\'s answer could not be read.')
    expect(all(tid('thread-organize-step-words')).map(words)).toEqual(['None closed: the model\'s answer could not be read'])
    expect(all(tid('thread-organize-step-detail')).map(words)).toEqual(['3 threads left for the next run'])
    expect(one(tid('thread-organize-result'))).toBeNull()
    // Nothing of it is done: no check mark on the step or on the head, and no room kept for one (every line starts at the panel's edge).
    expect(all('.org-organize-step-mark')).toEqual([])
    expect(one('.org-organize-steps')!.hasAttribute('data-marks')).toBe(false)
    expect(document.body.textContent).not.toContain('Nothing to')
    // A model that kept every thread open: the step says how many, and the result lists them with why.
    await draw(panelOf(runOf(pressed('close', { closed: [], kept: [{ thread: 'th-seeds-1', title: 'Seed tray 1', why: 'a date still to come' }], left: 2, model: true }))).el)
    expect(words(one(tid('thread-organize-head')))).toBe('Kept 1 thread open.')
    expect(all(tid('thread-organize-step-words')).map(words)).toEqual(['Kept 1 thread open'])
    expect(all(tid('thread-organize-step-detail')).map(words)).toEqual(['2 more left for the next run'])
    expect(words(one(tid('thread-organize-each')))).toBe('Kept open (1)')
    expect(document.body.textContent).not.toContain('Nothing to')
  })

  it('who the request could not reach is named under its step', async () => {
    const stale = { agents: 1, cards: 5, unreached: [{ task: 'task-compost', title: 'Compost bin', cards: 2, why: 'no_session' }], sent: [{ task: 'task-plot-0', title: 'Plot 0', session: 'session-plot-0', cards: 3 }], failed: [{ task: 'task-seeds', title: 'Seed trays', error: 'not taken' }], at: AT }
    await draw(panelOf(runOf([START, ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale'), { type: 'done', id: 'stale', result: stale as never }])).el)
    const { handle, el } = panelOf(runOf([START, ...ran('compact'), ...ran('close'), ...ran('merge'), began('stale'), { type: 'done', id: 'stale', result: stale as never }]))
    await remount(el)
    expect(stepWords('stale')).toBe('Request sent to 1 agent about 3 cards · cannot be taken back')
    expect(all(tid('thread-organize-step-detail'), stepRow('stale')).map(words)).toEqual(['Could not reach: Compost bin (no session)', 'Start or resume their sessions, then run this step again.'])
    // The agents the send failed for, by name, with a Retry for them alone (the same request id again).
    const undelivered = one(tid('thread-organize-undelivered'), stepRow('stale'))!
    expect(words(one('span', undelivered))).toBe('Not delivered to: Seed trays')
    // No check beside a request that did not reach everyone, on its row or at the head; the steps that ended whole keep theirs.
    expect(one('.org-organize-step-mark svg', stepRow('stale'))).toBeNull()
    expect(one('.org-organize-panel-head .org-organize-step-mark svg')).toBeNull()
    expect(one('.org-organize-step-mark svg', stepRow('compact'))).not.toBeNull()
    const resend = one(tid('thread-organize-resend'), undelivered)!
    expect(words(resend)).toBe('Retry')
    expect(resend.getAttribute('aria-describedby')!.split(' ').map((id) => words(document.getElementById(id)))).toEqual(['Not delivered to: Seed trays', 'Sends it to them only: nobody is asked twice.'])
    await click(resend)
    expect(handle.resend).toHaveBeenCalledTimes(1)
    expect(handle.resume).not.toHaveBeenCalled()
  })

  it('a step that gave no answer: "Refresh" reads what is left, and never runs it again', async () => {
    const NO_ANSWER = 'No answer from the server, so Walnut cannot say whether this step ran. What it changed may not be listed here.'
    const lost = runOf([START, ...ran('compact'), began('close'), { type: 'failed', id: 'close', why: NO_ANSWER, unsure: true }])
    const { handle, el } = panelOf(lost)
    await draw(el)
    expect(words(one(`${tid('thread-organize-head')} strong`))).toBe('Stopped at step 2 of 4: Close seen threads gave no answer.')
    expect(stepWords('close')).toBe(NO_ANSWER)
    const key = one(tid('thread-organize-continue'))!
    expect(words(key)).toBe('Refresh')
    expect(key.getAttribute('data-act')).toBe('refresh')
    expect(words(one(tid('thread-organize-continue-note')))).toBe(REFRESH_NOTE)
    await click(key)
    expect(handle.refresh).toHaveBeenCalledTimes(1)
    expect(handle.resume).not.toHaveBeenCalled()
    // While the read is out the key says so and cannot be pressed.
    const reading = panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'failed', id: 'close', why: NO_ANSWER, unsure: true }, { type: 'checking', id: 'close' }]))
    await remount(reading.el)
    expect(words(one(tid('thread-organize-continue')))).toBe('Reading…')
    expect(off(one(tid('thread-organize-continue')))).toBe(true)
    // Nothing left for it: it ended unlisted, and the rest waits for his continue.
    const ended = panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'failed', id: 'close', why: NO_ANSWER, unsure: true }, { type: 'checked', id: 'close', left: null }]))
    await remount(ended.el)
    expect(stepRow('close').getAttribute('data-mark')).toBe('not-run')
    expect(stepWords('close')).toBe('nothing is left for it; what it changed is not listed here')
    expect(words(one(tid('thread-organize-continue')))).toBe('Run the other 2')
    await click(one(tid('thread-organize-continue')))
    expect(ended.handle.resume).toHaveBeenCalledTimes(1)
  })

  it('a Refresh answered with the count not finished: the step says so, never "nothing is left", and Refresh stays', async () => {
    const NO_ANSWER = 'No answer from the server, so Walnut cannot say whether this step ran. What it changed may not be listed here.'
    const { el } = panelOf(runOf([START, ...ran('compact'), began('close'), { type: 'failed', id: 'close', why: NO_ANSWER, unsure: true }, { type: 'checked', id: 'close', uncounted: true }]))
    await draw(el)
    expect(stepRow('close').getAttribute('data-mark')).toBe('failed')
    expect(stepWords('close')).toBe(STILL_UNCOUNTED_WORDS)
    expect(stepWords('close')).not.toContain('nothing is left')
    const key = one(tid('thread-organize-continue'))!
    expect(words(key)).toBe('Refresh')
    expect(key.getAttribute('data-act')).toBe('refresh')
  })

  it('with no agent to ask the step that sends is left out: its row says so and no continue promises a send', async () => {
    const preview = { ...MANY, stale: { agents: 0, cards: 0 } }
    const steps = runAllSteps(ACTIONS as never, preview)
    const run = runOf([{ type: 'start', run: 'organize-press-3', kind: 'all', steps, request: preview.stale }, began('compact'), { type: 'stop' }, done('compact')])
    await draw(panelOf(run).el)
    expect(stepRow('stale').getAttribute('data-mark')).toBe('not-run')
    expect(stepWords('stale')).toBe(NO_AGENT_WORDS)
    expect(words(one('.org-organize-step-name', stepRow('stale')))).toBe('Refresh stale cards')
    expect(words(one(tid('thread-organize-continue')))).toBe('Run the other 2')
    expect(words(one(tid('thread-organize-continue-note')))).toBe('Skips the 1 step already done and sends no request.')
  })

  it('the merges opened with no run: a panel of the merges alone, with its own close', async () => {
    page.merges.mockResolvedValue(listOf([], [merged(0)]))
    const { handle, el } = panelOf(runOf([{ type: 'review' }]))
    await draw(el)
    const panel = one(tid('thread-organize-panel'))!
    expect(panel.getAttribute('data-kind')).toBe('review')
    expect(words(one(tid('thread-organize-head')))).toBe('Merges')
    expect(all(tid('thread-organize-step'))).toEqual([])
    expect(one(tid('thread-organize-result'))).toBeNull()
    expect(page.merges).toHaveBeenCalledTimes(1)
    expect(all(tid('thread-organize-pair')).map((li) => li.getAttribute('data-status'))).toEqual(['merged'])
    await click(one('[aria-label="Close the merges"]'))
    expect(handle.close).toHaveBeenCalledTimes(1)
  })
})

describe('the merges', () => {
  const MERGE_ONLY = runOf([{ type: 'start', run: 'organize-press-2', kind: 'one', steps: [STEPS[2]!] }, ...ran('merge')])
  const pairs = () => all(tid('thread-organize-pair'))
  const panel = (run: Run = MERGE_ONLY) => createElement(ThreadOrganizeRun, { node: NODE, handle: handleOf(run) } as never)
  /** The server's two lists, as its routes change them: an Apply moves a pair to the merges, a Split back takes it off. */
  const server = { proposals: [] as Array<ReturnType<typeof proposal>>, merged: [] as Array<ReturnType<typeof merged>> }
  beforeEach(() => {
    server.proposals = [proposal(0), proposal(1)]
    server.merged = []
    page.merges.mockImplementation(async () => listOf([...server.proposals], [...server.merged]))
    page.apply.mockImplementation(async (_node: string, from: string, into: string) => {
      const p = server.proposals.find((x) => x.from.id === from && x.into.id === into)
      if (!p) throw new ApiError(409, 'Not merged. That pair is not proposed.')
      server.proposals = server.proposals.filter((x) => x !== p)
      server.merged = [{ from, into, title: p.from.title, intoTitle: p.into.title, at: AT }, ...server.merged]
    })
    page.splitBack.mockImplementation(async (_node: string, from: string, into: string) => { server.merged = server.merged.filter((x) => !(x.from === from && x.into === into)) })
    page.skip.mockImplementation(async (_node: string, from: string) => { server.proposals = server.proposals.filter((x) => x.from.id !== from) })
  })

  it('a run of the merge step alone opens them: each pair with how sure and why, its own Apply and Skip, and "Apply all (2)"', async () => {
    await draw(panel())
    expect(page.merges).toHaveBeenCalledTimes(1)
    expect(page.merges).toHaveBeenCalledWith(NODE)
    const section = one(tid('thread-organize-merges'))!
    expect(section.getAttribute('aria-label')).toBe('Merges')
    expect(words(one('.org-organize-result-head strong', section))).toBe('2 merges to check')
    expect(words(one('.org-organize-merges-note', section))).toContain('Nothing merges until you apply')
    expect(pairs().map((li) => [li.getAttribute('data-from'), li.getAttribute('data-into'), li.getAttribute('data-status'), li.getAttribute('data-sure')])).toEqual([
      ['th-heater-0a', 'th-heater-0b', 'proposed', 'true'],
      ['th-heater-1a', 'th-heater-1b', 'proposed', 'false'],
    ])
    expect(all(tid('thread-organize-pair-why')).map(words)).toEqual(['Sure: Both are about the greenhouse heater', 'Not sure: Both are about the greenhouse heater'])
    expect(all(tid('thread-organize-pair-keeps')).map(words)).toEqual(['You keep: The newer card', 'You keep: The newer card'])
    expect(all(tid('thread-organize-apply')).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Apply "Greenhouse heater 0" into "Heater trips at night 0"',
      'Apply "Greenhouse heater 1" into "Heater trips at night 1"',
    ])
    expect(all(tid('thread-organize-skip')).length).toBe(2)
    expect(words(one(tid('thread-organize-apply-all')))).toBe('Apply all (2)')
    // Nothing merged by being listed.
    expect(page.apply).not.toHaveBeenCalled()
  })

  it('his Apply merges that pair only: it is listed after the proposals as Merged, from the server\'s list, with Split back', async () => {
    await draw(panel())
    await click(all(tid('thread-organize-apply'))[0]!)
    expect(page.apply).toHaveBeenCalledTimes(1)
    expect(page.apply).toHaveBeenCalledWith(NODE, 'th-heater-0a', 'th-heater-0b')
    // The list was read again: the merge is the server's row, not a copy the page kept.
    expect(page.merges).toHaveBeenCalledTimes(2)
    expect(pairs().map((li) => [li.getAttribute('data-from'), li.getAttribute('data-status')])).toEqual([['th-heater-1a', 'proposed'], ['th-heater-0a', 'merged']])
    const [left, done1] = pairs() as [Element, Element]
    expect(words(one(tid('thread-organize-pair-merged'), done1))).toBe('Merged')
    expect(words(one('.org-organize-pair-titles', done1))).toBe('Greenhouse heater 0 into Heater trips at night 0')
    const split = one(tid('thread-organize-split-back'), done1)!
    expect(words(split)).toBe('Split back')
    expect(split.getAttribute('aria-label')).toBe('Split back "Greenhouse heater 0" into "Heater trips at night 0"')
    expect(one(tid('thread-organize-apply'), done1)).toBeNull()
    // One pair left: its own Apply is the whole offer.
    expect(one(tid('thread-organize-apply'), left)).not.toBeNull()
    expect(one(tid('thread-organize-apply-all'))).toBeNull()
    expect(words(one('.org-organize-result-head strong'))).toBe('1 merge to check')
    // The head and the step's row say what stands now: one of the two was applied.
    expect(words(one(`${tid('thread-organize-head')} strong`))).toContain('2 merges proposed · 1 applied')
    // Split back: two threads again, and the pair is off the merges.
    await click(split)
    expect(page.splitBack).toHaveBeenCalledWith(NODE, 'th-heater-0a', 'th-heater-0b')
    // Said as split back, never as only proposed again.
    expect(words(one(`${tid('thread-organize-head')} strong`))).toContain('2 merges proposed · 1 split back')
    expect(pairs().map((li) => li.getAttribute('data-status'))).toEqual(['proposed'])
  })

  it('merges applied before this page was opened are listed with Split back: nothing of them is kept in the page', async () => {
    server.proposals = []
    server.merged = [merged(0), merged(1)]
    await draw(panel(runOf([{ type: 'review' }])))
    expect(pairs().map((li) => [li.getAttribute('data-from'), li.getAttribute('data-into'), li.getAttribute('data-status')])).toEqual([
      ['th-compost-0a', 'th-compost-0b', 'merged'],
      ['th-compost-1a', 'th-compost-1b', 'merged'],
    ])
    expect(words(one('.org-organize-result-head strong'))).toBe('2 merges applied')
    expect(one('.org-organize-merges-note')).toBeNull()
    expect(one(tid('thread-organize-apply-all'))).toBeNull()
    await click(all(tid('thread-organize-split-back'))[1]!)
    expect(page.splitBack).toHaveBeenCalledWith(NODE, 'th-compost-1a', 'th-compost-1b')
    expect(pairs().map((li) => li.getAttribute('data-from'))).toEqual(['th-compost-0a'])
    // A panel opened again reads the server: no row of an earlier panel comes back.
    await act(async () => { root!.unmount() })
    root = createRoot(host)
    server.merged = []
    await draw(panel(runOf([{ type: 'review' }])))
    expect(pairs()).toEqual([])
    expect(words(one(tid('thread-organize-merges-none')))).toBe('No pair is proposed now, and no merge is left to split back.')
  })

  it('a pair the server refuses says its sentence and stays; "Apply all" leaves it out and counts without it', async () => {
    server.proposals = [proposal(0), proposal(1), proposal(2)]
    const REFUSED = 'Not merged. The thread "Heater trips at night 1" stays as it is: it waits on your decision.'
    const real = page.apply.getMockImplementation()!
    page.apply.mockImplementation(async (node: string, from: string, into: string) => {
      if (from === 'th-heater-1a') throw new ApiError(409, REFUSED, { code: 'organize_refused', rule: 'decision_merged', thread: 'th-heater-1b' })
      return real(node, from, into)
    })
    await draw(panel())
    expect(words(one(tid('thread-organize-apply-all')))).toBe('Apply all (3)')
    await click(one(tid('thread-organize-apply'), pairs()[1]!))
    expect(page.apply).toHaveBeenLastCalledWith(NODE, 'th-heater-1a', 'th-heater-1b')
    const refused = one(tid('thread-organize-pair-refused'), pairs()[1]!)!
    expect(one('[role="alert"]', refused)).not.toBeNull()
    expect(words(refused)).toBe(REFUSED)
    // It stays, proposed, with its keys; the others say nothing.
    expect(pairs().map((li) => li.getAttribute('data-status'))).toEqual(['proposed', 'proposed', 'proposed'])
    expect(off(one(tid('thread-organize-apply'), pairs()[1]!))).toBe(false)
    expect(one(tid('thread-organize-pair-refused'), pairs()[0]!)).toBeNull()
    // Apply all counts and applies the two that were not just refused.
    expect(words(one(tid('thread-organize-apply-all')))).toBe('Apply all (2)')
    page.apply.mockClear()
    await click(one(tid('thread-organize-apply-all')))
    await settle()
    expect(page.apply.mock.calls.map((c) => c[1])).toEqual(['th-heater-0a', 'th-heater-2a'])
    expect(pairs().map((li) => [li.getAttribute('data-from'), li.getAttribute('data-status')])).toEqual([['th-heater-1a', 'proposed'], ['th-heater-2a', 'merged'], ['th-heater-0a', 'merged']])
    // The refused one keeps its sentence through the reads, and only its own Apply tries it again.
    expect(words(one(tid('thread-organize-pair-refused'), pairs()[0]!))).toBe(REFUSED)
    expect(one(tid('thread-organize-apply-all'))).toBeNull()
  })

  it('a list that could not be read says so with a Retry, and nothing listed says that', async () => {
    server.proposals = []
    page.merges.mockRejectedValueOnce(new ApiError(500, 'The proposals are being written.'))
    await draw(panel())
    const failed = one(tid('thread-organize-merges-failed'))!
    expect(words(one('span', failed))).toBe('The proposals are being written.')
    expect(one(tid('thread-organize-merges-none'))).toBeNull()
    await click(one('button', failed))
    expect(page.merges).toHaveBeenCalledTimes(2)
    expect(one(tid('thread-organize-merges-failed'))).toBeNull()
    expect(words(one(tid('thread-organize-merges-none')))).toBe('No pair is proposed now, and no merge is left to split back.')
    expect(one(tid('thread-organize-apply-all'))).toBeNull()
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
    expect(words(one('h4', never))).toBe('What the server never lets this action do')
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
  const state = () => ({ threads: [] })
  const organize = (node: string | undefined) => createElement(ThreadOrganize, { node, state: state(), bar: plainBar } as never)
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

  it('a row that can be undone runs at once: one call with a run id, and its panel stays', async () => {
    page.flags.threads_organize = true
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="close"]`))
    expect(page.confirm).not.toHaveBeenCalled()
    expect(one(tid('thread-organize-menu'))).toBeNull()
    expect(page.runAction).toHaveBeenCalledTimes(1)
    const [node, id, run] = page.runAction.mock.calls[0]!
    expect([node, id]).toEqual([NODE, 'close'])
    expect(run).toMatch(/^organize-[A-Za-z0-9]+$/)
    const panel = one(tid('thread-organize-panel'))!
    expect(panel.getAttribute('data-phase')).toBe('done')
    expect(panel.getAttribute('data-run')).toBe(run)
    expect(words(one(tid('thread-organize-head')))).toBe('Closed 12 threads.')
    expect(all(tid('thread-organize-step')).map((li) => li.getAttribute('data-action'))).toEqual(['close'])
    // He closes it; nothing closes it for him. The keys go back to the Organize key.
    focused = null
    await click(one('[aria-label="Close the Organize result"]'))
    expect(one(tid('thread-organize-panel'))).toBeNull()
    expect(focused).toBe(one(tid('thread-organize-key')))
  })

  it('the row that sends asks first: nothing goes on a no, one call on a yes', async () => {
    page.flags.threads_organize = true
    page.confirm.mockResolvedValueOnce(false)
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="stale"]`))
    expect(page.confirm).toHaveBeenCalledTimes(1)
    const asked = page.confirm.mock.calls[0]![0] as { title: string; message: { type: unknown; props: { request: { agents: number; cards: number }; replaces?: string | null } }; confirmLabel: string }
    // No count in the question: the message (StaleConfirm, whose words are its own test above) is given the request as read when the menu opened.
    expect(asked.title).toBe('Send the request to agents?')
    expect(asked.message.type).toBe(StaleConfirm)
    expect(asked.message.props.request).toEqual({ agents: 3, cards: 7 })
    expect(asked.message.props.replaces).toBeFalsy()
    expect(asked.confirmLabel).toBe('Send')
    expect(page.runAction).not.toHaveBeenCalled()
    expect(one(tid('thread-organize-panel'))).toBeNull()

    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="stale"]`))
    expect(page.confirm).toHaveBeenCalledTimes(2)
    expect(page.runAction).toHaveBeenCalledTimes(1)
    expect(page.runAction.mock.calls[0]!.slice(0, 2)).toEqual([NODE, 'stale'])
    expect(words(one(tid('thread-organize-head')))).toBe('Request sent to 3 agents about 6 cards · cannot be taken back.')
  })

  it('"Run all four…" asks first, then makes one call per step, in order, with ONE run id', async () => {
    page.flags.threads_organize = true
    page.confirm.mockResolvedValueOnce(false)
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    expect(page.confirm).toHaveBeenCalledTimes(1)
    expect((page.confirm.mock.calls[0]![0] as { title: string; confirmLabel: string })).toMatchObject({ title: 'Run all four?', confirmLabel: 'Run', cancelLabel: 'Cancel' })
    // A no: nothing ran.
    expect(page.runAction).not.toHaveBeenCalled()
    expect(one(tid('thread-organize-panel'))).toBeNull()

    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    await settle()
    expect(page.runAction.mock.calls.map((c) => [c[0], c[1]])).toEqual(IDS.map((id) => [NODE, id]))
    const ids = new Set(page.runAction.mock.calls.map((c) => c[2]))
    expect(ids.size).toBe(1)
    expect([...ids][0]).toMatch(/^organize-[A-Za-z0-9]+$/)
    const panel = one(tid('thread-organize-panel'))!
    expect(panel.getAttribute('data-phase')).toBe('done')
    expect(panel.getAttribute('data-run')).toBe([...ids][0])
    expect(all(tid('thread-organize-step')).map((li) => li.getAttribute('data-mark'))).toEqual(['done', 'done', 'done', 'done'])
    // The key is the key again, and the proposals wait for his Review.
    expect(words(one(tid('thread-organize-key')))).toBe('Organize')
    expect(one(tid('thread-organize-merges'))).toBeNull()
  })

  it('a Stop while a call is out waits for it, sends nothing after, and the continue reuses the run id', async () => {
    page.flags.threads_organize = true
    const close = deferred<unknown>()
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => (id === 'close' ? close.promise : FULL[id]))
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    // The second call is out.
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close'])
    const k = one(tid('thread-organize-key'))!
    expect(words(k)).toBe('Organizing')
    expect(k.getAttribute('aria-busy')).toBe('true')
    await click(one(tid('thread-organize-stop')))
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('stopping')
    expect(off(one(tid('thread-organize-stop')))).toBe(true)
    await act(async () => { close.resolve(FULL.close) })
    await settle()
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('stopped')
    // Nothing was called after the stop: no merge read, no request.
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close'])
    const go = one(tid('thread-organize-continue'))!
    expect(words(go)).toBe('Run the other 2')
    await click(go)
    await settle()
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close', 'merge', 'stale'])
    expect(new Set(page.runAction.mock.calls.map((c) => c[2])).size).toBe(1)
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('done')
  })

  it('with no agent to ask, "Run all four…" makes no call for the step that sends', async () => {
    page.flags.threads_organize = true
    page.preview.mockResolvedValue({ ...MANY, stale: { agents: 0, cards: 0, unreached: 2 } })
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    await settle()
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close', 'merge'])
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('done')
    expect(words(one(`${tid('thread-organize-step')}[data-action="stale"] ${tid('thread-organize-step-words')}`))).toBe(NO_AGENT_WORDS)
  })

  it('a call that got no answer: the step is not run again by "Refresh", which reads the preview; nothing left ends it unlisted', async () => {
    page.flags.threads_organize = true
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => {
      if (id === 'close') throw new Error('the wait ran out')
      return FULL[id]
    })
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    await settle()
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close'])
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('failed')
    const key = one(tid('thread-organize-continue'))!
    expect(words(key)).toBe('Refresh')
    // The step ran on the server after all: the preview has nothing left for it.
    const previews = page.preview.mock.calls.length
    page.preview.mockResolvedValue({ ...MANY, close: { threads: 0 } })
    await click(key)
    await settle()
    expect(page.preview.mock.calls.length).toBe(previews + 1)
    // No step was called again by the Refresh.
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close'])
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('stopped')
    expect(words(one(`${tid('thread-organize-step')}[data-action="close"] ${tid('thread-organize-step-words')}`))).toBe('nothing is left for it; what it changed is not listed here')
    // His continue runs the steps after it, never that one.
    await click(one(tid('thread-organize-continue')))
    await settle()
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close', 'merge', 'stale'])
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('done')
  })

  it('the send failed for one agent: "Retry" sends the same run id again, and the answer is the whole', async () => {
    page.flags.threads_organize = true
    const failedFor = [{ task: 'task-seeds', title: 'Seed trays', error: 'not taken' }]
    const part = { ...(FULL.stale as object), sent: (FULL.stale as { sent: unknown[] }).sent.slice(0, 2), failed: failedFor }
    let sends = 0
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => (id === 'stale' ? (++sends === 1 ? part : FULL.stale) : FULL[id]))
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="stale"]`))
    await settle()
    expect(words(one(tid('thread-organize-step-words')))).toBe('Request sent to 2 agents about 4 cards · cannot be taken back')
    expect(words(one(`${tid('thread-organize-undelivered')} span`))).toBe('Not delivered to: Seed trays')
    await click(one(tid('thread-organize-resend')))
    await settle()
    const calls = page.runAction.mock.calls.filter((c) => c[1] === 'stale')
    expect(calls.length).toBe(2)
    // The same press: the server tries only the agents it failed for.
    expect(calls[1]![2]).toBe(calls[0]![2])
    expect(words(one(tid('thread-organize-step-words')))).toBe('Request sent to 3 agents about 6 cards · cannot be taken back')
    expect(one(tid('thread-organize-undelivered'))).toBeNull()
  })

  it('"Merges" in the menu opens the node\'s merges with no run, and no action is called', async () => {
    page.flags.threads_organize = true
    page.merges.mockResolvedValue(listOf([], [merged(0)]))
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-merges-row')))
    expect(one(tid('thread-organize-menu'))).toBeNull()
    expect(page.runAction).not.toHaveBeenCalled()
    const panel = one(tid('thread-organize-panel'))!
    expect(panel.getAttribute('data-kind')).toBe('review')
    expect(words(one(tid('thread-organize-pair-merged')))).toBe('Merged')
    expect(words(one(tid('thread-organize-split-back')))).toBe('Split back')
  })

  it('Reopen and Undo all leave a thread he closed himself since: nothing is written for it', async () => {
    page.flags.threads_organize = true
    const CLOSED_AT = at('09:01')
    const byOrganize = (i: number) => ({ id: `th-seeds-${i}`, closed: { how: 'acked', by: 'agent', settled: 'organize', at: CLOSED_AT } })
    const withThreads = (threads: unknown[]) => createElement(ThreadOrganize, { node: NODE, state: { threads }, bar: plainBar } as never)
    // The run closes twelve threads; the list catches up and shows each closed by Organize.
    await draw(withThreads([]))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="close"]`))
    await draw(withThreads(Array.from({ length: 12 }, (_, i) => byOrganize(i))))
    await click(one(tid('thread-organize-each')))
    expect(all(`li${tid('thread-organize-close')} ${tid('thread-organize-close-key')}`).length).toBe(3)
    // He reopened Seed tray 0 on its card and then closed it himself; the result is still open.
    await draw(withThreads([{ id: 'th-seeds-0', closed: { how: 'acked', by: 'human', at: at('10:00') } }, ...Array.from({ length: 11 }, (_, i) => byOrganize(i + 1))]))
    const row = one(`li${tid('thread-organize-close')}[data-thread-id="th-seeds-0"]`)!
    expect(words(one(tid('thread-organize-close-since'), row))).toBe('You closed it since')
    expect(one('button', row)).toBeNull()
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 11 closes.')
    await click(one(tid('thread-organize-undo-all')))
    await settle()
    // Eleven reopens through the server's own check, each naming the close's time; none for his close.
    expect(page.reopen).toHaveBeenCalledTimes(11)
    expect(page.reopen.mock.calls.map((c) => c[1])).not.toContain('th-seeds-0')
    expect(page.reopen.mock.calls.every((c) => c[0] === NODE && c[2] === CLOSED_AT)).toBe(true)
  })

  it('a thread closed elsewhere a moment ago (this list has not heard): the server refuses the Reopen, the row says its sentence and has no key', async () => {
    page.flags.threads_organize = true
    const CLOSED_AT = at('09:01')
    const SENTENCE = 'Not reopened: you closed this thread yourself after Organize closed it.'
    // The close step names each close's time, as the server does now.
    const closedRows = Array.from({ length: 3 }, (_, i) => ({ ...closeItem(i), at: CLOSED_AT }))
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => (id === 'close' ? { closed: closedRows, kept: [] } : FULL[id]))
    page.reopen.mockImplementation(async (_node: string, thread: string) => {
      if (thread === 'th-seeds-0') throw new ApiError(409, SENTENCE, { error: { code: 'not_organize_close', message: SENTENCE }, thread: 'th-seeds-0', now: 'him' })
    })
    // This page's list is stale: it still shows all three closed by Organize.
    const stale = Array.from({ length: 3 }, (_, i) => ({ id: `th-seeds-${i}`, closed: { how: 'acked', by: 'agent', settled: 'organize', at: CLOSED_AT } }))
    await draw(createElement(ThreadOrganize, { node: NODE, state: { threads: stale }, bar: plainBar } as never))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="close"]`))
    await click(one(tid('thread-organize-each')))
    const row = () => one(`li${tid('thread-organize-close')}[data-thread-id="th-seeds-0"]`)!
    // The list says Organize's: the row offers Reopen, and the press goes to the server with the close's time.
    await click(one(tid('thread-organize-close-key'), row()))
    expect(page.reopen).toHaveBeenCalledTimes(1)
    expect(page.reopen).toHaveBeenCalledWith(NODE, 'th-seeds-0', CLOSED_AT)
    expect(row().getAttribute('data-undo')).toBe('refused')
    expect(words(one(tid('thread-organize-close-refused'), row()))).toBe(SENTENCE)
    expect(one('button', row())).toBeNull()
    // Undo all leaves it: two reopens, none for the refused one, and it is never asked again.
    expect(words(one(tid('thread-organize-undo-note')))).toBe('Undoes 2 closes.')
    await click(one(tid('thread-organize-undo-all')))
    await settle()
    expect(page.reopen.mock.calls.map((c) => c[1])).toEqual(['th-seeds-0', 'th-seeds-1', 'th-seeds-2'])
    expect(all(tid('thread-organize-close-done')).map(words)).toEqual(['Reopened', 'Reopened'])
    expect(words(one(tid('thread-organize-close-refused'), row()))).toBe(SENTENCE)
  })

  it('an Undo of a compact names the record the run wrote; combined again since, the row says so and has no key', async () => {
    page.flags.threads_organize = true
    page.flags.threads_compact = true
    const compacted = [0, 1].map((i) => ({ thread: `th-compost-${i}`, title: `Compost bin ${i}`, parts: 3, model: true, at: at(`09:0${i}`) }))
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => (id === 'compact' ? { compacted, skipped: [] } : FULL[id]))
    page.undoCompact.mockImplementation(async (_node: string, thread: string) => {
      if (thread === 'th-compost-1') throw new ApiError(409, 'The compact changed since.', { error: { code: 'stale', message: 'The compact changed since.' } })
      return { undone: true }
    })
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="compact"]`))
    await click(one(tid('thread-organize-each')))
    await click(one(tid('thread-organize-undo-all')))
    await settle()
    expect(page.undoCompact.mock.calls).toEqual([[NODE, 'th-compost-0', at('09:00')], [NODE, 'th-compost-1', at('09:01')]])
    const [c0, c1] = all(tid('thread-organize-compact')) as [Element, Element]
    expect(words(one(tid('thread-organize-compact-done'), c0))).toBe('Undone')
    expect(c1.getAttribute('data-undo')).toBe('refused')
    expect(words(one(tid('thread-organize-compact-refused'), c1))).toBe('Combined again since: not undone')
    expect(one('button', c1)).toBeNull()
    expect(off(one(tid('thread-organize-undo-all')))).toBe(true)
  })

  it('Undo all, then the panel closed while the first write goes: every write of that press still goes, each naming its record', async () => {
    page.flags.threads_organize = true
    page.flags.threads_compact = true
    const compacted = [0, 1].map((i) => ({ thread: `th-compost-${i}`, title: `Compost bin ${i}`, parts: 3, model: true, at: at(`09:0${i}`) }))
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => (id === 'compact' ? { compacted, skipped: [] } : FULL[id]))
    // The first Undo answers only when the test lets it.
    let answer: () => void = () => {}
    const first = new Promise<void>((resolve) => { answer = resolve })
    page.undoCompact.mockImplementation(async (_node: string, thread: string) => {
      if (thread === 'th-compost-0') await first
      return { undone: true }
    })
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="compact"]`))
    await click(one(tid('thread-organize-undo-all')))
    expect(page.undoCompact.mock.calls).toEqual([[NODE, 'th-compost-0', at('09:00')]])
    // He closes the panel while that write goes: the rows are gone.
    await click(one(tid('thread-organize-panel-close')))
    expect(one(tid('thread-organize-panel'))).toBeNull()
    answer()
    await settle()
    // The second compact of his press is taken back too, by the record that run wrote.
    expect(page.undoCompact.mock.calls).toEqual([[NODE, 'th-compost-0', at('09:00')], [NODE, 'th-compost-1', at('09:01')]])
    expect(one(tid('thread-organize-panel'))).toBeNull()
  })

  it('a new run over a result with changes still to undo asks ONCE; a no keeps the result, a yes replaces it', async () => {
    page.flags.threads_organize = true
    page.flags.threads_compact = true
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="close"]`))
    expect(page.confirm).not.toHaveBeenCalled()
    const first = one(tid('thread-organize-panel'))!.getAttribute('data-run')
    // Twelve closes could still be undone: another row asks first.
    page.confirm.mockResolvedValueOnce(false)
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="compact"]`))
    expect(page.confirm).toHaveBeenCalledTimes(1)
    expect(page.confirm.mock.calls[0]![0]).toMatchObject({ title: 'Start a new run?', message: 'The undo rows of the last one go: 12 closes could still be undone here. What it changed stays as it is.', confirmLabel: 'Start', cancelLabel: 'Cancel' })
    expect(page.runAction).toHaveBeenCalledTimes(1)
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-run')).toBe(first)
    // "Run all four…" says it in its own confirm: one question, not two.
    page.confirm.mockResolvedValueOnce(false)
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    expect(page.confirm).toHaveBeenCalledTimes(2)
    const all4 = page.confirm.mock.calls[1]![0] as { title: string; message: { props: { replaces?: string } } }
    expect(all4.title).toBe('Run all four?')
    expect(all4.message.props.replaces).toMatch(/^The undo rows of the last one go: 12 closes/)
    // The one that sends asks once too, with the same sentence after its own.
    page.confirm.mockResolvedValueOnce(false)
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="stale"]`))
    expect(page.confirm).toHaveBeenCalledTimes(3)
    const send = page.confirm.mock.calls[2]![0] as { title: string; message: { type: unknown; props: { replaces?: string } } }
    expect(send.title).toBe('Send the request to agents?')
    expect(send.message.type).toBe(StaleConfirm)
    expect(send.message.props.replaces).toMatch(/^The undo rows of the last one go: 12 closes/)
    expect(page.runAction).toHaveBeenCalledTimes(1)
    // A yes: the new run takes the place of the old result.
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="compact"]`))
    expect(page.confirm).toHaveBeenCalledTimes(4)
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['close', 'compact'])
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-run')).not.toBe(first)
    expect(words(one(tid('thread-organize-head')))).toBe('Combined 9 replies into 3.')
  })

  it('a result with nothing left to undo is replaced with no question', async () => {
    page.flags.threads_organize = true
    await draw(organize(NODE))
    // A merge read changes nothing that can be undone.
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="merge"]`))
    await click(one(tid('thread-organize-key')))
    await click(one(`${tid('thread-organize-run')}[data-action="close"]`))
    expect(page.confirm).not.toHaveBeenCalled()
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['merge', 'close'])
  })

  it('a preview the server cut short: "Run all four…" keeps all four steps, and the one that sends is called', async () => {
    page.flags.threads_organize = true
    page.preview.mockResolvedValue(CUT)
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    await settle()
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close', 'merge', 'stale'])
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('done')
  })

  it('a Refresh answered by a cut preview never ends the step as "nothing is left"', async () => {
    page.flags.threads_organize = true
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => {
      if (id === 'close') throw new Error('the wait ran out')
      return FULL[id]
    })
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    await settle()
    // The preview is cut: its 0 for the close step says nothing about what is left.
    page.preview.mockResolvedValue({ ...MANY, close: { threads: 0 }, partial: true })
    await click(one(tid('thread-organize-continue')))
    await settle()
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('failed')
    expect(words(one(`${tid('thread-organize-step')}[data-action="close"] ${tid('thread-organize-step-words')}`))).toBe(STILL_UNCOUNTED_WORDS)
    expect(words(one(tid('thread-organize-continue')))).toBe('Refresh')
    // Counted whole the next time, with nothing left: it ends as before.
    page.preview.mockResolvedValue({ ...MANY, close: { threads: 0 } })
    await click(one(tid('thread-organize-continue')))
    await settle()
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('stopped')
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close'])
  })

  it('a step the server refuses by rule is said in its sentence and the run goes on; any other failure ends it with Retry', async () => {
    page.flags.threads_organize = true
    const WHY = 'Not closed: a thread here holds words you have not seen.'
    page.runAction.mockImplementation(async (_node: string, id: ActionId) => {
      if (id === 'close') throw new ApiError(409, WHY, { code: 'organize_refused', rule: 'unseen' })
      if (id === 'merge') throw new ApiError(500, 'The merge read broke.')
      return FULL[id]
    })
    await draw(organize(NODE))
    await click(one(tid('thread-organize-key')))
    await click(one(tid('thread-organize-run-all')))
    await settle()
    expect(page.runAction.mock.calls.map((c) => c[1])).toEqual(['compact', 'close', 'merge'])
    expect(one(tid('thread-organize-panel'))!.getAttribute('data-phase')).toBe('failed')
    expect(all(tid('thread-organize-step')).map((li) => li.getAttribute('data-mark'))).toEqual(['done', 'refused', 'failed', 'not-run'])
    expect(all(tid('thread-organize-step-words')).map(words)).toEqual(['Combined 9 replies into 3', WHY, 'The merge read broke.', 'not sent'])
    expect(words(one(tid('thread-organize-continue')))).toBe('Retry')
  })
})

describe('the list\'s one bar, drawn by the list with what Organize hands it', () => {
  /** A bar of the list's own (as the sweep's is), with a place for what stands at its right. */
  const ownBar = (right: unknown) => createElement('div', { 'data-thread-list-bar': '', 'data-testid': 'own-bar' }, createElement('span', null, '3 to acknowledge'), right ? createElement('span', { 'data-testid': 'own-bar-right' }, right as never) : null)
  const organize = (node: string | undefined) => createElement(ThreadOrganize, { node, state: { threads: [] }, bar: ownBar } as never)

  it('the switch off, or no node: the list\'s bar alone, with nothing at its right', async () => {
    await draw(organize(NODE))
    expect(all('[data-thread-list-bar]')).toHaveLength(1)
    expect(words(one(tid('own-bar')))).toBe('3 to acknowledge')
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
    node, state: { threads: [] }, bar: (key: unknown) => createElement(ThreadListBar, {} as never, null as never, key as never),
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
    const menu = (over: Record<string, unknown> = {}) => createElement(ThreadOrganizeMenu, { node: NODE, keyRef: { current: key }, busy: false, onRun: vi.fn(), onRunAll: vi.fn(), onPrompt: vi.fn(), onClose: vi.fn(), ...over } as never)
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
