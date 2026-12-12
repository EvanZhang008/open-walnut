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

/** A word starts here: never inside another word, path or flag. */
export const W = '(^|[^A-Za-z0-9_./-])'
/** A word ends here. */
export const E = '([^A-Za-z0-9_-]|$)'
/** git's options before its subcommand (`git -C dir push`). */
export const GIT = `${W}git( +-[Cc] +[^ ;&|]+| +--[a-z-]+(=[^ ;&|]+)?)*`
/** aws's options before its service (`aws --profile p --region r ec2 ...`). */
export const AWS = `${W}aws( +--[a-z-]+( +[^ ;&|-][^ ;&|]*)?)*`
/** A program, optionally run with a script (`python3 tool.py`), then its subcommand. */
export const PROG = '(^|[;&|(] *|&& *)[A-Za-z0-9_./~$"-]+( +[^ ;&|]+[.](py|js|mjs|cjs|ts|sh|rb|pl))?'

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
      `${PROG} +(upload|publish|deploy|submit|push|post|send|delete|react|reply|comment|merge|approve|land)${E}`,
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
  'root cause', 'the cause', 'caused by', 'is because', 'was because', 'happened because', '(^|[^a-z])due to ', 'the reason (is|was|it|this|that|why|for)', 'that is why', 'this is why', '(that|it)(.|\u2019)s why', 'which is why',
  'the (issue|problem) (is|was) that', 'the bug (is|was) in ', '(^|[^a-z])caused (the|a|an|it|this|that) ', '(is|was) causing ', 'triggered by ', '(is|was|are|were) to blame',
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
  '\u95ee\u9898\u51fa\u5728', '\u539f\u56e0\u5c31\u5728', '\u539f\u56e0\u5728', '\u7f6a\u9b41\u7978\u9996',
  // jiu shi wei shen me ("that is why"), wen ti zai yu, yuan yin jiu shi, dao zhi le (not dao zhi alone: "or it will cause ..." warns, it gives no cause)
  '\u5c31\u662f\u4e3a\u4ec0\u4e48', '\u95ee\u9898\u5728\u4e8e', '\u539f\u56e0\u5c31\u662f', '\u5bfc\u81f4\u4e86',
  // gen yuan zai yu, zheng jie, gui gen jie di, zhi suo yi, yin fa de, de guo ("is to blame")
  '\u6839\u6e90\u5728\u4e8e', '\u75c7\u7ed3', '\u5f52\u6839\u7ed3\u5e95', '\u4e4b\u6240\u4ee5', '\u5f15\u53d1\u7684', '\u7684\u9505',
]
/**
 * A bare "because", "since it" is no cause word: in a replay of ten sessions it held a turn in ten for an explanation of
 * the session's own steps ("I did not merge because the tests still run"). It gives a cause when its sentence names a
 * failure of a thing (CAUSE_FAILURE): "it cannot connect because the server on it did not start", the 2026-12-11
 * sentence without its "is". yin wei, you yu, dao zhi (not after hui, jiang, ke neng, yi mian, bi mian, fang zhi, rong
 * yi: "or it will cause ..." warns).
 */
export const CAUSE_BARE_WORDS: readonly string[] = ['(^|[^a-z])because ', '\u56e0\u4e3a', '\u7531\u4e8e', '\u5bfc\u81f4']
/** A bare cause word, whole: what CAUSE_CLAIM matched was one of CAUSE_BARE_WORDS and nothing more. */
export const CAUSE_BARE = `^${alt(CAUSE_BARE_WORDS)}$`
/** Words before a bare dao zhi that make it a warning or a hope, no cause of what happened. */
export const CAUSE_BARE_NOT = `${alt(['\u4f1a', '\u5c06', '\u53ef\u80fd', '\u4ee5\u514d', '\u907f\u514d', '\u9632\u6b62', '\u5bb9\u6613', '\u4e0d'])}$`
/**
 * A thing failed: cannot connect, failed, crashed, down, hangs, timed out, stuck, slow, red, error; lian bu shang, shi
 * bai, gua le, bao cuo, chao shi, ka zhu, ka dun, hen man, bian man, duan kai, duan le, beng kui, qi bu lai, da bu kai.
 */
