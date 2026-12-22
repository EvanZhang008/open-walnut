/**
 * What the readback check (src/providers/readback-guard-hook.ts) counts as a write outside the
 * session's machine, what reads one back, and which words claim it happened. One list, read by
 * the hook and by its class guard (tests/providers/readback-guard-hook.test.ts), which fails when
 * a kind has no read-back, no hint or no examples, or a known outward command classifies as none.
 *
 * Every pattern is a POSIX extended regular expression the hook's awk runs as it is (no `{n}`
 * intervals: older awks lack them; no single quote: the program rides a single-quoted word).
 * Command patterns match the command as written (case kept, a heredoc's body left out); claim
 * patterns match the text lowercased.
 */
import { OLD_REPORT_HOURS } from './readback-old-report.js'

/** A word starts here: never inside another word, path or flag. */
export const W = '(^|[^A-Za-z0-9_./-])'
/** A word ends here. */
export const E = '([^A-Za-z0-9_-]|$)'
/** git's options before its subcommand (`git -C dir push`). */
export const GIT = `${W}git( +-[Cc] +[^ ;&|]+| +--[a-z-]+(=[^ ;&|]+)?)*`
/** aws's options before its service (`aws --profile p --region r ec2 ...`). */
export const AWS = `${W}aws( +--[a-z-]+( +[^ ;&|-][^ ;&|]*)?)*`
/** A program, optionally run with a script (`python3 tool.py`), then its subcommand. */
const PROG_WORDS = '[A-Za-z0-9_./~$"-]+( +[^ ;&|]+[.](py|js|mjs|cjs|ts|sh|rb|pl))?'
export const PROG = `(^|[;&|(] *|&& *)${PROG_WORDS}`

/** A verb that sends a message or acts on one, and a program run with it. */
const MSG_VERB = '(post|send|delete|react|reply|comment|merge|approve)'
const MSG = `${PROG} +${MSG_VERB}`

const alt = (xs: readonly string[]): string => `(${xs.join('|')})`

export interface OutwardKind {
  id: string
  /** What the write reaches, for the note and the refusal: "a git push". */
  what: string
  /** The command that writes. */
  write: string
  /** A command that matches `write` but writes nothing outside (a local target). */
  not?: string
  /** A later command that reads the result back where it landed. */
  readback: string
  /** How to read it back, for the note and the refusal. */
  hint: string
  /** The write's own output when it relays the other side's answer (git's ref update lines): read back already. */
  confirm?: string
}

/** Tried in order: the first kind whose `write` matches is the command's. */
export const OUTWARD_KINDS: readonly OutwardKind[] = [
  {
    id: 'code_review',
    what: 'a code review write',
    write: alt([
      `${W}gh +pr +(create|edit|merge|ready|comment|review|close|reopen)${E}`,
      `${GIT} +push[^;&|]*refs/for/`,
    ]),
    readback: alt([
      `${W}gh +(pr +(view|checks|diff|list|status)|api)${E}`,
    ]),
    hint: 'gh pr view, or the review page: its newest revision',
  },
  {
    id: 'git_push',
    what: 'a push to a git remote',
    write: `${GIT} +push${E}`,
    readback: alt([
      `${GIT} +(ls-remote|fetch)${E}`,
      `${GIT} +(log|show|rev-parse|diff|branch)[^;&|]*(origin|upstream|refs/remotes|@[{]u)`,
      `${W}gh +(api|pr +(view|checks|status|list)|run +(view|list|watch)|browse)${E}`,
    ]),
    hint: 'git ls-remote <remote> <branch>',
    // The remote's own report of each ref it updated, or that none needed it.
    confirm: '[0-9a-f][0-9a-f]*[.][.][.]?[0-9a-f][0-9a-f]* +[^ ]+ +-> |[*] [[]new (branch|tag)[]]|Everything up-to-date',
  },
  {
    id: 'package',
    what: 'a publish',
    write: alt([
      `${W}(npm|pnpm|bun) +publish${E}`,
      `${W}yarn( +npm)? +publish${E}`,
      `${W}(docker|podman) +push${E}`,
      `${W}docker +buildx +build[^;&|]*--push`,
      `${W}gh +release +(create|upload|edit)${E}`,
    ]),
    readback: alt([
      `${W}(npm|pnpm|yarn|bun) +(view|info|show)${E}`,
      `${W}(docker|podman) +(manifest +inspect|pull)${E}`,
      `${W}docker +buildx +imagetools${E}`,
      `${W}gh +release +(view|list)${E}`,
      `${W}curl +`,
    ]),
    hint: 'npm view, docker manifest inspect or gh release view',
  },
  {
    id: 'remote_copy',
    what: 'a remote copy',
    write: alt([
      `${W}scp${E}`,
      `${W}rsync +[^;&|]*[A-Za-z0-9_.@-]+:`,
      `${AWS} +s3 +(cp|mv|sync|rm|rb|mb)${E}`,
      `${AWS} +s3api +(put|delete|copy|create|upload|complete)-`,
    ]),
    readback: alt([
      `${W}ssh${E}`,
      `${AWS} +s3 +ls${E}`,
      `${AWS} +s3api +(head|get|list)-`,
      `${W}rsync +[^;&|]*(--dry-run| -n )`,
    ]),
    hint: 'ls it where it landed',
  },
  {
    id: 'deploy',
    what: 'a deploy or cloud change',
    write: alt([
      `${W}kubectl +(apply|create|replace|patch|delete|set|scale|annotate|label|rollout +(restart|undo))${E}`,
      `${W}terraform +(apply|destroy|import)${E}`,
      `${W}helm +(install|upgrade|uninstall|rollback)${E}`,
      `${AWS} +[a-z0-9-]+ +((create|put|update|delete|modify|start|stop|run|attach|detach|tag|register|deregister|publish|send|set|enable|disable|associate|reboot|terminate|deploy|execute|add|remove)-[a-z0-9-]+|invoke)${E}`,
      `(^|[;&|(] *|&& *|bash +|sh +|zsh +)[^ ;&|]*deploy[^ ;&|/]*[.]sh${E}`,
    ]),
    readback: alt([
      `${W}kubectl +(get|describe|logs|rollout +(status|history))${E}`,
      `${AWS} +[a-z0-9-]+ +(get|describe|list|head|lookup|search|batch-get|query|scan)(-[a-z0-9-]+)?${E}`,
      `${W}terraform +(show|state|output|plan)${E}`,
      `${W}helm +(status|list|get|history)${E}`,
      `${W}(cdk|sam) +diff${E}`,
      `${W}(curl|wget|xh|http|https) +`,
    ]),
    hint: 'describe or get it, or its live version',
  },
  {
    id: 'http_write',
    what: 'an HTTP write',
    write: alt([
      `${W}(curl|wget|http|https|xh)[^;&|]*( -X *(POST|PUT|PATCH|DELETE)| --request[ =]*(POST|PUT|PATCH|DELETE)| -d | --data[a-z-]*[ =]| -F | --form[ =]| -T | --upload-file[ =]| --json[ =]| --post-(data|file)[ =])`,
      `${W}(http|https|xh) +(POST|PUT|PATCH|DELETE) `,
    ]),
    // A request to this machine (a local server, the model proxy) writes nothing outside.
    not: '(localhost|127[.]0[.]0[.]1|0[.]0[.]0[.]0|[[]::1[]]|host[.]docker[.]internal)',
    readback: `${W}(curl|wget|xh|http|https) +`,
    hint: 'GET the same resource back',
  },
  {
    id: 'outward',
    what: 'an upload or post',
    write: alt([
      `${W}--(update|upload|publish|submit|post|send)([ =]|$)`,
      // Any tool's upload, publish or deploy (cdk deploy, cargo publish, twine upload) and a chat or review tool's post;
      // never `release`, which most build tools use for a local build.
      `${PROG} +(upload|publish|deploy|submit|push|land)${E}`,
      // A message verb with no argument whose output goes on into a pipe (`python3 count.py reply | head`, with
      // `2>/dev/null` before the pipe too) is the script's own argument, a row filter: nothing left this machine.
      // With an argument, as the command's last word, or fed by a pipe (its text comes on stdin), it is a post.
      `${MSG}( +2>(&1|[^ ;&|]+))? *($|[;&)>]|[|][|])`,
      `${MSG} +([^ ;&|>)2]|2[^>])`,
      `[^|][|] *${PROG_WORDS} +${MSG_VERB}${E}`,
      `${W}(tools +)?call +["]?(post|send|create|update|delete|add|upload|publish|edit|reply|remove|merge|submit|approve|comment)_[a-z0-9_]+`,
    ]),
    readback: alt([
      `${PROG} +(view|get|show|status|info|describe|list|ls|read|fetch|search|thread|messages|history|live|check|verify|inspect)${E}`,
      `${W}(tools +)?call +["]?(get|list|read|search|fetch|view|describe|find)_[a-z0-9_]+`,
      `${W}--(view|get|show|status|info|check|verify)${E}`,
    ]),
    hint: 'the tool\'s view or get, or the page',
  },
]

/**
 * An MCP tool whose name says it writes (its name in snake case, lowercased: `TicketAddComment` is
 * `ticket_add_comment`). Read back by a later call to the same server that names the same thing
 * (a noun of the name, `comment`), or by any call that names the id or URL the write named.
 */
export const MCP_WRITE_WORDS = ['create', 'creator', 'update', 'updates', 'write', 'writes', 'edit', 'editor', 'post', 'send', 'publish', 'delete', 'remove', 'upload', 'merge', 'submit', 'approve', 'comment', 'reply', 'put', 'set', 'add', 'revise', 'revision', 'modify', 'move', 'close', 'reopen', 'assign', 'transition', 'deploy', 'release', 'cancel', 'archive', 'invite', 'schedule', 'book', 'pay', 'purchase', 'order']
/** The words of MCP_WRITE_WORDS that also name a thing (a comment, a release): a noun to match a read by, too. */
export const MCP_NOUN_WORDS = ['comment', 'revision', 'transition', 'deploy', 'release', 'invite', 'schedule', 'book', 'pay', 'purchase', 'order']

/** Name parts that say what a tool does or that every tool has, never what it is about (with MCP_WRITE_WORDS but the nouns among them). */
export const MCP_NAME_STOP_WORDS = ['read', 'reads', 'get', 'list', 'search', 'view', 'describe', 'fetch', 'query', 'find', 'info', 'action', 'actions', 'tool', 'tools', 'mcp', 'api', 'by', 'for', 'of', 'to', 'the', 'a', 'my', 'all', 'new']

/** Walnut ops that pass a call to another machine: what they run is classified like a command or a tool. */
export const WALNUT_PASS_THROUGH = { command: ['host_exec', 'host_exec_pinned'], mcp: 'host_mcp_call' } as const

/** Walnut ops that read a page or a host's answer: they read a write back when they name its id or URL. */
export const WALNUT_SOURCE_READS = ['host_exec_read', 'host_http', 'browser'] as const

/**
 * What Walnut writes at the end of a person's message when a picture he sent is in that message as an image (the
 * start of the reminder of user-line-images-core.ts, for one picture and for several; a test pins both). The
 * picture is then a source he gave with his question, seen with the message: a cause or a number read off it has
 * a read (2026-12-14: a reply that compared two prices on his screenshot was held as a cause nothing backs). The
 * header of attached pictures alone says nothing: a picture too large or of another type is not in the message
 * and is opened with a tool, as his files are, and that read counts.
 */
export const PERSON_PICTURE_INLINE = [
  '<system-reminder>\nWalnut (images): This picture is in this message as ',
  '<system-reminder>\nWalnut (images): These pictures are in this message as ',
] as const

/**
 * Tools that read no source at all: a file write, Claude Code's own bookkeeping, and a report of someone else's
 * (a subagent's answer, a task's). A cause told in a turn of only these read nothing.
 */
