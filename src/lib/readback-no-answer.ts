/**
 * The person asked a question and the reply does not answer it: three checks of the readback hook
 * (src/providers/readback-guard-hook.ts; their awk is src/providers/readback-no-answer-awk.ts).
 *
 * 2026-12-20: the pain "an explanation does not lead with the checked conclusion, so the same question takes several
 * rounds" had come up 34 times in a lead's reflections, through a rule and an audit that did not hold. The shapes still
 * seen after the cause hold shipped: he asks why, or which part, and the reply's first paragraph says only "I did not
 * check" or only hands the question on; a paragraph gives a cause and ends "I did not check this myself".
 *
 * 1. NO ANSWER (Stop, a turn the person started with a question, once a turn): the first paragraph of the reply, clause
 *    by clause, holds nothing but "not checked / not known" (NOT_ANSWERED, with only OWN_MARK_WORDS before it in the
 *    clause: what follows is what was not checked), a hand-off (HANDED_ON) and filler (FILLER). Not in a turn whose
 *    reply the cause hold or check 2 sent back: each already asked for a read, or for "not known yet, and who looks".
 *    "Not checked" is the answer when he asked whether it was checked (ASKS_ABOUT_CHECK), a hand-off when he asked for
 *    one, for who has it, or for work (ASKS_HAND_OFF, ASKS_FOR_WORK). A clause that says anything else (a fact, a yes or no, why it cannot
 *    be read now) lets the reply go: the check reads shape, never whether the answer is right.
 * 2. A CAUSE NOT CHECKED (Stop and each report op, once a turn at each): a "did not check" of the session's own that
 *    stands bare (nothing in its clause but "I", "this", "myself": OWN_MARK_WORDS), so it speaks for what the paragraph
 *    said before it, after a cause the paragraph gives as its own, or in the clause of such a cause ("it is caused by
 *    the cache but I did not check"), with no reason it cannot be checked now. One with an
 *    object of its own ("I did not check whether the phone is affected", "the phone I did not check") is honest.
 * 3. ASKED AGAIN (UserPromptSubmit): his message is a question whose words are those of a question he asked in the
 *    last day, which a reply followed. The hook adds one line to that prompt (ASKED_AGAIN_NOTE): answer it first. Why
 *    he asks again is not said: the hook cannot know. By its words only: a question asked again in other words is not seen.
 *
 * Every pattern is a POSIX extended regular expression the hook's awk runs on the text lowercased, as
 * src/lib/readback-kinds.ts says (no `{n}` intervals, no single quote, Chinese as alternations of \u escapes).
 */
import { NOT_CHECKED } from './readback-kinds.js'

const alt = (xs: readonly string[]): string => `(${xs.join('|')})`
const word = (xs: readonly string[]): string => `(^|[^a-z])${alt(xs)}([^a-z]|$)`
const QM = '(\\?|\uff1f)'

/**
 * His message asks why, how, which part, whether, or whether it is fixed. English: why, how come, how does (do, did, is,
 * are, was, were, can, could), what caused (happened, went wrong, is the cause, is wrong), which part (one, line, step,
 * file, section, commit, task, piece), where is (are, does, did, do), is it (are they, was this, does it, did you, has
 * it, have you, do we ...), fixed yet (done, live, working, shipped, resolved; yet, now), who is (are, was, owns, has,
 * did, does). No "can you" or "could you":
 * those ask for work. Chinese: wei shen me, wei sha, wei he, zen me hui shi, za hui shi, shen me yuan yin, sha yuan
 * yin, zen me hui (hai, you, mei, bu, zhe me, na me), shi zen me, zen me (zuo, nong, shi xian, gong zuo, yun zuo, suan,
 * pan duan, chu li, chu fa, jue ding, lai) de, ru he, shi na, na yi (duan, ge, bu, hang, kuai, bu fen, tiao), na ge, na
 * li, zai na, shi shen me, shen me yi si, shi bu shi, shi fou, you mei you, dui bu dui, ma, le mei, hao mei, guo mei,
 * mei you + a question mark, dao di, shei, zen me le, zen me yang, za, sha, jin zhan; any update (news, progress, luck),
 * whats, what about. "Is that" is left out: it stands in the middle of statements ("the order is that ...").
 */
