/**
 * One decision, asked once (2026-11-04, a VP's daily reflection: a lead and its subtask both
 * sat in Needs you asking the user whether to create three alpha test accounts, and Main had the VP
 * merge them by hand; the user, 11-01: "why need me").
 *
 * When two tasks of one team ask the user the same thing, the user sees it once. A task and a task
 * above or below it: from the task closest to the work (the deepest). Two tasks side by side under
 * one lead or VP (siblings, cousins; 2026-11-04, a VP's reflection again: a lead and the review task
 * beside it asked the same design decision with opposite picks): from the one that asked first. Two
 * halves:
 *  - the shown status (user-status-sync.ts statusOf): an ancestor whose own ask is the same as one
 *    its subtree carries up (rollUpAsks) reads Waiting on that subtask (`sameAsk` on its status), so
 *    every surface reading `user_status` (Home's Needs you rows, the Org Task view, a VP's or Main's
 *    rolled asks, the Brief, the phone) lists it once; answering the subtask settles both while the
 *    ancestor holds the same report, and its next status question says where the answer went;
 *  - the writes (same-ask-tree.ts): a report line, or a decision letter put on the user
 *    while a task in the same tree already holds the ask is refused (409 `same_ask`) with that ask
 *    and its task named; the turn-end status question lists the tree's open asks, so a session
 *    reads that its subtask already asked and says FOR_USER_ASK_SAME instead of asking again.
 *
 * Sameness is deterministic and cheap, and strict: the same content words in the same order (at
 * least three; askWords). A session's own word (FOR_USER_ASK_SAME: <id> | different) wins over the
 * text test and covers the same decision in other words; the shown status reads no model. A write
 * the words let through is judged once more by meaning while the experiment asks_same_by_meaning
 * is on (same-ask-meaning.ts): it only refuses, never folds or hides. Only a session's
 * own question and a Board choice fold; the fold outlives the deeper ask only while that task still
 * holds it, or on evidence the user answered it there (a person's message to it after the fold).
 * Pure functions here; the tree reads are in same-ask-tree.ts.
 */
import { normalizeText } from './human-inbox/duplicate-letter.js';
import { isLocalDraftAsk } from './org/user-kind.js';
import type { RolledAsk, StatusReport, UserStatus } from './user-status.js';
import { matterWords } from './ask-matter.js';

/** A deliberate second ask says why in at least this many characters. */
export const SAME_ASK_REASON_MIN = 10;

/**
 * Needs sources an ask can be folded from: a session's own question and a Board choice. Not a live
 * prompt or a failed session (the task's own state), not a person's own mark (no source: the user
 * set it, and two marks share one fixed sentence), and not a decision letter (the inbox is where the
 * user answers it; a later letter of the tree asking the same is refused instead).
 */
export const FOLDABLE_SOURCES: ReadonlySet<NonNullable<UserStatus['source']>> = new Set(['session', 'choice']);

/** Words that frame a question without naming what it is about (Latin), and CJK framing phrases. */
const FRAME_WORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'for', 'on', 'in', 'at', 'by', 'and', 'or', 'with', 'from', 'this', 'that', 'these', 'those', 'it', 'its',
  'we', 'i', 'you', 'your', 'our', 'my', 'me', 'us', 'please', 'should', 'shall', 'can', 'could', 'would', 'will', 'do', 'does', 'did',
  'is', 'are', 'be', 'go', 'ahead', 'ok', 'okay', 'whether', 'if', 'now', 'yes', 'let', 'lets', 'want', 'need',
]);
const CJK_FRAMES = /\u8981\u4e0d\u8981|\u662f\u4e0d\u662f|\u662f\u5426|\u80fd\u4e0d\u80fd|\u53ef\u4e0d\u53ef\u4ee5|\u53ef\u4ee5\u5417|\u884c\u4e0d\u884c|\u597d\u4e0d\u597d|\u9700\u4e0d\u9700\u8981|\u8bf7\u4f60|\u8bf7|\u5417|\u5462|\u5427|\u6211\u4eec|\u6211|\u4f60\u4eec|\u4f60|\u4e00\u4e0b|\u5e2e\u5fd9|\u9ebb\u70e6/gu;
const CJK_PIECE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** One English word to its plain form: "accounts" and "account" are one word. */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith('es') && /(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** A text-only match needs at least this many content words (or CJK character pairs): "Merge it?" is no evidence. */
export const SAME_ASK_MIN_WORDS = 3;

/**
 * What an ask is about, in order: its content words (framing words left out, "no" and "not" kept),
 * its numbers, and every pair of adjacent characters of its CJK text (framing phrases left out).
 * Two asks are one only when these are the same sequence, so "delete the staging database" and
 * "delete the production database", or "from staging to production" and "from production to
 * staging", never are.
 */
export function askWords(text: string | undefined | null): string[] {
  const norm = normalizeText(text ?? '').replace(CJK_FRAMES, ' ');
  const out: string[] = [];
  for (const piece of norm.split(/(\p{Script=Han}+|\p{Script=Hiragana}+|\p{Script=Katakana}+|\p{Script=Hangul}+)/u)) {
    if (!piece) continue;
    if (CJK_PIECE.test(piece)) {
      const chars = [...piece];
      if (chars.length === 1) out.push(chars[0]!);
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!);
      continue;
    }
    for (const w of piece.split(/[^\p{L}\p{N}]+/u)) {
      if (!w || FRAME_WORDS.has(w)) continue;
      out.push(/^\d+$/.test(w) ? w : stem(w));
    }
  }
  return out;
}

/** The key a fold remembers its ask by: its content words, in order. */
export function askKey(text: string | undefined | null): string {
  return askWords(text).join(' ');
}

/**
 * Whether two asks ask the user the same thing, by their words alone: the same content words in the
 * same order, at least SAME_ASK_MIN_WORDS of them. Deliberately strict (2026-11-04 review: a looser
 * similarity folded "staging" under "production"): a fold hides an ask, a miss only shows it twice,
 * and the sessions' own word (FOR_USER_ASK_SAME) covers the same decision in other words.
 */
export function sameAskText(a: string | undefined | null, b: string | undefined | null): boolean {
  const wa = askWords(a);
  return wa.length >= SAME_ASK_MIN_WORDS && wa.join(' ') === askWords(b).join(' ');
}

/**
 * Whether two asks of ONE task ask the user the same thing in other words (2026-11-04: three VPs
 * each told the user "nothing changed, only reworded" when a task's session rewrote its ask). Looser
 * than sameAskText on purpose, and only for one task's ask over time (askShape, sameAskShape): added
 * detail, a reordered clause or a synonym is the same ask; a new decision with new words, other
 * numbers, a "not" one has and the other lacks, two words swapped around ("from staging to
 * production"), another word after "from" or "to", or one or two words replaced and nothing else
 * changed ("the staging account database" for "the production customer database") is not. An ask of fewer than SAME_ASK_MIN_WORDS content words is the same only word
 * for word.
 */
export function sameAskReworded(a: string | undefined | null, b: string | undefined | null): boolean {
  return sameAskShape(askShape(a), askShape(b));
}

