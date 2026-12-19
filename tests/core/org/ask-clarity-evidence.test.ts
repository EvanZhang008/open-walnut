/**
 * A screenshot shown only as proof of how things are now is not a design (src/core/org/ask-clarity.ts
 * picturesAreEvidence). 2026-12-18: a card asking the user which days to take off quoted the screenshot of
 * his leave balance it had read, in its "Checked:" line, and was refused as a design with no review until
 * it wrote a "small:" review it never needed. A picture still needs its scored review when it is a design:
 * a page, a question or choice about a screen or its look, or words beside it that call it one.
 */
import { describe, it, expect } from 'vitest'
import { askClarityRefusal, picturesAreEvidence } from '../../../src/core/org/ask-clarity.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'

// The shape of the card as it was refused, in invented garden words (escaped Chinese test data): "Which
// stretch to pause: 19-27 Dec recommended, nobody needs to cover the watering", its two windows with what each
// costs, and "Checked: I read the garden club calendar screenshot <path>, which says ...".
const TITLE = '\u82b1\u56ed\u505c\u5de5\u9009\u54ea\u6bb5\uff1a\u63a8\u8350 12/19\u201312/27\uff0c\u4e0d\u7528\u627e\u4eba\u6d47\u6c34'
const REPLY = '\u8981\u4f60\u4ece\u4e24\u4e2a\u7a97\u53e3\u91cc\u9009\u4e00\u6bb5\u505c\u5de5 9 \u5929\u3002\u6211\u63a8\u8350 12/19\u201312/27\uff1a\u90a3\u5468\u82b1\u56ed\u793e\u6709\u4eba\u6d47\u6c34\u3002\u8fd9\u6bb5\u660e\u5929\uff08\u5468\u516d\uff09\u5c31\u5f00\u59cb\uff0c\u4eca\u5929\u6216\u5468\u672b\u5728\u82b1\u56ed\u793e\u65e5\u5386\u4e0a\u767b\u8bb0\u90fd\u6765\u5f97\u53ca\u3002\n\n- **12/19\u201312/27\uff08\u63a8\u8350\uff09**\uff1a\u505c 4 \u6b21\u6d47\u6c34\u73ed\u3002\u4f60\u4eca\u5e74\u8fd8\u5269 17 \u6b21\u53ef\u4ee5\u505c\uff0c\u505c\u5b8c\u5269 13 \u6b21\u3002\u90a3\u5468\u7684\u6d47\u6c34\u73ed\u7531\u90bb\u5c45\u8f6e\u503c\uff0c\u6211\u6ca1\u6838\u5bf9\u3002\n- **12/26\u20131/3**\uff1a\u4e5f\u662f 4 \u6b21\u300212/28\u20131/4 \u7684\u6d47\u6c34\u73ed\u662f\u4f60\uff0c\u8981\u627e\u4eba\u9876\uff0c\u6211\u6ca1\u6838\u5bf9\u3002\n\nChecked: \u6211\u770b\u4e86\u82b1\u56ed\u4efb\u52a1 12-18 15:54Z \u7684\u82b1\u56ed\u793e\u65e5\u5386\u622a\u56fe /home/user/.local/state/walnut/tasks/t7/shots/browser-2026-12-18T15-54-45-054Z.jpg\uff0c\u4e0a\u9762\u5199\u7740 "No current or upcoming requests"\uff0c\u5269 17 \u6b21\u3002\nNot checked: \u8f6e\u503c\u8868\u7531\u82b1\u56ed\u4efb\u52a1\u8bfb\uff0c\u6211\u6ca1\u518d\u8bfb\u3002'
const LABELS = ['\u505c 12/19\u201312/27\uff08\u63a8\u8350\uff09', '\u505c 12/26\u20131/3', '\u8fd9\u6b21\u4e0d\u505c']
const SHOT = '/home/user/.local/state/walnut/tasks/t7/shots/browser-2026-12-18T15-54-45-054Z.jpg'
const NO_REVIEW = /no review on record/

