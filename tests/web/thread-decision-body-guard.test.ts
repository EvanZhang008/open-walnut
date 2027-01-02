/**
 * A card whose body is its ask is all boxes, like any boxed card: a follow-up's answer drawn flat
 * under a pending decision would never leave the card, and an update box must keep its box, its field
 * and its Acknowledge when the thread asks for a decision. The class, read from the source (comments
 * and strings blanked through tests/helpers/source-literals.ts):
 *
 *  1. every body kind of the thread card (OrgThreads.tsx ThreadCard: a flag read from the thread's
 *     ask, letter, Board choice, task ask, held ask or acknowledgement) is listed here with where a
 *     follow-up's answer is drawn on it; a new kind fails until it is listed;
 *  2. the boxes of every kind but the acknowledged card keep their entries (turning into a decision
 *     changes no box), and a card holding its task's ask draws the boxes of the thread as stored
 *     (storedOfHeld), in both the list's card and the task-below card (PoppedThreadCard.tsx);
 *  3. every flat draw of the node's words on those cards is listed with why it is no follow-up's
 *     answer, and the held summary is drawn flat only on a card without boxes;
 *  4. every draw of the reader's message on a card goes through hisWords (thread-card-text.tsx), so
 *     an answer to the card's own ask never shows the frame the session reads;
 *  5. every decision body kind of a boxed card is drawn by the one decision box
 *     (thread-decision-box.tsx): its question, description, choices and own
 *     field in one box, the card's tools outside it; every surface that draws a card's boxes is found
 *     from the source and passes the decision its parts, and nothing else draws a decision box;
 *  6. every reader of the held ask's detail is listed (a new surface that reads it on its own fails),
 *     and every condition that gates a box's own field is listed term by term (a new one fails).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments, blankCommentsAndLiterals } from '../helpers/source-literals.js'
import { THREAD_STATES } from '../../src/core/org/threads-model'
import { takesBoxInput } from '../../src/core/org/thread-box-follow-up'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** `src` with comments and every string, template and pattern blanked: the code alone, indexes kept. */
function codeAlone(src: string): string {
  return blankCommentsAndLiterals(src)
}

/** The text of `function <name>(` up to its closing brace at the start of a line. */
function fnBody(src: string, name: string): string {
  const from = src.search(new RegExp(`function ${name}[<(]`))
  expect(from, `function ${name} in the source`).toBeGreaterThanOrEqual(0)
  const end = src.indexOf('\n}\n', from)
  return src.slice(from, end < 0 ? undefined : end)
}

const CARD = 'web/src/components/org/OrgThreads.tsx'
const POPPED = 'web/src/components/org/PoppedThreadCard.tsx'
const DECISION = 'web/src/components/org/thread-card-decision.tsx'
const ORG_DIR = 'web/src/components/org'
/** Every source file under web/src. */
function webFiles(dir = 'web/src', out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) webFiles(p, out)
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}
/** The `&&` terms of `const <name> = ...;` in `code` (code alone), trimmed. */
function termsOf(code: string, name: string): string[] {
  const m = code.match(new RegExp(`const ${name} = ([^;]*);`))
  expect(m, `const ${name}`).toBeTruthy()
  return m![1]!.split('&&').map((x) => x.trim())
}

/** The decision body kinds, read from the source. */
const DECISION_KINDS_OF = (src: string): string[] => src.match(/export const DECISION_KINDS = \[([^\]]*)\]/)?.[1]?.match(/'(\w+)'/g)?.map((x) => x.slice(1, -1)) ?? []

/** Each body kind of the thread card: where a follow-up's answer is drawn on it, before and after 2026-12-07. */
const KINDS: Record<string, string> = {
  asked: 'decided in a task: its boxes as in review (its entries were dropped before, so an update box vanished)',
  letter: 'a letter decision: its boxes as any boxed card; the letter\'s answer takes the card\'s one field\'s words (card-field-slot.ts), no box draws a field',
  choice: 'a Board choice: its boxes as any boxed card, the choice\'s answer the card\'s one place',
  held: 'his task\'s ask: the boxes of the thread as stored (storedOfHeld), the summary there or once above the choices (heldDecisionOf); before, the summary was drawn flat under the field and its entries dropped',
  needs: 'a one-card decision with no held ask: the decision box by when it was asked, its question, description, choices and own field (2026-12-08, card V and round 2), the other boxes as they were; asked after its summary (askedAfterSummary), no box changes',
  replyAfterAck: 'a reply after his Acknowledge: drawn with its own Acknowledge as any boxed card (not a body of its own)',
  known: 'acknowledged: over for him; his Acknowledge read its boxes, which go behind Earlier',
}

