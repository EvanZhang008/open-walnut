/**
 * The words of what he is asked are never drawn away (2026-12-28, 1280 x 640: the card over a chat took the words' block out of
 * a decision, an answer of 16,000 characters showed none, and its "Earlier version" went with them). However low the
 * window, on the card above a chat and on the one that floats from its row, the words' block of a decision or an answer
 * is drawn, and a question held to a few lines scrolls to its last word.
 *
 * Every rule of every style sheet that hides something is matched against each form of the card at every level of the
 * room, so a new level, a new form of the rule or a new sheet is held by the same test. The rows a tight level drops before the
 * words (markOptional) are marked as the page marks them. The words he wrote for another question of the card count too: only the
 * fit takes them out (data-words-out), where the bar then has a key to them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { markOptional } from '../../web/src/components/org/top-card-rows'

const ROOT = path.resolve(__dirname, '../..')
const STYLES = path.join(ROOT, 'web/src/styles')
const plain = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')

/** Every rule: its selectors, split at the commas outside brackets, and its declarations. */
function rulesOf(css: string): Array<{ selectors: string[]; body: string }> {
  return [...plain(css).matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => {
    const selectors: string[] = []
    let depth = 0, cur = ''
    for (const c of m[1]!) { if (/[([]/.test(c)) depth++; if (/[)\]]/.test(c)) depth--; if (c === ',' && depth === 0) { selectors.push(cur.trim()); cur = '' } else cur += c }
    return { selectors: [...selectors, cur.trim()], body: m[2]! }
  })
}
const sheets = fs.readdirSync(STYLES).filter((f) => f.endsWith('.css')).sort()
const HIDES = /(?:^|[;\s])(?:display:\s*none|visibility:\s*hidden|content-visibility:\s*hidden)/
/** The rules about the card over a chat, by the names of its two frames. */
const ofTop = sheets.flatMap((f) => rulesOf(fs.readFileSync(path.join(STYLES, f), 'utf8')).map((r) => ({ ...r, file: f })))
  .flatMap((r) => r.selectors.filter((s) => /\.session-top|\.top-thread|\.top-row-float/.test(s)).map((selector) => ({ selector, body: r.body, file: r.file })))

const HEAD = '<div class="org-thread-head"><span class="org-thread-title">Title</span></div>'
const CHOICES = '<div class="org-answer-options"><button class="btn">One</button></div><div class="org-answer-words"><textarea></textarea></div>'
const LEFT = '<div class="org-thread-words-left" data-words-here><textarea data-words-here>His words</textarea></div>'
/** Each form of the card: its words marked data-words-here. */
const FORMS: Record<string, string> = {
  'a decision in its box': `<li class="org-thread is-boxed" data-state="needs">${HEAD}<div class="org-thread-boxes-ground has-decision"><ol class="org-thread-boxes"><li class="org-thread-box is-decision"><div class="org-thread-decision-question">Which?</div><div class="org-thread-decision-words" data-words-here><div class="org-thread-summary" data-words-here><div class="org-thread-desc" data-words-here>Why</div></div><div class="org-thread-versions" data-words-here></div></div><div class="ask-card-answer org-thread-box-choices">${CHOICES}</div></li></ol></div></li>`,
  'a decision in its box, over words he wrote for another one': `<li class="org-thread is-boxed" data-state="needs">${HEAD}<div class="org-thread-boxes-ground has-decision"><ol class="org-thread-boxes"><li class="org-thread-box is-decision"><div class="org-thread-decision-question">Which?</div><div class="org-thread-decision-words" data-words-here><div class="org-thread-summary" data-words-here><div class="org-thread-desc" data-words-here>Why</div></div><div class="org-thread-versions" data-words-here></div></div><div class="ask-card-answer org-thread-box-choices">${CHOICES}</div></li></ol></div>${LEFT}</li>`,
  'an answer in its box': `<li class="org-thread is-boxed" data-state="answered">${HEAD}<div class="org-thread-boxes-ground" data-words-here><ol class="org-thread-boxes" data-words-here><li class="org-thread-box" data-words-here><div class="org-thread-desc" data-words-here>Said</div></li></ol></div><div class="org-thread-follow"><textarea></textarea></div></li>`,
  'a decision of a task below, in its box': `<li class="org-thread is-popped" data-state="needs"><div class="ask-card"><div class="ask-card-question">Which?</div><div class="ask-card-detail" data-words-here><div class="org-thread-boxes-ground has-decision"><ol class="org-thread-boxes"><li class="org-thread-box is-decision"><div class="org-thread-decision-words" data-words-here>Why</div></li></ol></div></div></div></li>`,
  'a decision of a task below, with no boxes': `<li class="org-thread is-popped" data-state="needs"><div class="ask-card"><div class="ask-card-question">Which?</div><div class="ask-card-detail" data-words-here>Why</div><div class="ask-card-answer">${CHOICES}</div></div></li>`,
  'a decision of a task below, over words he wrote for another one': `<li class="org-thread is-popped" data-state="needs"><div class="ask-card"><div class="ask-card-question">Which?</div><div class="ask-card-detail" data-words-here>Why</div><div class="ask-card-answer">${CHOICES}</div>${LEFT}</div></li>`,
  'an ask its thread holds': `<li class="org-thread" data-state="needs">${HEAD}<div class="org-thread-held-ask"><div class="org-thread-summary" data-words-here>Why</div><div class="ask-card"><div class="ask-card-detail" data-words-here>More</div><div class="ask-card-answer">${CHOICES}</div></div></div></li>`,
  'a card with no boxes': `<li class="org-thread" data-state="needs">${HEAD}<div class="org-thread-entries" data-words-here><div class="org-thread-summary" data-words-here>Why</div></div><div class="org-thread-follow"><textarea></textarea></div></li>`,
  'a card with its summary alone': `<li class="org-thread" data-state="needs">${HEAD}<div class="org-thread-summary" data-words-here>Why</div><div class="org-thread-follow"><textarea></textarea></div></li>`,
}
const ROOMS = ['full', 'snug', 'lean', 'min', 'box']
const MARKS = ['', 'data-asks', 'data-plain', 'data-question', 'data-earlier', 'data-tight="1"', 'data-tight="2"', 'data-asks data-tight="2"', 'data-ask-cut']
/** The frame above a chat at every level, and the floating one. */
const FRAMES = [
  ...ROOMS.flatMap((room) => MARKS.map((marks) => ({ name: `above the chat, ${room} ${marks}`, open: `<div class="session-top" data-room="${room}" ${marks}><div class="top-thread" data-form="card"><ul class="org-thread-list top-thread-list">` }))),
  ...['', 'data-tight="1"', 'data-tight="2"'].map((marks) => ({ name: `floating ${marks}`, open: `<div class="top-row-float" data-fills ${marks}><div><ul class="org-thread-list top-row-float-list">` })),
]

