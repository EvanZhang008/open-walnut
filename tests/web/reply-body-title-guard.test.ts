/**
 * A card's reply body never says the card's title again (web/src/components/org/thread-tldr.ts
 * bodyWithoutTitle: a block is left out only when its words ARE the title's, stricter than the head
 * line's tldrSaid, review r1: that rule cut real answers to a question title). 2026-12-18,
 * QA on the user's data: three threads a task opened (answered, pending, closed) drew their title in
 * the head and then again as the first paragraph of the reply, the opener having started with it.
 * The user's rule: the title is never shown twice on a card; nothing is read twice.
 *
 * Every surface hands its body to the one rule (no second copy of it): the cases run through the rule,
 * and SURFACES reads each surface's drawing, so one that stops handing its body over fails: the
 * Threads list card (its rows, boxes and live words through ThreadReplyDescription; its summary and
 * stand-in; its unread and conversation rows through Answer), the popped card (its rows, and its
 * summary), the chat card (its words, full, folded and light) and the request view (its reply through
 * Answer, its earlier replies). The browser step is tests/e2e/browser/thread-card-headline.spec.ts
 * (titleLeaves: a task-opened card draws its title once).
 *
 * Fails when the rule draws the title again (a first paragraph that is the title, a heading equal to
 * it, one reworded only in case and punctuation, a bold first line), when it takes out a body that
 * only names the title in a longer sentence, a list, a quote or code, an answer that rewords a question
 * title, a paragraph that goes on past a cut title, or a soft-wrapped first line, when a body that was only the
 * title leaves anything to draw; and when a surface draws its body without the rule (the wiring
 * below). Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bodyWithoutTitle } from '../../web/src/components/org/thread-tldr'

const ROOT = path.resolve(__dirname, '../..')
const code = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')

const TITLE = 'Mulch the rose beds before the frost'
const REST = 'The bark came on Friday, four bags. Two went under the climbing roses.'

/** The reader's own check: the body's paragraphs, case and marks aside, none of them the title. */
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).join(' ')
const saysTitleAlone = (body: string) => [...body.split(/\n\s*\n/), ...body.split('\n')].map(words).includes(words(TITLE))

/** Bodies that say the title as a block of their own: drawn without it, the rest as it was. */
const SAYS: { kind: string; body: string; left: string }[] = [
  { kind: 'its first paragraph is the title', body: `${TITLE}\n\n${REST}`, left: REST },
  { kind: 'a heading equal to the title', body: `## ${TITLE}\n\n${REST}`, left: REST },
  { kind: 'a heading glued to its words', body: `# ${TITLE}\n${REST}`, left: REST },
  { kind: 'the title reworded only in case and punctuation', body: `MULCH the rose-beds, before the frost!\n\n${REST}`, left: REST },
  { kind: 'a bold first line over its words', body: `**${TITLE}**\n${REST}`, left: REST },
  { kind: 'a lone first line ending in a full stop', body: `${TITLE}.\n${REST}`, left: REST },
  { kind: 'the title again after the words', body: `${REST}\n\n**${TITLE}**`, left: REST },
  { kind: 'blank lines before the title', body: `\n\n${TITLE}\n\n\n${REST}\n`, left: REST },
  { kind: 'the title with filler around it', body: `So, mulch the rose beds before the frost?\n\n${REST}`, left: REST },
  { kind: 'only the title', body: TITLE, left: '' },
  { kind: 'only the title, bold, with blank lines', body: `\n**${TITLE}**\n\n`, left: '' },
]

/** Bodies that keep every word: they only name the title, or it sits in a list, a quote or code. */
const KEEPS: { kind: string; body: string }[] = [
  { kind: 'a longer sentence that names the title', body: `We should mulch the rose beds before the frost, and the tulips too.\n\n${REST}` },
  { kind: 'the title inside a longer first line', body: `Mulch the rose beds before the frost: two bags are left.\n${REST}` },
  { kind: 'a list item that is the title', body: `- ${TITLE}\n- Cover the dahlias` },
  { kind: 'a numbered item that is the title', body: `1. ${TITLE}\n2. Cover the dahlias` },
  { kind: 'a quote of the title', body: `> ${TITLE}\n\nDone on Saturday.` },
  { kind: 'code that holds the title', body: `\`\`\`\n${TITLE}\n\`\`\`\n\n${REST}` },
  { kind: 'a second line that is the title, under a first that is not', body: `${REST}\n${TITLE}` },
  { kind: 'a short word the title happens to use', body: 'Frost.\n\nIt came on Tuesday night.' },
  { kind: 'no title at all', body: REST },
]