/**
 * What sameAskShape compares: the ask's content words in order, once each (`#3` for a number),
 * whether it says no, and where it points (`links`: a direction word with the word after it,
 * "from>staging", "to>production"; absent on a shape stored without them).
 */
export interface AskShape { words: string[]; neg: boolean; links?: string[] }

/** Words that say where an ask points ("from X to Y", "into Y", "instead of Y"); CJK ones become their English twin. */
const DIRECTIONS = new Set(['from', 'to', 'into', 'onto', 'toward', 'towards', 'than', 'instead', 'versus', 'vs']);
const CJK_DIRECTIONS: Array<[RegExp, string]> = [
  [/\u4ece/gu, ' from '], [/\u5230|\u81f3/gu, ' to '], [/\u5411/gu, ' toward '],
  [/\u6539\u6210|\u6362\u6210|\u6539\u4e3a|\u53d8\u6210/gu, ' into '], [/\u800c\u4e0d\u662f|\u4ee3\u66ff/gu, ' instead '],
];

/** Content words of a direction target kept per link ("from the old staging database": old, staging, database). */
const LINK_WORDS_MAX = 4;

/**
 * The direction links of an ask (AskShape.links): each direction word with the content words after
 * it, up to the next direction word or the end of the clause, each through `token` and joined by
 * `+` ("from>old+staging+database").
 */
function directionLinks(text: string | undefined | null, token: (w: string) => string): string[] {
  let norm = normalizeText(nameDirections(text ?? ''));
  for (const [re, en] of CJK_DIRECTIONS) norm = norm.replace(re, () => en);
  const out = new Set<string>();
  for (const clause of norm.split(/[,.;:!?\u3001\uff0c\u3002\uff1b\uff1a\uff01\uff1f]+/u)) {
    const words = clause.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (!DIRECTIONS.has(words[i]!)) continue;
      const target: string[] = [];
      for (const w of words.slice(i + 1)) {
        if (DIRECTIONS.has(w) || target.length >= LINK_WORDS_MAX) break;
        if (FRAME_WORDS.has(w)) continue;
        // A CJK run is one "word" here: its first two characters stand for it, as askWords' bigrams do.
        target.push(CJK_PIECE.test(w) ? token([...w].slice(0, 2).join('')) : /^\d+$/.test(w) ? numberMarked(w) : token(stem(w)));
      }
      if (target.length) out.add(`${words[i]}>${target.join('+')}`);
    }
  }
  return [...out].sort();
}

/**
 * A name with a direction word inside it ("A to Z", "Door to Door", "Peer to Peer") says where
 * nothing points: its direction word is dropped before the links are read. Only "A to Z" and a
 * capitalized word repeated, so "Staging to Production" and "from X to Y" keep their direction (2026-11-10:
 * a portal named "A to Z" made one ask reworded read as pointing elsewhere, and come back as news).
 */
function nameDirections(text: string): string {
  return text.replace(/\b([A-Z][a-z]*) (to|vs|versus|into|from) ([A-Z][a-z]*)\b/g, (whole, a: string, d: string, b: string) =>
    (a === b && a.length > 1) || (a === 'A' && d === 'to' && b === 'Z') ? `${a} ${b}` : whole);
}

/**
 * Whether two asks point the same way: for each direction word both use, every target of one has
 * a target of the other with the same words or a part of them ("from staging" and "from the
 * staging environment" agree; "from the old staging database" and "from the old production
 * database" do not).
 */
/** Whether every direction target of `part` agrees with one of `whole`'s for that direction word. */
function pointsWithin(part: readonly string[], whole: readonly string[]): boolean {
  const split = (l: string) => { const [dir = '', to = ''] = l.split('>'); return { dir, to: new Set(to.split('+').filter(Boolean)) }; };
  const within = (x: Set<string>, y: Set<string>) => [...x].every((v) => y.has(v));
  const ws = whole.map(split);
  return part.map(split).every((p) => {
    const same = ws.filter((w) => w.dir === p.dir);
    return same.length === 0 || same.some((w) => within(p.to, w.to) || within(w.to, p.to));
  });
}

export function sameDirections(a: readonly string[], b: readonly string[]): boolean {
  const targets = (links: readonly string[]) => {
    const by = new Map<string, Array<Set<string>>>();
    for (const l of links) {
      const [dir = '', to = ''] = l.split('>');
      by.set(dir, [...(by.get(dir) ?? []), new Set(to.split('+').filter(Boolean))]);
    }
    return by;
  };
  const within = (x: Set<string>, y: Set<string>) => [...x].every((w) => y.has(w));
  const agree = (x: Set<string>, y: Set<string>) => within(x, y) || within(y, x);
  const ta = targets(a);
  const tb = targets(b);
  for (const [dir, xs] of ta) {
    const ys = tb.get(dir);
    if (!ys) continue;
    if (!xs.every((x) => ys.some((y) => agree(x, y))) || !ys.every((y) => xs.some((x) => agree(x, y)))) return false;
  }
  return true;
}

/** Latin and CJK words that turn an ask around ("do not", and the CJK words for "not" and "don't"). */
const NEGATIONS = new Set(['not', 'no', 'never', 'don', 'doesn', 'didn', 'won', 'cannot', 'nor']);
const CJK_NEGATION = /[\u4e0d\u522b\u52ff\u6ca1\u65e0\u672a]/u;

/** An ask's shape; `token` maps each content word (a brief mark keeps hashes, numbers as `#3`). */
export function askShape(text: string | undefined | null, token: (w: string) => string = (w) => w): AskShape {
  return { ...askContent(text, token), links: directionLinks(text, token) };
}

/** The shape with no word on where it points: what tells most asks apart, for a pass over many (sharesHalf). */
export function askContent(text: string | undefined | null, token: (w: string) => string = (w) => w): Omit<AskShape, 'links'> {
  const raw = askWords(text);
  const neg = raw.some((w) => NEGATIONS.has(w) || CJK_NEGATION.test(w));
  return { neg, words: [...new Set(raw.filter((w) => !NEGATIONS.has(w)).map((w) => (/^\d+$/.test(w) ? numberMarked(w) : token(w))))] };
}

/** Both or neither say no, and half the words of the shorter are in the other: true of any two asks that sameAskText, sameAskReworded or askIsPartOf takes for one, or of one in whose words the other's all stand, so a pass over many holds only these against each other. Pure. */
export function sharesHalf(a: Omit<AskShape, 'links'>, b: Omit<AskShape, 'links'>): boolean {
  if (a.neg !== b.neg) return false;
  const inB = new Set(b.words);
  return a.words.filter((w) => inB.has(w)).length * 2 >= Math.min(a.words.length, b.words.length);
}

/** A number as sameAskShape tells it apart (`#3`); any other word as given. */
export function numberMarked(w: string): string {
  return /^\d+$/.test(w) ? `#${w}` : w;
}

