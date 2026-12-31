/**
 * Real input for agents (packages/browser-extension/src/cdp.ts): the exact debugger commands
 * each action sends, with a fake chrome.debugger. The debugger is attached for the one action
 * and always detached after, also when a command fails; a tab DevTools holds says so.
 */
import { describe, expect, it } from 'vitest'
import {
  CdpError, EVAL_MAX, cdpClick, cdpDialog, cdpDrag, cdpEvaluate, cdpHover, cdpPress, cdpType, cdpSetFiles, cdpWheel, dragPath, parseCombo, withDebugger,
} from '../../../packages/browser-extension/src/cdp'
import { watchTimers } from '../../helpers/wall-clock-cures'

function fakeDebugger(answers: Record<string, unknown | ((p: Record<string, unknown>) => unknown)> = {}, opts: { attachFails?: string } = {}) {
  const log: Array<[string, Record<string, unknown>?]> = []
  const dbg = {
    attach: async (t: { tabId: number }, v: string) => { log.push(['attach', { tabId: t.tabId, v }]); if (opts.attachFails) throw new Error(opts.attachFails) },
    detach: async (t: { tabId: number }) => { log.push(['detach', { tabId: t.tabId }]) },
    sendCommand: async (_t: { tabId: number }, method: string, params?: Record<string, unknown>) => {
      log.push([method, params])
      const a = answers[method]
      if (a instanceof Error) throw a
      return typeof a === 'function' ? (a as (p: Record<string, unknown>) => unknown)(params ?? {}) : a ?? {}
    },
  }
  return { dbg, log, methods: () => log.map((l) => l[0]) }
}

describe('withDebugger', () => {
  it('attaches for the one action and detaches right after', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 7, (send) => cdpClick(send, 10, 20))
    expect(f.log[0]).toEqual(['attach', { tabId: 7, v: '1.3' }])
    expect(f.log[f.log.length - 1]).toEqual(['detach', { tabId: 7 }])
  })

  it('detaches when a command fails', async () => {
    const f = fakeDebugger({ 'Input.dispatchMouseEvent': new Error('boom') })
    await expect(withDebugger(f.dbg, 3, (send) => cdpClick(send, 1, 1))).rejects.toThrow('boom')
    expect(f.methods()).toEqual(['attach', 'Input.dispatchMouseEvent', 'detach'])
  })

  it('a tab another debugger holds is refused as debugger_busy, and nothing is sent', async () => {
    const f = fakeDebugger({}, { attachFails: 'Another debugger is already attached to the tab with id: 3.' })
    const err = await withDebugger(f.dbg, 3, (send) => cdpClick(send, 1, 1)).catch((e) => e)
    expect(err).toBeInstanceOf(CdpError)
    expect(err.code).toBe('debugger_busy')
    expect(f.methods()).toEqual(['attach'])
  })
})

