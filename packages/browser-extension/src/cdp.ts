/**
 * Real input through the browser's debugger (Chrome DevTools Protocol): attach, send the commands,
 * let go. Chrome shows its "started debugging" bar only while attached. These are the command
 * sequences alone, so a test can drive them with a fake debugger
 * (tests/core/browser-control/cdp.test.ts); agent-trusted.ts wires them in.
 */
import type { DebuggerApi } from './agent-api'
import { keyPlace, shiftedOf } from './key-layout'

export type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>

export class CdpError extends Error {
  constructor(message: string, readonly code: string) { super(message) }
}

/**
 * One debugger session per tab, shared by everything that needs it (the browser refuses a second
 * attach): a recording (agent-net.ts, `record`), a dialog waiting for its answer (agent-dialog.ts,
 * `dialog`), the live pictures of a watched tab (agent-live.ts, `picture` and `shot`), each
 * real-input step while it runs (`step:<n>`), and the short hold an agent's steps leave behind
 * (`linger`, below). Each holder names itself; the session is detached only when the last one lets
 * go, so a picture never cuts a click short and a click never ends a recording.
 */
const held = new Map<number, { send: Send; by: Set<string> }>()
/** Attaches under way: a second user waits for it instead of attaching again. */
const attaching = new Map<number, Promise<void>>()
const watchedApis = new WeakSet<object>()
/** The timer of each tab's lingering hold (LINGER_MS). */
const lingering = new Map<number, ReturnType<typeof setTimeout>>()

/**
 * After the person cancelled Chrome's debugging bar (it is browser-wide: one Cancel detaches every
 * tab), nothing Walnut does by itself attaches the debugger for this long, on any tab (live
 * pictures, an agent's screenshot through it, real input an agent did not ask for by name): the
 * bar would come straight back. agent-live.ts keeps it in storage.session, so a restart of the
 * background keeps it too.
 */
export const CANCEL_COOL_MS = 10 * 60_000
let cancelledAt = 0
let onCancel: ((at: number) => void) | undefined

/** The person cancelled the debugging bar within CANCEL_COOL_MS. (`tabId`: kept for the callers' words.) */
export const barCancelled = (_tabId?: number, now = Date.now()): boolean => now - cancelledAt < CANCEL_COOL_MS
/** The browser let go of a tab's session: the person's Cancel on the bar is remembered. */
export function noteDetached(tabId: number, reason?: string): void {
  dropDebugger(tabId)
  if (reason === 'canceled_by_user') { cancelledAt = Date.now(); onCancel?.(cancelledAt) }
}
/** Who keeps the Cancel across a restart (agent-live.ts), and the time it kept. */
export function keepCancel(save: (at: number) => void, at?: unknown): void {
  onCancel = save
  const stored = typeof at === 'number' && Number.isFinite(at) && at <= Date.now() ? at : 0
  if (stored > cancelledAt) cancelledAt = stored
  // A Cancel that came before the stored one was read: kept now.
  else if (cancelledAt > stored) save(cancelledAt)
}

/** `by` holds the tab's session `send` (joined when one is held already). */
export function holdDebugger(tabId: number, send: Send, by = 'record'): void {
  const e = held.get(tabId)
  if (e) e.by.add(by)
  else held.set(tabId, { send, by: new Set([by]) })
}
/**
 * `by` lets go; with no `by`, the session is gone for everyone (the browser detached it, the tab
 * closed). True when nobody holds it now (the caller then detaches).
 */
export function dropDebugger(tabId: number, by?: string): boolean {
  const e = held.get(tabId)
  if (!e) return false
  if (by !== undefined) e.by.delete(by)
  if (by !== undefined && e.by.size) return false
  held.delete(tabId)
  clearTimeout(lingering.get(tabId))
  lingering.delete(tabId)
  lingerEnds.delete(tabId)
  emulated.delete(tabId)
  return true
}
export const debuggerHeld = (tabId: number): boolean => held.has(tabId)
/** The session a tab's debugger is held with (a recording, a dialog, live pictures), if any. */
export const heldSend = (tabId: number): Send | undefined => held.get(tabId)?.send
/** Who holds the tab's session now (tests, and whether a recording holds it). */
export const holdersOf = (tabId: number): string[] => [...(held.get(tabId)?.by ?? [])]

