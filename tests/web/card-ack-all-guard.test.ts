/**
 * Guard: every file that draws a thread card as boxes (mounts ThreadCardBoxes) is classed here as
 * drawing the card's own "Acknowledge n replies" (CardAckAll.tsx) or says why it does not; a new one
 * fails until it is classed (the shape of ack-stay-guard.test.ts). Read from the source, comments left out.
 *
 *  - A card that draws it mounts CardAckAll once, only when boxed, in the actions row beside the card's
 *    own Acknowledge (`!boxed`) and the box's foot key (CardBoxFootAck), and sends its press as a card press
 *    (no `box` option: useAckStay reads it as the whole card's, so the card greys whole in place).
 *  - The compact card (above a chat, a task row's card) draws only its newest box, so it never draws the
 *    button: OrgThreads.tsx hands the card's `compact` to CardAckAll, which asks boxesAckAll, which refuses it.
 *  - The count and the patch come from thread-card-ack.ts (boxesAckAll, ackAnswersPatch, ackRepliesLabel):
 *    no other file writes the label, and no file but that one writes an `ack_answers` patch inline (an
 *    object key or a shorthand): every read of answers, a box's own press included, is built by
 *    ackAnswersPatch.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../helpers/source-literals'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [`${dir}/${e.name}`] : []))
  .sort()
const code = (f: string) => blankComments(read(f))
/** An `ack_answers` patch written inline: an object key (quoted or not) or a shorthand property. A read (`patch.ack_answers`) or the type's optional key (`ack_answers?:`) is none. */
const INLINE_ACK_ANSWERS = /\b['"]?ack_answers['"]?\s*:|[{,]\s*ack_answers\s*[,}]/

/** The one rule that places the row holding the card button (org-threads.css). */
const STICKY_ROW = '.org-thread :is(.org-thread-actions, .ask-card-answer):has(.org-thread-ack-all)'
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A selector list split at its top-level commas (none inside :is(), :not(), :has()). */
function splitSelectors(list: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of list) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch
  }
  return [...out, cur.trim()].filter(Boolean)
}
/** The compound a selector styles: its part after the last top-level combinator. */
function subjectOf(sel: string): string {
  let depth = 0
  let at = 0
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i]!
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (depth === 0 && /[\s>+~]/.test(ch)) at = i + 1
  }
  return sel.slice(at)
}

/** Every file that mounts the boxes, and what it does about the card's button. */
const MOUNTS: Record<string, { draws: boolean; why: string }> = {
  [`${ORG}/OrgThreads.tsx`]: { draws: true, why: 'the node\'s own card, in every list and above a chat (compact: refused by the model)' },
  [`${ORG}/PoppedThreadCard.tsx`]: { draws: true, why: 'a thread of a task below, never compact' },
  [`${ORG}/ThreadDecisionOnly.tsx`]: { draws: false, why: 'the decision alone, in a chat card that waits on him: its choices answer it, the chat card draws no Acknowledge beside it' },
  [`${ORG}/ThreadTimeList.tsx`]: { draws: false, why: 'one conversation of a thread in the Time view: one box, which has its own Acknowledge' },
  [`${ORG}/thread-card-decision.tsx`]: { draws: false, why: 'the decision body of a card waiting on his decision: its choices answer it, the card draws no button there' },
}
// The boxes' doors: ThreadCardBoxes, and CardDecisionBoxes that every boxed node card draws them through.
const mounting = walk('web/src').filter((f) => /<(ThreadCardBoxes|CardDecisionBoxes)\b/.test(code(f)))

