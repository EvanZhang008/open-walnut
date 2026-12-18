/**
 * A session tells the user it cannot read or sign in to something, when it means another task reads it by the work
 * split: the readback check (src/providers/readback-guard-hook.ts, cantread()) holds it once a turn when the turn tried
 * no read outside the machine (OUTSIDE_READ_COMMAND), unless the same stretch of text names a failed read of the session's own (a status
 * code, an error, a site down) or the split itself.
 *
 * 2026-12-14: a lead passed on what the task that owns a supplier's site had read there and wrote "I cannot read the
 * site myself" (in Chinese). The user took it as a broken sign-in and asked why it would not sign in and what he had
 * to do; the task reads the site through the company single sign-on every time. The rule: say who reads it and how,
 * and never call another task's read "I cannot read it" or "I cannot sign in".
 *
 * Every pattern is a POSIX extended regular expression the hook's awk runs on the text lowercased, as
 * src/lib/readback-kinds.ts says (no `{n}` intervals, no single quote; Chinese as \u escapes).
 */
import { STATUS_CODE_SAID, SENTENCE_END } from './readback-kinds.js'

const alt = (xs: readonly string[]): string => `(${xs.join('|')})`

/**
 * Saying it cannot read or sign in, in the first person. English: I or we cannot (can not, could not, am unable to,
 * have no way to, am not able to) read, open, access, reach, load, fetch, log in, sign in, get into; I or we do not have
 * access. Chinese, after wo (men) and up to a word of place and adverbs (zhe bian, zi ji, ye, hai, zan shi, gen ben ...):
 * du bu dao, du bu liao, deng bu shang, deng bu jin, deng bu liao, deng lu bu liao, deng lu bu shang (and the common
 * typo deng lu with lu "land"), fang wen bu liao, wu fa / mei fa du, fang wen, deng lu, deng ru. Never "da bu kai" or
 * "jin bu qu" alone: a menu that does not open is a bug report, no read.
 */
export const CANT_READ_SIGN_IN_EN = ['log in', 'log into', 'login', 'sign in', 'sign into', 'get into'] as const
/** Verbs that tell a read only with a place one reads after them ("reach a decision", "open a PR" are none). */
export const CANT_READ_VERBS_EN = ['read', 'open', 'access', 'reach', 'load', 'fetch', 'see'] as const
/** The place: a site, a portal, an account and the like, or a domain, with up to two words before it ("the supplier portal"). */
export const CANT_READ_PLACES_EN = ['site', 'website', 'webpage', 'web page', 'page', 'portal', 'url', 'link', 'account', 'dashboard', 'console', 'inbox', 'mailbox'] as const
const PLACE_EN = `(the |that |this |their |his |her |your |its |my |our )?([a-z0-9-]+ )?([a-z0-9-]+ )?${alt(CANT_READ_PLACES_EN)}s?([^a-z]|$)`
/** A domain by its ending: a file name (config.yaml) is none. */
export const CANT_READ_DOMAIN_ENDS = ['com', 'org', 'net', 'io', 'dev', 'app', 'gov', 'edu', 'co', 'ai', 'us', 'uk', 'cn', 'example'] as const
const DOMAIN = `[a-z0-9-]+([.][a-z0-9-]+)*[.]${alt(CANT_READ_DOMAIN_ENDS)}([^a-z0-9.-]|[.]([^a-z]|$)|$)`
export const CANT_READ_CANNOT_EN = ['cannot', 'can not', 'can(.|\u2019)t', 'could not', 'couldn(.|\u2019)t', 'am unable to', 'are unable to', 'was unable to', 'were unable to', 'have no way to', 'am not able to', 'are not able to'] as const
export const CANT_READ_VERBS_ZH = ['\u8bfb\u4e0d\u5230', '\u8bfb\u4e0d\u4e86', '\u767b\u4e0d\u4e0a', '\u767b\u4e0d\u8fdb', '\u767b\u4e0d\u4e86', '\u767b\u5f55\u4e0d\u4e86', '\u767b\u5f55\u4e0d\u4e0a', '\u767b\u9646\u4e0d\u4e0a', '\u767b\u9646\u4e0d\u4e86', '\u8bbf\u95ee\u4e0d\u4e86', '(\u65e0\u6cd5|\u6ca1\u6cd5)(\u76f4\u63a5|\u518d|\u53bb)?(\u8bfb|\u8bbf\u95ee|\u767b\u5f55|\u767b\u9646|\u767b\u5165|\u6253\u5f00)'] as const
/** Verbs that tell a read only with a place after them (kan bu dao, kan bu liao, da bu kai + na ge / zhe ge + wang zhan, wang ye, ye mian, guan wang, men hu, zhang hu, zhang hao). */
export const CANT_READ_SEE_ZH = ['\u770b\u4e0d\u5230', '\u770b\u4e0d\u4e86', '\u6253\u4e0d\u5f00'] as const
const PLACE_ZH = alt(['\u7f51\u7ad9', '\u7f51\u9875', '\u9875\u9762', '\u5b98\u7f51', '\u95e8\u6237', '\u8d26\u6237', '\u8d26\u53f7'])
const ZH_SELF = ['\u8fd9\u8fb9', '\u8fd9\u91cc', '\u8fd9\u513f', '\u81ea\u5df1', '\u672c\u4eba', '\u8fd9\u4e2a ?[a-z0-9]* ?\u4f1a\u8bdd', '\u7684\u4f1a\u8bdd']
const ZH_ADVERBS = ['\u4e5f', '\u8fd8', '\u90fd', '\u5c31', '\u6682\u65f6', '\u76ee\u524d', '\u73b0\u5728', '\u4e00\u76f4', '\u6839\u672c', '\u662f', '\u5b8c\u5168', '\u4ecd\u7136', '\u4f9d\u7136']
const CANNOT_EN = `((i|we) ${alt(CANT_READ_CANNOT_EN)}|(i(.|\u2019)m|we(.|\u2019)re) ${alt(['not able to', 'unable to'])})`
const VERB_EN = `(${alt(CANT_READ_SIGN_IN_EN)}([^a-z]|$)|${alt(CANT_READ_VERBS_EN)} (${PLACE_EN}|${DOMAIN}))`
export const CANT_READ = alt([
  `(^|[^a-z])${CANNOT_EN} ${VERB_EN}`,
  `(^|[^a-z])(i|we) ${alt(['do not', 'don(.|\u2019)t', 'did not', 'didn(.|\u2019)t'])} have access`,
  `\u6211(\u4eec)?${alt(ZH_SELF)}?${alt(ZH_ADVERBS)}*${alt(ZH_SELF)}?(${alt(CANT_READ_VERBS_ZH)}|${alt(CANT_READ_SEE_ZH)}(\u90a3\u4e2a|\u8fd9\u4e2a|\u8be5)?[ a-z0-9.-]*${PLACE_ZH})`,
])