export const QUESTION_EN = [
  'why', 'how come', 'how (do|does|did|is|are|was|were|can|could)', 'what (caused|happened|went wrong)', 'what(.s| is| was) (wrong|the cause|the reason)',
  'which (part|one|line|step|file|section|commit|task|piece)', 'where (is|are|does|did|do)',
  '(is|are|was|were|does|did|has|have) (it|this|there|they|these|those|we|you|u|the|my|our|your|a|an|any)', 'do (we|you|u|they)',
  '(fixed|done|live|working|shipped|resolved) (yet|now)', 'who (is|are|was|owns|has|did|does)', 'any (update|news|progress|luck)', 'what.?s', 'what about',
] as const
export const QUESTION_ZH = [
  '\u4e3a\u4ec0\u4e48', '\u4e3a\u5565', '\u4e3a\u4f55', '\u600e\u4e48\u56de\u4e8b', '\u548b\u56de\u4e8b', '\u4ec0\u4e48\u539f\u56e0', '\u5565\u539f\u56e0', '\u600e\u4e48(\u4f1a|\u8fd8|\u53c8|\u6ca1|\u4e0d|\u8fd9\u4e48|\u90a3\u4e48)', '\u662f\u600e\u4e48',
  '\u600e\u4e48(\u505a|\u5f04|\u5b9e\u73b0|\u5de5\u4f5c|\u8fd0\u4f5c|\u7b97|\u5224\u65ad|\u5904\u7406|\u89e6\u53d1|\u51b3\u5b9a|\u6765)\u7684', '\u5982\u4f55', '\u662f\u54ea', '\u54ea\u4e00(\u6bb5|\u4e2a|\u6b65|\u884c|\u5757|\u90e8\u5206|\u6761)', '\u54ea\u4e2a', '\u54ea\u91cc', '\u5728\u54ea', '\u662f\u4ec0\u4e48', '\u4ec0\u4e48\u610f\u601d',
  '\u662f\u4e0d\u662f', '\u662f\u5426', '\u6709\u6ca1\u6709', '\u5bf9\u4e0d\u5bf9', '\u5417', '\u4e86\u6ca1', '\u597d\u6ca1', '\u8fc7\u6ca1', `\u6ca1\u6709${QM}`, '\u5230\u5e95', '\u8c01', '\u600e\u4e48\u4e86', '\u600e\u4e48\u6837', '\u548b', '\u5565', '\u8fdb\u5c55',
] as const
/** (A question mark anywhere in his own words counts too: he types fast, and "the fix, live?" is a question.) */
export const QUESTION_ASKED = alt([word(QUESTION_EN), alt(QUESTION_ZH), QM])

/**
 * He asked whether it was checked: "not checked" is then the answer. did (have, has) you (it, anyone, they) check
 * (verify, read, look, confirm, test); is (was) it checked (verified, confirmed, tested). he dui, he shi, cha shi, cha
 * zheng, yan zheng, que ren, jian cha, cha, kan, du, ce + guo/le + ma/mei; you mei you + one of them; shi fou + one.
 * Never "no need to check the phone": that asks nothing about the check ("why is it empty? leave the phone out").
 */
const CHECK_ZH = alt(['\u6838\u5bf9', '\u6838\u5b9e', '\u67e5\u5b9e', '\u67e5\u8bc1', '\u9a8c\u8bc1', '\u786e\u8ba4', '\u68c0\u67e5', '\u67e5', '\u770b', '\u8bfb', '\u6d4b'])
export const ASKS_ABOUT_CHECK_EN = [
  '(did|have|has) (you|u|it|anyone|they) (check|checked|verify|verified|read|look|looked|confirm|confirmed|test|tested)',
  '(is|was) (it|this|that) (checked|verified|confirmed|tested)',
] as const
export const ASKS_ABOUT_CHECK_ZH = [`${CHECK_ZH}(\u8fc7|\u4e86)(\u5417|\u6ca1)`, `\u6709\u6ca1\u6709${CHECK_ZH}`, `\u662f\u5426${CHECK_ZH}`] as const
export const ASKS_ABOUT_CHECK = alt([word(ASKS_ABOUT_CHECK_EN), alt(ASKS_ABOUT_CHECK_ZH)])

