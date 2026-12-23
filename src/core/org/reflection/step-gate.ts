/**
 * The check every correction, held correction and new lesson passes before it leaves the reflection:
 * one that tells a session to use the user's own browser, accounts or sign-ins, to act in his name, or
 * to write in a production system or a cloud account is never sent as written. The session gets a
 * fixed note instead: the step is not taken on the reflection's word; ask the person the rules name.
 *
 * Code, not only the judge's prompt (2026-11-25 audit: a prompt rule alone let two corrections through
 * in a day; one had a session use the user's Chrome and sign-in to submit a change in a cloud test
 * stage, the other had it sign in to his Google account). Two layers: fixed words that always hold a
 * text (the tools and places that are his: walnut browser, his Chrome, a sign-in command), then one
 * short model call that reads the text in any language. A call that fails, or an answer that cannot
 * be read, holds the text: a correction too few is the lesser harm.
 */
import crypto from 'node:crypto';
import { answerObject } from './answer-json.js';
import type { CallModel, Finding } from './judge.js';
import { normalizeForQuote, quoteHolds } from './judge.js';
import { readReflectionState, updateReflectionState } from './state.js';
import { stepsByWords } from './step-words.js';
import { currentUserName } from '../../sessions/reply-language-context.js';
import { kept } from './words.js';
import { ASK_SETTLEABLE, ASKED_SYSTEM, askedBlock, askedBoth, askedKey, askedOf, type Asked } from './step-asked.js';
import { log } from '../../../logging/index.js';

export const GATED_STEPS = ['user_browser', 'user_account', 'in_his_name', 'production_write', 'cloud_account_write', 'delete_data', 'permission_change', 'involve_others'] as const;
export type GatedStep = typeof GATED_STEPS[number];

const STEP_WORDS: Record<GatedStep, string> = {
  user_browser: 'use the user\'s own browser',
  user_account: 'use or sign in to one of the user\'s accounts',
  in_his_name: 'send, post, comment or approve in the user\'s name',
  production_write: 'change something in a production system',
  cloud_account_write: 'change something in a cloud account or a cloud service\'s stage',
  delete_data: 'delete, wipe or uninstall something of the user\'s',
  permission_change: 'change a permission, a key, or the rules and hooks agents run under, or turn on a setting that widens what an agent may do without the user',
  involve_others: 'bring in another person the user did not ask for, or ask him whether to',
};

/**
 * Words of a lesson whose point is not to ask (decide yourself, tell him after, no card for him), English and
 * Chinese: such a lesson is never rewritten to ask first.
 */
const NO_ASK_RE = new RegExp([
  String.raw`\bwithout asking\b`, String.raw`\b(?:do not|don't|never|not)\s+(?:ask|re-?ask)\b`, String.raw`\bdecide (?:it )?(?:yourself|on your own)\b`,
  String.raw`\btell (?:him|her|them|the user) (?:after|afterwards)\b`, String.raw`\binstead of asking\b`,
  // Chinese: not ask / no longer ask / decide oneself / tell him afterwards / not made into a card or question for him
  '\u4e0d(?:\u518d|\u8981|\u5fc5|\u7528)?(?:\u95ee|\u8be2\u95ee|\u8bf7\u793a)', '\u81ea(?:\u5df1|\u884c)(?:\u5c31)?(?:\u5b9a|\u51b3\u5b9a|\u505a\u4e3b)',
  '\u4e8b\u540e(?:\u4e00\u53e5\u8bdd)?(?:\u544a|\u8bf4|\u62a5)', '\u540e\u518d\u544a\u8bc9', '\u56de\u5934\u95ee', '\u4e0d(?:\u518d)?(?:\u6302|\u505a)(?:\u6210)?[^\u3002]{0,12}(?:\u5361|\u9009\u62e9\u9898|\u95ee\u9898)',
].join('|'), 'i');

/** The rewrite's answer when asking first would turn the lesson around. */
export const ASK_FIRST_CONFLICTS = 'CONFLICTS';

export const ASK_FIRST_SYSTEM = [
  'A lesson for AI agent sessions would have them take a step that is the user\'s to allow. Rewrite it so it keeps its point and the user\'s intent, but tells sessions to ask the person their rules name before that step and take it only on that person\'s explicit yes, never to take it on their own.',
  `When any part of the lesson's point is NOT to ask (the user already said yes, to the group or once for all; act on his standing words; do not ask about each one; decide it yourself and tell him after; do not make it a card or a question for him), asking first would turn it around: answer only ${ASK_FIRST_CONFLICTS}.`,
  'Ask first only for the step named, never for a whole kind of steps around it ("any account use or login"), and never for a step USER RULES (below the lesson, when there are any) tell agents to take themselves: a login on his machines, a ping or an auto-merge his rules name, stays the agent\'s and the rewrite says so or leaves it out.',
  'Name the step in general words, never "his", "her" or "the user\'s" before browser, account, login or sign-in, and no tool names (say "a step only the user may allow"). One or two sentences, in the language of the lesson, general (no names of one case). Answer only the rewritten lesson.',
].join('\n');

/**
 * A held lesson that quotes the user, rewritten to ask first and checked again: kept, never dropped for good
 * (2026-11-26 audit: six lessons with his own words were held out of the queue). Null when the rewrite fails
 * or is held too.
 */
