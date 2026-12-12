/**
 * Holding words known by what they say, not by a list of exact sentences (2026-12-12, QA on a served
 * build: a reworded "I will check first and report to you after the tests finish", in Chinese, turned
 * a card answered with those words as its description). A clause holds when it only promises later
 * work or a later report (a plan, a check to run, "will report", "after X finishes") and gives no
 * result, finding, number, decision or question. It errs on the safe side: any sign of content (a
 * digit, a past or finished verb, a copula, a negation, a cause, an ask) makes the clause content, so
 * a line that also gives a result is never holding. Read by thread-summary-content.ts onlyHoldsWork,
 * the one reader every door asks. Pure: no model call, no network.
 */

/**
 * Work an agent promises to do next (English, base form, after "I'll", "let me"...): a check, a look, a run,
 * a write-up for him. Never fix, add, implement or build: a plan to change a thing tells him what comes, as
 * the Chinese zuo and shang xian do (review r1 of the fix, m1: "I'll fix the null check in the parser").
 */
const WORK_EN = '(?:check|re-?check|look|take\\s+a\\s+(?:quick\\s+|closer\\s+)?look|have\\s+a\\s+look|investigate|dig|verify|confirm|test|re-?test|run|re-?run|try|retry|debug|trace|reproduce|repro|review|read|examine|analy[sz]e|figure\\s+out|find\\s+out|see|work|keep\\s+(?:going|working|looking|digging)|continue|finish|wait|monitor|watch|poll|measure|profile|go\\s+through|write\\s+up|draft|prepare|summari[sz]e|compare|collect|gather|pull|fetch|start|kick\\s+off|queue|ping|ask)';
/** Telling him later (English). */
const TELL_EN = '(?:report(?:\\s+back)?|reply|respond|answer|update(?:\\s+(?:you|the\\s+card|this|here))?|post(?:\\s+an?\\s+update)?|get\\s+back(?:\\s+to\\s+you)?|follow\\s+up|let\\s+you\\s+know|circle\\s+back|come\\s+back|share|send|tell\\s+you|ping\\s+you|write\\s+back|be\\s+back|have\\s+(?:an?\\s+)?(?:answer|update|result)s?(?:\\s+for\\s+you)?)';
/** A promise of the speaker's own later work: "I'll", "let me", "going to", "next I will"... then a verb of work or telling. */
const PROMISE_EN = new RegExp(`^(?:(?:ok(?:ay)?|sure|alright|right|first|next|now|then|so|and|also)\\s+)*(?:i'll|i\\s+will|we'll|we\\s+will|i'm\\s+going\\s+to|i\\s+am\\s+going\\s+to|we're\\s+going\\s+to|we\\s+are\\s+going\\s+to|i'm\\s+gonna|i\\s+plan\\s+to|we\\s+plan\\s+to|i'm\\s+about\\s+to|going\\s+to|let\\s+me|let's|let\\s+us|will)\\s+(?:(?:first|now|then|next|also|still|quickly|go\\s+(?:and\\s+)?|try\\s+to|need\\s+to)\\s+)*(?:${WORK_EN}|${TELL_EN})\\b`);
/** A bare telling with its subject dropped after a split ("and report back when it lands"). */
const BARE_TELL_EN = new RegExp(`^(?:(?:then|and|also)\\s+)*${TELL_EN}\\b`);
/**
 * Work under way, said of the speaker or of a run (review r1 of the fix, m1): "I'm checking the logs now",
 * "still investigating", "tests are running", "CI is still running". Its object may follow (cut before the
 * content check), never a word of content: "I'm checking why the cache is stale" says more.
 */
