/**
 * The line a session reads when the user pressed a button it wrote (src/core/pressed-button.ts), and how a
 * thread card's or a status ask's press is told from typed words (src/core/org/thread-pressed.ts).
 *
 * The case, with garden data: a card offers "turn the pump up, I do it" and "turn the pump up, you click it
 * yourself". A press on the first means the session does it. Read as typed words, the bare label would say the
 * person does it, and the session would wait for them.
 */
import { describe, expect, it } from 'vitest'
import { buttonsIn, PRESSED_MAX_BYTES, pressedButtonLine } from '../../src/core/pressed-button.js'
import { hintWithPress, pressedOnAsk, pressedOnThread } from '../../src/core/org/thread-pressed.js'
import { threadHintText, type ThreadHintState } from '../../src/core/org/thread-capture.js'
import { pressIn, type PressRef } from '../../src/core/org/box-ref.js'
import { buildChoicePrompt } from '../../src/core/boards/board-delivery.js'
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
      .toBe(`The user pressed this button on the decision card on this thread; they did not type it. ${PUMP_BUTTONS}`)
    expect(pressedButtonLine({ on: 'letter', options: [{ label: 'Leave it' }] }, 'that task'))
      .toBe('That task pressed this button on the letter you wrote; they did not type it. Its buttons: "Leave it".')
  })

  it('a label with more words after it names the button and leaves the rest to the user: never a press', () => {
    expect(pressedButtonLine({ on: 'question', options: [{ label: 'Yes' }, { label: 'No' }], picked: ['No'], more: true }))
      .toBe('The user\'s message opens with the button "No" of the question you wrote; the words after it are their own. Its buttons: "Yes"; "No".')
    expect(pressedButtonLine({ on: 'decision card', options: PUMP, picked: [I_DO], more: true }))
      .toBe(`The user's message opens with the button "${I_DO}" of the decision card on this thread; the words after it are their own. ${PUMP_BUTTONS}`)
  })

  it('several options picked at once are several buttons', () => {
    const options = [{ label: 'Beans' }, { label: 'Peas' }, { label: 'Kale' }]
    expect(pressedButtonLine({ on: 'question', options, picked: ['Beans', 'Kale'] }))
      .toBe('The user pressed these buttons on the question you wrote; they did not type them. Its buttons: "Beans"; "Peas"; "Kale".')
    expect(pressedButtonLine({ on: 'question', options, picked: ['Beans', 'Kale'], more: true }))
      .toContain('opens with the buttons "Beans", "Kale" of the question you wrote; the words after them are their own.')
  })

  it('typed words read as a pick: his words as typed, and the button they were read as', () => {
    expect(pressedButtonLine({ on: 'Board choice', options: [{ label: I_DO }, { label: 'Leave it' }], picked: [I_DO], typed: 'I do it' }))
      .toBe(`The user typed "I do it"; Walnut read it as the button "${I_DO}". Its buttons: "${I_DO}"; "Leave it".`)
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
    const labels = options.map((o) => o.label)
    for (const how of [{}, { picked: [labels[0]!], more: true as const }, { picked: labels.slice(0, 5), more: true as const }, { picked: [labels[0]!], typed: labels[0]! }, { picked: labels.slice(0, 5), more: true as const, ask: wide(300) }]) {
      const line = pressedButtonLine({ on: 'Board choice', options, ...how })
      expect(size(line)).toBeLessThanOrEqual(PRESSED_MAX_BYTES)
      expect(line).not.toContain('\ufffd')
    }
  })

  it('cuts the details before any label', () => {
    const labels = Array.from({ length: 5 }, (_, i) => `Bed ${i}: ${'plant the tall ones behind '.repeat(2)}`.trim())
    const line = pressedButtonLine({ on: 'decision card', options: labels.map((label) => ({ label, detail: 'z'.repeat(400) })) })
    for (const label of labels) expect(line).toContain(JSON.stringify(label))
    expect(line).toContain('\u2026)')
    expect(size(line)).toBeLessThanOrEqual(PRESSED_MAX_BYTES)
  })
})