/**
 * How long a tab's session stays attached after an agent's last step there (a click, a key, a
 * screenshot through the debugger), so Chrome's "started debugging" bar does not come and go on
 * every step while the agent works (2026-11-09, the user: the bar flashed on each click). Each new
 * step starts it again; the agent letting the tab go, the person taking it over, or their Cancel on
 * the bar ends it at once.
 */
export const LINGER_MS = 30_000
let lingerMs = LINGER_MS

/** When each tab's lingering hold ends (a longer one, agent-awake.ts, is never cut short by a step's). */
const lingerEnds = new Map<number, number>()
/** Tabs whose session has focus emulation on (agent-awake.ts): it is the session's, and ends with its lingering hold. */
const emulated = new Set<number>()

/**
 * Turn focus emulation on in the tab's held session: the page counts as on screen and in focus
 * (agent-awake.ts). True when the browser took it.
 */
export async function emulateFocus(tabId: number): Promise<boolean> {
  const e = held.get(tabId)
  if (!e) return false
  const ok = await e.send('Emulation.setFocusEmulationEnabled', { enabled: true }).then(() => true, () => false)
  if (ok && held.get(tabId) === e) emulated.add(tabId)
  return ok && emulated.has(tabId)
}
/** Whether the tab's session has focus emulation on now. */
export const focusEmulated = (tabId: number): boolean => emulated.has(tabId) && held.has(tabId)
/** The lingering hold ended while another holder keeps the session (a recording, live pictures): emulation goes off. */
async function endEmulation(tabId: number): Promise<void> {
  if (!emulated.delete(tabId)) return
  await held.get(tabId)?.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => undefined)
}

/**
 * The session stays a while after this step (joined as `linger`), unless the person cancelled the
 * bar: `ms` from now (LINGER_MS by default), or longer when the tab's hold already lasts longer.
 */
export function linger(dbg: DebuggerApi | undefined, tabId: number, ms = lingerMs): void {
  const e = held.get(tabId)
  if (!e || !dbg || lingerMs <= 0 || ms <= 0 || barCancelled(tabId)) return
  e.by.add('linger')
  const end = Math.max(Date.now() + ms, lingerEnds.get(tabId) ?? 0)
  lingerEnds.set(tabId, end)
  clearTimeout(lingering.get(tabId))
  lingering.set(tabId, setTimeout(() => { lingering.delete(tabId); lingerEnds.delete(tabId); void endEmulation(tabId).then(() => releaseDebugger(dbg, tabId, 'linger')) }, end - Date.now()))
}
/** How long the tab's lingering hold has left, in ms (0: none). */
export const lingerLeft = (tabId: number, now = Date.now()): number => lingering.has(tabId) ? Math.max(0, (lingerEnds.get(tabId) ?? 0) - now) : 0

/**
 * Whether a step's session lingers: `true`, or a check run once the step went through (the agent
 * code's: the tab is still an agent's own, not the person's, not taken over; agent-debugger.ts).
 */
export type LingerIf = boolean | (() => Promise<boolean>)
/** How many times each tab's lingering was ended, and every tab's at once: a step that began before an end never lingers after it. */
const endsOf = new Map<number, number>()
let allEnds = 0
export const endMark = (tabId: number) => `${allEnds}:${endsOf.get(tabId) ?? 0}`

/**
 * After a step that went through, while its own hold is still on: the session lingers when `when`
 * says so and nobody ended the tab's lingering since the step began (`mark`, from endMark). So a
 * Stop, a let-go or a take-over that comes while the step runs, or while its check is on its way,
 * leaves nothing attached behind it (review 2026-11-09).
 */
export async function lingerAfter(dbg: DebuggerApi, tabId: number, when: LingerIf | undefined, mark: string, ms?: number): Promise<void> {
  if (!when) return
  if (when !== true && !(await when().catch(() => false))) return
  if (endMark(tabId) !== mark) return
  linger(dbg, tabId, ms)
}

/** Every lingering hold goes now, and no step running lingers after it (the person turned real input off). */
export async function endAllLingers(dbg: DebuggerApi | undefined): Promise<void> {
  allEnds++
  for (const tabId of [...lingering.keys()]) await endLinger(dbg, tabId)
}