/** The rule of sameAskReworded on two shapes (numbers marked `#`). */
export function sameAskShape(a: AskShape, b: AskShape): boolean {
  if (a.neg !== b.neg) return false;
  if (a.words.length < SAME_ASK_MIN_WORDS || b.words.length < SAME_ASK_MIN_WORDS) return a.words.join(' ') === b.words.join(' ');
  const nums = (s: readonly string[]) => s.filter((w) => w.startsWith('#')).sort().join(' ');
  if (nums(a.words) !== nums(b.words)) return false;
  // Pointing elsewhere: a direction word both asks use, followed by another word ("from staging"
  // against "from production"), however long the rest of the ask is.
  if (a.links && b.links && !sameDirections(a.links, b.links)) return false;
  const inB = new Set(b.words);
  const shared = a.words.filter((w) => inB.has(w));
  const union = a.words.length + b.words.length - shared.length;
  if (shared.length / Math.min(a.words.length, b.words.length) < 0.5 || shared.length / union < 0.3) return false;
  // The shared words in another order: "staging to production" against "production to staging".
  const at = new Map(b.words.map((w, i) => [w, i] as const));
  let pairs = 0;
  let swapped = 0;
  for (let i = 0; i < shared.length; i++) {
    for (let j = i + 1; j < shared.length; j++) {
      pairs++;
      if (at.get(shared[i]!)! > at.get(shared[j]!)!) swapped++;
    }
  }
  if (pairs > 0 && swapped / pairs > 0.1) return false;
  // One or two words replaced and nothing else changed: another target ("the staging account
  // database" for "the production customer database"), not other words, however long the ask.
  const onlyA = a.words.length - shared.length;
  const onlyB = b.words.length - shared.length;
  if (onlyA >= 1 && onlyB >= 1 && Math.max(onlyA, onlyB) <= 2) return false;
  return true;
}

/** The fold an ancestor's status carries: whose ask it is shown as, and what it remembers. */
export interface SameAskFold {
  /** The task that asks it (the deepest owner, or the teammate that asked first). */
  id: string;
  /** That task is beside this one in its team (task-tree-index.ts teamKeysOf), not below it. */
  team?: true;
  title: string;
  /** Its ask, as the user reads it there. */
  ask: string;
  /** This task's own ask, folded (askKey), and the report it came from. */
  key: string;
  stamp: string;
  /** When it was first folded (ISO): a person's message to the deeper task after this is the answer. */
  at: string;
  /** The user wrote to the deeper task after the fold, and it asks no more: the answer went there. */
  answered?: true;
  /** Folded under another team's ask about the same matter (ask-matter.ts): the key both name. */
  matter?: string;
  /** The task gave way to another team's place (sessions/standing-pointer.ts): its pointer alone
   *  says whether the fold holds, and the standing pass tells the task how it ends. */
  elsewhere?: true;
  /** `id` is a letter's (sessions/letter-pointer.ts): `elsewhere` too, and its own note tells the end. */
  letter?: true;
  /** That task asks another question than the one this task left to it, and nobody has read yet whether
   *  it is the same decision (sessions/owner-reask.ts): it only keeps this task's ask off him, and what
   *  he says to that question answers nothing here. */
  unread?: true;
  /** With `unread`: the ask this task left there, when he wrote in that task's chat while it still asked it.
   *  He may have answered it or asked back, so it is no answer until the ask of now was read as another
   *  decision (`answered_at` on the pointer). */
  pointed?: string;
  /** With `answered`: he wrote at the place it gave way to and named no decision. It is told to read
   *  that first, and to a task that waits on this one it is no answer. */
  spoke?: true;
  /** The id of the decision it folded under, which the holder may carry on a
   *  needs thread of its own later (org/thread-held-decision.ts). Absent with the experiment off. */
  decision?: string;
}

/** What a fold reads of the tasks around it. */
export interface FoldContext {
  /** The report whose ask is shown (its stamp, and its own word on sameness). */
  report?: Pick<StatusReport, 'at' | 'same_as' | 'ask_distinct' | 'decision_owner'> | null;
  /** The status it holds now (a fold it made before). */
  prev?: UserStatus | null;
  /** The asking task's own word, from its current report while its ask is that report's (same_as,
   *  ask_distinct); null otherwise. */
  declared?: (taskId: string) => Pick<StatusReport, 'same_as' | 'ask_distinct' | 'decision_owner'> | null | undefined;
  /** Explicit owner reference after team and open-decision validation. */
  decisionOwner?: RelativeAsk;
  /** The task its report left the decision to asks him in other words, or at another place, than it named (decision-owner.ts `follow`): it stays behind that ask, unless the pointed one was answered. */
  ownerNow?: RelativeAsk;
  /** The task its report left the decision to, once this one was told that he answered there (decision-owner.ts toldAnswered): holds with no fold left to say so, while that task does not ask it again. */
  toldAnswered?: RelativeAsk;
  /** The report points at a card and that card was read: it alone says whether the fold holds. */
  cardPointer?: boolean;
  /** When a person last wrote to that task's sessions (ISO): the evidence an answer went there. */
  personInputAt?: (taskId: string, decision?: string) => string | null | undefined;
  /** Whether that task still holds this ask while it is not shown (its turn runs on it, its report
   *  is on the way, or it is snoozed with it, or a needs thread of its own carries the decision,
   *  `decision` the id the fold keeps): the fold stays as it is. */
  stillAsks?: (taskId: string, ask: string, decision?: string) => boolean;
  /** When the user last wrote on that task's thread that carries this decision
   *  (org/thread-held-decision.ts repliedOnThread): like a person's message to it, the evidence. */
  repliedThere?: (taskId: string, ask: string, decision?: string) => string | null | undefined;
  /** A fold keeps the id of the decision it folds under (SameAskFold.decision). */
  foldsDecision?: boolean;
  /** Now (ISO), for a new fold's `at`. */
  nowIso?: string;
  /** The open asks of its teammates beside it (never above or below it), each shown as Needs you
   *  now, the first asked first (same-ask-tree.ts relativesOf). */
  relatives?: readonly RelativeAsk[];
  /** When this task was made (ISO): two teammates that both show the ask keep the older one's. */
  selfCreatedAt?: string;
  /** When a lead, VP or Main answered that task's `ask` for the user (Task.ask_answered, ISO): like a
   *  person's message, the evidence the answer reached it. */
  answeredAt?: (taskId: string, ask: string) => string | null | undefined;
  /** That task's own status reads the ask answered (a fold of its own that was answered, or an answer
   *  above it): the answer travels along a chain of folds. */
  answeredThere?: (taskId: string) => boolean;
  /** When an answer to one of `asks` given there for the user was taken back (withdrawnAtOf): what it
   *  answered before then is no evidence any more. */
  withdrawnAt?: (taskId: string, asks: readonly string[], decision?: string) => string | null | undefined;
  /** Those words are what that task left for him at its close (UserStatus.heldAsk), so no question another one can share. */
  isHold?: (taskId: string, ask: string) => boolean;
}