describe('buttonsIn: which button a message is, or opens with', () => {
  const labels = ['Turn the pump up', I_DO, 'Leave it']
  it.each<[string, string, Parameters<typeof buttonsIn>[2], ReturnType<typeof buttonsIn>]>([
    ['exactly a label', I_DO, {}, { picked: [I_DO] }],
    ['the longest label that fits, never a shorter one with the rest as his words', I_DO, { card: true }, { picked: [I_DO] }],
    ['a label with words under it', 'Leave it\n\nBefore noon', {}, { picked: ['Leave it'], more: true }],
    ['a label and his words, as a card sends them', 'Leave it. On Monday', { card: true }, { picked: ['Leave it'], more: true }],
    ['a typed sentence that opens with a label', 'Leave it, I do it on Monday', { card: true }, null],
    ['the same in a plain message', 'Leave it, I do it on Monday', {}, null],
    ['the label in other case, typed', 'leave it', { card: true }, null],
    ['a piece of a label', 'I do it', { card: true }, null],
    ['two labels, where several can be picked', `Leave it, ${I_DO}`, { card: true, several: true }, { picked: ['Leave it', I_DO] }],
    ['two labels and his words, where several can be picked', `Leave it, ${I_DO}. At noon`, { card: true, several: true }, { picked: ['Leave it', I_DO], more: true }],
    ['a typed sentence that opens with a label, where several can be picked', 'Leave it, I do it on Monday', { card: true, several: true }, null],
    ['two labels where one can be picked', `Leave it, ${I_DO}`, { card: true }, null],
    ['nothing', '  ', {}, null],
  ])('%s', (_n, text, how, want) => {
    expect(buttonsIn(text, labels, how)).toEqual(want)
  })
})

describe('a Board choice answered in words', () => {
  const html = '<walnut-choice id="pump" title="Turn the pump up?" options="up:Turn the pump up,leave:Leave it"></walnut-choice>'
  const prompt = (said?: string, by = {}) => buildChoicePrompt(html, 'pump', { option: 'leave', label: 'Leave it', at: '2026-12-24T10:00:00.000Z', ...by }, undefined, said)

  it('is a press only when nobody typed it, or the words are exactly the label', async () => {
    for (const said of [undefined, 'Leave it']) {
      expect(await prompt(said)).toContain('the user chose option 2 "Leave it"')
      expect(await prompt(said)).toContain('The user pressed this button on the Board choice you wrote; they did not type it.')
    }
  })

  it('names who typed it, a task answering in his place too', async () => {
    const read = await prompt('leave', { by: 'task:hose-2', by_name: 'the task "Hose"' })
    expect(read).toContain('On your Board the task "Hose" typed words that Walnut read as option 2 "Leave it" for "Turn the pump up?" (choice pump):\n\n> leave\n\n')
    expect(read).toContain('The task "Hose" typed "leave"; Walnut read it as the button "Leave it". Its buttons: "Turn the pump up"; "Leave it".')
    expect(read).not.toContain('pressed')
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
      const pressed = pressedOnThread(t, message.text, message.took, 'press')
      expect(pressed && pressedButtonLine(pressed)).toBe(text === I_DO
        ? `The user pressed this button on the decision card on this thread; they did not type it. ${PUMP_BUTTONS}`
        : `The user's message opens with the button "${I_DO}" of the decision card on this thread; the words after it are their own. ${PUMP_BUTTONS}`)
    }
  })

  it.each(['Why is it so low?', `${I_DO} but only at night`, 'I do it', `Not yet.\n${I_DO}`])('typed words name none: %s', (text) => {
    const { before, message } = said(text)
    expect(pressedOnThread(before, message.text, message.took)).toBeUndefined()
  })

  it('rides the threads note after where it was filed, and stands alone where nothing about threads is told', () => {
    const hint: ThreadHintState = { threadId: 'th-aaaaaa01', title: 'Turn the pump up?', created: false, duplicate: false, followUp: true, open: [], closed: [] }
    const pressed = { on: 'decision card' as const, options: PUMP }
    expect(threadHintText({ ...hint, pressed })).toBe(threadHintText(hint).replace('filed there.', `filed there. ${pressedButtonLine(pressed)}`))
    expect(hintWithPress({ hint }, undefined)).toBe(hint)
    expect(hintWithPress({ hint, silent: true }, undefined)).toBeUndefined()
    expect(threadHintText(hintWithPress({ hint: { ...hint, pressed }, silent: true }, undefined)!)).toBe(pressedButtonLine(pressed))
    expect(hintWithPress(null, undefined)).toBeUndefined()
  })
})