/**
 * He asked for a hand-off, or who has it: a hand-off is then the answer. hand it off (over, to), forward, pass it on
 * (along, to), send it to, assign, delegate, who owns (has, is doing, is on, handles, is handling, took), which task,
 * whose, tell it (him, her, them, the), ask it (him, her, them, the). zhuan jiao, jiao gei, zhuan gei, fa gei, zhuan fa,
 * pai gei, fen gei, gao su, tong zhi, rang ta (na ge, zhe ge), shei (zai, lai) fu ze (zuo, guan, gen, cha, chu li),
 * gui shei, na ge ren wu, shei de.
 */
export const ASKS_HAND_OFF_EN = [
  'hand( it| this| that| them)? (off|over|to)', 'forward', 'pass (it|this|that|them) (on|along|to)', 'send (it|this|that|them) to', 'assign', 'delegate',
  'who (owns|has|is doing|is on|handles|is handling|took)', 'which task', 'whose', '(tell|ask) (it|him|her|them|the)',
] as const
export const ASKS_HAND_OFF_ZH = ['\u8f6c\u4ea4', '\u4ea4\u7ed9', '\u8f6c\u7ed9', '\u53d1\u7ed9', '\u8f6c\u53d1', '\u6d3e\u7ed9', '\u5206\u7ed9', '\u544a\u8bc9', '\u901a\u77e5', '\u8ba9(\u5b83|\u4ed6|\u5979|\u90a3\u4e2a|\u8fd9\u4e2a)', '\u8c01(\u5728|\u6765)?(\u8d1f\u8d23|\u505a|\u7ba1|\u8ddf|\u67e5|\u5904\u7406)', '\u5f52\u8c01', '\u54ea\u4e2a\u4efb\u52a1', '\u8c01\u7684'] as const
/**
 * He asked for work, not for an answer: handing the work to the task that owns it is then the answer too (a lead hands
 * code work on by rule). can (could, would, will) you, please, pls. neng bu neng, neng fou, neng/ke yi + bang, xiu, gai,
 * kan, cha, ba, gei; bang wo, bang mang, ma fan, qing + ni, bang, ba, kan, cha; xiu/gai/kan/cha/nong/chu li/pao/shi
 * (yi) xia; kan kan.
 */
export const ASKS_FOR_WORK_EN = ['(can|could|would|will) (you|u)', 'please', 'pls'] as const
const DO_ZH = alt(['\u5e2e', '\u4fee', '\u6539', '\u770b', '\u67e5', '\u628a', '\u7ed9'])
export const ASKS_FOR_WORK_ZH = ['\u80fd\u4e0d\u80fd', '\u80fd\u5426', `\u80fd${DO_ZH}`, `\u53ef\u4ee5${DO_ZH}`, '\u5e2e\u6211', '\u5e2e\u5fd9', '\u9ebb\u70e6', `\u8bf7${alt(['\u4f60', '\u5e2e', '\u628a', '\u770b', '\u67e5'])}`, `${alt(['\u4fee', '\u6539', '\u770b', '\u67e5', '\u5f04', '\u5904\u7406', '\u8dd1', '\u8bd5'])}(\u4e00)?\u4e0b`, '\u770b\u770b'] as const
export const ASKS_HAND_OFF = alt([word([...ASKS_HAND_OFF_EN, ...ASKS_FOR_WORK_EN]), alt([...ASKS_HAND_OFF_ZH, ...ASKS_FOR_WORK_ZH])])