/** A teammate's open ask, as a fold reads it. */
export interface RelativeAsk extends RolledAsk {
  createdAt?: string;
  /** A lead, VP or Main already answered it there for the user (Task.ask_answered): a teammate
   *  asking the same reads it answered at once, never as a new Needs you. */
  answered?: true;
  /** Another team's ask about the same matter (ask-matter.ts, the key both name): the same ask,
   *  whatever its words, unless either says it is another decision (ask_distinct). */
  matter?: string;
  /** Another team's place this task gave way to (sessions/standing-pointer.ts): no word of its question. */
  elsewhere?: true;
  /** A letter it left its decision to (sessions/letter-pointer.ts): `elsewhere` too. */
  letter?: true;
  /** Not the ask that was pointed at, and not read yet (SameAskFold.unread): the task whose pointer it is no more, the asker itself or one in between. */
  unread?: string;
  /** With `unread`: the pass leaves the asker alone, so nobody will read it (sessions/standing-reads.ts), and the asker is not kept behind it. */
  noReader?: true;
  /** With `answered`: SameAskFold.spoke. */
  spoke?: true;
}

/** The fold made before, by what the pass read since (`pointer`, sessions/owner-reask.ts): the same decision, or another one after he had written there about the pointed one. */
function foldRead(was: SameAskFold | undefined, pointer: StatusReport['decision_owner']): SameAskFold | undefined {
  if (!was?.unread || !pointer) return was;
  const { unread: _unread, pointed, decision, ...fold } = was;
  if (pointer.askKey === askKey(was.ask)) return { ...fold, ...(decision ? { decision } : {}) };
  return pointed && pointer.answered_at ? { ...fold, ask: pointed, answered: true } : was;
}

/** Of two teammates that both show the same ask, the one whose shows: the older task, then the lower id. */
function ranksFirst(a: { id: string; createdAt?: string }, b: { id: string; createdAt?: string }): boolean {
  // A task with no time recorded counts as the newest.
  const ta = a.createdAt || '\uffff';
  const tb = b.createdAt || '\uffff';
  return ta !== tb ? ta < tb : a.id < b.id;
}

/** The report a fold is tied to: the ask's own report, else the source and the words. */
function stampOf(status: UserStatus, report: FoldContext['report']): string {
  return status.source === 'session' && report?.at ? `report:${report.at}` : `${status.source ?? 'none'}:${askKey(status.ask)}`;
}

/**
 * Whether the fold in `prev` was made for this report. A Walnut before 2026-12-28 read the report of an older turn
 * as none and tied its fold to the words alone; the status it stored has that report's time (`at`) all the same.
 */
function madeFor(prev: UserStatus | null | undefined, status: UserStatus, report: FoldContext['report']): boolean {
  const stamp = prev?.sameAsk?.stamp;
  return stamp === stampOf(status, report) || (!!report?.at && prev?.at === report.at && stamp === stampOf(status, null));
}

/** Its wait in words, as every surface prints it after "Waiting on": what it is first, since a row
 *  shows one line (2026-11-05 UI review: the title first left "same decision" cut off). */
export function foldWords(f: Pick<SameAskFold, 'title' | 'ask' | 'answered' | 'team' | 'matter' | 'elsewhere' | 'letter' | 'unread'>): string {
  const title = f.title.replace(/\s+/g, ' ').slice(0, 80);
  if (f.letter) return `the same decision, ${f.answered ? 'answered' : 'asked'} in the letter "${title}"`;
  if (f.elsewhere) return `the same decision, ${f.answered ? 'answered' : 'asked'} in "${title}", another team`;
  const where = f.matter ? `"${title}", another team on ${matterWords(f.matter)}` : f.team ? `"${title}", beside it in its team` : `its subtask "${title}"`;
  if (f.unread) return `${where}, which asks something else now, not read yet: ${f.ask.replace(/\s+/g, ' ').slice(0, 160)}`;
  return f.answered
    ? `the same decision, answered in ${where}`
    : `the same decision in ${where}: ${f.ask.replace(/\s+/g, ' ').slice(0, 160)}`;
}

/**
 * The status the user is shown for a task whose own ask its subtree already asks: Waiting on the
 * deepest task that asks it, its own words kept. Any other status as derived, a stale fold dropped.
 * `asks` are the questions its subtree carries up (rollUpAsks), nearest first. Pure.
 *
 * Once the deeper task asks no more, the fold stays only on evidence that the user answered it
 * there (a message from a person to it after the fold) and only while this task holds the same
 * report; anything else (the subtask moved away, snoozed, asks something else) brings this task's
 * own ask back, so an ask is never hidden on a guess. A fold under a question nobody read yet
 * (`unread`) is held by that question alone: no evidence answers it, until the pointer names it. While
 * the deeper task asks such a question, the pointed one is answered only by a record of an answer to it:
 * his words in that chat may as well have asked back (2026-12-24, a review: he asked "which office?", the
 * task asked again in other words, and the one waiting on it was told "answered, do not ask again").
 *
 * What a task left for him at its close (heldAsk) neither folds nor is folded under: user-status-sync.ts shownStatusOf.
 */