describe('the command sequences', () => {
  it('click: move, press, release at the point', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, (send) => cdpClick(send, 100.5, 40))
    expect(f.log.slice(1, -1)).toEqual([
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 100.5, y: 40 }],
      ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 100.5, y: 40, button: 'left', clickCount: 1, buttons: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 100.5, y: 40, button: 'left', clickCount: 1, buttons: 0 }],
    ])
  })

  it('hover: one move', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, (send) => cdpHover(send, 5, 6))
    expect(f.log.slice(1, -1)).toEqual([['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 6 }]])
  })

  it('type: a key down and up per character, Enter for a new line, text beyond ASCII as it is', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, (send) => cdpType(send, 'a1\né'))
    expect(f.log.slice(1, -1)).toEqual([
      ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, text: 'a', modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyDown', key: '1', code: 'Digit1', windowsVirtualKeyCode: 49, text: '1', modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', key: '1', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'é', text: 'é', modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'é', modifiers: 0 }],
    ])
  })

  // 2026-12-17: "'" went as key code 39 (ArrowRight) and "." as 46 (Delete); Chrome ran them as
  // editing commands and a posted comment lost every apostrophe and full stop. Every printable
  // ASCII character must go as a character key of its own, with its text.
  it('type: every printable ASCII character goes as a character key with its text, never a named key\'s code', async () => {
    const all = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)).join('')
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, (send) => cdpType(send, all))
    const downs = f.log.filter(([m, p]) => m === 'Input.dispatchKeyEvent' && (p as any).type === 'keyDown').map(([, p]) => p as any)
    expect(downs.map((p) => p.text).join('')).toBe(all)
    for (const p of downs) {
      const vk = p.windowsVirtualKeyCode
      // Space, digits, letters and the US keyboard's OEM punctuation keys: nothing else types a character.
      const charKey = vk === 32 || (vk >= 48 && vk <= 57) || (vk >= 65 && vk <= 90) || (vk >= 186 && vk <= 192) || (vk >= 219 && vk <= 222)
      expect(charKey, `${JSON.stringify(p.key)} went as key code ${vk}`).toBe(true)
      expect(p.key).toBe(p.text)
      expect(p.modifiers).toBe(0)
    }
    const at = (ch: string) => downs.find((p) => p.key === ch)
    expect(at("'")).toMatchObject({ code: 'Quote', windowsVirtualKeyCode: 222 })
    expect(at('.')).toMatchObject({ code: 'Period', windowsVirtualKeyCode: 190 })
    expect(at('"')).toMatchObject({ code: 'Quote', windowsVirtualKeyCode: 222 })
    expect(at('%')).toMatchObject({ code: 'Digit5', windowsVirtualKeyCode: 53 })
  })

  it('press: a punctuation key is that key, never the named key sharing its char code ("." is not Delete)', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, async (send) => { await cdpPress(send, '.'); await cdpPress(send, 'Control+[') })
    expect(f.log[1]).toEqual(['Input.dispatchKeyEvent', { type: 'keyDown', key: '.', code: 'Period', windowsVirtualKeyCode: 190, text: '.', modifiers: 0 }])
    expect(f.log[3]).toEqual(['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '[', code: 'BracketLeft', windowsVirtualKeyCode: 219, modifiers: 2 }])
  })

  it('press: a shortcut sends no text and carries its modifiers; a named key has its code', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, async (send) => { await cdpPress(send, 'Control+a'); await cdpPress(send, 'Tab') })
    expect(f.log.slice(1, -1)).toEqual([
      ['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 }],
      ['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 0 }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 0 }],
    ])
    expect(parseCombo('Meta+Shift+K')).toEqual({ key: 'K', modifiers: 12 })
    // Shift with a letter types the capital.
    const g = fakeDebugger()
    await withDebugger(g.dbg, 1, (send) => cdpPress(send, 'Shift+a'))
    expect(g.log[1]).toEqual(['Input.dispatchKeyEvent', { type: 'keyDown', key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65, text: 'A', modifiers: 8 }])
    // Shift with a digit or punctuation key types its shifted character, as the key does.
    const h = fakeDebugger()
    await withDebugger(h.dbg, 1, async (send) => { await cdpPress(send, 'Shift+1'); await cdpPress(send, "Shift+'") })
    expect(h.log[1]).toEqual(['Input.dispatchKeyEvent', { type: 'keyDown', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, text: '!', modifiers: 8 }])
    expect(h.log[3]).toEqual(['Input.dispatchKeyEvent', { type: 'keyDown', key: '"', code: 'Quote', windowsVirtualKeyCode: 222, text: '"', modifiers: 8 }])
    expect(parseCombo('+')).toEqual({ key: '+', modifiers: 0 })
    expect(() => parseCombo('Hyper+a')).toThrow(/Unknown modifier/)
  })

  it('dialog: answers the open one with nothing before it (Page.enable waits on an open dialog); none open says no_dialog', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, (send) => cdpDialog(send, false, 'my answer'))
    expect(f.log.slice(1, -1)).toEqual([['Page.handleJavaScriptDialog', { accept: false, promptText: 'my answer' }]])
    const g = fakeDebugger({ 'Page.handleJavaScriptDialog': new Error('No dialog is showing') })
    const err = await withDebugger(g.dbg, 1, (send) => cdpDialog(send, true)).catch((e) => e)
    expect(err.code).toBe('no_dialog')
    expect(g.methods()[g.methods().length - 1]).toBe('detach')
  })

  it('evaluate: the value by value, a failure as eval_error, a long result cut at 50 KB', async () => {
    const f = fakeDebugger({ 'Runtime.evaluate': { result: { type: 'object', value: { title: 'Shop', n: 2 } } } })
    expect(await withDebugger(f.dbg, 1, (send) => cdpEvaluate(send, '({ title: document.title, n: 2 })'))).toEqual({ value: { title: 'Shop', n: 2 }, type: 'object' })
    expect(f.log[1]).toEqual(['Runtime.evaluate', { expression: '({ title: document.title, n: 2 })', returnByValue: true, awaitPromise: true, userGesture: true, timeout: 10_000 }])
    const g = fakeDebugger({ 'Runtime.evaluate': { exceptionDetails: { text: 'Uncaught', exception: { description: 'ReferenceError: nope is not defined' } } } })
    const err = await withDebugger(g.dbg, 1, (send) => cdpEvaluate(send, 'nope')).catch((e) => e)
    expect(err.code).toBe('eval_error')
    expect(err.message).toContain('ReferenceError')
    const h = fakeDebugger({ 'Runtime.evaluate': { result: { type: 'string', value: 'x'.repeat(EVAL_MAX + 10) } } })
    const big = await withDebugger(h.dbg, 1, (send) => cdpEvaluate(send, 'big'))
    expect(big.cut).toBe(true)
    expect(big.json).toHaveLength(EVAL_MAX)
  })

  const uploadBase = { 'DOM.getDocument': { root: { nodeId: 1 } }, 'DOM.querySelector': { nodeId: 42 }, 'Page.getFrameTree': { frameTree: { frame: { id: 'F1' } } },
    'Page.createIsolatedWorld': { executionContextId: 9 }, 'DOM.resolveNode': { object: { objectId: 'target-1' } }, 'Runtime.evaluate': { result: { objectId: 'probe-1' } } }
  /** The probe's read answers `read`; the move into the page's field answers how many it holds. */
  const calls = (read: unknown, held = 1) => (p: Record<string, unknown>) => ({ result: { value: p.objectId === 'probe-1' ? read : held } })

  it('upload: Chrome reads the files into a field of Walnut\'s own in an isolated world, then they move to the page\'s', async () => {
    const f = fakeDebugger({ ...uploadBase, 'Runtime.callFunctionOn': calls([{ name: 'a.pdf', bytes: 12, readable: true }]) })
    expect(await withDebugger(f.dbg, 1, (send) => cdpSetFiles(send, 'abc123', ['/home/me/a.pdf']))).toEqual([{ name: 'a.pdf', bytes: 12 }])
    expect(f.log.find((l) => l[0] === 'DOM.querySelector')?.[1]).toEqual({ nodeId: 1, selector: '[data-walnut-upload="abc123"]' })
    expect(f.log.find((l) => l[0] === 'DOM.resolveNode')?.[1]).toEqual({ nodeId: 42, executionContextId: 9 })
    expect(f.log.find((l) => l[0] === 'Runtime.evaluate')?.[1]).toMatchObject({ contextId: 9 })
    // The files go into the probe, never straight into the page's field.
    expect(f.log.filter((l) => l[0] === 'DOM.setFileInputFiles').map((l) => l[1])).toEqual([{ objectId: 'probe-1', files: ['/home/me/a.pdf'] }])
    const move = f.log.filter((l) => l[0] === 'Runtime.callFunctionOn').at(-1)![1]!
    expect(move).toMatchObject({ objectId: 'target-1', arguments: [{ objectId: 'probe-1' }] })
    const gone = fakeDebugger({ ...uploadBase, 'DOM.querySelector': { nodeId: 0 } })
    expect((await withDebugger(gone.dbg, 1, (send) => cdpSetFiles(send, 'abc123', ['/x'])).catch((e) => e)).code).toBe('stale_ref')
  })

  it('upload: a folder, a file that cannot be read, or anything but the named files leaves the page untouched', async () => {
    for (const read of [
      [{ name: 'a', bytes: 1, readable: true }, { name: 'b', bytes: 1, readable: true }],
      [{ name: 'other', bytes: 1, readable: true }],
      [{ name: 'me', bytes: 4096, readable: false }],
    ]) {
      const f = fakeDebugger({ ...uploadBase, 'Runtime.callFunctionOn': calls(read) })
      const err = await withDebugger(f.dbg, 1, (send) => cdpSetFiles(send, 'm', [read[0].name === 'other' ? '/Users/me/a' : read[0].name === 'me' ? '/Users/me' : '/Users/me/a'])).catch((e) => e)
      expect(err.code, JSON.stringify(read)).toBe('bad_request')
      expect(f.log.filter((l) => l[0] === 'Runtime.callFunctionOn').map((l) => l[1]!.objectId)).toEqual(['probe-1'])
    }
  })

  it('upload: a path with no file on the browser\'s machine is refused by name, and the page is untouched', async () => {
    // A plain space in place of the narrow one (U+202F) before PM names no file, and Chrome would give the page a 0-byte one.
    const f = fakeDebugger({ ...uploadBase, 'Runtime.callFunctionOn': calls([{ name: 'Oven timer 1.00 PM.mov', bytes: 0, readable: false, missing: true }]) })
    const err = await withDebugger(f.dbg, 1, (send) => cdpSetFiles(send, 'm', ['/Users/me/bakery/Oven timer 1.00 PM.mov'])).catch((e) => e)
    expect(err.code).toBe('file_not_found')
    expect(err.message).toContain('/Users/me/bakery/Oven timer 1.00 PM.mov')
    expect(err.message).toMatch(/U\+202F/)
    expect(f.log.filter((l) => l[0] === 'Runtime.callFunctionOn').map((l) => l[1]!.objectId)).toEqual(['probe-1'])
    // An empty file that is there still goes, its size said.
    const empty = fakeDebugger({ ...uploadBase, 'Runtime.callFunctionOn': calls([{ name: 'e.txt', bytes: 0, readable: true, missing: false }]) })
    expect(await withDebugger(empty.dbg, 1, (send) => cdpSetFiles(send, 'm', ['/Users/me/e.txt']))).toEqual([{ name: 'e.txt', bytes: 0 }])
  })

  it('upload: the read Chrome runs finds a missing file (an empty entry read whole) apart from an empty one and a folder', async () => {
    const f = fakeDebugger({ ...uploadBase, 'Runtime.callFunctionOn': calls([{ name: 'a', bytes: 1, readable: true }]) })
    await withDebugger(f.dbg, 1, (send) => cdpSetFiles(send, 'm', ['/Users/me/a']))
    const decl = String(f.log.find((l) => l[0] === 'Runtime.callFunctionOn')![1]!.functionDeclaration)
    const read = new Function(`return (${decl})`)() as (this: unknown) => Promise<unknown>
    const notFound = Object.assign(new Error('not found'), { name: 'NotFoundError' })
    // As Chrome's File for a path: size 0 when nothing is there, and only reading it all finds out.
    const file = (name: string, size: number, whole: 'ok' | 'missing' | 'unreadable') => ({
      name, size,
      slice: () => ({ arrayBuffer: async () => { if (whole === 'unreadable') throw new Error('NotReadableError'); return new ArrayBuffer(0) } }),
      arrayBuffer: async () => { if (whole === 'missing') throw notFound; if (whole === 'unreadable') throw new Error('NotReadableError'); return new ArrayBuffer(size) },
    })
    const out = await read.call({ files: [file('gone.mov', 0, 'missing'), file('empty.txt', 0, 'ok'), file('dir', 96, 'unreadable'), file('a.mov', 600000000, 'ok')] })
    expect(out).toEqual([
      { name: 'gone.mov', bytes: 0, readable: false, missing: true },
      { name: 'empty.txt', bytes: 0, readable: true, missing: false },
      { name: 'dir', bytes: 96, readable: false, missing: false },
      { name: 'a.mov', bytes: 600000000, readable: true, missing: false },
    ])
  })

  it('upload: Chrome without file access says how to turn it on, and the page is untouched', async () => {
    const off = fakeDebugger({ ...uploadBase, 'Runtime.callFunctionOn': calls([]), 'DOM.setFileInputFiles': new Error('Not allowed') })
    const err = await withDebugger(off.dbg, 1, (send) => cdpSetFiles(send, 'm', ['/Users/me/a'])).catch((e) => e)
    expect(err.code).toBe('file_access_off')
    expect(err.message).toMatch(/Allow access to file URLs/)
    expect(off.methods()).not.toContain('Runtime.callFunctionOn')
  })

  it('type slowly: the same keys, with the delay between them and none before the first', async () => {
    const f = fakeDebugger()
    const at: number[] = []
    // How many 40 ms waits were armed before each key: none before the first, one more before each after.
    const waits = watchTimers(40)
    const waitsBefore: number[] = []
    const send = async (m: string, p?: Record<string, unknown>) => {
      if (p?.type === 'keyDown') { at.push(Date.now()); waitsBefore.push(waits.armed()) }
      return f.dbg.sendCommand({ tabId: 1 }, m, p)
    }
    try { await cdpType(send, 'abc', 40) } finally { waits.stop() }
    expect(f.methods()).toEqual(Array(6).fill('Input.dispatchKeyEvent'))
    expect(waitsBefore).toEqual([0, 1, 2])
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(35)
    expect(at[2] - at[1]).toBeGreaterThanOrEqual(35)
  })

  it('wheel: the pointer comes to the point, then the wheel turns there', async () => {
    const f = fakeDebugger()
    await withDebugger(f.dbg, 1, (send) => cdpWheel(send, 300, 220, 0, -500))
    expect(f.log.slice(1, -1)).toEqual([
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 220 }],
      ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 300, y: 220, deltaX: 0, deltaY: -500 }],
    ])
  })
})