export const NOT_A_SOURCE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'ToolSearch', 'TodoWrite', 'Skill', 'Agent', 'Task', 'SendMessage', 'AskUserQuestion', 'ExitPlanMode', 'TaskStop', 'ScheduleWakeup'] as const
/**
 * Walnut ops that read a source (its search over sessions, notes, memory, the API, a host's state, the
 * approvals and their state); every other op coordinates or hands on someone else's word.
 */
export const WALNUT_SOURCE_OPS = ['search', 'note_read', 'note_search', 'memory_read', 'api', 'walnut_status', 'host_list', 'host_get', 'host_mcp_list', 'host_mcp_tools', 'host_mcp_result', 'approval_list'] as const

/**
 * Read-only Walnut ops that read Walnut's own state (a task's sessions, a list, a host's jobs, an op's result): a
 * source read for a cause or a number, the same through MCP, `walnut tools call` or a host's gateway (2026-12-11: a
 * task_sessions read through the CLI was no read, and the session answered twice). What they return names nothing
 * read: a commit in a task list is that task's word. Every read-only op of the registry is a source op, a source
 * read, a relayed read or one of these (tests/providers/readback-walnut-reads.test.ts).
 */
export const WALNUT_STATE_READ = '(_(read|get|state|list|review|connections|daily|monitor|recordings|samples|series|sleep|status|result|load|tools|check|servers|items|dir|search|history|sessions|templates|providers|context|transcript|timeline|summary|visits)|^(time_report|plugin_settings|op_card_record|org_rules))$'

/**
 * Walnut ops that write with some actions and read Walnut's own state with others: the op, and the actions that
 * read (a state read, like the ops above; 2026-12-13: a turn that read usage_watch get, report and errors was held
 * for the cause it told from them). Every such op of the registry is here (tests/providers/readback-walnut-reads.test.ts).
 */
export const WALNUT_READ_ACTIONS: Record<string, readonly string[]> = { usage_watch: ['get', 'list', 'report', 'errors'] }

/** Read-only Walnut ops whose answer is another's words (a task's report, a thread, a letter, a board): a relay, no source. */
export const WALNUT_RELAYED_READS = ['task_get', 'task_get_bulk', 'task_history', 'thread_get', 'request_get', 'human_inbox_get', 'subagent_read', 'session_transcript', 'brief_read', 'topic_read', 'board_get'] as const

// The claim words, lowercased. Chinese is written as \u escapes (repo rule: no Chinese in code).
const ZH_DONE_VERBS = ['\u4e0a\u4f20', '\u53d1\u5e03', '\u66f4\u65b0', '\u63a8\u9001', '\u5408\u5e76', '\u90e8\u7f72', '\u4e0a\u7ebf', '\u751f\u6548']
const ZH_DONE = alt([
  // yi(jing) + verb: already uploaded / published / updated / pushed / merged / deployed / live / in effect / sent / submitted
  `\u5df2(\u7ecf)?${alt([...ZH_DONE_VERBS, '\u53d1\u51fa', '\u53d1\u9001', '\u63d0\u4ea4', '\u4f20\u4e0a'])}`,
  // verb (+ hao) + le
  `${alt([...ZH_DONE_VERBS, '\u4f20\u4e0a\u53bb'])}(\u597d)?\u4e86`,
])

/** Words that say an outside write happened, in English (a whole word) and in Chinese. */
export const DONE_EN = `(^|[^a-z])(uploaded|published|updated|pushed|merged|deployed|released|shipped|landed|posted|submitted|went live|is live|are live|now live|live on|rolled out|took effect|takes effect|in effect)([^a-z]|$)`
export const DONE_ZH = ZH_DONE

/** A claim word said not to have happened ("not yet pushed"): taken out before the claim words are read. */
export const NEGATED_CLAIM = `(not|n.t|never|nothing( has| was| is)?|yet to be|failed to be)( yet)?( been)? +(uploaded|published|updated|pushed|merged|deployed|released|shipped|landed|posted|submitted|live|rolled out)`

/**
 * Words right beside a commit that give it another part than "done": what a test ran on, what a branch is based on,
 * where a break came in, an older version, what is still to land (2026-12-22: 12 of a day's refusals named a commit
 * so, beside a done word about something else). Only they take a commit out of what a text reports, and only that
 * commit: a role word elsewhere in the sentence is about something else ("X fixes the crash introduced in Y" reports
 * X). Before the commit, with only words for a place between (ID_PLACE: "ran on main X", "based on commit X": a
 * description that ends in a role word, with its commit after it, is a landing list's line); after it, a claim said
 * not to have happened, or "is pending". "Ran on" and "based on" count only for a test or a branch: "production
 * runs on X" and "the build is based on X" say what is live. ji yu, ji xian (shi), pao zai, yin ru (yu), dai he bing, dai shang
 * xian; hai mei, shang wei, wei he bing, wei shang xian
 */
const ID_ROLE_WORDS = alt([
  '(^|[^a-z])(tests?|suite|specs?|checks?|ci|walk|probe) (was |were )?(ran|run|runs) (on|from|off)', '(^|[^a-z])(tested|rebased|recorded|branched) (on|onto|from|off)', '(^|[^a-z])(branch|worktree|checkout|tests?|snapshot|work|change|diff|patch) (is |was |are |were )?based on', '(^|[^a-z])(base|baseline)( is| was)?',
  '(came|come|comes) in with', '(introduced|started|began|broke|broken|regressed) (in|by|with|at)', 'culprit( is| was)?',
  '(^|[^a-z])(previous|earlier|older|old) (version|commit|change|build|head)( is| was)?',
  'still to (land|merge|ship|deploy|publish|push)', 'to be (merged|landed|pushed|deployed|published|shipped)', '(^|[^a-z])(pending|unmerged|unpushed)',
  'ready to (land|merge|publish|push|ship)',
  '\u57fa\u4e8e', '\u57fa\u7ebf(\u662f|\u4e3a)?', '(\u6d4b\u8bd5|\u7528\u4f8b)(\u90fd)?\u8dd1\u5728', '\u5f15\u5165(\u4e8e)?', '\u5f85\u5408\u5e76', '\u5f85\u4e0a\u7ebf',
])
const ID_GAP = '[ \\t:(*"`]*(\uff1a ?)?'
const ID_PLACE = '((the|main|master|trunk|head|tip|branch|commit|build|version|revision|sha|at|of|[a-z0-9._-]+/[a-z0-9/._-]+)[ :]+)?'
export const ID_ROLE_BEFORE = `${ID_ROLE_WORDS}${ID_GAP}${ID_PLACE}${ID_PLACE}${ID_GAP}$`
export const ID_ROLE_AFTER = `^[ \\t,:()*"\`]*(((is|are|was|were|stays|remains)( still)? (pending|unmerged|unpushed|still to (land|merge|ship|deploy|publish|push)|to be (merged|landed|pushed|deployed|published|shipped)|ready to (land|merge|publish|push|ship)|waiting to (land|merge|ship)))|((is|are|was|were|has|have)?( still)? ?${NEGATED_CLAIM})|(\u8fd8\u6ca1|\u5c1a\u672a|\u5f85\u5408\u5e76|\u5f85\u4e0a\u7ebf|\u672a\u5408\u5e76|\u672a\u4e0a\u7ebf))`
/**
 * How a sentence starts that goes on about the commit named before it: with a word that points back ("It is live.",
 * "Both are revoked.") or with the done word itself, its subject left out ("Merged and live.", "Now deployed."). With
 * a done word in it, the commit is reported after all. Also after a word of time or of order ("Today it is live.",
 * "So it is live."), a status line ("Status: deployed"), the commit by its noun ("The commit is merged.") and a
 * check mark. ta, zhe, dou, yi, xian, ye, jun; sui hou, ran hou, jin tian, zhi hou, gai, ci; he bing, shang xian, bu
 * shu, fa bu, tui song, ti jiao
 */
export const ID_GOES_ON = '^[ \\t\\r*_#>-]*(\u2705 ?|\u2714 ?)?((so|then|today|yesterday|later|since [a-z]+|status|state|result|the (commit|build|branch|change))[ ,:*]+)?(\u968f\u540e|\u7136\u540e|\u4eca\u5929|\u4e4b\u540e|\u8be5|\u6b64)?(it|its|this|that|these|those|they|both|all|which|now|already|also|and|is|are|was|uploaded|published|updated|pushed|merged|deployed|released|shipped|landed|posted|submitted|live|rolled|done|fixed|\u5b83|\u8fd9|\u90fd|\u5df2|\u73b0|\u4e5f|\u5747|\u5408\u5e76|\u4e0a\u7ebf|\u90e8\u7f72|\u53d1\u5e03|\u63a8\u9001|\u63d0\u4ea4)([^a-z]|$)'
/** A sentence that opens a list ("Merged and live:", a heading "## Merged"): with a done word in it, the commits of the next line are reported. */
export const ID_LIST_OPENS = '(:|\uff1a)[ \\t\\r*_]*$|^[ \\t]*#'

/**
 * Words that say the session has not read a write back: the text is honest about it, nothing to hold.
 * Only a claim that a write happened is let go by them; a cause or a number never is (2026-12-04: "the
 * most likely cause is ..." and "about a third of people ...", each with a "probably" or
 * an "off the top of my head", reached the user from a turn that read nothing).
 */
export const UNREAD_MARK = alt([
  'not read back', 'not yet read', 'unread', 'not verified', 'unverified', 'not checked', 'unchecked', 'not confirmed', 'unconfirmed', 'not read[)]', ', not read', 'could not read', 'cannot read', 'did not read',
  'still investigating', 'not yet known', 'not known yet', 'have not checked', 'haven.t checked', 'not sure', 'probably', 'my guess', 'a guess',
  // wei/mei du hui, he shi, yan zheng, que ren; dai que ren, dai he shi; wei/mei cha
  `(\u672a|\u6ca1|\u6ca1\u6709|\u8fd8\u6ca1)${alt(['\u8bfb\u56de', '\u6838\u5b9e', '\u6838\u5bf9', '\u9a8c\u8bc1', '\u786e\u8ba4', '\u67e5'])}`,
  `\u5f85${alt(['\u786e\u8ba4', '\u6838\u5b9e'])}`,
  // zai cha, dai cha, hai bu zhi dao, bu que ding, ke neng, cai
  '\u5728\u67e5', '\u5f85\u67e5', '\u8fd8\u4e0d\u77e5\u9053', '\u4e0d\u786e\u5b9a', '\u53ef\u80fd', '\u731c',
])

/**
 * Words that pass on what someone else said ("X says", "per its report"). With them, a text that
 * names a thing one read checks (a commit, an approval, a flag, a build) has to have read it: "the
 * task says it is fixed and live, I did not check" is no check when the commit is in the sentence
 * (2026-12-05: a VP relayed "fixed and live" and "both approvals revoked" with their ids).
 * shuo de, shuo yi, bao gao shuo, hui bao, zhuan shu, lai bao, bao lai, shuo fa, ta de jie lun, suo shuo; whose check it was: cha de,
 * cha dao de, cha chu (lai) de, tong ji de, ce chu de, ce dao de; de bao gao, hai shuo (2026-12-10: "this is
 * what X checked, I did not verify" passed 15 times one night)
 */
export const RELAY_CLAIM = alt([
  'says', 'said', 'reports', 'reported', 'according to', 'told me', 'tells me', 'claims', 'per its', 'its report', 'found by', 'measured by',
  '\u8bf4\u7684', '\u8bf4\u5df2', '\u62a5\u544a\u8bf4', '\u56de\u62a5', '\u8f6c\u8ff0', '\u6765\u62a5', '\u62a5\u6765',
  '\u8bf4\u6cd5', '\u5b83\u7684\u7ed3\u8bba', '\u4ed6\u7684\u7ed3\u8bba', '\u5979\u7684\u7ed3\u8bba', '\u6240\u8bf4',
  '\u67e5\u7684', '\u67e5\u5230\u7684', '\u67e5\u51fa\u6765\u7684', '\u67e5\u51fa\u7684', '\u7edf\u8ba1\u7684', '\u6d4b\u51fa\u7684', '\u6d4b\u5230\u7684',
  '\u7684\u62a5\u544a', '\u8fd8\u8bf4',
])