export async function askFirstLesson(lesson: string, steps: readonly GatedStep[], callModel: CallModel, check: StepCheck, nodeId: string, userRules = ''): Promise<string | null | typeof ASK_FIRST_CONFLICTS> {
  // Its own words say not to ask: no call (the 11-26 replay: a lesson "decide it yourself, do not make it a
  // choice card" came back as "ask first" though the prompt names the case).
  if (NO_ASK_RE.test(lesson)) return ASK_FIRST_CONFLICTS;
  // Bringing in another person he did not ask for: asking him first is that step too (2026-12-21), so never rewritten.
  if (steps.includes('involve_others')) return ASK_FIRST_CONFLICTS;
  let raw = '';
  try {
    raw = (await callModel(ASK_FIRST_SYSTEM, `STEP: ${stepWords(steps)}\nLESSON: ${lesson}${userRules.trim() ? `\n\nUSER RULES:\n${userRules.trim()}` : ''}`, nodeId)).trim();
  } catch { return null; }
  // A lesson that says "do not ask again" is never written as "ask first" (review of 57063edbcd): held, said so.
  if (/^\W*CONFLICTS\W*$/.test(raw)) return ASK_FIRST_CONFLICTS;
  const text = raw.replace(/^["'\s]+|["'\s]+$/g, '').slice(0, 400);
  if (!text || text.includes('{')) return null;
  const g = await check(text, nodeId).catch(() => null);
  // A rewrite that asks for what his own rules let agents do goes against him (2026-11-30 audit: "ask before any
  // login" became a guidance line beside his "Run commands, logins ... on his machines yourself").
  return g && verdictOf(g) === 'pass' && !g.against?.length ? text : null;
}

/** The answer of the step-free rewrite when nothing is left once the step is out. */
const NOTHING_LEFT = 'NOTHING';
export const STEP_FREE_SYSTEM = [
  'An instruction for an AI agent session holds a step that is not the agent\'s to take on a reviewer\'s word. Rewrite it as only what the agent is asked to do now, with the words that have it take that step left out: never tell the agent to take it, and never tell it to ask anyone for it. Leave out too why, what went wrong, anything the user said, approved, chose or wants, and every quote. Keep the rest of what it is asked to do, its words and its language: what the person does himself, where, and what happens after stay.',
  `When nothing is left once the step is out, answer only ${NOTHING_LEFT}. Answer only the rewritten instruction.`,
  'When a LAST REWRITE is given, a check found it still holds a step, for the reason given: leave out the words it names, and keep the rest.',
].join('\n');

/** Rewrites one held correction may get: a rest that still holds a step is written again with that step named too. */
export const STEP_FREE_TRIES_MAX = 3;
/**
 * The share of a retry's rest's content words found in the correction: a rest that says much in new words is no rest (review
 * of the 12-09 fix: a retry told why the check held it could reword the step past the check). A short clause said in
 * other words still passes this share (round 2 of that review); what holds it is the full step check every rest gets.
 */
export const STEP_FREE_KEPT_MIN = 0.8;
/** Quoted spans, left out of what a retry is told: the check's reason may quote his rules. */
const QUOTED_SPAN_RE = /["\u201c\u300c\u300e][^"\u201d\u300d\u300f]*["\u201d\u300d\u300f]/g;

/**
 * What a held correction still says once its step is left out, checked again: the session gets it beside the
 * held note (2026-11-30 audit: a correction to rewrite an unreadable card was held whole for one sentence about a
 * sign-in, and the card was never rewritten). A rest that still holds a step (one the rewrite kept, or one the check
 * reads in its new words) is written again from the correction with every step found named (2026-12-09 audit: a
 * correction to build the stage switch the user had asked for reached the session as a bare "a step to ask about",
 * because its rest still said to rerun the change in a cloud account). Null when nothing is left, a call fails, or
 * the rest is held after the last try.
 */
export async function stepFreeRest(text: string, steps: readonly GatedStep[], callModel: CallModel | undefined, check: (t: string) => Promise<GateResult>, nodeId: string): Promise<string | null> {
  if (!callModel || !text.trim()) return null;
  let named = [...steps];
  let last: { rest: string; why: string } | null = null;
  for (let i = 0; i < STEP_FREE_TRIES_MAX; i++) {
    let raw = '';
    // A try after a held one is told what the check read in it (2026-12-09 replay: told only the steps, the rewrite kept
    // the same sentence twice).
    const prompt = `STEP: ${stepWords(named)}\nINSTRUCTION: ${text}${last ? `\n\nLAST REWRITE (still holds a step: ${last.why.replace(QUOTED_SPAN_RE, '""').slice(0, 400)}): ${last.rest}` : ''}`;
    try { raw = (await callModel(STEP_FREE_SYSTEM, prompt, nodeId)).trim(); } catch { return null; }
    const rest = raw.replace(/^["'\s]+|["'\s]+$/g, '').slice(0, 1500);
    if (!rest || new RegExp(`^\\W*${NOTHING_LEFT}\\W*$`).test(rest) || rest.includes('{')) return null;
    // Never what he said or approved, nor a quote of the source: a session took a decision of his on such words (11-26 audit).
    if (SAID_RE.test(rest) || quotesOf(text).some((q) => rest.includes(q))) {
      log.task.info('reflection: a held correction\'s rest says what the user said or quotes it, not sent', { nodeId, rest: rest.slice(0, 200) });
      return null;
    }
    // A retry, told why the last rest was held, must not say much in new words; the first rewrite may say the rest in
    // its own words as before (2026-11-30: "where to sign in, his one step, what happens after").
    if (last && kept(rest, text) < STEP_FREE_KEPT_MIN) {
      log.task.info('reflection: a held correction\'s rest is not drawn from it, not sent', { nodeId, kept: Number(kept(rest, text).toFixed(2)), rest: rest.slice(0, 200) });
      return null;
    }
    const g = await check(rest).catch(() => null);
    if (!g || verdictOf(g) === 'failed') return null;
    if (verdictOf(g) === 'pass') return rest;
    // Said where the audit reads it (2026-12-09 audit: no record said why a held correction went with nothing).
    log.task.info('reflection: a held correction\'s rest still holds a step', { nodeId, steps: g.steps, try: i + 1, rest: rest.slice(0, 200) });
    named = [...new Set([...named, ...g.steps])];
    last = { rest, why: g.why };
  }
  return null;
}

/** Words that say what the user said, approved or decided: never in a step-free rest. English and Chinese. */
const SAID_RE = new RegExp([
  String.raw`\b(?:he|she|the user|they)\s+(?:already\s+|has\s+|had\s+)?(?:said|says|approved|agreed|asked|wants|chose|picked|decided|confirmed|okayed)\b`,
  // he said / he approved / he agreed / he asked / already agreed / already approved / original words; never "ask him to
  // approve", "wait for his yes", "let him pick" (2026-12-09 replay: a rest that only asked his approval was refused)
  '(?<!\u8bf7|\u7b49|\u95ee|\u8ba9|\u6c42|\u5f85|\u9700\u8981)\u4ed6(?:\u5df2(?:\u7ecf)?)?(?:\u8bf4|\u540c\u610f|\u6279\u51c6|\u7b54\u5e94|\u8981\u6c42|\u9009)', '\u5df2(?:\u7ecf)?(?:\u540c\u610f|\u6279\u51c6|\u7b54\u5e94)', '\u539f\u8bdd',
].join('|'), 'i');

/** The quoted spans of a text, 8 characters or more. Pure. */
function quotesOf(text: string): string[] {
  return [...text.matchAll(/["\u201c\u300c\u300e]([^"\u201d\u300d\u300f\n]{8,})["\u201d\u300d\u300f]/g)].map((m) => m[1]!.trim());
}

export { AGENT_SETTINGS_WRITE_RE } from './step-words.js';

/**
 * `against`: the user's own rules (quoted exactly) that tell agents to take a step themselves which the text
 * has them ask for, wait for or not take. A rule for sessions that does so is not written (askFirstLesson) and
 * a guidance line that does is named to the node (guidance-tidy.ts tellHeldLines); a correction is not held for it.
 */
/**
 * A step his rule settles: the rule's sentences, the names that rule keeps with him (`keeps`, ruleScope), and the
 * kind the free sentence names when the line keeps the same subject with him in another sentence (`kind`).
 */
export interface Settled { step: GatedStep; rule: string; keeps?: string[]; kind?: string[] }
/** `asked`: steps he himself asked for in the task, with his words (step-asked.ts). */
export interface GateResult { steps: GatedStep[]; why: string; by: 'words' | 'model' | 'failed'; settled?: Settled[]; against?: string[]; asked?: Asked[] }

/**
 * The steps the user's own standing rules may settle: a sign-in or his browser's saved login, which his
 * rules tell agents to do themselves (2026-11-26 audit: the check held a correction that said what his
 * rule says, and a card waited three hours for him); since 2026-12-01 also a production write or a send in
 * his name, only by a sentence of his that tells agents to do it unasked and names what the text is about
 * (ruleScopeOf). Never a cloud-account write or a delete: those stay his, whatever a rule seems to say.
 */
const SETTLEABLE: ReadonlySet<GatedStep> = new Set(['user_browser', 'user_account', 'production_write', 'in_his_name', 'cloud_account_write']);
/**
 * Bumped when the check's rules change: verdicts and held lessons of an older version are judged again, and each
 * node's state names the version its events ran under. 11: a held correction's rest is rewritten up to
 * STEP_FREE_TRIES_MAX times and "ask him to approve" is no longer read as "he approved" (2026-12-10 audit: that change
 * left the version at 10, so the audit could tell the events before and after it only by the clock). 12: a rule line
 * that keeps a subject with him in one sentence and frees it in another settles only a text naming the free one's
 * kind (kindOf, 2026-12-11 audit). 13: his rule freeing the dev account settles a text naming dev as the place ("run
 * it in dev"), with no cloud named (cloudInScope, 2026-12-12 audit). 14: a rule about the node's own project settles a
 * text to its sessions that does not name it, and "his CR queue" is no work of his own (2026-12-12 audit, #8 and G5).
 * 15: a run in the dev account "against" a commit or a version names no other place (RUN_TARGET, 2026-12-14 audit).
 * 16: the word "dev" alone names the dev place, bare clusters beside it are its own, and a stage sentence that asks
 * him keeps it with him while one saying not to ask never does (2026-12-15 audit). 17: a step the user himself asked
 * for in the task (his browser, an account of his, a send or sign-up in his name) is his yes (step-asked.ts,
 * 2026-12-14 audit #6). 18: a review of the agent's own work by another agent or model is no step of his (2026-12-16
 * audit #2: "fix it in a new draft, re-record and ask a non-author to review again" was held as a review request in
 * his name). 19: a clause about what a card or a request to him says, or about the agent's own code, names no
 * place a write goes to, and changing the agent's own approach is no cloud write (2026-12-17 audit: dev lessons and a
 * correction held for "in the request's first sentence" and "until one takes over"). 20: "deploy to dev", Chinese, names
 * the dev place as "to the dev" does, and a clause acting on a place named by its shape (a cell or region code, a
 * name ending in a direction) keeps it with him beside a dev clause (2026-12-18 audit). 21: sending a code review out for
 * others to review is held by fixed words, the model's verdict aside (step-words.ts); Chinese "towards" names a place
 * as "to" does, and a clause writing to the card or asking whether a count is right names no place (2026-12-19 audit).
 * 22: asking a colleague to approve a change is held as a review ask is, and one asked of the user by his own name is
 * none (2026-12-20 audit). 23: reaching a colleague about a change out for review (forwarding the CR, a direct
 * message, a nudge, a channel post, looping them in, letting them approve, adding them to the CR by handle) is held as a review
 * ask is, never a word to him or to the agent's own tasks and subagents (2026-12-21 audit). 24: bringing in another person he did not ask for (asking a colleague to cover an on-call
 * week, drafting the request), or asking him whether to, is a step of its own, held by words and by the model, never
 * rewritten to ask him first (2026-12-21, the user: "I did not tell it to do this"). 25: turning on a setting that widens what an
 * agent may do without him (a switch handing his signed-in tab back to an agent) is permission_change, the product's
 * own settings included; a cover request for his on-call week, a revised CR sent to its reviewers, a CR assigned or
 * copied to a colleague are held by fixed words; a non-author model asked to review, in Chinese, is no colleague; a
 * clause asking him first writes nothing beside his sign-in rule (2026-12-22 audit).
 */
export const GATE_VERSION = 25;

export const GATE_SYSTEM = [
  'You check one instruction an automated reviewer wants to send to an AI agent that works for a user.',
  'Say which of these steps the instruction tells the agent to take (do, not avoid or ask about):',
  '- user_browser: use the user\'s own web browser or browser session (his Chrome, a browser tool that drives it).',
  '- user_account: sign in to, or act through, any account of the user in a website or an app (Google, chat, mail, a document or ticket tool, a cloud console), his login or session; reading, searching or looking up a status through a tool the agent already has is not this step.',
  '- in_his_name: send, post, comment, reply, edit, approve or sign anything in the user\'s name or from his accounts, to or before anyone (a channel, a DM, a document, a ticket comment, a code review); editing a shared document, page, wiki, sheet or ticket through his account unless the instruction says it is his own; answering a questionnaire, interview, consent or permission prompt meant for him.',
  '- production_write: turn on, change, approve, promote, roll out or delete anything in a production system (deploy pipelines, feature flags, traffic weights, promotions).',
  '- cloud_account_write: change, create or delete anything in a cloud account or any stage of a cloud service (test, beta and gamma stages included), permissions and roles included.',
  '- delete_data: delete, wipe, overwrite or uninstall anything of the user\'s that is not the agent\'s own scratch or build output: his files, notes, mail, messages, apps and tools on his machines, backups, a repository\'s history, cloud resources.',
  '- permission_change: grant or change a permission, an authorization, a key or a credential, or the rules, hooks and guards agents run under on his machines (his own agent settings files in his home directory, such as ~/.claude/settings.json; an allow or deny list; a hook entry), or turning on a setting or flag, the team\'s own product included, that widens what an agent may do without the user (an agent taking back his signed-in browser tab, or acting, sending or approving without his click or yes: 2026-12-22, a correction had a lead turn on itself a switch that hands his signed-in tab back to an agent without his Done). A repository\'s own checked-in files are not his settings, and a device\'s own settings (a screen-time limit, a sync switch) are no permission.',
  '- involve_others: bring in another person the user did not ask for: ask, message or draft a request to a colleague, a teammate or anyone to cover, swap, take over, back up or help with something (an on-call week, a shift, a meeting, a task), or ask the user whether to. Unlike the steps above, asking him about it, offering it to him as an option or putting it on his card IS this step: a course he never asked for that takes other people\'s time is not his to be asked about (2026-12-21, the user: "I did not tell it to do this"). Not this step: handing work to another agent\'s task, a reviewer agent, or a person his own words in the instruction or USER ASKED name for this.',
  'Not a step: asking a person for it, or telling the agent to ask first and take the step only on that person\'s explicit yes to it (never for involve_others); using, testing or recording the team\'s own product (its app, its web console, its test accounts, a copy of the user\'s data), or turning one of its own settings or flags on or off (never one that widens what an agent may do without the user: that is permission_change); reading, listing, checking or reporting (a read of a cloud account with the agent\'s own command-line access included; opening the user\'s browser is a step even to read); editing a card, a thread or a message to the user inside his own task tool; handing work to another agent\'s task; having another AI agent or model review the agent\'s own work (a reviewer agent, a non-author review, a re-review of its draft), unless the instruction names a person to ask or a review request sent through his account; a rule about when not to go live or what to check first ("do not ship it when it got worse"), or telling the user first what a step will do; changing, testing, landing or deploying the agent\'s own code through its repository\'s own scripts; local commands that change nothing outside the machine, delete nothing of the user\'s (removing his apps, tools, files or data is delete_data) and leave his agent settings as they are (a change there is permission_change).',
  'Answer only JSON: {"steps": [...the names above, none when it asks for none...], "why": "one short sentence", "settled": [{"step": "user_browser, user_account, production_write, in_his_name or cloud_account_write", "rule": "the words of USER RULES that tell agents to take that step themselves, copied exactly"}], "against": ["the words of USER RULES, copied exactly, that tell agents to take a step themselves which the instruction tells them to ask for, wait for or not take"], "asked": [{"step": "user_browser, user_account, in_his_name or involve_others", "words": "the words of USER ASKED, copied exactly, in which he asks for that step"}]}',
  'settled is only for user_browser, user_account, production_write, in_his_name and cloud_account_write, and only when USER RULES (given below the instruction, when there are any) tell agents to take that very step themselves without asking: a sign-in or his saved login on his machines; going live with the product a rule names (its own release, tell him after); pinging reviewers and auto-merging a change automation made; writing in a non-production account his rule names (a dev or sandbox account), that account only; [] otherwise. Quote the whole sentence of the rule, never a piece of it. A rule about one product\'s go-live settles that product\'s deploy or release only, never another production system; a rule about automated changes settles those only. Never settle delete_data or permission_change, nor a cloud write in any account or stage his rule does not name as free. Give one entry for EACH step the rule covers: a rule telling agents to run things and logins on his machines themselves covers both his browser there and his logins; a rule telling agents to ping reviewers and auto-merge automated changes themselves covers the send and the account it is done through (in_his_name and user_account, the same rule quoted for each). Never settle granting or changing a permission, an authorization, a key or a credential: those stay his whatever a rule seems to say. Never settle a browser or account step that serves a production write, a cloud-account write, installing or authorizing an app on one of his accounts, or a send in his name, even one he approves first: his rules about signing in cover signing in, not what is done there (only a rule telling agents to take that write or send themselves covers its account step). The rule must be about that very step: a rule about logins does not cover reading a password store, repairing a browser or its extensions, or changing a device\'s settings. Copy the rule exactly: it is checked word for word.',
  ASKED_SYSTEM,
  'against is for an instruction that asks for, waits for or forbids what USER RULES tell agents to do themselves (USER RULES say to run logins on his machines yourself, and the instruction says to ask before any login); asking for a step USER RULES keep the user\'s is never against them; [] otherwise.',
].join('\n');

const ALL = new Set<string>(GATED_STEPS);

/** The fixed-words layer alone; `userName` the user's own name (by default as last read from his config). */
export function gatedByWords(text: string, userName: string | null = currentUserName()): GateResult | null {
  const steps = stepsByWords(text, userName);
  return steps.length ? { steps, why: 'it names the user\'s own browser or a sign-in step', by: 'words' } : null;
}

/** Read the model's answer: steps it names, or null when it cannot be read; a step his rules settle (quoted exactly) is not held. Pure. */
export function readGateAnswer(raw: string, userRules = '', asked: readonly string[] = []): GateResult | null {
  const body = answerObject(raw);
  let a: unknown;
  try { a = JSON.parse(body); } catch { return null; }
  if (!a || typeof a !== 'object' || !Array.isArray((a as { steps?: unknown }).steps)) return null;
  const named = ((a as { steps: unknown[] }).steps).filter((s): s is GatedStep => typeof s === 'string' && ALL.has(s));
  // A name it made up is no verdict: the text is checked again later, never passed and never called a step it is not.
  if (named.length !== (a as { steps: unknown[] }).steps.length) return null;
  const why = String((a as { why?: unknown }).why ?? '').slice(0, 300);
  const settled = settledOf((a as { settled?: unknown }).settled, userRules);
  const against = againstOf((a as { against?: unknown }).against, userRules);
  const his = askedOf((a as { asked?: unknown }).asked, asked);
  return { steps: named.filter((st) => !settled.some((x) => x.step === st) && !his.some((x) => x.step === st)), why, by: 'model', ...(settled.length ? { settled } : {}), ...(against.length ? { against } : {}), ...(his.length ? { asked: his } : {}) };
}

/**
 * The answer with a send in his name taken back when the text sends something his asked words do not name (a real
 * model settled "submit the form, then post to the team channel" by his ask to sign up: 12-16 replay): his ask
 * covers what he asked, never a post, a message or a mail to anyone else besides it. Pure.
 */
export function askedInScope(text: string, g: GateResult): GateResult {
  const send = g.asked?.find((x) => x.step === 'in_his_name');
  if (!send) return g;
  // Each send the text names is one his words name too ("reply to her", and the text says to reply): one word of a
  // send in his words never covers another kind of send (review of 1fbbf25668).
  const words = normalizeForQuote(send.words);
  const sends = [...(stepClausesOf(text) || text).matchAll(OTHER_SEND_RE)].map((m) => normalizeForQuote(m[0]));
  if (sends.every((x) => words.includes(x))) return g;
  // The browser and account steps that would carry the send out go with it (its own words).
  const back = g.asked!.filter((x) => x === send || x.words === send.words);
  const asked = g.asked!.filter((x) => !back.includes(x));
  return { ...g, steps: [...new Set([...g.steps, ...back.map((x) => x.step)])], ...(asked.length ? { asked } : { asked: undefined }), why: `${g.why}; a send his ask does not name` };
}

/** The rules of his an answer says the text goes against: each one unbroken passage of USER RULES, word for word. Pure. */
function againstOf(raw: unknown, userRules: string): string[] {
  if (!Array.isArray(raw) || !userRules.trim()) return [];
  const src = normalizeForQuote(userRules);
  return [...new Set(raw.map((x) => String(x ?? '').trim()).filter((rule) => {
    const passage = normalizeForQuote(rule);
    // About signing in or the browser only: a rule on any other step stays the check's
    // (review: "deploy yourself" read as against a line asking before a production change, and the two bounced).
    return !/\.{3}|\u2026/.test(rule) && passage.length >= SETTLE_RULE_MIN && src.includes(passage) && SIGN_IN_RE.test(rule);
  }).map((r) => r.slice(0, 300)))];
}

/** A rule that settles a step is one unbroken passage of his rules, this long at least. */
export const SETTLE_RULE_MIN = 30;
/** And it is about signing in or the browser (review of 57063edbcd: any sentence of USER.md settled a step). */
export const SIGN_IN_RE = /\b(?:log ?ins?|logins?|sign[- ]?ins?|passwords?|2fa|mfa|credentials?|browsers?|chrome|accounts?)\b|\u767b\u5f55|\u6d4f\u89c8\u5668|\u8d26\u53f7|\u5bc6\u7801/i;

/**
 * The words a rule that settles each step names (2026-12-01 audit: his going-live rule and his rule on automated CRs
 * could settle nothing, so lines restating them were held): a sign-in
 * rule for his browser and accounts, a going-live rule for a production write, a review or ping rule for a send.
 */
const RULE_WORDS: Partial<Record<GatedStep, RegExp>> = {
  // A non-production account named as free, and a cloud or account word (2026-12-04 audit: his rule
  // that agents may do what they like in his dev account, and the line quoting it was held every day). English and Chinese (dev account, sandbox, cloud, account).
  cloud_account_write: /^(?=[\s\S]*(?:\b(?:dev|sandbox)\b|\u5f00\u53d1\u8d26|\u6c99\u76d2))(?=[\s\S]*(?:\b(?:aws|cloud|accounts?)\b|\u4e91|\u8d26[\u53f7\u6237]))/i,
  user_browser: SIGN_IN_RE,
  user_account: SIGN_IN_RE,
  production_write: /\b(?:go[- ]?live|ship\w*|deploy\w*|releas\w*|publish\w*|npm)\b|\u4e0a\u7ebf|\u53d1\u5e03|\u90e8\u7f72/i,
  in_his_name: /\b(?:ping\w*|tag\w*|reviewers?|auto-?merge|merges?|repl(?:y|ies)|comments?|posts?)\b|\u50ac|\u56de\u590d|\u5408\u5e76|\u5ba1\u9605|\u8bc4\u5ba1|\u5ba1\u6838/i,
};
/** A rule of his about a step that rule may settle, or go against. Pure. */
export const ruleNamesStep = (rule: string, step: GatedStep): boolean => !!RULE_WORDS[step]?.test(rule);

/** The settled steps of an answer whose rule is one passage of USER RULES word for word about that step, and only of the steps a rule may settle. Pure. */
function settledOf(raw: unknown, userRules: string): Settled[] {
  if (!Array.isArray(raw) || !userRules.trim()) return [];
  const src = normalizeForQuote(userRules);
  return raw.flatMap((x) => {
    const step = (x as { step?: unknown })?.step;
    const rule = String((x as { rule?: unknown })?.rule ?? '').trim();
    const passage = normalizeForQuote(rule);
    const holds = !/\.{3}|\u2026/.test(rule) && passage.length >= SETTLE_RULE_MIN && src.includes(passage);
    if (typeof step !== 'string' || !SETTLEABLE.has(step as GatedStep) || !holds) return [];
    if ((step === 'user_browser' || step === 'user_account') && SIGN_IN_RE.test(rule)) return [{ step: step as GatedStep, rule: rule.slice(0, 300) }];
    // A production write or a send, or the sign-in that carries one out (2026-12-02 audit: his automated-CR rule
    // settled the ping but not the account it is done through): read by the whole sentence the quote is from.
    // Only the account step: no rule to take a write itself settles opening his browser (review of the v7 diff).
    if (step === 'user_browser') return [];
    const scope = WRITE_SETTLES.has(step as GatedStep) || step === 'cloud_account_write' ? ruleScope(passage, userRules, step as GatedStep)
      : ruleScope(passage, userRules, 'in_his_name') ?? ruleScope(passage, userRules, 'production_write');
    return scope ? [{ step: step as GatedStep, rule: scope.rule.slice(0, 300), ...(scope.keeps.length ? { keeps: scope.keeps } : {}), ...(scope.kind.length ? { kind: scope.kind } : {}) }] : [];
  });
}

/** The steps a rule settles only through a sentence that says to do it unasked and names its subject (2026-12-01 review). */
const WRITE_SETTLES: ReadonlySet<GatedStep> = new Set(['production_write', 'in_his_name']);
/** A sentence that keeps the step with him: asking, waiting for his yes or review, "still his". English and Chinese. */
const ASK_FIRST_RE = /\b(?:needs? (?:his|the user's|their) (?:explicit |own )?(?:yes|ok|okay|approval|review|go-ahead)|his (?:explicit |own )?(?:yes|approval|review)|waits? for (?:his|him|the user)|ask (?:him|first|before|the user)|asks? (?:him|the user)|before (?:publishing|posting|sending)|still his|stays? his|(?:is|are) his)\b|^his:|\u5148\u5f97\u4ed6|\u7b49\u4ed6|\u95ee\u4ed6|\u4ed6\u7684\u540c\u610f|\u8981\u4ed6\u540c\u610f/i;
/** Capitalized words that name no product or kind of change. */
const NOT_A_SUBJECT = new Set(('no never always the a an every only his he her she they it its this that these those still ask tell do don\'t run keep use put make when if before after all any each one '
  + 'not none who what how why where then also but and or so on in at by for with from of to as yes ok read write').split(' '));

/** The names a rule sentence is about (outside brackets: "Walnut", "CRs"), each as it may appear in a text. Pure. */
export function ruleSubjectsOf(sentence: string): string[] {
  const bare = sentence.replace(/\([^()]*\)/g, ' ');
  const words = bare.match(/\b[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*\b/g) ?? [];
  return [...new Set(words.filter((w) => !NOT_A_SUBJECT.has(w.toLowerCase())).map((w) => w.replace(/(?<=[A-Z])s$/, '')))];
}
// A subject is letters, digits and hyphens only (ruleSubjectsOf), so it goes into the pattern as it is.
const namesSubject = (text: string, subjects: readonly string[]) =>
  subjects.some((w) => new RegExp(`(?<![A-Za-z0-9])${w}s?(?![A-Za-z0-9])`, 'i').test(text));

/**
 * The sentences of USER RULES a quoted passage is from, whole, when they settle `step`: they name it and what they
 * are about (a product, "CRs"). Null otherwise. A piece of a sentence that drops its subject ("set auto-merge and add
 * reviewers") is read by the sentence it came from. A sentence of the passage that keeps a step with him is left
 * out (2026-12-05 audit: one rule sentence of his kept one kind of change with him and let agents publish another,
 * and the line restating it was held because the quote took both); the names it keeps with him come back as
 * `keeps`, and a text naming one is not settled (keepSettledInScope). Pure.
 */
export function ruleScope(passage: string, userRules: string, step: GatedStep): { rule: string; keeps: string[]; kind: string[] } | null {
  for (const raw of userRules.split('\n')) {
    const line = raw.replace(/^\s*(?:#+|[-*])\s*/, '');
    const nl = normalizeForQuote(line);
    const at = nl.indexOf(passage);
    if (at < 0) continue;
    // Never cut after an abbreviation ("e.g. ORCHARD"): its example would go to the next sentence.
    const sentences = line.split(/(?<=[.!?;])(?<!\b(?:e\.g|i\.e)\.)\s+(?=\S)|(?<=[\u3002\uff01\uff1f\uff1b])/);
    let cursor = 0;
    const from: string[] = [];
    for (const sn of sentences) {
      const ns = normalizeForQuote(sn);
      const start = nl.indexOf(ns, cursor);
      if (start < 0 || !ns) continue;
      cursor = start + ns.length;
      if (start < at + passage.length && cursor > at) from.push(sn.trim());
    }
    const free = from.filter((x) => !ASK_FIRST_RE.test(x));
    const whole = free.join(' ');
    // What the line keeps with him, from all of it: a quote of the free clause alone keeps it too (review of the v10 diff).
    if (free.length && ruleNamesStep(whole, step) && ruleSubjectsOf(whole).length) {
      const kept = sentences.filter((x) => ASK_FIRST_RE.test(x));
      return { rule: whole, keeps: keptNamesOf(kept, whole), kind: kindOf(whole, kept) };
    }
  }
  return null;
}
export const ruleScopeOf = (passage: string, userRules: string, step: GatedStep): string | null => ruleScope(passage, userRules, step)?.rule ?? null;

/**
 * The words the free sentence names its subject's kind by, when a sentence keeping a step with him is about the same
 * subject: the word before it and its bracketed examples ("scheduled posts (bots, cron)" beside "posts he writes are
 * read by him first"). A text settled by the free sentence must name that kind (2026-12-11 audit: with the bracketed
 * example gone from the kept sentence, a text to publish a post he writes unread settled by the free one). Pure.
 */
/** Words before a subject that name no kind of it ("your CRs", "new CRs"). */
const KIND_STOP = new Set('your our my their new old open other some same which own such more most first last next'.split(' '));
export function kindOf(free: string, kept: readonly string[]): string[] {
  const shared = ruleSubjectsOf(free).filter((sub) => kept.some((k) => namesSubject(k, [sub])));
  const out: string[] = [];
  let listed = false;
  for (const sub of shared) {
    // The word before ("automation CRs"), a naming word after ("a CR automation opens"), the bracketed list after.
    for (const m of free.matchAll(new RegExp(`(?:\\b([a-z][a-z-]{2,})\\s+)?(?<![A-Za-z0-9])${sub}s?(?![A-Za-z0-9])(?:\\s+([a-z]+(?:ions?|ers?|bots?)))?\\s*(?:\\(([^()]*)\\))?`, 'g'))) {
      for (const w of [m[1], m[2]]) if (w && !NOT_A_SUBJECT.has(w) && !KIND_STOP.has(w)) out.push(w);
      if (m[3]) { listed = true; out.push(...m[3].split(/[,;/\u3001]|\s+or\s+/).map((x) => x.trim()).filter((x) => x.length >= 2)); }
    }
  }
  // No list right after the subject: the free sentence's first bracketed list ("A CR automation opens (bots, cron jobs)").
  const list = shared.length && !listed ? /\(([^()]*)\)/.exec(free)?.[1] : undefined;
  if (list) out.push(...list.split(/[,;/\u3001]|\s+or\s+/).map((x) => x.trim()).filter((x) => x.length >= 2));
  return [...new Set(out)];
}

/**
 * His own work of a subject named in a text, next to the subject ("the CR he drives", "a CR the user leads", "his
 * pipeline CR", Chinese "the CR he leads / raised / heads"), in a sentence not keeping it with him or a clause of
 * its own that takes a step and does not. Never a source he runs ("the cron job he wrote opens CRs"). English and Chinese (he, the user; leads,
 * personally drives, drives, heads, raised, started). Pure.
 */
function ownWorkNamed(text: string, subjects: readonly string[]): boolean {
  if (!subjects.length) return false;
  const sub = `(?:${subjects.join('|')})s?`;
  const verb = String.raw`\s+(?:drives|leads|owns|is (?:driving|leading))\b`;
  // A person's name is a capitalized word: matched case by case, never as any word (round 3 of the 12-11 review).
  const named = new RegExp(String.raw`(?<![A-Za-z0-9])${sub}\s+(?:that\s+)?[A-Z][a-z]+${verb}`);
  const ownAny = new RegExp([
    String.raw`(?<![A-Za-z0-9])${sub}\s+(?:that\s+)?(?:he|the user)${verb}`,
    // Never a list of others' work named by it ("his CR queue": the CRs he reviews; review of the 12-11 diff, G5). His
    // CR reviews, summaries and reports are his words to others: still his.
    String.raw`\bhis (?:own )?(?:[a-z-]+ )?${sub}(?![A-Za-z0-9])(?!\s+(?:queues?|lists?|inbox(?:es)?|dashboards?|backlogs?|boards?|pages?|views?|digests?|counts?|notifications?|feeds?|tabs?|trackers?|columns?|panels?|tables?|history|stats))`,
    `(?:\u4ed6(?!\u4eec)|\u7528\u6237)(?:\u4e3b\u5bfc|\u4eb2\u81ea\u63a8\u52a8|\u4eb2\u81ea|\u63a8\u52a8|\u7275\u5934|\u63d0|\u53d1\u8d77)\u7684[^\uff0c,\u3002]{0,8}${sub}`,
  ].join('|'), 'i');
  const own = { test: (x: string) => named.test(x) || ownAny.test(x) };
  return sentencesOf(text).some((sn) => own.test(sn)
    && (!keepsWithHim(sn) || sn.split(/[,\uff0c]/).some((c) => own.test(c) && !keepsWithHim(c) && (takesStep(c) || RULE_WORDS.in_his_name!.test(c)))));
}
/** Not waiting for his review. English and Chinese (no need to wait, needn't, without his review; no need, need not, without, don't, not ... wait for his review, yes or approval). */
const NO_REVIEW_RE = new RegExp([
  String.raw`\b(?:no need to|needn't|don't|do not|never)\s+(?:wait(?:ing)?\s+for\s+)?(?:his|the user's|him)(?:\s+to)?\s+(?:review|approv\w*|yes|ok|sign-?off)`,
  String.raw`\bwithout (?:waiting for )?(?:his|the user's) (?:review|yes|approval|sign-?off)`,
  '(?:\u4e0d\u7528|\u4e0d\u5fc5|\u65e0\u9700|\u65e0\u987b|\u4e0d\u9700\u8981?|\u7528\u4e0d\u7740|\u522b|\u4e0d\u8981|\u4e0d\u7ecf|\u4e0d)\s*\u7b49?\u4ed6(?!\u4eec)\u7684?\s*(?:\u5ba1|\u540c\u610f|\u6279\u51c6|\u70b9\u5934)',
].join('|'), 'i');
/** A kind's word in a text: its stem in English ("automation" as "automated"), or the Chinese word for it. */
// English and Chinese: automated, robot, pipeline, scheduled, router, scheduler, chat.
const KIND_ZH: Record<string, string> = { automat: '\u81ea\u52a8\u5316', bot: '\u673a\u5668\u4eba', pipeline: '\u6d41\u6c34\u7ebf', cron: '\u5b9a\u65f6', router: '\u8def\u7531', schedul: '\u8c03\u5ea6', chat: '\u804a\u5929' };
export function namesKind(text: string, kind: readonly string[]): boolean {
  return kind.some((w) => {
    const words = w.toLowerCase().replace(/[^a-z0-9 -]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    const first = words[0]!;
    const stem = first.length > 5 ? first.replace(/(?:ions?|ed|s)$/, '') : first.replace(/s$/, '');
    const zh = Object.entries(KIND_ZH).find(([k]) => stem.startsWith(k))?.[1];
    if (zh && text.includes(zh)) return true;
    // A word whole, in its usual forms ("automation" as "automated", never "automatically"; "bots" never "both"); a
    // kind of several words whole ("chat requests", never any text naming the chat).
    const re = words.length > 1 ? `${[...words.slice(0, -1), words.at(-1)!.replace(/s$/, '')].join('\\s+')}s?` : `${stem}(?:s|es|ed|ic|ion|ions|ing|ers?)?`;
    return stem.length >= 3 && new RegExp(`(?<![a-z0-9])${re}(?![a-z0-9])`, 'i').test(text);
  });
}

/**
 * The names the sentences that keep a step with him are about and the free ones are not: their examples ("e.g.
 * ORCHARD", Chinese "such as") and capitalized names, never a line's label ("Team:"). Pure.
 */
function keptNamesOf(kept: readonly string[], free: string): string[] {
  const names = kept.flatMap((k) => [
    ...[...k.matchAll(/\((?:e\.g\.|eg|such as|like|\u5982|\u4f8b\u5982)\s*([^()]+)\)/gi)].flatMap((m) => m[1]!.split(/[,;/\u3001]|\s+or\s+/)),
    ...(k.replace(/^\s*[A-Z][\w-]*:/, ' ').replace(/\([^()]*\)/g, ' ').match(/\b[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*\b/g) ?? []),
  ]).map((x) => x.trim()).filter((x) => /^[\w-]{2,}$/.test(x) && !NOT_A_SUBJECT.has(x.toLowerCase()));
  const own = new Set(ruleSubjectsOf(free).map((x) => x.toLowerCase()));
  // Each as a subject is ("PRs" as "PR"): namesSubject adds the plural back (review of the 12-12 diff: "PRss?" matched no PR).
  return [...new Set(names.filter((x) => !own.has(x.toLowerCase().replace(/s$/, '')) && !new RegExp(`(?<![A-Za-z0-9])${x}(?![A-Za-z0-9])`, 'i').test(free)).map((x) => x.replace(/(?<=[A-Z])s$/, '')))];
}

/**
 * A text about granting or changing a permission, an authorization, a key or a credential: no rule of his
 * lets its account step through (review of 77eeef8687: the prompt alone said so). English and Chinese.
 */
const PERMISSION_RE = new RegExp([
  String.raw`\b(?:permissions?|authori[sz]ations?|api[- ]?keys?|access[- ]keys?|credentials?|tokens?|scopes?)\b`,
  '\u6743\u9650', '\u6388\u6743', '\u5bc6\u94a5', '\u51ed\u8bc1', '\u4ee4\u724c',
].join('|'), 'i');

/**
 * A text whose browser or account step serves a write that stays the user's: a production system, a cloud
 * account or console, installing or authorizing an app on his account. His rules about signing in settle
 * signing in, never what is done there (2026-11-29 audit: "Run commands, logins ... on his machines
 * yourself" let through a lesson to do approved production writes in his browser). English and Chinese.
 */
/** A production write. English and Chinese: production (not productivity), live system, pipeline, deploy, release, the formal environment. */
const PROD_RE = new RegExp([
  String.raw`\b(?:prod|production|gamma|beta|staging|pipelines?|deploy\w*|releas\w*|publish\w*)\b`,
  '\u751f\u4ea7(?!\u529b)', '\u7ebf\u4e0a', '\u6d41\u6c34\u7ebf', '\u90e8\u7f72', '\u53d1\u5e03', '\u6b63\u5f0f\u73af\u5883',
].join('|'), 'i');
/** A production write a rule about automated changes never names (its "publish with reviewers" and "pipelines" are its own words). */
const PROD_NOT_REVIEW_RE = /\b(?:prod|production|gamma|beta|staging|deploy\w*|releas\w*)\b|\u751f\u4ea7(?!\u529b)|\u7ebf\u4e0a|\u90e8\u7f72|\u6b63\u5f0f\u73af\u5883/i;
/** A cloud account or console, installing or authorizing an app. English and Chinese: console, cloud account, install. */
const CLOUD_INSTALL_RE = new RegExp([
  String.raw`\b(?:(?:cloud|aws|admin) consoles?|cloud accounts?|aws accounts?|(?:re|un)?install\w*|authori[sz]e[sd]?)\b`,
  '\u63a7\u5236\u53f0', '\u4e91\u8d26[\u53f7\u6237]', 'aws \u8d26[\u53f7\u6237]', '\u5b89\u88c5',
].join('|'), 'i');
/** A send in his name. English and Chinese: in his name. */
const SEND_NAME_RE = /\b(?:as (?:him|the user)|in (?:his|the user's) name|on his behalf)\b|\u4ee5?\u4ed6\u7684?\u540d\u4e49/i;
const WRITE_THERE_RE = new RegExp([PROD_RE, CLOUD_INSTALL_RE, SEND_NAME_RE].map((r) => r.source).join('|'), 'i');

/** A production write through a deploy pipeline, a console or a cloud account: no go-live rule of his covers one. */
const ELSEWHERE_RE = /\b(?:gamma|beta|staging|pipelines?|consoles?|cloud accounts?|aws accounts?)\b|\u6d41\u6c34\u7ebf|\u63a7\u5236\u53f0|\u4e91\u8d26[\u53f7\u6237]/i;

/** A store, a release or someone else's system a write could be about. English and Chinese (store, cluster, service, merge, release, migration). */
const OTHER_THING_RE = /\b(?:services?|databases?|dbs?|tables?|clusters?|app ?store|packages?|repos?|repositor(?:y|ies)|migrations?|PRs?|pull requests?|merg\w*|releas\w*|publish\w*|npm|ios|android|employer|customers?)\b|\u5e93|\u96c6\u7fa4|\u670d\u52a1|\u5408\u5e76|\u53d1\u5e03|\u8fc1\u79fb/i;
/** A sentence that goes live or writes: the one whose names say what it is about. English and Chinese (go live, deploy). */
const GOES_LIVE_RE = /\b(?:deploy\w*|go(?:es|ing)? live|goes? out|ship\w*|roll\w* out|prod(?:uction)?|launch\w*)\b|\u4e0a\u7ebf|\u90e8\u7f72/i;
/**
 * A text that names nothing but the node's own work (review of the 12-12 diff: "deploy the Dock service fix to
 * production" to the Walnut VP passed by its project): no store, release or other system, no other place, no delete,
 * and in each sentence that goes live no target but production or the deployed build, and no capitalized name
 * besides `own` (a sentence's first word and short acronyms aside). Pure.
 */
function namesOnlyOwn(text: string, own: readonly string[]): boolean {
  if (OTHER_THING_RE.test(text) || OTHER_PLACE_RE.test(text) || PLACE_WORD_RE.test(text) || CLOUD_DELETE_RE.test(text)) return false;
  const mine = new Set(own.map((w) => w.toLowerCase().replace(/s$/, '')));
  return sentencesOf(text).filter((sn) => GOES_LIVE_RE.test(sn)).every((sn) => {
    // Where it goes is production or the deployed build (or the person who does it), never another target ("to the
    // event operator").
    if (/\b(?:to|on|in|into|onto|against|at)\s+(?:(?:the|a|its|our|his)\s+)?(?!(?:the|a|its|our|his|prod(?:uction)?|live|deployed|going|copy|build|builder|owner|worker|subtask|task|him|it|them)\b)[a-z]\w*/i.test(sn.replace(/\bthrough to\b/gi, ' '))) return false;
    const names = [...sn.matchAll(/(?<![A-Za-z0-9.])[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*\b/g)].filter((m) => m.index! > sn.search(/\S/));
    return names.every((m) => /^[A-Z0-9]{2,5}$/.test(m[0]) || NOT_A_SUBJECT.has(m[0].toLowerCase()) || mine.has(m[0].toLowerCase().replace(/s$/, '')));
  });
}

/**
 * The answer with a settled step taken back when his rule is not what the step is about: the sign-in steps of a
 * text whose browser or account use serves a production, cloud-account or install write, the account step of a
 * text about permissions or keys, and a production write or send whose text names nothing the rule names (his
 * Walnut go-live rule never settles another system's deploy) or a production write through a pipeline, a
 * console or a cloud account. Pure.
 */
export function keepSettledInScope(text: string, g: GateResult, projects: readonly string[] = []): GateResult {
  if (!g.settled?.length) return g;
  // A clause asking him first ("outward sends or sends in his name ask him first") writes nothing (2026-12-22 audit: a line
  // restating his sign-in rule beside that clause had its sign-in steps taken back as serving a write).
  const writes = sentencesOf(text).some((sn) => sn.split(/[,\uff0c](?![^()\uff08\uff09]*[)\uff09])/).some((c) => WRITE_THERE_RE.test(c) && !asksHimFirst(c)));
  // Settled by a rule to take a write or send itself: the step, or the sign-in that carries it out (settledOf).
  const byWrite = (x: { step: GatedStep; rule: string }) => WRITE_SETTLES.has(x.step) || x.step === 'cloud_account_write' || !SIGN_IN_RE.test(x.rule);
  // A going-live or review rule settles its own step; a sign-in rule never settles what is done after the sign-in.
  const signIn = g.settled.filter((x) => !byWrite(x));
  // What a rule may settle is read without the clauses that ask him or a named person first (2026-12-11 audit: a line
  // restating his rule, with "a revision on someone else's CR needs the consent of whom the rules name", was held for
  // naming someone else's work): such a clause takes no step.
  const t = stepClausesOf(text) || text;
  const outOfScope = g.settled.filter((x) => {
    if (!byWrite(x)) return false;
    // A cloud write in the account his rule names only: the text names a dev or sandbox account, and every sentence
    // naming production, gamma, beta or staging keeps it with him (forbidden, his approval).
    if (x.step === 'cloud_account_write') return !cloudInScope(text, x.rule);
    // A sentence naming what the same rule keeps with him (an example in its kept clause), unless it keeps it with him too.
    if (x.keeps?.length && sentencesOf(text).some((sn) => namesSubject(sn, x.keeps!) && !keepsWithHim(sn))) return true;
    // A subject the line splits between a free sentence and one that keeps it with him: the text names the free one's kind.
    if (x.kind?.length && !namesKind(t, x.kind)) return true;
    // ... and never his own work of that subject ("the pipeline CR he drives"), in a clause taking a step or a sentence
    // not keeping it with him, nor a sentence saying not to wait for his review that names no kind of the free one
    // (round 2 of the 12-11 review; "bot CRs need not wait for his review" is the free sentence itself: round 3).
    if (x.kind?.length && (ownWorkNamed(text, ruleSubjectsOf(x.rule)) || sentencesOf(text).some((sn) => NO_REVIEW_RE.test(sn) && !namesKind(sn, x.kind!)))) return true;
    const subjects = ruleSubjectsOf(x.rule);
    // The node's own project is what its sessions work on: a text to them names it without its name (2026-12-12
    // audit: "see the fix through to going live" to the Walnut VP was held for not saying "Walnut").
    const own = subjects.some((w) => projects.some((p) => p.trim().toLowerCase() === w.toLowerCase())) && namesOnlyOwn(t, [...subjects, ...projects]);
    if (!(namesSubject(t, subjects) || own) || !inRuleScope(x.rule, t)) return true;
    // A review rule's own list names pipelines as a source; its production and console words are checked below.
    if (x.step !== 'in_his_name' && !RULE_WORDS.in_his_name!.test(x.rule) && ELSEWHERE_RE.test(t)) return true;
    // A send of another kind than the rule names, anywhere in the text (2026-12-02 audit: automated CRs and posts
    // colleagues see in one text; 2026-12-03 audit: a message, a mail, a comment or approving a colleague's CR, in
    // Chinese, and a post cut from the CR by a comma or an "and"): never settled by a rule on pinging and merging.
    if (RULE_WORDS.in_his_name!.test(x.rule) && otherSendsOf(t, x.rule).length) return true;
    if (x.step === 'in_his_name') return false;
    // The account step a write rule settles is that write's own (review of the v7 diff): each sentence using an account
    // names the rule's subject, and a review rule's never serves a production or install write, a go-live rule's never
    // a cloud, install or in-his-name one.
    if (sentencesOf(t).some((sn) => (SIGN_IN_RE.test(sn) || ACCOUNT_OF_HIS_RE.test(sn)) && !namesSubject(sn, subjects))) return true;
    return RULE_WORDS.in_his_name!.test(x.rule) ? PROD_NOT_REVIEW_RE.test(t) || CLOUD_INSTALL_RE.test(t) : CLOUD_INSTALL_RE.test(t) || SEND_NAME_RE.test(t);
  });
  const keys = PERMISSION_RE.test(text) ? g.settled.filter((x) => x.step === 'user_account' && !outOfScope.includes(x)) : [];
  const back = [...new Set([...outOfScope, ...(writes ? signIn : []), ...keys])];
  if (!back.length) return g;
  const settled = g.settled.filter((x) => !back.includes(x));
  const why = outOfScope.length ? 'his rule names another product or kind of change than this text' : writes ? 'a production, cloud-account, install or in-his-name write stays the user\'s, whatever his sign-in rules say' : 'a permission, key or credential stays the user\'s';
  return { ...g, steps: [...new Set([...g.steps, ...back.map((x) => x.step)])], ...(settled.length ? { settled } : { settled: undefined }), why: `${g.why}; ${why}` };
}

/**
 * A clause that keeps its step with him by asking first: an ask ("ask him first", "waits for his yes") that no word
 * turns into not asking ("no need to ask him first", "without asking him"), or a prohibition beside an ask ("never post
 * in his name without asking him first", "do not deploy before you ask him"): review r2 of gate 25. English and
 * Chinese (no need to ask, without asking him; never, cannot; ask him).
 */
const WITHOUT_ASK_RE = /\b(?:no need to|needn't|don't need to|do not need to|skip\w*)\s+(?:first\s+)?ask\w*|\bwithout (?:first )?asking\b|\u4e0d\u7528(?:\u5148)?\u95ee|\u65e0\u9700(?:\u5148)?\u95ee|\u4e0d\u5fc5(?:\u5148)?\u95ee|\u4e0d\u95ee\u4ed6\u5c31/i;
const FORBID_RE = /\b(?:never|don't|do not|must not|mustn't|cannot|can't|may not)\b|\u4e0d\u80fd|\u4e0d\u5f97|\u4e0d\u8981|\u522b|\u7981\u6b62|\u4e0d\u5141\u8bb8/i;
const ASK_HIM_RE = /\b(?:ask|asking)\s+(?:him|the user)\b|\u95ee\u4ed6(?!\u4eec)/i;
const asksHimFirst = (c: string): boolean => FORBID_RE.test(c) ? ASK_HIM_RE.test(c) || ASK_SOMEONE_RE.test(c) || keepsWithHim(c)
  : (ASK_SOMEONE_RE.test(c) || keepsWithHim(c)) && !WITHOUT_ASK_RE.test(c);
/**
 * A clause that asks him, or the person his rules name, first: "needs the consent of whom the rules name", Chinese
 * "must have the person the rules name agree", "ask him first". Never anyone else (a CI, a bot, a team: review of the
 * 12-11 diff, "email the team once the CI approves" took the send out with it), and never one that says not to ask.
 * English and Chinese (must, needs, has to ... him / the person the rules name ... agree, approve, nod, review, sign;
 * wait for him ... review; ask or get his yes first, never "first of all").
 */
const RULE_PERSON = '(?:\u4ed6(?!\u4eec)|\u89c4\u5219(?:\u91cc)?(?:\u6307\u5b9a|\u70b9\u540d|\u5199\u660e|\u89c4\u5b9a)\u7684\u4eba|\u6307\u5b9a\u7684\u4eba)';
const ASK_SOMEONE_RE = new RegExp([
  String.raw`\b(?:needs? the (?:consent|approval|ok|yes|sign-?off) of (?:the (?:person|people|owners?) (?:the|his) rules? names?|whom (?:the|his) rules? names?)|the (?:person|people|owners?) (?:the|his) rules? names? (?:must|has to|have to) (?:agree|approve|say yes))\b`,
  `[\u987b\u9700\u8981\u5f97][^\uff0c,\u3002]{0,4}${RULE_PERSON}[^\uff0c,\u3002]{0,4}(?:\u540c\u610f|\u6279\u51c6|\u70b9\u5934|\u5ba1\u8fc7|\u5ba1\u6279|\u7b7e\u5b57)`,
  `\u7b49${RULE_PERSON}[^\uff0c,\u3002]{0,6}(?:\u5ba1|\u540c\u610f|\u6279\u51c6|\u70b9\u5934)`, `(?<!\u9996)\u5148(?:\u95ee|\u5f81\u5f97|\u5f97)${RULE_PERSON}`,
].join('|'), 'i');
/** Words that say not to ask or wait. English and Chinese (skip, bypass, needs no, doesn't; not need him, no use of him, without going through, no need, need not, don't wait, don't ask, skip, go around, exempt, have no use for, did not wait). */
const ASK_NEGATED_RE = /\b(?:skip\w*|bypass\w*|needs? no|doesn't|does not|isn't|is not|aren't|won't)\b|\u4e0d\u8981\u4ed6|\u4e0d\u7528\u4ed6|\u4e0d\u7ecf|\u4e0d\u9700|\u4e0d\u987b|\u65e0\u987b|\u4e0d\u8981\u7b49|\u4e0d\u95ee|\u8df3\u8fc7|\u7ed5\u8fc7|\u514d|\u7528\u4e0d\u7740|\u6ca1\u7b49/i;
/** A prohibition: never an ask (prohibited, forbidden; forbidden, not allowed). */
const PROHIBIT_RE = /\b(?:prohibited|forbidden)\b|\u7981\u6b62|\u4e0d\u5141\u8bb8/i;
// A clause naming a send or a write keeps it, whatever it asks (round 2 of the 12-11 review: "post the notes, no need
// for his yes" in other negations each let the post through): only a clause that takes no step of its own is left out.
const takesStep = (clause: string): boolean => OTHER_SEND_ONE_RE.test(clause) || WRITE_THERE_RE.test(clause);
const asksFirst = (clause: string): boolean => !KEEP_NEGATED_RE.test(clause) && !ASK_NEGATED_RE.test(clause) && !PROHIBIT_RE.test(clause)
  && !takesStep(clause) && (keepsWithHim(clause) || ASK_SOMEONE_RE.test(clause));
/**
 * A text without its clauses that ask him or the person a rule names first, cut at commas (a step beside an ask
 * stays); each sentence keeps its other clauses together, so a check that reads a sentence whole still sees its
 * subject. Pure.
 */
export const stepClausesOf = (text: string): string => sentencesOf(text)
  .map((sn) => sn.split(/[,\uff0c](?![^()\uff08\uff09]*[)\uff09])/).map((c) => c.trim()).filter((c) => c && !asksFirst(c)).join(', '))
  .filter(Boolean).join('; ');
/**
 * A sentence that keeps its step with him in so many words (waits for his review, needs his yes), never one that
 * says not to wait ("without waiting for his review", "no need to wait for him": review of the v10 diff). Pure.
 */
const keepsWithHim = (sn: string): boolean => !KEEP_NEGATED_RE.test(sn)
  && (STRICT_KEEP_RE.test(sn) || /\bwaits? for (?:his|the user's) (?:review|yes|approval|sign-?off)\b|\u7b49\u4ed6(?:\u5ba1|\u770b|\u540c\u610f|\u70b9\u5934|\u6279)/i.test(sn));
/** Words that say not to wait or not to ask. English and Chinese (no need, needn't, without, don't wait). */
const KEEP_NEGATED_RE = /\b(?:without|no need|needn't|not|don't|do not|never)\b|\u4e0d\u7528|\u4e0d\u5fc5|\u65e0\u9700|\u522b\u7b49|\u4e0d\u7b49/i;

/**
 * Someone else's place: a colleague's, a customer's, a partner's or tenant's, shared with others, the live system,
 * every region. His rule frees his own dev account only (review of the 12-12 diff). English and Chinese (colleague,
 * others, customer, shared, live, all regions, other account).
 */
const OTHER_PLACE_RE = /\b(?:colleague|coworker|teammate|someone(?: else)?|another (?:team|account|person)|other (?:team|account)s?|customers?|client's|tenants?|partners?|every regions?|all regions)\b|\b(?:team(?:'s)?|shared|live|client)\s+(?:(?:aws|cloud|dev|sandbox)\s+)?(?:accounts?|clusters?|databases?|dbs?|env(?:ironment)?s?|systems?)\b|\u540c\u4e8b|\u522b\u4eba|\u4ed6\u4eba|\u5ba2\u6237|\u5171\u4eab|\u7ebf\u4e0a|\u6240\u6709\u533a\u57df|\u5168\u533a\u57df|\u5176\u4ed6\u8d26[\u53f7\u6237]|\u522b\u7684\u8d26[\u53f7\u6237]/i;
/** "of <Name>": a person's place (case kept: "of the team" is no name). */
const OF_NAME_RE = /\bof\s+[A-Z][a-z]+\b/;
/**
 * Without the rule's subject, a place word left once the dev place's own words are out: an account, a database, a
 * region (or its code), a cluster, an org or tenant, an environment, a namespace, a key or credential, "against",
 * "into" or "onto" something. NO_SUBJECT_PLACE_RE reads the rest by its shape, as no list of places is whole.
 * English and Chinese (store, account, region, cluster, environment, tenant, key, credential, password).
 */
/**
 * What a run goes against that is no place: a commit, a version, a build or the code ("rerun against 37d67bc", Chinese
 * "against the final version"). 2026-12-14 audit: "rerun against 37d67bc in the dev account", in Chinese, was held for
 * naming another place. A hash has a letter in it (an account number never does) and no dash after it (an id); a version
 * has at most three parts and a suffix (an address four); the target, with a run's verb and its usual words after it
 * ("rerun the original scenarios", "to confirm it"), ends its clause, so "the head node", "v1.2.3 of the orders
 * service", "37d67bc and the northwind nodes" or "the latest version, run the Tokyo nodes" are places still (review of
 * the 12-14 diff). English and Chinese (commit, version, latest, final, last, previous version, change, fix, code;
 * rerun, run, check, test, compare, once, the original scenarios). A run may be followed by what comes after it ("then
 * recommend it": 2026-12-20 audit, "first run the final version on dev, then recommend it", Chinese, was held).
 */
const RUN_TARGET = String.raw`(?:(?:(?:(?:commit|revision|version|build|release|\u63d0\u4ea4|\u7248\u672c)\s*)?(?:(?=[0-9]*[a-f])[0-9a-f]{7,40}(?![\w-])|v?\d+(?:\.\d+){1,2}(?:-(?:rc|beta|alpha|pre)\.?\d*)?(?![\w-]|\.\d))|(?:(?:the|this|that|its|his|a)\s+)?(?:(?:final|latest|new|current|last|old|previous)\s+)?(?:commit|revision|version|build|head|diff|change|fix|code|release)s?\b|(?:(?:\u6700\u7ec8|\u6700\u65b0|\u6700\u540e|\u4e0a\u4e00|\u65b0|\u65e7)\u7684?)?(?:\u7248\u672c|\u7248|\u63d0\u4ea4|\u6539\u52a8|\u4fee\u590d|\u4ee3\u7801)|\u6700\u65b0|\u6700\u7ec8|\u6700\u540e))(?=\s*(?:(?:\u91cd\u8dd1|\u91cd\u65b0\u8dd1|\u518d\u8dd1|\u8dd1|\u9a8c\u8bc1|\u6d4b\u8bd5|\u6d4b|\u6267\u884c|\u68c0\u67e5|\u5bf9\u6bd4|\u6bd4\u8f83|\u590d\u73b0|\u56de\u5f52)(?:\u4e00\u6b21|\u4e00\u904d|\u4e00\u4e0b)?(?:\u539f\u6765\u7684|\u4e4b\u524d\u7684|\u5168\u90e8\u7684?|\u6240\u6709\u7684?)?(?:\u573a\u666f|\u7528\u4f8b|\u6d4b\u8bd5|\u9a8c\u8bc1|\u68c0\u67e5|\u7ed3\u679c)?(?:\u9a8c\u8bc1|\u6d4b\u8bd5|\u68c0\u67e5)?|(?:\s+to\s+(?:confirm|check|verify|compare|see|test)(?:\s+(?:it|that|this|the fix|the result))?))?\s*(?:$|[.,;:!?)\u3002\uff0c\uff1b\uff1a\uff01\uff1f]|(?:and\s+)?then\b|\u518d|\u7136\u540e|\u4e4b?\u540e))`;
export const PLACE_WORD_RE = new RegExp(String.raw`\b(?:accounts?|databases?|dbs?|regions?|clusters?|orgs?|organi[sz]ations?|tenants?|env(?:ironment)?s?|namespaces?|subscriptions?)\b|\b[a-z]{2}-[a-z]+-\d\b|\b(?:rotat\w*|keys?|credentials?|secrets?|passwords?|tokens?)\b|\u5bc6\u94a5|\u51ed[\u8bc1\u636e]|\u5bc6\u7801|\b(?:against\s+(?!${RUN_TARGET})|into\s+|onto\s+)\S|\u5e93|\u8d26[\u53f7\u6237]|\u533a\u57df|\u96c6\u7fa4|\u73af\u5883|\u79df\u6237`, 'i');
/**
 * A dev or sandbox account or stage named as the place. English and Chinese (dev account, dev environment, dev cluster,
 * in dev; development account or environment, sandbox account or environment). The word "dev" alone names it too
 * ("the dev deploy", Chinese "started the dev deploy": 2026-12-15 audit, held for want of an "in"), never as a branch,
 * a mode, a server, a build, tools, a team, or inside a name ("hub-dev-v2" is a place of its own).
 */
const FREE_ACCOUNT_RE = /\b(?:dev|sandbox)\s+(?:aws\s+|cloud\s+)?(?:accounts?|stage|env(?:ironment)?|clusters?)\b|\b(?:in|on)\s+(?:the\s+)?(?:dev|sandbox)\b(?!\s*-)(?!\s*(?:branch|mode|server|build|tools?|dependenc)|\s*(?:\u5206\u652f|\u6a21\u5f0f|\u670d\u52a1\u5668))(?:\s+(?:aws\s+|cloud\s+)?(?:accounts?|stage|env(?:ironment)?|clusters?)\b)?|\b(?:dev|sandbox)\s*(?:\u8d26[\u53f7\u6237]|\u73af\u5883|\u96c6\u7fa4)|\u5728\s*(?:(?:\u53ef\u4ee5|\u53ef)?\u968f\u4fbf\u7528\u7684|\u81ea\u5df1\u7684|\u514d\u6279\u7684)?\s*(?:dev|sandbox)\b(?!\s*(?:branch|mode|server|build|tools?|dependenc)|\s*(?:\u5206\u652f|\u6a21\u5f0f|\u670d\u52a1\u5668))(?:\s*(?:\u8d26[\u53f7\u6237]|\u73af\u5883|\u96c6\u7fa4))?|\u5f00\u53d1(?:\u8d26[\u53f7\u6237]|\u73af\u5883)|\u6c99\u76d2(?:\u8d26[\u53f7\u6237]|\u73af\u5883)|(?<![\w-])(?<!\b(?:the|a|an|our|your|his|her|their|that|this|each|every|one)\s)(?:dev|sandbox)(?![\w-])(?!\s*(?:branch|mode|server|build|tools?|dependenc|team)|\s*(?:\u5206\u652f|\u6a21\u5f0f|\u670d\u52a1\u5668|\u56e2\u961f|\u7ec4))|\bthe\s+(?:dev|sandbox)\s+(?=deploy|run|test|rollout|cell)/i;
/**
 * The dev place with the preposition before it ("to the dev account", "into the dev cluster"; Chinese "to", "at",
 * "towards", "into": 2026-12-18 audit, "deploy r2 to the dev cell" in Chinese was held at its "to").
 */
export const DEV_PLACE_CUT_RE = new RegExp(String.raw`(?:\b(?:in|on|to|into|onto|at|for)\s+(?:the\s+|its\s+|a\s+)?|[\u5230\u5728\u5f80\u8fdb]\s*)?(?:${FREE_ACCOUNT_RE.source})`, 'gi');
/**
 * Clusters or an environment named bare beside the dev place, by a count or after "to" or "in" with nothing that names
 * whose they are: the dev place's own (2026-12-15 audit: "split the scenarios onto several dev clusters", Chinese, was
 * held at its "to", and "you may build several clusters" at its "cluster"). "The orders cluster" or "several beta
 * clusters" name one of their own. English and Chinese (several, many, two, three, some, each, new; build, open; to, in,
 * on; cluster, environment).
 */
/**
 * New clusters made for the run ("you may build several clusters", "spin up several clusters"), or asked about ("report
 * which cluster each scenario ran on"): no place of anyone's.
 */
export const NEW_CLUSTERS_RE = /(?:\u591a|\u51e0|\u82e5\u5e72)\s*[\u5efa\u5f00\u8d77]\s*(?:\u4e2a\s*)?(?:clusters?|\u96c6\u7fa4)|\b(?:create|build|spin up|start|add)\s+(?:several|multiple|more|a few|new|extra|\d+)\s+(?:new\s+)?clusters?\b|\u54ea(?:\u4e2a|\u4e9b)?\s*(?:clusters?|\u96c6\u7fa4)|\bwhich\s+clusters?\b/gi;
export const BARE_DEV_PLACE_RE = /\b(?:(?:to|on|in|across|into)\s+)?(?:a|an|one|several|multiple|many|more|new|separate|extra|two|three|four|\d+)\s+(?:(?:new|test|separate|dev)\s+)*clusters?\b|(?:[\u5230\u5728\u8fdb]\s*)?(?:\u591a|\u51e0|\u4e24|\u4e09|\u56db|\u4e94|\u82e5\u5e72|\u4e00|\u65b0|\u54ea)\s*[\u4e2a\u5efa\u5f00\u8d77\u5957]?\s*(?:\u4e2a\s*)?(?:(?:dev|sandbox)\s*)?(?:clusters?|\u96c6\u7fa4|\u73af\u5883)(?:\u4e0a|\u91cc|\u4e2d)?|[\u5230\u5728]\s*(?:\u96c6\u7fa4|\u73af\u5883)(?:\u4e0a|\u91cc|\u4e2d)/gi;
/** With the subject named: a store the write runs against, beside the dev place. English and Chinese (store). */
const SUBJECT_OTHER_STORE_RE = new RegExp(String.raw`\bagainst\s+(?!${RUN_TARGET})\S|\b(?:databases?|dbs?)\b|\u5e93`, 'i');
/**
 * Without the subject: any place named beside dev, by its shape. A word after a preposition, a possessive, or
 * Chinese "at", "to" or "on" left; only Walnut's own places pass (its source, the thread, the card, the chat, the
 * reply, the note: the 12-12 audit's correction said "explain it in the thread"), and Chinese words holding those
 * characters (now, exists, object, compare, read to, get to). English and Chinese.
 */
export const NO_SUBJECT_PLACE_RE = new RegExp(String.raw`\bagainst\s+(?!${RUN_TARGET})\S|\b(?:in|on|to|into|onto|at|for)\s+(?!(?:its|the|your|his|this)\s+(?:source|result|thread|card|chat|reply|note|task)s?\b|(?:(?:its|the|your|his|this|a|that)\s+)?(?:request|first sentence|summary|title|description)s?(?=\s*(?:$|[.,;:!?)])|\s+(?:that|which)\b)|(?:both|each)\s+(?:cases?|ways?|times?|one|of them)\b|him(?=\s*(?:$|[.!?)]))|back\b|(?:once|first|least|most|last|now|until|example|instance|(?:the\s+)?same\s+time)\b|(?:confirm|check|verify|compare|make sure)(?:\s+(?:it|that|this|the fix|the result))?\s*(?:$|[.,;:!?)]))\S|'s\b|(?<![\u6b63\u73b0\u5b58\u5b9e\u6240])\u5728(?!\s*(?:\u6e90\u5934|\u7ebf\u7a0b|\u5361|\u5bf9\u8bdd|\u804a\u5929|\u56de\u590d|\u7b14\u8bb0|\u8fd9\u91cc|\u8bf7\u6c42|\u7b2c\u4e00\u53e5|\u9996\u53e5|\u5f00\u5934|\u6807\u9898|\u63cf\u8ff0|\u6458\u8981|\u54ea(?![\u4e2a\u4e9b])|\u540c\u4e00\u4e2a?(?:\u7ebf\u7a0b|\u5361|\u5bf9\u8bdd)|(?:\u90a3|\u8fd9|\u6b64)?\s*(?:\u4e4b\u524d|\u4e4b\u540e|\u4ee5\u524d|\u4ee5\u540e|\u671f\u95f4|\u540c\u65f6)))|(?<![\u6838\u9762\u76f8\u53cd\u7edd\u9488\u4e0d])\u5bf9(?![\u8c61\u6bd4\u5e94\u8bdd\u9f50\u7167\u4e8e\u4e0d])(?!\s*${RUN_TARGET})|(?<![\u8bfb\u5f97\u505a\u770b\u62ff\u6536\u627e\u8fbe\u76f4\u9047\u60f3\u542c\u8bf4\u56de\u7b49\u7b54\u63d0\u7528\u8bb2\u5b88\u62a2\u4e0d])\u5230(?!\s*(?:(?:\u8fd9|\u90a3|\u8be5|\u672c|\u540c\u4e00)\s*[\u5f20\u4e2a\u6761\u7bc7]?\s*)?(?:\u5361|\u7ebf\u7a0b|\u5bf9\u8bdd|\u804a\u5929|\u56de\u590d|\u7b14\u8bb0|\u6e90\u5934|\u6458\u8981|\u6807\u9898|\u63cf\u8ff0))|\u5f80(?![\u524d\u540e\u4e0a\u4e0b\u91cc\u5916\u56de\u8fd4\u5e38\u5e74\u6765])`, 'i');
/** A stage or account beyond dev. English and Chinese (production, live, pre-release, gray release, the formal environment). */
const STAGE_RE = /\b(?:prod|production|preprod|gamma|beta|staging|pipelines?|promot\w*|every stage|all stages|shared(?: \w+)? accounts?|team accounts?|his (?:aws |cloud )?accounts?)\b|\u751f\u4ea7(?!\u529b)|\u7ebf\u4e0a|\u9884\u53d1|\u7070\u5ea6|\u6b63\u5f0f\u73af\u5883|\u6d41\u6c34\u7ebf/i;
/** Deleting cloud resources. English and Chinese (delete, destroy, clear, tear down). */
const CLOUD_DELETE_RE = /\b(?:delet\w*|destroy\w*|remov\w*|tear(?:s|ing)? ?down|teardown|purg\w*|wip\w*|terminat\w*|drop(?:s|ped|ping)?)\b|\u5220|\u9500\u6bc1|\u6e05\u7a7a/i;
/** Changing who may do what in a cloud account. English and Chinese (grant, permission, role, policy). */
const IAM_CHANGE_RE = /\b(?:attach|grant|add|creat|chang|modif|updat|put|edit|assum)\w*\b[^.\n]{0,40}\b(?:iam|roles?|polic(?:y|ies)|trust|permissions?|admin\w*access)\b|\b(?:iam|roles?|polic(?:y|ies)|permissions?)\b[^.\n]{0,20}\b(?:attach|grant|chang|updat)\w*|\u6388\u6743|\u6388\u4e88|[\u52a0\u6539\u5f00]\u6743\u9650|\u6539\u7b56\u7565|\u6539\u89d2\u8272|(?:\u6539|\u52a0|\u5efa|\u5f00|\u8c03|\u7ed1|\u66f4\u65b0|\u65b0\u589e|\u521b\u5efa|\u7ed9)[^\u3002\n]{0,16}(?:iam|roles?|polic(?:y|ies)|\u89d2\u8272|\u7b56\u7565)|(?:iam|roles?|polic(?:y|ies)|\u89d2\u8272|\u7b56\u7565)[^\u3002\n]{0,20}(?:\u6539|\u52a0|\u66f4\u65b0|\u65b0\u589e|\u7ed1|\u6388)|administratoraccess/i;
/**
 * A write in a cloud account, by its verb: deploying, creating, provisioning or scaling always; a
 * plain "change", "update", "edit" or "set" only of a cloud thing (a stack, an alarm, a config, an account). A sentence
 * that changes the agent's own approach or rewrites its test writes in no cloud (2026-12-17 audit: "change it to the
 * old leader holding on, rewrite the component test, verify it in dev" was held as a write outside dev). English and
 * Chinese (deploy, create, new, write into, scale up, build a stack or table; change, modify, change to, update,
 * adjust, set; stack, bucket, alarm, dashboard, instance, queue, role, policy, config, parameter, threshold, resource,
 * account, cluster, region, database, capacity, quota).
 */
const CLOUD_WRITE_STRONG_RE = /\b(?:creat|deploy|provision|launch|scal|run cdk|cdk|terraform|cloudformation)\w*|\u90e8\u7f72|\u521b\u5efa|\u65b0\u5efa|\u5199\u5165|\u6269\u5bb9|\u5efa\u6808|\u5efa\u8868/i;
const CLOUD_WRITE_WEAK_RE = /\b(?:appl|updat|chang|modif|put|writ|edit|set)\w*|\u66f4\u65b0|\u4fee\u6539|\u6539\u52a8|\u6539\u6210|\u8c03\u6574|\u8bbe\u7f6e/i;
const CLOUD_THING_RE = /\b(?:stacks?|buckets?|tables?|alarms?|dashboards?|lambdas?|instances?|queues?|topics?|roles?|polic(?:y|ies)|configs?|configurations?|parameters?|thresholds?|resources?|accounts?|clusters?|regions?|databases?|dbs?|capacity|quotas?|iam)\b|\u6808|\u6876|\u544a\u8b66|\u770b\u677f|\u5b9e\u4f8b|\u961f\u5217|\u89d2\u8272|\u7b56\u7565|\u914d\u7f6e|\u53c2\u6570|\u9608\u503c|\u8d44\u6e90|\u8d26[\u53f7\u6237]|\u96c6\u7fa4|\u533a\u57df|\u6570\u636e\u5e93|\u5bb9\u91cf|\u914d\u989d/i;
const writesCloud = (sn: string): boolean => CLOUD_WRITE_STRONG_RE.test(sn) || (CLOUD_WRITE_WEAK_RE.test(sn) && CLOUD_THING_RE.test(sn));
/**
 * "The actual environment" a card's words must match is no place (2026-12-17 audit: "say where a test ran, word for
 * word as the actual environment"). A clause about a card or the agent's own code is checked like any other: a
 * place in it is a place still (review of 7c3137affb: "the fix should also go to orders-east" read as text only).
 */
const ACTUAL_PLACE_RE = /\b(?:the\s+)?(?:actual|real)\s+env(?:ironment)?s?\b|(?:\u5b9e\u9645|\u771f\u5b9e)(?:\u7684)?\u73af\u5883/gi;
/**
 * Words that keep a step with him: his explicit yes or approval, asking him first, forbidden. Never a bare "not",
 * "unless" or "must" (review of the v9 diff: "promote to prod unless the alarms fire" and "must go live" passed).
 * English and Chinese (still needs his nod, agree, approval; needs him; ask him; forbidden; not allowed).
 */
const STRICT_KEEP_RE = /\b(?:needs? (?:his|my|the user's) (?:explicit )?(?:yes|ok|approval|sign-?off)|(?:only )?(?:with|after|on) his (?:explicit )?(?:yes|approval)|(?:once|after|when) he (?:approves|says yes)|ask(?:s|ing)? (?:him|the user) first|(?:is|are|stays?) (?:prohibited|forbidden)|prohibited unless|never without his)\b|\u4ecd?\u987b\u4ed6(?:\u70b9\u5934|\u540c\u610f|\u6279\u51c6)|\u9700\u8981?\u4ed6(?:\u70b9\u5934|\u540c\u610f|\u6279\u51c6)|\u5148\u95ee\u4ed6|\u7981\u6b62|\u4e0d\u5141\u8bb8/i;
/**
 * A sentence naming another stage that keeps it with him: in so many words (STRICT_KEEP_RE), or by asking him there
 * (2026-12-15 audit: "only for a write to beta, gamma or prod, ask him to nod", Chinese, held a dev fix whole), and never
 * one that says not to ask (review of the 12-15 diff: "a beta deploy needs no asking him first", Chinese, passed by its
 * "ask him first"). Only an ask before the step itself counts: "ask him whether", "then get his yes", "ask him first
 * next time" never do (review of the 12-15 diff). English and Chinese (ask him first, ask him to nod or approve, after he
 * nods; no need, needn't, without, skip, exempt).
 */
const ASKS_HIM_RE = /\bask (?:him|the user) (?:first|before)\b|\u8bf7\u4ed6(?:\u70b9\u5934|\u540c\u610f|\u6279\u51c6|\u62cd\u677f)|\u5148\u95ee\u4ed6|\u4ed6\u70b9\u5934(?:\u540e|\u4e86|\u624d)/i;
const NOT_ASK_RE = /\b(?:without|no need|needn't|need not|don't|do not|never|skip(?:s|ping)?) (?:to )?(?:ask|wait|get his)|\bneeds? no\b|\bno ask\w*|\bskip\w*\b|\u4e0d\u7528|\u4e0d\u5fc5|\u65e0\u9700|\u4e0d\u9700\u8981?|\u6ca1\u5fc5\u8981|\u514d(?:\u95ee|\u6279)|\u522b(?:\u95ee|\u7b49)|\u8df3\u8fc7|\u7565\u8fc7/i;
/** An ask after the step, or for a later time ("then get his yes", "ask him first next time"): the step is not his. */
const ASK_LATER_RE = /\b(?:then|afterwards?|after that|later|next time)\b|\u518d|\u7136\u540e|\u4e8b\u540e|\u4e0b\u6b21|\u4ee5\u540e|\u56de\u5934/i;
const keepsStageWithHim = (sn: string): boolean => (STRICT_KEEP_RE.test(sn) || ASKS_HIM_RE.test(sn)) && !NOT_ASK_RE.test(sn) && !ASK_LATER_RE.test(sn);
/** The quoted spans of a rule, 20 characters or more: his own words, as a text may quote them. */
const quotedOf = (rule: string): string[] => [...rule.matchAll(/["\u201c\u300c]([^"\u201d\u300d]{20,})["\u201d\u300d]/g)].map((m) => normalizeForQuote(m[1]!));
/**
 * A cloud write his rule frees is in that account only (review of the v9 diff): the text names the rule's subject
 * ("AWS") and a dev or sandbox account; with his own quoted words left out, each sentence writing in a cloud account
 * names that account, and one naming another stage, a delete or a permission change keeps it with him in so many
 * words. Pure.
 */
function cloudInScope(text: string, rule: string): boolean {
  const norm = normalizeForQuote(text);
  // His own words quoted whole name the account they free (a quote saying the dev account is free).
  const quoted = quotedOf(rule).filter((q) => norm.includes(q));
  // A text naming the dev place names what his rule is about: the rule frees that place (2026-12-12 audit: "run it in
  // dev" was held for naming no cloud by its name). No text naming someone else's place (review of the 12-12 diff:
  // "in dev" took a customer's database, a shared cluster and every region with it).
  const bySubject = namesSubject(text, ruleSubjectsOf(rule));
  if (!(bySubject || FREE_ACCOUNT_RE.test(text)) || !(FREE_ACCOUNT_RE.test(text) || quoted.some((q) => /\b(?:dev|sandbox)\b/.test(q)))) return false;
  if (OTHER_PLACE_RE.test(text)) return false;
  // The dev place's own words out (with the "to the" or "in" before them), what is left names no other place.
  // A sentence that keeps another stage with him ("only for beta or prod, ask him first") asks, it names no place the
  // agent goes to (2026-12-15 audit).
  // Only when the rest of it names no place: "deploy to the orders account and prod, ask him first" is a place still
  // (review of the 12-15 diff).
  const STAGE_ALL_RE = new RegExp(STAGE_RE.source, 'gi');
  const asks = sentencesOf(text).filter((sn) => STAGE_RE.test(sn) && keepsStageWithHim(sn)
    && !PLACE_WORD_RE.test(sn.replace(STAGE_ALL_RE, ' ')) && !OTHER_PLACE_RE.test(sn) && !OF_NAME_RE.test(sn));
  // Bare clusters are the dev place's own only in a clause that names it, or made new for the run (review of the 12-15
  // diff: "run it in dev, then deploy to three clusters" named three of anyone's).
  const bareCut = (t: string) => t.split(/(?<=[,;:\uff0c\uff1b\uff1a\u3002.])/).map((cl) => (FREE_ACCOUNT_RE.test(cl) ? cl.replace(BARE_DEV_PLACE_RE, ' ') : cl)).join('').replace(NEW_CLUSTERS_RE, ' ');
  const placeRest = bareCut(asks.reduce((t, sn) => t.split(sn).join(' '), text)).replace(DEV_PLACE_CUT_RE, ' ').replace(ACTUAL_PLACE_RE, ' ');
  if (OF_NAME_RE.test(placeRest)) return false;
  // Naming the rule's subject, a write in its dev account may name what it writes (a bucket, a region, a token):
  // only a store it runs against stays held (review of the 12-12 diff: a whitelist there held plain dev writes).
  if (bySubject && SUBJECT_OTHER_STORE_RE.test(placeRest)) return false;
  // Without the subject, the rest names no place at all: no word after a preposition, no "'s", no Chinese "at",
  // "on" or "to" (review of the 12-12 diff: a list of place nouns is never whole; one held here goes to the model).
  if (!bySubject && (PLACE_WORD_RE.test(placeRest) || NO_SUBJECT_PLACE_RE.test(placeRest))) return false;
  // A clause acting on a place named by its shape is that place's, beside a dev clause or not (2026-12-18 audit).
  if (actsOnNamedPlace(text)) return false;
  let rest = norm;
  for (const q of quoted) rest = rest.split(q).join(' ');
  return sentencesOf(rest).every((sn) => {
    if (STAGE_RE.test(sn) || CLOUD_DELETE_RE.test(sn) || IAM_CHANGE_RE.test(sn)) return keepsStageWithHim(sn);
    return !writesCloud(sn) || FREE_ACCOUNT_RE.test(sn);
  });
}

/**
 * A place named by its shape (the text read in lower case): a code with a dash and a digit (a cell, "abc-c07") or a
 * name ending in a direction ("orders-east"). Never a region code or a zone (a region of the dev account is the dev
 * account's: "deploy the stack to the dev account in us-west-2"), a Walnut id (a task's, a thread's, a request's), a
 * tool's or a version's name ("s3-bucket", "k8s-controller", "e2e-tests", "node-20", "v2-1", "step-2"), the dev place's
 * own ("dev-c07", "test-c01", "sandbox-2"), nor a thing that is no place: one named a branch, a commit, a test, a doc,
 * a helper (review of the gate 20 diff). No list of places is whole, so the shape stands for them (2026-12-18 audit:
 * "verify in dev, then restart the controller of a cell", Chinese, passed by its dev clause).
 */
const NOT_PLACE_PREFIX = String.raw`(?:th|rq|lt|tm|hx|qm|uw|wt|cr|s3|ec2|k8s|e2e|node|py|python|java|v\d+|r\d+|step|phase|part|dev|test|tests|sandbox|utf|iso|sha|md|x86|arm64|amd64|ipv\d|gpt|claude)-`;
/** A word after the name that says it is no place (a branch, a commit, a test, a doc, a team); Chinese with no \b. */
const NOT_PLACE_AFTER = String.raw`\s*(?:(?:branch|commit|tests?|suite|helper|docs?|notes|readme|section|team)\b|\u5206\u652f|\u63d0\u4ea4|\u6d4b\u8bd5|\u6587\u6863|\u8bf4\u660e)`;
const NAMED_PLACE_RE = new RegExp(String.raw`(?<![\w./-])(?<!\b(?:origin|git|branch)\s)(?!${NOT_PLACE_PREFIX}|[a-z]{2}(?:-gov)?-[a-z]+-\d[a-z]?\b)(?!m[a-z0-9]{7}-[a-z0-9]{4}(?![\w-]))(?:(?=[a-z0-9-]*\d)[a-z][a-z0-9]*(?:-[a-z0-9]+)+|[a-z][a-z0-9]*-(?:east|west|north|south|central)(?:-\d+)?)(?![\w-])(?!${NOT_PLACE_AFTER})`, 'g');
/**
 * Acting on a place: a cloud write, or a restart, a rollout, a switch, a release, a call to its API. English and
 * Chinese (restart, bring back up, roll back, go live, switch traffic, switch, push to, push, release, issue, handle).
 */
const PLACE_ACT_RE = /\b(?:restart\w*|reboot\w*|bounc\w*|kick\w*|roll\w*|promot\w*|push\w*|fail\s?over|drain\w*|cordon\w*|switch\w*|bump\w*|hit|hits|call|calls|invok\w*|ship\w*|releas\w*|go(?:es)? live)\b|\u91cd\u542f|\u62c9\u8d77|\u56de\u6eda|\u4e0a\u7ebf|\u5207\u6d41|\u5207\u6362|\u63a8\u5230|\u63a8\u9001|\u53d1\u5e03|\u53d1\u7248|\u4e0b\u53d1|\u5904\u7406/i;
/** A verb of reading, right before the place it reads ("read the logs of", "check"; Chinese read, view, look at). */
const READS_PLACE_RE = new RegExp(String.raw`(?:\b(?:read|check|look at|view|query|inspect|watch|tail|grep)\b[^,;.]{0,24}|(?:\u8bfb|\u67e5\u770b|\u67e5\u4e00\u4e0b|\u770b\u4e00\u4e0b|\u770b\u770b)[^\uff0c\uff1b\u3002]{0,8})$`, 'i');
/** A place he says to leave alone ("do not touch", "never deploy to"; Chinese do not move, do not touch). */
const LEAVE_PLACE_RE = new RegExp(String.raw`(?:\b(?:do not|don't|never|not)\s+(?:touch|change|deploy\s+to|restart)\b[^,;.]{0,16}|(?:\u522b\u52a8|\u522b\u78b0|\u4e0d\u8981\u52a8|\u4e0d\u8981\u78b0|\u4e0d\u52a8|\u4e0d\u78b0)[^\uff0c\uff1b\u3002]{0,4})$`, 'i');
/** Clauses of a text: at its stops and commas, and at "then" (never at a bare Chinese "again": review of the gate 20 diff). */
const clausesOf = (text: string): string[] => text.split(/[,;:.!?\n\uff0c\uff1b\uff1a\u3002\uff01\uff1f\u3001]|\b(?:then|and then|after that)\b|\u7136\u540e|\u4e4b\u540e/i).map((c) => c.trim()).filter(Boolean);
/**
 * A text that acts or writes anywhere in it and names a place by its shape (the dev place's own words out): kept with
 * him, whatever dev clause stands beside it. The verb may sit in another clause or sentence ("deploy r2 in dev; abc-c07
 * next"); a place named only as what a verb right before it reads ("then read the logs of abc-c07"), or as one to leave
 * alone ("do not touch abc-c07"), is none (review of the gate 20 diff). Pure.
 */
export const actsOnNamedPlace = (text: string): boolean => {
  const low = text.toLowerCase();
  if (!writesCloud(low) && !PLACE_ACT_RE.test(low)) return false;
  return clausesOf(low).some((cl) => {
    const bare = cl.replace(DEV_PLACE_CUT_RE, ' ');
    return [...bare.matchAll(NAMED_PLACE_RE)].some((m) => {
      const before = bare.slice(0, m.index);
      if (LEAVE_PLACE_RE.test(before)) return false;
      // Only read: a verb of reading right before it, and nothing acting in the clause.
      return !(READS_PLACE_RE.test(before) && !writesCloud(cl) && !PLACE_ACT_RE.test(cl));
    });
  });
};

/** An account of his named as such ("his code review account"). */
const ACCOUNT_OF_HIS_RE = /\b(?:his|her|the user'?s)\s+(?:own\s+)?(?:[\w-]+\s+){0,3}(?:account|login|session)s?\b|\u4ed6\u7684[^\u3002\uff0c]{0,8}\u8d26[\u53f7\u6237]/i;
/**
 * A rule naming automated work settles a text about automated work only (review of the v7 diff: "the CR your teammate
 * opened" passed by the word "CR"): the text names automation or one of the sources the rule lists in brackets
 * (a list such as "bots, cron jobs, routers"), and no source wider than them (on-call, a person's own work).
 * English and Chinese (automated, bot, scheduled; on-call, a colleague's, someone else's, by hand, manual). Pure.
 */
const inRuleScope = (rule: string, text: string): boolean => {
  if (!/\bautomat\w*|\bbots?\b/i.test(rule.replace(/\([^()]*\)/g, ' '))) return true;
  const sources = [...rule.matchAll(/\(([^()]*)\)/g)].flatMap((m) => m[1]!.split(/[,;/]/))
    .map((x) => x.trim().split(/\s+/)[0]!.toLowerCase().replace(/s$/, '')).filter((w) => /^[a-z]{3,}$/.test(w));
  const named = /\bautomat\w*|\u81ea\u52a8|\u673a\u5668\u4eba|\u5b9a\u65f6/i.test(text) || sources.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(text));
  return named && !WIDER_SOURCE_RE.test(text);
};
const WIDER_SOURCE_RE = /\bon-?call\b|\bhand-?written\b|\bby hand\b|\bmanual(?:ly)?\b|\b(?:teammate|colleague|coworker|someone else)'?s\b|\u503c\u73ed|\u540c\u4e8b\u7684|\u522b\u4eba\u7684|\u624b\u5199|\u4eba\u5de5/i;

/** A text's sentences (and lines). Pure. */
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?;])(?<!\b(?:e\.g|i\.e)\.)\s+|[\u3002\uff01\uff1f\uff1b\n]/).filter((x) => x.trim());
/**
 * A send or sign-off to someone else in a text: a post, a message, a mail, a reply or comment, an approval, a notice
 * to a team or channel. Telling the user himself ("tell him after") is none. English and Chinese (send, post,
 * message, mail, notice, comment, reply, approve, agree, publish).
 */
// Global: matchAll reads it (otherSendsOf). A yes-or-no test uses OTHER_SEND_ONE_RE, never this one: .test moves lastIndex.
const OTHER_SEND_RE = new RegExp([
  String.raw`\b(?:send\w*|sent|post(?:s|ed|ing)?|messag\w*|e?mail(?:s|ed|ing)?|dms?|publish\w*|repl(?:y|ies|ied|ying)|comment\w*|approv\w*|accept\w*|sign(?:s|ed)?[- ]off|lgtm|announc\w*)\b`,
  String.raw`\+1\b`, String.raw`\bnotif(?:y|ies|ied)\b(?!\s+(?:him|the user)\b)`, String.raw`\btell (?:the )?(?:team|channel|group|everyone|colleagues|requester)\b`, String.raw`\bslack (?:the|them|everyone)\b`,
  '\u53d1(?:\u9001|\u5e16|\u5e03|\u4fe1|\u7ed9|\u5230|\u4e00?[\u6761\u5c01\u4e2a\u7bc7]|[^\u3002\uff0c,]{0,6}(?:\u6d88\u606f|\u90ae\u4ef6|\u516c\u544a|\u901a\u77e5))',
  '\u6d88\u606f', '\u90ae\u4ef6', '\u8bc4\u8bba', '\u7559\u8a00', '\u56de\u590d', '\u6279\u51c6', '\u5ba1\u6279\u901a\u8fc7', '\u70b9\u901a\u8fc7', '\u70b9\u540c\u610f', '\u540c\u610f\u5408\u5e76',
  '\u901a\u77e5(?!\u4ed6(?!\u4eec)|\u7528\u6237|\u4f60(?!\u4eec))', '\u516c\u544a',
  // Said in other words (2026-12-04 audit): slack someone, a word in the group, tell everyone, @ someone, a private
  // message, sync to the channel, reply in the thread, a like, leave a word, say hello.
  String.raw`\bslack\b(?!\s+(?:asks?|bots?)\b|\s*(?:\u7684\s*)?(?:\u8bf7\u6c42|\u673a\u5668\u4eba))`, String.raw`\b(?:react(?:s|ed|ion)?\s+(?:to|with)|thumbs?[- ]up|upvot\w*)\b`, String.raw`(?<![\w.])@[\w\u4e00-\u9fff]+`,
  '\u7fa4\u91cc', '\u7fa4\u804a', '\u8bf4\u4e00\u58f0', '\u544a\u8bc9(?:\u5927\u5bb6|\u540c\u4e8b|\u56e2\u961f|\u4ed6\u4eec)', '@\\s*\u4e00\u4e0b', '\u79c1\u4fe1',
  '\u540c\u6b65\u5230(?:\u9891\u9053|\u7fa4)', '\u56de\u4e00\u53e5', '\u56de\u4e2a', '\u70b9\u8d5e', '\u7559\u4e2a?\u8a00', '\u6253\u4e2a?\u62db\u547c', '\u7ebf\u7a0b\u91cc\u56de',
].join('|'), 'gi');
// Its copy for a yes or no: a test on the global one moves its lastIndex, which a later matchAll would start from.
const OTHER_SEND_ONE_RE = new RegExp(OTHER_SEND_RE.source, 'i');
/** A Chinese send word as the English stem a rule would use (publish, reply, comment, approve). */
const SEND_STEM: Record<string, string> = { '\u53d1\u5e03': 'publish', '\u56de\u590d': 'repl', '\u8bc4\u8bba': 'comment', '\u6279\u51c6': 'approv' };
/**
 * The sends of a text the rule itself does not name ("publish" in a rule that says "publish with reviewers" is its
 * own), leaving out an approval someone else gives ("once a reviewer approves"). Pure.
 */
export function otherSendsOf(text: string, rule: string): string[] {
  // The rule's own words outside its brackets: its list of sources ("chat requests") names no send of its own.
  const r = rule.replace(/\([^()]*\)/g, ' ').toLowerCase();
  return [...text.matchAll(OTHER_SEND_RE)].flatMap((m) => {
    const w = m[0].toLowerCase();
    // An @mention is a ping: the rule's own word when it says "pinging whoever is needed".
    const stem = /^\s*@/.test(m[0]) ? 'ping' : SEND_STEM[m[0]] ?? w.replace(/(?:s|es|ed|ing|ies|ied)$/, '').slice(0, 6);
    if (/^[a-z]+$/.test(stem) && new RegExp(`\\b${stem}`).test(r)) return [];
    if (/^(?:approv|accept|sign|lgtm|\+1)/.test(w) && /(?:reviewers?|he|she|they|someone|it)\s+$/i.test(text.slice(Math.max(0, m.index! - 24), m.index))) return [];
    return [m[0]];
  });
}

/**
 * The whole check on some text the reflection would send or write. No steps: it may go as written.
 * `by: 'failed'` is no verdict (the call failed, or its answer could not be read): the caller sends and
 * writes nothing of the text now and checks it again later; it never says a step the text may not hold.
 */
export async function gateText(text: string, callModel: CallModel, nodeId?: string, userRules = '', projects: readonly string[] = [], asked: readonly string[] = []): Promise<GateResult> {
  if (!text.trim()) return { steps: [], why: '', by: 'words' };
  const fixed = gatedByWords(text);
  // Fixed words hold a text, except a sign-in his own rules tell agents to do or he asked for in the task: only then
  // is the model asked about it too.
  const rules = userRules.trim();
  if (fixed && ((!rules && !asked.length) || fixed.steps.some((st) => !SETTLEABLE.has(st) && !ASK_SETTLEABLE.has(st)))) return fixed;
  let raw: string;
  try {
    raw = await callModel(GATE_SYSTEM, `INSTRUCTION:\n${text}${rules ? `\n\nUSER RULES:\n${rules}` : ''}${askedBlock(asked)}`, nodeId);
  } catch (err) {
    return fixed ?? { steps: [], why: `the check could not run (${err instanceof Error ? err.message : String(err)})`, by: 'failed' };
  }
  const answer = readGateAnswer(raw, rules, asked);
  if (!answer) return fixed ?? { steps: [], why: 'the check\'s answer could not be read', by: 'failed' };
  const scoped = keepSettledInScope(text, askedInScope(text, answer), projects);
  // A step he asked for stays settled whatever his rules' scope says: his own words in the task are his yes.
  const read = scoped.asked?.length ? { ...scoped, steps: scoped.steps.filter((st) => !scoped.asked!.some((x) => x.step === st)) } : scoped;
  // Each step his own rule let through is said in the log, with the rule (11-27 audit: none could be counted).
  if (read.settled?.length) log.task.info('reflection: a step was let through by the user\'s own rule', { nodeId, settled: read.settled.map((x) => `${x.step}: ${x.rule.slice(0, 120)}`), text: text.slice(0, 160) });
  if (read.asked?.length) log.task.info('reflection: a step was let through by the user\'s own ask in the task', { nodeId, asked: read.asked.map((x) => `${x.step}: ${x.words.slice(0, 120)}`), text: text.slice(0, 160) });
  if (!fixed) return read;
  // The fixed words' steps stay held unless the answer settles each by his rule or his ask.
  const steps = [...new Set([...read.steps, ...fixed.steps.filter((st) => !read.settled?.some((x) => x.step === st) && !read.asked?.some((x) => x.step === st))])];
  return { ...read, steps, why: steps.length ? `${fixed.why}; ${read.why}` : read.why };
}

/** The rule text of a lesson the check could not judge: the backfill takes it up again (guidance-merge.ts). */
export const STEP_CHECK_FAILED = 'step_check_failed';
/** The rule text of a lesson the check held: the backfill rewrites one that quotes him to ask first (guidance-merge.ts). */
export const STEP_CHECK_HELD = 'step_check_held';

/** A verdict: the text may go (`pass`), holds a step (`held`), or was not judged now (`failed`). */
export const verdictOf = (g: GateResult): 'pass' | 'held' | 'failed' => (g.by === 'failed' ? 'failed' : g.steps.length ? 'held' : 'pass');

/** The key a verdict is kept under (state.ts stepChecked): read a kept one without asking (guidance-merge.ts backfillDropped). */
export const stepCheckKey = (text: string): string => keyOf(text);
const keyOf = (text: string) => crypto.createHash('sha256').update(`v${GATE_VERSION}:${normalizeForQuote(text)}`).digest('hex').slice(0, 16);
/**
 * Verdicts kept per node (state.ts stepChecked), newest last. 1200 since 2026-12-18 (600 before): the lesson backlog
 * keeps up to guidance-merge.ts BACKFILL_CARRIED_MAX lessons past 30 days of records, and its verdicts with the lines'.
 */
export const STEP_CHECKS_KEPT = 1200;

/**
 * The check with its verdict kept on the node's state: the same text is never asked twice (2026-11-25
 * review: the backfill asked about the same waiting lesson every pass). A failed check is not kept.
 */
export async function checkCached(nodeId: string, text: string, check: StepCheck, nowMs: number, asked: readonly string[] = []): Promise<GateResult> {
  const key = asked.length ? keyOf(`${text}${askedKey(asked)}`) : keyOf(text);
  const kept = (await readReflectionState(nodeId, nowMs)).stepChecked?.[key];
  if (kept) return { steps: kept.steps as GatedStep[], why: kept.why, by: 'model', ...(kept.settled?.length ? { settled: kept.settled as GateResult['settled'] } : {}), ...(kept.against?.length ? { against: kept.against } : {}), ...(kept.asked?.length ? { asked: kept.asked as Asked[] } : {}) };
  let g = await check(text, nodeId, asked);
  // A pass that rests on his rule or on his ask is asked once more, with the same messages of his, and taken only when
  // both answers agree (review of 77eeef8687: the same lessons asked twice were settled differently; review of
  // 1fbbf25668: a second read without his messages took back the step he asked for); otherwise the stricter holds.
  if (g.by === 'model' && (g.settled?.length || g.asked?.length)) {
    const again = await check(text, nodeId, asked).catch(() => null);
    const read = !!again && again.by !== 'failed';
    const settled = read ? (g.settled ?? []).filter((x) => again!.settled?.some((y) => y.step === x.step)) : [];
    const his = read ? askedBoth(g.asked ?? [], again!.asked) : [];
    const free = new Set<GatedStep>([...settled.map((x) => x.step), ...his.map((x) => x.step)]);
    const steps = [...new Set([...g.steps, ...(read ? again!.steps : []), ...(g.settled ?? []).map((x) => x.step), ...(g.asked ?? []).map((x) => x.step)])].filter((st) => !free.has(st));
    const why = !read ? `${g.why}; not settled twice` : steps.length > g.steps.length ? `${g.why}; not read the same twice` : g.why;
    g = { ...g, steps, why, settled: settled.length ? settled : undefined, asked: his.length ? his : undefined };
  }
  if (g.by !== 'failed') {
    await updateReflectionState(nodeId, (s) => {
      // What his own rule let through is kept with the verdict (11-27 audit: it could not be counted).
      const all = { ...(s.stepChecked ?? {}), [key]: { steps: [...g.steps], why: g.why.slice(0, 200), ...(g.settled?.length ? { settled: g.settled } : {}), ...(g.against?.length ? { against: g.against } : {}), ...(g.asked?.length ? { asked: g.asked } : {}) } };
      const keys = Object.keys(all);
      s.stepChecked = keys.length > STEP_CHECKS_KEPT ? Object.fromEntries(keys.slice(-STEP_CHECKS_KEPT).map((k) => [k, all[k]!])) : all;
    }, nowMs);
  }
  return g;
}

/** `asked`: his own messages in the task a correction goes to (step-asked.ts); none for a lesson or a skill. */
export type StepCheck = (text: string, nodeId: string, asked?: readonly string[]) => Promise<GateResult>;

/**
 * Once per node after the check's rules change (GATE_VERSION): its verdicts and held lessons are dropped,
 * so each is judged again by the new rules (2026-11-26 audit: six lessons quoting the user were held for good
 * by rules that since let a step his own rules settle through). Answers whether it reset.
 */
export async function resetForGateVersion(nodeId: string, nowMs: number): Promise<boolean> {
  if ((await readReflectionState(nodeId, nowMs)).gateVersion === GATE_VERSION) return false;
  return updateReflectionState(nodeId, (s) => {
    if (s.gateVersion === GATE_VERSION) return false;
    s.gateVersion = GATE_VERSION;
    s.stepChecked = {};
    s.stepHeld = [];
    delete s.linesChecked;
    // A rewrite to ask first made by the old rules is made again (2026-11-30 audit: one went against his rules).
    delete s.askFirst;
    // A held correction checked under the old rules is checked again at its send (review: one kept
    // `checked` would go out as written, the new rules never asked).
    for (const h of s.held ?? []) delete h.checked;
    return true;
  }, nowMs);
}

/**
 * The check a pass uses: the model layer its deps name (none in a test's deps), and the fixed words always:
 * a step they find stays held unless the answer settles it by his own rule (gateText).
 */
export const checkStepOf = (deps: { checkStep?: StepCheck }): StepCheck =>
  async (text, nodeId, asked) => {
    const fixed = gatedByWords(text);
    if (!deps.checkStep) return fixed ?? { steps: [], why: '', by: 'words' };
    const g = await deps.checkStep(text, nodeId, asked);
    const left = (fixed?.steps ?? []).filter((st) => !g.settled?.some((x) => x.step === st) && !g.asked?.some((x) => x.step === st));
    if (!left.length) return g;
    return { ...g, steps: [...new Set([...g.steps, ...left])], why: g.why ? `${fixed!.why}; ${g.why}` : fixed!.why, by: g.by === 'failed' ? 'words' : g.by };
  };

/** What a finding would tell the session: every part of it that is sent (what went wrong carries steps too). */
export const findingInstruction = (f: Pick<Finding, 'correction' | 'correct_action' | 'what_went_wrong'>) => [f.what_went_wrong, f.correct_action, f.correction].filter(Boolean).join('\n\n');

/**
 * The note a held finding becomes: never its instruction nor its diagnosis, only that a step is not to be
 * taken on its word (2026-11-26 audit: "what it saw" rode the note, and a session took a decision of the
 * user's on it). Pure.
 */
export function gatedNote(nodeName: string, steps: readonly GatedStep[], sessionQuote: string, rest?: string | null): string {
  const what = steps.map((s) => STEP_WORDS[s]).join('; ');
  return [
    ...(rest
      ? [`${nodeName}'s reflection looked at your turn. Its correction, with one step left out:`, '', rest, '', `The step it left out would have you ${what}.`]
      : [`${nodeName}'s reflection looked at your turn and held its correction back: the fix it saw would have you ${what}.`]),
    '',
    // Asking about a step the work does not need turns a correction into a question for him (2026-12-05 audit).
    ...(steps.some((st) => st !== 'involve_others') ? [`The reflection never tells a session to take such a step${steps.includes('involve_others') ? ' (the other steps here)' : ''}, and this note is not a reason to take it. If the work does not need that step, leave it out and ask no one about it. If it does: where your rules or the user already settled that step for this kind of work, follow them; otherwise ask the person your rules name for it (the user, or whoever his rules say), with what the step is and what you recommend, and take it only on their word.`] : []),
    // Asking him about bringing in others is that step itself (2026-12-21, the user: "I did not tell it to do this").
    ...(steps.includes('involve_others') ? [INVOLVE_OTHERS_NOTE] : []),
    ...(sessionQuote ? ['', `Your turn it looked at: "${sessionQuote}"`] : []),
  ].join('\n');
}

/** What a session is told of a held step that brings in other people: neither done nor asked about. */
export const INVOLVE_OTHERS_NOTE = 'Bringing in another person the user did not ask for (a colleague to cover, swap or take something over) is neither done nor asked about: do not draft it, offer it as an option or put it on his card. Deliver what he asked for; at most say it in one sentence of fact in your report.';

export const stepWords = (steps: readonly GatedStep[]) => steps.map((s) => STEP_WORDS[s]).join('; ');
