/**
 * A session cites the user's own rule ("the rule you set on 12-15", "as you said", "\u6309\u4f60\u7684\u89c4\u77e9"): the readback check
 * (src/providers/readback-guard-hook.ts, hisrule()) holds it once a turn unless something read this turn holds that
 * rule: this turn's own message (the person's words, the notes and rules Walnut put in it) or a read of this turn (where
 * his rules are kept, always: memory_read, agent_memory_read, task_history, thread_get and the like, a file of rules or
 * memory; any other read, his mail or chat included, while the turn's reads kept are under RULE_TURN_KEEP_BYTES). Held
 * when the words of the citing sentence are in none of it, when a date it gives is on no rule read with those words, or when
 * words it quotes as his are in none of it.
 *
 * 2026-12-17: asked "why not u do it", a lead answered with "the rule you set on 12-15" (in Chinese). Its memory did hold
 * a rule like it, with no date, and not that day's; it read nothing and told the date and the source as fact. A guard
 * that needs a cause word, or any read at all, let it go.
 *
 * Every pattern is a POSIX extended regular expression the hook's awk runs on the text lowercased, as
 * src/lib/readback-kinds.ts says (no `{n}` intervals, no single quote; Chinese as \u escapes).
 */
const alt = (xs: readonly string[]): string => `(${xs.join('|')})`

/**
 * The user's own name in a pattern: the hook puts the words of the installer's name there (lib/user-name-words.ts,
 * the hook's WRB_NAME); with none set it stays this word, which no lowercased text holds, so only "you" cites him.
 */
export const RULE_NAME = 'WRBNAME'

/** A date as the text gives it: 12-15, 12/15, 2026-12-15, 12\u670815\u65e5 (12 yue 15 ri / hao). */
export const RULE_DATE = alt([
  '(^|[^0-9])(20[0-9][0-9][-/.])?(1[0-2]|0?[1-9])[-/.](3[01]|[12][0-9]|0?[1-9])([^0-9]|$)',
  '(^|[^0-9])(1[0-2]|[1-9]) ?\u6708 ?(3[01]|[12][0-9]|[1-9]) ?(\u65e5|\u53f7)?',
])
/**
 * A date the text gives with a slash or a dot is a date only with its year or a word before it that dates it (on, from,
 * since, of, your, his name; ni, nin, ta, zai); one before a count word is a count (3-4 times, 3-4 tian, ci, ge). Not a
 * version or a fraction: 1.12, 3/4.
 */
export const RULE_DATE_CUE = `(^|[^a-z])(on|from|since|of|dated|your|${RULE_NAME}|${RULE_NAME}.s) ?$|(\u4f60|\u60a8|\u4ed6|\u5728) ?$`
export const RULE_DATE_COUNT = `^ ?(times|tries|runs|days|hours|minutes|mins|weeks|tests|files|${['\u6b21', '\u5929', '\u4e2a', '\u5c0f\u65f6', '\u5206\u949f', '\u5468', '\u904d'].join('|')})`

/**
 * Citing his rule. Chinese (the reader is "ni", or "ta" / his name when it is told to another): ni / his name, a date or a when
 * (zhi qian, yi qian, shang ci, zao xian, zuo tian, shang zhou, shang ge yue, qian ji tian, gang cai) maybe, maybe gen /
 * dui / gei / he wo (to me), then ding, ding xia, li, li xia, gei, shuo, jiang, xie, ti, yao qiu, gui ding, jiao dai +
 * (guo / le) + de + gui ju, gui ze, yao qiu, yuan ze, zuo fa, hua, biao zhun; an (zhao) ni de / ni ding de / ni shuo de + a rule's
 * own word (gui ju, gui ze, yuan ze, biao zhun: "an ni de" alone is "per your request", his ask of this conversation,
 * which 10 of a day's refusals took for a rule and none rightly, 2026-12-22);
 * ni (when) (to me) shuo guo, jiang guo, ti guo, yao qiu guo, ding guo, gui ding guo, jiao dai guo, qiang diao guo; ni
 * de gui ju, gui ze, yuan ze, lao gui ju. "ta" (he, when it is told to another) only with a rule after it: ta ding de
 * gui ju, an ta de gui ju, ta de gui ju; never "ta shuo guo" alone, which is anyone. Never "ni shuo de dui" (you are
 * right) or "ni de yao qiu" (your request).
 */