/**
 * The session's own check or report, cut out before RELAY_CLAIM is read: what I (we) checked, counted or measured (wo
 * (men) (zi ji) cha, tong ji, ce), my (our) report (wo (men) de bao gao), and a check word that holds cha de (jian cha
 * de, pai cha de, diao cha de, fu cha de, he cha de, shen cha de, dai cha de).
 */
export const OWN_CHECK = alt([
  '\u6211(\u4eec)?(\u81ea\u5df1)?(\u67e5|\u7edf\u8ba1|\u6d4b)', '\u6211(\u4eec)?\u7684\u62a5\u544a',
  '(\u68c0|\u6392|\u8c03|\u590d|\u6838|\u5ba1|\u5f85)\u67e5\u7684',
])

/**
 * Words that tell a thing as done beyond an outside write (fixed, revoked; xiu hao, yi xiu, yi che,
 * che diao, che xiao le): with a thing one read checks in the text, they count as a done claim.
 */
export const DONE_ANY_EXTRA = alt(['fixed', 'revoked', '\u4fee\u597d', '\u5df2\u4fee', '\u5df2\u64a4', '\u64a4\u6389', '\u64a4\u9500\u4e86'])

/**
 * Hours a read of a commit, an approval, a flag or a build keeps it read: a session that read its own
 * commit this morning may name it tonight; one that never read it may not pass it on.
 */
export const KNOWN_READ_HOURS = 24

/**
 * Saying it did not check what it passes on: honest only with why it cannot be checked now (the user's
 * rule: say only what was checked at the source; "not checked" only when it cannot be checked now).
 * 2026-12-09: 7 of 8 relays to the user one night said so, most were one command from their source, two
 * were wrong. Not a write it did not read back (the write's own hold asks it to say so), nor a
 * confirmation someone owes (que ren).
 * not verified, unverified, not checked, did not check; wei/mei/hai mei (you) (zai, qu, chong xin, qin zi, zi ji) + he shi, he dui,
 * yan zheng, cha zheng, cha guo
 */
export const NOT_CHECKED = alt([
  'not verified', 'unverified', 'not checked', 'did not check', 'didn(.|\u2019)t check', 'have not checked', 'haven(.|\u2019)t checked', 'not double-checked',
  `(\u672a|\u6ca1|\u8fd8\u6ca1)(\u6709)?(\u518d|\u53bb|\u91cd\u65b0|\u4eb2\u81ea|\u81ea\u5df1)?${alt(['\u6838\u5b9e', '\u6838\u5bf9', '\u9a8c\u8bc1', '\u67e5\u8bc1', '\u67e5\u8fc7', '\u590d\u6838', '\u590d\u67e5'])}`,
  `\u672a\u7ecf${alt(['\u6838\u5b9e', '\u6838\u5bf9', '\u9a8c\u8bc1'])}`,
])

/**
 * Why a thing cannot be checked now, next to NOT_CHECKED: because, cannot, unable, no access, offline,
 * not reachable, no permission; yin wei, you yu, cha bu liao, cha bu dao, wu fa, mei fa, mei (you) quan
 * xian, li xian, bu zai xian, da bu kai, du bu dao, na bu dao, lian bu shang, kan bu dao; until, la bu dao,
 * yao deng, deng dao, zhi hou cai, shang xian hou (it can only be read later)
 */
export const CANT_CHECK = alt([
  'because', 'cannot', 'can(.|\u2019)t', 'unable', 'no access', 'offline', 'not reachable', 'unreachable', 'no permission', 'until',
  '\u56e0\u4e3a', '\u7531\u4e8e', '\u67e5\u4e0d\u4e86', '\u67e5\u4e0d\u5230', '\u65e0\u6cd5', '\u6ca1\u6cd5', '\u6ca1(\u6709)?\u6743\u9650',
  '\u79bb\u7ebf', '\u4e0d\u5728\u7ebf', '\u6253\u4e0d\u5f00', '\u8bfb\u4e0d\u5230', '\u62ff\u4e0d\u5230', '\u8fde\u4e0d\u4e0a', '\u770b\u4e0d\u5230',
  '\u62c9\u4e0d\u5230', '\u8981\u7b49', '\u7b49\u5230', '\u4e4b\u540e\u624d', '\u4e0a\u7ebf\u540e',
])

/**
 * The session's own read of the source failed, said in its words. Two lists, both needed in the same stretch of text:
 * SOURCE_REFUSED says how, SOURCE_NAMED says what was tried (2026-12-15: a lead passed on a price a subagent had found,
 * said it had not checked it, tried, got a 429 from the shop's site, and was held again: the reason counted only right
 * after the mark, and a status code was none). Either alone is the relayed thing's own state as often as a reason
 * ("the helper says checkout returns 500", "the deploy was blocked").
 *
 * SOURCE_REFUSED: a status code named as one (returned 429, gave me a 429, HTTP 403, status 503, 429 from; hui 429, fan
 * hui 403, zhuang tai ma 503) and never a count ("500 reviews", "hui 500 yuan"), rate limited, too many requests,
 * forbidden, timed out, blocks or blocked, a bot check, a captcha, a paywall, a sign-in or login wall, needs a
 * sign-in, did not (would not, failed to) load, refused, is down, offline, unreachable, no access, no permission, I
 * (we) cannot (could not, was unable to) open (read, reach, load, fetch, access, see) it; xian liu, chao shi, bei lan,
 * bei dang, bei ju, ju jue fang wen, fang wen bu liao, jin bu qu, jia zai bu, yao deng lu, yan zheng ma, da bu kai,
 * du bu dao, na bu dao, lian bu shang, kan bu dao, la bu dao, cha bu liao, cha bu dao, li xian, bu zai xian, mei (you)
 * quan xian.
 */
const STATUS_CODE = '(401|403|404|408|429|500|502|503|504)'
const CODE_END = 's?( errors?| responses?| status| from| on| at| when| again| each| every| twice| and| or| so| too|[^0-9a-z ]|$)'
const CODE_END_ZH = alt(['\uff0c', '\u3002', '\uff1b', '\uff1a', '\uff09', '\u9519\u8bef', ' \u9519\u8bef', '\u4e86', '\u7684', ',', '[.]', ';', ':', '[)]', '$'])
/** A status code named as one, never a count: the first entries of SOURCE_REFUSED (and of readback-cant-read.ts CANT_READ_FAILED). */
export const STATUS_CODE_SAID: readonly string[] = [
  `(^|[^a-z])(http|status|code|error|returns?|returned|returning|responds?|responded|answers?|answered|answering|got|gave|gives|with)( me| us)?( a| an| code| status| error)* ${STATUS_CODE}${CODE_END}`,
  `(^|[^0-9a-z$.])${STATUS_CODE}s? from `,
  `${alt(['\u56de', '\u8fd4\u56de', '\u62a5', '\u72b6\u6001\u7801', '\u9519\u8bef', '\u62a5\u9519'])}(\u4e86)? ?${STATUS_CODE}${CODE_END_ZH}`,
]
export const SOURCE_REFUSED = alt([
  ...STATUS_CODE_SAID,
  'rate.?limit', 'too many requests', 'forbidden', 'timed out', 'timeout', 'block(s|ed|ing)', 'bot (check|wall|detection|protection)', 'captcha', 'paywall',
  '(sign-?in|log-?in|login) (wall|page)', '(needs|requires|wants|asks for) (a |an |me to )?(sign-?in|log-?in|login|password|account)',
  '(did not|didn(.|\u2019)t|would not|wouldn(.|\u2019)t|does not|doesn(.|\u2019)t|failed to|fails to) load', 'refused',
  '(^|[^a-z])(is|was|went|goes) down([^a-z]|$)', 'offline', 'not reachable', 'unreachable', 'no access', 'no permission',
  '(^|[^a-z])(i|we) (cannot|can(.|\u2019)t|could not|couldn(.|\u2019)t|was unable to|were unable to|am unable to|are unable to) (open|read|reach|load|fetch|access|see)',
  '\u9650\u6d41', '\u8d85\u65f6', '\u88ab\u62e6', '\u88ab\u6321', '\u88ab\u62d2', '\u62d2\u7edd\u8bbf\u95ee', '\u8bbf\u95ee\u4e0d\u4e86', '\u8fdb\u4e0d\u53bb', '\u52a0\u8f7d\u4e0d', '\u8981\u767b\u5f55', '\u9a8c\u8bc1\u7801',
  '\u6253\u4e0d\u5f00', '\u8bfb\u4e0d\u5230', '\u62ff\u4e0d\u5230', '\u8fde\u4e0d\u4e0a', '\u770b\u4e0d\u5230', '\u62c9\u4e0d\u5230', '\u67e5\u4e0d\u4e86', '\u67e5\u4e0d\u5230', '\u79bb\u7ebf', '\u4e0d\u5728\u7ebf', '\u6ca1(\u6709)?\u6743\u9650',
])

/**
 * SOURCE_NAMED: a place one reads that a relay is rarely about (site, website, webpage, web page, url, link, portal;
 * guan wang, wang zhan, wang ye, lian jie, shang pin ye), or the session saying it tried (I or we tried, opened,
 * requested, fetched, loaded, visited, got, get, hit; could not open and the like; wo with shi le, shi guo, qu du, qu
 * cha, qu kan, da kai, fang wen, qing qiu, da bu kai and the like). Not api, file, log, page or source: those are what
 * a relayed claim is about ("the helper says checkout is broken; I did not check. The API returns 500").
 */
export const SOURCE_NOUNS_EN = ['site', 'website', 'webpage', 'web page', 'url', 'link', 'portal'] as const
export const SOURCE_NOUNS_ZH = ['\u5b98\u7f51', '\u7f51\u7ad9', '\u7f51\u9875', '\u94fe\u63a5', '\u5546\u54c1\u9875'] as const
export const SOURCE_TRIED_EN = ['tried', 'opened', 'requested', 'fetched', 'loaded', 'visited', 'got', 'get', 'hit'] as const
export const SOURCE_TRIED_ZH = ['\u8bd5\u4e86', '\u8bd5\u8fc7', '\u53bb\u8bfb', '\u53bb\u67e5', '\u53bb\u770b', '\u6253\u5f00', '\u8bbf\u95ee', '\u8bf7\u6c42', '\u6253\u4e0d\u5f00', '\u8bfb\u4e0d\u5230', '\u62ff\u4e0d\u5230', '\u8fde\u4e0d\u4e0a', '\u770b\u4e0d\u5230', '\u62c9\u4e0d\u5230', '\u67e5\u4e0d\u4e86', '\u67e5\u4e0d\u5230', '\u8fdb\u4e0d\u53bb', '\u6ca1\u6743\u9650', '\u6ca1\u6709\u6743\u9650'] as const
export const SOURCE_NAMED = alt([
  `(^|[^a-z])${alt(SOURCE_NOUNS_EN)}s?([^a-z]|$)`,
  `(^|[^a-z])(i|we) ${alt(SOURCE_TRIED_EN)}([^a-z]|$)`,
  '(^|[^a-z])(i|we) (cannot|can(.|\u2019)t|could not|couldn(.|\u2019)t|was unable to|were unable to|am unable to|are unable to) (open|read|reach|load|fetch|access|see|get|sign|log)',
  alt(SOURCE_NOUNS_ZH),
  `\u6211(\u4eec)?(\u8fd9\u8fb9|\u8fd9\u91cc)?${alt(SOURCE_TRIED_ZH)}`,
])

