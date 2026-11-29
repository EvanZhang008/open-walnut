/**
 * A card that asks the user shows more than its question, and its lettered choices say what they
 * are (src/core/org/ask-card-context.ts, refused through ask-clarity.ts). 2026-11-29: two Needs you
 * cards within ten minutes showed their question twice and nothing else; one had buttons "do A" and
 * "B: ..." with no word of what A was, on a screen design nobody linked. The cards here are
 * invented ones of the same shape (the Chinese ones escaped), never his.
 */
import { describe, it, expect } from 'vitest'
import { askClarityRefusal, askUserQuestionRefusal, backgroundBeyond, boardChoiceRefusal, showsOnlyItsQuestion, turnEndAskRefusal, unexplainedOption } from '../../../src/core/org/ask-clarity.js'
import { BACKGROUND_MIN, SELF_CONTAINED_MIN } from '../../../src/core/org/ask-card-context.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { emptyThreads, fileMessage, openThread, threadCardShown, updateThread, ThreadError } from '../../../src/core/org/threads-model.js'
import { thinFinding } from '../../../src/core/org/thread-audit-rules.js'

const at = (min: number) => new Date(Date.UTC(2026, 10, 29, 17, min)).toISOString()
const KIND = { user_kind: 'credentials', user_kind_why: 'It revokes a machine credential' } as const

// "Revoke and reissue the token the build host uses for the cloud?" and its reason.
const ZH_TOKEN = '\u8981\u4e0d\u8981\u628a\u6784\u5efa\u673a\u8fde\u4e91\u7aef\u7528\u7684\u4ee4\u724c\u540a\u9500\u5e76\u91cd\u53d1'
const ZH_REASON = '\u6211\u63a8\u8350\u540a\u9500\uff1a\u8fd9\u4e2a\u4ee4\u724c\u6628\u5929\u51fa\u73b0\u5728\u4e00\u4efd\u5171\u4eab\u7684\u65e5\u5fd7\u91cc\uff0c\u91cd\u53d1\u53ea\u8981\u4e24\u5206\u949f\u3002'
// "Build the 'which machine keeps the backups' screen by plan A? (I recommend A, with the two look changes)"
const ZH_DESIGN = '\u300c\u5907\u4efd\u7531\u54ea\u53f0\u673a\u5668\u8d1f\u8d23\u300d\u7684\u754c\u9762\u662f\u5426\u6309\u65b9\u6848 A \u505a\uff08\u6211\u63a8\u8350 A\uff0c\u8fde\u4e24\u5904\u6837\u5b50\u6539\u52a8\uff09'
// "Do A, with the look changes", "Do A, without them", "By B: list it per machine on the hosts page", "By C: no choice, place it automatically".
const ZH_LABELS = ['\u6309 A \u505a\uff0c\u6837\u5b50\u6539\u52a8\u4e5f\u505a', '\u6309 A \u505a\uff0c\u6837\u5b50\u6539\u52a8\u4e0d\u505a', '\u6309 B\uff1a\u5728\u673a\u5668\u9875\u6309\u673a\u5668\u5217\u51fa', '\u6309 C\uff1a\u4e0d\u7ed9\u9009\uff0c\u81ea\u52a8\u653e']
// "Plan A is a machine picker in every row, automatic by default."
const ZH_A_MEANS = '\u65b9\u6848 A \u662f\u5728\u6bcf\u4e00\u884c\u653e\u4e00\u4e2a\u673a\u5668\u4e0b\u62c9\uff0c\u9ed8\u8ba4\u81ea\u52a8\u3002'
const EN_TOKEN = 'Revoke and reissue the token the build host uses for the cloud?'
const EN_REASON = 'I recommend revoking it: the token showed up in a shared log yesterday, and a new one takes two minutes.'
const REVIEW = 'sol: function 8/10, experience 8/10, interface 7/10; fixed the row height'

const refusal = (run: () => unknown): string => { try { run(); return '' } catch (err) { if (!(err instanceof ThreadError)) throw err; return err.message } }