describe('the card button of a card drawn as boxes', () => {
  it('every file that mounts the boxes is classed, and none is left over', () => {
    expect(mounting.sort()).toEqual(Object.keys(MOUNTS).sort())
  })

  for (const [f, { draws }] of Object.entries(MOUNTS)) {
    it(`${path.basename(f)}: ${draws ? 'mounts CardAckAll once, only boxed' : 'draws none'}`, () => {
      const src = code(f)
      const tags = [...src.matchAll(/<CardAckAll\b/g)]
      if (!draws) { expect(tags, f).toHaveLength(0); return }
      // Two places, never both drawn: with the keys at the bottom (threads_keys_below) an open decision's card has it beside its field.
      const lines = src.split('\n').filter((l) => l.includes('<CardAckAll'))
      expect(tags, f).toHaveLength(2)
      const beside = lines.find((l) => /ackEachBox\(leave, p\)/.test(l))
      expect(beside, `${f}: beside an open decision it reads each message alone, never the decision`).toBeTruthy()
      // The lighter card has its own key for every answer in its foot (thread-light-foot.tsx).
      const line = lines.find((l) => l !== beside)!
      expect(line, f).toMatch(/\{boxed && (?:![^{}<\n]+ && )?<CardAckAll\b/)
      expect(line, 'a card press: no box option').not.toMatch(/\bbox:/)
      expect(line, 'its press is one write of the patch it was given').toMatch(/onAck=\{\(p\) => void leave\.patch\(p\)\}/)
    })
  }

  it('the node\'s card hands the compact flag over; the popped card hands its decision', () => {
    expect(code(`${ORG}/OrgThreads.tsx`)).toMatch(/<CardAckAll\b.*compact=\{!!compact\}/)
    expect(code(`${ORG}/PoppedThreadCard.tsx`)).toMatch(/<CardAckAll\b.*decides=\{decides\}/)
  })

  it('the model refuses the compact card, the decision card and a closed card', () => {
    const fn = code(`${ORG}/thread-card-ack.ts`)
    const body = fn.slice(fn.indexOf('export function boxesAckAll'))
    expect(body).toMatch(/if \(opts\.compact \|\| opts\.decides \|\| t\.closed\) return null/)
  })

  it('the label and the patch are written in thread-card-ack.ts alone', () => {
    const builder = code(`${ORG}/thread-card-ack.ts`)
    expect(builder, 'the one builder').toMatch(/export const ackAnswersPatch = [^\n]*\(\{ ack_answers: /)
    for (const f of walk('web/src')) {
      if (f === `${ORG}/thread-card-ack.ts`) continue
      const src = code(f)
      expect(src, `${f} writes the card button's label`).not.toMatch(/Acknowledge \$\{[^}]*\} replies/)
      // Any ack_answers written inline, a key (`ack_answers: [...]`, quoted too) or a shorthand (`{ ack_answers }`).
      expect(src, `${f} writes an ack_answers patch inline: build it with ackAnswersPatch (thread-card-ack.ts)`).not.toMatch(INLINE_ACK_ANSWERS)
    }
  })

  it('the card button is a plain primary key of the actions row, a row of its own at the card\'s end: never stuck over the card\'s words, never a fixed overlay', () => {
    // QA round 2 of 2026-12-20: the row stuck at the list's bottom edge lay over the last lines of a tall card.
    const css = read('web/src/styles/org-threads.css')
    expect(css).toMatch(new RegExp(`${esc(STICKY_ROW)}\\s*\\{[^}]*position: relative`))
    const all = fs.readdirSync(path.join(ROOT, 'web/src/styles')).filter((n) => n.endsWith('.css')).map((n) => read(`web/src/styles/${n}`).replace(/\/\*[\s\S]*?\*\//g, '')).join('\n')
    // The card with its keys at the bottom keeps room for that row under every message (thread-keys-below.css --keys-foot).
    const others = all.replace(/[^{}]*\.is-keys-below[^{}]*\{[^}]*\}/g, '')
    expect(others).not.toMatch(/(?:org-thread-actions|ask-card-answer)[^{}]*ack-all[^{}]*\{[^}]*position:\s*(?:sticky|fixed)/)
    expect(all).not.toMatch(/\.org-thread-ack-all[^{]*\{[^}]*position: fixed/)
  })

  // 2026-12-08 review, B1: the greyed stay's `position: relative` for its label's row won over the
  // sticky rule (same specificity, later in the bundle) and the row jumped to the card's end.
  it('one rule places the row that holds the card button, through the stay too: every other rule that positions a card row leaves it alone', () => {
    const loose: string[] = []
    for (const f of fs.readdirSync(path.join(ROOT, 'web/src/styles')).filter((n) => n.endsWith('.css')).map((n) => `web/src/styles/${n}`)) {
      const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '')
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/(^|;|\s)position\s*:/.test(m[2]!)) continue
        for (const sel of splitSelectors(m[1]!.trim())) {
          if (!/\.(org-thread-actions|ask-card-answer)\b/.test(subjectOf(sel))) continue
          if (sel === STICKY_ROW || sel.includes(':not(:has(.org-thread-ack-all))')) continue
          // The card with its keys at the bottom places its own last row, the key's or not, in one sheet.
          if (f.endsWith('/thread-keys-below.css') && sel.includes('.is-keys-below')) continue
          // The bounded card above a chat with its least room places every last row it has, the key's too, by what it measured (top-give-way.ts, land-on-decision.ts).
          if ((f.endsWith('/top-thread.css') && /^\.session-top\[data-one\](\[[\w-]+\])* /.test(sel)) || (f.endsWith('/top-thread-row.css') && sel.startsWith('.top-row-float[data-tight] '))) continue
          loose.push(`${f}: ${sel}`)
        }
      }
    }
    expect(loose, 'these position a card\'s actions row and can take the card button\'s row: add :not(:has(.org-thread-ack-all))').toEqual([])
    expect(read('web/src/styles/thread-ack-stay.css'), 'the stay\'s label row').toContain(':is(.org-thread-actions, .ask-card-answer):not(:has(.org-thread-ack-all)):has(> .thread-ack-stay-label)')
  })
})
