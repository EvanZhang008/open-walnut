/**
 * A card that asks him to choose carries its choices and says what follows a pick and who does it
 * (src/core/org/ask-choice.ts; 2026-12-21, the CEO's reflection over five VPs: cards that asked him to
 * choose had no buttons, or did not say what his tap starts, and still reached his Needs you). The class
 * guard: each door a card reaches him through refuses both shapes. Invented data; Chinese as escapes.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { asksChoice, choiceCardRefusal, namesAnAction } from '../../../src/core/org/ask-choice.js'
import { askClarityRefusal, turnEndAskRefusal } from '../../../src/core/org/ask-clarity.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { emptyThreads, fileMessage, openThread, updateThread, ThreadError } from '../../../src/core/org/threads-model.js'

const NO_BUTTONS = /has no buttons/
const NO_AFTER = /does not say what happens after they pick/

// "Garden account 4411: close it? (you said in September you wanted to)", "It is still open, $0 for three
// months, its card failed on 10/1. I recommend closing it; one word from you."
const ZH_Q = '\u82b1\u56ed\u8d26\u53f7 4411\uff1a\u8981\u4e0d\u8981\u5173\u95ed\uff08\u4f60 9 \u6708\u8bf4\u8fc7\u60f3\u5173\uff09'
const ZH_BODY = '\u8d26\u53f7\u4ecd\u5f00\u7740\uff0c\u4e09\u4e2a\u6708\u8d26\u5355\u90fd\u662f $0\uff0c\u4f46 10/1 \u8d77\u5361\u9a8c\u8bc1\u5931\u8d25\u3002\u5efa\u8bae\u5173\u95ed\uff0c\u7b49\u4f60\u4e00\u53e5\u8bdd\u3002'
// The shape of the reminder cards: a choice asked, no buttons.
const EN_Q = 'Warn you before the garden sensor battery runs out, or only when it is empty?'
const EN_BODY = 'The sensor battery fell to 12% twice this week. A warning at 20% gives you a day to change it; at 0% you only learn once it stopped. I recommend 20%.'
// Choices that name only which one they are, not what a tap does.
const PICKS = [{ label: '20% (recommended)' }, { label: '0%' }]
const AFTER_EN = 'Once you pick, I set the warning and test it on the sensor.'

describe('a choice asked with no buttons is refused', () => {
  it.each([[ZH_Q, ZH_BODY], [EN_Q, EN_BODY]])('%s', (q, body) => {
    expect(choiceCardRefusal(q, `${q}\n${body}`, [])).toMatch(NO_BUTTONS)
  })
  // Each way of asking a choice (escaped Chinese: which stretch, which watering time, morning or evening,
  // one of two plans, whether to remind first).
  it.each(['Which week works best?', 'Pick one of the two timers', 'Should I water at 5 or at 7?', 'Choose between the two layouts', 'Can we turn it on?', 'Would you like the warning at 20%?', 'Want me to send it?', '\u63d0\u9192\uff1a\u5f00\u4e0d\u5f00', '\u624b\u673a app \u6253\u5f00\u65f6\u95f4\u654f\u611f\u901a\u77e5\u80fd\u529b\u5417',
    '\u4f11\u54ea\u4e00\u6bb5\uff1f', '\u9009\u54ea\u4e2a\u6d47\u6c34\u65f6\u95f4\uff1f', '\u65e9\u4e0a\u6d47\u8fd8\u662f\u665a\u4e0a\u6d47\uff1f', '\u4e24\u4e2a\u65b9\u6848\u4e8c\u9009\u4e00', '\u8981\u4e0d\u8981\u5148\u63d0\u9192\u4f60\uff1f'])('"%s" asks a choice', (q) => {
    expect(asksChoice(q)).toBe(true)
  })
  // Not a choice: a request for his hand, a statement that says "whether", in either language (review 2026-12-22;
  // escaped Chinese: "can you scan the router's code with your phone?", "I checked whether there is another way in").
  it.each(['Can you scan the QR code on your phone to sign in to the router?', 'It is ok to send it here.',
    '\u4f60\u80fd\u7528\u624b\u673a\u626b\u4e00\u4e0b\u8def\u7531\u5668\u7684\u4e8c\u7ef4\u7801\u5417\uff1f', '\u6211\u5df2\u7ecf\u68c0\u67e5\u4e86\u662f\u5426\u6709\u522b\u7684\u5165\u53e3'])('"%s" asks no choice', (q) => {
    expect(asksChoice(q)).toBe(false)
  })
  // A fact only he has, answered in words: no buttons to give (ask_kind text, user_kind user_info).
  it('a free-text question is not refused for buttons, at the turn-end door or a call naming user_info', () => {
    const q = 'Which phone number should the bank call?'
    expect(choiceCardRefusal(q, q, [], { freeText: true })).toBeNull()
    expect(turnEndAskRefusal({ state: 'needs', ask: q, ask_more: 'The bank needs a number to confirm the transfer before Friday; I have none on file.', ask_kind: 'text' }) ?? '').not.toMatch(NO_BUTTONS)
    const v = userKindVerdict({ user_kind: 'user_info', user_kind_why: 'only he knows which number he answers', subject: q, detail: 'The bank needs a number to confirm the transfer before Friday; I have none on file.', labels: [] })
    if (!v.ok) expect(v.message).not.toMatch(NO_BUTTONS)
  })
  // Not a choice: a question only he can answer in words, and "still not fixed?" (escaped Chinese).
  it.each(['What is your flight number?', '\u6c34\u7ba1\u8fd8\u662f\u6ca1\u4fee\u597d\uff1f', '\u4f60\u7684\u822a\u73ed\u53f7\u662f\u591a\u5c11\uff1f'])('"%s" asks no choice', (q) => {
    expect(asksChoice(q)).toBe(false)
    expect(choiceCardRefusal(q, q, [])).toBeNull()
  })
})

describe('a choice card says what follows a pick and who does it', () => {
  // A label that says what its tap does says it on its own (escaped Chinese: send it for review, take
  // 19-27 Dec off, not this time); a name, a letter or a time does not.
  it.each(['Warn at 20% (recommended)', 'Delete the 3 clusters', 'Keep them a week', 'Repaint it now', 'Prune it before the frost', 'Reuse the cracked ones', 'Name it Juniper', 'I am here, resend the code', '\u53d1\u5e03\u9001\u5ba1\uff08\u63a8\u8350\uff09', '\u4f11 12/19\u201312/27', '\u8fd9\u6b21\u4e0d\u4f11'])('"%s" names an action', (l) => {
    expect(namesAnAction(l)).toBe(true)
  })
  it.each(['Option B', 'Plan A (recommended)', 'A', '12/19\u201312/27', 'Morning', '\u65b9\u6848\u4e00', 'Tuesday morning', 'The blue one', 'Monday 9am', 'Bed 4', 'Motor 2', 'Both of them', 'Cool blue', 'South bed', '\u770b\u4e00\u4e0b'])('"%s" names no action', (l) => {
    expect(namesAnAction(l)).toBe(false)
  })
  it('labels that say what their tap does pass', () => {
    expect(choiceCardRefusal(EN_Q, `${EN_Q}\n${EN_BODY}`, [{ label: 'Warn at 20% (recommended)' }, { label: 'Warn at 0%' }])).toBeNull()
  })
  // Two real letters the rule refused in the e2e suites (2026-12-22): a hand step with one button to confirm it.
  it('one button confirming a step of his own hand is no choice; on a question that asks one, it still must say what follows', () => {
    expect(choiceCardRefusal('Sign in on the Mac so the hosts come back', 'Run acmelogin -o on the Mac.', [{ label: 'Done' }])).toBeNull()
    expect(choiceCardRefusal('Locker code: tap when you are here', 'The code goes only to your phone.', [{ label: 'I am here, resend the code' }])).toBeNull()
    expect(choiceCardRefusal('Should I close the garden account?', 'It is still open and costs nothing.', [{ label: 'Yes' }])).toMatch(NO_AFTER)
  })
  it('a detail that only marks the pick says nothing of what follows', () => {
    expect(choiceCardRefusal('Which bed for the squash?', 'Both were dug.', [{ label: 'South bed', detail: '(Recommended)' }, { label: 'East bed', detail: '' }])).toMatch(NO_AFTER)
    expect(choiceCardRefusal('Which bed for the squash?', 'Both were dug.', [{ label: 'South bed', detail: 'Recommended: I plant them there today' }, { label: 'East bed', detail: 'I plant them there today' }])).toBeNull()
  })
  it('buttons with no word of what follows are refused', () => {
    expect(choiceCardRefusal(EN_Q, `${EN_Q}\n${EN_BODY}`, PICKS)).toMatch(NO_AFTER)
  })
  // Words of what was done, or an opinion, are no word of what follows (review 2026-12-22; escaped Chinese:
  // "I read the two layouts, I checked the logs").
  it.each(['I would recommend the first one.', 'It is run nightly.', '\u6211\u770b\u4e86\u4e24\u4e2a\u5e03\u5c40\uff0c\u6211\u67e5\u4e86\u65e5\u5fd7\u3002'])('"%s" says nothing of what follows', (line) => {
    expect(choiceCardRefusal(EN_Q, `${EN_Q}\n${EN_BODY}\n${line}`, PICKS)).toMatch(NO_AFTER)
  })
  it('a line saying what follows passes', () => {
    expect(choiceCardRefusal(EN_Q, `${EN_Q}\n${EN_BODY}\n${AFTER_EN}`, PICKS)).toBeNull()
  })
  it('a line under each choice passes', () => {
    expect(choiceCardRefusal(EN_Q, `${EN_Q}\n${EN_BODY}`, PICKS.map((p) => ({ ...p, detail: 'I set it and test it on the sensor' })))).toBeNull()
  })
  // Each way of saying it (escaped Chinese: after you pick I send the request; once picked a subtask submits the
  // change; I send the prep card the day before; nothing goes out on a press; once decided I start).
  it.each([AFTER_EN, 'Then I open the change and land it.', 'The task will post it once you say so.', 'Nothing is sent before you pick.',
    '\u4f60\u9009\u4e86\u4e4b\u540e\u6211\u5c31\u53d1\u51fa\u7533\u8bf7\u3002', '\u9009\u597d\u540e\u7531\u5b50\u4efb\u52a1\u63d0\u4ea4\u6539\u52a8\u3002', '\u6211\u524d\u4e00\u5929\u53d1\u51c6\u5907\u5361\u3002', '\u6309\u4e0b\u540e\u4e0d\u4f1a\u53d1\u51fa\u4efb\u4f55\u4e1c\u897f\u3002', '\u5b9a\u4e86\u540e\u6211\u5c31\u5f00\u59cb\u3002'])('"%s" says what follows', (line) => {
    expect(choiceCardRefusal(EN_Q, `${EN_Q}\n${EN_BODY}\n${line}`, PICKS)).toBeNull()
  })
})

// The class guard: every door that hands him a card refuses both shapes.
describe('every door refuses a choice with no buttons, or with nothing on what follows', () => {
  const kind = { user_kind: 'user_own', user_kind_why: 'his own sensor and how he wants to hear of it' }
  it('the card read of threads, letters and a task\'s ask (askClarityRefusal, standalone)', () => {
    expect(askClarityRefusal(EN_Q, EN_BODY, [], '', { standalone: true })).toMatch(NO_BUTTONS)
    expect(askClarityRefusal(EN_Q, EN_BODY, PICKS.map((p) => p.label), '', { standalone: true, choices: PICKS })).toMatch(NO_AFTER)
    expect(askClarityRefusal(EN_Q, `${EN_BODY} ${AFTER_EN}`, PICKS.map((p) => p.label), '', { standalone: true, choices: PICKS })).toBeNull()
  })
  it('an explicit call naming its kind (userKindVerdict)', () => {
    const none = userKindVerdict({ ...kind, subject: EN_Q, detail: EN_BODY, labels: [] })
    expect(none.ok).toBe(false)
    if (!none.ok) expect(none.message).toMatch(NO_BUTTONS)
    const after = userKindVerdict({ ...kind, subject: EN_Q, detail: EN_BODY, labels: PICKS.map((p) => p.label), choices: PICKS })
    expect(after.ok).toBe(false)
    if (!after.ok) expect(after.message).toMatch(NO_AFTER)
  })
  it('a task\'s turn-end ask lines', () => {
    expect(turnEndAskRefusal({ state: 'needs', ask: EN_Q, ask_more: EN_BODY })).toMatch(NO_BUTTONS)
    expect(turnEndAskRefusal({ state: 'needs', ask: EN_Q, ask_more: EN_BODY, ask_options: PICKS })).toMatch(NO_AFTER)
    expect(turnEndAskRefusal({ state: 'needs', ask: EN_Q, ask_more: `${EN_BODY} ${AFTER_EN}`, ask_options: PICKS })).toBeNull()
  })
})

describe('the class guard: no door skips it', () => {
  // Every call of the door check in src reads a card standalone (so ask-choice.ts runs), or is named here with why not.
  const EXEMPT: Record<string, string> = {
    'src/core/org/ask-clarity.ts:askUserQuestionRefusal': 'an AskUserQuestion prompt stands in the chat right under the work it follows',
  }
  it('every caller of askClarityRefusal passes standalone, or is exempt with its reason', () => {
    const root = path.resolve(__dirname, '../../..')
    const files: string[] = []
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.ts$/.test(e.name)) files.push(f) } }
    walk(path.join(root, 'src'))
    const bad: string[] = []
    let calls = 0
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8')
      for (const m of text.matchAll(/askClarityRefusal\(/g)) {
        if (/export function askClarityRefusal\($/.test(text.slice(Math.max(0, m.index! - 40), m.index! + 18))) continue
        calls++
        const call = text.slice(m.index!, m.index! + 900)
        const fn = [...text.slice(0, m.index!).matchAll(/(?:export )?function (\w+)/g)].pop()?.[1] ?? '?'
        const key = `${path.relative(root, f)}:${fn}`
        if (!/standalone: true/.test(call) && !EXEMPT[key]) bad.push(key)
      }
    }
    expect(bad).toEqual([])
    // The doors as of 2026-12-22: user-kind.ts, threads-model.ts (a reworded ask), the turn-end lines, AskUserQuestion.
    expect(calls).toBeGreaterThanOrEqual(4)
  })

  const kind = { user_kind: 'user_own', user_kind_why: 'his own sensor and how he wants to hear of it' }
  const code = (fn: () => unknown): string => { try { fn() } catch (e) { return e instanceof ThreadError ? e.code : String(e) } return 'passed' }
  it('a thread door answers a choice with no buttons as 409 needs_options: opened, moved to needs, or reworded', () => {
    expect(code(() => openThread(emptyThreads('lead-1'), { title: EN_Q, text: EN_BODY, from: 'node', ...kind }, 'task:lead-1', '2026-12-22T00:00:00.000Z'))).toBe('needs_options')
    const f = fileMessage(emptyThreads('lead-1'), { text: 'how should the sensor warn me?', via: 'chat', at: '2026-12-22T00:00:00.000Z' })
    expect(code(() => updateThread(f.file, f.thread.id, { state: 'needs', ask: EN_Q, reply: EN_BODY, ...kind }, 'task:lead-1', '2026-12-22T00:01:00.000Z'))).toBe('needs_options')
    const asked = updateThread(f.file, f.thread.id, { state: 'needs', ask: 'Turn on the sensor warning at 20%?', reply: `${EN_BODY} ${AFTER_EN}`, options: [{ label: 'Turn it on at 20%' }, { label: 'Leave it off' }], ...kind }, 'task:lead-1', '2026-12-22T00:01:00.000Z').file
    expect(code(() => updateThread(asked, f.thread.id, { ask: EN_Q, options: [] }, 'task:lead-1', '2026-12-22T00:02:00.000Z'))).toBe('needs_options')

    // Only its summary changes: its stored buttons are read with their own lines, not by their labels alone (2026-12-22).
    const lined = [{ label: '20%', detail: 'I set it and test it on the sensor' }, { label: '0%', detail: 'I change nothing' }]
    const waiting = updateThread(f.file, f.thread.id, { state: 'needs', ask: EN_Q, reply: EN_BODY, options: lined, ...kind }, 'task:lead-1', '2026-12-22T00:01:00.000Z').file
    expect(code(() => updateThread(waiting, f.thread.id, { reply: `${EN_BODY} It fell to 11% today.` }, 'task:lead-1', '2026-12-22T00:02:00.000Z'))).toBe('passed')

    // A fact he answers in words (a name for a label), handed with no buttons, reworded: still no buttons asked (review 2026-12-22).
    const fact = openThread(emptyThreads('lead-1'), { title: 'Seed order delivery name', text: 'Which name should the seed shop print on the delivery label? The order ships Friday; none is on file.', from: 'node', user_kind: 'user_info', user_kind_why: 'only he knows the name he wants on it' }, 'task:lead-1', '2026-12-22T00:00:00.000Z')
    expect(code(() => updateThread(fact.file, fact.thread.id, { ask: 'Which name goes on the seed delivery label?' }, 'task:lead-1', '2026-12-22T00:01:00.000Z'))).toBe('passed')
  })

  // 2026-12-23, QA: a title sent alone on such a card came back 409 for what its choices left unsaid.
  it('a card already waiting on him is judged only by a write that changes what he is asked: the op and a card line alike', () => {
    const f = fileMessage(emptyThreads('lead-1'), { text: 'how should the sensor warn me?', via: 'chat', at: '2026-12-22T00:00:00.000Z' })
    const lined = [{ label: '20%', detail: 'I set it and test it on the sensor' }, { label: '0%', detail: 'I change nothing' }]
    const { file, thread } = updateThread(f.file, f.thread.id, { state: 'needs', ask: EN_Q, reply: EN_BODY, options: lined, ...kind }, 'task:lead-1', '2026-12-22T00:01:00.000Z')
    // As a card stored before the rule: its choices say nothing of what a tap starts.
    const bare = thread.options!.map(({ detail: _d, ...o }) => o)
    const old = { ...file, threads: file.threads.map((t) => (t.id === thread.id ? { ...t, options: bare } : t)) }
    const later = '2026-12-22T00:02:00.000Z'
    for (const [by, opts] of [['task:lead-1', {}], ['task:other-1', { author: true }], ['task:lead-1', { line: true }]] as const) {
      const write = (patch: Parameters<typeof updateThread>[2]) => code(() => updateThread(old, thread.id, patch, by, later, undefined, opts))
      const door = `${by} ${JSON.stringify(opts)}`
      expect(updateThread(old, thread.id, { title: 'Sensor battery warning' }, by, later, undefined, opts).thread.title, door).toBe('Sensor battery warning')
      for (const untouched of [{ snooze: '4h' }, { add_tasks: ['task-2'] }, { title: 'Sensor battery', ask: EN_Q, reply: EN_BODY, options: bare }]) expect(write(untouched), door).toBe('passed')
      for (const reworded of [{ ask: `${EN_Q} Which one?` }, { reply: `${EN_BODY} It fell to 11% today.` }, { options: [{ label: '15%' }, { label: '0%' }], decision: 'same' as const }]) expect(write(reworded), door).toBe('user_kind')
    }
  })
})
