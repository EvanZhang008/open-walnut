/**
 * An open thread card shows all of its words, at their natural height, and the list around it
 * scrolls as one. Until 2026-12-04 a long card hid its answer behind "Show all (36 more
 * lines)", opened it scrolled inside a box that kept the wheel, and the third message at the bottom
 * could not be reached. So a card has no fold and no inner scrolling.
 * The card above a chat is the one exception:
 * one compact card by design, its long words folding there alone (CardTextFolds, TopThread.tsx).
 *
 * Fails when:
 *  - a thread card's words fold or cut again outside the card above a chat: a file that draws a
 *    card's words uses a text fold (TextFold, useTextFold, FoldToggle, useCutOff) not gated by
 *    CardTextFolds, or anything but TopThread.tsx turns the folds on;
 *  - a CSS rule cuts a card's words (a max height, a hidden or scrolling overflow, a line clamp)
 *    outside the folding box ([data-text-fold], .org-thread-fold, .is-folded / .is-whole) or the
 *    card above a chat;
 *  - a container that holds thread cards (enumerated from the class names of the files that draw
 *    them) clips its content: a max height or a hidden overflow with no scroll of its own.
 * The browser flow is tests/e2e/browser/thread-card-reachable.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB = path.join(ROOT, 'web/src')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(tsx?|css)$/.test(e.name) ? [`${dir}/${e.name}`] : []))
const files = walk('web/src')
const sources = files.filter((f) => /\.tsx?$/.test(f))
const styles = files.filter((f) => f.endsWith('.css'))

/** The files that draw a thread card or its words: the card kinds and every file using the card's word parts. */
const CARD_PARTS = /from '\.\/(thread-card-text|thread-reply-card|thread-reply-entries|thread-reply-body|thread-card-boxes|PoppedThreadCard|MergedThreadRow)'|<ThreadItem\b|<ThreadCard\b|<PoppedThreadCard\b/
const PART_FILES = ['thread-card-text.tsx', 'thread-reply-card.tsx', 'thread-reply-entries.tsx', 'thread-reply-body.tsx', 'thread-card-boxes.tsx'].map((f) => `${ORG}/${f}`)
const cardFiles = [...new Set([...PART_FILES, ...sources.filter((f) => CARD_PARTS.test(read(f)) || /data-testid="org-thread"/.test(read(f)))])]
const FOLD_USE = /\b(TextFold|useTextFold|FoldToggle|useCutOff|useHiddenLines)\b/

/** CSS rules as [selector, body], comments dropped, nested at-rules flattened. */
function rules(css: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const re = /([^{}]+)\{([^{}]*)\}/g
  for (let m = re.exec(text); m; m = re.exec(text)) out.push([m[1].trim().replace(/^@[^{]*$/, ''), m[2]])
  return out
}
const MAX_HEIGHT = /max-height\s*:(?!\s*none)/
const cuts = (body: string) => MAX_HEIGHT.test(body) || /overflow(-y)?\s*:\s*(hidden|clip|auto|scroll)/.test(body) || /line-clamp\s*:\s*\d/.test(body)
/** A selector list split at its top-level commas (never inside :is(), :where(), :has()). */
function selectors(list: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of list) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}
/** The last compound of a selector: the element the rule styles. */
const lastCompound = (sel: string): string => {
  let depth = 0
  let start = 0
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (depth === 0 && /[\s>+~]/.test(ch)) start = i + 1
  }
  return sel.slice(start)
}
/** A selector inside the folding box or the card above a chat: where folds are kept. */
const FOLD_SCOPE = /\[data-text-fold\]|\.org-thread-fold\b|\.is-folded\b|\.is-whole\b|\.top-thread|\.session-top\b/
/** The empty field that stands ready under a decision he answered: it holds none, and shows at the first that comes. */
const FIELD_UNSEEN = ['.org-thread-box-reply[data-ready][data-stays]']
/** The words he just sent, standing in the field he wrote them in, at its height, so nothing under his Send moves: longer ones end in "Show all", which draws them whole there (components/org/sent-whole.tsx). */
const SENT_IN_FIELD = ['.org-thread.is-keys-below .org-thread-box-sent', '.org-thread.is-keys-below .org-thread-box-sent > .org-thread-box-sent-words', '.is-by-time .org-thread-box-sent > .org-thread-box-sent-words']
/** His own words over an answer he has not read, on the lighter card: one line, and a press on them opens them (components/org/thread-light-words.tsx LightSaid). */
const HIS_OVER_UNREAD = ['.org-request-mine.is-short .org-thread-words']
/** On a narrow list the name of a card, which stays pinned while he scrolls: two lines, then an ellipsis (2026-12-26: a name of three lines took a phone's page). A name, never his or the node's words. */
const NAME_ON_NARROW = ['.org-thread.is-keys-below :is(.org-thread-head, .ask-card-question) > .org-thread-title:not(.is-renamed-here)',
  // The same pinned name on the card that floats over a chat in a low window: half of what he sees holds its choices and his field too (land-on-decision.ts data-tight).
  '.top-row-float[data-tight] .org-thread.is-keys-below > .org-thread-head > .org-thread-title']

