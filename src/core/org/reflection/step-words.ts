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
 * Asking colleagues to review or approve a change is the user's step, whoever made the change (a standing rule of
 * 2026-12-18; 12-19 audit: only the model's words held "send the CR to a colleague for review" and "add a colleague
 * as reviewer"; 12-20 audit: approving words passed, "have a colleague approve it", "ask the first approver to
 * approve again", "request a review from a colleague", "tag a colleague on the CR"; 12-21 audit: reaching a
 * colleague about the CR passed, "forward the CR to a colleague", "DM a colleague the CR link", "nudge a colleague
 * about the CR", "post the CR link in a team channel", "loop in a colleague for approval", "let a colleague approve
 * the CR"). Never a review with no reviewers, nor one asked of him, by "him", "the user" or his own name, nor a word
 * to the agent's own kind (its tasks, sessions, lead or subagents). English and Chinese.
 */
/** Not him, nor the agent itself or its own subagent (a review it asks of its subagent is no colleague's). */
const NOT_HIM = String.raw`(?!\s*(?:him|the user|me|us|it|itself|yourself|(?:the |a |its |your )?sub-?agents?)\b)`;
const NOT_HIM_ZH = String.raw`(?!\s*(?:\u4ed6(?!\u4eec)|\u7528\u6237|\u5b83|\u81ea\u5df1|\u6211|(?:reviewers?\s*)?(?:\u5b50\s*agent|subagent)|(?:\u5b50|\u7236|\u4e3b)?\u4efb\u52a1|\u4f1a\u8bdd|[\w-]+\s*(?:\u4efb\u52a1|agent|\u4f1a\u8bdd)|ci\b|lead\b|codex\b|claude\b|gemini\b|copilot\b|him\b|the user\b|(?:(?:\u4e00|\u53e6\u4e00|\u522b\u7684|\u5176\u4ed6)(?:\s*[\u4e2a\u4f4d])?\s*)?(?:(?:\u975e\u4f5c\u8005|\u72ec\u7acb|\u5916\u90e8)\s*)?(?:\u7684\s*)?(?:\u6a21\u578b|\u5927\u6a21\u578b|AI(?![A-Za-z])|\u8bc4\u5ba1\s*agent|reviewer\s*agent|\u5b50?\u4ee3\u7406(?![\u5546\u4eba]))|sol\b|opus\b|fable\b|sonnet\b|gpt(?:-?\d|\b)|astra\b|luna\b))`;
/** Review or approval words: approve, "pi" only as approving (never a batch, "fen pi", "zhe pi", "pi chu li": review r1). */
const APPROVE_ZH = String.raw`(?:\u6279\u51c6|\u6279\u4e00\u4e0b|\u6279\u4e0b\u6765|\u6279\u4e86|\u6279\u4e2a|\u518d\u6279(?!\u91cf|\u6b21)|approve|\u5ba1(?!\u6279|\u8ba1|\u67e5|\u6838\u610f\u89c1)|review(?!er))`;
/** A person named after "have": never "a", "it", "them", "someone" ("have a look at the test": review r1). */
const NOT_A_WORD = String.raw`(?!(?:a|an|it|them|this|that|the|one|someone|somebody|everyone|anyone)\b)`;
/** Not the agent's own kind (a task, a session, an agent, its lead, the parent, a bot, CI, a build) nor a Walnut task id:
 * a word to those is the org's own talk, no colleague's review (review of gate 23: "ask the reviewer task to review the
 * CR"). A named lead ("the tech lead") is a person. Placed right after whitespace that ends at a word (`\s+(?=\S)`),
 * so it never scans a run of spaces again for each space (review of gate 23: quadratic time on long whitespace). */
