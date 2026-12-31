/**
 * A hook in a component of its own, with a draw that React drops on demand: the component is drawn, its state comes out as it was,
 * and what it drew and its effects are thrown away while the deps its hooks noted are kept. A hook that keeps a value while drawing
 * and tells something outside of it is run through one here, with what the value comes from changed before (`dropped`), and has to
 * have told it after the next draw that reaches the page (`drawn`). 2026-12-31: a number beside a list stayed one too many this way.
 *
 * The file that uses it sets up its own DOM (`document`, IS_REACT_ACT_ENVIRONMENT) before it mounts.
 */
import { createElement, act, useEffect, useState } from '../../../web/node_modules/react/index.js'
import { createRoot } from '../../../web/node_modules/react-dom/client.js'

export interface DroppedDraws {
  /** A draw that reaches the page. */
  drawn: () => void
  /** A draw that React drops; throws when it did not draw, or did not drop it. */
  dropped: () => void
  unmount: () => void
}

export function mountForDrops(useIt: () => void, beside: ReturnType<typeof createElement> | null = null): DroppedDraws {
  let set!: (n: number) => void, n = 0, draws = 0, kept = 0
  const Host = () => {
    const [, s] = useState(0)
    set = s
    draws++
    useIt()
    useEffect(() => { kept++ })
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() => { root.render([createElement(Host, { key: 'host' }), beside]) })
  // The first state change after a mount may be let go before it draws; one draw that counts first makes the next the same as in a page at work.
  const drawn = () => { const was = kept; act(() => { set(++n) }); if (kept === was) throw new Error('the draw did not reach the page') }
  drawn()
  return {
    drawn,
    dropped: () => {
      const was = { draws, kept }
      act(() => { set(n + 1); set(n) })
      if (draws === was.draws) throw new Error('nothing was drawn: React let the state change go before a draw')
      if (kept !== was.kept) throw new Error('the draw reached the page: it was not dropped')
    },
    unmount: () => act(() => root.unmount()),
  }
}
