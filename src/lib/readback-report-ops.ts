/**
 * Who reads the words of each op of lib/user-text-ops.ts, as the readback check (src/providers/
 * readback-guard-hook.ts) needs it: a report is held only where a reader takes its words as checked.
 *
 * 2026-12-22: of 214 refusals of one day judged one by one, all 13 on a task's own working note were false
 * holds (its unpushed commits, a variable name, its own land), and so were the 14 that held "as you said" as a
 * rule of the user's in a message between tasks ("per your request" spoke to the task the message went to).
 *
 * Every op of USER_TEXT_OPS is in exactly one list (tests/providers/readback-false-holds.test.ts): a new op
 * is put where its reader is, never left out.
 */
import { USER_TEXT_OPS } from './user-text-ops.js'
import { RULE_NAME } from './readback-his-rule.js'

/** The session's own record: only some of its lines reach the user (`userLines`), and nobody reads it as a report. */
export const OWN_RECORD_OPS: readonly string[] = Object.keys(USER_TEXT_OPS).filter((op) => USER_TEXT_OPS[op]!.userLines).sort()

/**
 * A message from one task to another: "you" in it is the task that gets it, never the user, so it cites no
 * rule of his by that word (by his name, or as "he", it does); every other check holds it as it holds a card.
 */
export const TASK_MESSAGE_OPS = ['org_send', 'task_create', 'task_move', 'task_send', 'task_start', 'task_switch_engine', 'task_transfer'] as const

/**
 * A thread write: no hook refuses it for its words or the claims in them (2026-12-21, the user: freedom first on
 * threads; tests/providers/thread-write-hooks.test.ts holds every hook to that).
 */
export const THREAD_WRITE_OPS: readonly string[] = Object.keys(USER_TEXT_OPS).filter((op) => op.startsWith('thread_')).sort()

/** Words the user reads himself: a letter, a result, a board. */
export const USER_READ_OPS = [
  'approval_request', 'board_card_set', 'board_edit', 'board_post', 'board_project_set', 'board_remind', 'board_set', 'brief_write',
  'human_inbox_reply', 'human_inbox_send', 'router_route', 'task_complete', 'task_report_set', 'task_update',
] as const

/**
 * Messages that carry the session's own read come back, not someone's report: a trigger's fire carries what its own
 * check script printed (a `walnut-message` of this kind, core/peers/envelope-kit.ts EnvelopeKind), in a block of its
 * own (OWN_READ_BLOCK), so the commits and builds in that block are known as a read of them is. Not the prompt an
 * agent wrote for the fire, which stands before the block, and no other kind: a reply, a note or a notice carries
 * someone's words. 2026-12-22: a session's own land, told from its live trigger's output, was held as a commit
 * nothing read. (The answer of the session's own subagent is no read, in the foreground or the background:
 * lib/readback-kinds.ts NOT_A_SOURCE_TOOLS.)
 */
export const OWN_READ_KINDS = ['trigger'] as const
export const OWN_READ_MESSAGE = `kind="(${OWN_READ_KINDS.join('|')})"`
export const OWN_READ_BLOCK = '<external-content source="trigger check"'

/**
 * A line of a write's own output that says it failed, by the forms a failure is printed in ("! [rejected]", "error:",
 * "fatal:", "failed to push", "denied"): the ids on it are not what the write made. Not the bare words: a commit
 * subject and a test counter hold them too ("fix: the error toast", "0 failed").
 */
export const OWN_OUTPUT_FAILED = '\\[(remote )?rejected\\]|^[ \\t]*(remote: )?(!|error:|fatal:|err:)|failed to |(^|[^a-z])(denied|refused|aborted|timed out)([^a-z]|$)|nothing was written'

/**
 * A line that says whose words the markdown quote under it is: a word of saying right before the colon ("He wrote:",
 * "the log says:", "it replied:"), or someone's words named as theirs ("its reply:", "his message:"). Only such a
 * quote is someone's words: "Note:", "In other words:" and "Root cause of the error:" open the session's own.
 * shuo, xie (dao), hui fu, yuan hua, yuan wen right before the colon
 */
export const QUOTE_LEAD = `((^|[^a-z])(wrote|writes|said|says|replied|answered|reported|reports|printed|prints|quoted)( back| this| that)?|(^|[^a-z])(his|her|its|their) (own )?(words|message|note|reply|report|answer)|(\u8bf4|\u5199|\u5199\u9053|\u8bf4\u9053|\u56de\u590d|\u539f\u8bdd|\u539f\u6587)(\u662f|\u5982\u4e0b)?)[ \\t]*(:|\uff1a)[ \\t\\r*_]*$`

/**
 * A lead that is the session's own though it ends in a word of saying: "That said:", "As I said:", "I wrote:", "What
 * the evidence says:"; huan ju hua shuo, ye jiu shi shuo, jian dan (lai) shuo, zong de lai shuo, wo shuo, wo de hui fu.
 */
export const QUOTE_LEAD_OWN = '(^|[^a-z])(i|we|my|our|that|this|as|simply|what)([^a-z]|$)|\u6211|\u6765\u8bf4|\u8bdd\u8bf4|\u5c31\u662f\u8bf4|\u7b80\u5355\u8bf4|\u8fd9\u4e48\u8bf4'

