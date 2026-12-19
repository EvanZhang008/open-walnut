/**
 * Each question he asks is its own thread (experiment `threads_each_question`; 2026-11-25, the user,
 * after a question he typed in a node's chat was merged into the thread of an earlier one on the
 * same subject: "each question I ask needs to have one thread, otherwise how can I track").
 *
 * With the switch on, a chat message of his that asks a question (asksQuestion) opens a thread of
 * its own whatever came right before it (threads-model.ts fileMessage), and no step of Walnut and no
 * node puts it into or under another thread while it waits for its answer (threads-model.ts
 * mergeThreads, ownQuestionRefusal): only he can, or a repeat of the very same words. A remark that
 * asks nothing keeps the old rules.
 *
 * Once its answer is in, it may join a thread on the same matter, and at any time when he asked for
 * it in his own words (2026-11-25, the same day: he typed one question as two messages seconds
 * apart, both were answered alike, and with a third card on that matter his Done read "look all
 * duplicated ... you need to combine them"; the node's merge was refused three times). What the
 * rule guards is a question of his going out of his sight unanswered, never two cards on one matter.
 *
 * Pure but for the switch, which the status sync and the prompt inputs set (experimental-cache.ts).
 * No store import here: the model and the stores import this.
 */
import { experimentCache } from '../experimental-cache.js';
import { parseCardAnswer } from '../user-status.js';
import type { OrgThread, ThreadMessage, ThreadState, ThreadWriter } from './threads-model.js';
import { followUpJoinsNow, threadsLayersNow } from './thread-layers-switch.js';
import { heldOpen, waitsForAnswer } from './thread-answer-facts.js';
import { matterHomeNow } from './thread-matter-home-switch.js';

const flag = experimentCache('threads_each_question', { kept: true });
/** The experiment as last read (user-status-sync.ts and prompt-inputs.ts set it). */
export const setEachQuestion = flag.set;
/**
 * The experiment as last read, for the filing: his question opens its own thread (threads-model.ts
 * fileMessage), and two such cards one reply answers become one (thread-one-reply.ts). The same with
 * threads_matter_home on (the lead's option A, 2026-12-13): a question of his is filed as today.
 */
export const eachQuestionFilingNow = flag.now;
/**
 * The experiment as last read, for the merge holds: the prompt's each-question rule, the
 * question-thread offers and status hints (isQuestionThread) and the own_question refusal. These step
 * aside while threads_matter_home is in effect: a node may merge his question into another thread
 * before it is answered (P2), and the prompt says the same-subject rule instead.
 */
export const eachQuestionNow = (): boolean => flag.now() && !matterHomeNow();
/** The experiment, read from the config now. */
export const eachQuestionOn = flag.on;

/** Words compared as he wrote them, case and spacing aside. */
export const wordsKey = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** The words of a plain reaction: a thanks, an ok, a done. */
const REACTION_WORDS = String.raw`done|ok|okay|k|thanks|thank you|thx|got it|great|nice|good|cool|perfect|sounds good|lgtm|\u597d|\u597d\u7684|\u884c|\u53ef\u4ee5|\u6536\u5230|\u8c22\u8c22|\u77e5\u9053\u4e86|\u660e\u767d|\u6ca1\u95ee\u9898|\u5b8c\u6210|\u641e\u5b9a|\ud83d\udc4d`;
/** A whole message that only reacts: a word or two of thanks, ok or done, no question (filing only; isAcknowledgement is the looser close check). */
const PLAIN_REACTION = new RegExp(String.raw`^(?:${REACTION_WORDS})(?:[\s,.!\uff0c\u3002\uff01~]*(?:thanks|thank you|\u8c22\u8c22|\ud83d\udc4d))?[\s.!\uff01\u3002~]*$`, 'i');
export function isPlainReaction(text: string): boolean {
  return PLAIN_REACTION.test(text.trim());
}

