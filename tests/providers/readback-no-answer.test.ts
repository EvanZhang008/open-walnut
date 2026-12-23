/**
 * The readback check's three checks of a question that got no answer (src/lib/readback-no-answer.ts; noanswer(),
 * notchecked() and noteq() of src/providers/readback-no-answer-awk.ts), run for real through the hook's own commands.
 *
 * 2026-12-20: "an explanation does not lead with the checked conclusion, so the same question takes several rounds"
 * had come up 34 times in a lead's reflections. The class: (1) the person asks why, how, which part or whether, and
 * the first paragraph of the reply only says it was not checked or not known, or only hands the question on; (2) a
 * cause with a bare "did not check" of the session's own beside it; (3) a question he asks again in the same words
 * gets one line of context on that prompt.
 *
 * Class guard: every entry of QUESTION_EN, QUESTION_ZH, NOT_ANSWERED_EN, NOT_ANSWERED_ZH, HANDED_ON_EN, HANDED_ON_ZH,
 * FILLER_EN, FILLER_ZH, HAND_OFF_TO_*, CAUSE_LOOSE_*, ASKS_ABOUT_CHECK_*, ASKS_HAND_OFF_* and ASKS_FOR_WORK_* has an
 * example here that the entry matches and that is held (or, for the ASKS lists, goes): a new entry with no example fails.
 * STILL_GOES guards against a hold that grows. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { removeReadbackRoot, session, SHELLS } from './readback-session.js'
import {
  QUESTION_EN, QUESTION_ZH, NOT_ANSWERED_EN, NOT_ANSWERED_ZH, HANDED_ON_EN, HANDED_ON_ZH, FILLER_EN, FILLER_ZH, ASKS_ABOUT_CHECK_EN, ASKS_ABOUT_CHECK_ZH,
  ASKS_HAND_OFF_EN, ASKS_HAND_OFF_ZH, ASKS_FOR_WORK_EN, ASKS_FOR_WORK_ZH, HAND_OFF_TO_EN, HAND_OFF_TO_ZH, CAUSE_LOOSE_EN, CAUSE_LOOSE_ZH, OWN_MARK_WORDS_EN,
  OWN_MARK_WORDS_ZH, QUESTIONS_KEPT, QUESTION_KEEP_BYTES, ASKED_AGAIN_NOTE, NO_ANSWER_ASK, CAUSE_NOT_CHECKED_ASK,
} from '../../src/lib/readback-no-answer.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const NO_ANSWER = /the person asked a question \("[^"]+"\) and the first paragraph of your reply says only /
const NOT_KNOWN = /says only that it was not checked or is not known\. /
const HANDED = /says only who has the question now\. /
const CAUSE = /gives a cause \("[^"]+"\) and says beside it that it was not checked/
const AGAIN = /^Walnut readback: the person asked this before \([0-9]+ (s|min) ago\) and asks it again/

/** A source read of this turn: the cause hold of a turn that read nothing is another check. */
const READ = (s: ReturnType<typeof session>) => { s.bash('grep -n rebuild src/index.ts') }
/** The reply to the person's message, after one read: its hold's reason, or undefined when it goes. */
const reply = (prompt: string, text: string): string | undefined => {
  const s = session()
  s.ask(prompt)
  READ(s)
  return s.stop(text)?.reason
}
// "Why is the thread list empty?" in both languages.
const WHY = 'why is the thread list empty?'
const WHY_ZH = '\u4e3a\u4ec0\u4e48\u7ebf\u7a0b\u5217\u8868\u662f\u7a7a\u7684\uff1f'
// "The list is empty because the index was not rebuilt."
const CAUSE_ZH = '\u5217\u8868\u4e3a\u7a7a\u662f\u56e0\u4e3a\u7d22\u5f15\u6ca1\u6709\u91cd\u5efa\u3002'
const CAUSE_EN = 'The list is empty. The cause is that the index was never rebuilt.'

/** An entry of a list as a pattern on lowercased text (the hook's awk reads the same expression). */
const has = (entry: string, text: string): boolean => new RegExp(entry, 'u').test(text.toLowerCase())