describe('what he reads beyond the question', () => {
  it('the question said again is nothing: the same words, a part of them, or nearly the same', () => {
    for (const q of [EN_TOKEN, ZH_TOKEN]) {
      expect(backgroundBeyond({ headlines: [q], body: [q] })).toBe(0)
      expect(backgroundBeyond({ headlines: [q, q], body: [`${q}\n\n${q}`] })).toBe(0)
      expect(showsOnlyItsQuestion({ headlines: [q], body: [q] })).toBe(true)
    }
    expect(backgroundBeyond({ headlines: [EN_TOKEN], body: ['Revoke and reissue the token the build host uses?'] })).toBe(0)
    expect(backgroundBeyond({ headlines: [EN_TOKEN], body: ['Revoke the token the build host uses for the cloud, and reissue it?'] })).toBeLessThan(BACKGROUND_MIN)
  })

  it('a clause of its own counts, once; a path or link counts; a few words do not', () => {
    expect(showsOnlyItsQuestion({ headlines: [EN_TOKEN], body: [`${EN_TOKEN} ${EN_REASON}`] })).toBe(false)
    expect(showsOnlyItsQuestion({ headlines: [ZH_TOKEN], body: [`${ZH_TOKEN}\uff1f${ZH_REASON}`] })).toBe(false)
    expect(showsOnlyItsQuestion({ headlines: ['Restart the Mac now to finish the update?'], body: ['It takes 5 minutes.'] })).toBe(false)
    expect(showsOnlyItsQuestion({ headlines: ['Publish the release notes?'], body: ['https://example.com/notes'] })).toBe(false)
    for (const few of ['Please decide', 'I recommend yes.', 'Where?', 'Thanks!', '\u6211\u63a8\u8350\u540c\u610f\u3002']) expect(showsOnlyItsQuestion({ headlines: [EN_TOKEN], body: [few] }), few).toBe(true)
    // A short reason with its number is a fact (six Chinese characters and "40": I recommend moving, it saves 40 minutes).
    expect(showsOnlyItsQuestion({ headlines: [ZH_TOKEN], body: ['\u63a8\u8350\u642c\uff1a\u7701 40 \u5206\u949f\u3002'] })).toBe(false)
    const twice = backgroundBeyond({ headlines: [EN_TOKEN], body: [EN_REASON, EN_REASON] })
    expect(twice).toBe(backgroundBeyond({ headlines: [EN_TOKEN], body: [EN_REASON] }))
  })

  it('one long sentence that carries its own reason needs nothing under it', () => {
    const whole = 'Please sign in again on the dev box to renew its certificate, or the change that lets the reviewer approve read-only requests cannot be pushed.'
    expect(whole.replace(/[^a-z]/gi, '').length).toBeGreaterThanOrEqual(SELF_CONTAINED_MIN)
    expect(showsOnlyItsQuestion({ headlines: [whole], body: [whole] })).toBe(false)
    // The last headline is the question he reads: a long title of his own does not carry a short ask.
    expect(showsOnlyItsQuestion({ headlines: [whole, 'Sign in now?'], body: ['Sign in now?'] })).toBe(true)
  })
})