describe('a card whose body is its ask is all boxes', () => {
  const src = read(CARD)
  const card = fnBody(codeAlone(src), 'ThreadCard')
  const raw = fnBody(src, 'ThreadCard')

  it('every body kind of the thread card is listed with where a follow-up\'s answer is drawn', () => {
    const kinds = [...card.matchAll(/^\s+const (\w+) = [^\n]*(?:t\.heldAsk|t\.askedIn|t\.letter|t\.choice|\b(?:useA|a)nswers\w+\(|knownHere\(|(?:t|asks)\.state === )/gm)].map((m) => m[1]!)
    expect(kinds.sort()).toEqual(Object.keys(KINDS).sort())
  })

  it('only the acknowledged card drops its entries; a held card draws the thread as stored', () => {
    const boxCard = raw.match(/const boxCard = useMemo\(\(\) => \(([^\n]*)\), \[/)
    expect(boxCard, 'the boxCard memo').toBeTruthy()
    const dropped = boxCard![1]!.split('?')[0]!
    // Words he sends from its foot come back in a Request until its thread is read again (foot-sent.ts), on an acknowledged card too.
    expect(dropped.trim()).toBe('known && !justSaid')
    // The rows thread is the stored one with only the answer being written filed in it (card-live-thread.ts).
    // What he just sent from the foot is filed in it as the reload will (useFootSent), nothing else.
    expect(raw).toMatch(/const boxThread = useFootSent\(storedThread, fieldSlot\.sent\)/)
    expect(raw).toMatch(/const storedThread = useMemo\(\(\) => \(held \? storedOfHeld\(rows\?\.t \?\? t, heldWords\?\.boxReply \?\? null\) : rows\?\.t \?\? t\)/)
    // Every boxes call of the card reads the stored thread.
    const calls = [...raw.matchAll(/useCardBoxes\((\w+),/g)].map((m) => m[1])
    expect(calls).toEqual(['boxThread'])
    // Every decision but the thread's own is asked after its boxes: it changes none of them (the own one: askedAfterSummary).
    expect(raw).toMatch(/decisionKind \? \(decisionKind === 'needs' \? true : 'after'\) : false/)
  })

  it('the task-below card holding its task\'s ask draws the boxes of the thread as stored too', () => {
    const popped = read(POPPED)
    expect(popped).toMatch(/const boxThread = useFootSent\(storedThread, inPlace\)/)
    expect(popped).toMatch(/const storedThread = useMemo\(\(\) => \(t\.heldAsk \? storedOfHeld\(t, heldWords\?\.boxReply \?\? null\) : t\)/)
    expect([...popped.matchAll(/useCardBoxes\((\w+),/g)].map((m) => m[1])).toEqual(['boxThread'])
  })

  it('every flat draw of the node\'s words on these cards is listed with why it is no follow-up\'s answer', () => {
    const FLAT: Record<string, string> = {
      [`${CARD} org-thread-held-said`]: 'what the node said beside the held ask, on a card without boxes: no box is drawn there to hold it',
      [`${CARD} org-thread-held-question`]: 'the held ask\'s question and detail, while its item is a step behind, on a card without boxes: the ask, never an answer',
      [`${CARD} org-thread-reply card.summary`]: 'the summary of a card without its reply-is-card body: no boxes are drawn there',
      [`${CARD} org-thread-reply is-stand-in`]: 'Walnut\'s stand-in words while the node wrote none: no boxes are drawn there',
      [`${POPPED} org-thread-popped-ask`]: 'the task-below card\'s question: its question line, or the question in its decision box',
      [`${POPPED} org-thread-popped-summary detail`]: 'the summary of a card without boxes; holding an ask, its background once (heldDecisionOf)',
      [`${DECISION} org-thread-decision-ask`]: 'the decision box\'s question line where the title does not say it: the ask itself',
    }
    const seen: string[] = []
    for (const [file, body] of [[CARD, raw], [POPPED, read(POPPED)], [DECISION, read(DECISION)]] as const) {
      for (const m of body.matchAll(/<(?:CardWords|AgentText)\b[^\n]*/g)) {
        const line = m[0]
        // An AgentText inside a CardWords is that one draw.
        const before = body.slice(0, m.index!)
        if (line.startsWith('<AgentText') && before.split('<CardWords').length > before.split('</CardWords>').length) continue
        const id = line.match(/testId="([\w-]+)"/)?.[1] ?? '(no test id)'
        const what = id === 'org-thread-reply' ? (line.includes('heldReply') ? 'heldReply' : line.includes('is-stand-in') ? 'is-stand-in' : 'card.summary')
          : id === 'org-thread-popped-summary' ? (line.includes('heldWords.detail') ? 'more' : 'detail') : ''
        seen.push(`${file} ${id}${what ? ` ${what}` : ''}`)
      }
    }
    expect([...new Set(seen)].sort()).toEqual(Object.keys(FLAT).sort())
    // Nothing of the decision is drawn under its field: the held summary is its background (above the
    // choices, heldDecisionOf) or a box, never a flat block after the ask.
    expect(raw).not.toMatch(/heldReply|held\.reply/)
    expect(raw).toMatch(/background=\{heldWords\?\.detail \?\? null\}/)
    // The task-below card picks its description by the same helper: holding an ask, never its summary flat.
    const popped = read(POPPED)
    expect(popped).toMatch(/const heldWords = useMemo\(\(\) => \(t\.heldAsk \? heldDecisionOf\(t, t\.heldAsk\.ask\) : null\)/)
    expect(popped).toMatch(/const detail = heldWords \? heldWords\.detail : t\.reply;/)
  })
})

describe('the server takes a box\'s words in every open state; the card draws one field', () => {
  // 2026-12-07: the server refusing a box on a card in needs was a defect; it never comes back by any door.
  // Since 2026-12-19 a card has a single usable reply field: the card draws ONE field, on a decision
  // card the decision's own; a box's words already typed or sent keep filing to their box.
  it('every open state of a thread takes box input, a card waiting on his decision among them', () => {
    for (const state of THREAD_STATES) expect(takesBoxInput({ state }), state).toBe(true)
    expect(takesBoxInput({ state: 'needs', closed: { at: 'x' } })).toBe(false)
  })
  it('every condition that gates a box\'s own field is listed term by term: a new one fails', () => {
    // Each term and why it may refuse a field; a term that reads the card's state, its decision or
    // its kind is none of these (review C5).
    // Comments blanked, strings kept: the switch's name is a term.
    const card = blankComments(read(CARD))
    const boxes = blankComments(read(`${ORG_DIR}/thread-card-boxes.tsx`))
    expect(termsOf(card, 'boxInput')).toEqual(['boxInputOn', 'takesBoxInput(t)']) // the server's rule: an open thread (below)
    expect(termsOf(card, 'boxInputOn')).toEqual([
      "useExperimental('threads_box_input')", // the switch
      'boxed', // only a card drawn as boxes has boxes
      '!!onFollowUp', // a list that takes no words (read only)
    ])
    // On, the card's one field at its end (thread-card-field.tsx); the card's own in the actions row only off.
    expect(card).toMatch(/onFollowUp && !letter && !boxInput \?/)
    // A box draws its field by the one rule (drawsBoxField): not behind Earlier, not the new words alone of a box held above
    // the box he pressed in (its picture draws the field: thread-box-held-above.ts newPartOf), a kind that takes one (BOX_INPUT),
    // and stored: a message this page drew before its save (`local-`) has no name the server knows yet.
    const model = codeAlone(read(`${ORG_DIR}/thread-card-boxes-model.ts`))
    expect(fnBody(model, 'drawsBoxField').match(/return ([^;]*);/)?.[1]?.split('&&').map((x) => x.trim())).toEqual(['!earlier', '!b.part', 'BOX_INPUT[b.kind] === true', 'filed(b)'])
    // A send from the card's one field with no open decision: the newest live box that takes words (drawsBoxField).
    expect(fnBody(model, 'replyBoxOf')).toMatch(/return b\.open\.filter\(\(x\) => drawsBoxField\(x\)\)\.at\(-1\) \?\? null;/)
    // No box draws a field; every decision kind draws the card's one field in the one place after its boxes (card-field-slot.ts takes its words).
    expect(boxes).not.toMatch(/<FollowUp |<BoxField /)
    expect(blankComments(read(`${ORG_DIR}/thread-card-decision.tsx`))).toMatch(/<ThreadCardBoxes [^\n]*\/>\s*\{field\}\s*\{foot\}/)
  })
  it('no server door refuses a box by the card\'s state or its decision; the drawing reads only whether a decision box is there', () => {
    const code = codeAlone(read('src/core/org/thread-box-follow-up.ts'))
    expect(fnBody(code, 'takesBoxInput').match(/return [^;]*;/)?.[0]).toBe('return !t.closed;')
    const model = codeAlone(read(`${ORG_DIR}/thread-card-boxes-model.ts`))
    expect(fnBody(model, 'replyBoxOf')).not.toMatch(/decision/)
    const server = codeAlone(read('src/core/org/threads-model.ts')).match(/const box = inBox[^;]*;/)?.[0] ?? ''
    expect(server, 'the server keeps a box').toMatch(/takesBoxInput\(named\)/)
    expect(server).not.toMatch(/needs|decision|keepsDecision/)
  })
})

describe('every decision is one box: its question, description, choices and own field, the tools outside (round 2, B1)', () => {
  const decision = read(DECISION)
  const raw = fnBody(read(CARD), 'ThreadCard')
  it('every decision body kind of a boxed card is drawn through the one decision box', () => {
    const kinds = decision.match(/export const DECISION_KINDS = \[([^\]]*)\]/)?.[1]?.match(/'(\w+)'/g)?.map((x) => x.slice(1, -1)) ?? []
    expect(kinds.sort()).toEqual(['behind', 'choice', 'held', 'letter', 'needs'])
    const body = fnBody(decision, 'CardDecisionBoxes')
    // Each kind but the last (`needs`) has its own branch (held's is its ask card's parts); every one
    // of them ends in draw(), the one door to the boxes with the decision's parts, and so does a card
    // with no decision: one tree whatever the kind, so a change of kind mounts no box anew (2026-12-17).
    const branches = [...body.matchAll(/(?:if \(|useAskCardParts\()kind === '(\w+)'/g)].map((m) => m[1]!)
    expect([...branches, 'needs'].sort()).toEqual(kinds)
    expect(body.match(/return draw\(/g)?.length, 'every branch, held and no decision among them, returns draw()').toBe(kinds.length + 1)
    expect(body).toMatch(/const ask = useAskCardParts\(kind === 'held' /)
    expect(body).toMatch(/if \(ask && held\) \{\s*return draw\(/)
    expect(body).toMatch(/if \(!kind\) return draw\(\);/)
    expect(body, 'no ask card around the boxes: its parts only').not.toMatch(/<AskCard\b/)
    // draw() is the one ThreadCardBoxes there, and passes the decision its parts.
    expect([...body.matchAll(/<ThreadCardBoxes [^>]*>/g)].map((m) => m[0])).toEqual([expect.stringMatching(/\{\.\.\.\(parts \? \{ decision: parts \} : \{\}\)\}/)])
    // The boxes draw every decision row through DecisionRow, and it draws the one DecisionBox (`over`: the answer given before it, a row of its own).
    const boxesSrc = read(`${ORG_DIR}/thread-card-boxes.tsx`)
    expect(fnBody(boxesSrc, 'BoxesGround')).toMatch(/b\.kind === 'decision'\s*\?\s*<DecisionRow /)
    expect(fnBody(boxesSrc, 'DecisionRow')).toMatch(/\{over\}<DecisionBox /)
    // Its foot's time is when the decision was asked; `asked` is the time of the reader's own message, which would misstate the decision's age.
    // A snoozed one on the lighter card says until when in its status, the one time in that row.
    expect(fnBody(boxesSrc, 'DecisionRow')).toMatch(/when=\{light && !answered && snooze\?\.waits \? status : !\(b\.saidAt \?\? b\.at\) \? undefined : light \? <LightTime at=\{b\.saidAt \?\? b\.at\} now=\{now\} \/> : clock\(b\.saidAt \?\? b\.at, now\)\}/)
    expect(fnBody(boxesSrc, 'DecisionRow')).not.toMatch(/\bb\.asked\b/)
    // The words the box says, or the summary when its parts say nothing (C4): the model decides (boxesWithDecision).
    expect(body).toMatch(/boxes=\{parts \? boxesWithDecision\(boxes, parts, said\) : boxes\}/)
    // The node's card: a boxed decision card draws CardDecisionBoxes; its own foot holds the tools alone.
    expect(raw).toMatch(/<CardDecisionBoxes kind=\{decisionKind\} /)
    expect(raw, 'a boxed card draws its boxes through CardDecisionBoxes alone, with a decision or without').not.toMatch(/<ThreadCardBoxes\b/)
    expect(raw).toMatch(/<NeedsAnswer [^>]*options=\{!boxed\} field=\{!boxed\}/)
  })
  it('every decision body kind keeps the foot of every card: Snooze, Watch and the menu (review P3)', () => {
    // 2026-12-08: a card turning into a held ask kept only the ask's Snooze; Watch and the menu went.
    // Trunk's held card reused the ask card's tool row (96573046e8) with no reason given to drop them.
    // Comments blanked, strings kept: the Watch button is found by its class.
    const answer = blankComments(read(`${ORG_DIR}/thread-card-answer.tsx`))
    const tools = fnBody(answer, 'ThreadTools')
    // The thread's tools: its Snooze unless the card's Snooze is the ask's, the Watch eye, the menu.
    expect(tools).toMatch(/\{snooze && <OrgThreadSnooze/)
    expect(tools).toMatch(/<button[\s\S]*org-thread-watch-btn[\s\S]*state\.update\(t\.id, \{ watch: !watched \}\)/)
    expect(tools).toMatch(/<ThreadCardMenu t=\{t\} \/>/)
    // The ask card's tool row holds the ask's own Snooze.
    expect(read('web/src/components/actions/ActionNeeded.tsx')).toMatch(/tools: snooze \|\| pager \|\| tools \? <>\{tools\}\{pager\}\{snooze\}<\/> : undefined/)
    const decisionKinds = decision.match(/export const DECISION_KINDS = \[([^\]]*)\]/)?.[1]?.match(/'(\w+)'/g)?.map((x) => x.slice(1, -1)) ?? []
    // Where each kind's foot comes from, and the Snooze it holds.
    const FOOT: Record<string, string> = {
      held: 'the decision\'s held foot: the ask card\'s tools (the ask\'s Snooze) and the thread\'s Watch and menu',
      behind: 'NeedsAnswer: ThreadTools whole',
      needs: 'NeedsAnswer: ThreadTools whole',
      letter: 'NeedsAnswer: ThreadTools whole',
      choice: 'NeedsAnswer: ThreadTools whole',
    }
    expect(Object.keys(FOOT).sort()).toEqual([...decisionKinds].sort())
    // Every kind but held: the card draws NeedsAnswer, which draws ThreadTools with its own Snooze.
    expect(raw).toMatch(/\(boxed \? !!decisionKind && decisionKind !== 'held' : [^)]*\) && <NeedsAnswer /)
    const needs = fnBody(answer, 'NeedsAnswer')
    expect([...needs.matchAll(/<ThreadTools [^>]*\/>/g)].map((m) => m[0])).toEqual([expect.not.stringMatching(/snooze=/)])
    // Held: the card hands its decision the thread's tools without their Snooze, and the held foot
    // draws them after the ask's own tools.
    expect([...raw.matchAll(/threadTools=\{<ThreadTools ([^>]*)\/>\}/g)].map((m) => m[1]!.trim())).toEqual(['t={t} snoozed={snoozed} state={state} watched={watched} snooze={false}'])
    // The lighter card has them in its head's menu (thread-light-head.tsx), and only what the list gives the card in this row.
    expect(decision).toMatch(/data-testid="org-thread-held-foot"><span className="ask-card-tools">\{light \? askSlot\?\.tools : <>\{ask\.tools\}\{threadTools\}<\/>\}<\/span>/)
    const menu = read(`${ORG_DIR}/thread-light-head.tsx`)
    for (const key of ['snooze', 'watch']) expect(menu, key).toMatch(new RegExp(`key: '${key}'`))
  })
  it('every decision body kind draws its answer as the others do: options one per row, its field on its own row (review P6)', () => {
    // 2026-12-08: a Board choice's wrapper was not flattened into the answer row, so its options sat
    // side by side and its field was a short stub, where every other decision draws rows.
    const css = blankComments(read('web/src/components/actions/ask-card.css'))
    const flat = new Set([...css.matchAll(/\.ask-card-answer :is\(([^)]*)\) \{ display: contents; \}/g)].flatMap((m) => m[1]!.split(',').map((c) => c.trim().replace(/^\./, ''))))
    const body = fnBody(decision, 'CardDecisionBoxes')
    // The controls each kind hands its decision box, read from its branch.
    const controls: Record<string, string[]> = {
      held: ['OrgInlineAnswer'], // AskCard's controls: its answer (actions/ActionNeeded.tsx)
      behind: ['DecisionChoices'], needs: ['DecisionChoices'], // `choices`
      letter: [body.match(/kind === 'letter'\) return draw\(\{[^}]*controls: <(\w+) /)?.[1] ?? '(none)'],
      choice: [body.match(/kind === 'choice'\) return draw\(\{[^}]*controls: <(\w+) /)?.[1] ?? '(none)'],
    }
    expect(Object.keys(controls).sort()).toEqual([...DECISION_KINDS_OF(decision)].sort())
    expect(body).toMatch(/const choices = <DecisionChoices /)
    expect(read('web/src/components/actions/ActionNeeded.tsx')).toMatch(/<OrgInlineAnswer alert=/)
    // Each component's own wrappers, read from its source: every one is flattened into the row.
    const answer = read(`${ORG_DIR}/thread-card-answer.tsx`)
    const roots: Record<string, string[]> = {
      OrgInlineAnswer: [read(`${ORG_DIR}/OrgInlineAnswer.tsx`).match(/<div className="([\w-]+)" data-testid="org-answer-inline"/)?.[1] ?? '(none)'],
      // Its options (ThreadOptions draws AskOptions) and its field (FollowUp).
      DecisionChoices: [
        read(`${ORG_DIR}/ask-options.tsx`).match(/<div className=\{`([\w-]+)\$\{[^\n]*data-testid=\{testId\}>/)?.[1] ?? '(none)',
        fnBody(answer, 'FollowUp').match(/<div (?:ref=\{root\} )?className=\{`([\w-]+)\$\{/)?.[1] ?? '(none)',
      ],
      ThreadLetterAnswer: [read(`${ORG_DIR}/ThreadLetterAnswer.tsx`).match(/<div className="([\w-]+)" data-testid="org-thread-letter"/)?.[1] ?? '(none)'],
      ThreadChoiceAnswer: [read(`${ORG_DIR}/ThreadChoiceAnswer.tsx`).match(/<div className="([\w-]+)" data-testid="org-thread-choice"/)?.[1] ?? '(none)'],
    }
    expect(fnBody(answer, 'DecisionChoices')).toMatch(/<ThreadOptions [\s\S]*<OwnWords /)
    for (const [kind, parts] of Object.entries(controls)) {
      for (const c of parts) {
        expect(roots[c], `${kind}: ${c}`).toBeDefined()
        for (const root of roots[c]!) expect(flat.has(root), `${kind}: ${c}'s wrapper .${root} is flattened into the answer row`).toBe(true)
      }
    }
    // The wrapper laid out as nothing, what stands under its field is placed by number too: on the lighter card "Not sent" stood over the field (2026-12-28).
    expect(fnBody(answer, 'FollowUp')).toMatch(/<NotSentRow /)
    expect(read('web/src/styles/thread-light-foot.css')).toMatch(/\.thread-light \.light-choices \.light-failed \{ order: 5;/)
    // In that row an option is a row of its own and the field takes its own line under them.
    expect(css).toMatch(/\.ask-card-answer \.org-answer-options \.btn,\s*\.ask-card-answer \.org-answer-check \{\s*flex: 1 1 100%;/)
    expect(css).toMatch(/\.ask-card-answer \.org-answer-words \{ order: 3; flex: 1 1 240px;/)
  })
  it('every decision body kind leaves out words that only repeat the title or the question (review P8)', () => {
    const body = fnBody(decision, 'CardDecisionBoxes')
    // Words put with no question beside them are the decision itself, no repeat of it (kept-question.ts `unasked`, 2026-12-29).
    expect(body).toMatch(/const said = \{ title: t\.title, question: t\.heldAsk\?\.ask \?\? \(keptQuestionOf\(t\)\?\.unasked \? undefined : t\.ask\) \};/)
    // The one door every kind is drawn through (draw(), asserted above): its description and its boxes.
    const draw = body.slice(body.indexOf('const trimmed = '), body.indexOf('const choices = '))
    expect(draw).toMatch(/description && !repeatsTitle\(description, said\)/)
    expect(draw).toMatch(/const parts = drawn && (?:trimmed\(drawn\)|\{[^;]*\.\.\.trimmed\(drawn\) \});/)
    expect(draw).toMatch(/boxes=\{parts \? boxesWithDecision\(boxes, parts, said\) : boxes\}/)
  })
  it('every surface that draws a card\'s boxes is found from the source and gives its decision its parts', () => {
    const SURFACES: Record<string, string> = {
      [CARD]: 'the node\'s own cards: CardDecisionBoxes, with a decision or without one (one tree, 2026-12-17)',
      [POPPED]: 'a thread of a task below: ThreadCardBoxes with its decision\'s parts when it waits on him',
      [`${ORG_DIR}/ThreadDecisionOnly.tsx`]: 'the decision alone in a chat card: CardDecisionBoxes given the decision\'s box and no other; and every conversation of the Time view',
      [DECISION]: 'the decision body kinds of the node\'s card, each through draw()',
    }
    const drawers = webFiles().filter((f) => /<(ThreadCardBoxes|CardDecisionBoxes)\b/.test(codeAlone(read(f))))
    expect(drawers.sort()).toEqual(Object.keys(SURFACES).sort())
    expect(read(POPPED)).toMatch(/<ThreadCardBoxes [^>]*\{\.\.\.\(decision \? \{ decision \} : \{\}\)\}/)
    // The Time view draws every conversation the one way, a question in it or none: two ways made the field he writes in anew as a question came.
    expect(read(`${ORG_DIR}/ThreadTimeList.tsx`).match(/<ThreadDecisionOnly /g)).toHaveLength(1)
    expect(read(`${ORG_DIR}/ThreadTimeList.tsx`)).not.toMatch(/\? *\(?<ThreadDecisionOnly|&& *\(?<ThreadDecisionOnly/)
    // A decision asked in this list (thread-view.ts decidesHere: needs, and a row that may be listed for `his`).
    expect(read(POPPED)).toMatch(/const asks = asAsked\(t\), decides = boxed && decidesHere\(asks\) && !isBoxless\(t\);/)
    // Nothing but the decision box draws a box of the decision kind.
    // The card above a chat finds that box to seat its keys (top-give-way.ts), and draws none.
    const boxers = webFiles().filter((f) => /is-decision/.test(blankComments(read(f))) && f !== 'web/src/components/actions/top-give-way.ts')
    expect(boxers).toEqual([`${ORG_DIR}/thread-decision-box.tsx`])
    // The box's order: question, description, answer (the choices and own field), then status; on the lighter card (light-card.ts) the
    // description first, so the question stands right over its options.
    const box = read(`${ORG_DIR}/thread-decision-box.tsx`)
    const at = (s: string) => box.indexOf(s)
    expect(at('{question &&')).toBeGreaterThan(0)
    expect(box).toMatch(/const words = description && <div className="org-thread-decision-words">\{description\}<\/div>;/)
    expect(at('{question &&')).toBeLessThan(at('{!light && words}'))
    expect(at('{!light && words}')).toBeLessThan(at('{controls &&'))
    expect(at('{light && words}')).toBeGreaterThan(0)
    expect(at('{light && words}')).toBeLessThan(at('{question &&'))
    // Its own kind wins over what it keeps (a held ask's card names its item's kind: the spec found X's box unmarked).
    expect(at('{...parts.data}')).toBeGreaterThan(0)
    expect(at('{...parts.data}')).toBeLessThan(at('data-kind="decision"'))
    expect(box).toMatch(/<AnswerPlaceholder\.Provider value=\{ownField\}>/)
  })
  it('the decision box\'s own field keeps its own words and says it is the decision\'s (S1, C3)', () => {
    const answer = read(`${ORG_DIR}/thread-card-answer.tsx`)
    const choices = fnBody(answer, 'DecisionChoices')
    // One place says those words, for the lighter card (light-card.ts) and for today's.
    expect(choices).toMatch(/placeholder=\{ownField\}/)
    for (const src of [choices, read(`${ORG_DIR}/thread-decision-box.tsx`)]) expect(src).toMatch(/ownField = useOwnAnswerField\(\)/)
    expect(read(`${ORG_DIR}/light-options.tsx`)).toMatch(/useOwnAnswerField = [^\n]*DECISION_FIELD/)
    expect(choices).toMatch(/askReplyDraftKey\(session, t\.heldAsk\.id\) : decisionDraftKey\(t\.id, decisionOf\(t\)\)/)
    expect(choices).toMatch(/draft=\{draft\}/)
    // Its pictures counted for the stay's picture of what he sent (stay-said.tsx), and what his card showed
    // at his press sent with it (stay-seen.ts), so the server reads that, not the card as it is when the send lands.
    expect(choices).toMatch(/choice\.reply\(text, images, draft\)/)
    const send = fnBody(answer, 'useThreadChoice')
    expect(send).toMatch(/const seen = seenNow\(draft\);/)
    expect(send).toMatch(/onAnswer\(t\.id, text, images, kept && !kept\.id \? \{ \.\.\.kept\.box, \.\.\.had \} : undefined, undefined, kept \? undefined : seen, /)
    expect(send).toMatch(/\}, images\?\.length \?\? 0, drewTo\);/)
    // It is drawn on every surface, the last of the options, and says so to the card, whose end then has none.
    expect(choices).toMatch(/\{field && \(/)
    expect(choices).toMatch(/<OwnWords key=\{draft\} asking=\{!choiceHeld\}/)
    expect(fnBody(answer, 'OwnWords')).toMatch(/return <><DecisionDraft draft=\{asking \? p\.draft : null\} \/><FollowUp /)
    expect(fnBody(answer, 'NeedsAnswer')).toMatch(/\{field && <FollowUp /)
  })
})

describe('every reader of the held ask\'s detail is listed (review C5)', () => {
  it('a new surface that reads the ask\'s detail on its own fails', () => {
    const READERS: Record<string, string> = {
      [`${ORG_DIR}/thread-decision-words.ts`]: 'heldDecisionOf: the one description rule (the reply, else the detail)',
      [`${ORG_DIR}/news-later.ts`]: 'heldIn: the question of the task\'s report as news held back while he reads, drawn by none from here',
      [`${ORG_DIR}/thread-card-boxes-model.ts`]: 'storedOfHeld: a thread Walnut opened for the ask has its words as its opener, drawn once',
      [`${ORG_DIR}/news-later.ts`]: 'heldIn: no draw: the ask as a thing that came, held back while he is on the card',
    }
    const MORE = /\b(?:heldAsk|held|h)\??\.more\b/
    const seen = webFiles().filter((f) => MORE.test(read(f)) && MORE.test(codeAlone(read(f))))
    expect(seen.sort()).toEqual(Object.keys(READERS).sort())
  })
})

describe('his message on a card is his words, never the frame', () => {
  const ORG = 'web/src/components/org'
  const files = fs.readdirSync(path.join(ROOT, ORG)).filter((f) => f.endsWith('.tsx')).map((f) => `${ORG}/${f}`)

  it('every read of a message\'s text in the card views is listed: a draw goes through hisWords', () => {
    const READS: Record<string, string> = {
      [`${ORG}/thread-card-text.tsx hisWords`]: 'the one helper: cardAnswerWordsOn on the card\'s own asks',
      [`${ORG}/thread-exchange.tsx quoteOf`]: 'the quote above an answer: a picture alone when he wrote no words, else hisWords',
      [`${ORG}/ThreadSentWords.tsx ThreadSentWords`]: 'his words the task below has not answered: drawn when he wrote any, through hisWords',
      [`${ORG}/thread-sending.tsx newsOf`]: 'no draw: what the card\'s thread says now, compared to end the line of his reply on its way at the card\'s first update',
      [`${ORG}/undelivered-answers.tsx undeliveredOf`]: 'no draw: the queue row\'s own text, handed to the card, which says it through hisWords (TopThread.tsx missed)',
    }
    const seen: string[] = []
    for (const f of files) {
      // Comments blanked, strings kept: a template's interpolation reads his words too.
      const code = blankComments(read(f))
      for (const m of code.matchAll(/\b(?:m|msg|his|ask|message|mine|q)\.text\b/g)) {
        const before = code.slice(0, m.index!)
        const fn = [...before.matchAll(/function (\w+)|const (\w+) = \(/g)].map((x) => x[1] ?? x[2]).pop() ?? '?'
        seen.push(`${f} ${fn}`)
      }
    }
    expect([...new Set(seen)].sort()).toEqual(Object.keys(READS).sort())
  })

  it('every component that draws his message passes the card it is on', () => {
    for (const f of files) {
      const code = codeAlone(read(f))
      for (const m of code.matchAll(/<(Words|Bubble|ThreadYouAsked)\s[^>]*>/g)) {
        expect(m[0], `${f}: <${m[1]}> without its card`).toMatch(/\bt=\{/)
      }
    }
    for (const f of ['thread-exchange.tsx', 'ThreadSentWords.tsx', 'thread-reply-card.tsx', 'thread-card-text.tsx']) {
      expect(read(`${ORG}/${f}`), `${f} draws his words through hisWords`).toMatch(/hisWords\(/)
    }
  })
})