const ZH_YOU = ['\u4f60', '\u60a8', RULE_NAME]
const ZH_WHO = [...ZH_YOU, '\u4ed6']
const ZH_WHEN = ['\u4e4b\u524d', '\u4ee5\u524d', '\u4e0a\u6b21', '\u65e9\u5148', '\u6628\u5929', '\u524d\u5929', '\u90a3\u5929', '\u5f53\u65f6', '\u4e0a\u5468', '\u4e0a\u4e2a\u6708', '\u524d\u51e0\u5929', '\u521a\u624d', '\u65e9\u5c31']
const ZH_TOME = '((\u8ddf|\u5bf9|\u7ed9|\u548c)(\u6211|\u6211\u4eec) ?)?'
const ZH_SET = ['\u5b9a', '\u5b9a\u4e0b', '\u7acb', '\u7acb\u4e0b', '\u7ed9', '\u8bf4', '\u8bb2', '\u5199', '\u63d0', '\u8981\u6c42', '\u89c4\u5b9a', '\u4ea4\u4ee3', '\u5631\u5490']
const ZH_RULE = ['\u89c4\u77e9', '\u89c4\u5219', '\u8981\u6c42', '\u539f\u5219', '\u505a\u6cd5', '\u8bdd', '\u6807\u51c6']
/**
 * A rule by its own word (gui ju, gui ze, yuan ze, biao zhun), and what puts a permission in his mouth (shou quan,
 * xu ke, pi zhun): what "an ni de" must name to cite one. Not zhi shi or fen fu: an instruction is his ask.
 */
const ZH_RULE_OWN = ['\u89c4\u77e9', '\u89c4\u5219', '\u539f\u5219', '\u6807\u51c6', '\u6388\u6743', '\u8bb8\u53ef', '\u6279\u51c6']
const ZH_DID = ['\u8bf4\u8fc7', '\u8bb2\u8fc7', '\u63d0\u8fc7', '\u8981\u6c42\u8fc7', '\u5b9a\u8fc7', '\u89c4\u5b9a\u8fc7', '\u4ea4\u4ee3\u8fc7', '\u5f3a\u8c03\u8fc7']
/** A date or a when in a citation: 12-15, 2026-12-15, 12 yue 15 ri, zuo tian. */
const ZH_AT = `([0-9][0-9/.-]*[0-9] ?|[0-9]+ ?\u6708 ?[0-9]+ ?(\u65e5|\u53f7)? ?|${alt(ZH_WHEN)} ?)?`
export const RULE_CITE_ZH = [
  `${alt(ZH_WHO)} ?(\u5728 ?)?${ZH_AT}${ZH_TOME}${alt(ZH_SET)}(\u8fc7|\u4e86)?\u7684${alt(ZH_RULE)}`,
  `\u6309(\u7167)?${alt(ZH_YOU)} ?(\u7684|\u5b9a\u7684|\u8bf4\u7684|\u8981\u6c42\u7684)(\u8001)?${alt(ZH_RULE_OWN)}`,
  `\u6309(\u7167)?\u4ed6 ?(\u7684|\u5b9a\u7684|\u8bf4\u7684|\u8981\u6c42\u7684)(\u89c4\u77e9|\u89c4\u5219|\u539f\u5219|\u8981\u6c42)`,
  `${alt(ZH_YOU)} ?${ZH_AT}${ZH_TOME}${alt(ZH_DID)}`,
  `${alt(ZH_WHO)}\u7684(\u8001)?(\u89c4\u77e9|\u89c4\u5219|\u539f\u5219)`,
]
/**
 * English: your (his name's) own / standing / earlier rule, rules, instruction, instructions, policy, preference, standard,
 * a date before it maybe (your 12-15 rule); you (his name) said, told me, told us, insisted, ruled, required, stated; per
 * (by, under, following, according to) your (his name's) rule, words, call, decision, instructions; the rule you (his name) set,
 * gave, made, wrote, laid down; you (his name) set (gave, made, wrote, added) this (that, the, a) rule; as you (his name) said, asked, decided, wanted, put it, ruled. Never "you set the flag", "the
 * parser you wrote" or "under your home folder": a word of his, not a rule of his.
 */