/** A selector's pseudo-elements, states of his pointer and a field he has written in say nothing of what is drawn at rest. */
const atRest = (s: string) => !/::|:not\(:placeholder-shown\)|:(?:hover|focus|focus-within|focus-visible|active|fullscreen|popover-open)/.test(s)

describe('the words of what he is asked are never drawn away', () => {
  // markOptional reads what each row is drawn as; nothing lays these cards out, so every row is in the flow.
  beforeAll(() => { vi.stubGlobal('HTMLElement', parseHTML('<html></html>').HTMLElement); vi.stubGlobal('getComputedStyle', () => ({ display: 'block', position: 'static' })) })
  afterAll(() => { vi.unstubAllGlobals() })
  it('no rule of any style sheet hides the words of a decision or an answer, at any level', () => {
    const hiding = ofTop.filter((r) => HIDES.test(r.body) && atRest(r.selector))
    // The scan reads the rules the levels are made of.
    expect(hiding.length).toBeGreaterThan(20)
    const found = new Set<string>()
    for (const frame of FRAMES) for (const [form, card] of Object.entries(FORMS)) {
      const { document } = parseHTML(`<html><body>${frame.open}${card}</ul></div></div></body></html>`)
      markOptional(document.body)
      const words = [...document.querySelectorAll('[data-words-here]')]
      expect(words.length, form).toBeGreaterThan(0)
      for (const r of hiding) for (const w of words) {
        // Hidden with a box around it is hidden too: every element from the words up to the frame.
        for (let el: Element | null = w; el && el.tagName !== 'BODY'; el = el.parentElement) if (el.matches(r.selector)) found.add(`${r.file}: ${r.selector} (${form}, ${frame.name})`)
      }
    }
    expect([...found]).toEqual([])
  })

  it('the scan sees a rule that hides them (the one of 2026-12-28)', () => {
    const { document } = parseHTML(`<html><body>${FRAMES.find((f) => f.name.includes('lean'))!.open}${FORMS['a decision in its box']}</ul></div></div></body></html>`)
    const was = '.session-top:is([data-room="lean"], [data-room="min"]) .top-thread-list .org-thread-box.is-decision > :not(.org-thread-box-choices, .org-thread-decision-question)'
    expect([...document.querySelectorAll('[data-words-here]')].some((w) => w.matches(was))).toBe(true)
  })

  it('no line of the code that fits the card hides a part of it', () => {
    for (const f of ['components/actions/top-give-way.ts', 'components/actions/SessionActionStrip.tsx', 'components/org/land-on-decision.ts', 'components/org/top-card-rows.ts']) {
      const code = plain(fs.readFileSync(path.join(ROOT, 'web/src', f), 'utf8')).replace(/^\s*\/\/.*$/gm, '')
      expect(code, f).not.toMatch(/style\.(?:display|visibility)\s*=|\.hidden\s*=\s*true/)
    }
  })

  it('a question held to a few lines scrolls: it is never cut with an ellipsis', () => {
    const question = ofTop.filter((r) => /\.org-thread-decision-question$|\.ask-card-question$|\[data-state="needs"\] \.org-thread-title$/.test(r.selector))
    expect(question.filter((r) => /max-height:\s*\dlh/.test(r.body)).length).toBeGreaterThan(3)
    for (const r of question) expect(r.body, r.selector).not.toMatch(/line-clamp|text-overflow|nowrap/)
  })
})
