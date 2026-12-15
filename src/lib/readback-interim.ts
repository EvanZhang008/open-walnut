/**
 * An update nobody asked for, sent before the looking is done (the readback check's "interim" hold,
 * providers/readback-guard-hook.ts). 2026-12-14: a lead whose turns notices and its tasks' notes started
 * wrote the user one reply per note ("waiting for a subagent to verify ...", "the cause is still being
 * read", "corrected: what I wrote before is withdrawn"), fourteen in 45 minutes. His words: "You keep
 * sending me corrections, I cannot tell which update is your latest", and the next day "find root cause,
 * don't update me before you find". A rule in the lead's prompt said the same and did not hold.
 *
 * Read only in a turn the person did not start, on the reply's own prose (quotes and code cut), a
 * sentence at a time, asked once a turn. Two shapes:
 *   - the looking still goes on: a word that something is under way (STILL_GOING) in a sentence that names
 *     a look (LOOK_WORDS). A bare "not known" is neither: said once in a finished report it is honest.
 *   - a correction of what was told before: a correction word (CORRECTS), or the session's earlier words
 *     (SAID_EARLIER) called wrong in the same sentence (CALLED_WRONG).
 * Builds, tests, queues and deploys are no look: "the tests still run" is not held.
 */
const alt = (xs: readonly string[]): string => `(${xs.join('|')})`

/**
 * The line that ends a turn with nothing for its reader (lib/turn-end-marker.ts NO_ACTION_TAG, kept as a literal:
 * the hook program is built where that module's imports are not wanted; a test holds the two equal).
 */
export const QUIET_TURN_LINE = '<walnut-turn status="agent-ack"/>'
const B = '(^|[^a-z])'

/**
 * Something is under way: still (being, not, un-, -ing), is/are investigating, waiting for, in progress, under way,
 * not back yet, handed to; hai zai, reng zai, zheng zai, zai deng, xian zai deng, deng dai, ye zai, zai pao, jin xing
 * zhong, jiao gei, pai le, pai gei, yi pai, yi rang, (hai) mei hui lai.
 */
export const STILL_GOING = alt([
  `${B}still (being |not |un[a-z]+|investigating|looking|checking|verifying|reading|waiting|running|open|pending|in progress|under)`,
  `${B}(am|is|are) (now |currently )?(investigating|looking into|re-?checking|re-?reading|verifying|tracing|digging)`,
  `${B}waiting (for|on) `, `${B}in progress`, `${B}under way`, 'not back yet', `${B}handed (it |this |that )?(to|over)`,
  '\u8fd8\u5728', '\u4ecd\u5728', '\u6b63\u5728', '\u5728\u7b49', '\u73b0\u5728\u7b49', '\u7b49\u5f85', '\u4e5f\u5728', '\u5728\u8dd1', '\u8fdb\u884c\u4e2d',
  '\u4ea4\u7ed9', '\u6d3e\u4e86', '\u6d3e\u7ed9', '\u5df2\u6d3e', '\u5df2\u8ba9', '\u6ca1\u56de\u6765',
])

/**
 * A look at a source: investigate, look into, verify, checking, re-check, double-check, cross-check, re-read, root
 * cause, digging, tracing, being read/checked/looked at/reviewed; pai cha, diao cha, he cha, zai cha, qu cha, cha zheng, he dui, he shi, fu he, zai du, qu du,
 * chong du, zai zhao, zai kan.
 */
export const LOOK_WORDS = alt([
  'investigat', 'look(ing)? into', 'verif', 'checking', 're-?check', 'double.check', 'cross.check', 're-?read', 'root cause', 'digging', 'tracing',
  'being (read|checked|looked at|reviewed)',
  '\u6392\u67e5', '\u8c03\u67e5', '\u6838\u67e5', '\u5728\u67e5', '\u53bb\u67e5', '\u67e5\u8bc1', '\u6838\u5bf9', '\u6838\u5b9e', '\u590d\u6838',
  '\u5728\u8bfb', '\u53bb\u8bfb', '\u91cd\u8bfb', '\u5728\u627e', '\u5728\u770b',
])

/**
 * A correction named as one: correction, I was wrong, I misstated/misreported/misspoke, I take that back, I retract,
 * correcting my/the/what; geng zheng, ding zheng, shuo cuo le, xie cuo le, bao di le, bao gao le, gai kou.
 */
export const CORRECTS = alt([
  `${B}correction( |:)`, `${B}i was wrong`, `${B}i (misstated|misreported|misspoke)`, `${B}i take (that|it) back`, `${B}i retract`, `${B}correct(s|ing) (my|the|what)`,
  '\u66f4\u6b63', '\u8ba2\u6b63', '\u8bf4\u9519\u4e86', '\u5199\u9519\u4e86', '\u62a5\u4f4e\u4e86', '\u62a5\u9ad8\u4e86', '\u6539\u53e3',
])

/**
 * The session's own earlier words: my/the earlier/previous/last reply (message, update, number, figure, statement,
 * answer, report, reading), I said/wrote/reported earlier; zhi qian/gang cai/zao xian/qian mian (wo) shuo/xie/bao/jiang,
 * shang yi tiao.
 */
export const SAID_EARLIER = alt([
  `${B}(my|the) (earlier|previous|last) (reply|message|update|number|figure|statement|answer|report|reading)`,
  `${B}i (said|wrote|reported|told you) (earlier|before)`, `${B}earlier i (said|wrote|reported)`,
  `${alt(['\u4e4b\u524d', '\u521a\u624d', '\u65e9\u5148', '\u524d\u9762'])}(\u6211)?${alt(['\u8bf4', '\u5199', '\u62a5', '\u8bb2'])}`, '\u4e0a\u4e00\u6761',
])

/** Those words called wrong: was/were/is wrong, incorrect, off, mistaken; che hui, bu dui, you wu, cuo le, yao gai, zuo fei. */
export const CALLED_WRONG = alt([
  '(was|were|is) (wrong|incorrect|off|mistaken)', 'withdrawn',
  '\u64a4\u56de', '\u4e0d\u5bf9', '\u6709\u8bef', '\u9519\u4e86', '\u8981\u6539', '\u4f5c\u5e9f',
])