/**
 * Taken out before CANT_READ is read: a "cannot" said not to be so, or only if ("it is not that I cannot sign in", "if I
 * cannot open it, ..."; bu shi, bing fei, bing bu shi, dao bu shi, ru guo, yao shi, jia ru, wan yi, shi fou, shi bu shi
 * before wo): the first person is cut, so the words no longer read as the session's own.
 */
export const CANT_READ_NOT_EN = ['not that', 'is not that', 'isn(.|\u2019)t that', 'if', 'unless', 'whether', 'in case', 'when', 'once'] as const
export const CANT_READ_NOT_ZH = ['\u4e0d\u662f', '\u5e76\u975e', '\u5e76\u4e0d\u662f', '\u5012\u4e0d\u662f', '\u5982\u679c', '\u8981\u662f', '\u5047\u5982', '\u4e07\u4e00', '\u662f\u5426', '\u662f\u4e0d\u662f'] as const
export const CANT_READ_NOT = alt([
  `(^|[^a-z]|\\\\n)${alt(CANT_READ_NOT_EN)} (i|we) `,
  `${alt(CANT_READ_NOT_ZH)}\u6211`,
])

/**
 * A failed read of the session's own, named, in the sentence of the claim, the one before or the one after: the
 * claim is honest then (the user's rule keeps a real failure: an error, a 401, a site down). A status code named as one
 * (readback-kinds.ts STATUS_CODE_SAID); error, failed, expired, timed out, refused, denied, forbidden, unauthorized,
 * rate limited, a captcha or bot check, down, offline, unreachable, not responding, blocked, locked, invalid, crashed, a second factor only the
 * user holds (2fa, mfa, a one-time code, a passkey, touch id, a qr code); bao cuo, cuo wu, chu cuo, shi bai, guo qi, shi
 * xiao, chao shi, ju jue, bei ju, xian liu, yan zheng ma, dang ji, gua le, li xian, bu zai xian, bei lan, bei dang, er ci
 * yan zheng, shuang chong yan zheng, sao ma, tong xing mi yao, wu xiao, yi chang, beng le, ka zhu, mei (you) xiang ying, wu xiang ying, bu xiang ying. Not "needs a sign-in"
 * or "no permission": those are the claim itself, what made the user think the sign-in was broken.
 */