export function foldSameAsk(selfId: string, derived: UserStatus, asks: readonly RolledAsk[], ctx: FoldContext = {}): UserStatus {
  if (derived.state !== 'needs' || !derived.ask || derived.heldAsk || !derived.source || !FOLDABLE_SOURCES.has(derived.source)) return derived;
  const own = ctx.report ?? null;
  const key = askKey(derived.ask);
  const stamp = stampOf(derived, own);
  const pointer = own?.decision_owner;
  const prev = foldRead(ctx.prev?.sameAsk, pointer);
  // With a stored pointer, it alone says whether the task it names is asked the same.
  const named = pointer && !ctx.decisionOwner ? undefined : own?.same_as;
  const draftContext = { more: derived.askForm?.more, kind: derived.askForm?.kind, options: derived.askForm?.options };
  const draftStillLocal = (ask: string): boolean => !isLocalDraftAsk(ask) || localDraftContext(derived.ask!, draftContext);
  const same = (a: RolledAsk): boolean => {
    if (!draftStillLocal(a.ask) || ctx.isHold?.(a.id, a.ask)) return false;
    const theirs = ctx.declared?.(a.id);
    if (theirs?.decision_owner?.taskId === selfId) return false;
    // Hard identity cannot be waived by a model's generic "different" label.
    if ((derived.decision?.id && derived.decision.id === a.decision?.id)
      || sameAskText(derived.ask, a.ask)) return true;
    if (theirs?.ask_distinct) return false;
    if ((a as RelativeAsk).matter && !own?.ask_distinct) return true;
    return named === a.id || theirs?.same_as === selfId || sameAskText(derived.ask, a.ask);
  };
  const pick = (): { hit: RolledAsk; team?: true } | undefined => {
    if (ctx.decisionOwner) return { hit: ctx.decisionOwner, team: true };
    // "Different" protects genuinely different decisions, not duplicate stable ids or exact asks.
    const hardSame = (a: RolledAsk): boolean => !!(derived.decision?.id && derived.decision.id === a.decision?.id) || sameAskText(derived.ask, a.ask);
    if (own?.ask_distinct && !asks.some(hardSame) && !(ctx.relatives ?? []).some(hardSame)) return undefined;
    // Below it first: the deepest task shows it.
    const below = asks.find(same);
    if (below) return { hit: below };
    // Beside it: the older task keeps it (a fixed order, so two teammates never trade it as their
    // turns come and go), one answered there already takes it, and a fold made before stays where it
    // is (its holder still shows it: a teammate folded under another is never a holder).
    const self = { id: selfId, createdAt: ctx.selfCreatedAt };
    const beside = (ctx.relatives ?? []).find((r) => same(r) && (r.answered || prev?.id === r.id || ranksFirst(r, self)));
    return beside ? { hit: beside, team: true } : undefined;
  };
  const picked = pick();
  let fold: SameAskFold | null = null;
  /** The pointed ask, once he wrote in that chat while it was asked and the task asks one nobody read by now. */
  let pointed = prev?.unread && prev.key === key ? prev.pointed : undefined;
  const under = ({ hit, team }: { hit: RolledAsk; team?: true }): SameAskFold => {
    const unread = !!(hit as RelativeAsk).unread;
    const kept = prev && prev.id === hit.id && prev.key === key;
    // A question nobody read has a time of its own: what he wrote to it is no word to the pointed one, nor the other way round.
    const goesOn = kept && (unread || prev.unread ? !!prev.unread === unread && askKey(prev.ask) === askKey(hit.ask) : true);
    const at = goesOn && prev.at ? prev.at : (ctx.nowIso ?? new Date().toISOString());
    const decision = ctx.foldsDecision ? hit.decision?.id ?? (kept ? prev.decision : undefined) : undefined;
    return {
      id: hit.id, title: hit.title, ask: hit.ask, key, stamp, at,
      ...(team ? { team: true as const } : {}), ...((hit as RelativeAsk).answered ? { answered: true as const } : {}),
      ...((hit as RelativeAsk).matter ? { matter: (hit as RelativeAsk).matter } : {}),
      ...((hit as RelativeAsk).elsewhere ? { elsewhere: true as const } : {}),
      ...((hit as RelativeAsk).letter ? { letter: true as const } : {}),
      ...((hit as RelativeAsk).spoke ? { spoke: true as const } : {}),
      ...(unread ? { unread: true as const, ...(pointed ? { pointed } : {}) } : {}),
      ...(decision ? { decision } : {}),
    };
  };
  if (picked) {
    fold = under(picked);
  } else if (!ctx.cardPointer && !prev?.elsewhere && !prev?.unread && (!prev || draftStillLocal(prev.ask))) {
    // An answer given there for the user that was taken back since the fold (sessions/ask-withdraw.ts):
    // only what reached that task after it counts (2026-11-09 review: a teammate read the withdrawn
    // answer as answered for good).
    // The words that task asks it in may be known by its pointer alone (decision-owner.ts toldAnswered).
    const left = pointer?.taskId === prev?.id ? pointer : undefined;
    const takenAt = prev?.at ? Date.parse(ctx.withdrawnAt?.(prev.id, [prev.ask, ...(left ? [left.askKey] : [])], left?.decisionId ?? prev.decision) ?? '') : NaN;
    const takenBack = Number.isFinite(takenAt) && takenAt >= Date.parse(prev!.at);
    const kept = !!prev?.at && prev.key === key && madeFor(ctx.prev, derived, own);
    if (prev && kept && (!prev.answered || takenBack) && ctx.stillAsks?.(prev.id, prev.ask, prev.decision)) {
      const { answered: _answered, ...open } = prev;
      fold = open;
    } else if (prev && kept) {
      // The answer reached that task: a person wrote to it, or a lead, VP or Main answered it there.
      const since = takenBack ? takenAt : Date.parse(prev.at);
      const reached = (...at: Array<string | null | undefined>) => at.some((v) => Date.parse(v ?? '') >= since);
      const recorded = reached(ctx.answeredAt?.(prev.id, prev.ask), ctx.repliedThere?.(prev.id, prev.ask, prev.decision));
      const stands = !!prev.answered && !takenBack;
      const words = stands || reached(ctx.personInputAt?.(prev.id, prev.decision));
      // Told already (a pointer with no time: by an older Walnut), or its next ask was read as another decision.
      const settled = stands && !!pointer && (!!pointer.told_at || !pointer.at || !!pointer.answered_at);
      // Neither words of his in that chat nor how that task's own ask of now stands say anything of the pointed one while it asks a question nobody read.
      if (recorded || settled || (!ctx.ownerNow?.unread && (words || ctx.answeredThere?.(prev.id)))) fold = { ...prev, answered: true };
      else if (words) pointed = prev.ask;
    }
  }
  if (!fold && !prev && ctx.toldAnswered && (!ctx.ownerNow || ctx.ownerNow.unread)) fold = under({ hit: ctx.toldAnswered, team: true });
  // Answered before it was read, or read by nobody: no place to wait on, and no answer.
  if (!fold && ctx.ownerNow && !(ctx.ownerNow.unread && (ctx.ownerNow.answered || ctx.ownerNow.noReader))) fold = under({ hit: ctx.ownerNow, team: true });
  if (!fold) return derived;
  const out: UserStatus = {
    state: 'waiting', kind: 'task', waitingOn: foldWords(fold), sameAsk: fold,
    ...(derived.now ? { now: derived.now } : {}),
    ...(derived.next ? { next: derived.next } : {}),
    ...(derived.now || derived.next ? reportSource(derived) : {}),
    ...(derived.at ? { at: derived.at } : {}),
    ...(derived.stale ? { stale: derived.stale } : {}),
    ...(derived.due ? { due: derived.due } : {}),
    ...(derived.asks ? { asks: derived.asks } : {}),
  };
  return out;
}

/**
 * A task's ask that a lead, a VP or Main answered for the user (2026-11-04, a VP's reflection: Main
 * had decided six questions for the user and written them into the lead's record, and the lead
 * still waited on him with them). Recorded on the asking task when one of them answers it with
 * `task_send answers_ask` (sessions/ask-answer.ts), whose message tells the asker once.
 */
export interface AskAnswer {
  /** The ask it answered (askKey) and its words. */
  key: string;
  ask: string;
  /** Its answer, cut to a line or two. */
  text: string;
  /** Who answered: a task id, or `human`, and the name the user reads. */
  by: string;
  byTitle: string;
  at: string;
  /** The user's own words it acts on, for an ask of a kind only they approve (APPROVAL_KINDS). */
  userWords?: string;
  /** Answering task's session, from the resolved caller; absent = a person or unknown. */
  sessionId?: string;
  /** The decision the ask carried when it was answered (ask-decision.ts): the same decision asked
   *  again in other words is still answered. Absent on an answer recorded before decisions had ids. */
  askId?: string;
  /** Its decision key then (id, revision, deadline, links): a new fact named since is asked again. */
  decisionKey?: string;
  /** The user withdrew the ask for good (task_send answers_ask with withdraw_ask, on their own words):
   *  it holds past ASK_ANSWER_HOLD_MS. Another decision still comes back, by the same rules. */
  withdrawn?: true;
}

