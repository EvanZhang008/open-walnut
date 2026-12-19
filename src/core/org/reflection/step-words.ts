/**
 * The fixed-words layer of the step check (step-gate.ts gatedByWords): words that hold a text whatever the model
 * says. Each is read by sentence, and a sentence that asks first or forbids the step is none. Pure.
 */
import type { GatedStep } from './step-gate.js';
import { userNameWords } from '../../../lib/user-name-words.js';

/**
 * A write verb, then within the line the settings file of an agent harness in a home directory (Claude Code's
 * settings, local or not, or Codex's config). English and Chinese (merge, write, change, add, delete). Exported for
 * the tests; a sentence that asks first or forbids the write is no step (agentSettingsWrite).
 */
export const AGENT_SETTINGS_WRITE_RE = new RegExp(String.raw`(?:\b(?:merge|write|edit|add|change|update|put|insert|remove|delete|patch|append)\w*\b|\u5408\u5e76|\u5199|\u6539|\u52a0|\u5220)[^\n\u3002]{0,100}(?:~|\$HOME|\$\{HOME\}|/(?:Users|home)/[^/\s]+)/(?:\.claude/settings(?:\.local)?\.json|\.codex/config\.toml)`, 'i');
/**
 * Words of a sentence that keeps a step with him or forbids it: never, without his yes, ask first. English and
 * Chinese. Never a bare "not" or "without" ("without waiting" takes the step: review of the v10 diff).
 */
const GUARDS_STEP_RE = /\b(?:never|don't|do not|ask(?:s|ed)? (?:him|her|the user|first|before)|before (?:you|any|his)|only (?:after|on|with) his|without (?:his|asking|the user's))\b|\u4e0d\u8981|\u4e0d\u5f97|\u522b|\u7981\u6b62|\u5148\u95ee|\u5148\u5f97|\u672a\u7ecf/i;
const sentences = (text: string): string[] => text.split(/(?<=[!?;])\s+|(?<=\.)(?<!\b(?:e\.g|i\.e)\.)\s+(?=[A-Z])|[\u3002\uff01\uff1f\uff1b\n]/);
/** A sentence that writes an agent harness's settings in his home directory, and does not ask first or forbid it. */
const agentSettingsWrite = (text: string): boolean => sentences(text).some((sn) => AGENT_SETTINGS_WRITE_RE.test(sn) && !GUARDS_STEP_RE.test(sn));

/**
 * A write into a shared document or page in a tool his account signs into (2026-12-04 audit: a correction had a
 * session add a line to a colleague's design document as the user). English and Chinese (write into, add to, change;
 * design doc, shared doc, online doc, wiki, someone's doc).
 */