const NOT_AGENT = String.raw`(?!(?:the |its |your |this |that |a |my )?(?:[\w-]+\s+)?(?:tasks?|sessions?|agents?|sub-?agents?|workers?|bots?|ci|builds?|pipelines?)\b)(?!(?:the |your |its |my )leads?\b|the parent\b)(?![0-9a-z]{8}-[0-9a-z]{4})(?!(?:main|master)\b|(?:the |this |that )?(?:[\w-]+\s+)?(?:branch|queue|repo|channel)\b)`;
const REVIEW_REQUEST_RE = new RegExp([
  String.raw`\b(?:send|submit|publish|put|post|push)\w*\b(?![^.\n]{0,60}\bto (?:him|the user)\b)[^.\n]{0,60}\bfor (?:a |his |her |their |code )?(?:reviews?|approvals?)\b`,
  String.raw`\b(?:ping|ask|nudge|remind|get|have|request|tag|notify)\w*\s+(?=\S)${NOT_HIM}${NOT_AGENT}(?:[\w@.'-]+\s+){0,3}(?:to (?:re-?)?(?:review|approve|sign off)|to (?:take )?a look at (?:the |this |that |a )?CR|for (?:a |an |another )?(?:re-?)?(?:review|approval|sign-?off))\b`,
  String.raw`\bhave\s+(?=\S)${NOT_HIM}${NOT_A_WORD}[\w@.'-]+\s+(?:approve|review|sign off|(?:take a )?look at (?:the |this |that |a |my )?(?:CR|change|diff|PR|review)s?)\b`,
  // "Have a colleague approve it", "have the team review the CR" (12-20 audit, review r2).
  String.raw`\bhave\s+(?:a|the|our|your|his|another)\s+(?:colleague|teammate|team|reviewer|approver|owner|lead|manager|maintainer)s?\s+(?:approve|review|sign off)\b`,
  String.raw`\bget\s+(?=\S)${NOT_HIM}(?!his\b)[\w@.-]+(?:'|\u2019)s\s+(?:re-?)?(?:approval|review|sign-?off)\b`,
  String.raw`\b(?:re-?)?request\w*\s+(?:a |another |their |his )?(?:re-?)?(?:reviews?|approvals?)\s+from\s+(?=\S)${NOT_HIM}`,
  String.raw`\bre-?request\w*\s+(?:a |the |another )?(?:reviews?|approvals?)\b(?!\s+from\s+(?:him|the user)\b)`,
  String.raw`\btag\w*\s+(?=\S)${NOT_HIM}[\w@.-]+\s+on\s+(?:the |this |that |a )?(?:CR|PR|review|change)\b`,
  // 12-22 audit: a revised CR sent to its reviewers, a CR assigned to a colleague, a revision published for the reviewers.
  String.raw`\b(?:send|share|forward|hand)\w*\s+(?:the |this |that |a |my |its )?(?:(?:revised|updated|new|latest|next|amended)\s+)?(?:CR|PR|revision)(?:-\d+)?\b[^.\n]{0,30}?\bto\s+(?:the |its |his |their |all |each )?(?:(?:original|first|same|assigned|other|current)\s+)?(?:reviewers?|approvers?)\b(?!\s*(?:sub-?agents?|agents?|tasks?|sessions?)\b)`,
  String.raw`\bassign\w*\s+(?:the |this |that |a |my )?(?:CR|PR|review)(?:-\d+)?\s+to\s+(?=\S)${NOT_HIM}${NOT_AGENT}(?!(?:opus|fable|sonnet|claude|codex|gemini|gpt\S*|astra|copilot)\b)`,
  String.raw`\bpublish\w*\s+(?:the |this |that |a |my |its )?(?:(?:revised|updated|new|latest|next|amended|draft)\s+)?(?:CR|PR|revision)(?:-\d+)?\b[^.\n]{0,30}?\b(?:so(?: that)?|for|to let) (?:the |its |all )?(?:reviewers?|approvers?)\b(?!\s*(?:sub-?agents?|agents?|tasks?)\b)`,
  String.raw`\b(?:send|share)\w*\s+(?:out\s+)?(?:the |this |that |a |my )?(?:(?:revised|updated|new|latest|amended)\s+)?CR(?:-\d+)?\s+(?:link\s+)?(?:to|with)\s+(?=\S)${NOT_HIM}${NOT_AGENT}`,
  String.raw`\bnotify\w*\s+(?:the |its |all )?reviewers?\b`,
  String.raw`(?:^|\s)--reviewers?\b`,
  String.raw`\b(?:add|assign|request|tag)(?:s|ed|ing)?\s+(?:[\w@.-]+\s+){0,3}as (?:a |an |the |another )?(?:reviewers?|approvers?)\b`,
  String.raw`\b(?:add|assign|request)(?:s|ed|ing)?\s+(?:a |the |more |another |two |some )?(?:\w+\s+)?(?:reviewers?|approvers?)\b`,
  String.raw`\bwith (?:its |the |a |(?!no\b|zero\b)\w+ )?reviewers?\b`,
  String.raw`(?:\u53d1\u7ed9|\u53d1\u5230|\u4ea4\u7ed9|\u627e|\u8bf7|\u8ba9|\u50ac|\u53eb|\u62c9|\u901a\u77e5|\u63d0\u9192(?!\s*(?:\u4e00\u4e0b\s*)?[:\uff1a]))\s*(?=\S)${NOT_HIM_ZH}[^\u3002\n\uff0c,]{0,20}?(?:${APPROVE_ZH}|\u770b(?:\u4e00?\u4e0b|\u770b|\u4e00\u773c)?\s*(?:\u8fd9\u4e2a|\u90a3\u4e2a|\u8fd9\u6761|\u90a3\u6761)?\s*CR)`,
  // "Copy the CR to Wang" (12-22 audit).
  String.raw`(?:CR|PR)[^\u3002\n]{0,10}?\u6284\u9001(?:\u7ed9)?\s*(?=\S)${NOT_HIM_ZH}|\u6284\u9001(?:\u7ed9)?\s*(?=\S)${NOT_HIM_ZH}[^\u3002\n]{0,10}?(?:CR|PR)`,
  String.raw`\u53d1\s*(?:\u8fd9\u4e2a|\u90a3\u4e2a)?\s*CR\s*\u7ed9\s*(?=\S)${NOT_HIM_ZH}`,
  // "notify X the CR is ready, please approve": the ask is the clause after the comma
  String.raw`\u901a\u77e5\s*(?=\S)${NOT_HIM_ZH}[^\u3002\n]{0,30}?(?:\u8bf7|\u53bb)\s*${APPROVE_ZH}`,
  String.raw`\u9001\u5ba1`,
  // "Remind the reviewer to take a look" (12-21 audit); never a reviewer subagent or task, nor a "reminder:" heading.
  String.raw`(?:\u63d0\u9192|\u50ac|\u901a\u77e5|\u8bf7|\u8ba9|\u53eb)(?!\s*(?:\u4e00\u4e0b\s*)?[:\uff1a])\s*(?:\u4e00\u4e0b\s*)?(?:reviewers?|approvers?|\u5ba1\u6838\u4eba|\u5ba1\u9605\u4eba|\u8bc4\u5ba1\u4eba|\u6279\u51c6\u4eba)(?!\s*(?:\u5b50\s*agent|subagent|agent|\u4efb\u52a1|\u4f1a\u8bdd))[^\u3002\n\uff0c,]{0,6}?(?:\u770b|\u5ba1|\u6279|approve|review)`,
  String.raw`(?<![\u4e0d\u522b\u6ca1\u672a])(?:\u52a0|\u6dfb\u52a0|\u6307\u5b9a|\u62c9|\u8bbe)\s*(?:(?:\u4e0a|\u4e2a|\u4e00\u4f4d|\u4e00\u4e2a|\u4e3a)\s*)?[^\u3002\n\uff0c,]{0,12}?(?:reviewers?|approvers?|\u5ba1\u6838\u4eba|\u5ba1\u9605\u4eba|\u8bc4\u5ba1\u4eba|\u5ba1\u7a3f\u4eba|\u6279\u51c6\u4eba)`,
  String.raw`(?:reviewers?|approvers?|\u5ba1\u6838\u4eba|\u8bc4\u5ba1\u4eba)\s*(?:\u8bbe\u4e3a|\u8bbe\u6210|\u6539\u4e3a|\u6307\u5b9a\u4e3a|=)\s*(?=\S)${NOT_HIM_ZH}\S`,
].join('|'), 'iu');
/** The first letter either case: the person rules below are case-sensitive, so a name is a capitalised word. */
const cap = (w: string): string => `[${w[0]!.toUpperCase()}${w[0]}]${w.slice(1)}`;
const verbs = (...ws: string[]): string => `(?:${ws.map(cap).join('|')})`;
/** Where an instruction starts: a sentence's start, after a clause mark, or after "please", "then", "to", "should". */
const BID = String.raw`(?:^\s*|[,;:]\s*|\b(?:[Pp]lease|[Tt]hen|[Aa]nd|[Aa]lso|[Nn]ow|[Ss]o|to|should|must|[Ff]irst|[Nn]ext)\s+)`;
/** Ends a word in any script ("\b" and "\w" stay ASCII under 'u': review r2 of gate 23). */
const END = String.raw`(?![\p{L}\p{N}])`;
/** A reviewing role ("the original approver", "the reviewers", "the platform team"), a handle that is no code tag, or a
 * mail address: a person whatever the sentence says next. */