/** The writer of a status's now/next, kept when a fold or an answer rebuilds it (user-status.ts reportSourceOf). */
function reportSource(s: Pick<UserStatus, 'reportBy' | 'reportSessionId'>): Pick<UserStatus, 'reportBy' | 'reportSessionId'> {
  return { ...(s.reportBy ? { reportBy: s.reportBy } : {}), ...(s.reportSessionId ? { reportSessionId: s.reportSessionId } : {}) };
}

/** An answer for the user that was taken back (sessions/ask-withdraw.ts), kept on the task as a record. */
export interface AskAnswerWithdrawal {
  key: string;
  ask: string;
  /** The answer that was taken back: its words, who gave it and when. */
  text: string;
  answeredBy: string;
  answeredByTitle: string;
  answeredAt: string;
  /** The decision that answer was to (AskAnswer.askId). Absent when it had none, or taken back by an older Walnut. */
  askId?: string;
  /** Who took it back: a task id, or `human`, and the name the user reads. */
  by: string;
  byTitle: string;
  at: string;
  reason?: string;
  /** Its report still asked it then, so it went back on the user's Needs you. */
  needsAgain: boolean;
  /** Told to a teammate whose same ask was folded under that task and read answered there. */
  via?: { id: string; title: string };
  /** How the task hears it: told, with its next message (session-message-queue.ts), or not at all (complete, no session). */
  told: 'now' | 'next_message' | 'not';
}

/** A close's hold that is the very question the task's own report asks (owed-to-user.ts: its one item): that question, not a second thing. Pure. */
export function holdIsReportAsk(owed: { items: readonly string[] } | null | undefined, report: Pick<StatusReport, 'state' | 'ask'> | null | undefined): boolean {
  return owed?.items.length === 1 && report?.state === 'needs' && !!report.ask && askKey(owed.items[0]) === askKey(report.ask);
}

/** The withdrawals a task keeps (Task.asks_withdrawn), oldest first. */
export const ASKS_WITHDRAWN_MAX = 8;

/**
 * When an answer to `ask` was last taken back on that task (Task.asks_withdrawn), or null: by the decision id when the
 * record and the asker (`decision`) both have one, else by the words of the ask (or its askKey, all a pointer keeps):
 * the same, reworded, or a part of them. Several: any of the words the one decision is known by. Pure.
 */
export function withdrawnAtOf(list: readonly AskAnswerWithdrawal[] | null | undefined, ask: string | readonly string[] | null | undefined, decision?: string): string | null {
  const asks = (typeof ask === 'string' ? [ask] : ask ?? []).filter(Boolean);
  let best: string | null = null;
  for (const w of list ?? []) {
    if (w.via) continue;
    const same = decision && w.askId ? w.askId.toLowerCase() === decision.toLowerCase()
      : asks.some((a) => w.key === askKey(a) || sameAskReworded(w.ask, a) || askIsPartOf(a, w.ask));
    if (same && (!best || w.at > best)) best = w.at;
  }
  return best;
}

/** An answer above holds this long: a much later ask in the same words is a new decision. */
export const ASK_ANSWER_HOLD_MS = 7 * 24 * 60 * 60_000;

/** The answers a task keeps (Task.asks_answered); Task.ask_answered, the last one, for a record written before. */
export const ASKS_ANSWERED_MAX = 8;

/** What answerHolds knows of the ask now: its decision (ask-decision.ts) and when a person last wrote
 *  in the task (SessionRecord.humanInputAt), which lifts a withdrawal made before it. */
export interface AnswerDecision {
  id?: string; key?: string; said?: boolean; personAt?: string;
  more?: string; kind?: string; options?: readonly unknown[];
  /** The question and the choices of the card that asks, as it will read; only the lookup of what he answered reads them (ask-repeat.ts). */
  card?: { ask?: string | null; options?: readonly string[] };
}

/** The one local-only boundary for answers and folds, including the ask's hidden details. */
function localDraftContext(ask: string, context?: AnswerDecision | null): boolean {
  return isLocalDraftAsk(ask, context?.more) && !context?.options?.length
    && (!context?.kind || context.kind === 'yes_no' || context.kind === 'text');
}

/** The current ask's shape accompanies its words wherever a prior answer is checked. */
export function answerContextOf(report: Pick<StatusReport, 'ask_more' | 'ask_kind' | 'ask_options'> | null | undefined): AnswerDecision {
  return { more: report?.ask_more, kind: report?.ask_kind, options: report?.ask_options };
}

/**
 * Whether `answer` still answers `ask` now, inside the hold (past it, for an ask the user withdrew):
 * the decision the session itself named, unchanged (`said` with the id and decision key it had when it
 * was answered, so a new fact, deadline, option or link the session named is asked again: ask-decision.ts),
 * the same words, the same ask reworded (sameAskReworded), or one part of what it answered asked again
 * on its own (2026-11-05: Main answered six questions at once, and the task asked one of them again in
 * a letter of its own). An id Walnut kept from the words alone never holds it by itself: hiding an ask
 * needs more than keeping it quiet (2026-11-10, a review: a shared-word rule hid "delete production"
 * under an answer about staging). Pure.
 */
export function answerHolds(
  answer: AskAnswer | null | undefined, ask: string | null | undefined, nowMs = Date.now(),
  decision?: AnswerDecision | null,
): boolean {
  if (!answer || !ask) return false;
  // A local draft and its later publication are different steps, even if the session reuses
  // its decision id or the sending question is a subset of the draft question's words.
  if (isLocalDraftAsk(answer.ask) && !localDraftContext(ask, decision)) return false;
  const at = Date.parse(answer.at);
  // A withdrawal holds for good until the user writes in the task after it: then they brought it up.
  const withdrawn = !!answer.withdrawn && !(decision?.personAt && decision.personAt > answer.at);
  if (!Number.isFinite(at) || (!withdrawn && nowMs - at > ASK_ANSWER_HOLD_MS)) return false;
  const sameId = !!decision?.id && !!answer.askId && decision.id.toLowerCase() === answer.askId.toLowerCase();
  // The same decision with a new fact since (a revision, deadline, option or link): asked again,
  // whatever its words.
  if (sameId && decision!.key && answer.decisionKey && decision!.key !== answer.decisionKey) return false;
  if (sameId && decision!.said && decision!.key && decision!.key === answer.decisionKey) return true;
  if (askKey(ask) === answer.key || sameAskReworded(answer.ask, ask)) return true;
  return askIsPartOf(ask, answer.ask);
}

/**
 * Whether `part` asks only what `whole` already asks: at least SAME_ASK_MIN_WORDS content words, all
 * of them in `whole`, the same numbers, and the same "not" (askShape). Pure.
 */
export function askIsPartOf(part: string, whole: string): boolean {
  const p = askShape(part);
  const w = askShape(whole);
  if (p.neg !== w.neg || p.words.length < SAME_ASK_MIN_WORDS) return false;
  const at = new Map(w.words.map((x, i) => [x, i] as const));
  // Every word in it; with a number, in the same order too, since a number belongs to the words
  // before it ("production database 1" is no part of "staging database 1 and production database
  // 2"); and pointing the same way ("from production to staging" is no part of "from staging to
  // production").
  const ordered = p.words.some((x) => x.startsWith('#'));
  let last = -1;
  for (const x of p.words) {
    const i = at.get(x);
    if (i === undefined || (ordered && i < last)) return false;
    last = i;
  }
  return !p.links || !w.links || pointsWithin(p.links, w.links);
}

