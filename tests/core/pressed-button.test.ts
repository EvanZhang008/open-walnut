/**
 * The line a session reads when the user pressed a button it wrote (src/core/pressed-button.ts), and how a
 * thread card's or a status ask's press is told from typed words (src/core/org/thread-pressed.ts).
 *
 * The case, with invented garden data (2026-12-24): a card offered "turn the pump up, I do it" and "turn the
 * pump up, you click it yourself". He pressed the first, meaning the session does it; it read the bare label
 * as his own words and waited for him for six days.
 */
import { describe, expect, it } from 'vitest'
import { PRESSED_MAX_BYTES, pressedButtonLine } from '../../src/core/pressed-button.js'
import { hintWithPress, pressedOnAsk, pressedOnThread } from '../../src/core/org/thread-pressed.js'
import { threadHintText, type ThreadHintState } from '../../src/core/org/thread-capture.js'
import { emptyThreads, fileMessage, openThread } from '../../src/core/org/threads-model.js'
import { askAnswerText, askFormFrom } from '../../src/core/user-status.js'

const I_DO = 'Turn the pump up, I do it'
const YOU_DO = 'Turn the pump up, you click it yourself'
const PUMP = [{ label: I_DO, detail: 'Through the pump tool, two minutes' }, { label: YOU_DO }, { label: 'Leave it' }]
const PUMP_BUTTONS = `Its buttons: "${I_DO}" (Through the pump tool, two minutes); "${YOU_DO}"; "Leave it".`
const size = (s: string) => Buffer.byteLength(s, 'utf8')
/** CJK characters: three bytes each. */
const wide = (n: number) => '\u6c34\u6cf5'.repeat(n / 2)

describe('the line', () => {
  it('says it was a press, on what, and names every button with the line under it', () => {
    expect(pressedButtonLine({ on: 'decision card', options: PUMP }))
      .toBe(`The user pressed this button on the decision card you wrote; they did not type it. ${PUMP_BUTTONS}`)
    expect(pressedButtonLine({ on: 'letter', options: [{ label: 'Leave it' }] }, 'that task'))
      .toBe('That task pressed this button on the letter you wrote; they did not type it. Its buttons: "Leave it".')
  })

  it('one button is a list of one; none says nothing', () => {
    expect(pressedButtonLine({ on: 'question', options: [{ label: 'Ready' }] })).toMatch(/Its buttons: "Ready"\.$/)
    expect(pressedButtonLine({ on: 'question', options: [] })).toBe('')
    expect(pressedButtonLine({ on: 'question', options: [{ label: '  ' }] })).toBe('')
  })

  it('stays one line, each label inside its quotes', () => {
    const line = pressedButtonLine({ on: 'letter', options: [{ label: 'Open "the gate"\nnow', detail: 'first\n\nsecond' }] })
    expect(line).not.toContain('\n')
    expect(line).toContain('"Open \\"the gate\\" now" (first second)')
  })

  it.each([
    ['five long labels with long details', Array.from({ length: 5 }, (_, i) => ({ label: `Option ${i} ${'x'.repeat(50)}`, detail: 'y'.repeat(300) }))],
    ['the same in three-byte characters', Array.from({ length: 5 }, (_, i) => ({ label: `${i}${wide(78)}`, detail: wide(200) }))],
    ['a Board choice with thirty options', Array.from({ length: 30 }, (_, i) => ({ label: `${i}${wide(60)}` }))],
  ])('never passes the cap: %s', (_n, options) => {
    const line = pressedButtonLine({ on: 'Board choice', options })
    expect(size(line)).toBeLessThanOrEqual(PRESSED_MAX_BYTES)
    expect(line).not.toContain('\ufffd')
  })

  it('cuts the details before any label', () => {
    const labels = Array.from({ length: 5 }, (_, i) => `Bed ${i}: ${'plant the tall ones behind '.repeat(2)}`.trim())
    const line = pressedButtonLine({ on: 'decision card', options: labels.map((label) => ({ label, detail: 'z'.repeat(400) })) })
    for (const label of labels) expect(line).toContain(JSON.stringify(label))
    expect(line).toContain('\u2026)')
    expect(size(line)).toBeLessThanOrEqual(PRESSED_MAX_BYTES)
  })
})