/** Nothing but such words, however many ("ok got it, thanks"): each a whole word, with spaces or stops between. */
const REACTIONS_ONLY = new RegExp(String.raw`^(?:(?:${REACTION_WORDS})(?:$|[\s,.!\uff0c\u3002\uff01~]+))+$`, 'i');
export function isReactionOnly(text: string): boolean {
  return REACTIONS_ONLY.test(text.trim());
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/g;
/** Where a clause starts: the message's start, a stop or comma, or a joining word ("and", "so", ...). */
const CLAUSE = String.raw`(?:^|[,.;:!\n\u3001\uff0c\u3002\uff1b\uff1a\uff01]\s*|\b(?:and|so|but|or|then|also|ok|okay|well|wait|hmm|now|plus)\s+)`;
/** A subject after an auxiliary: a pronoun, or a determiner and a word. */
const PRONOUN = 'i|you|he|she|it|we|they|this|that|these|those|there|anyone|anything|someone|something';
const DETERMINER = 'the|a|an|my|your|our|his|her|their|its|any|some|all|every|each';
const SUBJECT = String.raw`(?:(?:${PRONOUN})\b|(?:${DETERMINER})\s+[a-z0-9])`;
const NEGATED = "isn't|aren't|wasn't|weren't|don't|doesn't|didn't|won't|can't|couldn't|wouldn't|shouldn't|haven't|hasn't";
/**
 * The English interrogatives. why/how/what/which/who/whose/whom ask at a clause start, and wherever
 * else they stand ("hey why is it red", "the build is red why", "tell me which train is faster")
 * unless the word before makes them part of a statement ("that is how it works", "do what you
 * think is best", "I know why"). when/where ask only at a clause start before an auxiliary ("when
 * will", "where is"), since "when it ends, tell me" is an instruction; an auxiliary asks before its
 * subject ("is the build green", "can you"), and do/have only before i, you, we or they, since "do
 * the dishes" and "have it run" are orders.
 */
const WH = 'why|how|what|which|who|whose|whom';
const EN_WH_START = new RegExp(CLAUSE + String.raw`(?:${WH})\b`, 'i');
const EN_WH_AFTER = new RegExp(String.raw`(\S+)\s+(?:${WH})\b`, 'gi');
const STATES = new Set(['is', 'are', 'was', 'were', 'be', 'am', 'do', 'does', 'did', 'know', 'knows', 'knew', 'see', 'sees', 'saw', 'understand',
  'remember', 'about', 'of', 'for', 'on', 'in', 'to', 'with', 'from', 'that', 'exactly', 'matter', 'not']);
const bare = (w: string): string => w.toLowerCase().replace(/[^a-z']/g, '');
function whAsks(t: string): boolean {
  if (EN_WH_START.test(t)) return true;
  for (const m of t.matchAll(EN_WH_AFTER)) if (!STATES.has(bare(m[1]))) return true;
  return false;
}
/**
 * An auxiliary that asks wherever it stands, typed or spoken with no comma before it: "for the
 * charts is there a way to show it", "and after lunch can we repaint it". Only the forms a statement
 * rarely holds: not "the bug is there too", "I did it already", "the problem is that ...".
 */
const EN_AUX_ANYWHERE = new RegExp(String.raw`\b(?:(?:is|are|was|were)\s+there\s+(?:a|an|any|some|no|anything|something|anyone|someone|more|another|enough)\b`
  + String.raw`|(?:can|could|should|shall|would|will)\s+(?:i|you|u|we)\b|(?:do|did|does)\s+(?:you|u|we)\b|(?:is|are|was|were)\s+(?:you|u|we|they)\b`
  + String.raw`|(?:does|will|can|could|would|should)\s+it\b)`, 'i');
/** A closing tag asks ("it is still working right"), unless it closes an agreement ("you are right", "that is correct"). */
const EN_TAG = /(\S+)\s+(?:right|correct)\s*[.!]*$/i;
const AGREES = new Set(['is', 'are', 'was', 'were', 'be', 'am', "that's", 'thats', "you're", 'youre', "it's", 'its', 'sounds', 'seems', 'looks', 'feels',
  'all', 'not', 'quite', 'absolutely', 'exactly', 'totally', 'turn', 'go', 'the', 'on', 'to']);
function tagAsks(t: string): boolean {
  if (/\bor not\s*[.!]*$/i.test(t)) return true;
  const m = EN_TAG.exec(t);
  return !!m && !AGREES.has(bare(m[1]));
}
const EN_QUESTION = new RegExp(CLAUSE + String.raw`(?:(?:when|where)(?:'s|\s+(?:is|are|was|were|will|would|can|could|should|do|does|did|has|have)\b)`
  + String.raw`|(?:can|could|would|should|will|shall|may|might|is|are|was|were|am|does|did|has|${NEGATED})\s+${SUBJECT}`
  + String.raw`|(?:do|have)\s+(?:i|you|we|they)\b)`, 'i');
/**
 * The Chinese question forms, anywhere in a clause (Chinese puts them where the asked thing is):
 * why (wei shen me, wei sha), how (zen me, zen yang, ru he), what (shen me, sha), whether (shi fou),
 * can or cannot, may or may not, is or is not, have or not, will or not, want or not, right or not,
 * good or not, how many or how long (duo shao, duo jiu, duo chang, ji, never ji hu "almost"), which
 * or where (na), who (shui), the short forms (za, gan ma, neng fou, ke fou, wei he, xing bu xing,
 * dui ba, shi ba); and the particles ma and ne, or "le mei (you)", at a clause's end.
 */
const ZH_QUESTION = new RegExp('\u4e3a\u4ec0\u4e48|\u4e3a\u5565|\u600e\u4e48|\u600e\u6837|\u5982\u4f55|\u4ec0\u4e48|\u5565|\u662f\u5426'
  + '|\u80fd\u4e0d\u80fd|\u53ef\u4e0d\u53ef\u4ee5|\u662f\u4e0d\u662f|\u6709\u6ca1\u6709|\u4f1a\u4e0d\u4f1a|\u8981\u4e0d\u8981|\u5bf9\u4e0d\u5bf9|\u597d\u4e0d\u597d'
  + '|\u591a\u5c11|\u591a\u4e45|\u591a\u957f|\u591a\u5927|\u591a\u5feb|\u591a\u8fdc|\u51e0(?!\u4e4e)|\u54ea|\u8c01'
  + '|\u548b|\u5e72\u561b|\u80fd\u5426|\u53ef\u5426|\u4e3a\u4f55|\u884c\u4e0d\u884c|\u5bf9\u5427|\u662f\u5427'
  + '|(?:[\u5417\u5462]|\u4e86\u6ca1\u6709?)(?=$|[\\s,.;:!~\u3001\uff0c\u3002\uff1b\uff1a\uff01\uff1f?])');
const LINK_OR_CODE = /https?:\/\/\S+|`[^`]*`/g;

/** Long enough to stand alone: three words, or four CJK characters. "why?" or "really?" is a reaction to what was just said. */
function standsAlone(text: string): boolean {
  const cjk = text.match(CJK)?.length ?? 0;
  const words = text.replace(CJK, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu)?.length ?? 0;
  return words >= 3 || cjk >= 4;
}

/**
 * Whether his message is a question of its own: a question mark (a link's or code's left aside), an
 * English interrogative, or a Chinese question form; long enough to stand alone; never a
 * plain reaction, never his answer from a card. By form only, no model. Leans towards yes: a statement read as a question only
 * makes one more thread, a question read as a statement loses its thread. Pure.
 */
export function asksQuestion(text: string): boolean {
  // His answer from a card (`Answer to "<ask>": <words>`) answers a question, it asks none: the
  // quoted ask is the agent's, and whatever he adds is about that ask (2026-11-25: such an answer
  // opened a thread of its own for the ask's question mark, a second card for one matter).
  if (parseCardAnswer(text)) return false;
  const t = text.replace(LINK_OR_CODE, ' ').trim();
  if (!t || isPlainReaction(t) || !standsAlone(t)) return false;
  return /[?\uff1f]/.test(t) || whAsks(t) || EN_AUX_ANYWHERE.test(t) || tagAsks(t) || EN_QUESTION.test(t) || ZH_QUESTION.test(t);
}

/**
 * The question of his that opened `t`: its first message (filed at its creation), when it asks one.
 * Not a thread the node opened, not a letter's answer, and never a message moved in later (merged
 * in, or a word he added after: those keep the old rules). Pure.
 */
export function ownQuestionOf(t: Pick<OrgThread, 'opener' | 'createdAt' | 'messages'>): ThreadMessage | undefined {
  if (t.opener) return undefined;
  const m = t.messages.find((x) => x.at === t.createdAt);
  return m && (m.via === 'chat' || m.via === 'follow-up' || m.via === 'split') && asksQuestion(m.text) ? m : undefined;
}

/** The states he does not see (thread-groups.ts folds them): his question there still waits for its answer. */
const AWAITS_ANSWER: ReadonlySet<OrgThread['state']> = new Set(['new', 'working', 'pending']);

/**
 * With the switch on, `t` is a thread his question opened that still waits for its answer: never
 * offered for a merge. Once answered (or asking him) it is a thread like any other: one on the same
 * matter is offered, so his Done never holds two cards on one thing. A question whose answer is only
 * holding words (heldOpen: "on it", or a reply that handed it on: thread-handed-on.ts) still waits,
 * whatever the state a line gave the card (2026-12-03: a hand-off reply, then a status line's
 * "answered", and Walnut's merge took his new complaint onto an older card).
 */
export const isQuestionThread = (t: Pick<OrgThread, 'opener' | 'createdAt' | 'messages' | 'state'>): boolean => {
  if (!eachQuestionNow()) return false;
  const q = ownQuestionOf(t);
  return !!q && (AWAITS_ANSWER.has(t.state) || heldOpen(t, q));
};

/** What a node does with his question's thread instead of a merge (the status question and the refusal say it). */
export const OWN_QUESTION_DO = 'give it a title that says what this question asks, and answer it there';

/**
 * The reply ending a turn of session `sid` (reply-card.ts at the turn's end, reply-card-stop.ts at
 * its Stop hook): the messages of his it answers are the ones that session got after the last turn
 * that ended read its messages (`after`, reply-card.ts readBefore) and up to this turn's end
 * (`upTo`). With nothing known of an earlier turn, only the last REPLY_TURN_MS before `upTo` count.
 * `queued`: his messages in that window the turn never read, their lines still in the session's
 * queue when it ended (reply-queued.ts fenceTurn): never answered by this reply. `queuedAll`: more
 * of them than QUEUED_IDS_MAX, so none of his messages is answered by it (fenced whole, never a
 * list cut short: review 2026-12-05 round 2, R2-S1).
 */
export interface ReplyTurn {
  sid: string;
  after?: string;
  upTo: string;
  /**
   * A turn whose lines are its threads' words (one that opened them, threads_card_stream, or whose
   * lines name threads with the reply as the card: turn-unpaired.ts unpairedOf): its text outside every
   * part (lib/card-turn.ts turnTextOutsidePairs), handed in memory from its end to its answered check
   * (reply-card.ts turnEndedWith). Never stored.
   */
  unpaired?: string;
  queued?: readonly string[];
  queuedAll?: true;
}
/** The most ids ReplyTurn.queued names (a stored join keeps it: thread-join-later.ts); past it, `queuedAll`. */
export const QUEUED_IDS_MAX = 200;
const REPLY_TURN_MS = 6 * 3600_000;

/** `q` is a message of his this reply answers (ReplyTurn). Pure. */
export function inReplyTurn(q: Pick<ThreadMessage, 'id' | 'sid' | 'at'>, turn?: ReplyTurn): boolean {
  if (!turn || turn.queuedAll || q.sid !== turn.sid || q.at > turn.upTo || turn.queued?.includes(q.id)) return false;
  return turn.after ? q.at > turn.after : Date.parse(turn.upTo) - Date.parse(q.at) <= REPLY_TURN_MS;
}

/**
 * His question has its answer, whatever its thread's state says: one is filed under it
 * (thread-answers.ts), or it came to the session in the turn whose reply is ending with a card line
 * about it (`turn`, inReplyTurn): that reply is its answer, filed under it only after the turn
 * (2026-11-29, real use: a reply answered his question and ended with a merge line; the merge was
 * refused because the thread still read working, and the session then wrote it answered, a Done card
 * of its own). A question of an earlier turn that got no answer is not this reply's (review
 * 2026-11-30: a session-wide test let a quiet turn, or a reply to Walnut's status question, merge
 * a question nobody answered). Pure.
 */
export function questionAnswered(q: Pick<ThreadMessage, 'id' | 'answer' | 'sid' | 'at'>, turn: ReplyTurn | undefined, t: Pick<OrgThread, 'state'>): boolean {
  return !waitsForAnswer(t, q) || inReplyTurn(q, turn);
}

/**
 * Why `from` may not go into `into`, with the switch on: it is a thread his question opened, and the
 * question still waits for its answer, so joining another card would take it out of his sight. He may
 * merge it himself; the very same words already in `into` (a repeat of one question) may merge; a
 * question whose answer is in (answered, or asking him: needs; or an answer under it,
 * questionAnswered) may join a thread on the same matter; and so may any when he asked for it in his
 * own words (`heAsked`: mergeThreads read the node's user_words in a message of his). Null when the
 * merge may go on. Pure but for the switch.
 */
export function ownQuestionRefusal(
  from: Pick<OrgThread, 'id' | 'opener' | 'createdAt' | 'messages' | 'state'>, into: Pick<OrgThread, 'id' | 'messages'>, by: ThreadWriter, heAsked = false, turn?: ReplyTurn,
): string | null {
  // threads_matter_home steps in through eachQuestionNow: a node may merge his question before its answer (P2).
  if (!eachQuestionNow() || by === 'human' || heAsked) return null;
  const q = ownQuestionOf(from);
  if (!q || (!AWAITS_ANSWER.has(from.state) && !heldOpen(from, q)) || questionAnswered(q, turn, from)) return null;
  const said = wordsKey(q.text);
  if (into.messages.some((m) => wordsKey(m.text) === said)) return null;
  return `Thread ${from.id} is his own question and still waits for its answer, so it stays its own thread and does not go into ${into.id}: ${OWN_QUESTION_DO}. `
    + 'Once it is answered it may join a thread on the same matter; before that only when he asked you to combine them: send merge_into with user_words quoting his words.'
    // threads_followup_joins: a bare branch_of joins it, so the separate piece of work is named (thread-followup-joins.ts).
    + (followUpJoinsNow() ? ` A separate piece of work of ${into.id} may hang under it now: branch_of "${into.id}" with separate_reason.` : threadsLayersNow() ? ` A separate question of ${into.id} may hang under it now: branch_of "${into.id}".` : '');
}

/**
 * The state of `into` once `from` joined it (mergeThreads), as the patch to spread. His words joined
 * it, so it is the node's turn again (working), unless they are his question that still waited for
 * the merging reply (its thread in a state that awaits an answer, none kept under it, and it came in
 * this reply's turn: inReplyTurn): then `into` holds that answer and reads answered, so the merge
 * never takes an answer out of his sight (a decision waiting on him stays needs); any other words
 * of his from that turn are answered by that reply too, so they move nothing. A question
 * answered in an earlier turn moves nothing: a card still waiting or worked on stays so (review
 * 2026-11-30: such a merge turned a card whose work went on into Done). Empty: the state stays. Pure.
 */
export function mergedState(
  from: Pick<OrgThread, 'opener' | 'createdAt' | 'messages' | 'state'>, into: Pick<OrgThread, 'state'>, turn?: ReplyTurn,
): { state?: ThreadState } {
  if (!from.messages.length) return {};
  const q = turn ? ownQuestionOf(from) : undefined;
  if (q && AWAITS_ANSWER.has(from.state) && waitsForAnswer(from, q) && inReplyTurn(q, turn)) return into.state === 'needs' ? {} : { state: 'answered' };
  // Every word of his that joined has its answer already: nothing new for the node, the target stays.
  if (from.messages.every((m) => !waitsForAnswer(from, m))) return {};
  // The rest came in the merging reply's own turn: that reply is their answer, read under them once
  // the turn ends (2026-11-30, real use: six merges by op, each with his words quoted, turned an
  // answered card working, and once those answers were read it stayed working with none owed).
  // Only a turn with its start known: with none (after a restart) every message of the last hours would read as this turn's.
  if (turn?.after && from.messages.every((m) => !waitsForAnswer(from, m) || inReplyTurn(m, turn))) return into.state === 'pending' ? { state: 'answered' } : {};
  return into.state === 'answered' || into.state === 'pending' ? { state: 'working' } : {};
}