export const CAUSE_FAILURE = alt([
  '(^|[^a-z])(fail(ed|s|ing|ure)?|broke|broken|crash(ed|es|ing)?|down|hangs?|hung|timed out|timeouts?|stuck|slow|red|errors?|outage|disconnect(ed|s)?)([^a-z]|$)',
  '(cannot|can(.|\u2019)t|could not|does not|did not|doesn(.|\u2019)t|didn(.|\u2019)t|not) (connect|start|load|open|answer|respond|reach)',
  '\u8fde\u4e0d\u4e0a', '\u5931\u8d25', '\u6302\u4e86', '\u62a5\u9519', '\u8d85\u65f6', '\u5361\u4f4f', '\u5361\u987f', '\u5f88\u6162', '\u53d8\u6162', '\u65ad\u5f00', '\u65ad\u4e86', '\u5d29\u6e83', '\u8d77\u4e0d\u6765', '\u6253\u4e0d\u5f00',
])
/** Words that give a cause. */
export const CAUSE_CLAIM = alt([...CAUSE_WORDS, ...CAUSE_BARE_WORDS])

/**
 * A cause the text does not give as its own, judged in the cause's own sentence by where the words stand (awk
 * functions `sentence` and `causeof`). 2026-12-11: a lead's "restore it and find the root cause" to a task was refused
 * as a cause it gave, and the same turn's "it cannot connect because the server there did not start" was asked about
 * once, answered with a thread line and left on the person's screen as the answer. Not its own:
 * - a question about the cause: the sentence ends in a question mark with no comma or dash after the cause word
 *   (CAUSE_QUESTION_BREAK: "it is because of the cache, shall I clear it?" tells one); a question word before the
 *   cause word (CAUSE_QUESTION_WORD: whether, what caused; shi bu shi, shi fou) or right after it (CAUSE_OPEN_AFTER:
 *   "the problem lies where"); a condition before it (CAUSE_IF);
 * - a cause taken back after it is named (CAUSE_TAKEN_BACK after the cause word: "I was wrong earlier: the root cause is
 *   actually the token" tells one);
 * - a cause named as a thing (CAUSE_NOUN_END: "the root cause", never "is because") with none asserted after it
 *   (CAUSE_ASSERTED: "the cause is the cache", "root cause: the cache"), when the words before it ask for it
 *   (CAUSE_ASKED: "find the root cause", "send me the root cause") or the words within CAUSE_NEAR_BYTES of it say it
 *   is not known or still looked for (CAUSE_NOT_KNOWN). Only there: in a replay of the user's own chats, "it is
 *   listed there because the thread holds replies you have not confirmed" would have passed on "not confirmed", and
 *   review found "the root cause is that the code never checks whether the token expired" passing on "whether".
 * A hedge or a label is none of these ("probably because", "most likely", "it is because X (not verified)": the
 * user's rule is never a guess). Once a cause was sent back, a sentence that reports the earlier words (CAUSE_SAID:
 * "earlier I said it is because ...") gives none either.
 */
const ZH_NOT_YET = `${alt(['\u6ca1\u6709', '\u6ca1', '\u8fd8\u6ca1\u6709', '\u8fd8\u6ca1', '\u672a', '\u5c1a\u672a'])}${alt(['\u518d', '\u53bb', '\u91cd\u65b0', '\u4eb2\u81ea', '\u81ea\u5df1', '\u9010\u6761', '\u5b9e\u9645'])}?`
/**
 * The cause is not known, not checked or still looked for: bu zhi dao, bu qing chu, bu que ding, bu ming, wei zhi, dai
 * ding; mei/hai mei/wei/shang wei (you) (zai, qu, chong xin, qin zi, zi ji, zhu tiao, shi ji) + cha, du, kan, he shi,
 * he dui, yan zheng, que ren, zhao dao, liang, ding wei; dai cha, dai que ren, dai he shi; pai cha zhong, hai zai (pai)
 * cha, diao cha zhong, fen xi (a cause analysis is a thing, no cause); mei (you) zheng ju/yi ju.
 */