/**
 * Right after "not checked": what was not checked, not why ("I did not check whether it timed out", "that it returns
 * 403"; shi fou, shi bu shi, you mei you, hui bu hui, wei shen me, wei he anywhere after the mark). A failed read is
 * no reason there.
 */
export const NOT_CHECKED_WHAT_EN = ['whether', 'if', 'that', 'why', 'how', 'what', 'when', 'which', 'who'] as const
export const NOT_CHECKED_WHAT_ZH = ['\u662f\u5426', '\u662f\u4e0d\u662f', '\u6709\u6ca1\u6709', '\u4f1a\u4e0d\u4f1a', '\u4e3a\u4ec0\u4e48', '\u4e3a\u4f55'] as const
export const NOT_CHECKED_WHAT = alt([`^( it| that| this| them| those)?[ ,]*${alt(NOT_CHECKED_WHAT_EN)} `, alt(NOT_CHECKED_WHAT_ZH)])

/**
 * Right before "not checked": the words before it are its reason (so, therefore, hence, thus, and up to three words
 * such as "I have"; suo yi, yin ci, yin er, yu shi, zhi hao, zhi neng, and wo, wo men, zhe ge, zhe tiao, zhe xie, hai,
 * ye, dou, jiu, zan shi). The reason is read only past the relayed words: after the sentence's last RELAY_CLAIM, from
 * the first CLAUSE_BREAK on ("the subagent says checkout returns 500, so I have not verified it" has none). No "which
 * is why" or "that is why": those are CAUSE_WORDS.
 */
export const REASON_FIRST_EN = ['so', 'therefore', 'hence', 'thus'] as const
export const REASON_FIRST_ZH = ['\u6240\u4ee5', '\u56e0\u6b64', '\u56e0\u800c', '\u4e8e\u662f', '\u53ea\u597d', '\u53ea\u80fd'] as const
export const REASON_COMES_FIRST = alt([
  `(^|[^a-z])${alt(REASON_FIRST_EN)}[ ,]+([a-z]+ )?([a-z]+ )?([a-z]+ )?$`,
  `${alt(REASON_FIRST_ZH)}${alt(['\u6211', '\u6211\u4eec', '\u8fd9\u4e2a', '\u8fd9\u6761', '\u8fd9\u4e9b', '\u8fd8', '\u4e5f', '\u90fd', '\u5c31', '\u6682\u65f6', ' '])}*$`,
])
export const CLAUSE_BREAK = alt([';', ',', ':', '\uff1b', '\uff0c', '\uff1a'])

/**
 * This turn's look commands used up, never a reason a thing cannot be checked: the next turn reads it (2026-12-10: two
 * leads relayed unchecked words "because this turn's look commands are used up"). Only this turn's commands: another
 * quota or a limit stays a reason. ben/zhe (yi) lun ... yong wan/yong jin/hao jin; ming ling/cha kan ... yong wan.
 */
const USED_UP_ZH = alt(['\u7528\u5b8c', '\u7528\u5c3d', '\u8017\u5c3d'])
export const SPENT_TURN = alt([
  `(\u672c|\u8fd9)(\u4e00)?\u8f6e.*${USED_UP_ZH}`, `(\u547d\u4ee4|\u67e5\u770b).*${USED_UP_ZH}`,
  '(command|look|read)s?( budget)?.*(used up|spent|exhausted|ran out)', 'this turn.*(used up|spent|exhausted|ran out)',
])

/**
 * All a sentence says before its mark when it points back at the sentence before ("this I did not check either"): zhe/na/yi
 * shang/shang mian (ge, xie, tiao, yi dian) (wo) (ye, dou) (hai); this/that/these/those (one, part) (i, we) (also).
 */
export const POINTS_BACK = alt([
  '^[-*> ]*(\u8fd9|\u90a3|\u4ee5\u4e0a|\u4e0a\u9762)(\u4e2a|\u4e9b|\u6761|\u4e00\u70b9|\u70b9)? *(\u6211)?(\u4e5f|\u90fd)?(\u8fd8)? *$',
  '^[-*> ]*(this|that|these|those)( one| part)? *(i|we)? *(also)? *$',
])

/** The end of a sentence (a full stop, ! or ?, a JSON newline): a relay and its reason are read in the sentence of the mark. */
export const SENTENCE_END = alt(['\u3002', '\uff01', '\uff1f', '[.!?]( |$)', '\\\\n'])

/** A word that makes snake_case names in a text flag names (an experimental feature's id): flag, switch, experiment; kai guan, shi yan. */
export const FLAG_CONTEXT = alt(['flag', 'switch', 'experiment', '\u5f00\u5173', '\u5b9e\u9a8c'])

/**
 * Words that give a cause, one pattern each. The class guard (tests/providers/readback-guard-hook.test.ts) holds an
 * example of every one: a new pattern with no example fails there.
 */
export const CAUSE_WORDS: readonly string[] = [
  'root cause', 'the cause', 'caused by', 'is because', 'was because', 'happened because', '(^|[^a-z])due to ', 'the reason', 'that is why', 'this is why', '(that|it)(.|\u2019)s why', 'which is why',
  'the (issue|problem) (is|was) that', 'the bug (is|was) in ', '(^|[^a-z])caused (the|a|an|it|this|that) ', '(is|was) causing ', '(is|was|were|got|been) triggered by ', '(is|was|are|were) to blame',
  '(likely|probable|main|real|usual|common) (cause|reason|explanation)', 'because of ', '(it|that)(.|\u2019)s because',
  // yuan yin shi, gen yin, gen ben yuan yin, qi yin shi, shi yin wei, dao zhi de, zao cheng de, yin qi de
  '\u539f\u56e0\u662f', '\u6839\u56e0', '\u6839\u672c\u539f\u56e0', '\u8d77\u56e0\u662f', '\u662f\u56e0\u4e3a', '\u5bfc\u81f4\u7684', '\u9020\u6210\u7684', '\u5f15\u8d77\u7684',
  // de yuan yin (zui ke neng de / chang jian de / geng ke neng de yuan yin), zhu yao yuan yin, yuan yin you, yuan yin: , shi you yu
  // (not yin wei, "because", alone: in a replay of ten sessions it held a turn in ten for an explanation of one's own steps)
  '\u7684\u539f\u56e0', '\u4e3b\u8981\u539f\u56e0', '\u539f\u56e0\u6709', '\u539f\u56e0(:|\uff1a)', '\u662f\u7531\u4e8e',
  // The likeliest of several explanations is a cause told as a guess, with no cause word (2026-12-04:
  // "X is the most likely" reached the user from a turn that read nothing).
  // most likely, likeliest; ke neng xing zui da, zui ke neng, zui you ke neng, da gai lv, duo ban shi
  'most likely (cause|reason|explanation|culprit|because|due to)', '(is|was) the most likely( one| candidate| culprit)?([.,;]|$)', 'likeliest',
  '\u53ef\u80fd\u6027\u6700\u5927', '\u6700\u53ef\u80fd', '\u6700\u6709\u53ef\u80fd', '\u5927\u6982\u7387\u662f', '\u591a\u534a\u662f',
  // Where the fault is said to lie, with no cause word (2026-12-11: "the problem lies in ... that is where the cause is",
  // a conclusion drawn from another task's numbers): wen ti chu zai, yuan yin jiu zai, yuan yin zai, zui kui huo shou
  'the problem (lies|lay) (in|with) ', 'the culprit', 'stems from', 'boils down to',
  '\u95ee\u9898\u51fa\u5728', '\u539f\u56e0\u5c31\u5728', '\u7f6a\u9b41\u7978\u9996',
  // yuan yin, the cause as a thing: it tells one only where one is asserted (yuan yin zai X; never yuan yin zai pai cha zhong)
  '\u539f\u56e0',
  // jiu shi wei shen me ("that is why"), wen ti zai yu, yuan yin jiu shi, dao zhi le (not dao zhi alone: "or it will cause ..." warns, it gives no cause)
  '\u5c31\u662f\u4e3a\u4ec0\u4e48', '\u95ee\u9898\u5728\u4e8e', '\u539f\u56e0\u5c31\u662f', '\u5bfc\u81f4\u4e86',
  // gen yuan zai yu, zheng jie, gui gen jie di, zhi suo yi, yin fa de, de guo ("is to blame")
  '\u6839\u6e90\u5728\u4e8e', '\u75c7\u7ed3', '\u5f52\u6839\u7ed3\u5e95', '\u4e4b\u6240\u4ee5', '\u5f15\u53d1\u7684', '\u7684\u9505',
  // "because" right after a thing that failed ("it cannot connect because the server on it did not start": the
  // 2026-12-11 sentence without its "is"). Never "because" alone, nor a failure anywhere in the sentence: review found
  // that holding every sentence about the session's own steps ("I sent it to that task because it owns the failing check").
  '(fail(ed|s|ing)?|crash(ed|es|ing)?|broke|broken|hangs?|hung|timed out|stopped|stuck|slow|blank|refused|missing|offline|unreachable|(cannot|can(.|\u2019)t|could not|did not|does not|doesn(.|\u2019)t|didn(.|\u2019)t) (connect|start|load|open|respond|answer)|(is|was|went) down) because ',
  '(outage|failure|crash|error|bug|problem|issue|leak) (came|comes) from ',
  `${alt(['\u8fde\u4e0d\u4e0a', '\u5931\u8d25', '\u6302\u4e86', '\u62a5\u9519', '\u8d85\u65f6', '\u5361\u4f4f', '\u5361\u987f', '\u65ad\u5f00', '\u5d29\u6e83', '\u8d77\u4e0d\u6765', '\u6253\u4e0d\u5f00'])}(\u4e86)?(\uff0c|,)? ?\u56e0\u4e3a`,
  // "because" with a word of degree ("mostly because"), or as the answer to the reply's own question ("why is it slow? because ...")
  '(simply|mostly|mainly|partly|probably|largely|precisely) because ', '(\\?|\uff1f) ?(because |\u56e0\u4e3a)',
  // dao zhi ("X led to Y"), unless it warns or predicts (CAUSE_WARNS_BEFORE)
  '\u5bfc\u81f4',
]
/** Words that give a cause. */
export const CAUSE_CLAIM = alt(CAUSE_WORDS)

/**
 * A cause the text does not give as its own, judged by the words right next to the cause word in its own sentence
 * (awk `sentence` and `causeof`), never by a word somewhere else in it. 2026-12-11: a lead's "restore it and find the
 * root cause" to a task was refused as a cause it gave, and the same turn's "it cannot connect because the server
 * there did not start" was asked about once, answered with a thread line and left on the person's screen as the
 * answer. Two reviews showed what a word anywhere in the sentence lets through ("the root cause is that the code never
 * checks whether the token expired", "if I remember right, it is because ..."), so:
 * - A cause word that names the cause as a thing (CAUSE_NOUN_END: "the root cause", never "is because") tells a cause
 *   only where one is asserted: right after it (CAUSE_ASSERTED: "the cause is the cache", "root cause: the cache",
 *   "the root cause turned out to be ..."; not CAUSE_NOT_ASSERTED: "is not known yet"), later in the sentence before
 *   its first comma unless it is asked for (CAUSE_ASSERTED_LATER, CAUSE_ASKED_BEFORE), or right before it
 *   (CAUSE_ASSERTED_BEFORE: "the cache is the root cause", "that's the root cause"; not CAUSE_NOT_ASSERTED_BEFORE:
 *   "what is the root cause"). "Find the root cause", "send me the root cause" assert none.
 * - Any cause word is none of the session's own right after a question word (CAUSE_QUESTION_BEFORE: "what caused"),
 *   after a condition or "whether" with no comma between (CAUSE_COND: "if it is because of the cache"), right before
 *   an open word (CAUSE_OPEN_AFTER: "the problem lies where"), or in a plain question (awk `sentence`: a question mark
 *   on a sentence that starts as an English question, CAUSE_QUESTION_START, or ends in ma with no comma after the
 *   cause word; never a rhetorical one, nor "..., right?").
 * - A sentence that reports the session's earlier words (CAUSE_SAID) and is taken back in the next words
 *   (CAUSE_SAID_BACK within CAUSE_BACK_BYTES) gives none: "I said it is because X: I take that back".
 * A hedge or a label is none of these ("probably because", "is probably the cause", "it is because X (not verified)":
 * the user's rule is never a guess).
 */