/** The agent's work in the tab is over (let go, taken over): the lingering hold goes now, and a step still running keeps none. */
export async function endLinger(dbg: DebuggerApi | undefined, tabId: number): Promise<void> {
  endsOf.set(tabId, (endsOf.get(tabId) ?? 0) + 1)
  if (!lingering.has(tabId)) return
  clearTimeout(lingering.get(tabId))
  lingering.delete(tabId)
  lingerEnds.delete(tabId)
  await endEmulation(tabId)
  await releaseDebugger(dbg, tabId, 'linger')
}

/** For tests: how long a session lingers after a step (0: detached at once, as before). */
export function _setLingerMsForTesting(ms: number = LINGER_MS): void { lingerMs = ms }

let steps = 0
/** A holder name for one step (each real-input step its own). */
export const stepHolder = (): string => `step:${++steps}`

const busyError = (err: unknown) => {
  const m = err instanceof Error ? err.message : String(err)
  return new CdpError(/already attached/i.test(m) ? 'Another debugger (DevTools?) is open on that tab: close it and try again.' : `The browser would not attach its debugger: ${m}`, 'debugger_busy')
}

/** How long an attach may take. */
export const ATTACH_MS = 10_000

/** `by` holds the tab's session: the one held already, else a new attach. */
export async function acquireDebugger(dbg: DebuggerApi, tabId: number, by: string): Promise<Send> {
  // The browser let go by itself (the tab closed, the person cancelled its bar): nobody holds it.
  if (!watchedApis.has(dbg) && dbg.onDetach) {
    watchedApis.add(dbg)
    dbg.onDetach.addListener((source, reason) => { if (typeof source?.tabId === 'number') noteDetached(source.tabId, reason) })
  }
  for (let p = attaching.get(tabId); p; p = attaching.get(tabId)) await p
  const e = held.get(tabId)
  if (e) { e.by.add(by); return e.send }
  const target = { tabId }
  // Set before anything is awaited: a second user arriving now waits for this attach.
  // An attach Chrome never answers fails at ATTACH_MS, so the tab's next user does not wait on it for
  // good; one that lands after is let go at once (nobody holds it).
  let timer: ReturnType<typeof setTimeout> | undefined
  let gaveUp = false
  const raw = dbg.attach(target, '1.3')
  raw.then(() => { if (gaveUp) void dbg.detach(target).catch(() => undefined) }, () => undefined)
  const attach = Promise.race([raw, new Promise<never>((_, reject) => { timer = setTimeout(() => { gaveUp = true; reject(new Error('the browser did not answer in time')) }, ATTACH_MS) })]).finally(() => clearTimeout(timer))
  attaching.set(tabId, attach.then(() => undefined, () => undefined))
  try {
    await attach
  } catch (err) {
    throw busyError(err)
  } finally {
    attaching.delete(tabId)
  }
  const send: Send = (method, params) => dbg.sendCommand(target, method, params ?? {})
  held.set(tabId, { send, by: new Set([by]) })
  return send
}

/** `by` lets go of the tab's session; the last holder detaches it. */
export async function releaseDebugger(dbg: DebuggerApi | undefined, tabId: number, by: string): Promise<void> {
  if (dropDebugger(tabId, by)) await dbg?.detach({ tabId }).catch(() => undefined)
}

/** For tests: no session held, none attaching, no Cancel remembered. */
export function _resetDebuggerForTesting(): void {
  held.clear()
  attaching.clear()
  for (const t of lingering.values()) clearTimeout(t)
  lingering.clear()
  lingerEnds.clear()
  emulated.clear()
  endsOf.clear()
  cancelledAt = 0
}

/**
 * Attach to the tab (or join the session held), do the work, let go (detached unless another
 * holder needs it). `linger`: an agent's step, whose session stays a while after (LINGER_MS) when
 * it went through (a step that failed or fell back keeps nothing attached for itself).
 */