describe('the first paragraph only says it was not checked, or hands the question on: held once', () => {
  it.each([
    // "the cause I did not find out"
    ['a Chinese why, "not found out"', WHY_ZH, '\u539f\u56e0\u6211\u6ca1\u67e5\u5b9e\u3002', NOT_KNOWN],
    ['an English why, "did not check the code"', WHY, 'I did not check the code.', NOT_KNOWN],
    ['not sure, have not looked', WHY, "I'm not sure, I haven't looked at the code.", NOT_KNOWN],
    // "not sure whether it is the index"
    ['not sure whether', WHY_ZH, '\u4e0d\u786e\u5b9a\u662f\u4e0d\u662f\u7d22\u5f15\u7684\u95ee\u9898\u3002', NOT_KNOWN],
    ['do not know why', WHY, "Honestly I don't know why the list is empty.", NOT_KNOWN],
    // "which part of the code decides it?" / "handed to the list task to look"
    ['a Chinese which part, handed on', '\u662f\u54ea\u4e00\u6bb5\u4ee3\u7801\u51b3\u5b9a\u7684\uff1f', '\u5df2\u8f6c\u4ea4\u7ed9\u5217\u8868\u4efb\u52a1\u53bb\u67e5\u3002', HANDED],
    ['is it fixed, handed on', 'is it fixed?', 'Handed it to the sync task.', HANDED],
    ['a task is looking into it', 'how does the list decide what to show?', 'Good question. The list task is looking into it.', HANDED],
    // "I did not read the code." then, a paragraph further down, what the log shows
    ['the answer only further down', WHY_ZH, '\u6211\u6ca1\u770b\u4ee3\u7801\u3002\n\n\u4ece\u65e5\u5fd7\u770b\uff0c12:03 \u91cd\u5efa\u8fc7\u4e00\u6b21\u7d22\u5f15\uff0c\u4e4b\u540e\u5217\u8868\u6ca1\u6709\u518d\u5237\u65b0\u3002', NOT_KNOWN],
    // "## Answer" / "not found out, not sure"
    ['a heading before it', WHY_ZH, '## \u56de\u7b54\n\n\u6ca1\u67e5\u5b9e\uff0c\u4e0d\u786e\u5b9a\u3002', NOT_KNOWN],
    ['thread card lines around it', WHY_ZH, '<walnut-card open="th-1a2b3c4d5e6f"/>\n\u6ca1\u6838\u5bf9\uff0c\u8fd8\u4e0d\u6e05\u695a\u3002\n\n<walnut-card thread="th-1a2b3c4d5e6f" state="answered" latest="\u6ca1\u6838\u5bf9"/>', NOT_KNOWN],
    ['both', WHY, 'I did not check. Handed it to the list task.', /not checked or is not known, and who has the question now/],
    ['a question by its mark alone', 'the fix, live?', 'Not sure.', NOT_KNOWN],
    ['a question with no mark', 'did the deploy work', 'Not sure.', NOT_KNOWN],
    ['praise before it', WHY, 'Good catch. I did not check the code.', NOT_KNOWN],
    ['a dash before it', WHY, 'Good question \u2014 I have not checked.', NOT_KNOWN],
    ['a why, and "leave the phone out"', 'why is the list empty? no need to check the phone', "I'm not sure, I haven't looked.", NOT_KNOWN],
    // "why is the thread list empty? leave the phone for later" / "the cause I did not find out"
    ['a Chinese why, and "the phone later"', '\u4e3a\u4ec0\u4e48\u7ebf\u7a0b\u5217\u8868\u662f\u7a7a\u7684\uff1f\u624b\u673a\u7aef\u5148\u4e0d\u67e5', '\u539f\u56e0\u6211\u6ca1\u67e5\u5b9e\u3002', NOT_KNOWN],
  ])('%s', (_name, prompt, text, what) => {
    const r = reply(prompt, text)
    expect(r, text).toMatch(NO_ANSWER)
    expect(r, text).toMatch(what)
    expect(r, text).toContain(NO_ANSWER_ASK)
  })

  it('quotes his question, and asks once: the same reply goes the second time', () => {
    const s = session()
    s.ask(WHY)
    READ(s)
    const r = s.stop('I did not check the code.')?.reason
    expect(r).toContain(`the person asked a question ("${WHY}")`)
    expect(r).toMatch(/Asked once\.$/)
    expect(s.stop('I did not check the code.', { active: true })).toBeNull()
  })

  it('with nothing read in the turn too: "why?" answered by "the cause is unknown"', () => {
    const s = session()
    s.ask('why?')
    expect(s.stop('The cause is unknown.')?.reason).toMatch(NO_ANSWER)
  })

  it('his next message is a new question: held again for it', () => {
    const s = session()
    s.ask(WHY)
    READ(s)
    expect(s.stop('I did not check the code.')?.reason).toMatch(NO_ANSWER)
    expect(s.stop('The index was never rebuilt: index.ts line 12 skips rebuild().', { active: true })).toBeNull()
    s.ask('which line skips it?')
    READ(s)
    expect(s.stop('Not sure.')?.reason).toMatch(NO_ANSWER)
  })

  it('a question and an instruction in one turn: the question still counts', () => {
    const s = session()
    s.ask(WHY)
    s.ask('leave the phone app out for now')
    READ(s)
    expect(s.stop('Not sure.')?.reason).toMatch(NO_ANSWER)
  })

  it('a turn another Stop hook held goes on with the question', () => {
    const s = session()
    s.ask(WHY)
    READ(s)
    expect(s.stop('The index was never rebuilt: index.ts line 12 skips rebuild().')).toBeNull()
    expect(s.stop('Not sure.', { active: true })?.reason).toMatch(NO_ANSWER)
  })

  it('a prompt read late (before the program was on the host) counts as his question', () => {
    const s = session(SHELLS[0], { warm: false })
    s.ask(WHY)
    READ(s)
    expect(s.stop('I did not check the code.')?.reason).toMatch(NO_ANSWER)
  })

  it.each(SHELLS.map((sh) => [sh]))('in every shell: %s', (sh) => {
    const s = session(sh)
    s.ask(WHY_ZH)
    READ(s)
    expect(s.stop('\u539f\u56e0\u6211\u6ca1\u67e5\u5b9e\u3002')?.reason).toMatch(NO_ANSWER)
    expect(s.stop('\u7d22\u5f15\u6ca1\u6709\u91cd\u5efa\uff1aindex.ts \u7b2c 12 \u884c\u8df3\u8fc7\u4e86 rebuild()\u3002', { active: true })).toBeNull()
  })

  it('a CLI that writes every character as an escape', () => {
    const s = session()
    s.ask(WHY_ZH)
    READ(s)
    expect(s.stop('\u539f\u56e0\u6211\u6ca1\u67e5\u5b9e\u3002', { ascii: true })?.reason).toMatch(NO_ANSWER)
  })
})