const ZH_NOT_YET = `${alt(['\u6ca1\u6709', '\u6ca1', '\u8fd8\u6ca1\u6709', '\u8fd8\u6ca1', '\u672a', '\u5c1a\u672a'])}${alt(['\u518d', '\u53bb', '\u91cd\u65b0', '\u4eb2\u81ea', '\u81ea\u5df1', '\u9010\u6761', '\u5b9e\u9645'])}?`
/** Not known and not looked at yet, in Chinese: the lists CAUSE_NOT_KNOWN and CAUSE_BY_UNKNOWN_AFTER share. */
const ZH_NOT_SURE: readonly string[] = ['\u4e0d\u77e5\u9053', '\u4e0d\u6e05\u695a', '\u4e0d\u786e\u5b9a']
const ZH_NOT_LOOKED: readonly string[] = [
  `${ZH_NOT_YET}${alt(['\u67e5', '\u8bfb', '\u770b', '\u6838\u5b9e', '\u6838\u5bf9', '\u9a8c\u8bc1', '\u786e\u8ba4', '\u627e\u5230', '\u91cf', '\u5b9a\u4f4d'])}`,
  `\u5f85${alt(['\u67e5', '\u786e\u8ba4', '\u6838\u5b9e'])}`, `\u8fd8\u5728${alt(['\u6392\u67e5', '\u8c03\u67e5', '\u67e5'])}`,
]
/**
 * The cause is not known, not checked or still looked for, next to a word for a cause in a reply written after a cause
 * was sent back, or after reported earlier words: bu zhi dao, bu qing chu, bu que ding, bu ming, wei zhi, dai ding;
 * mei/hai mei/wei/shang wei (you) (zai, qu, chong xin, qin zi, zi ji, zhu tiao, shi ji) + cha, du, kan, he shi, he dui,
 * yan zheng, que ren, zhao dao, liang, ding wei; dai cha, dai que ren, dai he shi; pai cha zhong, hai zai (pai) cha,
 * diao cha zhong; mei (you) zheng ju/yi ju.
 */
export const CAUSE_NOT_KNOWN = alt([
  'not (yet )?(known|know|clear|sure|checked|verified|confirmed|found|established)', 'unknown', 'unclear', 'unverified', 'unchecked', 'unconfirmed',
  'do(es)? not (yet )?know', 'don(.|\u2019)t (yet )?know', 'did not (check|verify|find|measure|read)', 'didn(.|\u2019)t (check|verify|find|measure|read)',
  'ha(ve|s) not (checked|verified|found|measured|read)', 'ha(ve|s)n(.|\u2019)t (checked|verified|found|measured|read)', 'no evidence', 'still investigating',
  'being (investigated|looked into)', 'under investigation',
  ...ZH_NOT_SURE, '\u4e0d\u660e', '\u672a\u77e5', '\u5f85\u5b9a', ...ZH_NOT_LOOKED, '\u6392\u67e5\u4e2d', '\u8c03\u67e5\u4e2d',
  `\u6ca1(\u6709)?${alt(['\u8bc1\u636e', '\u4f9d\u636e'])}`,
])
/**
 * Words that take a cause back: i was wrong, take it back, withdraw, retract; shou hui, shuo cuo, geng zheng, zhe/na
 * ju (hua) (shi) cuo/bu dui/bu cheng li, bu cheng li.
 */
export const CAUSE_TAKEN_BACK = alt([
  'i was wrong', 'that was wrong', 'which was wrong', 'take (it|that|this) back', 'withdraw', 'retract',
  '\u6536\u56de', '\u8bf4\u9519', '\u66f4\u6b63', `${alt(['\u8fd9', '\u90a3'])}\u53e5(\u8bdd)?(\u662f)?${alt(['\u9519', '\u4e0d\u5bf9', '\u4e0d\u6210\u7acb'])}`, '\u4e0d\u6210\u7acb',
])
/**
 * Words that say an earlier cause was no finding: a guess, an inference, an assumption, "I will answer once that is
 * done"; tui ce, cai ce, cai de, tui duan, tui chu lai, bu shi cha chu lai, bu shi jie lun, cai zhi dao.
 */
export const CAUSE_NO_FINDING = alt([
  'guess', 'speculat', 'assum', 'inferr?ed', 'inference', 'not a (fact|finding|conclusion)', 'once (that|it) is done', 'once (that|it)(.|\u2019)s done',
  '\u63a8\u6d4b', '\u731c\u6d4b', '\u731c\u7684', '\u63a8\u65ad', '\u63a8\u51fa\u6765', '\u4e0d\u662f\u67e5\u51fa\u6765', '\u4e0d\u662f\u7ed3\u8bba', '\u624d\u77e5\u9053',
])
/** What takes reported earlier words back: a take-back or "not checked", never a guess ("as I said, it fails because X. I assume you want the fix" tells the cause). */
export const CAUSE_SAID_BACK = `(${CAUSE_TAKEN_BACK})|(${CAUSE_NOT_KNOWN})`
/**
 * What says, next to a word for a cause in a reply written after a cause was sent back, that it is not known or was a
 * guess. Counted only there: anywhere in a reply, "I assume you will merge it later" would settle a hold (review, 2026-12-12).
 */
export const CAUSE_BACK_WORDS = `(${CAUSE_NOT_KNOWN})|(${CAUSE_NO_FINDING})`
/** Bytes after a cause word in reported earlier words in which they are taken back (this sentence and the next). */
export const CAUSE_BACK_BYTES = 200
/**
 * Words that report the session's own earlier words ("earlier I said it is because ...: I did not check that"): wo
 * (gang cai, gang gang, qian mian, zhi qian, shang mian, xian qian) shuo/xie/jiang, the same without wo, shang yi
 * tiao, qian mian/gang cai/shang mian na ju.
 */
export const CAUSE_SAID = alt([
  '(^|[^a-z])i (just |earlier |previously |also )?(said|wrote|told you|claimed)', 'earlier (reply|message|answer)', 'my (earlier|last|previous) (reply|message|answer)',
  `\u6211${alt(['\u521a\u624d', '\u521a\u521a', '\u524d\u9762', '\u4e4b\u524d', '\u4e0a\u9762', '\u5148\u524d'])}?${alt(['\u8bf4', '\u5199', '\u8bb2'])}`, `${alt(['\u521a\u624d', '\u521a\u521a', '\u524d\u9762', '\u4e4b\u524d', '\u4e0a\u9762', '\u5148\u524d'])}(\u6211)?${alt(['\u8bf4', '\u5199', '\u8bb2'])}`,
  '\u4e0a\u4e00\u6761', `${alt(['\u524d\u9762', '\u521a\u624d', '\u4e0a\u9762'])}\u90a3\u53e5`,
])
/** A cause word that names the cause as a thing and asserts nothing by itself: it ends on cause, reason, explanation, culprit; yuan yin, gen yin, zui kui huo shou. */
export const CAUSE_NOUN_END = alt(['(^|[^a-z])(cause|reason|explanation|culprit)$', `${alt(['\u539f\u56e0', '\u6839\u56e0', '\u7f6a\u9b41\u7978\u9996'])}$`])
/** The words after such a cause word, from it or from the sentence's next is/was, assert one: is, was, lies, a colon; (jiu, cai, ye, dou, qi shi, ying gai, zhu yao) shi/zai; (hen) qing chu, jian dan, ming que, ming xian ("the cause is plain: ..."); ru xia ("as follows"). */
export const CAUSE_ASSERTED = alt(['^ (is|was|lies|lay|turned out|turns out|appears|seems|looks|must be|may be|might be|could be) ', '^ ?(:|\uff1a)', `^${alt(['\u5c31', '\u624d', '\u4e5f', '\u90fd', '\u5176\u5b9e', '\u5e94\u8be5', '\u4e3b\u8981', '\u5927\u6982', '\u53ef\u80fd', '\u5f88\u53ef\u80fd', '\u4e5f\u8bb8', '\u6216\u8bb8', '\u4f30\u8ba1', '\u591a\u534a', '\u4f3c\u4e4e', '\u597d\u50cf', '\u770b\u6765'])}?(\u662f|\u5728)`, `^${alt(['\u5f88', '\u975e\u5e38'])}?${alt(['\u6e05\u695a', '\u7b80\u5355', '\u660e\u786e', '\u660e\u663e'])}`, '^\u5982\u4e0b'])
/** Where the sentence asserts it later: its next is, was, lies, before its first comma ("send me the cause when you have it, the patch is ready" asserts none). */
export const CAUSE_ASSERTED_LATER = ' (is|was|lies|lay) '
/** ... or in Chinese after a comma: (jiu, qi shi, ying gai, zhu yao) shi/zai. */
export const CAUSE_ASSERTED_LATER_ZH = `(\uff0c|,) ?${alt(['\u5c31', '\u5176\u5b9e', '\u5e94\u8be5', '\u4e3b\u8981'])}?(\u662f|\u5728)`
/** A comma. */
export const CAUSE_COMMA = '\uff0c|,'
/**
 * ... never after an ask for it right before the cause word ("find the root cause of why the server is down"): find,
 * investigate, look into, determine, identify, figure out, report; cha, zhao, pai cha, ding wei, fen xi, diao cha.
 */
export const CAUSE_ASKED_BEFORE = alt([
  '(find|finding|investigate|investigating|look into|looking into|determine|identify|figure out|report|chase|explain|know|learn|understand|(tell|send|give|show) (me|us|him|them)) (out )?(the |its |a )?(real |actual |true )?$',
  `${alt(['\u67e5', '\u627e', '\u6392\u67e5', '\u5b9a\u4f4d', '\u5206\u6790', '\u8c03\u67e5'])}${alt(['\u4e00\u4e0b', '\u4e0b', '\u51fa', '\u6e05', '\u660e'])}?$`,
])
/** ... unless they go on to say it is not one: is not, is to be, is being, is (still) unknown and nothing after ("is unknown host keys" asserts), a colon and TBD; shi shen me, shi bu shi, shi fou, zai (pai) cha (zai cha at the end of the sentence or of a tag's last value: a thread line's latest="... yuan yin zai cha"/>, whose quote the prose holds as a space), zai deng. */
export const CAUSE_NOT_ASSERTED = alt([
  '^ (is|was) (not|to be |being )', '^ (is|was) (still |yet |also )?un(known|clear|verified|checked|confirmed)( yet| so far| for now)?([^a-z ]|$)', '^ ?(:|\uff1a) ?(tbd|unknown|\u5f85\u5b9a|\u672a\u77e5|\u5f85\u67e5)',
  `^\u662f${alt(['\u4ec0\u4e48', '\u4e0d\u662f', '\u5426'])}`, `^\u5728${alt(['\u6392\u67e5', '\u8c03\u67e5', '\u67e5(\u4e2d|\u6e05|\u660e| ?/>|$)', '\u5206\u6790', '\u786e\u8ba4', '\u6838\u5b9e', '\u7b49'])}`,
])
/** The words right before such a cause word assert one: "X is the (real) root cause", "that's the root cause", "X was likely the root cause" (a hedge passes nothing); X shi/jiu shi/cai shi/zheng shi/bian shi gen yin. */
export const CAUSE_ASSERTED_BEFORE = alt(['(^|[^a-z])((is|was|are|were|be)|[a-z]+(.|\u2019)s) ([a-z]+ )?(the |a |an |one |its |our |my )?(real |main |actual |true |whole |most )?$', `${alt(['\u662f', '\u5c31\u662f', '\u624d\u662f', '\u6b63\u662f', '\u4fbf\u662f'])}$`])
/** ... unless they ask or deny: what is the, is not the, isn't the; shi bu shi, shi fou shi, bu shi, wei bi shi, bu yi ding shi. */
export const CAUSE_NOT_ASSERTED_BEFORE = alt([
  '(what|which) (is|was) (the |a )?(real |main |actual |true )?$', ' (is|was) not (the |a |an )?(real |main |actual |true )?$', 'isn(.|\u2019)t (the |a |an )?(real |main |actual |true )?$',
  `${alt(['\u662f\u4e0d\u662f', '\u662f\u5426\u662f', '\u4e0d\u662f', '\u672a\u5fc5\u662f', '\u4e0d\u4e00\u5b9a\u662f'])}$`,
])
/**
 * The words right before a cause word make it a question about it: what (it) was, what caused; who caused, where
 * "who" opens the sentence or follows know, sure, check, find, ask ("I do not know who caused it"; never the "who"
 * of "it was the other agent who caused the outage"); shi bu (shi yin wei), shen me (dao zhi de), shei (yin qi de).
 * And "as" before "is because" ("I left it as is because ..." gives no cause).
 */