describe('a choice named by a letter says what it is', () => {
  const un = (q: string, detail: string, labels: Array<string | { label: string; detail?: string }>) => unexplainedOption(q, detail, labels.map((l) => (typeof l === 'string' ? { label: l } : l)))

  it('names nothing explains: the card as it was, and its English shape', () => {
    expect(un(ZH_DESIGN, '', ZH_LABELS)).toEqual({ label: ZH_LABELS[0], key: 'A' })
    expect(un('Should we go with Option A or Option B?', '', ['Option A', 'Option B'])?.key).toBe('A')
    expect(un('Build the picker by plan A? (I recommend A, with the two look changes)', '', ['Do it by Plan A', 'B: list it per machine'])?.key).toBe('A')
    expect(un('\u7528\u65b9\u6848\u4e00\u8fd8\u662f\u65b9\u6848\u4e8c\uff1f', '', ['\u65b9\u6848\u4e00', '\u65b9\u6848\u4e8c'])?.key).toBe('\u4e00')
    expect(un('Pick one', '', ['A', 'B'])?.key).toBe('A')
  })

  it('explained anywhere on the card: the summary, a list, a label of its own, a choice\'s own line', () => {
    expect(un(ZH_DESIGN, ZH_A_MEANS, ZH_LABELS)).toBeNull()
    expect(un('Which one?', 'Option A keeps the picker in each plugin row. Option B moves it to the hosts page.', ['Option A', 'Option B'])).toBeNull()
    expect(un('Which one?', 'A. One picker in each plugin row\nB) A list per machine on the hosts page', ['Do it by Plan A', 'Do it by Plan B'])).toBeNull()
    expect(un('Where does the picker go?', '', ['A: one picker in each plugin row', 'B: a list per machine on the hosts page'])).toBeNull()
    expect(un('Which plan?', '', [{ label: 'Plan A', detail: 'Keep the picker in each plugin row' }, { label: 'Plan B', detail: 'Move it to the hosts page' }])).toBeNull()
    expect(un('\u7528\u65b9\u6848\u4e00\u8fd8\u662f\u65b9\u6848\u4e8c\uff1f', '\u65b9\u6848\u4e00\u662f\u6bcf\u665a\u5168\u91cf\u5907\u4efd\uff0c\u65b9\u6848\u4e8c\u662f\u6bcf\u5c0f\u65f6\u589e\u91cf\u5907\u4efd\u3002', ['\u65b9\u6848\u4e00', '\u65b9\u6848\u4e8c'])).toBeNull()
  })

  // Review 2026-11-29: each of these says what A and B are, and each was refused as naming nothing.
  it.each([
    ['bold around the name and its colon', '**A:** one picker in each plugin row\n**B:** a list per machine on the hosts page'],
    ['a table', '| Plan | What it does |\n|---|---|\n| A | one picker in each plugin row |\n| B | a list per machine on the hosts page |'],
    ['a heading with its meaning under it', '### Option A\nOne picker in each plugin row.\n\n### Option B\nA list per machine on the hosts page.'],
    ['a name on a line of its own', 'A:\none picker in each plugin row\nB:\na list per machine on the hosts page'],
    ['a bold list item', '- **A**: one picker in each plugin row\n- **B**: a list per machine on the hosts page'],
  ])('the ways a reply lists its choices explain them: %s', (_name, detail) => {
    expect(un('Where does the picker go?', detail, ['Option A', 'Option B'])).toBeNull()
    expect(un('Where does the picker go?', detail, ['Do it by Plan A', 'Do it by Plan B'])).toBeNull()
  })

  it('a numbered list explains choices named by number; a number with no list line does not', () => {
    expect(un('Which one?', '1. One picker in each plugin row\n2) A list per machine on the hosts page', ['Option 1', 'Option 2'])).toBeNull()
    expect(un('Which one?', 'We looked at 1 host and 2 plugins.', ['Option 1', 'Option 2'])?.key).toBe('1')
  })

  it('a name on a line of its own is explained only by his text under it, never by the next choice', () => {
    expect(un('Pick one', '', ['Option A', 'Keep the picker where it is today'])?.key).toBe('A')
    expect(un('Pick one', 'Option A\n\nOption B', ['Option A', 'Option B'])?.key).toBe('A')
    // Review 2026-11-29 (round 2): the line under a bare name is the next choice with its own meaning.
    expect(un('Pick one', '- A\n- B: one card per machine, with its own chart', ['Option A', 'Option B'])?.key).toBe('A')
    expect(un('Pick one', 'A:\nB: one card per machine, with its own chart', ['Option A', 'Option B'])?.key).toBe('A')
    expect(un('Pick one', 'Option A\nOption B: one card per machine, with its own chart', ['Option A', 'Option B'])?.key).toBe('A')
  })

  it('words that only look like one are left alone', () => {
    expect(un('Should I plan a meeting with the team about the design a week from now?', '', ['Book it for Tuesday', 'Skip it'])).toBeNull()
    expect(un('How many replicas should the service run?', '', ['1', '2', '3'])).toBeNull()
    expect(un('Run the A/B test on the checkout page?', '', ['Run the test for a week', 'Skip it'])).toBeNull()
    expect(un('\u6309 1 \u5c0f\u65f6\u8ba1\u8d39\u8fd8\u662f\u6309\u5929\u8ba1\u8d39\uff1f', '', ['\u6309\u5c0f\u65f6\u8ba1\u8d39', '\u6309\u5929\u8ba1\u8d39'])).toBeNull()
    expect(un('Design 2 pages for the onboarding, or use 3 hosts for the demo?', '', ['Two pages', 'Three hosts'])).toBeNull()
  })
})