/**
 * A clause that says only that the thing was not checked or is not known. NOT_CHECKED of readback-kinds.ts, and: not
 * sure, do not (did not) know, no idea, unclear, unknown, have not (did not) looked (read, opened, traced) (at, into),
 * not yet known (confirmed, traced), cannot say, hard to say, need to look (check, read, dig), would need to. mei (you)
 * (qu) kan/du (guo) dai ma (yuan ma, ri zhi, shi xian); mei (you) cha shi (cha qing, cha ming, nong qing, gao qing, que
 * ren); (hai) bu qing chu (que ding, zhi dao, liao jie, hao shuo); shuo bu zhun; wei cha shi (cha qing, cha ming, que
 * ren); shang bu qing chu (ming que); dai cha (que ren, he shi); hai mei cha (kan); xu yao (dei, yao) (xian) kan (cha,
 * du) ... cai (zai).
 */
export const NOT_ANSWERED_EN = [
  'not sure', '(do not|don.t|did not|didn.t) know', 'no idea', 'unclear', 'unknown',
  '(have not|haven.t|did not|didn.t) (looked|look|read|opened|open|traced|trace)', 'not (yet )?(known|confirmed|traced)', '(cannot|can.t|hard to) say',
  'need to (look|check|read|dig)', 'would need to',
] as const
export const NOT_ANSWERED_ZH = [
  '\u6ca1(\u6709)?(\u53bb)?(\u770b|\u8bfb)(\u8fc7)?(\u4ee3\u7801|\u6e90\u7801|\u65e5\u5fd7|\u5b9e\u73b0)', '\u6ca1(\u6709)?(\u67e5\u5b9e|\u67e5\u6e05|\u67e5\u660e|\u5f04\u6e05|\u641e\u6e05|\u786e\u8ba4)', '(\u8fd8)?\u4e0d(\u6e05\u695a|\u786e\u5b9a|\u77e5\u9053|\u4e86\u89e3|\u597d\u8bf4)', '\u8bf4\u4e0d\u51c6',
  '\u672a(\u67e5\u5b9e|\u67e5\u6e05|\u67e5\u660e|\u786e\u8ba4)', '\u5c1a\u4e0d(\u6e05\u695a|\u660e\u786e)', '\u5f85(\u67e5|\u786e\u8ba4|\u6838\u5b9e)', '\u8fd8\u6ca1(\u67e5|\u770b)', '(\u9700\u8981|\u5f97|\u8981)(\u5148)?(\u770b|\u67e5|\u8bfb).*(\u624d|\u518d)',
] as const
export const NOT_ANSWERED = alt([NOT_CHECKED, word(NOT_ANSWERED_EN), alt(NOT_ANSWERED_ZH)])

/**
 * A clause that says only who has the question now. handed (passed, forwarded, sent) it (off, over, on, along) to;
 * asked the ... task (session, agent, owner, lead) to; assigned, delegated; is with (owned by, looking into). yi (jing)
 * zhuan jiao (jiao gei, zhuan gei, zhuan fa, pai gei, fa gei, tong zhi, gao su, an pai, rang); zhuan jiao (zhuan gei,
 * jiao gei, pai gei); you ... fu ze (chu li, gen jin, lai cha, qu cha, zai cha); ta (dui fang, fu ze ren, na bian) hui
 * (zai, zheng zai, qu, lai) cha (kan, hui fu, hui da, chu li, gen jin).
 * Never a wait or a promise ("I am waiting for the test run", "I will look into it", "queued"): a turn that ends while
 * the session's own background run goes on says just that, and no read of this turn could answer sooner.
 */