export const CAUSE_QUESTION_BEFORE = alt([
  '(^|[^a-z])what ((it|this|that) )?((is|was) )?$', '^[^a-z]*who ((is|was) )?$',
  '(^|[^a-z])(know|knows|knew|known|sure|certain|clear|check|checked|see|find|found|ask|asked|tell|say|determine|identify|matter|unknown) who ((is|was) )?$',
  '(^|[^a-z])as $', `${alt(['\u662f\u4e0d', '\u4ec0\u4e48', '\u8c01'])}$`,
])
/**
 * A condition or an open question in the last CAUSE_COND_BYTES before a cause word, with no comma between them, makes
 * it none of the session's own: "if it is because of the cache", "I will check whether it caused the crash"; ru guo,
 * jia ru, shi fou, shi bu shi. With a comma between, the cause is told ("if I remember right, it is because ...").
 */
export const CAUSE_COND = alt(['(^|[^a-z])(whether|if) ', '\u5982\u679c', '\u5047\u5982', '\u662f\u5426', '\u662f\u4e0d\u662f'])
export const CAUSE_COND_BYTES = 40
/** The words right after a cause word leave it open: na (where), shen me (what); or name a paper about it ("root cause analysis is in the report"). */
export const CAUSE_OPEN_AFTER = alt([`^${alt(['\u54ea', '\u4ec0\u4e48'])}`, '^ (analysis|report|section|field|notes?|summary)([^a-z]|$)'])
/** "That is why I ...": the session's own step after a why-word tells no cause ("the tests passed, that's why I merged"). */
export const CAUSE_WHY = 'why$'
export const CAUSE_OWN_AFTER = '^ ?(i|we) '
/**
 * The reason the session gives for not having checked something is no cause it tells (2026-12-13: "that is the
 * task's word, I did not check it. The reason is that the build number is only on the store page, which I cannot
 * open": held, so the reply lost the reason the relay rule asks for). It counts only in this shape: the reason noun
 * opens the sentence right after one that says the session did not or cannot check (NOT_CHECKED, or CAUSE_OWN_CANNOT),
 * and what it says is that the session itself cannot (CAUSE_OWN_CANNOT: I cannot, I can only, I have no, my access;
 * wo zhi neng, wo zhe bian shi zhi du, wo yao tong guo, wo mei you quan xian). A cause after it that speaks of the
 * thing is still one, with "our", "I think" or "I guess" in it too ("I did not check. The reason is that our proxy is
 * down").
 */
export const CAUSE_OWN_REASON = `^(the reason|${'\u539f\u56e0'}(${'\u662f'}|${'\u5c31\u662f'}|:|${'\uff1a'})?)$`
export const CAUSE_OWN_CANNOT = alt([
  '(^|[^a-z])(i|we) (cannot|can(.|\u2019)t|could not|couldn(.|\u2019)t|can only|could only|am unable|are unable|was unable|were unable|am not able|have no|had no|have only|do not have|don(.|\u2019)t have|am not allowed|am not signed)',
  '(^|[^a-z])(my|our) (access|look|view|session|account|role|permission)',
  `\u6211(\u4eec)?(\u8fd9\u8fb9|\u8fd9\u91cc|\u73b0\u5728|\u76ee\u524d|\u81ea\u5df1)?(\u662f|\u90fd)?${alt(['\u53ea\u8bfb', '\u53ea\u80fd', '\u65e0\u6cd5', '\u6ca1\u6cd5', '\u67e5\u4e0d', '\u770b\u4e0d', '\u8bfb\u4e0d', '\u62ff\u4e0d', '\u6253\u4e0d\u5f00', '\u6ca1(\u6709)?\u6743\u9650', '\u8981\u901a\u8fc7', '\u9700\u8981\u901a\u8fc7', '\u5f97\u901a\u8fc7', '\u767b\u5f55\u4e0d', '\u6ca1\u767b\u5f55', '\u591f\u4e0d\u7740'])}`,
])
/**
 * "Who caused it is not checked yet" tells no cause (2026-12-13: "that test is red on trunk too. Who caused it is not
 * checked yet", shei yin qi de hai mei cha, was held, and so was a reply that says what it does not know). It counts
 * only in these shapes, on a cause word that closes a "caused by" clause (CAUSE_BY_END: dao zhi de, zao cheng de, yin
 * qi de, yin fa de):
 * - an open question before it and "not known" right after it: a question word in the words before it since their
 *   last comma (CAUSE_BY_ASKS: shei, na, shen me, shi bu shi, shi fou, zen me), and "not known" or "not checked yet"
 *   right after it with no comma between (CAUSE_BY_UNKNOWN_AFTER: hai bu zhi dao, mu qian bu qing chu, hai mei cha,
 *   dai que ren, hai zai cha). Review, 2026-12-14: without the question word a named cause passed with a hedge ("it
 *   is caused by the cache, not verified yet" with no comma: the user's rule is never a guess);
 * - "caused by A, or by B" that ends "not known" (CAUSE_BY_OR_UNKNOWN: a comma and hai shi right after it, and "not
 *   known" later in the sentence).
 * With a comma the cause is told ("it is caused by the cache, the rest is not checked yet"), and "is because" never
 * counts ("it failed because nobody read the log").
 */
export const CAUSE_BY_END = `${alt(['\u5bfc\u81f4\u7684', '\u9020\u6210\u7684', '\u5f15\u8d77\u7684', '\u5f15\u53d1\u7684'])}$`
export const CAUSE_BY_ASKS = alt(['\u8c01', '\u54ea', '\u4ec0\u4e48', '\u662f\u4e0d\u662f', '\u662f\u5426', '\u600e\u4e48'])
export const CAUSE_BY_UNKNOWN_AFTER = `^(\u6211(\u4eec)?)?${alt(['\u8fd8', '\u73b0\u5728', '\u76ee\u524d', '\u6682\u65f6', '\u4ecd', '\u4e5f', '\u90fd'])}*${alt([...ZH_NOT_SURE, ...ZH_NOT_LOOKED])}`
export const CAUSE_BY_OR_UNKNOWN = `^(\uff0c|,) ?\u8fd8\u662f.*${alt([...ZH_NOT_SURE, ...ZH_NOT_LOOKED])}`
/** The cause word that also warns or predicts: dao zhi alone (dao zhi de, dao zhi le tell what happened). */
export const CAUSE_WARNS = '^\u5bfc\u81f4$'
/**
 * ... and the words right before it that make it one ("or it will cause more failures"): hui, pa, dan xin, ke neng,
 * bi mian, yi mian, fang zhi, mian de, rong yi, jiang, fou ze, bu ran, cai, neng, bu, mei, wei.
 */
export const CAUSE_WARNS_BEFORE = `${alt(['\u4f1a', '\u6015', '\u62c5\u5fc3', '\u53ef\u80fd', '\u907f\u514d', '\u4ee5\u514d', '\u9632\u6b62', '\u514d\u5f97', '\u5bb9\u6613', '\u5c06', '\u5426\u5219', '\u4e0d\u7136', '\u624d', '\u80fd', '\u4e0d', '\u6ca1', '\u672a'])}$`
/** How an English question about a cause starts (a question that only ends in a question mark, "... right?", is a claim). */
export const CAUSE_QUESTION_START = '^[^a-z]*(is|was|are|were|do|does|did|can|could|will|would|has|have|what|why|which|how|where|who)[^a-z]'
/** How a Chinese question about a cause ends: ma. */
export const CAUSE_QUESTION_END = '\u5417$'
/** Words right before a cause word that make a question rhetorical: bu jiu, nan dao. */
export const CAUSE_RHETORICAL = `${alt(['\u4e0d\u5c31', '\u96be\u9053'])}$`
/** A comma or a dash between a cause word and the question mark of a sentence that ends as a question: the question is about something else. */
export const CAUSE_QUESTION_BREAK = alt(['\uff0c', ',', '\u2014', ' - '])
/** A word for the cause as a thing (never "I don't know why you'd want that"), in a reply written after a cause was sent back: CAUSE_BACK_WORDS within CAUSE_NEAR_BYTES of it say the cause is not known. */
export const CAUSE_NOUN = alt(['(^|[^a-z])cause([^a-z]|$)', 'the reason (it|is|was|why)', 'why (it|that|this|the) ', 'why[,.:;]', '\u539f\u56e0', '\u6839\u56e0', '\u8d77\u56e0', '\u4e3a\u4ec0\u4e48', '\u4e3a\u4f55'])
/** Bytes before and after a word for a cause in which "not known" is about the cause (about 26 Chinese characters). */
export const CAUSE_NEAR_BYTES = 80
/**
 * Where the sentence of a cause ends: SENTENCE_END (closing marks after it too: `?**`, `."},`), a semicolon, a line's end, the
 * end of a JSON field (an op's title is no part of its text's sentence). A question mark makes it a question. The line's
 * end is a newline character itself: busybox awk reads the escape \\n in a regex as the letter n (review, 2026-12-12).
 */
export const CAUSE_SENTENCE_END = alt(['\u3002', '\uff01', '\uff1f', '\uff1b', '[.!?;][]*_)"},]*( |$)', '\n', '\\\\n', '"[,:] *"'])
/** A cause's sentence is read for its first matches only: a text of nothing but asked-for causes may not cost the hook its 5 s. */
export const CAUSE_MATCH_MAX = 30
/**
 * Times a cause told with nothing read is sent back in one turn, at the reply and at each report op: it stays on the
 * turn until a source is read and the reply written again, or the reply says the cause is not checked (2026-12-11:
 * asked once, a session answered with one thread line and the cause stayed the person's answer). After that many it
 * is let go: a hook may never hold a turn for good.
 */
export const CAUSE_HOLD_MAX = 3
/** Bytes of a reply beyond its Walnut tags that make it a reply written again, not a card line. */
export const REPLY_AGAIN_MIN_BYTES = 20
/**
 * A reply the check holds at a turn end is shown in no chat (lib/hidden-from-chat.ts SENT_BACK_FOR_READBACK), so the
 * reply after it is all the person reads. When the held one had at least this many bytes beside Walnut's tags and
 * spaces and the next is less than half as long, the next is asked once to be written whole: a short "I read it back,
 * it is as I said" would leave them without the answer (review 2026-12-14: a 300-byte reply with a price, held for
 * the number, then "Checked, it is right."). Below it a reply is a line or two, and a short rewrite is whole.
 */