describe('a press on the task\'s own question', () => {
  const askForm = askFormFrom('Turn the pump up today?', 'single', PUMP)
  const press = askAnswerText(askForm, { picked: ['o1'] })

  const told = (form: typeof askForm, text: string, press?: PressRef) => { const p = pressedOnAsk({ askForm: form }, text, press); return p && pressedButtonLine(p) }

  it('names the options; with words of his after it, as the web and the phone write them, the words are his', () => {
    expect(told(askForm, press, { ask: 'ask-pump', pick: I_DO })).toBe(`The user pressed this button on the question you wrote; they did not type it. ${PUMP_BUTTONS}`)
    // A send that does not say how he gave it: nothing is claimed of that.
    expect(told(askForm, press)).toBe(`The user chose this option on the question you wrote. ${PUMP_BUTTONS}`)
    expect(told(askForm, press, { ask: 'ask-pump' })).toBe(`The user typed ${JSON.stringify(I_DO)}; Walnut read it as the button ${JSON.stringify(I_DO)}. ${PUMP_BUTTONS}`)
    for (const text of [askAnswerText(askForm, { picked: ['o1'], words: 'Before noon' }), `${press}\n\nBefore noon`]) {
      expect([told(askForm, text), told(askForm, text, { ask: 'ask-pump' })]).toEqual([undefined, undefined])
      expect(told(askForm, text, { ask: 'ask-pump', pick: I_DO })).toBe(`The user's message opens with the button "${I_DO}" of the question you wrote; the words after it are their own. ${PUMP_BUTTONS}`)
    }
  })

  it('from a question\'s box in the chat, on no thread: an older page names there no option he pressed, so nothing is claimed of how', () => {
    const box = (pick?: string) => pressIn({ holdBox: { ask: 'ask-pump', ...(pick ? { pick } : {}) } })
    expect(told(askForm, press, box())).toBe(`The user chose this option on the question you wrote. ${PUMP_BUTTONS}`)
    expect(told(askForm, press, box(I_DO))).toBe(`The user pressed this button on the question you wrote; they did not type it. ${PUMP_BUTTONS}`)
    expect(pressIn({ threadId: 'th-aaaaaa01', threadPress: { ask: 'ask-pump' }, holdBox: { ask: 'ask-other', pick: 'No' } })).toEqual({ ask: 'ask-pump' })
  })

  it('words he typed that start with a label name no button', () => {
    const yesNo = askFormFrom('Water the south bed on Sunday?', 'yes_no')
    expect(told(yesNo, askAnswerText(yesNo, { words: 'No, I do it myself on Monday' }))).toBeUndefined()
  })

  it('several options ticked at once are all named as buttons, none as his own words', () => {
    const multi = askFormFrom('Which beds today?', 'multi', [{ label: 'Beans' }, { label: 'Peas' }, { label: 'Kale' }])
    expect(told(multi, askAnswerText(multi, { picked: ['o1', 'o3'] }), { ask: 'ask-beds', pick: 'Beans, Kale' })).toMatch(/^The user pressed these buttons on the question you wrote; they did not type them\./)
    expect(told(multi, askAnswerText(multi, { picked: ['o1', 'o3'], words: 'At noon' }), { ask: 'ask-beds', pick: 'Beans, Kale' }))
      .toContain('opens with the buttons "Beans", "Kale"')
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