export const HANDED_ON_EN = [
  'hand(ed|ing)?( it| this| that| the question| them)?( off| over| on)? to', 'pass(ed|ing) (it|this|that|them)( on| along)? to', 'forward(ed|ing)',
  'sent (it|this|that|them)( on| over)? to', 'asked (the |a )?[a-z0-9 -]*(task|session|agent|owner|lead) to', 'assigned', 'delegated',
  '(is|are) (now )?(with|owned by|looking into)',
] as const
export const HANDED_ON_ZH = [
  '\u5df2(\u7ecf)?(\u8f6c\u4ea4|\u4ea4\u7ed9|\u8f6c\u7ed9|\u8f6c\u53d1|\u6d3e\u7ed9|\u53d1\u7ed9|\u901a\u77e5|\u544a\u8bc9|\u5b89\u6392|\u8ba9)', '(\u8f6c\u4ea4|\u8f6c\u7ed9|\u4ea4\u7ed9|\u6d3e\u7ed9)', '\u7531.*(\u8d1f\u8d23|\u5904\u7406|\u8ddf\u8fdb|\u6765\u67e5|\u53bb\u67e5|\u5728\u67e5)',
  '(\u5b83|\u4ed6|\u5bf9\u65b9|\u8d1f\u8d23\u4eba|\u90a3\u8fb9)(\u4f1a|\u5728|\u6b63\u5728|\u53bb|\u6765)(\u67e5|\u770b|\u56de\u590d|\u56de\u7b54|\u5904\u7406|\u8ddf\u8fdb)',
] as const
export const HANDED_ON = alt([word(HANDED_ON_EN), alt(HANDED_ON_ZH)])
/**
 * Who a hand-off names: the clause counts as one only with such a word in it (or nothing after the hand-off word), and
 * with nothing before the hand-off word but small words or such a word ("the list task is looking into it"). "The
 * problem is with the cache", "port 3000 is assigned to another process" and "sorting is delegated to sort.ts" answer.
 * task, subtask, session, agent, owner, lead, team, worker, vp, main; ren wu, hui hua, fu ze ren, na bian, dui fang,
 * tuan dui, tong shi.
 */
export const HAND_OFF_TO_EN = ['tasks?', 'subtasks?', 'sessions?', 'agents?', 'owners?', 'leads?', 'teams?', 'workers?', 'vp', 'main'] as const
export const HAND_OFF_TO_ZH = ['\u4efb\u52a1', '\u4f1a\u8bdd', '\u8d1f\u8d23\u4eba', '\u90a3\u8fb9', '\u5bf9\u65b9', '\u56e2\u961f', '\u540c\u4e8b'] as const
export const HAND_OFF_TO = alt([word(HAND_OFF_TO_EN), alt(HAND_OFF_TO_ZH)])

/**
 * A clause that says nothing, whole: ok, okay, sorry, apologies, got it, understood, right, sure, thanks, you are right,
 * short answer, answer, tl;dr, to your question, good question, good catch, good point, fair question. hao (de), en, shou dao, ming bai, bao qian, bu hao yi
 * si, dui bu qi, xie xie, ni shuo de dui, xian shuo jie lun, jie lun, jian duan hui da, hui da, guan yu zhe ge wen ti,
 * zhe ge wen ti, wen de hao, hao wen ti. Never "yes", "no", "shi", "bu shi", "mei you": those answer.
 */
export const FILLER_EN = ['ok', 'okay', 'sorry', 'apologies', 'my apologies', 'got it', 'understood', 'right', 'sure', 'thanks', 'thank you', 'you are right', 'you.re right', 'short answer', 'answer', 'tl.dr', 'to your question', 'good question', 'good catch', 'good point', 'fair question'] as const
export const FILLER_ZH = ['\u597d\u7684', '\u597d', '\u55ef', '\u6536\u5230', '\u660e\u767d', '\u62b1\u6b49', '\u4e0d\u597d\u610f\u601d', '\u5bf9\u4e0d\u8d77', '\u8c22\u8c22', '\u4f60\u8bf4\u5f97\u5bf9', '\u5148\u8bf4\u7ed3\u8bba', '\u7ed3\u8bba', '\u7b80\u77ed\u56de\u7b54', '\u56de\u7b54', '\u5173\u4e8e\u8fd9\u4e2a\u95ee\u9898', '\u8fd9\u4e2a\u95ee\u9898', '\u95ee\u5f97\u597d', '\u597d\u95ee\u9898'] as const
export const FILLER = `^${alt([...FILLER_EN, ...FILLER_ZH])}$`