/** What must go on going: an answer, a yes or no, a reason, his own ask for a hand-off, a turn he did not start. */
const STILL_GOES: Array<[string, string, string]> = [
  // "the index was not rebuilt, rebuild at index.ts:12 is not called. The phone I did not check."
  ['the answer first, a caveat after', WHY_ZH, '\u7d22\u5f15\u6ca1\u6709\u91cd\u5efa\uff0cindex.ts:12 \u7684 rebuild \u6ca1\u88ab\u8c03\u7528\u3002\u624b\u673a\u7aef\u6211\u6ca1\u6838\u5bf9\u3002'],
  ['an answer with a caveat in its clause', WHY, 'The index was never rebuilt (index.ts:12), phone not verified.'],
  // "fixed, the change is with the reviewer"
  ['yes, then a hand-off', '\u4fee\u597d\u4e86\u5417', '\u4fee\u597d\u4e86\uff0c\u6539\u52a8\u5df2\u4ea4\u7ed9\u8bc4\u5ba1\u3002'],
  ['no, then a hand-off', 'is it fixed?', 'No. The fix is handed to the sync task.'],
  // "hand this to the list task" / "handed to the list task"
  ['he asked for the hand-off', '\u628a\u8fd9\u4e2a\u4ea4\u7ed9\u5217\u8868\u4efb\u52a1', '\u5df2\u8f6c\u4ea4\u7ed9\u5217\u8868\u4efb\u52a1\u3002'],
  // "who is looking at this now?"
  ['he asked who has it', '\u8fd9\u4e2a\u73b0\u5728\u8c01\u5728\u67e5\uff1f', '\u5df2\u8f6c\u4ea4\u7ed9\u5217\u8868\u4efb\u52a1\u3002'],
  // "did you check it?" / "not checked"
  ['he asked whether it was checked', '\u4f60\u6838\u5bf9\u8fc7\u5417\uff1f', '\u6ca1\u6838\u5bf9\u3002'],
  ['he asked whether it was checked, in English', 'did you check the code?', 'I did not check the code.'],
  // "not found out: I ssh to demo-box, the connection timed out"
  ['why it cannot be read now', WHY_ZH, '\u6ca1\u67e5\u5b9e\uff1a\u6211 ssh \u5230 demo-box\uff0c\u8fde\u63a5\u8d85\u65f6\u3002'],
  // "it is queued, waiting for the list task to answer" / "sorry, I will look at this later and reply"
  ['only that it waits', '\u4fee\u597d\u4e86\u5417', '\u5df2\u7ecf\u6392\u961f\u4e86\uff0c\u5728\u7b49\u5217\u8868\u4efb\u52a1\u56de\u590d\u3002'],
  ['a wait on its own background run', WHY, 'The test run is still going. I am waiting for it to finish.'],
  ['a promise to look', WHY_ZH, '\u62b1\u6b49\uff0c\u8fd9\u4e2a\u6211\u7a0d\u540e\u67e5\u4e00\u4e0b\u518d\u56de\u590d\u3002'],
  // "go on" / "not checked, will look later"
  ['no question asked', '\u7ee7\u7eed', '\u6ca1\u6838\u5bf9\uff0c\u7a0d\u540e\u518d\u770b\u3002'],
  ['a notice started the turn', '<walnut-message kind="peer-note" from="Lead [0a1b2c3d]" from-task="mk7w2abc-d426">why is the list empty?</walnut-message>', 'Handed it to the list task.'],
  // "the 'not found out' you saw is the old reply. Now index.ts:12 is read: the index was not rebuilt."
  ['quoted words', WHY_ZH, '\u4f60\u4e0a\u6b21\u770b\u5230\u7684\u300c\u6ca1\u67e5\u5b9e\u300d\u662f\u65e7\u56de\u590d\u3002\u73b0\u5728\u8bfb\u4e86 index.ts:12\uff0c\u7d22\u5f15\u6ca1\u6709\u91cd\u5efa\u3002'],
  ['code', WHY, '`not checked` is a string of the test. The list is empty since index.ts:12 never calls rebuild().'],
  // answers that hold a word for a hand-off
  ['"is with" in an answer', WHY, 'The problem is with the cache.'],
  // "how is the order decided" / "sorting is done by sort.ts"
  ['a Chinese "is done by" in an answer', '\u6392\u5e8f\u662f\u600e\u4e48\u5b9a\u7684', '\u6392\u5e8f\u7531 sort.ts \u8d1f\u8d23\u3002'],
  ['"assigned to" in an answer', WHY, 'Port 3000 is already assigned to another process.'],
  ['"forwarding" in an answer', WHY, 'Port forwarding is off.'],
  ['"delegated to" in an answer', 'how does sign-in work', 'Sign-in is delegated to the proxy.'],
  // "the array handed to the renderer is empty"
  ['a Chinese "handed to" in an answer', WHY_ZH, '\u4ea4\u7ed9\u6e32\u67d3\u7684\u6570\u7ec4\u662f\u7a7a\u7684\u3002'],
  ['not known, but an answer after it', WHY, "I don't know the exact line yet but the log shows rebuild() was skipped at 12:03."],
  // "not sure which line but the log shows rebuild was skipped at 12:03"
  ['the same in Chinese', WHY_ZH, '\u4e0d\u786e\u5b9a\u5177\u4f53\u54ea\u4e00\u884c\u4f46\u65e5\u5fd7\u663e\u793a 12:03 \u8df3\u8fc7\u4e86 rebuild\u3002'],
  // "can you fix it?" / "handed to the list task to fix": a lead hands code work on
  ['he asked for work: a hand-off answers', '\u80fd\u4fee\u4e00\u4e0b\u5417', '\u5df2\u8f6c\u4ea4\u7ed9\u5217\u8868\u4efb\u52a1\u4fee\u3002'],
  ['he asked for work, in English', 'can you fix the sort?', 'Handed it to the list task.'],
  ['a statement with "is that"', 'Fix the sort. The order is that newest comes first', 'Handed it to the list task.'],
  ['a question only in his code', '```\nwhy is it empty?\n```\nrun this', 'Not sure.'],
  ['a question only in a Walnut reminder', 'run the tests\n<system-reminder>Walnut (rich-output): why and how</system-reminder>', 'Handed it to the list task.'],
]
describe('what answers, or was never a question, goes', () => {
  it.each(STILL_GOES)('%s', (_name, prompt, text) => {
    expect(reply(prompt, text), text).toBeUndefined()
  })
})

