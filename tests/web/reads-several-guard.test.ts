/**
 * Every key that reads several answers in one press leaves out those he has not had on his screen and those he has not opened: it asks
 * the one set of the card (web/src/components/org/long-answer.ts useUnopened, useLeftOut; had-on-screen.ts). Each place that builds a
 * read of answers is listed here with what it reads; a new one, or one that no longer asks the set, fails.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..'), ORG = 'web/src/components/org'
const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** Where a read of answers is built: from their names, or from the boxes of a card. */
const BUILDS = /\b(?:ackAnswersPatch|boxesAckAll|ackAllNow)\(/g

/** `n`: how many times it builds one. `several`: its key reads more than one, so it asks the set by this. `one`: why none of them does. */
const SITES: Record<string, { n: number; several?: RegExp; one?: string }> = {
  'web/src/api/org-threads.ts': { n: 1, one: 'a read already made, as it is sent' },
  [`${ORG}/RequestCard.tsx`]: { n: 1, several: /useLeftOut\(/ },
  [`${ORG}/CardAckAll.tsx`]: { n: 3, several: /useUnopened\(/ },
  [`${ORG}/thread-light-foot.tsx`]: { n: 1, several: /holdsOf\(t, b, greyed, unopened\)/ },
  [`${ORG}/EachResponse.tsx`]: { n: 1, one: 'the answer\'s own Acknowledge' },
  [`${ORG}/thread-light-answer.tsx`]: { n: 1, one: 'the answer\'s own Acknowledge' },
  [`${ORG}/thread-card-boxes.tsx`]: { n: 1, one: 'the box\'s own Acknowledge, one answer in every place it is filed' },
  'web/src/components/sessions/chat-thread-card.tsx': { n: 2, one: 'the one answer the card in the chat draws' },
  [`${ORG}/ThreadCompactBox.tsx`]: { n: 3, one: 'the answers put together in one box (threads_compact): its key stands under the words that stand for all of them, and the keys over it wait till these were on his screen' },
  [`${ORG}/thread-reply-entries.tsx`]: { n: 2, one: 'a card drawn without boxes (threads_card_boxes off): each row\'s own' },
  [`${ORG}/OrgThreads.tsx`]: { n: 1, one: 'a card drawn without boxes (threads_card_boxes off): the words it shows that have no key' },
  [`${ORG}/thread-card-ack.ts`]: { n: 7, one: 'the builders themselves' },
  [`${ORG}/useAckStay.tsx`]: { n: 2, one: 'what a press already made has read, for its grey' },
  [`${ORG}/useLeaveCard.ts`]: { n: 1, one: 'what a press already made has read, for its grey' },
}

it('every place that builds a read of answers is listed, and one that reads several asks the set', () => {
  const found = Object.fromEntries(walk('web/src').flatMap((f) => { const n = (read(f).replace(/export (?:function|const) \w+/g, '').match(BUILDS) ?? []).length; return n ? [[f, n]] : [] }))
  expect(found).toEqual(Object.fromEntries(Object.entries(SITES).map(([f, x]) => [f, x.n])))
  for (const [f, { several }] of Object.entries(SITES)) if (several) expect(read(f), f).toMatch(several)
})

it('what draws an answer says when it was on his screen', () => {
  for (const f of [`${ORG}/EachResponse.tsx`, `${ORG}/thread-light-answer.tsx`, `${ORG}/thread-card-boxes.tsx`, `${ORG}/ThreadCompactBox.tsx`, 'web/src/components/sessions/chat-thread-card.tsx']) expect(read(f), f).toMatch(/useHadOnScreen\(/)
})

it('how far a pick or a Reply reads is asked in one place, which leaves out what was not on his screen', () => {
  const asks = walk('web/src').filter((f) => /\.drawn_to\b/.test(read(f)))
  // The other two take it only for an act that named none itself.
  expect(asks.sort()).toEqual([`${ORG}/ack-stay.ts`, `${ORG}/thread-pressed.ts`, `${ORG}/words-begun.ts`])
  // With it, in the same list, what the caller names as not had either (a decision whose own field holds his words: box-reply-ref.ts).
  expect(read(`${ORG}/words-begun.ts`)).toMatch(/drewLess\(at, \[\.\.\.notHad\(t\), \.\.\.also\]\)/)
})

it('every head of a card has the one key that says what came', () => {
  for (const f of ['OrgThreads.tsx', 'PoppedThreadCard.tsx', 'ThreadTimeList.tsx', 'thread-light-head.tsx', 'thread-light-conversation.tsx']) expect(read(`${ORG}/${f}`), f).toMatch(/<NewsKey /)
})