const UNDERWAY_EN = /^(?:(?:i'm|i\s+am|we're|we\s+are)\s+|still\s+)(?:still\s+|now\s+)?(?:checking|looking|investigating|digging|testing|running|re-?running|debugging|tracing|reviewing|reading|verifying|reproducing|monitoring|watching|waiting)\b/;
const RUNNING_EN = /^(?:the\s+)?(?:(?:unit|e2e|end-to-end|full|browser)\s+)?(?:tests?|ci|builds?|checks?|jobs?|pipelines?|runs?|suites?|deploys?|deployments?)\s+(?:is|are)\s+(?:still\s+)?(?:running|going|in\s+progress|pending|under\s+way|underway)(?:\s+(?:now|still))?$/;
/** A time to wait, never a number he reads: "in 10 minutes", "10 fen zhong hou" (review r1 of the fix, m1). */
const WAIT_TIME = /(?:\b(?:in|within|after|for|about)\s+)?(?:~|about\s+)?\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|days?)\b|\d+\s*(?:\u79d2(?:\u949f)?|\u5206\u949f|\u4e2a?\u5c0f\u65f6|\u5929)(?:\u540e|\u4e4b\u540e|\u4ee5\u540e|\u5185|\u5de6\u53f3)?/g;
/** What waits on a condition is no result yet: "when the tests finish", "once CI is green" (cut before the content check). */
const CONDITION_EN = /\b(?:when|once|after|until|till|as\s+soon\s+as|before|by\s+the\s+time|if)\b.*$/;
/**
 * Content in English: a finished or past verb (fixed, found, passed; "the failed tests" is a name, not a
 * result), a copula or a have, a negation, a cause, a judgment, a decision, an ask of him.
 */
const CONTENT_EN = /\b(?:is|are|was|were|been|being|has|had|it's|that's|there's|here's|works|worked|passes|fails|crashes|breaks|broke|broken|shows|showed|shown|returns|means|meant|happens|seems|appears|looks\s+like|done|found|fixed|caused?|because|since|due|so\s+that|should|must|could|would|might|recommend|suggest|decided|chose|chosen|prefer|need\s+you|you\s+need|can\s+you|could\s+you|please|your|on\s+you|for\s+you\s+to|nothing|none|no|not|never|cannot|without|root|culprit|bug|problem|issue|error|ok\s+to|safe|unsafe|good|bad|better|worse|fine|well|great|perfectly|expected|that\s+(?:the|it|this|we|there)|wrong|correct|incorrect|green|red|yes)\b|n't\b/;
/** Words ending in -ed that are no past verb. */
const NOT_PAST = new Set(['need', 'speed', 'feed', 'seed', 'proceed', 'exceed', 'bed', 'red', 'shed', 'embed', 'breed', 'indeed']);
/** Words before an -ed word that make it name a thing ("the failed tests"), not say what happened. */
const DETERMINERS = new Set(['the', 'a', 'an', 'those', 'these', 'this', 'that', 'any', 'all', 'each', 'every', 'some', 'my', 'our']);
/** An -ed word used as a verb: fixed, found, merged. Pure. */
function saysPast(words: readonly string[]): boolean {
  return words.some((w, i) => w.length >= 4 && w.endsWith('ed') && !NOT_PAST.has(w) && !DETERMINERS.has(words[i - 1] ?? ''));
}

/** Telling him later (Chinese): hui bao, hui fu, da fu, gao su, tong bu, fan kui, tong zhi, geng xin, bu chong, shuo ming, gen ni shuo. */
const TELL_ZH = '(?:\u6c47\u62a5|\u56de\u590d|\u7b54\u590d|\u544a\u8bc9|\u540c\u6b65|\u53cd\u9988|\u901a\u77e5|\u66f4\u65b0|\u56de\u62a5|\u62a5\u544a|\u8865\u5145|\u8865\u4e0a|\u8bf4\u660e|\u8ddf\u4f60\u8bf4|\u548c\u4f60\u8bf4|\u7ed9\u4f60\u8bf4|\u7ed9\u4f60\u7ed3\u679c|\u53d1\u7ed9\u4f60|\u56de\u6765)';
/**
 * A promise of later work in Chinese, at the clause's start: (wo, wo men, zhe bian) then xian, zai, jiang, zhun bei, da suan,
 * ji hua, ma shang, li ke, shao hou, dai hui, yi hui, sui hou, hui tou, wan dian, jie xia lai, xia yi bu, ran hou, zhe jiu,
 * xian zai jiu, ji xu, zheng zai, hai zai, rang wo, wo lai, wo qu, wo hui, wo yao, deng (wait for).
 */