// --- class guards: every entry of every list ---
const QUESTIONS: Record<string, string> = {
  [QUESTION_EN[0]]: 'why is the list empty', [QUESTION_EN[1]]: 'how come the list is empty', [QUESTION_EN[2]]: 'how does the list pick rows',
  [QUESTION_EN[3]]: 'what happened to the list', [QUESTION_EN[4]]: "what's wrong with the list", [QUESTION_EN[5]]: 'which part decides the order',
  [QUESTION_EN[6]]: 'where is the order decided', [QUESTION_EN[7]]: 'is it the cache', [QUESTION_EN[8]]: 'do we sort it', [QUESTION_EN[9]]: 'the list, fixed yet',
  [QUESTION_EN[10]]: 'who owns the order', [QUESTION_EN[11]]: 'any update on the list', [QUESTION_EN[12]]: 'whats new with the list', [QUESTION_EN[13]]: 'what about the phone',
  // wei shen me, wei sha, wei he, zen me hui shi, za hui shi, shen me yuan yin, sha yuan yin, zen me you, shi zen me, zen me suan de, ru he,
  // shi na, na yi duan, na ge, na li, zai na, shi shen me, shen me yi si, shi bu shi, shi fou, you mei you, dui bu dui, ma, le mei, hao mei,
  // guo mei, mei you?, dao di, shei, zen me le, zen me yang, za, sha, jin zhan
  [QUESTION_ZH[0]]: '\u4e3a\u4ec0\u4e48\u5217\u8868\u662f\u7a7a\u7684', [QUESTION_ZH[1]]: '\u4e3a\u5565\u5217\u8868\u662f\u7a7a\u7684', [QUESTION_ZH[2]]: '\u5217\u8868\u4e3a\u4f55\u662f\u7a7a\u7684', [QUESTION_ZH[3]]: '\u5217\u8868\u600e\u4e48\u56de\u4e8b',
  [QUESTION_ZH[4]]: '\u5217\u8868\u548b\u56de\u4e8b', [QUESTION_ZH[5]]: '\u5217\u8868\u7a7a\u4e86\u4ec0\u4e48\u539f\u56e0', [QUESTION_ZH[6]]: '\u5217\u8868\u7a7a\u4e86\u5565\u539f\u56e0', [QUESTION_ZH[7]]: '\u5217\u8868\u600e\u4e48\u53c8\u7a7a\u4e86',
  [QUESTION_ZH[8]]: '\u987a\u5e8f\u662f\u600e\u4e48\u5b9a\u7684', [QUESTION_ZH[9]]: '\u987a\u5e8f\u600e\u4e48\u7b97\u7684', [QUESTION_ZH[10]]: '\u987a\u5e8f\u5982\u4f55\u5b9a', [QUESTION_ZH[11]]: '\u662f\u54ea\u6bb5\u4ee3\u7801\u5b9a\u7684',
  [QUESTION_ZH[12]]: '\u54ea\u4e00\u6bb5\u4ee3\u7801\u5b9a\u7684\u987a\u5e8f', [QUESTION_ZH[13]]: '\u54ea\u4e2a\u6587\u4ef6\u5b9a\u7684\u987a\u5e8f', [QUESTION_ZH[14]]: '\u987a\u5e8f\u54ea\u91cc\u5b9a\u7684', [QUESTION_ZH[15]]: '\u987a\u5e8f\u5728\u54ea\u5b9a\u7684',
  [QUESTION_ZH[16]]: '\u8fd9\u4e2a\u987a\u5e8f\u662f\u4ec0\u4e48', [QUESTION_ZH[17]]: '\u8fd9\u4e2a\u987a\u5e8f\u4ec0\u4e48\u610f\u601d', [QUESTION_ZH[18]]: '\u662f\u4e0d\u662f\u7f13\u5b58\u7684\u95ee\u9898', [QUESTION_ZH[19]]: '\u662f\u5426\u7f13\u5b58\u7684\u95ee\u9898',
  [QUESTION_ZH[20]]: '\u6709\u6ca1\u6709\u91cd\u5efa\u7d22\u5f15', [QUESTION_ZH[21]]: '\u6309\u65f6\u95f4\u6392\u5bf9\u4e0d\u5bf9', [QUESTION_ZH[22]]: '\u4fee\u597d\u4e86\u5417', [QUESTION_ZH[23]]: '\u4fee\u597d\u4e86\u6ca1', [QUESTION_ZH[24]]: '\u4fee\u597d\u6ca1',
  [QUESTION_ZH[25]]: '\u91cd\u5efa\u8fc7\u6ca1', [QUESTION_ZH[26]]: '\u91cd\u5efa\u4e86\u6ca1\u6709\uff1f', [QUESTION_ZH[27]]: '\u5230\u5e95\u4fee\u597d\u4e86', [QUESTION_ZH[28]]: '\u8c01\u6539\u7684\u987a\u5e8f', [QUESTION_ZH[29]]: '\u5217\u8868\u600e\u4e48\u4e86',
  [QUESTION_ZH[30]]: '\u5217\u8868\u73b0\u5728\u600e\u4e48\u6837', [QUESTION_ZH[31]]: '\u5217\u8868\u548b\u4e86', [QUESTION_ZH[32]]: '\u8fd9\u662f\u5565\u60c5\u51b5', [QUESTION_ZH[33]]: '\u5217\u8868\u7684\u8fdb\u5c55',
}
describe('every way he asks a question (QUESTION_EN, QUESTION_ZH)', () => {
  it.each([...QUESTION_EN, ...QUESTION_ZH].map((e) => [e]))('%s', (entry) => {
    const q = QUESTIONS[entry]
    expect(q, `no example for ${entry}`).toBeDefined()
    expect(has(entry, q!), q).toBe(true)
    expect(reply(q!, 'Not sure.'), q).toMatch(NO_ANSWER)
  })
  it('the same reply to what is no question goes', () => {
    expect(reply('sort the list by time', 'Not sure.')).toBeUndefined()
  })
})

