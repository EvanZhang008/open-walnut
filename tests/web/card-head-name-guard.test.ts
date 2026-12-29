/**
 * Every thread card names its thread (experiment threads_conversation_status, amendment 1 of
 * 2026-12-15; a card without a title does not show which thread it belongs to): with the switch on, the
 * head of every card kind shows the thread's title, always, whatever boxes it holds and whatever its
 * state, and under it one TLDR line (web/src/components/org/thread-tldr.ts, ConversationStatus.tsx
 * CardHeadName). The card kinds: the node's own card (OrgThreads.tsx ThreadCard: every group, every
 * box kind, a held decision, a letter, a choice), a thread of a task below (PoppedThreadCard.tsx,
 * whose head had no title while it held a decision) and the chat card (chat-thread-card.tsx, full and
 * light). Invented garden data.
 *
 * Fails when a card kind draws its title or its TLDR behind a condition of its state or its boxes
 * (decision, boxed, held, needs, light, known, asked), when a new card kind draws a head without
 * them, or when the TLDR stops being the ask, else the summary's first sentence.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { tldrOf, tldrSaid } from '../../web/src/components/org/thread-tldr'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** Words that would make a title or TLDR depend on what the card holds or where it stands. */
const STATE_GATES = /\b(decision|boxed|held|needs|light|known|asked|letter|choice|closed|group)\b/

describe('the TLDR', () => {
  it('is the ask\'s first line while the thread waits on him', () => {
    expect(tldrOf({ state: 'needs', ask: 'Order 180 litres of compost or 240?\nThe bed is 4 m long.', reply: 'Two options.' })).toBe('Order 180 litres of compost or 240?')
    expect(tldrOf({ state: 'needs', ask: '**Prune** the roses now?' })).toBe('Prune the roses now?')
  })
  it('an ask left behind by an answered decision is not the TLDR: the summary is', () => {
    expect(tldrOf({ state: 'working', ask: 'Order 180 litres of compost or 240?', reply: 'Ordered 240 litres. It comes Friday.' })).toBe('Ordered 240 litres.')
    expect(tldrOf({ state: 'answered', ask: 'Prune the roses now?' })).toBeNull()
  })
  it('a held ask given by the card stands for it', () => {
    expect(tldrOf({ ask: 'Old question', reply: 'x' }, 'Net the berries fine or coarse?')).toBe('Net the berries fine or coarse?')
  })
  it('else the summary\'s first sentence', () => {
    expect(tldrOf({ reply: '## The tulips are in. They went in at 15 cm, pointed end up.' })).toBe('The tulips are in.')
    expect(tldrOf({ ask: '  ', reply: 'Mulched the whole bed' })).toBe('Mulched the whole bed')
  })
  it('a TLDR the card draws whole right under its head is said already: the summary\'s first sentence, or the question row\'s first line', () => {
    const summary = '## The tulips are in. They went in at 15 cm, pointed end up.'
    expect(tldrSaid(tldrOf({ reply: summary })!, 'Tulip bed', [summary])).toBe(true)
    expect(tldrSaid('Net the berries fine or coarse?', 'Berry nets', ['**Net the berries fine or coarse?**\nThe birds came back.'])).toBe(true)
    expect(tldrSaid('The tulips are in.', 'Tulip bed', ['Mulched the whole bed.'])).toBe(false)
    expect(tldrSaid('The tulips are in.', 'Tulip bed', [null])).toBe(false)
  })
  it('never carries a code or a password (src/core/credential-text.ts): an ask that held nothing else gives way to the summary', () => {
    // Invented values: a one-time code on its own line, a named password.
    const code = '739204', password = 'Qz7#vR2!mk'
    const leaks = (s: string | null) => [code, password].filter((v) => (s ?? '').includes(v))
    expect(leaks(tldrOf({ state: 'needs', ask: `${code}\nUse it to open the greenhouse app?` }))).toEqual([])
    expect(tldrOf({ state: 'needs', ask: `${code}\nUse it to open the greenhouse app?` })).toBe('Use it to open the greenhouse app?')
    expect(tldrOf({ state: 'needs', ask: code, reply: 'Watered the seedlings.' })).toBe('Watered the seedlings.')
    expect(leaks(tldrOf({ reply: `The shed password is ${password}. The hose is inside.` }))).toEqual([])
    expect(tldrOf({ reply: code })).toBeNull()
    // The whole words beside it are read the same way, so a masked TLDR still matches them.
    const ask = `${code}\nUse it to open the greenhouse app?`
    expect(tldrSaid(tldrOf({ state: 'needs', ask })!, 'Greenhouse app', [ask])).toBe(true)
  })
  it('none with neither', () => {
    expect(tldrOf({})).toBeNull()
    expect(tldrOf({ reply: '   ' })).toBeNull()
  })
})