describe('a screenshot shown as proof is no design', () => {
  // Review 2026-12-19: words that name any choice ("plan", "proposed") in the question no longer refuse the proof.
  it.each([
    ['Which proposed week off?'],
    ['\u9009\u54ea\u4e2a\u65b9\u6848\u505c\u5de5\uff1f'],
  ])('the question "%s" with the proof screenshot is not refused for a review', (q) => {
    expect(picturesAreEvidence(q, REPLY, LABELS)).toBe(true)
  })

  it('the leave card with its evidence screenshot is not refused for a review', () => {
    expect(picturesAreEvidence(TITLE, REPLY, LABELS)).toBe(true)
    expect(askClarityRefusal(TITLE, REPLY, LABELS, '') ?? '').not.toMatch(NO_REVIEW)
  })

  it('through the user_kind door too', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: 'his own break from the garden rota', subject: TITLE, detail: REPLY, labels: LABELS })
    if (!v.ok) expect(v.message).not.toMatch(NO_REVIEW)
  })

  // Every picture kind a card can show: only a still image can be proof of how something is now; a page, a
  // drawing or a video is made to show something, and stays a design (review 2026-12-19).
  it.each(['png', 'jpg', 'jpeg', 'gif', 'webp'])('a .%s shown as proof is evidence', (ext) => {
    expect(picturesAreEvidence(TITLE, REPLY.replace(SHOT, SHOT.replace(/\.jpg$/, `.${ext}`)), LABELS)).toBe(true)
  })
  it.each(['html', 'htm', 'svg', 'mp4', 'mov', 'webm'])('a .%s is a design', (ext) => {
    const page = REPLY.replace(SHOT, SHOT.replace(/\.jpg$/, `.${ext}`))
    expect(picturesAreEvidence(TITLE, page, LABELS)).toBe(false)
    expect(askClarityRefusal(TITLE, page, LABELS, '')).toMatch(NO_REVIEW)
  })
})

describe('a design still needs its scored review', () => {
  // Each word that names the picture beside it a design (English, and escaped Chinese: design, plan, rendering,
  // style, look, layout, new version, after the change, preview, prototype, sketch-like, draft, colours, drawing, new screen).
  const WORDS = ['mockup', 'mock-up', 'design', 'layout', 'wireframe', 'prototype', 'preview', 'the new look', 'proposed',
    '\u8bbe\u8ba1', '\u65b9\u6848', '\u6548\u679c\u56fe', '\u6837\u5f0f', '\u6837\u5b50', '\u5e03\u5c40', '\u65b0\u7248', '\u6539\u540e',
    '\u9884\u89c8', '\u539f\u578b', '\u793a\u610f', '\u8349\u56fe', '\u914d\u8272', '\u753b\u6cd5', '\u65b0\u754c\u9762']
  it.each(WORDS)('a picture called "%s" beside it is a design', (word) => {
    const detail = `${REPLY}\n${word}: /home/user/.local/state/walnut/tasks/t7/picker.png`
    expect(picturesAreEvidence(TITLE, detail, LABELS)).toBe(false)
    expect(askClarityRefusal(TITLE, detail, LABELS, '')).toMatch(NO_REVIEW)
  })

  // Review 2026-12-19: designs shown in neutral words around them, each passed as proof before.
  it.each([
    ['its file name calls it one', 'Ship this one?', 'Here it is: /tmp/x/new-design-v2.png'],
    ['its alt text calls it one', 'Ship this one?', 'Here it is: ![mockup of the picker](/tmp/x/p.png)'],
    ['a heading over a list of pictures calls them mockups', 'Which one should we ship?', 'Two mockups:\n- A: /tmp/x/a.png\n- B: /tmp/x/b.png'],
    ['the words before it show a change', 'Ship the send fix?', 'I moved the send key to the left of the box: /tmp/x/after.png'],
    ['the words after it show a change (escaped Chinese: "changed to two columns")', 'Ship it?', 'Here: /tmp/x/after.png \u6539\u6210\u4e24\u680f'],
    ['options of pictures', 'Which one?', 'Option A /tmp/x/a.png and option B /tmp/x/b.png'],
  ])('%s: a design', (_name, q, d) => {
    expect(picturesAreEvidence(q, d, ['Ship it', 'Not yet'])).toBe(false)
    expect(askClarityRefusal(q, d, ['Ship it', 'Not yet'], '')).toMatch(NO_REVIEW)
  })

  it('a question about a screen, with only a screenshot, is a design question', () => {
    const q = 'Title bar: pick A (window buttons on the left, menu icon beside them)?'
    const d = 'My pick, A: /home/user/.local/state/walnut/tasks/t2/titlebar-a.png'
    expect(picturesAreEvidence(q, d, ['Ship title bar A', 'Ship title bar B'])).toBe(false)
    expect(askClarityRefusal(q, d, ['Ship title bar A', 'Ship title bar B'], '')).toMatch(NO_REVIEW)
  })

  it('a choice about a look makes every picture on the card a design', () => {
    const labels = ['Ship the new layout', 'Keep the old one']
    expect(picturesAreEvidence('Ready to switch?', `It is ready: ${SHOT}`, labels)).toBe(false)
  })

  it('a card with no picture is not evidence (nothing to exempt)', () => {
    expect(picturesAreEvidence(TITLE, 'No pictures here.', LABELS)).toBe(false)
  })

  it('a review on record still lets a design through', () => {
    const detail = `${REPLY}\nmockup: /home/user/.local/state/walnut/tasks/t7/picker.png`
    expect(askClarityRefusal(TITLE, detail, LABELS, 'sol: function 8/10, experience 8/10, interface 7/10; nothing to change') ?? '').not.toMatch(NO_REVIEW)
  })
})