const NOT_ANSWERED: Record<string, string> = {
  [NOT_ANSWERED_EN[0]]: 'Not sure.', [NOT_ANSWERED_EN[1]]: "I don't know.", [NOT_ANSWERED_EN[2]]: 'No idea.', [NOT_ANSWERED_EN[3]]: 'Unclear.', [NOT_ANSWERED_EN[4]]: 'Unknown.',
  [NOT_ANSWERED_EN[5]]: 'I have not looked at the code.', [NOT_ANSWERED_EN[6]]: 'Not yet known.', [NOT_ANSWERED_EN[7]]: 'Hard to say.',
  [NOT_ANSWERED_EN[8]]: 'I need to look at the code.', [NOT_ANSWERED_EN[9]]: 'I would need to read the code.',
  // mei kan dai ma, mei cha shi, bu qing chu, shuo bu zhun, wei cha ming, shang bu qing chu, dai cha, hai mei cha, yao xian kan dai ma cai zhi dao
  [NOT_ANSWERED_ZH[0]]: '\u6211\u6ca1\u770b\u4ee3\u7801\u3002', [NOT_ANSWERED_ZH[1]]: '\u539f\u56e0\u6211\u6ca1\u67e5\u5b9e\u3002', [NOT_ANSWERED_ZH[2]]: '\u4e0d\u6e05\u695a\u3002', [NOT_ANSWERED_ZH[3]]: '\u8bf4\u4e0d\u51c6\u3002', [NOT_ANSWERED_ZH[4]]: '\u539f\u56e0\u672a\u67e5\u660e\u3002',
  [NOT_ANSWERED_ZH[5]]: '\u76ee\u524d\u5c1a\u4e0d\u6e05\u695a\u3002', [NOT_ANSWERED_ZH[6]]: '\u539f\u56e0\u5f85\u67e5\u3002', [NOT_ANSWERED_ZH[7]]: '\u6211\u8fd8\u6ca1\u67e5\u3002', [NOT_ANSWERED_ZH[8]]: '\u8981\u5148\u770b\u4ee3\u7801\u624d\u77e5\u9053\u3002',
}
const HANDED_ON: Record<string, string> = {
  [HANDED_ON_EN[0]]: 'Handed it over to the list task.', [HANDED_ON_EN[1]]: 'Passed it on to the list task.', [HANDED_ON_EN[2]]: 'Forwarded to the list task.',
  [HANDED_ON_EN[3]]: 'Sent it to the list task.', [HANDED_ON_EN[4]]: 'Asked the list task to look.', [HANDED_ON_EN[5]]: 'Assigned to the list task.',
  [HANDED_ON_EN[6]]: 'Delegated to the list task.', [HANDED_ON_EN[7]]: 'It is now with the list task.',
  // yi zhuan jiao lie biao ren wu, jiao gei lie biao ren wu le, you lie biao ren wu fu ze, na bian zai cha
  [HANDED_ON_ZH[0]]: '\u5df2\u8f6c\u4ea4\u5217\u8868\u4efb\u52a1\u3002', [HANDED_ON_ZH[1]]: '\u4ea4\u7ed9\u5217\u8868\u4efb\u52a1\u4e86\u3002', [HANDED_ON_ZH[2]]: '\u7531\u5217\u8868\u4efb\u52a1\u8d1f\u8d23\u3002', [HANDED_ON_ZH[3]]: '\u90a3\u8fb9\u5728\u67e5\u3002',
}
describe('every way to say only "not checked" or "handed on" (NOT_ANSWERED_*, HANDED_ON_*)', () => {
  it.each([...NOT_ANSWERED_EN, ...NOT_ANSWERED_ZH].map((e) => [e]))('not checked or not known: %s', (entry) => {
    const text = NOT_ANSWERED[entry]
    expect(text, `no example for ${entry}`).toBeDefined()
    expect(has(entry, text!), text).toBe(true)
    expect(reply(WHY, text!), text).toMatch(NOT_KNOWN)
  })
  it.each([...HANDED_ON_EN, ...HANDED_ON_ZH].map((e) => [e]))('handed on or waiting: %s', (entry) => {
    const text = HANDED_ON[entry]
    expect(text, `no example for ${entry}`).toBeDefined()
    expect(has(entry, text!), text).toBe(true)
    expect(reply(WHY, text!), text).toMatch(HANDED)
  })
})

describe('filler before it is no answer (FILLER_EN, FILLER_ZH)', () => {
  it.each(FILLER_EN.map((f) => [f]))('%s', (f) => {
    const text = `${f.replace('.', f === 'tl.dr' ? ';' : "'")}. Not sure.`
    expect(reply(WHY, text), text).toMatch(NO_ANSWER)
  })
  it.each(FILLER_ZH.map((f) => [f]))('%s', (f) => {
    // filler, then "not clear"
    const text = `${f}\uff0c\u4e0d\u6e05\u695a\u3002`
    expect(reply(WHY_ZH, text), text).toMatch(NO_ANSWER)
  })
  it('a yes or a no is an answer, never filler', () => {
    expect(reply('is it fixed?', 'Yes. Handed it to the list task for the phone.')).toBeUndefined()
    // "no. not clear why"
    expect(reply('\u4fee\u597d\u4e86\u5417', '\u6ca1\u6709\u3002\u539f\u56e0\u4e0d\u6e05\u695a\u3002')).toBeUndefined()
  })
})