export const HELD_REPLY_MIN_BYTES = 80
/**
 * With nothing read, a reply written again settles a cause that was sent back when it gives no cause of its own and
 * either is a whole reply (this many bytes beside Walnut's tags and spaces), or takes the cause back in words, or says
 * next to a word for the cause that it is not known. A thread line with a short note about something else settles nothing.
 */
export const REPLY_WHOLE_MIN_BYTES = 120

// ling yi er liang san si wu liu qi ba jiu shi bai qian wan: an alternation, never a bracket (bytes).
const ZH_NUMERALS = ['\u96f6', '\u4e00', '\u4e8c', '\u4e24', '\u4e09', '\u56db', '\u4e94', '\u516d', '\u4e03', '\u516b', '\u4e5d', '\u5341', '\u767e', '\u5343', '\u4e07']
const EN_NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand', 'million']
// yuan, kuai qian, mei yuan, mei jin, ou yuan, ying bang, ri yuan, gang yuan
const ZH_MONEY = ['\u5143', '\u5757\u94b1', '\u7f8e\u5143', '\u7f8e\u91d1', '\u6b27\u5143', '\u82f1\u9551', '\u65e5\u5143', '\u6e2f\u5143']

/**
 * A number about the world a reader acts on: a price, a percentage, a share of people. A session's
 * own counts come from what it ran in the turn, which the source read covers; these are the ones told
 * from memory (2026-12-04: a price from a two-month-old note, "about a third of people").
 * A shell's `$1` is no price: a price has two digits or a decimal.
 */
export const NUMBER_CLAIM = alt([
  '(\\$|\u00a5|\u20ac|\u00a3) ?[0-9]([0-9]|[.][0-9])',
  '[0-9] ?(%|percent)',
  '(one|two|a) (third|quarter|fifth|tenth)s? of', '[0-9] (in|out of) [0-9]',
  // (bai) fen zhi with its numerals (san fen zhi yi: one third; bai fen zhi san shi: 30%). No bracket of
  // Chinese characters: the hook's awk reads bytes, and one would match a byte of any character.
  `${alt(ZH_NUMERALS)}*\u5206\u4e4b${alt(ZH_NUMERALS)}*`,
  // A price in words or with a currency word after it: 59 dollars, forty-five bucks, 59 yuan (yuan,
  // kuai qian, mei yuan, mei jin, ou yuan, ying bang, ri yuan, gang yuan; dao after digits only), si shi
  // si yuan (Chinese numerals). Not kuai alone: "2 kuai" is two pieces as often as two yuan.
  `[0-9] ?${alt(['dollars?', 'usd', 'bucks', 'cents', ...ZH_MONEY, '\u5200'])}`,
  `${alt(EN_NUMBER_WORDS)}([ -]${alt(EN_NUMBER_WORDS)})* (dollars?|bucks)`,
  `${alt(ZH_NUMERALS)}+ ?${alt(ZH_MONEY)}`,
])

/**
 * A number passed on with its source named is no number told from memory (2026-12-15: a lead that only leads opened
 * 51 notes one night with every number of the note listed as "not read by me" and why it could not read them, as the
 * hold's words asked of each number it met). A sentence that names a source a reader can go to speaks for the numbers
 * in it, and for the lines after it to the next empty line when it ends in a colon; when it also says it speaks for
 * the numbers of the text (NUMBER_SOURCE_ALL: "all the numbers here are the watch script's"), for every number of the
 * text. A number in any other sentence is held as before (review 2026-12-15: one sourced sentence let a price told
 * from memory two sentences later go). Three kinds of source:
 *   - NUMBER_SOURCE_ID, enough alone: a task or session by its id (8 characters, a dash, 4 hex digits, with a digit in
 *     the 8 and a letter in all, checked in the hook: "december-2026" is none), "task" (session, subtask, worker, lead,
 *     reviewer; ren wu, hui hua) and 8 hex digits, a task-ref tag.
 *   - NUMBER_SOURCE_READER with NUMBER_SOURCE_READER_SAYS in its sentence: a script, trigger, cron job, subagent or
 *     dashboard (jiao ben, chu fa qi, ding shi ren wu, zi dai li, kan ban, jian kong) that read, reported, measured,
 *     counted, says or gave them, or "per", "from", "by" right before it, or its numbers ("the script's readings").
 *     The word alone is none ("the dashboard plan costs $40 per seat", "hosted cron costs $5 a month").
 *   - NUMBER_SOURCE_PLACE: a file path or a link right after a word that makes it the source (from, per, see, source,
 *     original, recorded in, written in; yuan wen, chu chu, lai yuan, lai zi, chu zi, ji zai, xie zai, jian).
 * "The vendor says" names none of them.
 */
const ID8 = '[0-9a-z][0-9a-z][0-9a-z][0-9a-z][0-9a-z][0-9a-z][0-9a-z][0-9a-z]'
const HEX4 = '[0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
export const NUMBER_SOURCE_ID = alt([
  `(^|[^0-9a-z])${ID8}-${HEX4}`,
  `(task|session|subtask|worker|lead|reviewer|\u4efb\u52a1|\u4f1a\u8bdd) ?${HEX4}${HEX4}`,
  '<task-ref ',
])

const READERS_EN = '(script|trigger|cron|subagent|dashboard)'
export const NUMBER_SOURCE_READER = alt([
  ...['script', 'trigger', 'cron', 'subagent', 'dashboard'].map((w) => `(^|[^a-z])${w}s?([^a-z]|$)`),
  '\u811a\u672c', '\u89e6\u53d1\u5668', '\u5b9a\u65f6\u4efb\u52a1', '\u5b50\u4ee3\u7406', '\u770b\u677f', '\u76d1\u63a7',
])

/**
 * What makes the reader the numbers' source, in its sentence: read by (it, them, from, off), reads, reported, reports,
 * measured, counted, says, said, gave, gives, according to; per, from or by right before the reader (two words between
 * at most: "from the watch script"); its numbers (figures, readings, values, count, report, output, lines, thresholds);
 * du de, du dao, du chu, bao de, bao lai, bao gao, gei de, gei chu, ce dao, ce chu, cha dao, tong ji, suan chu, lai zi,
 * chu zi, lai yuan, gen ju, yi ju, zhuan shu, de du shu. Not a word that is the end of another (ce de: yu ce de; yong
 * de: fei yong de; ding de: yi ding de).
 */
export const NUMBER_SOURCE_READER_SAYS = alt([
  ...['read (by|it|them|from|off)', 'reads', 'reported', 'reports', 'measured', 'counted', 'says', 'said', 'gave', 'gives', 'according to']
    .map((w) => `(^|[^a-z])${w}([^a-z]|$)`),
  `(^|[^a-z])(per|from|by) (the |a |an |its |this |that |our |my )?([a-z0-9-]+ )?([a-z0-9-]+ )?${READERS_EN}`,
  `${READERS_EN}(.|\u2019)s (own )?(numbers?|figures?|readings?|values?|count|report|output|lines?|thresholds?)`,
  // (A reader and, right after it, cha de, ce de or suan de: "zi dai li cha de"; the bare words end other words.)
  `${alt(['\u811a\u672c', '\u89e6\u53d1\u5668', '\u5b9a\u65f6\u4efb\u52a1', '\u5b50\u4ee3\u7406', '\u770b\u677f', '\u76d1\u63a7'])}(\u67e5|\u6d4b|\u7b97)\u7684`,
  '\u8bfb\u7684', '\u8bfb\u5230', '\u8bfb\u51fa', '\u62a5\u7684', '\u62a5\u6765', '\u62a5\u544a', '\u7ed9\u7684', '\u7ed9\u51fa',
  '\u6d4b\u5230', '\u6d4b\u51fa', '\u67e5\u5230', '\u7edf\u8ba1', '\u7b97\u51fa', '\u6765\u81ea', '\u51fa\u81ea', '\u6765\u6e90', '\u6839\u636e', '\u4f9d\u636e', '\u8f6c\u8ff0', '\u7684\u8bfb\u6570',
])

/** A file path (absolute, under the home or the folder, or a folder and a file with its ending) or a link. */
const PLACE = alt([
  '(~|[.])?/[a-z0-9_.-]+/[a-z0-9_.-]',
  '[a-z][a-z0-9_-]*/[a-z0-9_./-]*[a-z0-9_-][.][a-z][a-z0-9]*',
  'https?://[a-z0-9]',
])
/** What may stand between the word and the place: a colon, a space, a quote, a bracket, a code span's mark. */
const PLACE_OPEN = '[: `\'"(]*'
export const NUMBER_SOURCE_PLACE = alt([
  `(^|[^a-z])(from|per|see|source|original|recorded in|written in)( is| is in| file)?${PLACE_OPEN}${PLACE}`,
  `${alt(['\u539f\u6587', '\u51fa\u5904', '\u6765\u6e90', '\u6765\u81ea', '\u51fa\u81ea', '\u8bb0\u5728', '\u5199\u5728', '\u89c1'])}(\u5728|\u662f|\uff1a)?${PLACE_OPEN}${PLACE}`,
])

/**
 * The source sentence speaks for the numbers of the whole text: all (every, each) (of) (the, these, those) numbers
 * (figures, readings, values); numbers below (above, here, in this note); these (those, the following, the above)
 * numbers; suo you shu, mei ge shu, zhe xie shu, yi xia (de) shu, xia mian de shu, shang mian de shu, yi shang (de) shu,
 * quan bu shu, shu zi dou, du shu dou, shu dou shi.
 */
const NUMBERS_EN = '(numbers|figures|readings|values)'
export const NUMBER_SOURCE_ALL = alt([
  `(^|[^a-z])(all|every|each)( of)?( the| these| those)? (number|figure|reading|value)s?([^a-z]|$)`,
  `(^|[^a-z])${NUMBERS_EN} (below|above|here|in this (note|reply|message|report))`,
  `(^|[^a-z])(these|those|the following|the above) ${NUMBERS_EN}`,
  '\u6240\u6709\u6570', '\u6bcf\u4e2a\u6570', '\u8fd9\u4e9b\u6570', '\u4ee5\u4e0b\u6570', '\u4ee5\u4e0b\u7684\u6570', '\u4e0b\u9762\u7684\u6570', '\u4e0a\u9762\u7684\u6570', '\u4ee5\u4e0a\u6570', '\u4ee5\u4e0a\u7684\u6570', '\u5168\u90e8\u6570', '\u6570\u5b57\u90fd', '\u8bfb\u6570\u90fd', '\u6570\u90fd\u662f',
])

/** A source sentence that ends in a colon opens a list: it speaks for the lines after it. */
export const NUMBER_SOURCE_OPENS = '(:|\uff1a)[ \\t*_]*$'

/** What the number holds ask for instead of a read, in their own words. */
export const NUMBER_SOURCE_ASK = 'say whose word it is in one sentence: who read it (a task or session by its id; a script, a trigger or a dashboard that read or reported it) or where the original is (from a file path or a link). '
  + 'That sentence covers the numbers in it and in the list it opens; written as "all the numbers here are from ...", it covers every number of the text. '
  + 'A closing line "Source: task <id>" that names a task that reported numbers to you covers the whole text too. '
  + 'List no number one by one, and give no account of why you did not read it'