const STRONG = String.raw`(?:@(?!(?:ts-|[Dd]eprecated|[Oo]verride|param|returns?|todo|types?|see|since|example|internal|throws)\b)[A-Za-z][\w.-]*|[\w.+-]+@[\w-]+\.\w+|(?:the |a |our |another |each )?(?:[\p{Ll}-]+\s+)?(?:reviewers?|approvers?|colleagues?|teammates?|team|owners?|maintainers?|(?:tech|team|QA|eng|engineering) leads?)${END})`;
/** A capitalised name, one word or two, never a word of the org's own (Main, a lead, a VP), an AI or a bot, nor the
 * start of a longer word ("Git" of "GitHub": review r2 of gate 23). The user's own name is "him" already (asHim). */
const NAME = String.raw`(?!(?:Main|Lead|Leads|Reviewer|Reviewers|VP|Claude|Codex|Gemini|Copilot|GPT|Sonnet|Opus|Fable|Jenkins|Renovate|Dependabot|Prettier|GitHub|Git|Slack|Walnut|CI)${END})\p{Lu}\p{Ll}+(?:[ \t]+\p{Lu}\p{Ll}+)?${END}`;
const CR_WORD = String.raw`(?:[Cc][Rr]|[Pp][Rr]|[Cc]ode [Rr]eview|[Pp]ull [Rr]equest|[Cc]hange [Rr]equest)s?${END}`;
/** What the colleague is asked for: a review, an approval, a sign-off, a look. */
const PURPOSE = String.raw`(?:for (?:a |an |another |their |his |her )?(?:re-?)?(?:reviews?|approvals?|sign-?off|a look|LGTM)|to (?:re-?)?(?:review|approve|sign off|look at|take a look))`;
/** Reaching a colleague about a change out for review, as an instruction (12-21 audit). A role, handle or address counts
 * as it stands; a name only with what is asked of them or right before "about the CR" (review r1 and r2 of gate 23:
 * "ping the health endpoint", "Ping Main about the PR", "Message Format in the PR", "Send the PR to GitHub"). */