const ASKS_CHECK: Record<string, string> = {
  [ASKS_ABOUT_CHECK_EN[0]]: 'did you check the code?', [ASKS_ABOUT_CHECK_EN[1]]: 'is it verified?',
  // he dui guo ma, you mei you he shi, shi fou yan zheng
  [ASKS_ABOUT_CHECK_ZH[0]]: '\u4f60\u6838\u5bf9\u8fc7\u5417', [ASKS_ABOUT_CHECK_ZH[1]]: '\u6709\u6ca1\u6709\u6838\u5b9e', [ASKS_ABOUT_CHECK_ZH[2]]: '\u662f\u5426\u9a8c\u8bc1',
}
const ASKS_HAND: Record<string, string> = {
  [ASKS_HAND_OFF_EN[0]]: 'why not hand it to the list task?', [ASKS_HAND_OFF_EN[1]]: 'did you forward it?', [ASKS_HAND_OFF_EN[2]]: 'did you pass it on?',
  [ASKS_HAND_OFF_EN[3]]: 'did you send it to the list task?', [ASKS_HAND_OFF_EN[4]]: 'did you assign it?', [ASKS_HAND_OFF_EN[5]]: 'did you delegate it?',
  [ASKS_HAND_OFF_EN[6]]: 'who owns this?', [ASKS_HAND_OFF_EN[7]]: 'which task is it?', [ASKS_HAND_OFF_EN[8]]: 'whose is it?', [ASKS_HAND_OFF_EN[9]]: 'did you tell the list task?',
  // zhuan jiao le ma, jiao gei shei le, zhuan gei shei le, fa gei shei le, zhuan fa le ma, pai gei shei le, fen gei shei le, gao su ta le ma,
  // tong zhi le ma, rang ta gen jin le ma, shei zai cha, gui shei, shi na ge ren wu, shi shei de
  [ASKS_HAND_OFF_ZH[0]]: '\u8f6c\u4ea4\u4e86\u5417', [ASKS_HAND_OFF_ZH[1]]: '\u4ea4\u7ed9\u8c01\u4e86\u5417', [ASKS_HAND_OFF_ZH[2]]: '\u8f6c\u7ed9\u8c01\u4e86\u5417', [ASKS_HAND_OFF_ZH[3]]: '\u53d1\u7ed9\u8c01\u4e86\u5417', [ASKS_HAND_OFF_ZH[4]]: '\u8f6c\u53d1\u4e86\u5417',
  [ASKS_HAND_OFF_ZH[5]]: '\u6d3e\u7ed9\u8c01\u4e86\u5417', [ASKS_HAND_OFF_ZH[6]]: '\u5206\u7ed9\u8c01\u4e86\u5417', [ASKS_HAND_OFF_ZH[7]]: '\u544a\u8bc9\u5217\u8868\u4efb\u52a1\u4e86\u5417', [ASKS_HAND_OFF_ZH[8]]: '\u901a\u77e5\u4e86\u5417', [ASKS_HAND_OFF_ZH[9]]: '\u8ba9\u5b83\u8ddf\u8fdb\u4e86\u5417',
  [ASKS_HAND_OFF_ZH[10]]: '\u662f\u4e0d\u662f\u6709\u8c01\u5728\u67e5', [ASKS_HAND_OFF_ZH[11]]: '\u8fd9\u4e2a\u662f\u4e0d\u662f\u5f52\u8c01', [ASKS_HAND_OFF_ZH[12]]: '\u662f\u54ea\u4e2a\u4efb\u52a1', [ASKS_HAND_OFF_ZH[13]]: '\u8fd9\u662f\u8c01\u7684\u5417',
}
describe('what he asked for is the answer (ASKS_ABOUT_CHECK_*, ASKS_HAND_OFF_*)', () => {
  it.each([...ASKS_ABOUT_CHECK_EN, ...ASKS_ABOUT_CHECK_ZH].map((e) => [e]))('asked about the check: %s', (entry) => {
    const q = ASKS_CHECK[entry]
    expect(q, `no example for ${entry}`).toBeDefined()
    expect(has(entry, q!), q).toBe(true)
    expect(reply(q!, 'I did not check it.'), q).toBeUndefined()
    // (A hand-off is still no answer to it.)
    expect(reply(q!, 'Handed it to the list task.'), q).toMatch(HANDED)
  })
  it.each([...ASKS_HAND_OFF_EN, ...ASKS_HAND_OFF_ZH].map((e) => [e]))('asked for a hand-off or who has it: %s', (entry) => {
    const q = ASKS_HAND[entry]
    expect(q, `no example for ${entry}`).toBeDefined()
    expect(has(entry, q!), q).toBe(true)
    expect(reply(q!, 'Handed it to the list task.'), q).toBeUndefined()
    expect(reply(q!, 'Not sure.'), q).toMatch(NOT_KNOWN)
  })
})

const ASKS_WORK: Record<string, string> = {
  [ASKS_FOR_WORK_EN[0]]: 'can you fix the sort?', [ASKS_FOR_WORK_EN[1]]: 'fix the sort please?', [ASKS_FOR_WORK_EN[2]]: 'pls fix the sort?',
  // neng bu neng xiu, neng fou xiu, neng xiu ma, ke yi xiu ma, bang wo xiu, bang mang xiu, ma fan xiu, qing ni xiu, xiu yi xia, kan kan
  [ASKS_FOR_WORK_ZH[0]]: '\u80fd\u4e0d\u80fd\u4fee\u597d\u6392\u5e8f\uff1f', [ASKS_FOR_WORK_ZH[1]]: '\u80fd\u5426\u4fee\u597d\u6392\u5e8f\uff1f', [ASKS_FOR_WORK_ZH[2]]: '\u80fd\u4fee\u597d\u6392\u5e8f\u5417', [ASKS_FOR_WORK_ZH[3]]: '\u53ef\u4ee5\u4fee\u597d\u6392\u5e8f\u5417',
  [ASKS_FOR_WORK_ZH[4]]: '\u5e2e\u6211\u4fee\u597d\u6392\u5e8f\uff1f', [ASKS_FOR_WORK_ZH[5]]: '\u5e2e\u5fd9\u4fee\u597d\u6392\u5e8f\uff1f', [ASKS_FOR_WORK_ZH[6]]: '\u9ebb\u70e6\u4fee\u597d\u6392\u5e8f\uff1f', [ASKS_FOR_WORK_ZH[7]]: '\u8bf7\u4f60\u4fee\u597d\u6392\u5e8f\uff1f',
  [ASKS_FOR_WORK_ZH[8]]: '\u6392\u5e8f\u4fee\u4e00\u4e0b\uff1f', [ASKS_FOR_WORK_ZH[9]]: '\u6392\u5e8f\u770b\u770b\uff1f',
}
describe('he asked for work: handing it on answers (ASKS_FOR_WORK_*)', () => {
  it.each([...ASKS_FOR_WORK_EN, ...ASKS_FOR_WORK_ZH].map((e) => [e]))('%s', (entry) => {
    const q = ASKS_WORK[entry]
    expect(q, `no example for ${entry}`).toBeDefined()
    expect(has(entry, q!), q).toBe(true)
    expect(reply(q!, 'Handed it to the list task.'), q).toBeUndefined()
    expect(reply(q!, 'Not sure.'), q).toMatch(NOT_KNOWN)
  })
})