describe('a press on a thread card', () => {
  const AT = '2026-12-24T10:00:00.000Z'
  const opened = () => openThread(emptyThreads('garden-7'), {
    title: 'Turn the pump up?', text: 'Turn the pump up?', reply: 'Turn the pump up?', from: 'node',
    user_kind: 'user_own', user_kind_why: 'It is his own water', options: PUMP,
  }, 'task:garden-7', '2026-12-24T09:00:00.000Z')
  const said = (text: string) => {
    const r = opened()
    const filed = fileMessage(r.file, { text, via: 'follow-up', threadId: r.thread.id, at: AT })
    return { before: r.thread, after: filed.thread, message: filed.message }
  }

  it.each([['the button alone', I_DO], ['the button with words of his under it', `${I_DO}\n\nBefore noon please`]])('%s names the buttons, read before or after its filing', (_n, text) => {
    const { before, after, message } = said(text)
    // The choices left the card with his reply; the message keeps them.
    expect(after.options).toBeUndefined()
    for (const t of [before, after]) {
      const pressed = pressedOnThread(t, message.text, message.took)
      expect(pressed && pressedButtonLine(pressed)).toContain(PUMP_BUTTONS)
    }
  })

  it.each(['Why is it so low?', `${I_DO} but only at night`, 'I do it', `Not yet.\n${I_DO}`])('typed words name none: %s', (text) => {
    const { before, message } = said(text)
    expect(pressedOnThread(before, message.text, message.took)).toBeUndefined()
  })

  it('rides the threads note after where it was filed, and stands alone where nothing about threads is told', () => {
    const hint: ThreadHintState = { threadId: 'th-aaaaaa01', title: 'Turn the pump up?', created: false, duplicate: false, followUp: true, open: [], closed: [] }
    const pressed = { on: 'decision card' as const, options: PUMP }
    expect(threadHintText({ ...hint, pressed })).toBe(`${threadHintText(hint)} ${pressedButtonLine(pressed)}`)
    expect(hintWithPress({ hint }, undefined)).toBe(hint)
    expect(hintWithPress({ hint, silent: true }, undefined)).toBeUndefined()
    expect(threadHintText(hintWithPress({ hint: { ...hint, pressed }, silent: true }, undefined)!)).toBe(pressedButtonLine(pressed))
    expect(hintWithPress(null, undefined)).toBeUndefined()
  })
})

describe('a press on the task\'s own question', () => {
  const askForm = askFormFrom('Turn the pump up today?', 'single', PUMP)
  const press = askAnswerText(askForm, { picked: ['o1'] })

  it('names the options, with words of his after it too, as the web and the phone write them', () => {
    for (const text of [press, askAnswerText(askForm, { picked: ['o1'], words: 'Before noon' }), `${press}\n\nBefore noon`]) {
      const pressed = pressedOnAsk({ askForm }, text)
      expect(pressed && pressedButtonLine(pressed)).toBe(`The user pressed this button on the question you wrote; they did not type it. ${PUMP_BUTTONS}`)
    }
  })

  it('a yes or no names those two', () => {
    const yesNo = askFormFrom('Turn the pump up today?', 'yes_no')
    expect(pressedButtonLine(pressedOnAsk({ askForm: yesNo }, askAnswerText(yesNo, { picked: ['yes'] }))!)).toMatch(/Its buttons: "Yes"; "No"\.$/)
  })

  it('typed words, another question, a bare label and a question with no options name none', () => {
    expect(pressedOnAsk({ askForm }, askAnswerText(askForm, { words: 'only at night' }))).toBeUndefined()
    expect(pressedOnAsk({ askForm }, `Answer to "Open the gate?": ${I_DO}`)).toBeUndefined()
    expect(pressedOnAsk({ askForm }, I_DO)).toBeUndefined()
    expect(pressedOnAsk({ askForm: askFormFrom('Turn the pump up today?') }, press)).toBeUndefined()
    expect(pressedOnAsk(undefined, press)).toBeUndefined()
  })
})
