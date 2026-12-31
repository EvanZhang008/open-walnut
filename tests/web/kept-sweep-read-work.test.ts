/**
 * A draw of the Threads list reads again only the cards that changed (web/src/components/org/kept-sweep-read.ts). Each draw counts
 * the cards that need him, and each count read every card from all its messages (2026-12-31: 72 cards worked out for a draw of 36
 * with nothing new, every experiment on; most of the list's own work at a send). Red before the reading was kept with its row. That
 * a kept reading is the fresh one: kept-sweep-read.test.ts.
 *
 * What's real: the pane, its list, the store and the switch modules (helpers/threads-pane-rig.ts). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { cardsWorkedOut } from '../../src/core/org/thread-view'
import { ALL_OPEN, NODE, Pane, SWITCHES, atRest, emit, listDraws, mountPane, replyOn, rig } from './helpers/threads-pane-rig'

describe('a draw of the list reads only the cards that changed', () => {
  for (const [name, set] of SWITCHES) it(name, async () => {
    set()
    rig.foldMemory = ALL_OPEN
    const first = await mountPane()
    expect(first.length, 'cards on the page').toBeGreaterThan(20)
    listDraws()
    let before = cardsWorkedOut()
    rig.clock = Date.now()
    await act(async () => { rig.root!.render(createElement(Pane)) })
    await atRest()
    expect(listDraws(), 'the list was drawn').toBeGreaterThan(0)
    expect(cardsWorkedOut() - before, 'cards worked out with nothing new').toBe(0)
    before = cardsWorkedOut()
    replyOn(first[8]!, 'Now three litres.')
    await emit('org-threads:changed', { taskId: NODE })
    await atRest()
    expect(listDraws(), 'the update drew the list').toBeGreaterThan(0)
    // The card's own drawing, and the count's reading of it with its exchanges beside the card's words.
    expect(cardsWorkedOut() - before, 'cards worked out for one update').toBeLessThanOrEqual(2)
    expect(cardsWorkedOut() - before).toBeGreaterThan(0)
  })
})