export async function withDebugger<T>(dbg: DebuggerApi, tabId: number, work: (send: Send) => Promise<T>, o: { linger?: LingerIf } = {}): Promise<T> {
  const by = stepHolder()
  const mark = endMark(tabId)
  const send = await acquireDebugger(dbg, tabId, by)
  let done = false
  try {
    const r = await work(send)
    done = true
    return r
  } finally {
    if (done) await lingerAfter(dbg, tabId, o.linger, mark)
    await releaseDebugger(dbg, tabId, by)
  }
}

export async function cdpClick(send: Send, x: number, y: number): Promise<void> {
  const at = { x, y, button: 'left', clickCount: 1 }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, buttons: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, buttons: 0 })
}

export async function cdpHover(send: Send, x: number, y: number): Promise<void> {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
}

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Tab: { code: 'Tab', keyCode: 9 }, Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 }, Delete: { code: 'Delete', keyCode: 46 }, ' ': { code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 }, ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 }, Home: { code: 'Home', keyCode: 36 }, End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 }, PageDown: { code: 'PageDown', keyCode: 34 },
}
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Command: 4, Shift: 8 }

/** "Control+a" → the key and the modifier bits CDP takes. */
export function parseCombo(combo: string): { key: string; modifiers: number } {
  const parts = combo === '+' ? ['+'] : combo.split('+').filter(Boolean)
  let modifiers = 0
  for (const p of parts.slice(0, -1)) {
    const bit = MODIFIERS[p]
    if (!bit) throw new CdpError(`Unknown modifier ${p} (Alt, Control, Meta, Shift).`, 'bad_key')
    modifiers |= bit
  }
  const last = parts[parts.length - 1] ?? ''
  if (!last) throw new CdpError('Say which key.', 'no_key')
  return { key: last === 'Space' ? ' ' : last, modifiers }
}

/** The combo's modifiers when the debugger can press it (a key it knows), else null. */
export function comboModifiers(combo: string): number | null {
  try {
    const { key, modifiers } = parseCombo(combo)
    keyParams(key, modifiers)
    return modifiers
  } catch {
    return null
  }
}

function keyParams(key: string, modifiers: number): Record<string, unknown> {
  const known = KEYS[key]
  if (known) return { key, code: known.code, windowsVirtualKeyCode: known.keyCode, ...(known.text && !(modifiers & 7) ? { text: known.text } : {}), modifiers }
  if ([...key].length === 1) {
    // Shift types the key's shifted character (Shift+a is "A", Shift+1 is "!").
    if (modifiers & 8) key = shiftedOf(key) ?? key
    // The key's own code from the layout, never the character's code ("." is 46, Delete's): a
    // character with no key (an accented letter, an emoji) gets none, and Chrome types its text as it is.
    const place = keyPlace(key)
    // A shortcut (Control+a) sends no text; a plain character types itself.
    return { key, ...(place ? { code: place.code, windowsVirtualKeyCode: place.keyCode } : {}), ...(modifiers & 7 ? {} : { text: key }), modifiers }
  }
  if (/^F\d{1,2}$/.test(key)) return { key, code: key, windowsVirtualKeyCode: 111 + Number(key.slice(1)), modifiers }
  throw new CdpError(`Unknown key ${key}.`, 'bad_key')
}

export async function cdpPress(send: Send, combo: string): Promise<void> {
  const { key, modifiers } = parseCombo(combo)
  const p = keyParams(key, modifiers)
  const { text: _t, ...up } = p
  await send('Input.dispatchKeyEvent', { type: p.text ? 'keyDown' : 'rawKeyDown', ...p })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...up })
}

/** Each character as its own key press, as a person types (pages that watch keystrokes see them); `delayMs` between keys. */
export async function cdpType(send: Send, text: string, delayMs = 0): Promise<void> {
  let first = true
  // A line ends with one Enter, whether it was written \n, \r\n or \r.
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    if (!first && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
    first = false
    if (ch === '\n') { await cdpPress(send, 'Enter'); continue }
    const p = keyParams(ch, 0)
    const { text: _t, ...up } = p
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...p })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...up })
  }
}

/** The wheel at a point: what is under it scrolls (a list, a map, a box inside the page). */
export async function cdpWheel(send: Send, x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY })
}

export interface Point { x: number; y: number }