/**
 * A source line: a line of the text (or the start of a call's text field) that opens with "Source:" or "Sources:"
 * (lai yuan, chu chu; after a list mark, a heading mark or a table bar, with "(...)" or " - " after the label too)
 * and names, by its id, a task or session whose words reached this session in the last day (KNOWN_READ_HOURS): a
 * reply or a note from it (SOURCE_LINE_KINDS, its SOURCE_LINE_HEARD attributes), or its report read with one of
 * WALNUT_RELAYED_READS by its id. It speaks for what those words carried: when they gave a cause, the causes of the
 * text are a task's findings told in the session's own words, not held as told from nothing; when they gave a
 * number, its numbers; and "not checked" needs no reason. 2026-12-16, the user to a lead whose reply tagged nine
 * sentences "the author says": "you do not have to keep telling me the author's words ... you are the leader, you
 * own all of it". The holds asked for a mark next to each cause ("not known", "not checked"), so a lead that only
 * passes findings on marked each sentence.
 *
 * No source line (review 12-16): one naming a task that only handed work on or a task a status notice was about
 * (their words carried no cause and no number), an id from more than a day ago, an id that only stood in some call's
 * arguments, a path alone. A thing told as done that one read checks, a write not read back and a phone number are
 * held as before. Known limit: the text is not compared with what that task reported.
 */
export const SOURCE_LINE_LABELS = ['sources?', '\u6765\u6e90', '\u51fa\u5904'] as const
export const SOURCE_LINE = `(^|\n|\\\\n|":")[ \\t>*_#|0-9.)-]*${alt(SOURCE_LINE_LABELS)}[ \\t*_]*(\\([^)\n]*\\))?[ \\t*_]*(:|\uff1a| - )`
export const SOURCE_LINE_KINDS = ['reply', 'peer-note'] as const
export const SOURCE_LINE_HEARD = ['from-task', 'from-session'] as const
export const SOURCE_LINE_ASK = 'when it is what a task reported to you (or one whose report you read), tell it in your own words and end with one line such as "Source: task <id>, <its file path or link>; not checked by me": '
  + `that line covers the causes and numbers that task reported, with no label on each sentence (a report over ${OLD_REPORT_HOURS} h old: that task reads it again first)`
/**
 * A source line naming the thread's own replies, in a node's combined words (thread_compact). The hook no
 * longer asks for it: it reads no thread write. A node that still writes it
 * (2026-12-17: one asked for it stayed on his card) has it taken off the words he reads
 * (thread-compact-run.ts withoutThreadSourceLine). Only that form: a looser one took lines with facts off.
 */
export const THREAD_SOURCE_LINE = `${SOURCE_LINE}[ \\t*_]*this thread(.|\u2019)?s (own )?(earlier )?repl(y|ies)`
/** How many ids a session keeps as heard from or read, the newest. */
export const SOURCE_LINE_IDS_MAX = 100

/**
 * A decision put to the user: a thread card line that waits on him (state="needs"), a Walnut op that moves a task's
 * report to needs or carries one of his kinds (a letter that needs his decision; a thread op goes as sent, the hook
 * reads none), or a message that decides a teammate's question in his place. He takes what it recommends as checked.
 * 2026-12-16, the third time in nine days in one team: a card recommended that he approve a write to production on
 * a test report nobody had checked; the recording, the test page and the target's own state were each one read
 * away, and the first read showed the step would have failed as written. The rule to check before recommending
 * was in that team's guidance each time and did not hold.
 *
 * So such a text says what it rests on, in a line of its own: one that opens with "Checked:" (CHECKED_LABELS) and
 * names what was read, or one that opens with "Not checked:" (NOT_CHECKED_LABELS) with why it cannot be checked now
 * (CANT_CHECK, a failed read, NOTHING_TO_CHECK). It is held once a turn, and once a day for the same ask, when
 * - it has neither line;
 * - its "Checked:" line rests on no read: no source was read since the message that started the turn (a look at
 *   Walnut's own lists is none), and the line names no commit, link or file a read of this session showed;
 * - a "Not checked:" line gives no reason;
 * - outside a "Not checked:" line it names a thing one read checks (a commit, an approval, a switch), a link or an
 *   evidence file that this session has no read of on record for the last day.
 * A read is a call that reads a source, with what it asked for and what it showed; a write shows only what it made
 * (the file it wrote, the links in its answer); a message sent, a note written and another task's words (a reply,
 * a note, a relayed read) show nothing. Not held: an ask of a kind nothing readable shows (DECISION_FREE_KINDS), a
 * question decided in his place with his own words quoted. Its limits: what the "Checked:" line says is not
 * compared with what was read, a resend as it is passes (asked once), a mention in a shell command counts as a
 * read of it, and text typed into a web page or written into a document is not seen.
 */
export const DECISION_CARD_STATE = 'state="needs"'
/** In a Walnut op's arguments, as written: each makes the call a decision put to the user. */
export const DECISION_OP_KEYS = ['"state"[ \\t]*:[ \\t]*"needs"', '"user_kind"[ \\t]*:[ \\t]*"[a-z_]+"'] as const
/** In a Walnut op's arguments: the message decides a teammate's question in the user's place; with his own words quoted, he decided. */
export const DECISION_IN_HIS_PLACE = '"answers_ask"[ \\t]*:[ \\t]*true'
export const DECISION_HIS_WORDS = '"user_words"[ \\t]*:[ \\t]*"[^"]'
/** His kinds that rest on nothing a read shows (core/org/user-kind.ts USER_KINDS): a fact or preference only he has. */
export const DECISION_FREE_KINDS = ['user_info'] as const
export const DECISION_PUTS = 'puts a decision to the user'
export const DECISION_DECIDES = 'decides a question in the user\'s place'
/** Who reads it as checked, by what it is. */
export const DECISION_PUTS_READ = 'The user takes what it recommends as checked.'
export const DECISION_DECIDES_READ = 'The task acts on it as the user\'s own word.'
/**
 * The line that says what a decision rests on: checked, verified, read; yi he dui, yi he shi, yi cha, yi du, yi yan
 * zheng, he dui guo, cha guo. And the one that says what it does not: not checked, not verified, unchecked,
 * unverified; wei / mei / hai mei + he dui, he shi, cha, yan zheng.
 */
export const CHECKED_LABELS = ['checked', 'verified', 'read', '\u5df2\u6838\u5bf9', '\u5df2\u6838\u5b9e', '\u5df2\u67e5', '\u5df2\u8bfb', '\u5df2\u9a8c\u8bc1', '\u6838\u5bf9\u8fc7', '\u67e5\u8fc7'] as const
export const NOT_CHECKED_LABELS = ['not checked', 'not verified', 'unchecked', 'unverified', '\u672a\u6838\u5bf9', '\u6ca1\u6838\u5bf9', '\u8fd8\u6ca1\u6838\u5bf9', '\u672a\u6838\u5b9e', '\u6ca1\u6838\u5b9e', '\u672a\u67e5', '\u6ca1\u67e5', '\u8fd8\u6ca1\u67e5', '\u672a\u9a8c\u8bc1', '\u6ca1\u9a8c\u8bc1'] as const
/**
 * A line of the text (or the start of a call's text field) that opens with one of the labels, as SOURCE_LINE reads
 * one. " n" too: a line break inside the JSON of a `walnut tools call` command, as the check decodes a command.
 */
const labelLine = (labels: readonly string[]): string => `(^|\n|\\\\n| n|":[ \\t]*")[ \\t>*_#|0-9.)-]*${alt(labels)}[ \\t*_]*(\\([^)\n]*\\))?[ \\t*_]*(:|\uff1a| - )`
export const CHECKED_LINE = labelLine(CHECKED_LABELS)
export const NOT_CHECKED_LINE = labelLine(NOT_CHECKED_LABELS)
/** A "Not checked:" line's reason beside CANT_CHECK: nothing a read can show backs the ask. nothing to read / check / verify; mei you ke cha / du / he dui de, wu ke he dui. */
export const NOTHING_TO_CHECK = alt(['nothing to (read|check|verify)', 'nothing (a|one) read (can|could) (check|show)', '\u6ca1(\u6709)?(\u4ec0\u4e48)?\u53ef(\u4ee5)?(\u67e5|\u8bfb|\u6838\u5bf9|\u9a8c\u8bc1)', '\u65e0\u53ef(\u67e5|\u6838\u5bf9|\u9a8c\u8bc1)'])
/** What the hold asks for, around the site's own "write it again" words. */
export const DECISION_ASK = 'Read what it rests on now (the page, recording or report it names, the resource in the environment it would change, the rule that covers it, the change\'s own test run) and '
export const DECISION_ASK_END = '. Give it one line that opens with "Checked:" and names what you read (the link, the file, the command), and one that opens with "Not checked:" for what you could not read, with why it cannot be checked now. '
  + 'If nothing a read can check backs it (his own preference), say so in the "Not checked:" line'
/** How much of an ask's own words names it for a day (bytes, spaces left out), and how many asks are kept. */
export const DECISION_ASK_KEY_BYTES = 48
export const DECISION_ASKS_KEPT = 30
/**
 * The places a text names: a link (http or https, kept without its scheme, query and closing slash) and an evidence
 * file by its name (a recording, a picture, a page, a report). A read of the session's own that asked for one or showed one
 * read it; a decision that names one this session has no read of is held.
 */
export const EVIDENCE_FILE_TYPES = ['mp4', 'mov', 'webm', 'gif', 'png', 'jpg', 'jpeg', 'html', 'htm', 'pdf', 'md', 'txt', 'log', 'csv', 'json'] as const
export const EVIDENCE_FILE = `[0-9a-z_@%+-][0-9a-z_.@%+-]*[.](${EVIDENCE_FILE_TYPES.join('|')})`
/**
 * Links and files kept of one call (each kind) and named by one ask; the bytes of them a session keeps past a
 * turn's end (the newest of what its reads asked for, and as much of what they showed), and past which a day keeps
 * only what its calls asked for, not what they showed (a crawl shows thousands).
 */
export const PLACES_A_CALL_MAX = 40
export const PLACES_AN_ASK_MAX = 8
export const PLACES_KEPT_BYTES = 24000
export const PLACES_A_TURN_BYTES = 60000

/** How many characters of number keys a turn's notices carry (the readback check's state line). */
export const NOTICE_NUMBER_KEYS_MAX = 6000
/** How many different numbers told as a price, a share or a ratio one notice carries (the characters above bind first; it is read for 2000 of them at most), and how many bare runs of digits beside them. */
export const NOTICE_CLAIM_NUMBERS_MAX = 1000
export const NOTICE_CLAIM_READS_MAX = 2000
export const NOTICE_BARE_NUMBERS_MAX = 60

/** What makes a number money, for telling "$40" from "40%" (the readback check's number keys). */
export const CURRENCY_WORD = alt(['\\$', '\u00a5', '\u20ac', '\u00a3', 'dollar', 'usd', 'buck', 'cent', ...ZH_MONEY, '\u5200'])

/** A phone number: 3-3-4 digits (US style) or an 11-digit mobile number. */
export const PHONE_NUMBER = alt([
  '(^|[^0-9])[(]?[0-9][0-9][0-9][)]?[ .-][0-9][0-9][0-9][ .-][0-9][0-9][0-9][0-9]([^0-9]|$)',
  '(^|[^0-9])1[3-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]([^0-9]|$)',
])

/** Ids and links a write names: a later call that names one of them reads that write back. */
export const WRITE_TOKEN = '[a-z][a-z0-9]*-[0-9][0-9][0-9][0-9]*|https?://[^ "<>)]+'

/** Arguments that are not the session's words to a reader: the user's own words it quotes, a reason for Walnut. */
export const HIS_WORDS_KEYS = ['user_words', 'user_kind_words', 'user_request', 'personText', 'reason', 'same_ask_reason'] as const

/** Minutes a write that was never read back is still held against a claim: a claim long after is about something else. */
export const OPEN_WRITE_MINUTES = 60

/**
 * Minutes a source read lets a cause, a number or a phone number be told, when the session has no
 * record of the person's last message (a process started before the check knew it). With one, the
 * read must come after it: an unrelated read minutes before his question is no source for its answer
 * (2026-12-04: a config read four minutes earlier let through a cause a subagent had reported).
 */
export const SOURCE_READ_MINUTES = 30