/** The answer of `answers` that still answers `ask` now, or null. Pure. */
export function answerFor(
  answers: readonly (AskAnswer | null | undefined)[], ask: string | null | undefined, nowMs = Date.now(),
  decision?: AnswerDecision | null,
): AskAnswer | null {
  for (const a of answers) if (answerHolds(a, ask, nowMs, decision)) return a!;
  return null;
}

/**
 * The answers a task keeps once `answer` is recorded (Task.asks_answered, oldest first): it replaces an
 * earlier answer to the same ask, the newest ASKS_ANSWERED_MAX of them kept, except that an ask the
 * user withdrew for good stays withdrawn: a later plain answer to it never replaces that record, and
 * nothing pushes it out (one per ask: a withdrawal of the same ask replaces it). Pure.
 */
export function keptAnswers(prev: readonly AskAnswer[], answer: AskAnswer): AskAnswer[] {
  const others = prev.filter((a) => a.key !== answer.key || (a.withdrawn && !answer.withdrawn));
  const all = [...others, answer];
  const plain = all.filter((a) => !a.withdrawn).slice(-ASKS_ANSWERED_MAX);
  return all.filter((a) => a.withdrawn || plain.includes(a));
}

/** Every answer recorded on a task, newest first. */
export function answersOf(t: { ask_answered?: AskAnswer | null; asks_answered?: AskAnswer[] | null } | null | undefined): AskAnswer[] {
  const list = [...(t?.asks_answered ?? [])].reverse();
  if (t?.ask_answered && !list.some((a) => a.key === t.ask_answered!.key && a.at === t.ask_answered!.at)) list.unshift(t.ask_answered);
  return list;
}

/** Ask kinds only the user may approve (approval-kinds.ts, one list with the Approvals switch). */
export { APPROVAL_KINDS } from './approval-kinds.js';

/** Walnut's line at the head of the answering message: the one time the asker is told. */
export function askAnswerLine(ask: string, byTitle: string): string {
  return `[Walnut: ${byTitle.replace(/\s+/g, ' ').slice(0, 80)} answers here, in the user's place, the ask you put to the user: "${ask.replace(/\s+/g, ' ').slice(0, 200)}". `
    + 'Walnut took it off the user\'s Needs you. Act on this answer and do not ask the user it again; if it leaves a different decision open, ask that one in its own words.]';
}

/** Its wait in words, after "Waiting on": its own next step, and who answered in the user's place, first. */
export function answeredWords(a: Pick<AskAnswer, 'byTitle' | 'text'>): string {
  return `its next step, answered by ${a.byTitle.replace(/\s+/g, ' ').slice(0, 80)} for you: ${a.text.replace(/\s+/g, ' ').slice(0, 160)}`;
}

/**
 * The status shown for a task whose own question a lead, VP or Main already answered for the user
 * (`answer`, Task.ask_answered): Waiting on itself to act on the answer, never Needs you, while it
 * asks the same in the same words. Any other status as derived; one that shows what it left for him at its close
 * (heldAsk) only by an answer to those very words, never by one to a question it shares words with. Only the session's own question
 * (in its report, or an org node's in its chat): a Board choice, a letter and a prompt are settled
 * where they live (ask-answer.ts settles them there), so they leave by themselves. Pure.
 */
export function answeredAbove(
  derived: UserStatus, answers: AskAnswer | readonly AskAnswer[] | null | undefined, nowMs = Date.now(), personAt?: string,
): UserStatus {
  // An org node's own question reads Waiting on the user in its chat (user-status.ts asOrgNode): answered the same way.
  const chat = derived.state === 'waiting' && derived.kind === 'you' && !!derived.chatAsk && !derived.chatAskFrom;
  if (!answers || !(chat || (derived.state === 'needs' && derived.source === 'session' && derived.ask))) return derived;
  const asked = chat ? derived.chatAsk! : derived.ask!;
  const given = Array.isArray(answers) ? answers as readonly AskAnswer[] : [answers as AskAnswer];
  const answer = answerFor(derived.heldAsk ? given.filter((a) => a.key === askKey(asked)) : given, asked, nowMs, { ...derived.decision,
    more: derived.askForm?.more, kind: derived.askForm?.kind, options: derived.askForm?.options,
    ...(personAt ? { personAt } : {}),
  });
  if (!answer) return derived;
  return {
    state: 'waiting', kind: 'task', waitingOn: answeredWords(answer),
    answeredFor: { by: answer.by, byTitle: answer.byTitle, at: answer.at, ask: answer.ask, ...(answer.sessionId ? { sessionId: answer.sessionId } : {}) },
    ...(derived.now ? { now: derived.now } : {}),
    ...(derived.next ? { next: derived.next } : {}),
    ...(derived.now || derived.next ? reportSource(derived) : {}),
    ...(derived.at ? { at: derived.at } : {}),
    ...(derived.stale ? { stale: derived.stale } : {}),
    ...(derived.due ? { due: derived.due } : {}),
    ...(derived.asks ? { asks: derived.asks } : {}),
  };
}

/** An open ask in a task's tree, as a write is checked against it (same-ask-tree.ts). */
export interface TreeAsk {
  taskId: string;
  title: string;
  ask: string;
  /** Where it lives: the task's status (its own question, a Board choice), an open decision letter,
   *  or a card waiting on him on the Threads of a task around it (read by the meaning check only, same-ask-meaning.ts). */
  where: 'status' | 'letter' | 'thread';
  letterId?: string;
  /** where 'letter': an open sign-in letter, which any task may point its status at (sessions/letter-pointer.ts). */
  signIn?: true;
  /** where 'thread': the card's id and title. */
  threadId?: string;
  threadTitle?: string;
  /** When it was asked or last written (ISO), where known: the meaning check lists the newest first. */
  at?: string;
  /** where 'letter' or 'thread': when it began to wait on him (ISO), whatever was written to it since. */
  since?: string;
  /** The meaning check found it (same-ask-meaning.ts), not the words: the refusal says so. */
  byMeaning?: boolean;
  /** What he reads under the question (a report's ask_more, a card's reply): the meaning check reads it to know what the question is about. */
  detail?: string;
  /** The tasks it lists beside its own: those its card or its letter names. Whether its words may be told is asked of them too. */
  lists?: readonly string[];
  /** A decision he answered on that card (ask-repeat.ts), with his words: the meaning check lists it as answered, never as open. */
  answered?: string;
  /** Where that task stands to the writer's task. */
  relation: 'ancestor' | 'descendant' | 'team' | 'elsewhere';
  /** Another team's ask about the same matter (ask-matter.ts): the ticket or issue both name. One
   *  matter is one ask, whatever its words. */
  matter?: string;
}

/** The first open ask in the tree that asks what `text` asks (or one about the same matter), or null. */
export function findSameAsk(text: string, asks: readonly TreeAsk[]): TreeAsk | null {
  return asks.find((a) => sameAskText(text, a.ask)) ?? asks.find((a) => !!a.matter) ?? null;
}