const EN_HIS = `(your|${RULE_NAME}.s|${RULE_NAME}\u2019s)`
const EN_RULE = '(rule|rules|instruction|instructions|policy|preference|standard)'
export const RULE_CITE_EN = [
  `(^|[^a-z])${EN_HIS} (own |standing |earlier |old |[0-9][0-9/.-]*[0-9] )?${EN_RULE}([^a-z]|$)`,
  `(^|[^a-z])(you|${RULE_NAME}) (said|told me|told us|insisted|ruled|required|stated)([^a-z]|$)`,
  `(^|[^a-z])(per|by|under|following|according to) ${EN_HIS} (own |standing |earlier |old )?(${EN_RULE.slice(1, -1)}|words|call|decision)([^a-z]|$)`,
  `(^|[^a-z])the rule (you|${RULE_NAME}) (set|gave|made|wrote|laid down)([^a-z]|$)`,
  `(^|[^a-z])(you|${RULE_NAME}) (set|gave|made|wrote|laid down|added) (this|that|the|a|an|one) (own |standing )?${EN_RULE}([^a-z]|$)`,
  `(^|[^a-z])as (you|${RULE_NAME}) (said|asked|decided|wanted|put it|ruled)([^a-z]|$)`,
]
/** "You" in a citation (you, your; ni, nin). In a message to another task it is that task, never the user (2026-12-22: 14 replies to a lead held for "as you said", none of them his rule). */
export const RULE_YOU = '(^|[^a-z])you|\u4f60|\u60a8'
export const RULE_CITE = alt([...RULE_CITE_EN, ...RULE_CITE_ZH])

/**
 * Taken out before RULE_CITE is read: a citation asked or only if ("did you say", "if you said", "whether your rule";
 * ru guo, yao shi, shi bu shi, you mei you, shi fou + ni / ta).
 */
export const RULE_CITE_NOT = alt([
  `(^|[^a-z])(if|whether|unless|did|do|does|once) (you|${RULE_NAME}|${EN_HIS.slice(1, -1)})([^a-z]|$)`,
  `${alt(['\u5982\u679c', '\u8981\u662f', '\u662f\u4e0d\u662f', '\u6709\u6ca1\u6709', '\u662f\u5426'])}(${alt(ZH_WHO)})`,
])

/**
 * Where his rules are kept, read this turn (each kept for the check whatever the turn read before): Walnut ops that answer with his words or the rules written down (memory,
 * an agent's memory, a task's conversation, a thread, a request, a letter, a note, a task's note, a search, a board, an
 * org skill), and a file or command that names a file of rules or memory (USER.md, MEMORY.md, guidance.md, CLAUDE.md,
 * AGENTS.md, a memory/ or rules/ folder).
 */
export const RULE_READ_OPS = ['memory_read', 'agent_memory_read', 'task_history', 'thread_get', 'request_get', 'human_inbox_get', 'note_read', 'note_search', 'task_get', 'search', 'board_get', 'agent_skill_read'] as const
export const RULE_FILE = '(user|memory|guidance|claude|agents|rules?)[a-z0-9_.-]*[.]md|/memory/|/rules/|pains[.]json'

/** How much of one read is kept for the check, and of a turn's reads and message in all (bytes, normalized). */
export const RULE_READ_KEEP_BYTES = 32000
export const RULE_PROMPT_KEEP_BYTES = 200000
export const RULE_TURN_KEEP_BYTES = 600000
/**
 * What of the citing sentence the reads must hold, a share of its parts: each English word of 4 letters or more (not a
 * stop word), by its stem (skipped, skipping and skips are skip), and each window of its Chinese (bytes, 3 characters),
 * by a step.
 */
export const RULE_STOP_WORDS = ['that', 'this', 'with', 'have', 'from', 'your', 'rule', 'rules', 'said', 'told', 'what', 'when', 'then', 'them', 'they', 'will', 'would', 'there', 'here', 'into', 'also', 'just', 'like', 'been', 'were', 'does', 'done', 'make', 'made', 'only', 'some', 'than', 'very', 'more', 'most', 'must', 'should', 'could', 'because', 'which', 'asked', 'wanted'] as const
export const RULE_WINDOW_BYTES = 9
export const RULE_WINDOW_STEP = 3
export const RULE_WINDOW_SHARE = 3
/** The bytes of the citing sentence read, and around a date in the reads that its words must stand near. */
export const RULE_BODY_BYTES = 180
export const RULE_DATE_NEAR_BYTES = 400
/** The dates in the reads a date cited is looked for at, at most: a day's log has thousands of time stamps. */
export const RULE_DATE_HITS_MAX = 200
/** A time stamp in a read dates the words after it in a row of his: a task's row from the user, a thread message's "at". */
export const RULE_HIS_ROW = 'role[^a-z]*user|(^|[^a-z])at[^a-z0-9]*[0-9]*$'

/** The hold, after who and the words held. */
export const RULE_ASK = 'The person takes a rule cited as his, its date and its words, as checked. Read where his rules are kept (memory_read {"doc":"user"}, the ORG rules and notes in this turn, task_history of the task where he said it, thread_get of his thread) and cite it as written there, with the date it carries; or say you have no record of it and leave the date and his words out.'