describe('drag', () => {
  it('the path: even steps that end on the end itself, 2 to 50 of them', () => {
    expect(dragPath({ x: 0, y: 0 }, { x: 100, y: 50 }, 4)).toEqual([{ x: 25, y: 12.5 }, { x: 50, y: 25 }, { x: 75, y: 37.5 }, { x: 100, y: 50 }])
    expect(dragPath({ x: 0, y: 0 }, { x: 10, y: 0 }, 1)).toHaveLength(2)
    expect(dragPath({ x: 0, y: 0 }, { x: 10, y: 0 }, 500)).toHaveLength(50)
  })

  it('a pointer drag: press at the start, moves with the button held, release at the end; interception on and off around it', async () => {
    const f = fakeDebugger()
    const r = await withDebugger(f.dbg, 1, (send) => cdpDrag(send, { x: 10, y: 20 }, { x: 110, y: 70 }, { steps: 3, stepMs: 0, intercepted: () => undefined }))
    expect(r).toEqual({ native: false })
    expect(f.log.slice(1, -1)).toEqual([
      ['Input.setInterceptDrags', { enabled: true }],
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 20 }],
      ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 20, button: 'left', clickCount: 1, buttons: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10 + 100 / 3, y: 20 + 50 / 3, button: 'left', buttons: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10 + 200 / 3, y: 20 + 100 / 3, button: 'left', buttons: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 110, y: 70, button: 'left', buttons: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 110, y: 70, button: 'left', clickCount: 1, buttons: 0 }],
      ['Input.setInterceptDrags', { enabled: false }],
    ])
  })

  it('a native drag the browser intercepted: its data is dropped on the end with drag events, then the button is released', async () => {
    const f = fakeDebugger()
    const data = { items: [{ mimeType: 'text/plain', data: 'card-7' }], dragOperationsMask: 1 }
    let moves = 0
    const send = async (m: string, p?: Record<string, unknown>) => { if (m === 'Input.dispatchMouseEvent' && p?.type === 'mouseMoved' && p.buttons === 1) moves++; return f.dbg.sendCommand({ tabId: 1 }, m, p) }
    const r = await cdpDrag(send, { x: 0, y: 0 }, { x: 40, y: 40 }, { steps: 8, stepMs: 0, intercepted: () => (moves >= 1 ? data : undefined) })
    expect(r).toEqual({ native: true })
    const tail = f.log.slice(-5)
    expect(tail).toEqual([
      ['Input.dispatchDragEvent', { type: 'dragEnter', x: 40, y: 40, data, modifiers: 0 }],
      ['Input.dispatchDragEvent', { type: 'dragOver', x: 40, y: 40, data, modifiers: 0 }],
      ['Input.dispatchDragEvent', { type: 'drop', x: 40, y: 40, data, modifiers: 0 }],
      ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 40, y: 40, button: 'left', clickCount: 1, buttons: 0 }],
      ['Input.setInterceptDrags', { enabled: false }],
    ])
    // The moves stop once the browser holds the drag.
    expect(moves).toBe(1)
  })

  it('a browser without drag interception still drags with the pointer, and never sends the drag events', async () => {
    const f = fakeDebugger({ 'Input.setInterceptDrags': new Error('not supported') })
    const r = await withDebugger(f.dbg, 1, (send) => cdpDrag(send, { x: 0, y: 0 }, { x: 5, y: 5 }, { steps: 2, stepMs: 0, intercepted: () => ({ items: [] }) }))
    expect(r.native).toBe(false)
    expect(f.methods().filter((m) => m === 'Input.dispatchDragEvent')).toEqual([])
    expect(f.methods().filter((m) => m === 'Input.setInterceptDrags')).toHaveLength(1)
  })
})