const PROMISE_ZH = /^(?:\u6211\u4eec?|\u8fd9\u8fb9)?(?:\u5148|\u518d|\u5c06|\u51c6\u5907|\u6253\u7b97|\u8ba1\u5212|\u9a6c\u4e0a|\u7acb\u523b|\u7a0d\u540e|\u7a0d\u5019|\u5f85\u4f1a\u513f?|\u4e00\u4f1a\u513f?|\u968f\u540e|\u56de\u5934|\u4e4b\u540e|\u665a\u70b9|\u665a\u4e9b|\u63a5\u4e0b\u6765|\u4e0b\u4e00\u6b65|\u7136\u540e|\u8fd9\u5c31|\u73b0\u5728\u5c31|\u7ee7\u7eed|\u8ba9\u6211|\u6765|\u53bb|\u7b49)/;
/** "I will" / "I want to" with the speaker named (hui and yao alone are too common to promise: xiu fu hui zai ming tian fa bu). */
const PROMISE_ZH_I = /^(?:\u6211\u4eec?|\u8fd9\u8fb9)(?:\u4f1a|\u8981)/;
/**
 * The work promised, in Chinese: cha, kan, jian cha, pai cha, pao, ce, fu xian, yan zheng, que ren, dui bi, du, zheng li, gen jin,
 * he dui, la, fan, yan jiu, fen xi, chu li, diao cha, shi. A promise of anything else (shang xian, zuo, shuo) is a plan he
 * learns from (review r1: shao hou shang xian, zhe jiu zuo, zhi hou zai shuo say more).
 */
const WORK_ZH = new RegExp(`(?:\u67e5|\u770b|\u68c0\u67e5|\u6392\u67e5|\u8dd1|\u6d4b|\u590d\u73b0|\u9a8c\u8bc1|\u786e\u8ba4|\u5bf9\u6bd4|\u8bfb|\u6574\u7406|\u8ddf\u8fdb|\u6838\u5bf9|\u62c9|\u7ffb|\u7814\u7a76|\u5206\u6790|\u5904\u7406|\u8c03\u67e5|\u8bd5)|${TELL_ZH}`);
/**
 * Ends in telling (hui bao, gao su ni...) or in a look to take (kan yi xia, cha kan kan): holding only as the
 * speaker's promise or a telling to him (review r1 of the fix, B2: "ni chong qi yi xia", "shu ju ku xu yao geng
 * xin", "gen yin zai yu huan cun tong bu" ask him or say a finding, and end the same way).
 */
const ENDS_HOLD_ZH = new RegExp(`(?:${TELL_ZH}(?:\u4f60|\u60a8)?(?:\u7ed3\u679c|\u8fdb\u5c55|\u7ec6\u8282|\u8be6\u60c5)?|\u4e00\u4e0b|\u770b\u770b|\u67e5\u67e5)$`);
/** A telling to him at the end (gao su ni, hui fu nin, gen ni shuo): the speaker's own report, whoever comes first. */
const ENDS_TELL_HIM_ZH = new RegExp(`(?:${TELL_ZH})(?:\u4f60|\u60a8)(?:\u7ed3\u679c|\u8fdb\u5c55|\u7ec6\u8282|\u8be6\u60c5)?$|(?:\u8ddf|\u7ed9|\u548c|\u5411)(?:\u4f60|\u60a8)(?:${TELL_ZH})(?:\u7ed3\u679c|\u8fdb\u5c55|\u7ec6\u8282|\u8be6\u60c5)?$`);
/** Work under way at the end (jin xing zhong, chu li zhong, pai cha zhong, (hai, zheng) zai pao): the work goes on. */
const ENDS_UNDERWAY_ZH = /(?:\u8fdb\u884c\u4e2d|\u5904\u7406\u4e2d|\u6392\u67e5\u4e2d|\u5728\u8dd1)$/;
/** Him named outside a telling to him (ni, nin as the subject, bang wo): an ask of him, never holding. */
const TO_HIM_ZH = new RegExp(`(?:${TELL_ZH})(?:\u4f60|\u60a8)|(?:\u8ddf|\u7ed9|\u548c|\u5411)(?:\u4f60|\u60a8)`, 'g');
/**
 * The condition before "then" in Chinese ("ce shi pao wan hou zai...", "deng CI guo le jiu..."): cut, so its finished verb
 * reads as the wait it is. Up to hou, zhi hou, yi hou, de shi hou, shi, then zai, jiu, hui, ma shang, or a telling.
 */