/** Each surface, the file that draws it, and its drawing as it hands its body to the rule. */
const SURFACES: { surface: string; file: string; wired: RegExp[] }[] = [
  { surface: 'the Threads list card, its rows, boxes and live words (ThreadReplyDescription)', file: 'web/src/components/org/thread-reply-card.tsx',
    wired: [/function ThreadReplyDescription\(\{ text: given, title, source, writing = false \}: \{ text: string; title: string \| null;/, /const text = bodyWithoutHead\(bodyWithoutTitle\(given, title\), writing \? null : head\);/, /if \(given\.trim\(\) && !text\.trim\(\)\) return null;/] },
  { surface: 'the Threads list card, its unread and conversation rows, the request view reply (Answer)', file: 'web/src/components/org/thread-card-text.tsx',
    wired: [/title: string \| null;/, /bodyWithoutTitle\(stripTurnMarker\(stripQuestionTag\(text\)\), title\)/, /\{body\.trim\(\) && <Fold className="org-thread-answer-body"/] },
  { surface: 'the Threads list card, its summary and stand-in', file: 'web/src/components/org/OrgThreads.tsx',
    wired: [/const summaryShown = standInFrom \? plainLine\(bodyWithoutTitle\(standInFrom, t\.title\)\) : bodyWithoutTitle\(card\.summary\.text, t\.title\);/, /const summaryDrawn = bodyWithoutHead\(summaryShown, headLine\);/, /\{summaryShown\.trim\(\) && <CardWords testId="org-thread-reply"><AgentText text=\{summaryDrawn\}/, /<AgentText text=\{summaryDrawn\} compact pictures shortLinks \{\.\.\.threadStandInSource/] },
  { surface: 'the popped card, its summary', file: 'web/src/components/org/PoppedThreadCard.tsx',
    wired: [/const detailShown = detail \? bodyWithoutTitle\(detail, t\.title\) : detail;/, /const detailDrawn = detailShown \? bodyWithoutHead\(detailShown, headLine\) : detailShown;/, /text=\{detailDrawn \?\? ''\} shortLinks testId="org-thread-popped-summary"/] },
  { surface: 'the chat card, its words full, folded and light', file: 'web/src/components/sessions/chat-thread-card.tsx',
    wired: [/const shown = bodyWithoutTitle\(words, title\);/, /const drawnWords = useMemo\(\(\) => bodyWithoutHead\(shown, headLine\), \[shown, headLine\]\);/, /<LightRowTail words=\{drawnWords\}/] },
  { surface: 'the request view, its earlier replies', file: 'web/src/components/org/request-view-cards.tsx',
    wired: [/const said = bodyWithoutTitle\(r\.text, e\.t\.title\);/] },
]

describe('the rule: a reply body never says its title again', () => {
  for (const c of SAYS) {
    it(`${c.kind}: left out, the rest as it was`, () => {
      const out = bodyWithoutTitle(c.body, TITLE)
      expect(out).toBe(c.left)
      expect(saysTitleAlone(out), out).toBe(false)
    })
  }
  for (const c of KEEPS) {
    it(`${c.kind}: kept whole`, () => {
      expect(bodyWithoutTitle(c.body, TITLE)).toBe(c.body)
    })
  }
  it('with no title it draws the body as it is', () => {
    for (const t of [null, undefined, '', '  ']) expect(bodyWithoutTitle(`${TITLE}\n\n${REST}`, t)).toBe(`${TITLE}\n\n${REST}`)
  })
  it('a title cut short says the words before its cut', () => {
    expect(bodyWithoutTitle(`Mulch the rose beds\n\n${REST}`, 'Mulch the rose beds befo…')).toBe(REST)
    expect(bodyWithoutTitle(`Mulch the rose beds before\n\n${REST}`, 'Mulch the rose beds befo…')).toBe(REST)
  })
  // Review r1 of 2026-12-18: the head line's looser rule (a reworded question, a cut title's prefix, a
  // soft-wrapped first line) cut real answers. Each keeps every word under its own title.
  const QUESTION = 'Should we move the tomatoes to the south bed?'
  const CUT = 'Order compost for the raised bed…'
  const MORE: { kind: string; title: string; body: string }[] = [
    { kind: 'a No answer that rewords a question title', title: QUESTION, body: 'No, do not move the tomatoes to the south bed.\n\nThe north bed gets more sun.' },
    { kind: 'a Yes answer that rewords a question title', title: QUESTION, body: 'Yes, move the tomatoes to the south bed this week.' },
    { kind: 'a paragraph that goes on past a cut title', title: CUT, body: 'Order compost for the raised bed before Friday and cancel the mulch delivery.' },
    { kind: 'a first line soft-wrapped into a longer sentence', title: 'Order compost for the raised bed', body: 'Order compost for the raised bed\nbecause the soil is thin.' },
  ]
  for (const c of MORE) {
    it(`${c.kind}: kept whole`, () => {
      expect(bodyWithoutTitle(c.body, c.title)).toBe(c.body)
    })
  }
  it('the question title itself, and the cut title itself, are still left out', () => {
    expect(bodyWithoutTitle(`${QUESTION}\n\nThe north bed gets more sun.`, QUESTION)).toBe('The north bed gets more sun.')
    expect(bodyWithoutTitle('Order compost for the raised bed\n\nTwo bags by Friday.', CUT)).toBe('Two bags by Friday.')
  })
})

describe('every surface that draws a reply body under a title draws it through the rule', () => {
  for (const s of SURFACES) {
    it(s.surface, () => {
      const src = code(s.file)
      for (const w of s.wired) expect(src, `${s.file} draws its body through bodyWithoutTitle: ${w}`).toMatch(w)
    })
  }

  it('every ThreadReplyDescription and every Answer is handed the title it is drawn under', () => {
    const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx$/.test(e.name) ? [`${dir}/${e.name}`] : []))
    const missing: string[] = []
    let seen = 0
    for (const f of walk('web/src')) {
      const src = code(f)
      // Each tag to its own end (`/>`), an arrow's `=>` inside a prop kept; every opening tag is read.
      const tags = [...src.matchAll(/<(?:ThreadReplyDescription|Answer)\s(?:[^/]|\/(?!>))*?\/>/g)].map((m) => m[0])
      expect(tags.length, `${f}: every tag read to its end`).toBe(src.match(/<(?:ThreadReplyDescription|Answer)\s/g)?.length ?? 0)
      seen += tags.length
      for (const tag of tags) if (!/\stitle=\{/.test(tag)) missing.push(`${f}: ${tag.slice(0, 120)}`)
    }
    expect(seen).toBeGreaterThanOrEqual(7)
    expect(missing).toEqual([])
  })

  it('the chat card draws no raw words under its title', () => {
    const src = code('web/src/components/sessions/chat-thread-card.tsx')
    expect(src.match(/<RichMarkdown text=\{drawnWords\}/g)?.length).toBe(2)
    expect(src).not.toMatch(/<RichMarkdown text=\{words\}/)
    expect(src).not.toMatch(/<LightRowTail words=\{words\}/)
  })

  it('the Threads list card and the request view draw no raw summary or earlier reply', () => {
    expect(code('web/src/components/org/OrgThreads.tsx')).not.toMatch(/<AgentText text=\{card\.summary\.text\}/)
    expect(code('web/src/components/org/request-view-cards.tsx')).not.toMatch(/<AgentText text=\{r\.text\}/)
    expect(code('web/src/components/org/PoppedThreadCard.tsx')).not.toMatch(/text=\{detail\} shortLinks testId="org-thread-popped-summary"/)
  })
})