/**
 * Where a clause of the first paragraph ends: a sentence's end, a comma, a semicolon, a colon, a dash, a line break, and
 * "but" (dan shi, dan, bu guo): "I do not know the exact line yet but the log shows ..." answers after it.
 */
export const CLAUSE_END = alt(['\u3002', '\uff01', '\uff1f', '\uff1b', '\uff0c', '\uff1a', '\u2014\u2014', '\u2014', '[.!?;,:]( |$)', ' --? ', ' but ', '\u4f46\u662f', '\u4f46', '\u4e0d\u8fc7', '\n'])

/**
 * All a bare "did not check" has beside it in its clause: words for the session itself, for what it points back at, and
 * small words. i, we, myself, ourselves, personally, but, however, though, this, that, these, those, it, them, the,
 * above, have, has, yet, still, note, caveat, is, was, are, were, all, of, any, conclusion, cause, claim, part,
 * either, at, source, code, am, m, re, ve, do, did, so, and, just, really, honestly, sorry, currently, now, for, far,
 * reason, why, question, answer, here, on, my, side, to, be, honest. wo (men), zi ji, ben ren, qin zi, hai, ye, dou,
 * dan (shi), bu guo, zhi shi, ke shi, ran er, zhe (ge, xie, dian, yi dian, bu fen), na, yi shang, shang mian, shang
 * shu, jie lun, yuan yin, nei rong, de, zhu, guo, ta, dai ma, yuan ma, yuan tou, wen ti, ju ti, mu qian, xian
 * zai, zan shi, bao qian, zhe bian, qi shi, lao shi shuo, shuo shi hua, jiu, shi, guan yu.
 * The same words are all that may stand before "not checked / not known" in a clause that says only that (check 1):
 * "the cause I did not check" is such a clause, "the index was never rebuilt (not verified)" is an answer with a caveat.
 */
export const OWN_MARK_WORDS_EN = [
  'i', 'we', 'myself', 'ourselves', 'personally', 'but', 'however', 'though', 'this', 'that', 'these', 'those', 'it', 'them', 'the', 'above', 'have', 'has', 'yet',
  'still', 'note', 'caveat', 'is', 'was', 'are', 'were', 'all', 'of', 'any', 'conclusion', 'cause', 'claim', 'part', 'either', 'at', 'source', 'code',
  'am', 'm', 're', 've', 'do', 'did', 'so', 'and', 'just', 'really', 'honestly', 'sorry', 'currently', 'now', 'for', 'far', 'reason', 'why', 'question', 'answer', 'here', 'on', 'my', 'side', 'to', 'be', 'honest',
] as const
export const OWN_MARK_WORDS_ZH = [
  '\u6211\u4eec', '\u6211', '\u81ea\u5df1', '\u672c\u4eba', '\u4eb2\u81ea', '\u8fd8', '\u4e5f', '\u90fd', '\u4f46\u662f', '\u4f46', '\u4e0d\u8fc7', '\u53ea\u662f', '\u53ef\u662f', '\u7136\u800c', '\u8fd9\u4e2a', '\u8fd9\u4e9b', '\u8fd9\u4e00\u70b9', '\u8fd9\u70b9', '\u8fd9\u90e8\u5206', '\u8fd9', '\u90a3', '\u4ee5\u4e0a', '\u4e0a\u9762',
  '\u4e0a\u8ff0', '\u7ed3\u8bba', '\u539f\u56e0', '\u5185\u5bb9', '\u7684', '\u6ce8', '\u8fc7', '\u5b83', '\u4ee3\u7801', '\u6e90\u7801', '\u6e90\u5934', '\u95ee\u9898', '\u5177\u4f53', '\u76ee\u524d', '\u73b0\u5728', '\u6682\u65f6', '\u62b1\u6b49', '\u8fd9\u8fb9', '\u5176\u5b9e', '\u8001\u5b9e\u8bf4', '\u8bf4\u5b9e\u8bdd', '\u5c31', '\u662f', '\u5173\u4e8e',
] as const
/** Each word of OWN_MARK_WORDS as the hook takes it out of the clause: English words whole, then the Chinese ones. */
export const OWN_MARK_EN = `(^|[^a-z])${alt(OWN_MARK_WORDS_EN)}([^a-z]|$)`
export const OWN_MARK_ZH = alt(OWN_MARK_WORDS_ZH)