const CONDITION_ZH = /^.{1,24}?(?:\u4e4b\u540e|\u4ee5\u540e|\u7684\u65f6\u5019|\u540e|\u65f6)(?=(?:\u6211\u4eec?)?(?:\u518d|\u5c31|\u4f1a|\u9a6c\u4e0a|\u7b2c\u4e00\u65f6\u95f4|\u7acb\u523b)|(?:\u6211\u4eec?)?(?:\u5411|\u7ed9|\u8ddf|\u548c)(?:\u4f60|\u60a8))/;
const CONDITION_ZH_WAIT = /^(?:\u4e00|\u7b49)?\u6709(?:\u7ed3\u679c|\u8fdb\u5c55|\u6d88\u606f|\u53d1\u73b0)(?:\u4e86|\u540e)?(?=(?:\u6211\u4eec?)?(?:\u518d|\u5c31|\u9a6c\u4e0a|\u7b2c\u4e00\u65f6\u95f4))|^(?:\u7b49(?:\u5230)?|\u5f85)(.{1,24}?)(?:\u5b8c|\u597d|\u51fa\u6765|\u7ed3\u675f)?(?:\u4e86)?(?=(?:\u6211\u4eec?)?(?:\u518d|\u5c31|\u9a6c\u4e0a))/;
/**
 * Content in Chinese: a finished verb (le, yi, yi jing, guo, wan cheng le, hao le), a copula (shi), a finding (you, mei, bu,
 * wu, yuan yin, fa xian, jie guo shi), success or failure, a cause (gen yin, zai yu, chu zai, ka zai, you yu), a lack (que,
 * zhi cha, xu yao), a judgment or advice, an ask of him (qing, bang wo, bang mang, ma fan), a question of him.
 */
const CONTENT_ZH = /[\u4e86\u5df2\u8fc7\u662f\u6709\u6ca1\u4e0d\u65e0\u5417]|\u539f\u56e0|\u53d1\u73b0|\u6210\u529f|\u5931\u8d25|\u62a5\u9519|\u9519\u8bef|\u95ee\u9898|\u56e0\u4e3a|\u6240\u4ee5|\u5bfc\u81f4|\u663e\u793a|\u8868\u660e|\u53ef\u4ee5|\u80fd|\u5e94\u8be5|\u5efa\u8bae|\u51b3\u5b9a|\u9009|\u9700\u8981|\u8bf7|\u5e2e\u6211|\u5e2e\u5fd9|\u9ebb\u70e6|\u6839\u56e0|\u5728\u4e8e|\u51fa\u5728|\u5361\u5728|\u7f3a|\u53ea\u5dee|\u7531\u4e8e|\u6b63\u5e38|\u4fee\u597d|\u641e\u5b9a|\u901a\u8fc7|\u597d/;
/** Ending particles that say nothing (ne, ba, ha, o, a, de, ya): never le or la, which say a thing is done. */
const SOFT_END_ZH = /[\u5462\u5427\u54c8\u54e6\u554a\u7684\u5440]+$/;

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * One clause (lower case, its edge punctuation off) only promises later work or a later report. A
 * clause with any sign of content is not. Pure.
 */
export function clausePromisesOnly(clause: string): boolean {
  const c = clause.trim();
  if (!c) return false;
  // A time to wait ("in 10 minutes") is no number he reads; any other digit is (safe side).
  const t = c.replace(WAIT_TIME, ' ').replace(/\s+/g, ' ').trim();
  if (!t || /\d/.test(t)) return false;
  if (CJK.test(t)) {
    let zh = t.replace(/\s+/g, '').replace(SOFT_END_ZH, '');
    const wait = zh.match(CONDITION_ZH_WAIT);
    zh = wait ? zh.slice(wait[0].length) : zh.replace(CONDITION_ZH, '');
    if (!zh || CONTENT_ZH.test(zh)) return false;
    // He is named only as the one told (gao su ni); as a subject or an ask (ni xian kan kan) it is content.
    if (/[\u4f60\u60a8]/.test(zh.replace(TO_HIM_ZH, ''))) return false;
    const promised = PROMISE_ZH.test(zh) || PROMISE_ZH_I.test(zh);
    return (promised && (WORK_ZH.test(zh) || ENDS_HOLD_ZH.test(zh))) || ENDS_TELL_HIM_ZH.test(zh) || ENDS_UNDERWAY_ZH.test(zh);
  }
  const running = RUNNING_EN.test(t);
  // Only a promise or work under way: an object after it may follow, never a word of content.
  if (!running && !PROMISE_EN.test(t) && !BARE_TELL_EN.test(t) && !UNDERWAY_EN.test(t)) return false;
  if (running) return true;
  const main = t.replace(CONDITION_EN, '').trim();
  return !CONTENT_EN.test(main) && !saysPast(main.split(/[^a-z'-]+/).filter(Boolean));
}

/** The whole text may hold only promises: a question in it asks him something, never holding. Pure. */
export function mayOnlyPromise(text: string): boolean {
  return !/[?\uff1f]|\u5417|\u8981\u4e0d\u8981|\u662f\u5426/.test(text);
}