describe('an open thread card shows its words whole', () => {
  it('finds the files that draw a card', () => {
    expect(cardFiles).toEqual(expect.arrayContaining([`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`, `${ORG}/TopThread.tsx`, `${ORG}/thread-card-text.tsx`, `${ORG}/thread-reply-card.tsx`, `${ORG}/thread-reply-entries.tsx`]))
  })

  it('a card\'s words fold only where CardTextFolds is on, and only the card above a chat turns it on', () => {
    for (const f of cardFiles) {
      const src = read(f)
      if (!FOLD_USE.test(src)) continue
      // The two parts that keep a fold for the card above a chat: each reads CardTextFolds first.
      expect([`${ORG}/thread-card-text.tsx`, `${ORG}/thread-reply-card.tsx`], `${f} folds a card's words`).toContain(f)
      expect(src, `${f}: its fold is gated by CardTextFolds`).toMatch(/if \(!useContext\(CardTextFolds\)\) (return|\{)|const folds = useContext\(CardTextFolds\);[\s\S]*?if \(!folds\) (return|\{)/)
    }
    const providers = sources.filter((f) => /<CardTextFolds\.Provider value(?!=\{false\})/.test(read(f)))
    // The card above a chat, with Threads on and with them off: there only where it stands above a chat, in a list it is whole.
    expect([...providers].sort()).toEqual([`${ORG}/ThreadAskCard.tsx`, `${ORG}/TopThread.tsx`])
    expect(read(`${ORG}/ThreadAskCard.tsx`)).toMatch(/const above = !!onClose;[\s\S]*<CardTextFolds\.Provider value=\{above\}>/)
    // The words drawn whole carry no fold mark and no toggle.
    const words = read(`${ORG}/thread-card-text.tsx`)
    expect(words).toMatch(/if \(!useContext\(CardTextFolds\)\) return <div className=\{className\} data-testid=\{testId\}>\{children\}<\/div>;/)
    const desc = read(`${ORG}/thread-reply-card.tsx`)
    const whole = desc.slice(desc.indexOf('export function ThreadReplyDescription('), desc.indexOf('function FoldedDescription('))
    expect(whole).toMatch(/<div className="org-thread-desc" data-testid="org-thread-desc">/)
    expect(whole).not.toMatch(/data-text-fold|FOLD_LABELS|DisclosureButton/)
  })

  it('no CSS rule cuts a card\'s words outside the folding box or the card above a chat', () => {
    const WORDS = /\.org-thread-(desc|summary|reply|answer-body|answer|words|words-fold|said|entries|entry|exchange|conversation|unread|message|boxes|boxes-ground|box|bubble|q)\b/
    const bad: string[] = []
    for (const f of styles) {
      for (const [sel, body] of rules(read(f))) {
        if (!sel || !cuts(body)) continue
        for (const one of selectors(sel)) {
          // The words' own box: its last compound names a word class.
          if (WORDS.test(lastCompound(one)) && !FOLD_SCOPE.test(one) && ![...SENT_IN_FIELD, ...FIELD_UNSEEN, ...HIS_OVER_UNREAD].includes(one)) bad.push(`${f}: ${one}`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('no container of thread cards clips what it holds without a scroll of its own', () => {
    // The class names of the elements in the files that lay the cards out (the lists, the groups, the views).
    const LAYOUT = [`${ORG}/OrgThreads.tsx`, `${ORG}/OrgThreadsByState.tsx`, `${ORG}/OrgThreadsWatching.tsx`, `${ORG}/ThreadTriageGroup.tsx`, 'web/src/components/sessions/ThreadsOnlyView.tsx', `${ORG}/OrgTaskRail.tsx`]
    for (const f of LAYOUT) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true)
    const classes = new Set<string>()
    for (const f of LAYOUT) for (const m of read(f).matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)) {
      for (const c of (m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) if (/^(org-thread|org-threads|threads-only|org-rail)/.test(c)) classes.add(c)
    }
    expect(classes.has('org-thread-list')).toBe(true)
    expect(classes.has('threads-only-view')).toBe(true)
    const bad: string[] = []
    for (const f of styles) {
      for (const [sel, body] of rules(read(f))) {
        if (!sel) continue
        const clips = MAX_HEIGHT.test(body) || /overflow(-y)?\s*:\s*(hidden|clip)/.test(body)
        // A scroll of its own, or a one-line cut with an ellipsis (a time, a name: metadata, never a container).
        if (!clips || /overflow(-y)?\s*:\s*(auto|scroll)/.test(body) || /text-overflow\s*:\s*ellipsis|white-space\s*:\s*(pre|nowrap)\b/.test(body)) continue
        for (const one of selectors(sel)) {
          const named = [...lastCompound(one).matchAll(/\.([\w-]+)/g)].map((m) => m[1])
          if (named.some((c) => classes.has(c)) && !FOLD_SCOPE.test(one) && !NAME_ON_NARROW.includes(one)) bad.push(`${f}: ${one}`)
        }
      }
    }
    expect(bad).toEqual([])
  })
})