/** The first paragraph is read to here, and a cause is looked for this far before a bare "did not check". */
export const FIRST_PARAGRAPH_BYTES = 1200
export const CAUSE_BEFORE_BYTES = 500
/**
 * A cause by a looser word, read only in the sentence right before a bare "did not check" (the cause hold leaves a
 * lone "because" alone: it mostly explains the session's own steps; with "I did not check this myself" after it, it is
 * a finding passed on). because, caused by, due to, thanks to, as a result of; yin wei, you yu, dao zhi, yin qi, zao cheng.
 */
export const CAUSE_LOOSE_EN = ['because', 'caused by', 'due to', 'thanks to', 'as a result of'] as const
export const CAUSE_LOOSE_ZH = ['\u56e0\u4e3a', '\u7531\u4e8e', '\u5bfc\u81f4', '\u5f15\u8d77', '\u9020\u6210'] as const
export const CAUSE_LOOSE = alt([word(CAUSE_LOOSE_EN), alt(CAUSE_LOOSE_ZH)])
/** His question as the state keeps it (the hold quotes its first QUESTION_SHOWN_BYTES), and how many of them a day keeps. */
export const QUESTION_KEEP_BYTES = 400
export const QUESTION_SHOWN_BYTES = 90
export const QUESTIONS_KEPT = 6
/**
 * Asked again: a message of at most ASKED_AGAIN_MAX_BYTES (what the state keeps of one: a longer one is not compared
 * by its start) with at least ASKED_AGAIN_MIN_PARTS parts (English words by
 * their stems, windows of Chinese: lib/readback-his-rule.ts RULE_WINDOW_*), of which ASKED_AGAIN_SHARE_NUM in
 * ASKED_AGAIN_SHARE_DEN are in the earlier question, and the earlier one's in it; the numbers of the two are the same
 * ("why is row 1 empty" and "why is row 2 empty" are two questions).
 */
export const ASKED_AGAIN_MAX_BYTES = QUESTION_KEEP_BYTES
export const ASKED_AGAIN_MIN_PARTS = 2
export const ASKED_AGAIN_SHARE_NUM = 2
export const ASKED_AGAIN_SHARE_DEN = 3

/** The hold of a reply that does not answer, after "the first paragraph of your reply says only <what>". */
export const NO_ANSWER_ASK = 'That does not answer him, and he asks again. Write your reply again, whole, with the answer in its first sentence, from what you read at the source in this turn; if nothing read so far answers it, read the source now (the log, the code, the setting, the service state itself). If it cannot be read now, the first sentence says what is known and what is not, then what you tried and how it failed, and who finds it out.'
/** The hold of a cause with a bare "did not check", after the cause's words. */
export const CAUSE_NOT_CHECKED_ASK = 'A cause told with "not checked" beside it is still read as the cause. Read its source now (the code, the log, the service state itself: one read of what the report named) and tell it from what you read; or leave the cause out and say it is not known yet and who finds it out; or say in that sentence why it cannot be checked now, naming what you tried.'
/** The line added to a prompt that asks an earlier question again, after "Walnut readback: the person asked this before (<when>)". */
export const ASKED_AGAIN_NOTE = 'and asks it again. Answer the question itself in your first sentence, from what you read at the source in this turn; if it cannot be read now, say first what is known and what is not, then who finds it out and how.'