export const CANT_READ_FAILED_EN = [
  'errors?', 'fail(s|ed|ing|ure)', 'expired', 'expires', 'timed out', 'time ?out', 'refus(e|es|ed|ing)', 'reject(s|ed)?', 'denied', 'forbidden',
  'unauthori[sz]ed', 'rate.?limit(s|ed|ing)?', 'too many requests', 'captcha', 'bot (check|wall|detection)', '(is|was|went|goes) down', 'outage', 'offline',
  'unreachable', 'not responding', 'no response', 'blocked', 'locked', 'invalid', 'crash(es|ed)?', '2fa', 'two.factor', 'mfa', 'one.time code', 'passkey', 'touch id', 'qr code',
] as const
export const CANT_READ_FAILED_ZH = ['\u62a5\u9519', '\u9519\u8bef', '\u51fa\u9519', '\u5931\u8d25', '\u8fc7\u671f', '\u5931\u6548', '\u8d85\u65f6', '\u62d2\u7edd', '\u88ab\u62d2', '\u9650\u6d41', '\u9a8c\u8bc1\u7801', '\u5b95\u673a', '\u6302\u4e86', '\u79bb\u7ebf', '\u4e0d\u5728\u7ebf', '\u88ab\u62e6', '\u88ab\u6321', '\u4e8c\u6b21\u9a8c\u8bc1', '\u53cc\u91cd\u9a8c\u8bc1', '\u626b\u7801', '\u901a\u884c\u5bc6\u94a5', '\u65e0\u6548', '\u5f02\u5e38', '\u5d29\u4e86', '\u5361\u4f4f', '\u6ca1(\u6709)?\u54cd\u5e94', '\u65e0\u54cd\u5e94', '\u4e0d\u54cd\u5e94'] as const

/**
 * The work split said in words, which is what the rule asks for ("by the work split this session does not open sites
 * itself; the task reads them"): work split, division of work, delegated, handed it to; fen gong, jiao gei, zhuan gei,
 * wei tuo.
 */
export const CANT_READ_SPLIT_EN = ['work split', 'division of work', 'delegat(e|es|ed|ing)', 'hand(ed|s)? (it|this|them|the read|the reads) to'] as const
export const CANT_READ_SPLIT_ZH = ['\u5206\u5de5', '\u4ea4\u7ed9', '\u8f6c\u7ed9', '\u59d4\u6258'] as const

export const CANT_READ_FAILED = alt([
  ...STATUS_CODE_SAID,
  `(^|[^a-z])${alt([...CANT_READ_FAILED_EN, ...CANT_READ_SPLIT_EN])}([^a-z]|$)`,
  alt([...CANT_READ_FAILED_ZH, ...CANT_READ_SPLIT_ZH]),
])

/** The hold, after who ("Your reply") and the words held, before what to do next. */
export const CANT_READ_ASK = 'If another task or session reads it by the work split, say which one reads it and how (the task that owns the site reads it through the single sign-on), not that you cannot: the person takes "cannot read" or "cannot sign in" as a broken sign-in and asks what he has to do. If your own read failed, say what you tried and how it failed, in that sentence or the next (I opened the site: it answered 401).'

/** Where the claim's sentence and its neighbours end: SENTENCE_END, and a line break (a list item is a sentence of its own). */
export const CANT_READ_SENTENCE_END = alt([SENTENCE_END, '\n'])

/**
 * A read this turn that tried a place outside the machine opens the claim to its own words: a web fetch or search, any
 * MCP server's tool, Walnut's host_exec, host_http or browser, or a command that reaches out (curl, wget, ssh, a URL).
 * One that failed counts too (PostToolUseFailure, failedcall() of the hook: a command that exits non-zero gets only that
 * event). A file read, a git log or a task's report is no try (2026-12-14: the lead had read only the task's report).
 */
export const OUTSIDE_READ_TOOLS = ['WebFetch', 'WebSearch'] as const
export const OUTSIDE_READ_COMMAND = '(^|[^A-Za-z0-9_-])(curl|wget|ssh|scp|rsync|ping|nc|dig|nslookup|gh|aws|kubectl|playwright|walnut +browser)([^A-Za-z0-9_-]|$)|https?://'