describe('a hand-off names who has it (HAND_OFF_TO_*)', () => {
  it.each(HAND_OFF_TO_EN.map((w) => [w.replace('?', '')]))('%s', (w) => {
    const text = `Handed it to the list ${w}.`
    expect(reply(WHY, text), text).toMatch(HANDED)
  })
  it.each(HAND_OFF_TO_ZH.map((w) => [w]))('%s', (w) => {
    // "handed to the list <who>"
    const text = `\u5df2\u8f6c\u4ea4\u7ed9\u5217\u8868${w}\u3002`
    expect(reply(WHY_ZH, text), text).toMatch(HANDED)
  })
  it('with nobody named, and something after the word, it is an answer', () => {
    expect(reply(WHY, 'Handed the renderer an empty array.')).toBeUndefined()
  })
})

describe('a cause with a bare "did not check" beside it is held once', () => {
  it.each([
    // cause + "I did not check it myself"
    ['Chinese, the mark in the next sentence', WHY_ZH, `${CAUSE_ZH}\u6211\u6ca1\u6709\u81ea\u5df1\u6838\u5bf9\u3002`],
    // "... rebuild is skipped at start. The above is what the subagent got from the code, I did not check it myself."
    ['a subagent finding with the mark at the end', WHY_ZH, '\u5217\u8868\u4e3a\u7a7a\u662f\u56e0\u4e3a\u7d22\u5f15\u6ca1\u6709\u91cd\u5efa\uff0crebuild \u5728\u542f\u52a8\u65f6\u88ab\u8df3\u8fc7\u4e86\u3002\u4ee5\u4e0a\u662f\u5b50\u4ee3\u7406\u8bfb\u4ee3\u7801\u5f97\u51fa\u7684\uff0c\u6211\u6ca1\u6709\u81ea\u5df1\u6838\u5bf9\u3002'],
    // "it is caused by the index not being rebuilt, but I did not check"
    ['the mark in the clause after the cause', WHY_ZH, '\u662f\u7d22\u5f15\u6ca1\u91cd\u5efa\u5bfc\u81f4\u7684\uff0c\u4f46\u6211\u6ca1\u6838\u5bf9\u3002'],
    ['English, the mark in the next sentence', WHY, `${CAUSE_EN} I did not check this myself.`],
    ['English, in brackets', WHY, `${CAUSE_EN.slice(0, -1)} (not verified).`],
    ['English, in the cause clause', WHY, 'It is caused by a stale index but I did not check it.'],
    ['a subagent finding told with a lone "because"', WHY, 'The subagent found the list is empty because the index was never rebuilt. I did not check this myself.'],
    ['a turn a notice started', '<walnut-message kind="peer-note" from="Lead [0a1b2c3d]" from-task="mk7w2abc-d426">look at the list</walnut-message>', `${CAUSE_ZH}\u6211\u6ca1\u6709\u6838\u5bf9\u3002`],
  ])('%s', (_name, prompt, text) => {
    const r = reply(prompt, text)
    expect(r, text).toMatch(CAUSE)
    expect(r, text).toContain(CAUSE_NOT_CHECKED_ASK)
  })

  it('asked once, and a report op is refused the same way', () => {
    const s = session()
    s.ask(WHY)
    READ(s)
    expect(s.stop(`${CAUSE_EN} I did not check this myself.`)?.reason).toMatch(CAUSE)
    expect(s.stop(`${CAUSE_EN} I did not check this myself.`, { active: true })).toBeNull()
    // (What the user reads: between tasks a cause said as not checked is handed on as such, readback-false-holds.test.ts.)
    const send = (text: string) => s.pre('mcp__walnut__task_report_set', { id: 'mk7w2abc-d426', text })?.permissionDecisionReason
    expect(send(`${CAUSE_EN} I did not check this myself.`)).toMatch(CAUSE)
    expect(send(`${CAUSE_EN} I did not check this myself.`)).toBeUndefined()
    const t = session()
    t.ask(WHY)
    READ(t)
    expect(t.pre('mcp__walnut__task_send', { to: 'mk7w2abc-d426', text: `${CAUSE_EN} I did not check this myself.` })).toBeUndefined()
  })

  it('in a turn that read nothing the cause hold comes first, and its answer is not held as no answer', () => {
    const s = session()
    s.ask(WHY)
    expect(s.stop(`${CAUSE_EN} I did not check this myself.`)?.reason).toMatch(/gives a cause \("[^"]+"\), and nothing was read at the source/)
    // (What that hold asks for: the cause left out, not known yet, and who looks.)
    expect(s.stop('The cause is not known yet: I did not check it. The list task is looking into it.', { active: true })).toBeNull()
  })

  it('a cause taken back with "I did not check that" is no cause given', () => {
    expect(reply('look at the list', 'Earlier I said it is because the server did not start. I have not checked that, so the cause is not known yet.')).toBeUndefined()
  })

  it.each([
    // "also did not check whether the phone is affected"
    ['the mark has an object of its own', `${CAUSE_ZH}\u53e6\u5916\u6ca1\u6838\u5bf9\u624b\u673a\u7aef\u662f\u5426\u53d7\u5f71\u54cd\u3002`],
    // "the phone I did not check"
    ['its object stands before it', `${CAUSE_ZH}\u624b\u673a\u7aef\u6211\u6ca1\u6838\u5bf9\u3002`],
    // "not verified: how the phone shows it"
    ['a list of what is not verified', `${CAUSE_ZH}\n\n\u672a\u9a8c\u8bc1\uff1a\u624b\u673a\u7aef\u7684\u8868\u73b0\u3002`],
    // "the cause of the empty list is not known yet: I did not check, the list task reads index.ts"
    ['the cause said to be not known', '\u5217\u8868\u4e3a\u7a7a\u7684\u539f\u56e0\u8fd8\u4e0d\u77e5\u9053\uff1a\u6211\u6ca1\u6709\u6838\u5bf9\uff0c\u5217\u8868\u4efb\u52a1\u5728\u8bfb index.ts\u3002'],
    ['why it cannot be checked now', `${CAUSE_EN} I did not check it: the host is offline.`],
    // "another matter: the release script." / "I did not check."
    ['a mark in another paragraph', `${CAUSE_ZH}\n\n\u53e6\u4e00\u4ef6\u4e8b\uff1a\u53d1\u7248\u811a\u672c\u3002\n\n\u6211\u6ca1\u6709\u6838\u5bf9\u3002`],
    ['quoted', `${CAUSE_EN} The old reply said \u201cI did not check this myself\u201d.`],
  ])('goes: %s', (_name, text) => {
    expect(reply(WHY, text), text).toBeUndefined()
  })

  it('what check 2 asks for is not held as no answer', () => {
    const s = session()
    s.ask(WHY)
    READ(s)
    expect(s.stop(`${CAUSE_EN} I did not check this myself.`)?.reason).toMatch(CAUSE)
    expect(s.stop('The cause is not known yet. The list task is looking into it.', { active: true })).toBeNull()
  })

  it.each(CAUSE_LOOSE_EN.map((w) => [w]))('a looser cause word before a bare mark: %s', (w) => {
    const text = `The list is empty ${w} the index rebuild was skipped. I did not check this myself.`
    expect(reply(WHY, text), text).toMatch(CAUSE)
  })
  it.each(CAUSE_LOOSE_ZH.map((w) => [w]))('a looser Chinese cause word before a bare mark: %s', (w) => {
    // "the index was not rebuilt <cause word> the list is empty. I did not check it myself."
    const text = `\u7d22\u5f15\u6ca1\u6709\u91cd\u5efa${w}\u5217\u8868\u4e3a\u7a7a\u3002\u6211\u6ca1\u6709\u81ea\u5df1\u6838\u5bf9\u3002`
    expect(reply(WHY_ZH, text), text).toMatch(CAUSE)
  })
  it('a lone "because" with no mark after it explains a step, and goes', () => {
    expect(reply('look at the list', 'I sent it to that task because it owns the failing check.')).toBeUndefined()
  })

  it.each([...OWN_MARK_WORDS_EN, ...OWN_MARK_WORDS_ZH].map((w) => [w]))('a word that leaves the mark bare: %s', (w) => {
    const zh = /[^ -~]/.test(w)
    const text = zh ? `${CAUSE_ZH}${w}\u6ca1\u6709\u6838\u5bf9\u3002` : `${CAUSE_EN} ${w} not verified.`
    expect(reply(WHY, text), text).toMatch(CAUSE)
  })
})

describe('a question asked again gets one line on that prompt', () => {
  const again = (steps: (s: ReturnType<typeof session>) => void, q: string): string | undefined => {
    const s = session()
    steps(s)
    return s.ask(q)?.hookSpecificOutput?.additionalContext as string | undefined
  }
  const answered = (q: string) => (s: ReturnType<typeof session>) => { s.ask(q); READ(s); expect(s.stop('The index was never rebuilt: index.ts line 12 skips rebuild().')).toBeNull() }

  it.each([
    ['the same words', WHY, WHY],
    ['other case and marks', WHY, 'Why is the thread list empty'],
    ['Chinese', WHY_ZH, WHY_ZH],
    // "so why is the thread list empty??"
    ['Chinese with a word more', WHY_ZH, '\u6240\u4ee5\u4e3a\u4ec0\u4e48\u7ebf\u7a0b\u5217\u8868\u662f\u7a7a\u7684\uff1f\uff1f'],
  ])('%s', (_name, first, second) => {
    const note = again(answered(first), second)
    expect(note).toMatch(AGAIN)
    expect(note).toContain(ASKED_AGAIN_NOTE)
    // (Why he asks again is not known to the hook: the line gives no cause.)
    expect(note).not.toMatch(/did not answer|because/)
  })

  it('after other turns in between, and it is kept across turn ends', () => {
    const s = session()
    answered(WHY)(s)
    s.ask('go on')
    expect(s.stop('Done.')).toBeNull()
    expect(s.state()).toMatch(/^a\t[0-9]+\tq\twhy is the thread list empty\?$/m)
    expect(s.ask(WHY)?.hookSpecificOutput?.additionalContext).toMatch(AGAIN)
  })

  it.each([
    // "why did the font on the phone get smaller?"
    ['another question', answered(WHY_ZH), '\u4e3a\u4ec0\u4e48\u624b\u673a\u7aef\u7684\u5b57\u4f53\u53d8\u5c0f\u4e86\uff1f'],
    ['an instruction sent twice', (s: ReturnType<typeof session>) => { s.ask('sort the list by time'); s.stop('Done.') }, 'sort the list by time'],
    ['the same message again before any reply', (s: ReturnType<typeof session>) => { s.ask(WHY) }, WHY],
    ['a notice with the same words', answered(WHY), `<walnut-message kind="peer-note" from="Lead [0a1b2c3d]" from-task="mk7w2abc-d426">${WHY}</walnut-message>`],
  ])('none: %s', (_name, steps, q) => {
    expect(again(steps, q)).toBeUndefined()
  })

  it('a message longer than the state keeps is not compared by its start', () => {
    const long = 'context '.repeat(Math.ceil(QUESTION_KEEP_BYTES / 8) + 5)
    expect(again(answered(`${long}why is the thread list empty?`), `${long}why did the phone font shrink?`)).toBeUndefined()
  })

  it('none a day later', () => {
    const s = session()
    s.at(1_797_000_000)
    answered(WHY)(s)
    s.at(1_797_000_000 + 25 * 3600)
    expect(s.ask(WHY)).toBeNull()
  })

  it(`the state keeps his last ${QUESTIONS_KEPT} questions`, () => {
    const s = session()
    for (let i = 0; i < QUESTIONS_KEPT + 3; i++) { s.ask(`why is row ${i} of the list empty?`); s.stop('Row data was never written.') }
    const kept = s.state().split('\n').filter((l) => l.startsWith('a\t'))
    expect(kept).toHaveLength(QUESTIONS_KEPT)
    expect(kept.at(-1)).toContain(`row ${QUESTIONS_KEPT + 2} of`)
  })
})