export const CAUSE_NOT_KNOWN = alt([
  'not (yet )?(known|know|clear|sure|checked|verified|confirmed|found|established)', 'unknown', 'unclear', 'unverified', 'unchecked', 'unconfirmed',
  'do(es)? not (yet )?know', 'don(.|\u2019)t (yet )?know', 'did not (check|verify|find|measure|read)', 'didn(.|\u2019)t (check|verify|find|measure|read)',
  'ha(ve|s) not (checked|verified|found|measured|read)', 'ha(ve|s)n(.|\u2019)t (checked|verified|found|measured|read)', 'no evidence', 'still investigating',
  'being (investigated|looked into)', 'under investigation', 'needs? (investigation|more|further|a look)', 'analysis', '(^|[^a-z])no $',
  'ha(ve|s) not (yet )?looked', 'ha(ve|s)n(.|\u2019)t (yet )?looked', '(^|[^a-z])see (the|below|its|my|our)', '(^|[^a-z])tbd([^a-z]|$)',
  '\u4e0d\u77e5\u9053', '\u4e0d\u6e05\u695a', '\u4e0d\u786e\u5b9a', '\u4e0d\u660e', '\u672a\u77e5', '\u5f85\u5b9a',
  `${ZH_NOT_YET}${alt(['\u67e5', '\u8bfb', '\u770b', '\u6838\u5b9e', '\u6838\u5bf9', '\u9a8c\u8bc1', '\u786e\u8ba4', '\u627e\u5230', '\u91cf', '\u5b9a\u4f4d'])}`,
  `\u5f85${alt(['\u67e5', '\u786e\u8ba4', '\u6838\u5b9e'])}`, '\u6392\u67e5\u4e2d', '\u8c03\u67e5\u4e2d', `\u8fd8\u5728${alt(['\u6392\u67e5', '\u8c03\u67e5', '\u67e5'])}`, '\u5206\u6790', `\u89c1${alt(['\u62a5\u544a', '\u6587\u6863', '\u8bbe\u8ba1', '\u9644\u4ef6', '\u4e0b'])}`,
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
 * Words that say an earlier cause was no finding, counted only in a reply written after a cause was sent back and
 * that gives none of its own: a guess, an inference, an assumption, "I will answer once that is done"; tui ce, cai
 * ce, cai de, tui duan, tui chu lai, bu shi cha chu lai, bu shi jie lun, cai zhi dao.
 */
export const CAUSE_NO_FINDING = alt([
  'guess', 'speculat', 'assum', 'inferr?ed', 'inference', 'not a (fact|finding|conclusion)', 'once (that|it) is done', 'once (that|it)(.|\u2019)s done',
  '\u63a8\u6d4b', '\u731c\u6d4b', '\u731c\u7684', '\u63a8\u65ad', '\u63a8\u51fa\u6765', '\u4e0d\u662f\u67e5\u51fa\u6765', '\u4e0d\u662f\u7ed3\u8bba', '\u624d\u77e5\u9053',
])
/**
 * Words that report the session's own earlier words, in a reply written after a cause was sent back ("earlier I said
 * it is because ...: I did not check that"): wo (gang cai, gang gang, qian mian, zhi qian, shang mian, xian qian)
 * shuo/xie/jiang, shang yi tiao, qian mian/gang cai na ju.
 */
export const CAUSE_SAID = alt([
  '(^|[^a-z])i (just |earlier |previously |also )?(said|wrote|told you|claimed)', 'earlier (reply|message|answer)', 'my (earlier|last|previous) (reply|message|answer)',
  `\u6211${alt(['\u521a\u624d', '\u521a\u521a', '\u524d\u9762', '\u4e4b\u524d', '\u4e0a\u9762', '\u5148\u524d'])}?${alt(['\u8bf4', '\u5199', '\u8bb2'])}`, '\u4e0a\u4e00\u6761', `${alt(['\u524d\u9762', '\u521a\u624d', '\u4e0a\u9762'])}\u90a3\u53e5`,
])
/**
 * Words before an unasserted cause word that ask for it: find, investigate, look into, report, send, tell; cha, zhao,
 * ding wei, fen xi, nong qing, gao qing, hui bao, bao gao, gao su, fa gei, gei chu, xie qing, ba (the object marker).
 */
export const CAUSE_ASKED = alt([
  '(^|[^a-z])(find|investigate|research|determine|identify|figure out|track down|dig into|look into|look for|report|send|tell|give|get|ask|asked|check|learn|see)([^a-z]|$)',
  '(investigating|researching|looking (into|for)|digging into|tracking down|figuring out)',
  '\u67e5', '\u627e', '\u5b9a\u4f4d', '\u5206\u6790', '\u5f04\u6e05', '\u641e\u6e05', '\u6c47\u62a5', '\u56de\u62a5', '\u62a5\u544a', '\u544a\u8bc9', '\u53d1\u7ed9', '\u7ed9\u51fa', '\u5199\u6e05', '\u8bf4\u660e', '\u628a',
])
/** Words before the cause word (the cause word counted) that make the sentence a question about it: whether, what caused; shi bu shi, shi fou, shen me (yuan yin, gen yin, dao zhi, zao cheng, yin qi). */
export const CAUSE_QUESTION_WORD = alt([
  'whether', 'what (caused|is the|was the)', 'what (it|this|that) (is|was) caused by',
  '\u662f\u4e0d\u662f', '\u662f\u5426', `\u4ec0\u4e48${alt(['\u539f\u56e0', '\u6839\u56e0', '\u5bfc\u81f4', '\u9020\u6210', '\u5f15\u8d77'])}`, '\u539f\u56e0\u662f\u4ec0\u4e48',
])
/** Words before a cause word that make it a condition, not a claim: if; ru guo, jia ru, yao shi, ruo shi. */
export const CAUSE_IF = alt(['(^|[^a-z])if ', '\u5982\u679c', '\u5047\u5982', '\u8981\u662f', '\u82e5\u662f'])
/** Words right after a cause word that leave it open: where, what; na, shen me; (the cause is) being looked at, waited for, someone's to find, or to be written down: pai cha, diao cha, cha (zhong, qing, ming; never cha xun, a query), fen xi, que ren, he shi, deng, you, xie jin, xie ru, xie dao, ji ru. */
export const CAUSE_OPEN_AFTER = alt(['^ (what|where)', `^${alt(['\u54ea', '\u4ec0\u4e48', '\u6392\u67e5', '\u8c03\u67e5', '\u67e5(\u4e2d|\u6e05|\u660e|$)', '\u5206\u6790', '\u786e\u8ba4', '\u6838\u5b9e', '\u7b49', '\u7531', '\u5199\u8fdb', '\u5199\u5165', '\u5199\u5230', '\u8bb0\u5165'])}`])
/** A cause word that names the cause as a thing and asserts nothing yet: it ends on cause, reason, explanation, culprit; yuan yin, gen yin, zui kui huo shou. */
export const CAUSE_NOUN_END = alt(['(^|[^a-z])(cause|reason|explanation|culprit)$', `${alt(['\u539f\u56e0', '\u6839\u56e0', '\u7f6a\u9b41\u7978\u9996'])}$`])
/** The words right after such a cause word assert one (is, was, lies, a colon; (jiu) shi, zai) ... */
export const CAUSE_ASSERTED = alt(['^ (is|was|lies|lay) ', '^ ?(:|\uff1a)', '^(\u5c31)?(\u662f|\u5728)'])
/** ... unless they go on to say it is not one: is not, is to be, is being, is (still) unknown and nothing after ("is unknown host keys" asserts), a colon and TBD; shi shen me, shi bu shi, shi fou, zai (pai) cha. */
export const CAUSE_NOT_ASSERTED = alt(['^ (is|was) (not|to be |being )', '^ (is|was) (still |yet |also )?un(known|clear|verified|checked|confirmed)( yet| so far| for now)?([^a-z ]|$)', '^ ?(:|\uff1a) ?(tbd|unknown|\u5f85\u5b9a|\u672a\u77e5|\u5f85\u67e5)', `^\u662f${alt(['\u4ec0\u4e48', '\u4e0d\u662f', '\u5426'])}`, `^\u5728${alt(['\u6392\u67e5', '\u8c03\u67e5', '\u67e5(\u4e2d|\u6e05|\u660e|$)', '\u5206\u6790', '\u786e\u8ba4', '\u6838\u5b9e'])}`])
/** Bytes before and after a cause word in which "not known" is about that cause (about 13 Chinese characters). */
export const CAUSE_NEAR_BYTES = 40
/** A word for a cause as a thing, in a reply written after a cause was sent back: "not known" within CAUSE_NEAR_BYTES of it says the cause is not known. */
export const CAUSE_NOUN = alt(['(^|[^a-z])(cause|reason|why)([^a-z]|$)', '\u539f\u56e0', '\u6839\u56e0', '\u8d77\u56e0', '\u4e3a\u4ec0\u4e48', '\u4e3a\u4f55'])
/** A comma or a dash between a cause word and the sentence's question mark: the question is about something else. */
export const CAUSE_QUESTION_BREAK = alt(['\uff0c', ',', '\u2014', ' - '])
/**
 * Where the sentence of a cause ends: SENTENCE_END (closing marks after it too: `?**`), a semicolon, a line's end, the
 * end of a JSON field (an op's title is no part of its text's sentence). A question mark makes it a question.
 */
export const CAUSE_SENTENCE_END = alt(['\u3002', '\uff01', '\uff1f', '\uff1b', '[.!?;][]*_)"}]*( |$)', '\\n', '\\\\n', '"[,:] *"'])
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