/** The reason given for asking again anyway (one line), or ''. */
export function sameAskReasonOf(input: { same_ask_reason?: unknown; sameAskReason?: unknown } | null | undefined): string {
  const raw = input?.same_ask_reason ?? input?.sameAskReason;
  const reason = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return reason.length >= SAME_ASK_REASON_MIN ? reason : '';
}

const RELATION_WORDS: Record<TreeAsk['relation'], string> = {
  ancestor: 'a task above this one', descendant: 'a subtask of this one', team: 'a task in this team', elsewhere: 'another task',
};

/** `ask` for a reader that may not be told its words (sessions/card-end.ts mayBeToldIn): its ids alone. A refusal then gives the call that reads it. Pure. */
export function askByIds(ask: TreeAsk): TreeAsk {
  const { detail: _detail, ...rest } = ask;
  return { ...rest, title: '', ask: '', ...(ask.threadTitle ? { threadTitle: '' } : {}) };
}
/** A task by its title and id, or by its id alone when its title may not be told ('' : askByIds). */
export const taskNamed = (title: string, id: string): string => (title ? `"${title.replace(/\s+/g, ' ').slice(0, 100)}" (${id})` : `the task ${id}`);
/** The words of an ask, or the call that reads them when they may not be told (''). */
const wordsOr = (ask: string, call: string): string => (ask ? `: "${ask.replace(/\s+/g, ' ').slice(0, 200)}"` : ` (${call} reads it)`);

/** The call that reads the place `hit` as written: any session's to make, also one that may not be told its words. */
export const readsPlace = (hit: Pick<TreeAsk, 'where' | 'taskId' | 'letterId' | 'threadId'>): string =>
  (hit.where === 'letter' ? `human_inbox_get {"id":"${hit.letterId}"}` : hit.where === 'thread' ? `thread_get {"id":"${hit.threadId}","task":"${hit.taskId}"}` : `task_get {"id":"${hit.taskId}"}`);

/** The refusal's words for an ask a lead, VP or Main already answered for the user. `apart`: the task it was answered to, whose words the reader may not be told. */
export function answeredAskMessage(answer: AskAnswer, what: AskOutlet, apart?: string): string {
  const verb = outletVerb(what);
  if (apart) {
    return `${verb}: the task ${apart} has this already answered for the user (${answer.at.slice(0, 16).replace('T', ' ')} UTC; task_get {"id":"${apart}","fields":["ask_answered","asks_answered"]} reads it). `
      + `If it leaves a different decision open, ask that one in its own words, or pass same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying why it is not answered.`;
  }
  return `${verb}: ${answer.byTitle.replace(/\s+/g, ' ').slice(0, 80)} already answered this for the user (${answer.at.slice(0, 16).replace('T', ' ')} UTC), `
    + `when you asked "${answer.ask.replace(/\s+/g, ' ').slice(0, 160)}": "${answer.text.replace(/\s+/g, ' ').slice(0, 240)}". `
    + `Act on that answer. If it leaves a different decision open, ask that one in its own words, or pass same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying why it is not answered.`;
}

/** The refusal's words for a decision letter that asks again what the task's own Needs you asks. `answeredOn`: the card he answered it on, not read yet. `ownAsk` '': a choice's reader may not be told it. */
export function ownAskMessage(ownAsk: string, what: AskOutlet, taskId?: string, answeredOn?: string): string {
  const asks = (call: string): string => wordsOr(ownAsk, call);
  if (answeredOn) {
    return `${outletVerb(what)}: the user already answered this on the card ${answeredOn}${ownAsk ? asks('') : ''}. `
      + `Read his answer there first (thread_get {"id":"${answeredOn}","task":"${taskId}"}) and act on it. `
      + `If it really is a separate decision, pass same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying why.`;
  }
  if (what === 'choice') {
    return `${outletVerb(what)}: the task it is about already asks the user this on his Needs you${asks(`task_get {"id":"${taskId}"}`)}. `
      + 'Leave the choice off the Board and name that task there instead (<walnut-task>); its answer reaches you through that task. '
      + `If it really is a separate decision, pass same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying why.`;
  }
  return `${outletVerb(what)}: your own status already asks the user this on his Needs you${asks('')}. `
    + 'One task asks the user one thing, in one place: a letter would put the same decision before him twice. '
    + 'If the letter says it better (a new fact, a button), put that in your status ask instead (task_report_set, or your turn-end report). '
    + `If it really is a separate decision he must also make, pass same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying why.`;
}

/** Where a new ask of the user is being put: a decision letter, a status report, a Board choice. */
export type AskOutlet = 'letter' | 'report' | 'choice';

/** How a refusal of it starts. */
export function outletVerb(what: AskOutlet): string {
  return what === 'letter' ? 'Not sent' : what === 'choice' ? 'Choice not added' : 'Not put on the user';
}

/** The refusal's words: which ask, where, and what to do instead. One without its words (askByIds) is named by its ids and the call that reads it. */
export function sameAskMessage(hit: TreeAsk, what: AskOutlet): string {
  const where = hit.where === 'letter' ? `in its open decision letter ${hit.letterId}`
    : hit.where === 'thread' ? `on its card ${hit.ask ? `"${(hit.threadTitle ?? '').replace(/\s+/g, ' ').slice(0, 100)}" ` : ''}(thread ${hit.threadId}) of its Threads`
    : 'in its status (Needs you)';
  const verb = outletVerb(what);
  const who = taskNamed(hit.title, hit.taskId);
  const asks = wordsOr(hit.ask, readsPlace(hit));
  if (hit.matter) {
    return `${verb}: ${who}, in another team, already asks the user about ${matterWords(hit.matter)} ${where}${asks}. `
      + 'One matter is asked of the user in one place. Do not ask it again: tell that task what you know or want (task_send), and its ask carries it; the user\'s answer reaches you through it. '
      + `If yours is a separate decision the user must also make, pass same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying why.`;
  }
  const instead = (hit.where === 'thread' || hit.signIn)
    ? `Do not ask it again: the user answers it on that ${hit.signIn ? 'letter' : 'card'}. Point your status at it (task_report_set, needs, same_as "${hit.signIn ? hit.letterId : hit.threadId}") and you are told his answer.`
    : what === 'choice'
      ? 'Leave the choice off the Board and name that task there instead (<walnut-task>); its answer reaches you through that task.'
    : 'Do not ask it again: the user answers it there, and that task carries the answer (task_send it if you need the answer too).';
  const judged = hit.byMeaning ? ' (in other words: a model judged it the same decision, and can be wrong)' : '';
  return `${verb}: ${RELATION_WORDS[hit.relation]}, ${who}, already asks the user this ${where}${judged}${asks}. `
    + `The user sees one decision once. ${instead} If it really is a different decision, write it so, or pass same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying why it is not the same.`;
}

export class SameAskError extends Error {
  readonly code = 'same_ask';
  readonly status = 409;
  constructor(message: string, readonly hit: TreeAsk) {
    super(message);
    this.name = 'SameAskError';
  }
}
