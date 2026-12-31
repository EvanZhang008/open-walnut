/**
 * useCommittedEffect (web/src/hooks/useCommittedEffect.ts): an effect whose deps are compared with those it last ran for, so a value
 * that changed in a draw React dropped is still told. The first case shows the plain effect missing it: with it green and React
 * changed so that nothing is missed, the hook is needed no more. Real React on a DOM; the garden is made up.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, StrictMode, useEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { useCommittedEffect } from '../../web/src/hooks/useCommittedEffect'
import { mountForDrops } from './helpers/dropped-draw'

const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })

let beds: number, told: string[]
beforeEach(() => { beds = 36; told = [] })
/** The beds as drawn, one value while their number is the same (as useSameByKey keeps one), and what tells it. */
const teller = (use: typeof useEffect) => () => {
  const kept = useRef({ n: beds })
  if (kept.current.n !== beds) kept.current = { n: beds }
  const now = kept.current
  use(() => { told.push(`has ${now.n}`); return () => { told.push(`had ${now.n}`) } }, [now])
}

describe('a value that changed in a dropped draw', () => {
  it('a plain effect never tells it', () => {
    const at = mountForDrops(teller(useEffect))
    beds = 35
    at.dropped()
    at.drawn()
    at.drawn()
    expect(told).toEqual(['has 36'])
    at.unmount()
  })

  it('is told at the next draw that reaches the page, once, and what was told before is taken back first', () => {
    const at = mountForDrops(teller(useCommittedEffect))
    beds = 35
    at.dropped()
    expect(told, 'nothing on the page changed yet').toEqual(['has 36'])
    at.drawn()
    expect(told).toEqual(['has 36', 'had 36', 'has 35'])
    at.drawn()
    at.dropped()
    at.drawn()
    expect(told, 'told once').toEqual(['has 36', 'had 36', 'has 35'])
    at.unmount()
    expect(told.at(-1)).toBe('had 35')
  })

  it('that went back before the next draw is not told', () => {
    const at = mountForDrops(() => { const n = beds; useCommittedEffect(() => { told.push(`has ${n}`) }, [n]) })
    beds = 35
    at.dropped()
    beds = 36
    at.drawn()
    expect(told).toEqual(['has 36'])
    at.unmount()
  })
})

it('else it is an effect: run for new deps alone, the last one stopped first, and again for a mount that is torn down and set up', () => {
  const root = createRoot(document.createElement('div'))
  const Bed = ({ n, name }: { n: number; name: string }) => { useCommittedEffect(() => { told.push(`has ${n}`); return () => { told.push(`had ${n}`) } }, [n]); return name }
  const draw = (n: number, name: string) => act(() => { root.render(createElement(StrictMode, null, createElement(Bed, { n, name }))) })
  draw(1, 'peas')
  // React's development check sets each effect up, tears it down and sets it up again.
  expect(told).toEqual(['has 1', 'had 1', 'has 1'])
  told = []
  draw(1, 'beans')
  expect(told).toEqual([])
  draw(2, 'beans')
  expect(told).toEqual(['had 1', 'has 2'])
  act(() => root.unmount())
  expect(told).toEqual(['had 1', 'has 2', 'had 2'])
})
