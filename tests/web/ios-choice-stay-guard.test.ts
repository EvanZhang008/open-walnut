/**
 * The phone holds a choice on a decision as the web does: the card with the choice greys in place
 * like an acknowledged card and leaves with the list's one timer. The rules are ported to
 * Swift (ios-native/Walnut/Views/Org/OrgAckStay.swift `choose`, OrgAckStayChoice.swift), so the words,
 * the label cut, the decision box's key and the stay's one rule are compared here, read from the
 * sources, where a land runs it.
 *
 * Fails when:
 *  - "Chose", "Replied", the label cut or the head's one word drift between web/src/components/org/stay-words.ts and the phone;
 *  - the decision box's key differs from the web's DECISION_BOX;
 *  - either side stops reading "something newer for the user" with the user's own words filed since left out;
 *  - either side stops deciding whole card or decision box from the boxes the card draws (othersWait).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHOSE_LABEL_MAX, CHOSE_WORD, REPLIED_WORD, choseWord, stateWordOf } from '../../web/src/components/org/stay-words'
import { DECISION_BOX } from '../../web/src/components/org/ack-stay'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const CHOICE = read('ios-native/Walnut/Views/Org/OrgAckStayChoice.swift')
const STATUS_WORDS = read('ios-native/Walnut/Views/Org/OrgStatusWords.swift')
const STAY = read('ios-native/Walnut/Views/Org/OrgAckStay.swift')
// The stay's model and its read side (settleStays) together.
const WEB = read('web/src/components/org/ack-stay.ts') + read('web/src/components/org/ack-stay-draw.ts')

describe('the phone holds a choice on a decision as the web does', () => {
  it('the same words and the same cut', () => {
    expect(/static let chose = "([^"]+)"/.exec(STATUS_WORDS)?.[1]).toBe(CHOSE_WORD)
    expect(/static let replied = "([^"]+)"/.exec(STATUS_WORDS)?.[1]).toBe(REPLIED_WORD)
    expect(Number(/static let choseLabelMax = (\d+)/.exec(CHOICE)?.[1])).toBe(CHOSE_LABEL_MAX)
    // The cases the phone's unit tests pin (OrgAckStayChoiceTests testTheWordsMatchTheWeb) read the same on the web.
    expect(choseWord('  Sage   green ')).toBe('Chose Sage green')
    expect(choseWord('')).toBe('Chose')
    expect(choseWord(`${'a'.repeat(38)} bcd`)).toBe(`Chose ${'a'.repeat(38)}…`)
    expect(stateWordOf('Chose Slate grey')).toBe('Chose')
    expect(stateWordOf('Replied')).toBe('Replied')
  })

  it('the decision box greys under the same key', () => {
    expect(/static let decisionBox = "([^"]+)"/.exec(CHOICE)?.[1]).toBe(DECISION_BOX)
  })

  it('only something newer for the user ends the stay, the user\'s own words filed since left out', () => {
    expect(WEB).toMatch(/const changed = s\.said \? newerForHim\(row, s\.row, s\.base\)/)
    expect(WEB).toContain('const own = now.messages.some((x) => !had.has(x.id) && !x.answer);')
    expect(STAY).toContain('if let found, OrgAckStay.newerForHim(found, was: s.row) { stays[id] = nil }')
    expect(STAY).toContain('t.messages = now.messages.filter { had.contains($0.id) || $0.answer != nil }')
  })

  it('whole card or decision box is read from the boxes the card draws', () => {
    expect(WEB).toContain('return acks.some((a) => !boxGreyed(m, id, a.id, a.at));')
    expect(CHOICE).toContain('boxes.map { b in b.open.contains { x in x.ack.map { !greyed.contains($0.id) } ?? false } }')
  })
})