describe('the refusal', () => {
  const std = { standalone: true } as const

  it('names everything the card lacks at once: the design page, the letter, the background', () => {
    const why = askClarityRefusal(ZH_DESIGN, '', ZH_LABELS, '', { ...std, shown: { headlines: [ZH_DESIGN], body: [ZH_DESIGN] } }) ?? ''
    expect(why).toMatch(/pick between designs \(A, B, C\) of something on screen and shows no design page/)
    expect(why).toMatch(/names A, and nothing on the card says what A is/)
    expect(why).toMatch(/says too little to decide on: under its question it only says the question again/)
  })

  it('the same card with what it lacked goes through', () => {
    const body = `${ZH_DESIGN}\u3002${ZH_A_MEANS} /home/user/tasks/t1/backup-host-design.html`
    const shown = { headlines: [ZH_DESIGN], body: [body] }
    // The page is a picture: it needs its review, as any design shown to him.
    expect(askClarityRefusal(ZH_DESIGN, body, ZH_LABELS, '', { ...std, shown })).toMatch(/no review on record/)
    expect(askClarityRefusal(ZH_DESIGN, body, ZH_LABELS, REVIEW, { ...std, shown })).toBeNull()
  })

  it('lettered choices of something that is no screen need no page, only their meaning', () => {
    const q = 'Back up by plan A or plan B?'
    expect(askClarityRefusal(q, '', ['Plan A', 'Plan B'], '', std)).toMatch(/names A, and nothing on the card says what A is/)
    expect(askClarityRefusal(q, 'Plan A is a full copy every night. Plan B is an hourly copy of what changed, which costs twice the storage.', ['Plan A', 'Plan B'], '', std)).toBeNull()
  })
})