/** The points a drag passes through: `steps` moves from one end to the other, the last on the end itself. */
export function dragPath(from: Point, to: Point, steps: number): Point[] {
  const n = Math.max(2, Math.min(50, Math.round(steps)))
  const out: Point[] = []
  for (let i = 1; i <= n; i++) out.push({ x: from.x + ((to.x - from.x) * i) / n, y: from.y + ((to.y - from.y) * i) / n })
  return out
}

/**
 * A drag as a person makes it: press at `from`, move in steps, release at `to`. A page that uses the
 * browser's own drag and drop (draggable elements) starts a drag the debugger intercepts
 * (Input.setInterceptDrags): its data is then dropped on `to` with drag events, as Chrome's own
 * DevTools does; a page that follows the pointer (sortable lists, sliders) sees the moves.
 * `intercepted` answers the drag data once the browser reported one (Input.dragIntercepted).
 */
export interface DragState { pressed: boolean; at: Point; intercepting: boolean }

export async function cdpDrag(send: Send, from: Point, to: Point, opts: { steps?: number; stepMs?: number; intercepted?: () => Record<string, unknown> | undefined; state?: DragState } = {}): Promise<{ native: boolean }> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  // Where the drag is, for a step a dialog cuts short (agent-drag.ts lets the button go there).
  const st = opts.state ?? { pressed: false, at: from, intercepting: false }
  const intercept = !!opts.intercepted && await send('Input.setInterceptDrags', { enabled: true }).then(() => true, () => false)
  st.intercepting = intercept
  let native = false
  try {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
    st.pressed = true
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1, buttons: 1 })
    for (const p of dragPath(from, to, opts.steps ?? 12)) {
      st.at = p
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 })
      await wait(opts.stepMs ?? 16)
      const data = intercept ? opts.intercepted?.() : undefined
      if (data) {
        native = true
        for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data, modifiers: 0 })
        break
      }
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1, buttons: 0 })
    st.pressed = false
  } finally {
    if (intercept) await send('Input.setInterceptDrags', { enabled: false }).then(() => { st.intercepting = false }, () => undefined)
  }
  return { native }
}

/** Answer the page's alert, confirm or prompt. */
export async function cdpDialog(send: Send, accept: boolean, promptText?: string): Promise<void> {
  // No Page.enable first: the session that saw the dialog has Page on already, and while a dialog is
  // open Page.enable waits for the page, which waits for the dialog (measured in Chromium,
  // 2026-11-17: every answer timed out after 30 s; a session attached after the dialog opened
  // cannot answer it anyway).
  try {
    await send('Page.handleJavaScriptDialog', { accept, ...(promptText !== undefined ? { promptText } : {}) })
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err)
    throw new CdpError(/no dialog/i.test(m) ? 'No dialog is open on that page.' : `The browser could not answer the dialog: ${m}`, 'no_dialog')
  }
}

export const EVAL_MAX = 50_000

/** The page's own JavaScript, its result as JSON (cut at EVAL_MAX characters). */
export async function cdpEvaluate(send: Send, expression: string): Promise<{ value?: unknown; json?: string; cut?: boolean; type: string }> {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true, timeout: 10_000 }) as {
    result?: { type?: string; value?: unknown; description?: string; unserializableValue?: string }
    exceptionDetails?: { text?: string; exception?: { description?: string } }
  }
  if (r.exceptionDetails) throw new CdpError(`The script failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'an error'}`.slice(0, 2000), 'eval_error')
  const type = r.result?.type ?? 'undefined'
  const value = r.result?.unserializableValue ?? r.result?.value
  const json = JSON.stringify(value) ?? 'undefined'
  if (json.length > EVAL_MAX) return { json: json.slice(0, EVAL_MAX), cut: true, type }
  return { value, type }
}

/** Chrome hands the page a file from disk through the debugger only with this switch on (DOM.setFileInputFiles answers "Not allowed"). */
export const FILE_ACCESS_WORDS = 'Chrome lets Walnut put a file from this computer into a page only with file access on, and only the person can turn it on: '
  + 'in Chrome, open the Extensions page (chrome://extensions), click Details on Walnut, and turn on "Allow access to file URLs". Then call upload again.'

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p

