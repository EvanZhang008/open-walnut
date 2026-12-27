/**
 * Every key that greys a card or a box on a Threads list has a focus rule: the control he pressed goes
 * or is disabled at his press, so without one the focus falls to the page, and a list's fallback may put
 * it on another card (2026-12-24: Enter on a card's ×, then on its Acknowledge twice, took the focus and
 * the view to a card far below).
 *
 * The class, read from the source: every model function that greys (web/src/components/org/ack-stay.ts,
 * `stay*` and boxPressMoved) is called in useAckStay.tsx from a callback that also calls one of the focus
 * rules (ack-stay-focus.ts). A new greying function, or a new callback that greys with no rule, fails here.
 * And the one rule itself never names another card: focusOnwardFrom reads nothing of the list.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'

const read = (p: string) => fs.readFileSync(p, 'utf8')
const HOOK = read('web/src/components/org/useAckStay.tsx')
const MODEL = read('web/src/components/org/ack-stay.ts')
const FOCUS = read('web/src/components/org/ack-stay-focus.ts')

/** The focus rules a greying callback may call. */
const RULES = ['focusOnward', 'focusAfterWords', 'focusHomeAgain'] as const
/** Each greying function of the model and the rule its callback calls. A new one joins this list with its rule. */
const GREYS: Readonly<Record<string, (typeof RULES)[number]>> = {
  stayAcked: 'focusOnward', stayBoxes: 'focusOnward', stayLastBox: 'focusOnward', staySnoozed: 'focusOnward',
  stayChose: 'focusOnward', stayApproved: 'focusOnward', stayFolded: 'focusOnward',
  stayFollowed: 'focusAfterWords', stayFollowedCard: 'focusAfterWords', boxPressMoved: 'focusHomeAgain', boxPressAnswered: 'focusHomeAgain',
}

/** The hook's callbacks, each from its `useLeanCallback(` to the next one. */
const END = HOOK.indexOf('\nconst holdsChoice')
const callbacks = HOOK.slice(0, END).split(/\n\s*const \w+ = useLeanCallback\(/).slice(1)

describe('every key that greys a card has a focus rule', () => {
  it('the hook is read up to its end', () => { expect(END).toBeGreaterThan(0); expect(callbacks.length).toBeGreaterThan(8) })

  it('every greying function of the model is in the list', () => {
    const exported = [...MODEL.matchAll(/^export function (stay[A-Z]\w*|boxPress[A-Z]\w*)\(/gm)].map((m) => m[1]!)
    const used = [...new Set([...HOOK.matchAll(/\b(stay[A-Z]\w*|boxPress[A-Z]\w*)\(h\.m/g)].map((m) => m[1]!))]
    // stayGone greys a card another's write took (no press of his, no key that held the focus);
    // stayAside and stayUnread grey no card (one message of it, from its menu, which gives the focus back to its key): its place alone is held.
    const his = [...new Set([...exported, ...used])].filter((n) => n !== 'stayGone' && n !== 'stayAside' && n !== 'stayUnread')
    expect(his.filter((n) => !(n in GREYS)), 'a new greying function: give its key a focus rule in useAckStay.tsx, then list it here').toEqual([])
  })

  for (const [grey, rule] of Object.entries(GREYS)) {
    it(`${grey} greys only where ${rule} places the focus`, () => {
      const at = callbacks.filter((c) => new RegExp(`\\b${grey}\\(`).test(c))
      expect(at.length, `${grey} is called from a callback of the hook`).toBeGreaterThan(0)
      for (const c of at) expect(RULES.some((r) => c.includes(`${r}(`)), `the callback that calls ${grey} places the focus (${rule})`).toBe(true)
    })
  }

  it('each way the server\'s answer greys the card whole takes the focus to the card\'s own label', () => {
    const update = callbacks.find((c) => c.includes('boxPressAnswered('))!
    expect(update, 'its last box, or one that takes the card from its group').toMatch(/leaves = oneBox && moved && !none[\s\S]*if \(leaves \|\| \(last && !none\)\) focusHomeAgain\(/)
  })

  it('the rule keeps the focus in the pressed card: it reads no other card and no head of the list', () => {
    const body = FOCUS.slice(FOCUS.indexOf('export function focusOnwardFrom('), FOCUS.indexOf('/** What on a greyed card\'s own label takes the focus'))
    expect(body.length).toBeGreaterThan(100)
    expect(body, 'no other card').not.toMatch(/o\.cards|o\.list|o\.head|closest\(o\./)
    expect(body, 'the card\'s own label, else the card').toMatch(/\(o\.home \?\? focusOwnLabel\)\(card,/)
  })

  it('his Undo keeps the focus on its card through the draw that ends the grey, whenever the server answers, in every view', () => {
    const undo = callbacks.filter((c) => /\bundoSteps\(/.test(c))
    expect(undo.length, 'the one callback that takes a press back').toBe(1)
    const watch = undo[0]!.indexOf('const settled = focusThroughUndo(threadId, onward);')
    expect(watch, 'watched from his press').toBeGreaterThan(0)
    expect(watch, 'before the grey can go').toBeLessThan(undo[0]!.indexOf('try {'))
    expect(undo[0], 'ended on every way out: answered, refused, nothing to write').toMatch(/finally \{[^\n]*\bsettled\(\);/)
  })

  it('every place that draws a card\'s × presses it through the one handler that keeps the focus in the card', () => {
    const dir = 'web/src/components/org'
    const sites = fs.readdirSync(dir).filter((f) => f.endsWith('.tsx')).filter((f) => /testId="org-thread-close"/.test(read(`${dir}/${f}`)))
    expect(sites.length).toBeGreaterThan(0)
    for (const f of sites) {
      for (const line of read(`${dir}/${f}`).split('\n').filter((l) => l.includes('testId="org-thread-close"'))) {
        expect(line, `${f}: a card's × with no focus rule`).toMatch(/onClose=\{\(\) => pressKeepingFocus\(/)
      }
    }
  })

  it('every place that draws a card\'s folded line opens it through the same handler', () => {
    const dir = 'web/src/components/org'
    const lines = fs.readdirSync(dir).filter((f) => f.endsWith('.tsx')).flatMap((f) => read(`${dir}/${f}`).split('\n').filter((l) => /<ThreadFoldedItem\b/.test(l)).map((l) => ({ f, l })))
    expect(lines.length).toBeGreaterThan(0)
    for (const { f, l } of lines) expect(l, `${f}: a folded line's Show with no focus rule`).toMatch(/onShow=\{\(\) => pressKeepingFocus\(/)
  })

  it('the list\'s fallback for a focus on the page puts it back in the card while the card is still drawn', () => {
    const list = read('web/src/components/org/OrgThreadsByState.tsx')
    const body = list.slice(list.indexOf('function keepFocusHome('), list.indexOf('/** The line a card left in its place'))
    expect(body.indexOf('focusBackIn(same)'), 'the card still drawn takes it back').toBeGreaterThan(0)
    expect(body.indexOf('focusBackIn(same)'), 'before any other card or head takes it').toBeLessThan(body.indexOf('const list = groups[at.group]'))
  })
})
