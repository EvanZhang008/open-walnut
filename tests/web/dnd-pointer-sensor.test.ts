/**
 * Guard: a click after a drag ended is lost only when it is the release's own (web/src/utils/dnd-pointer-sensor.ts).
 *
 * dnd-kit's pointer sensor stops every click on the page from the moment a drag starts, and takes
 * that guard off 50 ms after the drag ends or is cancelled. A new press inside those 50 ms lost its
 * click: 2026-12-19, home-board-scroll.spec.ts on main CI (Move pressed 47 ms after Escape ended a
 * drag reached the window, never the board, and its list did not open). The app's sensor ends the
 * guard at the next press as well.
 *
 * Against the installed dnd-kit (linkedom has no capture phase, so a click is dispatched at the
 * document, where the guard listens, and the guard is seen by the click's stopped propagation):
 * - dnd-kit's own sensor still has the window (so the class is real, and an upgrade that drops it
 *   shows here);
 * - the app's sensor stops the release's click, however long after the Escape the hand lets go, lets
 *   the click after a new press through, and ends the guard by the timer after the release;
 * - no file in web/src uses dnd-kit's own PointerSensor, MouseSensor or TouchSensor (one base
 *   class, the same guard), by name or through a namespace import, and no DndContext goes without
 *   `sensors` (it would fall back to dnd-kit's own PointerSensor).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { code, files } from './helpers/source-reading'
import { openingTags, topLevelProps } from './jsx-scan'

// The document before dnd-kit loads: it reads `window` as it does (sortable-same-order.test.ts).
const dom = parseHTML('<!DOCTYPE html><html><head></head><body><button id="card">Card</button></body></html>')
{
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event', 'EventTarget']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  // linkedom has no selection; dnd-kit clears the page's as a drag starts.
  Object.assign(dom.document, { getSelection: () => ({ removeAllRanges: () => {} }) })
}
const dnd = await import('../../web/node_modules/@dnd-kit/core')
const { PointerSensor, DND_CLICK_GUARD_MS } = await import('../../web/src/utils/dnd-pointer-sensor')

const ROOT = path.resolve(import.meta.dirname, '../..')
const doc = dom.document as unknown as Document
const win = dom.window as unknown as Window & typeof globalThis

type SensorClass = new (props: never) => unknown

const at = (type: string, init: Record<string, unknown>) => Object.assign(new win.Event(type, { bubbles: true }), init)

/** A drag started on the card (past its 6 px), then cancelled with Escape while the pointer is still down. */
function dragThenEscape(Sensor: SensorClass, px = 20): { started: boolean } {
  const card = doc.getElementById('card')!
  const seen = { started: false }
  const props = {
    active: 'card',
    activeNode: { current: card },
    event: { target: card, clientX: 0, clientY: 0, isPrimary: true, button: 0 },
    context: { current: {} },
    options: { activationConstraint: { distance: 6 } },
    onStart: () => { seen.started = true },
    onMove: () => {}, onEnd: () => {}, onCancel: () => {}, onAbort: () => {}, onPending: () => {},
  }
  new Sensor(props as never)
  doc.dispatchEvent(at('pointermove', { clientX: px, clientY: 0 }))
  doc.dispatchEvent(at('keydown', { code: 'Escape', key: 'Escape' }))
  return seen
}

/** A click at the document, where the drag's guard listens: true when it stopped it. */
function clickStopped(detail = 1): boolean {
  const click = at('click', { detail })
  doc.dispatchEvent(click)
  return click.cancelBubble
}

const press = () => doc.dispatchEvent(at('pointerdown', { clientX: 40, clientY: 0, isPrimary: true, button: 0 }))
const release = () => doc.dispatchEvent(at('pointerup', { clientX: 20, clientY: 0, isPrimary: true, button: 0 }))

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
})