/**
 * A finding of the session's own in a sentence: such a sentence is not only what a task said. wo (men) (ye, you, hai)
 * fa xian, cha dao, cha le, kan dao, que ren, he shi, ren wei
 */
export const OWN_FINDING = '(^|[^a-z])(i|we)(.ve| have)?( also| now| then| just)? (found|saw|see|read|checked|confirmed|verified|traced|determined|concluded|think|believe|suspect)([^a-z]|$)|(^|[^a-z])(my|our) (check|read|look|test|probe)|\u6211(\u4eec)?(\u4e5f|\u53c8|\u8fd8)?(\u53d1\u73b0|\u67e5\u5230|\u67e5\u4e86|\u770b\u5230|\u786e\u8ba4|\u6838\u5b9e|\u8ba4\u4e3a)'

/**
 * Between tasks (TASK_MESSAGE_OPS), words passed on with "not checked" go as sent in two shapes (the lead's ruling of
 * 2026-12-23; of 13 such holds of one day all were false): the user's own words handed to the task that owns the
 * matter (each word of saying before the mark has him as its speaker: the user, his name, he, his; yong hu, ta,
 * yuan hua), and words the message asks the task it goes to to check, in that sentence or one next to it (please
 * check, can you verify, your job to find out; qing (ni) cha, ma fan he shi, ni lai pai cha; "please confirm
 * receipt" asks nothing). A report of another task passed on as news is still one read from its source, also when
 * it only names the user, and what the user reads keeps the hold.
 */
const HIM = `(the user|${RULE_NAME}|he)`
/** The user right before the word of saying: "the user said", "he also reports"; yong hu, ta, yuan hua. */
export const USER_SPEAKER = `(^|[^a-z])(${HIM}( has| had| also| just| now| then| again| today| yesterday| earlier)*|(the user.s|the user\u2019s|his)( own)?( words| message| note| report| request)?( is| are)?)[ :,]*$`
  + '|(\u7528\u6237|\u4ed6|\u539f\u8bdd)[^a-z,.;:]*$'
/** A word of saying that names its speaker after it, and the user as the one it names: "according to the user". */
export const RELAY_OF = 'according to|per its|\u8f6c\u8ff0|found by|measured by'
export const USER_SPEAKER_AFTER = `^[ :,]*(${HIM}|him|his (words|message|note|report|request))([^a-z]|$)|^(\u4e00\u4e0b|\u4e86)?(\uff0c|\uff1a|,|:| )*(\u7528\u6237|\u4ed6|\u539f\u8bdd)`
/** Not the user, though it holds the word for him: other, they, someone else (qi ta, ta men, ta ren). */
export const NOT_HIM = '\u5176\u4ed6|\u4ed6\u4eec|\u4ed6\u4eba'
/** "Not checked:" and "## Not checked" open a list; so does a table's cell. */
export const UNCHECKED_HEADING = '(:|\uff1a)[ \\t*_]*$|^[ \\t]*[#|]'
export const CHECK_HANDOFF = '(^|[^a-z])(please|pls|can you|could you|would you|you should|need you to|want you to|ask you to|asking you to|for you to|your job (is )?to|yours to)( please| now| first| also)? (check|verify|investigate|look into|find out|trace|reproduce|research|confirm (it|this|that|whether|if|the))([^a-z]|$)'
  + '|(\u8bf7|\u9ebb\u70e6|\u5e2e\u5fd9|\u5e2e\u6211|\u4f60\u6765|\u7531\u4f60|\u4ea4\u7ed9\u4f60|\u9700\u8981\u4f60|\u8981\u4f60)(\u4f60|\u60a8)?(\u53bb|\u6765|\u5148)?(\u67e5|\u6838\u5b9e|\u6838\u5bf9|\u9a8c\u8bc1|\u786e\u8ba4(\u4e00\u4e0b|\u662f\u5426|\u8fd9|\u90a3|\u5b83|\u539f\u56e0)|\u6392\u67e5|\u8c03\u67e5|\u770b\u4e00\u4e0b|\u770b\u770b)'

/**
 * What a session keeps of the checkable things its reads named, in bytes, past a turn's end: ids (commits,
 * approvals, builds), each once, and apart from them the words of flags. One budget for both let a read of code
 * that mentions a flag (100 snake_case words a call) push out the commits read an hour before (2026-12-23: a
 * session's own land, read by git at 01:08, was held at 02:12 as a commit nothing had read in the last day).
 */
export const READ_IDS_KEPT_BYTES = 12000
export const READ_FLAGS_KEPT_BYTES = 6000
/** The ids a task's own message named, kept for a message to that task (PEER_NAMED_IDS_MAX a message). */
export const PEER_NAMED_KEPT_BYTES = 3000
export const PEER_NAMED_IDS_MAX = 40

/** The ops the check refuses a claim on: every op whose words reach a reader, but a thread write. */
export const READBACK_REPORT_OPS: readonly string[] = Object.keys(USER_TEXT_OPS).filter((op) => !OWN_RECORD_OPS.includes(op) && !THREAD_WRITE_OPS.includes(op)).sort()
