/**
 * What his words on a decision card mean for the decision (src/core/org/thread-decision-words.ts,
 * experiment threads_answer_before_ask). Chinese test data is escaped. The first line of ASKS is what
 * he wrote on 2026-12-22 when the decision came back at him; the first of DECIDES, how he decides one
 * in his own words ("approved, I will click it in the review page").
 */
import { describe, expect, it } from 'vitest'
import { asksAboutDecision, asksForChoices, decidesInWords, putsOff } from '../../../src/core/org/thread-decision-words.js'

const ASKS = [
  "Damn so confusing, so he acutally see my quesiton of ask for explination, but he still don't abnswer and put it back, I don't get it why this make no sens,e even if walnut show answer first",
  "I don't get it",
  'why?',
  'why',
  'what does the second one do?',
  'makes no sense to me',
  'can you explain the first draft',
  'show me the difference between the options',
  'how much does it cost so I can decide',
  '\u770b\u4e0d\u61c2',
  '\u4e3a\u4ec0\u4e48',
  '\u8fd9\u4e2a\u662f\u4ec0\u4e48\u610f\u601d\uff1f',
  '\u89e3\u91ca\u4e00\u4e0b\u7b2c\u4e8c\u4e2a',
  '\u9009\u9879\u6709\u4ec0\u4e48\u533a\u522b',
  '\u518d\u8bf4\u4e00\u4e0b\u8fd9\u51e0\u4e2a\u9009\u9879\u7684\u533a\u522b\u662f\u4ec0\u4e48',
  '\u600e\u4e48\u9009\u6bd4\u8f83\u597d',
  '\u54ce\uff0c\u7b49\u4e00\u4e0b\uff0c\u4e3a\u4ec0\u4e48\u8fd9\u4e2a thread \u602a\u602a\u7684\uff1f',
  'wait, why is it three pots?',
]
/** The choices again, or he picks now. */
const CHOICES = [
  'can I have the options again?',
  'can you show me the options again so I can pick one',
  'show me the options again\nthanks',
  'show me the options again',
  'can you show me the choices again?',
  'Ok give me the options',
  'what are my options?',
  'put the buttons back please',
  'let me decide',
  "ok I'll pick now",
  'ask me again',
  'bring back the decision',
  'why not show me the options again',
  'I still want to see the options',
  '\u518d\u7ed9\u6211\u770b\u9009\u9879',
  '\u518d\u7ed9\u6211\u770b\u4e00\u4e0b\u9009\u9879',
  '\u628a\u9009\u9879\u653e\u56de\u6765',
  '\u628a\u9009\u9879\u518d\u5217\u51fa\u6765\u5427',
  '\u91cd\u65b0\u7ed9\u6211\u770b\u9009\u9879',
  '\u6709\u54ea\u4e9b\u9009\u9879\uff1f',
  '\u80fd\u4e0d\u80fd\u518d\u7ed9\u6211\u770b\u770b\u9009\u9879',
  '\u6211\u6765\u9009',
  '\u6211\u60f3\u597d\u4e86\uff0c\u8ba9\u6211\u9009',
  '\u518d\u95ee\u6211\u4e00\u904d',
  '\u7ed9\u6211\u770b\u9009\u9879\u5427',
]
/** Names the choices or the deciding, asks for neither: a complaint, a no, a question about them, later. */
const NOT_CHOICES = [
  '\u6211\u770b\u4e86\u9009\u9879\uff0c\u8fd8\u6ca1\u60f3\u597d',
  '\u4f60\u7ed9\u6211\u7684\u9009\u9879\uff0c\u98ce\u9669\u90fd\u592a\u5927',
  'I have two options',
  'why do you show me the options again',
  "don't show me the options again",
  'stop giving me the choices',
  'show me the difference between the options',
  'I will decide later',
  "I'm not ready to decide",
  'how much does it cost so I can decide',
  "I'll pick Larch",
  '\u4e3a\u4ec0\u4e48\u53c8\u7ed9\u6211\u770b\u9009\u9879',
  '\u522b\u518d\u7ed9\u6211\u770b\u9009\u9879',
  '\u4e0d\u8981\u628a\u9009\u9879\u653e\u56de\u6765',
  '\u9009\u9879\u6709\u4ec0\u4e48\u533a\u522b',
  '\u518d\u8bf4\u4e00\u4e0b\u8fd9\u51e0\u4e2a\u9009\u9879\u7684\u533a\u522b',
  '\u6211\u518d\u60f3\u60f3\u518d\u51b3\u5b9a',
  '\u518d\u8bf4\u8bf4\u90a3\u51e0\u4e2a\u65b9\u6848',
  '\u53c8\u628a\u9009\u9879\u653e\u56de\u6765\u4e86',
]
const DECIDES = [
  'Oak',
  'yes',
  'Go with four',
  'send them all',
  '\u7b97\u4e86\uff0c\u4e0d\u7528\u53d1\u4e86',
  '\u6211\u9009\u7b2c\u4e8c\u4e2a',
  'take option 2',
  '\u6279\u51c6\uff0c\u6211\u53bb\u8bc4\u5ba1\u9875\u9762\u70b9',
  '\u540c\u610f',
  '\u5c31\u9009\u7b2c\u4e00\u4e2a',
  '\u6309\u4f60\u63a8\u8350\u7684\u6765',
  '\u4e0d\u6279',
  '\u7b97\u4e86',
  'approve',
  'ok go ahead',
  'yes, do it',
  'go with Larch',
  "I'll pick Oak",
  'reject it',
  'Larch',
]
const NOT_DECIDES = [
  '\u6279\u51c6\u524d\u6211\u60f3\u770b\u770b\u8349\u7a3f',
  '\u6279\u51c6\u597d\u50cf\u6709\u98ce\u9669',
  '\u62d2\u7edd\u7684\u540e\u679c\u8bf4\u6e05\u695a',
  'go ahead and show me the draft',
  'do it in Chinese',
  'send it in Chinese',
  'yes, tell me the cost',
  '\u6309\u4f60\u7684\u7406\u89e3\u8bb2\u4e00\u4e0b',
  '\u5c31\u6309\u4e2d\u6587\u56de\u6211',
  '\u7b97\u4e86\u4e00\u4e0b\uff0c\u6210\u672c\u597d\u50cf\u4e0d\u5bf9',
  '\u6279\u51c6\u7684\u8bdd\uff0c\u4f1a\u53d1\u751f\u4ec0\u4e48\uff1f',
  '\u540c\u610f\u7684\u8bdd\uff0c\u4ec0\u4e48\u65f6\u5019\u4e0a\u7ebf\uff1f',
  'Approve now, or wait for the tests?',
  'Approve or reject, which is safer?',
  'Cancel it, or keep it running?',
  'send them to me',
  'please send it to me so I can read it',
  '\u628a\u5019\u9009\u65b9\u6848\u518d\u5199\u6e05\u695a\u4e00\u70b9',
  '\u6279\u51c6\u6d41\u7a0b\u518d\u5199\u8be6\u7ec6\u4e00\u70b9',
  "I'll pick later",
  'take your time',
  "I'll take a look at the drafts first",
  'yes I read it',
  '\u5148\u4e0d\u9009',
  '\u6211\u665a\u4e0a\u9009',
  'yes, but why three?',
  'approve?',
  'OK\uff0c\u4e3a\u4ec0\u4e48\u8981\u8fd9\u6837\uff1f\u5c31\u8fd9\u4e48\u505a\u5427',
  'ok',
  'thanks',
  '\u597d\u7684',
  '\u8c22\u8c22',
  '\u6211\u8fd8\u6ca1\u6279\u51c6',
  'before I approve, tell me the price',
  'I have not approved it',
  'why Larch?',
  '\u518d\u7ed9\u6211\u770b\u9009\u9879',
  '\u4e0d\u6e05\u695a',
  'Larchwood is a street name in my town, funny',
  'let me think about it',
  'change the first draft to plain words',
]
const LATER = [
  'let me think about it',
  'not now',
  'later',
  '\u6211\u518d\u60f3\u60f3',
  '\u665a\u70b9\u518d\u8bf4',
  '\u7b49\u4e00\u4e0b',
  '\u5148\u4e0d\u6025',
]
const NOT_LATER = [
  'wait, why is it three pots?',
  '\u7b49\u4e00\u4e0b\uff0c\u4e3a\u4ec0\u4e48',
  'approve',
  '\u518d\u7ed9\u6211\u770b\u9009\u9879',
]
const OPTIONS = [{ label: 'Larch' }, { label: 'Oak' }]

