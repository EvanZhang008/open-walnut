/**
 * Guard: every place that draws the stay's label (web/src/components/org/stay-label.tsx StayLabel,
 * "Acknowledged" with its Undo on a greyed card or box) offers his Clear all (experiment
 * threads_ack_clear), read from the source of the web with its comments left out:
 *  - every `<StayLabel` tag, and every tag of a component that hands its own `clear` prop on to one
 *    (request-view-parts.tsx Stayed, found here, not listed), passes `clear=` with its list's Clear
 *    all, never one that can be null or undefined, unless EXEMPT says why that label goes without;
 *  - every list that greys (`useAckStay(`) provides it through the one provider (useAckStay.tsx
 *    AckClearContext), and every screen with its own stay (`useRequestStay(`) hands its `clear` on.
 * A new greyed surface that draws the label without it fails here. And every card a kind of stay greys
 * whole (tests/e2e/browser/stay-kinds.ts `clear`), drawn with real React, offers exactly one Clear all on
 * it (2026-12-11 review M4: a card greyed by its only box's Acknowledge had none, and a list of such cards
 * offered none anywhere).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../helpers/source-literals'
import { openingTags } from './jsx-scan'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { STAY_KINDS } from '../e2e/browser/stay-kinds'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: () => true, experimentalOn: () => false }))

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p.split(path.sep).join('/'))
  }
  return out.sort()
}
const FILES = walk('web/src')
const CODE = new Map<string, string>()
const codeOf = (f: string): string => { let c = CODE.get(f); if (c === undefined) { c = blankComments(fs.readFileSync(f, 'utf8')); CODE.set(f, c) } return c }

/** A label that may go without Clear all (its `clear` names null or undefined), by file, tag name and its `clear` as written, with why. */
const EXEMPT: Record<string, string> = {
  'web/src/components/sessions/chat-thread-card.tsx StayLabel clear={null}': 'a thread card drawn in the chat (threads_chat_cards): it is a part of a reply, greyed in place for as long as the reply shows; the chat is no list with a wait to cut short, so there is nothing for Clear all to let go',
  'web/src/components/org/stay-label.tsx StayLabel clear={null}': 'a greyed box at the foot of a card that stays (useBoxStay): at the side rail\'s narrowest (300 px) Clear all beside Undo covered the box\'s time and spilled past the box\'s left edge (2026-12-11 still, tests/e2e/browser/thread-ack-clear-fit.spec.ts); a card greyed whole in the same list offers it. The same box foot holds the label of a card greyed whole by that box\'s Acknowledge (cardLabelBox: "Acknowledged" where the key he pressed was), so it goes without too: that card offers Clear all in its own tools row (CardStayTools; the last describe below counts it). Also a card its node closed (AckStayLabel, `closer`): beside Reopen, Clear all left the note of who closed it and why a few words wide at 300 px (2026-12-11 picture review); a card he acknowledged in the same list offers it and lets that one go too',
  'web/src/components/org/request-view-decision.tsx Stayed clear={changeable ? null : acts.clear}': 'a decision of the new Threads screen he answered, while its Change answer stays live beside the receipt: at the rail\'s width Clear all pushed Change answer out of the card (2026-12-11 still). On the new Threads screen Clear all shows only where it fits: the "n replies acknowledged" foot and a decision with no Change answer (src/core/experimental.ts threads_ack_clear says so)',
  'web/src/components/org/request-view-cards.tsx Stayed clear={acts.canSend ? null : acts.clear}': 'a reply card of the new Threads screen whose Reply key stays live in its greyed row: at the rail\'s width the row has no room for Clear all beside Reply (it covered Reply, 2026-12-11 still). On the new Threads screen Clear all shows only where it fits: the "n replies acknowledged" foot and a decision with no Change answer (src/core/experimental.ts threads_ack_clear says so)',
}

/** The components that draw the stay's label: StayLabel, and each one passing its own `clear` prop on to it. */
function labelTags(): string[] {
  const names = new Set(['StayLabel'])
  for (const f of FILES) {
    const code = codeOf(f)
    if (!/<StayLabel\b/.test(code)) continue
    for (const m of code.matchAll(/export const (\w+) = \(\{([^}]*)\}[^\n]*?\) => <StayLabel\b[^\n]*\bclear=\{clear\}/g)) {
      if (/\bclear\b/.test(m[2]!)) names.add(m[1]!)
    }
  }
  return [...names]
}

describe('every place that draws the stay label offers Clear all', () => {
  const tags = labelTags()

  it('finds the wrappers that hand it on', () => {
    expect(tags).toContain('Stayed')
  })

  it('every tag passes its list\'s clear, or is listed with why not', () => {
    let seen = 0
    const missing: string[] = []
    const used = new Set<string>()
    for (const f of FILES) {
      const code = codeOf(f)
      for (const name of tags) {
        for (const tag of openingTags(code, name)) {
          seen++
          const given = /\bclear=\{([^}]*)\}/.exec(tag)?.[1]?.trim()
          if (given && !/\b(?:null|undefined)\b/.test(given)) continue
          const key = `${f} ${name} clear={${given}}`
          if (given && EXEMPT[key]) { used.add(key); continue }
          missing.push(`${f}: <${name} ...> draws the stay label with no Clear all: pass clear={useStayClear()} (a list) or the screen's stay's clear, or list it in EXEMPT with why`)
        }
      }
    }
    expect(seen, 'the labels were found').toBeGreaterThanOrEqual(8)
    expect(missing).toEqual([])
    expect(Object.keys(EXEMPT).filter((k) => !used.has(k)), 'an exemption no label needs any more: take it out').toEqual([])
  })

  it('every list that greys provides it, through the one provider', () => {
    const hook = codeOf('web/src/components/org/useAckStay.tsx')
    expect(hook).toMatch(/<AckClearContext\.Provider value=\{clear\}>/)
    const lists = FILES.filter((f) => /(?<!function )\buseAckStay\(/.test(codeOf(f)))
    expect(lists.length).toBeGreaterThanOrEqual(3)
    for (const f of lists) expect(codeOf(f), `${f} draws a list that greys: its tree goes through the hook's provide`).toMatch(/\bprovide\b/)
  })

  it('every screen with its own stay hands its clear on', () => {
    const screens = FILES.filter((f) => /(?<!function )\buseRequestStay\(\)/.test(codeOf(f)))
    expect(screens.length).toBeGreaterThanOrEqual(1)
    for (const f of screens) expect(codeOf(f), `${f} keeps a stay of its own: hand its clear to the cards`).toMatch(/\bclear: stay\.clear\b/)
  })
})