/**
 * Files on the browser's own machine into the file input the page marked. Chrome reads them into a
 * field of Walnut's own first, made in an isolated world the page's script cannot reach or fake: it
 * takes no folder (a page could flip its own field to webkitdirectory between a check and the set,
 * and one path would read a whole tree, review 2026-11-16), and it must hold exactly one readable
 * file per path, by name. Only then do the files move to the page's field, with its input and
 * change events; a refusal leaves the page untouched. Answers each file with its size.
 */
export async function cdpSetFiles(send: Send, mark: string, paths: string[]): Promise<Array<{ name: string; bytes: number }>> {
  const doc = await send('DOM.getDocument', { depth: 0 }) as { root: { nodeId: number } }
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: `[data-walnut-upload="${mark}"]` }) as { nodeId: number }
  if (!q?.nodeId) throw new CdpError('The file field is gone: snapshot again.', 'stale_ref')
  const tree = await send('Page.getFrameTree') as { frameTree: { frame: { id: string } } }
  const world = await send('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'walnut-upload' }) as { executionContextId: number }
  const target = await send('DOM.resolveNode', { nodeId: q.nodeId, executionContextId: world.executionContextId }) as { object: { objectId: string } }
  const made = await send('Runtime.evaluate', {
    expression: '(() => { const i = document.createElement("input"); i.type = "file"; i.multiple = true; return i })()', contextId: world.executionContextId,
  }) as { result?: { objectId?: string } }
  const probe = made?.result?.objectId
  if (!probe) throw new CdpError('Could not make a field to read the files into.', 'browser_error')
  try {
    await send('DOM.setFileInputFiles', { objectId: probe, files: paths })
  } catch (err) {
    if (/not allowed/i.test(String((err as Error)?.message))) throw new CdpError(FILE_ACCESS_WORDS, 'file_access_off')
    throw err
  }
  // A folder given as a path reads as an entry that cannot be read. A path with no file reads as an
  // empty file that only a whole read finds missing (2026-11-16: a plain space for the narrow one in
  // a macOS screen recording's name gave the page a 0-byte file), so an empty entry is read whole.
  const r = await send('Runtime.callFunctionOn', {
    objectId: probe, awaitPromise: true, returnByValue: true,
    functionDeclaration: 'async function () { const out = []; for (const f of Array.from(this.files || [])) { let readable = true, missing = false; try { await (f.size ? f.slice(0, 1) : f).arrayBuffer() } catch (e) { readable = false; missing = !f.size && !!e && e.name === "NotFoundError" } out.push({ name: f.name, bytes: f.size, readable, missing }) } return out }',
  }) as { result?: { value?: unknown } }
  const v = r?.result?.value
  const read = Array.isArray(v) ? v.filter((f): f is { name: string; bytes: number; readable: boolean; missing?: boolean } => typeof f?.name === 'string' && typeof f?.bytes === 'number') : []
  if (read.length !== paths.length || read.map((f) => f.name).sort().join('\n') !== paths.map(baseName).sort().join('\n')) {
    throw new CdpError(`Chrome did not read exactly the files named (it read ${read.length}); nothing was put in the page. Name single files, never a folder.`, 'bad_request')
  }
  const missing = paths.filter((p, i) => read[i]?.missing && read[i].name === baseName(p))
  if (missing.length) throw new CdpError(`No file at ${missing.join(', ')} on this computer; nothing was put in the page. Copy the path exactly: a macOS screenshot or screen recording has a narrow no-break space (U+202F) before AM or PM, not a plain one.`, 'file_not_found')
  const unreadable = read.filter((f) => !f.readable).map((f) => f.name)
  if (unreadable.length) throw new CdpError(`${unreadable.join(', ')} cannot be read as a file (a folder, or no such file); nothing was put in the page.`, 'bad_request')
  const moved = await send('Runtime.callFunctionOn', {
    objectId: target.object.objectId, arguments: [{ objectId: probe }], returnByValue: true,
    functionDeclaration: 'function (probe) { this.files = probe.files; this.dispatchEvent(new Event("input", { bubbles: true })); this.dispatchEvent(new Event("change", { bubbles: true })); return this.files ? this.files.length : 0 }',
  }) as { result?: { value?: unknown } }
  if (moved?.result?.value !== paths.length) throw new CdpError('The page\'s field did not take the files.', 'browser_error')
  return read.map(({ name, bytes }) => ({ name, bytes }))
}
