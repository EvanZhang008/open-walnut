/**
 * A run of updates before the looking is done (the readback check's "interim" hold,
 * providers/readback-guard-hook.ts). 2026-12-14: a lead whose turns notices and its tasks' notes started
 * wrote the user one reply per note ("waiting for a subagent to verify ...", "the cause is still being
 * read", "corrected: what I wrote before is withdrawn"), fourteen in 45 minutes. He could not tell which
 * update was the latest, and the next day asked for no update before the cause is found. A rule in the
 * lead's prompt said the same and did not hold.
 *
 * Read only in a turn the person did not start, on the reply's own prose (quotes, code and thread card
 * lines cut), a sentence at a time. The first such reply since the person last wrote, or since a reply
 * that told something finished, goes out; each one after it in a row is held (review 2026-12-15: a hold
 * of every one lost finished reports that only read like an update). Two shapes:
 *   - the looking still goes on: one phrase that says so (STILL_LOOKING), or a wait or a hand-over
 *     (WAITS_ON) in a sentence that names a look (LOOK_AFTER). A sentence that speaks to its reader
 *     ("waiting for your decision") is an ask, never this.
 *   - a correction of what was told before: a correction named as one (CORRECTS), or the session's
 *     earlier words (SAID_EARLIER) called wrong in the same sentence (CALLED_WRONG).
 * Not this: a build, a test, a queue or a deploy that still runs; a bare "not known" or "not verified" in
 * a finished report; a fix of a thing ("the timezone correction is live").
 */
const alt = (xs: readonly string[]): string => `(${xs.join('|')})`
const B = '(^|[^a-z])'
/** An apostrophe, straight or curly. */
const AP = '(.|\u2019)'

/**
 * The line that ends a turn with nothing for its reader (lib/turn-end-marker.ts NO_ACTION_TAG, kept as a literal:
 * the hook program is built where that module's imports are not wanted; a test holds the two equal).
 */
export const QUIET_TURN_LINE = '<walnut-turn status="agent-ack"/>'

/** How often one turn's reply is held for this; then it goes as it is. */
export const INTERIM_HOLD_MAX = 2

const LOOK_ZH = alt(['\u67e5', '\u8bfb', '\u627e\u539f\u56e0', '\u6838\u5bf9', '\u6838\u5b9e', '\u6392\u67e5', '\u8c03\u67e5', '\u590d\u6838', '\u6838\u67e5', '\u67e5\u8bc1'])
const LOOK_NOUN_ZH = alt(['\u6392\u67e5', '\u8c03\u67e5', '\u6838\u5bf9', '\u6838\u5b9e', '\u590d\u6838', '\u6838\u67e5'])
const CLAUSE_END_ZH = alt(['\uff0c', '\u3002', '\uff1b', '\uff01', ',', '[.]', ';', '$'])

/**
 * The looking still goes on, in one phrase: still investigating (looking into, checking, verifying, reading, digging,
 * tracing, being read/checked/...), I am / we are / is / are investigating (looking into, re-checking, re-reading,
 * digging into, tracing), has not finished verifying (checking, reading, investigating), the (root) cause is still
 * unknown; hai/reng/zheng/ye/dou zai + cha, du, zhao yuan yin, he dui, he shi, pai cha, diao cha, fu he; pai cha
 * zhong (at a clause's end), fu he zai pao, hai mei cha wan.
 */
export const STILL_LOOKING = alt([
  `${B}still (investigating|looking into|checking|verifying|reading|digging|tracing|being (read|checked|investigated|verified|looked at))`,
  `${B}(i am|i${AP}m|we are|we${AP}re|is|are) (now |currently |still )?(investigating|looking into|re-?checking|re-?reading|digging into|tracing)`,
  `${B}(has|have)(n${AP}t| not) finished (verifying|checking|reading|investigating)`,
  `${B}(root cause|cause|reason) (is|are) still (unknown|unclear|open|not known)`,
  `${alt(['\u8fd8', '\u4ecd', '\u6b63', '\u4e5f', '\u90fd'])}\u5728${LOOK_ZH}`,
  `${LOOK_NOUN_ZH}(\u4e2d|\u8fdb\u884c\u4e2d)${CLAUSE_END_ZH}`,
  `${LOOK_NOUN_ZH}(\u8fd8)?\u5728\u8dd1`,
  `\u8fd8\u6ca1${alt(['\u67e5', '\u8bfb', '\u6838\u5bf9', '\u6838\u5b9e', '\u6392\u67e5'])}${alt(['\u5b8c', '\u6e05', '\u5230', '\u660e'])}`,
])