/** He decides and asks something else in one message: the opening words decide. */
const DECIDES_AND_ASKS = ["Approve, can you send them today?", "Go with four. When will it be done?", '\u6279\u51c6\uff0c\u4ec0\u4e48\u65f6\u5019\u80fd\u5408\uff1f']

describe('his words on a decision card', () => {
  it('a short label counts only as a whole clause', () => {
    const yesNo = [{ label: 'Yes' }, { label: 'No' }]
    for (const w of ['No', 'yes', 'no, leave it']) expect(decidesInWords(w, yesNo), w).toBe(true)
    for (const w of ['I think approve is risky', "we shouldn't approve this yet"]) expect(decidesInWords(w, [{ label: 'Approve' }]), w).toBe(false)
    for (const w of ['yes I read it', 'no idea yet', 'no rush']) expect(decidesInWords(w, yesNo), w).toBe(false)
  })
  it.each(DECIDES_AND_ASKS)('decides it, and asks: %s', (w) => { expect(decidesInWords(w, OPTIONS)).toBe(true) })
  it.each(ASKS)('asks about it: %s', (w) => { expect([asksAboutDecision(w), asksForChoices(w), decidesInWords(w, OPTIONS), putsOff(w)]).toEqual([true, false, false, false]) })
  it.each(CHOICES)('asks for the choices: %s', (w) => { expect([asksForChoices(w), decidesInWords(w, OPTIONS), putsOff(w)]).toEqual([true, false, false]) })
  it.each(NOT_CHOICES)('does not ask for them: %s', (w) => { expect(asksForChoices(w)).toBe(false) })
  it.each(DECIDES)('decides it: %s', (w) => { expect([decidesInWords(w, OPTIONS), asksForChoices(w), asksAboutDecision(w)]).toEqual([true, false, false]) })
  it.each(NOT_DECIDES)('is no decision: %s', (w) => { expect(decidesInWords(w, OPTIONS)).toBe(false) })
  it.each(LATER)('puts it off: %s', (w) => { expect(putsOff(w)).toBe(true) })
  it.each(NOT_LATER)('does not put it off: %s', (w) => { expect(putsOff(w)).toBe(false) })
})