describe('every card kind names its thread in its head', () => {
  it('the node\'s own card: its title and TLDR inside its head, never behind a state or box condition', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    const card = src.slice(src.indexOf('function ThreadCard('), src.indexOf('\n}\n', src.indexOf('function ThreadCard(')))
    const head = card.slice(card.indexOf('className="org-thread-head"'), card.indexOf('</div>', card.indexOf('className="org-thread-head"')))
    const title = head.split('\n').find((l) => l.includes('<ThreadTitle '))
    const tldr = head.split('\n').find((l) => l.includes('<CardHeadName'))
    expect(title, 'the head draws its title').toBeDefined()
    expect(tldr, 'the head draws its TLDR').toBeDefined()
    for (const line of [title!, tldr!]) {
      expect(line.trim().startsWith('<'), `drawn unconditionally: ${line.trim()}`).toBe(true)
      expect(line).not.toMatch(STATE_GATES)
    }
  })

  it('a thread of a task below: with the switch on, its title and TLDR before any decision check', () => {
    const src = read('web/src/components/org/PoppedThreadCard.tsx')
    const line = src.split('\n').find((l) => l.includes('<CardHeadName'))
    expect(line, 'the popped card draws its name').toBeDefined()
    expect(line).toMatch(/\{\.\.\.\(names \? \{ question: <><CardHeadName t=\{t\} title=\{readWhole \? true : state\} /)
    // The question row stays whole beside it (its links), drawn after the name.
    expect(line!.slice(line!.indexOf('<CardHeadName'))).toMatch(/testId="org-thread-popped-ask"/)
    // The switch is the only gate before the name: a decision is checked only on the line's other branch.
    expect(line!.slice(0, line!.indexOf('<CardHeadName'))).not.toMatch(STATE_GATES)
    expect(src).toMatch(/const names = useCardNames\(\);/)
  })

  it('the chat card: its title in the head row and its TLDR under it, full or light', () => {
    const src = read('web/src/components/sessions/chat-thread-card.tsx')
    expect(src).toMatch(/data-testid="chat-thread-card-title"/)
    const line = src.split('\n').find((l) => l.includes('<CardHeadName'))
    // The line its useHeadLine gave (the one its words read too), over its kind's helper list (review r1 of 2026-12-19).
    // Inside its card's id filter (card-id-words.tsx, review r1 of QA round 2): the TLDR names no thread by id.
    // Once he answered, the line that asked him leaves its room, empty (2026-12-26).
    expect(line?.trim()).toBe('{t && !askedBelow && <CardIdWordsOf id={t.id}>{lineOver ? <LineRoom of={over ? headLine : null} /> : <CardHeadName t={t} drawn={headDrawn} desc={headDesc} line={headLine} />}</CardIdWordsOf>}')
    // No line only where it is, word for word, the question the card's decision box asks right below.
    expect(src).toContain('const askedBelow = decided && asksIt && sameWords(ownLine, t?.heldAsk?.ask ?? t?.ask);')
    expect(src).toContain('const headDrawn = drawnOnChatCard({ words: wordsDrawn, description: !folded && !light ? description?.text : null, questions: t && decides ? questionsDrawn(t, !t.heldAsk, t.heldAsk?.ask) : [] });')
    // Outside the light branch and the folded row's branch before it (chat-card-fold.ts): drawn before both.
    const branch = src.search(/[{:] light \? <>/)
    expect(branch, 'the light branch is found').toBeGreaterThan(-1)
    expect(src.indexOf('<CardHeadName')).toBeLessThan(branch)
    expect(src.indexOf('<CardHeadName')).toBeLessThan(src.indexOf('{folded ? opened && <>'))
  })

  it('the reference row under a reply (threads_ref_cards): its title in the head row and its TLDR under it', () => {
    const src = read('web/src/components/sessions/ChatThreadRef.tsx')
    expect(src).toMatch(/data-testid="chat-thread-ref-title"/)
    expect(src).toContain('<CardHeadName t={t} drawn={headDrawn} line={headLine} />')
    expect(src).toContain('const headDrawn = drawnOnFoldedRow();')
  })

  it('no other card kind draws a thread head without its name', () => {
    // A new component that draws the Threads state chip in a head is a new card kind: it must say here how it names its thread.
    const KINDS = ['OrgThreads.tsx', 'PoppedThreadCard.tsx', 'chat-thread-card.tsx', 'ThreadsOnlyView.tsx', 'thread-fold.tsx', 'ChatThreadRef.tsx']
    const dirs = ['web/src/components/org', 'web/src/components/sessions']
    const users = dirs.flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.tsx')).filter((f) => /<ThreadState badge=/.test(read(`${d}/${f}`))))
    expect(users.filter((f) => !KINDS.includes(f)), 'a new card kind with a head: draw CardHeadName in it and add it here').toEqual([])
  })
})