/** A wait or a hand-over: waiting for/on, handed to/over; zai deng, xian zai deng, deng dai, jiao gei, pai le, pai gei, yi pai, yi rang. */
export const WAITS_ON = alt([
  `${B}waiting (for|on) `, `${B}handed (it |this |that )?(to|over)`,
  '\u5728\u7b49', '\u73b0\u5728\u7b49', '\u7b49\u5f85', '\u4ea4\u7ed9', '\u6d3e\u4e86', '\u6d3e\u7ed9', '\u5df2\u6d3e', '\u5df2\u8ba9',
])

/**
 * The look it waits for: to verify (check, re-check, confirm, investigate, read, look), investigating, looking into;
 * he dui, he shi, fu he, pai cha, diao cha, cha zheng, he cha, qu du, qu cha, chong du, da fu.
 */
export const LOOK_AFTER = alt([
  'to (verify|check|re-?check|confirm|investigate|read|look)', 'investigat', 'look(ing)? into',
  '\u6838\u5bf9', '\u6838\u5b9e', '\u590d\u6838', '\u6392\u67e5', '\u8c03\u67e5', '\u67e5\u8bc1', '\u6838\u67e5', '\u53bb\u8bfb', '\u53bb\u67e5', '\u91cd\u8bfb', '\u7b54\u590d',
])

/** A sentence that speaks to its reader is an ask of them: you, your; ni, nin. */
export const TO_READER = alt([`${B}(you|your)([^a-z]|$)`, '\u4f60', '\u60a8'])

/**
 * A correction named as one: "Correction:" or "Corrected:" opening a sentence or a list item, I was wrong/mistaken, I
 * misstated (misreported, misspoke, misread), I take that back, I retract, what I said was wrong; geng zheng (:, yi
 * xia), jiu zheng yi xia, ding zheng:, yi geng zheng, wo gao/shuo/xie/bao cuo le, shuo/xie cuo le, bao di/gao le, gai kou.
 */
export const CORRECTS = alt([
  '(^|[.!?:;\n] *|[-*>] )(correction|corrected) *:',
  `${B}i was (wrong|mistaken)`, `${B}i (misstated|misreported|misspoke|misread)`, `${B}i take (that|it) back`, `${B}i retract`,
  `${B}what i (said|wrote|reported) (earlier |before )?(was|is) wrong`,
  '\u66f4\u6b63(:|\uff1a|\u4e00\u4e0b)', '\u7ea0\u6b63\u4e00\u4e0b', '\u8ba2\u6b63(:|\uff1a)', '\u5df2\u66f4\u6b63', '\u6211(\u641e|\u8bf4|\u5199|\u62a5)\u9519\u4e86', '\u8bf4\u9519\u4e86', '\u5199\u9519\u4e86', '\u62a5\u4f4e\u4e86', '\u62a5\u9ad8\u4e86', '\u6539\u53e3',
])

/**
 * The session's own earlier words: my/the earlier (previous, last) reply (message, update, note, statement, answer,
 * report, claim); zhi qian/gang cai/zao xian/qian mian (wo) shuo de (xie de, bao de, jiang de, shuo guo, xie guo, bao
 * guo), ... de jie lun (shuo fa, hui fu, shu), wo zhi qian shuo/xie/bao, shang yi tiao.
 */
export const SAID_EARLIER = alt([
  `${B}(my|the) (earlier|previous|last) (reply|message|update|note|statement|answer|report|claim)`,
  `${alt(['\u4e4b\u524d', '\u521a\u624d', '\u65e9\u5148', '\u524d\u9762'])}(\u6211)?${alt(['\u8bf4\u7684', '\u5199\u7684', '\u62a5\u7684', '\u8bb2\u7684', '\u8bf4\u8fc7', '\u5199\u8fc7', '\u62a5\u8fc7', '\u7684\u7ed3\u8bba', '\u7684\u8bf4\u6cd5', '\u7684\u56de\u590d', '\u7684\u6570'])}`,
  `\u6211${alt(['\u4e4b\u524d', '\u521a\u624d', '\u65e9\u5148'])}${alt(['\u8bf4', '\u5199', '\u62a5'])}`, '\u4e0a\u4e00\u6761',
])

/** Those words called wrong: was/were/is wrong (incorrect, mistaken), withdrawn, retracted; che hui, bu dui, you wu, cuo le, zuo fei, bu cheng li. */
export const CALLED_WRONG = alt([
  '(was|were|is) (wrong|incorrect|mistaken)', 'withdrawn', 'retracted',
  '\u64a4\u56de', '\u4e0d\u5bf9', '\u6709\u8bef', '\u9519\u4e86', '\u4f5c\u5e9f', '\u4e0d\u6210\u7acb',
])