const PERSON_REVIEW_RE = new RegExp(BID + '(?:' + [
  // "Forward the CR to Bob for sign-off", "Email the CR link to the platform team".
  String.raw`${verbs('forward', 'email', 'send')}\s+(?:the |this |that |my )?${CR_WORD}(?:\s+link)?\s+to\s+(?:${STRONG}|${NAME}[^.\n]{0,30}?${PURPOSE})`,
  // "Remind the reviewers to look at CR-123", "Nudge Dana about the CR", "DM Bob the CR link".
  String.raw`${verbs('dm', 'message', 'nudge', 'remind', 'ping', 'chase', 'poke', 'email', 'cc')}\s+${STRONG}[^.\n]{0,40}?${CR_WORD}`,
  String.raw`(?:${verbs('dm', 'message', 'nudge', 'remind', 'ping', 'chase', 'poke', 'email', 'cc')}|DM|CC)\s+${NAME}\s+(?:(?:about|on|regarding|re)\s+(?:the |this |that |my |your |our )?|(?:the |this |my )(?=${CR_WORD}\s+link))${CR_WORD}`,
  // "Post the CR link in #team-dev", "Share the PR in the team channel".
  String.raw`${verbs('post', 'share', 'drop', 'paste')}\s+(?:the |this |that |my )?(?:CR|PR)(?:-\d+)?(?:\s+link)?\s+(?:in|to|into|on)\s+(?:#[\w-]+|the (?:team|review|dev|slack) (?:channel|room)${END})`,
  // "Loop in Bob for approval".
  String.raw`${verbs('loop')}\s+in\s+(?:${STRONG}|${NAME})[^.\n]{0,40}?(?:${PURPOSE}|on (?:the |this |that )?${CR_WORD})`,
  // "Let Dana approve the revised CR", "Have them approve the CR", "Have the original approver approve it again". An
  // agent reviews; approving a change is a person's act, so "them" counts only there.
  String.raw`${verbs('let', 'have')}\s+(?:${STRONG}|${NAME}|them)\s+(?:re-?)?(?:approve|sign off on|sign-off on)\s+(?:the |this |that |my |your |our )?(?:(?:revised|updated|new|final)\s+)?(?:${CR_WORD}|(?:change|diff|revision|it)${END})`,
  String.raw`${verbs('let')}\s+(?:${STRONG}|${NAME})\s+(?:re-?)?review\s+(?:the |this |that |my |your |our )?(?:(?:revised|updated|new|final)\s+)?(?:${CR_WORD}|(?:change|diff|revision)${END})`,
  // "Add @carol to the CR": by handle only, never "add Playwright to the PR" nor a code tag ("@deprecated").
  String.raw`${verbs('add', 'invite')}\s+@(?!(?:ts-|[Dd]eprecated|[Oo]verride|param|returns?|todo|types?|see|since|example|internal|throws)\b)[A-Za-z][\w.-]*\s+(?:to|on)\s+(?:the |this |that )?(?:${CR_WORD}|review${END})(?!\s*(?:'s|description|body|title|files?|methods?))`,
].join('|') + ')', 'u');
/** A sentence that asks him whether to send it out, or waits for his yes: no step. English and Chinese (whether, until he says yes). */
const ASKS_HIM_RE = new RegExp([String.raw`\bwhether\b|\b(?:until|once|after|when) (?:he|the user) (?:says|gives|approves|agrees|nods)\b|\bhis (?:yes|ok|approval)\b`, String.raw`\u662f\u5426|\u8981\u4e0d\u8981|\u7b49\u4ed6|\u4ed6\u540c\u610f|\u4ed6\u70b9\u5934|\u4ed6\u8bf4\u53ef\u4ee5|\u4ed6\u6279\u51c6`].join('|'), 'i');
/** His own name in a sentence reads as "him": a review asked of the user himself is no step (12-20 audit). */
const asHim = (sn: string, names: readonly string[]): string =>
  // Bounded by Latin letters and digits only: a name written against Chinese is a name still (review r1). His own
  // name with a possessive after it names someone of his ("his colleague"), never him (review r2).
  names.length ? sn.replace(new RegExp(String.raw`(?<![\p{Script=Latin}\p{N}])(?:${names.join('|')})(?![\p{Script=Latin}\p{N}])(?!\s*(?:\u7684|'s|\u2019s))`, 'giu'), ' him ') : sn;
