/**
 * Every kind of decision a card can ask him has its own Acknowledge (web/src/components/org/decision-ack-key.tsx): he closes the
 * question without choosing, wherever it is drawn. A kind added to DECISION_KINDS, or an answer the one answer component picks
 * among, fails here until what answers it draws the key. Read from the source.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { DECISION_KINDS, type DecisionKind } from '../../web/src/components/org/thread-card-decision'

const ORG = 'web/src/components/org/'
const read = (f: string): string => fs.readFileSync(new URL(`../../${ORG}${f}`, import.meta.url), 'utf8')
/** The body of the function `name` of `file`: to the first line that closes it. */
const bodyOf = (file: string, name: string): string => {
  const src = read(file), from = src.search(new RegExp(`^(?:export )?function ${name}\\(`, 'm'))
  expect(from, `${name} in ${ORG}${file}`).toBeGreaterThanOrEqual(0)
  return src.slice(from, src.indexOf('\n}\n', from))
}

/** What answers each kind, where its key stands. */
const ANSWERED_BY: Record<DecisionKind, readonly [file: string, fn: string]> = {
  held: ['OrgInlineAnswer.tsx', 'SessionAnswer'],
  behind: ['thread-card-answer.tsx', 'DecisionChoices'],
  needs: ['thread-card-answer.tsx', 'DecisionChoices'],
  letter: ['OrgInlineAnswer.tsx', 'LetterAnswer'],
  choice: ['OrgInlineAnswer.tsx', 'ChoiceAnswer'],
}

describe('every decision can be acknowledged', () => {
  it('names what answers each kind', () => { expect(Object.keys(ANSWERED_BY).sort()).toEqual([...DECISION_KINDS].sort()) })

  it.each([
    ...Object.entries(ANSWERED_BY).map(([kind, at]) => [kind, ...at] as const),
    ['a question the card keeps open', 'KeptAnswer.tsx', 'KeptAnswer'],
    ['a card without boxes', 'thread-card-answer.tsx', 'NeedsAnswer'],
  ] as const)('%s draws the key', (_kind, file, fn) => { expect(bodyOf(file, fn)).toContain('<DecisionAckKey') })

  it('so can a letter opened by itself and a choice on its Board page', () => {
    const at = (f: string) => fs.readFileSync(new URL(`../../web/src/components/${f}`, import.meta.url), 'utf8')
    expect(at('inbox/LetterView.tsx')).toContain('<DecisionAckKey')
    expect(at('board/board-items.frame.js')).toContain("t: 'wn-board:choice-ack'")
    expect(at('board/TaskBoardPane.tsx')).toContain("case 'wn-board:choice-ack'")
  })

  it('every answer form of the one answer component is one of them', () => {
    const forms = [...new Set([...read('OrgInlineAnswer.tsx').matchAll(/<(\w+Answer)\b/g)].map((m) => m[1]!))].sort()
    expect(forms).toEqual(['ChoiceAnswer', 'LetterAnswer', 'SessionAnswer'])
  })
})