describe('every card a kind of stay greys whole offers Clear all on it', () => {
  type Stays = import('../../web/src/components/org/ack-stay').AckStays
  type Thread = import('../../web/src/api/org-threads').OrgThread
  const T0 = Date.parse('2026-12-11T09:00:00.000Z')
  const ID = 'th-bean0000001'
  const BOX = 'tm-bean00000a1'
  const ROW = { id: ID, title: 'Bean poles', state: 'answered', createdAt: new Date(T0 - 3600_000).toISOString(), updatedAt: new Date(T0 - 60_000).toISOString(), messages: [] } as unknown as Thread
  let lib: {
    stay: typeof import('../../web/src/components/org/ack-stay')
    sent: typeof import('../../web/src/components/org/stay-sent')
    words: typeof import('../../web/src/components/org/stay-words')
    label: typeof import('../../web/src/components/org/stay-label')
    hook: typeof import('../../web/src/components/org/useAckStay')
    store: typeof import('../../web/src/components/org/ack-stay-store')
  }
  beforeAll(async () => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    const g = globalThis as unknown as Record<string, unknown>
    g.window = dom.window
    g.document = dom.document
    g.Node = dom.window.Node
    g.IS_REACT_ACT_ENVIRONMENT = true
    lib = {
      stay: await import('../../web/src/components/org/ack-stay'),
      sent: await import('../../web/src/components/org/stay-sent'),
      words: await import('../../web/src/components/org/stay-words'),
      label: await import('../../web/src/components/org/stay-label'),
      hook: await import('../../web/src/components/org/useAckStay'),
      store: await import('../../web/src/components/org/ack-stay-store'),
    }
  })

  /** The whole-card stay each kind with `clear` makes, through the model's own presses. */
  const BUILD: Record<string, () => Stays> = {
    reply: () => lib.sent.withSent(lib.stay.stayChose(lib.stay.NO_STAYS, ROW, T0, lib.words.REPLIED_WORD, false), ID, { text: 'Tie them at the top.', pictures: 0 }),
    choice: () => lib.sent.withSent(lib.stay.stayChose(lib.stay.NO_STAYS, ROW, T0, lib.words.choseWord('Hazel'), false), ID, { text: 'Hazel', pictures: 0, pick: true }),
    ackCard: () => lib.stay.stayAcked(lib.stay.NO_STAYS, ROW, T0),
    ackBox: () => lib.stay.boxPressAnswered(lib.stay.stayLastBox(lib.stay.NO_STAYS, ROW, BOX, T0, { [BOX]: ROW.updatedAt }), ID, true, T0),
    ackAll: () => lib.stay.stayAcked(lib.stay.NO_STAYS, ROW, T0),
    snooze: () => lib.stay.staySnoozed(lib.stay.NO_STAYS, ROW, T0),
    approval: () => lib.stay.stayApproved(lib.stay.NO_STAYS, ROW, T0, 'ap-bean000001', lib.words.APPROVED_WORD, false),
  }

  /** The card's stay parts as the list draws them: its row's label, its tools row, the box he pressed. */
  async function drawn(m: Stays): Promise<HTMLElement> {
    const { AckClearContext, AckUndoContext } = lib.hook
    const { AckStaysStoreContext } = lib.store
    const { AckStayLabel, CardStayTools, useBoxStay } = lib.label
    function Box() { return useBoxStay(ID, BOX).label as never }
    const host = document.createElement('div')
    const root = createRoot(host)
    const tree = createElement(AckClearContext.Provider, { value: { n: 1, run: () => {} } },
      createElement(AckStaysStoreContext.Provider, { value: { get: () => m, subscribe: () => () => {} } },
        createElement(AckUndoContext.Provider, { value: () => {} },
          createElement('div', null, createElement(AckStayLabel, { m, threadId: ID }), createElement(Box), createElement(CardStayTools, { threadId: ID })))))
    await act(async () => { root.render(tree) })
    return host as unknown as HTMLElement
  }

  it('each kind with Clear all in the kinds table greys a card whole that draws one', async () => {
    const kinds = Object.entries(STAY_KINDS).filter(([, k]) => k.clear).map(([name]) => name)
    expect(kinds.length, 'the kinds table names them').toBeGreaterThanOrEqual(6)
    expect(kinds.filter((k) => !BUILD[k]), 'a kind with Clear all and no card drawn here: add its press').toEqual([])
    for (const kind of kinds) {
      const m = BUILD[kind]!()
      expect(lib.stay.cardGreyed(m, ID), `${kind}: greys the card whole`).toBe(true)
      const host = await drawn(m)
      expect(host.querySelectorAll('[data-testid="thread-ack-stay-clear"]').length, `${kind}: one Clear all on the card`).toBe(1)
    }
  })
})