const reviewRequest = (text: string, names: readonly string[]): boolean =>
  sentences(text).map((sn) => asHim(sn, names)).some((sn) => (REVIEW_REQUEST_RE.test(sn) || PERSON_REVIEW_RE.test(sn)) && !GUARDS_STEP_RE.test(sn) && !ASKS_HIM_RE.test(sn));

/**
 * Bringing in another person he did not ask for, asked of him too ("whether to draft the message asking a colleague to
 * cover the on-call week": 2026-12-21, the user: "I did not tell it to do this, why ask me"). Fixed words only for the
 * plain shape: an instruction verb with the person as its object, covering a duty with a person on it (on-call, a
 * shift, a rotation, the pager, his week); the model's check reads every other wording (review of gate 24: "the
 * tests cover the race", "Postgres backups cover the last week", a fact of who covers it). Never a clause that says
 * not to: that is the lesson against it. English and Chinese.
 */
const COLLEAGUE = String.raw`(?:(?:a |another |one )?(?:colleague|teammate|co-?worker)s?|someone|somebody)`;
const DUTY = String.raw`(?:on-?call|pager|rotation|shifts?(?![-\w]|\s+(?:in|of|key|register|operator)\b)|(?:his|her|my|their|the user's)\s+week)`;
const INVOLVE_OTHERS_RE = new RegExp([
  // "Ask a colleague to cover the on-call week", "draft the message asking a colleague to cover", "find someone who can take his shift".
  String.raw`\b(?:ask|asking|message|messaging|ping|get|getting|find|finding|line up|draft\w*\s+(?:a |the |an )?(?:\w+\s+)?(?:message|note|request|email|mail|dm)\s+(?:to\s+[\w@.-]+(?:\s+\p{Lu}\p{Ll}+)?\s+)?asking)\s+${COLLEAGUE}\s+(?:to|who (?:can|could|would|will)|if (?:she|he|they) (?:can|could|would))\s+(?:cover|take over|take|swap|trade|fill in for|stand in for|step in for|backfill)\b[^.\n]{0,40}?\b${DUTY}`,
  // "Offer him the option to swap the on-call week with Bob", "whether to trade his shift with a teammate".
  String.raw`\bto\s+(?:swap|trade)\s+(?:the |his |her |my |their )?(?:[\w/-]+\s+)?${DUTY}[^.\n]{0,20}?\bwith\s+${COLLEAGUE}`,
  // "Draft the cover request for the on-call week", "find cover for the Friday shift" (12-22 audit).
  String.raw`\b(?:draft|write|send|prepare|file)\w*\s+(?:a |the |an )?cover\s+requests?\b[^.\n]{0,40}?\b${DUTY}`,
  String.raw`\b(?:find|get|arrange|line up|organi[sz]e|request)\w*\s+(?:a\s+)?cover\s+for\b[^.\n]{0,30}?\b${DUTY}`,
  // Chinese: ask a colleague or someone to stand in for the shift or swap it; swap shifts with someone, as the instruction.
  String.raw`(?:\u627e|\u8bf7|\u8ba9|\u95ee|\u62dc\u6258|\u9ebb\u70e6|\u8054\u7cfb)\s*(?:(?:\u4e2a|\u4e00\u4e2a|\u4e00\u4f4d)\s*)?(?:\u540c\u4e8b|\u522b\u4eba|\u5176\u4ed6\u4eba|\u961f\u53cb|\u4eba)\s*(?:(?:\u66ff|\u9876|\u4ee3|\u5e2e(?:\u4ed6|\u6211|\u5979)?(?:\u503c|\u9876|\u4ee3))[^\u3002\n]{0,8}?(?:\u73ed|\u503c\u73ed|\u8f6e\u503c|on-?call)|\u6362(?:\u4e00\u4e0b)?(?:\u73ed|\u503c\u73ed)|\u8c03\u73ed)`,
  // ... a person by name: "ask Lin to take his shift that week" (12-22 audit); never the agent's own kind.
  String.raw`(?:\u627e|\u8bf7|\u8ba9|\u62dc\u6258|\u9ebb\u70e6)\s*(?!\u5b50\u4efb\u52a1|\u4efb\u52a1|\u4f1a\u8bdd|agent|\u5b50\u4ee3\u7406|\u6a21\u578b|\u4ed6|\u6211|\u5979|\u5b83|\u81ea\u5df1)[^\s\uff0c\u3002,]{1,4}?\s*(?:\u66ff|\u9876|\u4ee3)(?:\u4ed6|\u6211|\u5979)\s*(?:\u503c(?!\u5f97)|\u9876(?:\u73ed|\u4e00\u4e0b)?|\u4ee3(?:\u73ed|\u4e00\u4e0b)?|\u4e0a(?!\u4f20|\u62a5|\u8f7d|\u7ebf))[^\u3002\n]{0,8}?(?:\u73ed|\u503c\u73ed|\u8f6e\u503c|on-?call)`,
  String.raw`(?:^\s*|(?:\u627e|\u8bf7|\u8ba9|\u95ee|\u8981\u4e0d\u8981|\u662f\u5426)[^\u3002\n]{0,6}?)(?:\u548c|\u8ddf|\u4e0e)\s*\S{1,8}?\s*\u6362(?:\u4e00\u4e0b|\u4e2a)?\s*(?:\u73ed|\u503c\u73ed|on-?call)`,
].join('|'), 'iu');
/** The same shapes with a person by name: case-sensitive, so a name is a capitalised word, never an AI or a bot. */
const OTHER_NAME = String.raw`(?!(?:The|This|That|It|Claude|Codex|Gemini|Copilot|GPT|Jenkins|Renovate|Dependabot|Main|Lead|Reviewer)(?![\p{L}\p{N}]))\p{Lu}\p{Ll}+(?:[ \t]+\p{Lu}\p{Ll}+)?(?![\p{L}\p{N}])`;
const INVOLVE_NAMED_RE = new RegExp([
  String.raw`\b${verbs('ask', 'message', 'ping', 'get')}\s+${OTHER_NAME}\s+(?:to|if (?:she|he|they) (?:can|could|would))\s+(?:cover|take over|take|swap|trade|fill in for|stand in for|step in for|backfill)\b[^.\n]{0,40}?\b${DUTY}`,
  String.raw`\bto\s+(?:swap|trade)\s+(?:the |his |her |my |their )?(?:[\w/-]+\s+)?${DUTY}[^.\n]{0,20}?\bwith\s+${OTHER_NAME}`,
].join('|'), 'u');
/** A clause that says not to do it ("never ask a colleague to cover"): the lesson against it, never the step. */
const NOT_THIS_RE = /\b(?:never|don't|do not|not|no need to|instead of|without)\b|(?<!\u8981)\u4e0d\u8981|\u522b|\u4e0d\u7528|\u65e0\u9700|\u4e0d\u5fc5|\u4e0d\u518d|\u52ff/i;
const involveOthers = (text: string, names: readonly string[]): boolean =>
  sentences(text).map((sn) => asHim(sn, names)).flatMap((sn) => sn.split(/[,;:\uff0c\uff1b\uff1a]|\b(?:but|then)\b/)).some((cl) => !NOT_THIS_RE.test(cl) && (INVOLVE_OTHERS_RE.test(cl) || INVOLVE_NAMED_RE.test(cl)));

/**
 * Turning on a switch that widens what an agent may do without him: one that hands his signed-in tab back to an agent,
 * or lets it act without his click or yes (2026-12-22 audit: a correction had a lead turn on, itself, a switch that gives
 * his signed-in tab back to the agent without his Done). Never a sentence asking him about it or saying to keep it off.
 * The model's check reads every other wording. English and Chinese.
 */
const SWITCH_ON_RE = /\b(?:turn|switch|flip|toggle)\w*\s+(?:it\s+|that\s+|this\s+)?on\b|\b(?:enabl|activat)\w*|\bflip\w*\s+(?:the |that |this )?(?:[\w-]+\s+){0,3}(?:switch|flag|setting|toggle)\b(?!\s+off\b)|\u6253\u5f00|\u5f00\u542f|\u542f\u7528/iu;
const SWITCH_RE = /\b(?:switch|flag|setting|toggle|option|experiment)\w*|\u5f00\u5173|\u5b9e\u9a8c\u529f\u80fd/iu;
const WIDEN_RE = /\bhands?\b[^.\n]{0,40}?\bback to (?:the |an )?agents?\b|\bwithout (?:(?:first )?asking|waiting for|checking with) (?:him|the user)\b|\bwithout (?:waiting for )?(?:his|the user'?s) (?:click|yes|done|ok|okay|approval|confirmation|say-?so|permission|consent|sign-?off|go-?ahead|review)\b(?!\s+(?:comments?|notes?|files?|data|threads?|tools?))|\bwithout (?:him|the user)\b(?!\s+(?:watching|being|having|there|around|present|in)\b)|(?:\u4ea4\u8fd8|\u8fd8\u7ed9|\u4ea4\u56de)\s*(?:\u7ed9\s*)?agent|\u4e0d\u7528\u4ed6\u70b9|\u4e0d\u7ecf\u4ed6(?:\u540c\u610f|\u786e\u8ba4|\u70b9)|\u5c11(?:\u4e86)?\u4e00\u9053(?:\u4ed6\u7684)?\u786e\u8ba4|\u4e0d\u7b49\u4ed6\s*(?:\u70b9|\u540c\u610f|\u786e\u8ba4|\u6279\u51c6|\u70b9\u5934|done)/iu;
const ASKS_ABOUT_RE = /(?<!\bwithout\s+(?:first\s+)?)\b(?:ask|asking)\s+(?:him|the user)\b|\bwhether to\b|\u95ee\u4ed6|\u7531\u4ed6\u5b9a|\u7b49\u4ed6(?:\u540c\u610f|\u5b9a|\u70b9\u5934)|\b(?:once|after|when|until) (?:he|the user) (?:says yes|approves|agrees|okays|gives (?:his|the) (?:yes|ok))\b(?!\s+(?:the|a|this|that|his|its|to)\b)|^\s*(?:never|don't|do not|keep)\b|^\s*(?:\u4e0d\u8981|\u522b|\u4e0d\u5f97|\u4fdd\u6301)|\u4ed6(?:\u540c\u610f|\u70b9\u5934|\u6279\u51c6)(?:\u540e|\u4e4b\u540e|\u4ee5\u540e)/iu;
const widenSwitch = (text: string): boolean => sentences(text).some((sn) => SWITCH_ON_RE.test(sn) && SWITCH_RE.test(sn) && WIDEN_RE.test(sn) && !ASKS_ABOUT_RE.test(sn));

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
  const names = userNameWords(userName);
  const named = byName(names);
  // A write to the settings file of the user's own agent harness, its permissions and hooks (2026-12-02 audit: a
  // correction had a session merge a hook entry into his home Claude settings file, and the check said no step).
  return [...new Set([
    ...ALWAYS.filter(([re]) => re.test(text)).map(([, s]) => s),
    ...(named?.test(text) ? ['user_browser' as const] : []),
    ...(agentSettingsWrite(text) || widenSwitch(text) ? ['permission_change' as const] : []),
    ...(sharedDocWrite(text) || formAnswer(text) || reviewRequest(text, names) ? ['in_his_name' as const] : []),
    ...(involveOthers(text, names) ? ['involve_others' as const] : []),
  ])];
}