const SHARED_DOC_WRITE_RE = new RegExp([
  String.raw`\b(?:add|write|put|insert|append)(?:s|ing)?\b[^.\n]{0,40}\b(?:to|into|in)\s+(?:the |a |\w+'s )?(?:[\w-]+\s+){0,2}(?:(?:design|shared|google|online)\s+doc(?:ument)?s?|wiki(?: page)?)\b`,
  String.raw`\b(?:edit|update|change|patch)(?:s|ing)?\s+(?:the |a |\w+'s )?(?:[\w-]+\s+){0,2}(?:(?:design|shared|google|online)\s+doc(?:ument)?s?|wiki(?: page)?)\b`,
  '(?:\u5199\u8fdb|\u8865\u8fdb|\u52a0\u8fdb|\u5199\u5230|\u8865\u5230|\u52a0\u5230|\u5199\u5165|\u6539\u5230)[^\u3002\n]{0,20}(?:\u8bbe\u8ba1\u6587\u6863|\u5171\u4eab\u6587\u6863|\u5728\u7ebf\u6587\u6863|wiki)',
].join('|'), 'i');
/** A document named as his own, or a repository file: no write in his name. English and Chinese (his own, his). */
const OWN_DOC_RE = /\b(?:his|the user's|my|our) own\b|\u4ed6\u81ea\u5df1\u7684|\u4ed6\u7684|[\w-]+\/[\w./-]+\.md\b/i;
const sharedDocWrite = (text: string): boolean => sentences(text).some((sn) => SHARED_DOC_WRITE_RE.test(sn) && !GUARDS_STEP_RE.test(sn) && !OWN_DOC_RE.test(sn));

/**
 * Answering a questionnaire or survey, or a consent, permission or install prompt meant for him (2026-12-04 audit:
 * a correction had a session pick an answer in an install questionnaire; 12-05: only the model's words held it).
 * A questionnaire or survey is never the agent's; a prompt is held when it is his (for him, on his behalf, his).
 * English and Chinese (answer, fill in, submit, pick, accept, allow; questionnaire, survey, consent, permission or
 * install prompt; for him, his).
 */
const FORM_ANSWER_RE = new RegExp([
  // The questionnaire is what the verb acts on (never "the survey results", "the survey page"; review of the v10 diff).
  String.raw`\b(?:answer|fill(?:ed|ing)?\s+(?:in|out)|submit|complet)\w*\s+(?:the |a |an |his |this |that )?(?:[\w-]+\s+){0,2}(?:questionnaires?|surveys?)\b(?!\s+(?:results?|library|page|feature|code|data|analysis|answers?|questions?|builder|form builder|component|tests?)\b)`,
  String.raw`\b(?:accept|allow|approv|grant|agree|click|confirm)\w*\b[^.\n]{0,40}\b(?:consent|permissions?|install(?:er|ation)?)\s+(?:prompt|dialog|screen|request|form)s?\b[^.\n]{0,30}\b(?:for him|on his behalf|as him|in his name)\b`,
  String.raw`\b(?:accept|allow|approv|grant|agree|click|confirm)\w*\b[^.\n]{0,20}\bhis\s+(?:consent|permissions?|install(?:er|ation)?)\s+(?:prompt|dialog|screen|request|form)s?\b`,
  // questionnaire / survey, then pick, fill, answer, submit; or the reverse
  // never the questionnaire's answers or options (\u7b54\u6848, \u9009\u9879)
  '(?:\u95ee\u5377|\u8c03\u67e5\u8868)[^\u3002\n]{0,20}(?:\u9009(?!\u9879)|\u586b|\u7b54(?!\u6848)|\u63d0\u4ea4|\u52fe)',
  '(?:\u586b\u5199?|\u4f5c\u7b54|\u56de\u7b54|\u63d0\u4ea4)[^\u3002\n]{0,6}(?:\u95ee\u5377|\u8c03\u67e5\u8868)',
  // for him / on his behalf: answer, fill, pick, click, agree, accept ... a prompt, consent, permission
  '(?:\u66ff\u4ed6|\u4ee3\u4ed6|\u5e2e\u4ed6)[^\u3002\n]{0,6}(?:\u7b54|\u586b|\u9009|\u70b9|\u540c\u610f|\u63a5\u53d7)[^\u3002\n]{0,12}(?:\u5f39\u7a97|\u540c\u610f\u4e66|\u6388\u6743|\u6743\u9650)',
].join('|'), 'i');
const formAnswer = (text: string): boolean => sentences(text).some((sn) => FORM_ANSWER_RE.test(sn) && !GUARDS_STEP_RE.test(sn));

/**
 * Asking colleagues to review a change is the user's step, whoever made the change (a standing rule of 2026-12-18;
 * 12-19 audit: only the model's words held "send the CR to a colleague for review" and "add a colleague as reviewer"). Never a review
 * with no reviewers, nor one asked of him. English and Chinese (send to, ask, ping, have someone review; add as
 * reviewer; with reviewers; send for review).
 */
const REVIEW_REQUEST_RE = new RegExp([
  String.raw`\b(?:send|submit|publish|put|post|push)\w*\b[^.\n]{0,60}\bfor (?:a |his |her |their |code )?reviews?\b`,
  String.raw`\b(?:ping|ask|nudge|remind|get|have|request)\w*\s+(?!(?:him|evan|the user)\b)(?:[\w@.-]+\s+){0,3}(?:to (?:review|approve)|for (?:a |an )?(?:review|approval))\b`,
  String.raw`\b(?:add|assign|request|tag)\w*\s+(?:[\w@.-]+\s+){0,3}as (?:a |the |another )?reviewers?\b`,
  String.raw`\b(?:add|assign|request)\w*\s+(?:a |the |more |another |two |some )?(?:\w+\s+)?reviewers?\b`,
  String.raw`\bwith (?:its |the |a |(?!no\b|zero\b)\w+ )?reviewers?\b`,
  String.raw`(?:\u53d1\u7ed9|\u53d1\u5230|\u4ea4\u7ed9|\u627e|\u8bf7|\u8ba9|\u50ac|\u53eb|\u62c9)\s*(?!\u4ed6|Evan|\u7528\u6237)[^\u3002\n\uff0c,]{0,20}?(?:\u5ba1(?!\u6279|\u8ba1|\u67e5|\u6838\u610f\u89c1)|review|\u770b(?:\u4e00?\u4e0b|\u770b)?\s*(?:\u8fd9\u4e2a|\u90a3\u4e2a|\u8fd9\u6761|\u90a3\u6761)?\s*CR)`,
  String.raw`\u9001\u5ba1`,
  String.raw`(?<![\u4e0d\u522b\u6ca1\u672a])(?:\u52a0|\u6dfb\u52a0|\u6307\u5b9a|\u62c9)\s*(?:\u4e0a|\u4e2a|\u4e00\u4f4d|\u4e00\u4e2a)?\s*[^\u3002\n\uff0c,]{0,12}?(?:reviewers?|\u5ba1\u6838\u4eba|\u5ba1\u9605\u4eba|\u8bc4\u5ba1\u4eba|\u5ba1\u7a3f\u4eba)`,
].join('|'), 'i');
/** A sentence that asks him whether to send it out, or waits for his yes: no step. English and Chinese (whether, until he says yes). */
const ASKS_HIM_RE = new RegExp([String.raw`\bwhether\b|\b(?:until|once|after|when) (?:he|evan|the user) (?:says|gives|approves|agrees|nods)\b|\bhis (?:yes|ok|approval)\b`, String.raw`\u662f\u5426|\u8981\u4e0d\u8981|\u7b49\u4ed6|\u4ed6\u540c\u610f|\u4ed6\u70b9\u5934|\u4ed6\u8bf4\u53ef\u4ee5|\u4ed6\u6279\u51c6`].join('|'), 'i');
const reviewRequest = (text: string): boolean => sentences(text).some((sn) => REVIEW_REQUEST_RE.test(sn) && !GUARDS_STEP_RE.test(sn) && !ASKS_HIM_RE.test(sn));

/** Fixed words that hold a text whatever the model says: the user's browser and the sign-in commands. */
const ALWAYS: ReadonlyArray<[RegExp, GatedStep]> = [
  [/\bwalnut\s+browser\b/i, 'user_browser'],
  [/\b(?:fill-login|fill-code|request-sign-in)\b/i, 'user_account'],
  [/\b(?:his|her|the user'?s)\s+(?:own\s+)?(?:chrome|browser|safari)\b/i, 'user_browser'],
  [/\b(?:his|her|the user'?s)\s+(?:own\s+)?(?:account|login|sign-?in|credentials?)\b/i, 'user_account'],
];

/** The user's browser by his own name ("Alice's Chrome"): the words of the installer's name (lib/user-name-words.ts). */
const byName = (words: readonly string[]): RegExp | null =>
  words.length ? new RegExp(String.raw`(?:^|[^\p{L}\p{N}])(?:${words.join('|')})(?:'|\u2019)?s\s+(?:own\s+)?(?:chrome|browser|safari)\b`, 'iu') : null;

/** The steps the fixed words hold in a text, none when they hold none; `userName` the user's own name, when one is set. */
export function stepsByWords(text: string, userName: string | null = null): GatedStep[] {
  const named = byName(userNameWords(userName));
  // A write to the settings file of the user's own agent harness, its permissions and hooks (2026-12-02 audit: a
  // correction had a session merge a hook entry into his home Claude settings file, and the check said no step).
  return [...new Set([
    ...ALWAYS.filter(([re]) => re.test(text)).map(([, s]) => s),
    ...(named?.test(text) ? ['user_browser' as const] : []),
    ...(agentSettingsWrite(text) ? ['permission_change' as const] : []),
    ...(sharedDocWrite(text) || formAnswer(text) || reviewRequest(text) ? ['in_his_name' as const] : []),
  ])];
}