describe('a click after a drag', () => {
  it('dnd-kit alone: a new press inside its 50 ms still loses its click (the class)', () => {
    expect(dragThenEscape(dnd.PointerSensor as unknown as SensorClass).started).toBe(true)
    expect(clickStopped()).toBe(true)
    press()
    expect(clickStopped()).toBe(true)
    vi.advanceTimersByTime(DND_CLICK_GUARD_MS)
    expect(clickStopped()).toBe(false)
  })

  it("the app's sensor: the release's click is stopped, the click after a new press is the person's", () => {
    expect(dragThenEscape(PointerSensor as unknown as SensorClass).started).toBe(true)
    // The release that follows the Escape makes a click with no press before it: still stopped.
    expect(clickStopped()).toBe(true)
    press()
    expect(clickStopped()).toBe(false)
  })

  it("dnd-kit alone: a release long after the Escape clicks the card (the class)", () => {
    dragThenEscape(dnd.PointerSensor as unknown as SensorClass)
    vi.advanceTimersByTime(DND_CLICK_GUARD_MS + 300)
    release()
    expect(clickStopped()).toBe(false)
  })

  it("the app's sensor: the guard lasts until the release, however late, and ends after it", () => {
    dragThenEscape(PointerSensor as unknown as SensorClass)
    vi.advanceTimersByTime(DND_CLICK_GUARD_MS + 5_000)
    // Enter on a button while the pointer is still down is no click of the release.
    expect(clickStopped(0)).toBe(false)
    release()
    // A tap's own mousedown comes between its release and its click: no new press.
    doc.dispatchEvent(at('mousedown', { button: 0 }))
    expect(clickStopped()).toBe(true)
    vi.advanceTimersByTime(DND_CLICK_GUARD_MS)
    expect(clickStopped()).toBe(false)
    press()
    expect(clickStopped()).toBe(false)
  })

  it("the app's sensor: a press after a release nobody saw (outside the window) is the person's", () => {
    dragThenEscape(PointerSensor as unknown as SensorClass)
    vi.advanceTimersByTime(DND_CLICK_GUARD_MS + 5_000)
    press()
    expect(clickStopped()).toBe(false)
  })

  it("the app's sensor: an Escape before the drag began stops no click", () => {
    dragThenEscape(PointerSensor as unknown as SensorClass, 2)
    release()
    expect(clickStopped()).toBe(false)
  })
})

describe('every drag in the app uses the sensor that ends the guard at a press', () => {
  const own = path.join(ROOT, 'web/src/utils/dnd-pointer-sensor.ts')
  const sources = files(path.join(ROOT, 'web/src')).filter((f) => f !== own).map((f) => ({ file: path.relative(ROOT, f), src: code(readFileSync(f, 'utf8')) }))
  // dnd-kit's pointer-like sensors share AbstractPointerSensor and its 50 ms click guard.
  const SENSOR = /(^|[\s,])(PointerSensor|MouseSensor|TouchSensor)\b/

  it("no file in web/src takes dnd-kit's own pointer, mouse or touch sensor", () => {
    const offenders = sources
      .filter(({ src }) => [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@dnd-kit\/core['"]/g)].some((m) => SENSOR.test(m[1])))
      .map(({ file }) => file)
    expect(offenders, "import PointerSensor from '@/utils/dnd-pointer-sensor'").toEqual([])
  })

  it('no file reaches those sensors through a namespace import of dnd-kit', () => {
    const offenders = sources.flatMap(({ file, src }) => [...src.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s*['"]@dnd-kit\/core['"]/g)]
      .filter((m) => new RegExp(`\\b${m[1]}\\s*\\.\\s*(PointerSensor|MouseSensor|TouchSensor)\\b`).test(src))
      .map((m) => `${file} (${m[1]})`))
    expect(offenders).toEqual([])
  })

  it("every DndContext names its sensors (without them dnd-kit falls back to its own PointerSensor)", () => {
    const offenders = sources.flatMap(({ file, src }) => {
      const names = ['DndContext', ...[...src.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s*['"]@dnd-kit\/core['"]/g)].map((m) => `${m[1]}\\.DndContext`)]
      return names.flatMap((name) => openingTags(src, name, true))
        .filter((tag) => !topLevelProps(tag).has('sensors'))
        .map((tag) => `${file}: ${tag.slice(0, 60)}`)
    })
    expect(offenders, 'pass sensors={useSensors(useSensor(PointerSensor), ...)} with PointerSensor from @/utils/dnd-pointer-sensor').toEqual([])
  })

  it('the checks see the shapes they are for', () => {
    expect(SENSOR.test(' DndContext, MouseSensor, useSensor ')).toBe(true)
    expect(SENSOR.test(' type PointerSensorOptions ')).toBe(false)
    expect(topLevelProps(openingTags('<DndContext onDragEnd={end}>', 'DndContext', true)[0]).has('sensors')).toBe(false)
    expect(topLevelProps(openingTags('<DndContext\n  sensors={sensors}\n  onDragEnd={end}\n>', 'DndContext', true)[0]).has('sensors')).toBe(true)
  })
})
