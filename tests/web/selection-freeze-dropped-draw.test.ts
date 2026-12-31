/**
 * What a selection holds frozen catches up once the selection is over (web/src/utils/selection-guard.ts useSelectionFrozenWith),
 * also where the lag ended in a draw React dropped: the selection is read while drawing, so an effect keyed on what that draw read
 * left the watch on till the next event of the selection. A lag that begins in such a draw needs a value that changes with no prop and
 * no state, which none of the hook's users had when this was written; it is held here for one that does. Real React on a DOM; the
 * selection is a stand-in.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { act } from '../../web/node_modules/react/index.js'
import { mountForDrops } from './helpers/dropped-draw'

const dom = parseHTML('<!DOCTYPE html><html><head></head><body><p>Water the beans.</p></body></html>')
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
let selecting: boolean
Object.assign(dom.window, { getSelection: () => ({ type: selecting ? 'Range' : 'None', isCollapsed: !selecting, rangeCount: selecting ? 1 : 0, getRangeAt: () => ({ intersectsNode: () => true }) }) })
const { useSelectionFrozenWith } = await import('../../web/src/utils/selection-guard')

/** Who listens for the selection's end now. */
const watching = new Set<unknown>()
const add = document.addEventListener.bind(document), remove = document.removeEventListener.bind(document)
Object.assign(document, {
  addEventListener: (type: string, fn: () => void, opts?: boolean) => { if (type === 'selectionchange') watching.add(fn); add(type, fn, opts) },
  removeEventListener: (type: string, fn: () => void, opts?: boolean) => { if (type === 'selectionchange') watching.delete(fn); remove(type, fn, opts) },
})
const over = () => act(() => { selecting = false; document.dispatchEvent(new dom.window.Event('selectionchange')) })

let live: string, shown: string
const host = { current: document.querySelector('p') as unknown as HTMLElement }
const mount = () => mountForDrops(() => { shown = useSelectionFrozenWith(host, live) })
beforeEach(() => { selecting = false; live = 'one bed'; shown = '' })

describe('a value frozen by a selection', () => {
  it('catches up when the selection ends', () => {
    const at = mount()
    const idle = watching.size
    selecting = true
    live = 'two beds'
    at.drawn()
    expect(shown).toBe('one bed')
    over()
    expect(shown).toBe('two beds')
    expect(watching.size, 'nobody watches on').toBe(idle)
    at.unmount()
  })

  it('that changed with no prop and no state, and so fell behind in a dropped draw, catches up too', () => {
    const at = mount()
    selecting = true
    live = 'two beds'
    at.dropped()
    at.drawn()
    expect(shown).toBe('one bed')
    over()
    expect(shown).toBe('two beds')
    at.unmount()
  })

  it('that caught up in a dropped draw leaves nobody watching', () => {
    const at = mount()
    const idle = watching.size
    selecting = true
    live = 'two beds'
    at.drawn()
    expect(watching.size).toBe(idle + 1)
    selecting = false
    at.dropped()
    at.drawn()
    expect(shown).toBe('two beds')
    expect(watching.size).toBe(idle)
    at.unmount()
  })
})