describe('every door refuses the card as it was', () => {
  const labels = ['Revoke it and issue a new one', 'Leave it as it is']
  const choices = labels.map((label) => ({ label }))

  it('a thread handed to him: opened, moved to needs, or reworded while it waits', () => {
    const base = fileMessage(emptyThreads('lead-1'), { text: 'is the build host token safe?', via: 'chat', at: at(0) }).file
    const id = base.threads[0].id
    const bare = { state: 'needs' as const, ask: EN_TOKEN, reply: EN_TOKEN, options: choices, ...KIND }
    expect(refusal(() => updateThread(base, id, bare, 'task:lead-1', at(1)))).toMatch(/says too little to decide on/)
    const good = updateThread(base, id, { ...bare, reply: `${EN_TOKEN} ${EN_REASON}` }, 'task:lead-1', at(1))
    expect(good.thread.state).toBe('needs')
    // While it waits: a summary that is the question again takes the background off his card.
    expect(refusal(() => updateThread(good.file, id, { reply: EN_TOKEN }, 'task:lead-1', at(2)))).toMatch(/says too little to decide on/)
    expect(refusal(() => updateThread(good.file, id, { options: [{ label: 'Do it by Plan A' }, { label: 'Do it by Plan B' }], decision: 'same' }, 'task:lead-1', at(2)))).toMatch(/names A, and nothing on the card says what A is/)
    // His own writes are never judged.
    expect(updateThread(base, id, { state: 'needs', reply: EN_TOKEN }, 'human', at(1)).thread.state).toBe('needs')
    // Opened by the node, with the question as its whole post.
    const open = (text: string, reply?: string) => refusal(() => openThread(emptyThreads('lead-1'), { title: EN_TOKEN, text, ...(reply ? { reply } : {}), from: 'node', options: choices, ...KIND }, 'task:lead-1', at(0)))
    expect(open(EN_TOKEN)).toMatch(/says too little to decide on/)
    expect(open(EN_TOKEN, EN_TOKEN)).toMatch(/says too little to decide on/)
    expect(open(EN_TOKEN, `${EN_TOKEN} ${EN_REASON}`)).toBe('')
  })

  it('a thread\'s card as he reads it: title and ask, then the summary, else the first line of the post, and each choice\'s own line', () => {
    expect(threadCardShown({ title: 'T', ask: 'Q?', summary: 'S', opener: 'first\nsecond', options: [{ label: 'x', detail: 'its line' }] })).toEqual({ headlines: ['T', 'Q?'], body: ['S', 'its line'] })
    expect(threadCardShown({ title: 'T', opener: '\nfirst\nsecond' })).toEqual({ headlines: ['T'], body: ['first'] })
  })

  it('a task\'s Needs you set by a call, a decision letter (userKindVerdict)', () => {
    expect(userKindVerdict({ ...KIND, subject: 'Revoke the build host token?', detail: 'Revoke the build host token?', labels, choices })).toMatchObject({ ok: false })
    expect(userKindVerdict({ ...KIND, subject: EN_TOKEN, detail: EN_REASON, labels, choices }).ok).toBe(true)
    const lettered = userKindVerdict({ ...KIND, subject: 'Rotate the keys by plan A or plan B?', detail: 'Both rotate every key of the fleet within the week, and neither needs a restart.', labels: ['Plan A', 'Plan B'], choices: [{ label: 'Plan A' }, { label: 'Plan B' }] })
    expect(!lettered.ok && lettered.message).toMatch(/names A, and nothing on the card says what A is/)
  })

  it('the turn-end lines, an AskUserQuestion prompt, a Board choice', () => {
    expect(turnEndAskRefusal({ state: 'needs', ask: EN_TOKEN, ask_more: EN_TOKEN, ask_options: choices })).toMatch(/says too little to decide on/)
    expect(turnEndAskRefusal({ state: 'needs', ask: EN_TOKEN, ask_more: EN_REASON, ask_options: choices })).toBeNull()
    expect(turnEndAskRefusal({ state: 'needs', ask: 'Rotate the keys by plan A or plan B?', ask_more: 'Both rotate every key of the fleet within the week, and neither needs a restart.', ask_options: [{ label: 'Plan A' }, { label: 'Plan B' }] })).toMatch(/names A/)
    // In the chat, beside the work: no background is asked, a letter still says what it is.
    expect(askUserQuestionRefusal({ questions: [{ question: 'Rotate by which plan?', options: [{ label: 'Plan A' }, { label: 'Plan B' }] }] })).toMatch(/names A/)
    expect(askUserQuestionRefusal({ questions: [{ question: 'Rotate by which plan?', options: [{ label: 'Plan A', description: 'Every key tonight, one restart' }, { label: 'Plan B', description: 'A tenth of the fleet a day, no restart' }] }] })).toBeNull()
    expect(boardChoiceRefusal('Rotate the keys by which plan?', ['A', 'B'])).toMatch(/names A, and nothing in the choice says what A is/)
    expect(boardChoiceRefusal('Rotate the keys by which plan?', ['A: every key tonight', 'B: a tenth of the fleet a day'])).toBeNull()
  })
})

describe('a card already up that shows only its question is found by the thread check', () => {
  it('its summary only says its question again: a finding; with its background, none', () => {
    const base = fileMessage(emptyThreads('lead-1'), { text: 'is the build host token safe?', via: 'chat', at: at(0) }).file
    const stored = { ...base.threads[0], state: 'needs' as const, ask: ZH_TOKEN, reply: ZH_TOKEN }
    expect(thinFinding(stored, 'lead-1')).toMatchObject({ kind: 'thin', why: 'its summary only says its question again' })
    expect(thinFinding({ ...stored, reply: `${ZH_TOKEN}\uff1f${ZH_REASON}` }, 'lead-1')).toBeNull()
    // Answered cards are judged as before: a result is no question.
    expect(thinFinding({ ...stored, state: 'answered' as const, reply: 'The token was revoked and a new one issued at 17:40; the build host is back.' }, 'lead-1')).toBeNull()
  })
})
