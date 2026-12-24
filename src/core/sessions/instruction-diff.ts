/**
 * What a running session lacks of its current default instructions (pure; the
 * delivery bookkeeping is instruction-notice.ts).
 *
 * Two kinds of lines. A plain rule line is told when the session's prompt lacks
 * it. A versioned block (the user's profile from USER.md, a Main's or lead's core
 * instructions: user-profile-context.ts userProfileLine, session-context.ts
 * orgInstructionsLine) is a head line ending with BLOCK_LEAD's words, which name
 * its version once, then its lines up to the next blank line (`versionedBlock`).
 * Every save makes a new version, so comparing them as plain lines re-sent the whole block
 * for a one-line change (2026-10-30: a one-line USER.md save sent its 4.9 KB to
 * about 25 live sessions). A block is compared by its untagged words against the
 * version the session holds: only the new or reworded lines are told, with the
 * lines that were removed; a session that never had the block gets it whole.
 * A change is never sent as the whole block (2026-11-03: a save that reworded 10
 * of 27 lines went whole, 5 to 6 KB, to every live session). A reworded line is
 * told once, as its new wording, never also as removed (2026-11-11: three saves
 * that each reworded 8 to 10 lines to stay under the USER.md budget sent every one
 * twice, its new wording and again under "Removed"), and a renamed sub-heading
 * leaves the lines under it unchanged (the same night, "## Standing rules (agents
 * keep asking these)" became "## Standing rules" and all its lines went out again).
 * Any reworded line, a rule or a block line alike, is told as the clauses that changed in it,
 * `"old" → "new"` (line-edit.ts), whenever that is shorter than the line (2026-11-20: the Threads
 * rules, one 6 KB line, went whole to every session four times in one night, each for one
 * sentence; 2026-12-11: told by sentences, a one-clause change still cost the whole sentence twice).
 */

import { parsedText, textHash } from './instruction-text-cache.js';
import { EDIT_MIN_CHARS, lineEdit, lineEditText } from './line-edit.js';

export { EDIT_MIN_CHARS, sentencesOf } from './line-edit.js';

/** A short, stable hash of a text (a long one's is remembered while in use: instruction-text-cache.ts). */
export const hash = textHash;

/**
 * How a block's head ends: the version, named once. Its lines carry no tag of their own
 * (2026-11-19: with "Each line of this version starts with [v16908844]:" and the tag in front of
 * every line, a model began its own replies with "[v16908844]", and the user read it in the chat).
 */
const blockLead = (version: string) => `This version (${version}) is the lines below, up to the next blank line:`;
const HEAD_RE = /This version \((v[0-9a-f]{8})\) is the lines below, up to the next blank line:$/;
/**
 * The head of a block as Walnut wrote it until 2026-11-19, every line after it tagged "[vXXXXXXXX] ".
 * A session spawned before then still holds its prompt that way (prompt-refresh.ts replays it), so
 * it is still read, and such a session is told once that the tags are not part of a reply (LEGACY_TAGS_NOTE).
 */
const LEGACY_HEAD_RE = /Each line of this version starts with \[(v[0-9a-f]{8})\]:$/;
/** Told once to a session whose prompt still tags block lines (`Parsed.legacyTags`); restated after a compaction. */
export const LEGACY_TAGS_NOTE = 'Some parts of your system prompt mark each of their lines with a version tag in square brackets '
  + '(an open bracket, v and eight hex digits). The tag only names which version of that part you hold; it is not part of '
  + 'the rule and never part of what you write: start no reply, progress line or message with one, whatever an earlier '
  + 'summary of this conversation says.';

/**
 * The same, for a session whose prompt Walnut rebuilt on the new form (prompt-refresh.ts): the old
 * tags are gone from its prompt but not from its conversation, whose summary may still say to
 * write them (2026-11-19: "lines start with `[v16908844]`"). Kept at the end of its new prompt.
 */
export const LEGACY_TAGS_AFTER_REFRESH = 'Earlier in this conversation, some parts of your system prompt marked each of their lines with '
  + 'a version tag in square brackets (an open bracket, v and eight hex digits). The tag only named a version; it was never part of '
  + 'what you write: start no reply, progress line or message with one, whatever an earlier summary of this conversation says.';

/**
 * A versioned block as the prompt carries it: its head, the version named once at its end, then
 * its lines (blank ones left out, since a blank line ends the block), then the blank line.
 */
export function versionedBlock(head: string, version: string, text: string): string {
  const lines = text.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  return `${head} ${blockLead(version)}\n${lines.join('\n')}\n\n`;
}
/** A removed line is named, not repeated in full. */
const REMOVED_MAX_CHARS = 80;

/**
 * A block is named by what it is, so a new version of it, or a heading added
 * above it, is still the same block. Every versioned block Walnut writes has a
 * name here (tests/core/instruction-diff.test.ts); an unknown one falls back to
 * where it sits.
 */
const BLOCK_KINDS: Array<[string, RegExp]> = [
  ['user-profile', /^Your user's profile and standing rules, from memory\/USER\.md /],
  // "<who> cleared the instructions for your role at <time>": who may be an agent's name.
  ['core-instructions', /^(Your core instructions[,:] |.+ cleared the instructions for your role at \d{4}-)/],
  ['reply-language', /^Reply language, the user's setting \(v[0-9a-f]{8}\): /],
  // Words other people read (reply-language-context.ts outwardLanguageLine).
  ['outward-language', /^Language for other people, the user's setting \(v[0-9a-f]{8}\): /],
  // A task's Threads, turned on by the user (session-context.ts TASK_THREADS_LINE).
  ['task-threads', /^Threads, the user's setting for your task \(v[0-9a-f]{8}\): /],
  // A task's Pure leader switch, turned on by the user (org/pure-leader.ts pureLeaderBlock).
  ['pure-leader', /^Pure leader, the user's setting for your task \(v[0-9a-f]{8}\): /],
];

/** Every kind of versioned block Walnut writes (tests/core/sessions/version-tag-guard.test.ts covers each). */
export const BLOCK_KIND_IDS = BLOCK_KINDS.map(([id]) => id);

/**
 * The head without what changes at every save (its version, its time), so a change of form reads as
 * one. Without how it names its version either: the same head in the old tagged way is the same form,
 * so the change of 2026-11-19 re-sent no block to a running session.
 */
const formOf = (head: string) => hash(head.replace(HEAD_RE, '').replace(LEGACY_HEAD_RE, '').trim()
  .replace(/v[0-9a-f]{8}/g, 'v').replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}( UTC)?/g, 't'));

/** The "Added by X:" line of a Main's or lead's instructions: whose words the lines after it are. */
export const opensAuthor = (word: string) => /^Added by .+:$/.test(word);
/** The line a block ends with when not all of it fit ("(USER.md runs past 4000 characters here; ...)"): not a rule. */
const TRUNCATED_RE = /^\(.+ runs past \d+ characters here;.+\)$/;
/** A sub-heading inside a block (inside an author's part, when it has one). */
const opensSection = (word: string) => word.startsWith('#');

/**
 * A plain rule line and the heading it sits under (the charter's "## How we work"), shown with it.
 * `was`: the session's older wording of the line, when one reads as this line reworded: only the
 * clauses that changed are told (line-edit.ts lineEditText).
 */
export interface Changed { line: string; heading?: string; was?: string }

/**
 * A versioned block: its head, its version and its lines (`words`). `tagged`: each line as Walnut
 * tagged it until 2026-11-19, the way an instruction record of that time named the lines it told
 * (instruction-notice.ts heldBeyondPrompt).
 */
export interface Block { id: string; heading?: string; head: string; form: string; version: string; words: string[]; tagged: string[] }

/** The version of a block a session holds: told to it, or in its prompt (`form`: formOf its head; none from before it was kept). */
export interface BlockView {
  version: string; words: string[]; form?: string;
  /** Told it is gone, and when (`at`; none on marks from before 2026-11-25). */
  gone?: true; at?: string;
  /** Restated whole after a notice had said it was gone (instruction-diff.ts dueChanges `restored`). */
  restoredAt?: string;
}

export interface Parsed {
  /** Every trimmed line of the text, block lines included. */
  all: Set<string>;
  /** Plain rule lines in order (headings, blank lines and block lines left out). */
  plain: Changed[];
  blocks: Map<string, Block>;
  /** A block in the old form, every line tagged with its version (LEGACY_HEAD_RE). */
  legacyTags?: true;
}

/**
 * Lines and versioned blocks of a prompt. Remembered per text while in use (instruction-text-cache.ts):
 * the host slice asks for every session at every push, and the notice diff is keyed by the parse.
 */
/** `hot`: the default instructions, read at every build; a full cache makes room for them. */
export function parseInstructions(text: string, hot = false): Parsed {
  return parsedText(text, parseText, hot);
}

function parseText(text: string): Parsed {
  const all = new Set<string>();
  const plain: Changed[] = [];
  const blocks = new Map<string, Block>();
  const perHeading = new Map<string, number>();
  let heading: string | undefined;
  let block: Block | null = null;
  let legacy = false;
  let legacyTags = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    all.add(line);
    if (block) {
      const tag = `[${block.version}] `;
      if (legacy && line.startsWith(tag)) { block.tagged.push(line); block.words.push(line.slice(tag.length)); continue; }
      // A line keeps its indent (a nested list item), as the old form kept it after the tag.
      if (!legacy && line) { const word = raw.trimEnd(); block.tagged.push(tag + word); block.words.push(word); continue; }
      block = null;
    }
    if (!line) continue;
    const legacyHead = LEGACY_HEAD_RE.exec(line);
    const head = HEAD_RE.exec(line) ?? legacyHead;
    if (head) {
      legacy = !!legacyHead;
      if (legacy) legacyTags = true;
      const kind = BLOCK_KINDS.find(([, re]) => re.test(line))?.[0];
      const n = perHeading.get(kind ?? heading ?? '') ?? 0;
      perHeading.set(kind ?? heading ?? '', n + 1);
      const id = kind ? (n ? `${kind}#${n}` : kind) : `${heading ?? ''}#${n}`;
      block = { id, heading, head: line, form: formOf(line), version: head[1], words: [], tagged: [] };
      blocks.set(block.id, block);
      continue;
    }
    if (line.startsWith('#')) { heading = line; continue; }
    plain.push({ line, heading });
  }
  return { all, plain, blocks, ...(legacyTags ? { legacyTags: true as const } : {}) };
}

/**
 * A line of a block, with the "Added by X:" (`author`) and the sub-heading (`section`) it sits
 * under. `reworded`: a new line that takes the place of a line of the same meaning in older words.
 */
export interface Line { word: string; author?: string; section?: string; reworded?: true; was?: string }

/** One block's change for a session: whole (it never had it, or it changed form), or the new and removed lines. */
export interface BlockChange {
  block: Block; whole: boolean; from?: string; added: Line[]; removed: Line[];
  /** Told as changes against a version known to have the same head (its form): the head's description is held. */
  sameForm?: true;
  /** Told whole after the session was told it is gone: what it says applies (again). */
  restored?: { same: boolean };
}

/** A block the session holds that the current instructions no longer have at all. */
export interface BlockGone { id: string; heading?: string; from: string; removed: Line[] }

export interface Due { plain: Changed[]; blocks: BlockChange[]; gone: BlockGone[] }

/**
 * What to tell: the current plain lines the prompt lacks and the session was not
 * told (`toldPlain`, line hashes), and every block whose version differs from the
 * one the session holds (`views`, by block id; a block missing there is read from
 * the prompt). Null when nothing is due.
 */
export function dueChanges(
  current: Parsed, prompt: Parsed, toldPlain: Set<string>, views: Record<string, BlockView>,
  // By block id: lines its source still holds that did not fit in the block (user-profile-context.ts `cut`).
  beyond: Record<string, Set<string>> = {},
  // The plain lines the session was told, in full words (SessionInstructionsNoted.texts), newest first.
  heldTexts: readonly string[] = [],
): Due | null {
  // A told line the record cannot name (a wording told before full words were kept, or one pushed out
  // of them): what the session holds of a long line is then unknown, and its prompt's wording is no base.
  const known = knownHashes(current, prompt, heldTexts);
  const baseKnown = [...toldPlain].every((h) => known.has(h));
  const plain = withOlderWording(
    [...current.plain.filter((c) => !prompt.all.has(c.line) && !toldPlain.has(hash(c.line))), ...reverted(current, prompt, heldTexts)],
    heldTexts, baseKnown ? prompt.plain.filter((c) => !current.all.has(c.line)) : [], current,
  );
  // A prompt that still tags block lines: what the tags are, once (they are not the rules' words).
  if (prompt.legacyTags && !current.legacyTags && !toldPlain.has(hash(LEGACY_TAGS_NOTE))) plain.unshift({ line: LEGACY_TAGS_NOTE });
  const held = (id: string): BlockView | undefined => {
    if (views[id]) return views[id];
    const b = prompt.blocks.get(id);
    return b ? { version: b.version, words: b.words, form: b.form } : undefined;
  };
  const blocks: BlockChange[] = [];
  for (const block of current.blocks.values()) {
    const view = held(block.id);
    // Told it is gone (a view with no words) yet here again, even at that version: the session
    // holds none of it until told (2026-11-24: sessions falsely told their user's profile was gone
    // were never told it still applied, since its version had not changed).
    // Only a told record says so (a prompt's block with no lines is a block, not a gone one); one
    // from before `gone` was kept says so when the version is the one it was told is gone.
    // Told under another id, the same version: a block of a kind not named yet was named by where
    // it sat ("#0"), and is named by its kind now (2026-11-25: "Language for other people").
    const own = views[block.id];
    const told = own && !own.words.length ? own : goneByVersion(views, block.version);
    const toldGone = !!told && !told.words.length && block.words.length > 0 && (!!told.gone || told.version === block.version)
      && !answeredGone(views, told);
    if (view?.version === block.version && !toldGone) continue;
    // Whole: never had it, was told it is gone, or it changed form (Walnut's default
    // became the user's own words): a list of changes would read against the wrong head.
    if (!view || toldGone || !view.words.length || (view.form && view.form !== block.form)) {
      blocks.push({ block, whole: true, added: block.words.map((word) => ({ word })), removed: [], ...(toldGone ? { restored: { same: told!.version === block.version } } : {}) });
      continue;
    }
    // A line the budget cut is still in force: never paired as reworded into a new line, nor told removed.
    const changes = wordChanges(view.words, block.words, beyond[block.id]);
    // The truncation note is not a rule.
    const added = changes.added.filter((l) => !TRUNCATED_RE.test(l.word));
    const removed = changes.removed.filter((l) => !TRUNCATED_RE.test(l.word));
    // A save that kept every word (a new time stamp alone) changes nothing the session reads.
    if (!added.length && !removed.length) continue;
    blocks.push({ block, whole: false, from: view.version, added, removed, ...(view.form ? { sameForm: true as const } : {}) });
  }
  const gone: BlockGone[] = [];
  const ids = new Set([...prompt.blocks.keys(), ...Object.keys(views)]);
  for (const id of ids) {
    if (current.blocks.has(id)) continue;
    const view = held(id);
    if (view?.words.length) gone.push({ id, heading: prompt.blocks.get(id)?.heading, from: view.version, removed: view.words.map((word) => ({ word })) });
  }
  return plain.length || blocks.length || gone.length ? { plain, blocks, gone } : null;
}

/** Each word of a block with the parts it sits in, so the same words in two parts are two lines. */
function keyed(words: string[]): Keyed[] {
  let author: string | undefined;
  let section: string | undefined;
  return words.map((word) => {
    if (opensAuthor(word)) { author = word; section = undefined; return { word, key: `${word}\u0000\u0000${word}` }; }
    if (opensSection(word)) section = word;
    const line: Line = { word, ...(author ? { author } : {}), ...(section && section !== word ? { section } : {}) };
    return { ...line, key: keyOf(line) };
  });
}

/** Words that say nothing of what a rule is about: two different rules share them freely. */
const FILLER_WORDS = new Set(('a an the and or but of to in on at for from by with as is are be it its this that these those '
  + 'he she his her him they their them you your we our i me my so if then than when while do does every each any all').split(' '));
/**
 * A rule that forbids and one that asks are never the same rule, however close their words
 * ("Never X", "Always X"): a pair must agree on whether it says "never", "always" and any negation.
 * One that does not is listed as removed, the safe way.
 */
const NEGATIONS = new Set(['never', 'not', 'no', 'nothing', 'none', 'nobody', 'don', 'doesn', 'isn', 'won', 'cannot']);
const polarity = (word: string) => {
  const words: string[] = word.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  return `${words.includes('never')}${words.includes('always')}${words.some((t) => NEGATIONS.has(t))}`;
};
/**
 * The content words of a line as a set, for telling a rewording from another rule: filler left
 * out, and Chinese, written without spaces, one character a word.
 */
const wordsOf = (word: string): ReadonlySet<string> => new Set((word.toLowerCase().match(/\p{Script=Han}|[\p{L}\p{N}]+/gu) ?? [])
  .flatMap((t) => (/\p{Script=Han}/u.test(t) ? [...t] : [t])).filter((t) => !FILLER_WORDS.has(t)));
/**
 * wordsOf, kept for the lines in use: a comparison asks for every line beside every other one, so the
 * same few hundred lines were split again for each pair (2026-12-24 on the Mac: in 42 loop holds in
 * ten hours). Full, it starts over.
 */
const TOKENS_KEPT = 2_000;
const tokensKept = new Map<string, ReadonlySet<string>>();
let tokenSplits = 0;
function tokens(word: string): ReadonlySet<string> {
  let kept = tokensKept.get(word);
  if (kept) return kept;
  if (tokensKept.size >= TOKENS_KEPT) tokensKept.clear();
  tokenSplits++;
  tokensKept.set(word, kept = wordsOf(word));
  return kept;
}
/** Tests only: how many lines were split into words so far. */
export const tokenSplitsForTest = (): number => tokenSplits;
/** How much two lines share: twice the common words over all words (1 the same words, 0 none). */
function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const t of a) if (b.has(t)) common++;
  return (2 * common) / (a.size + b.size);
}
/**
 * A line shares at least this much of its content words with the line it rewords. Measured on the
 * 2026-11-11 saves: rewordings 0.69 to 1.00, different rules at most 0.09.
 */
export const REWORD_MIN_OVERLAP = 0.65;
/** Shorter lines are cheap to name as removed, and a word or two is no evidence of the same rule. */
const REWORD_MIN_WORDS = 3;
/**
 * How close two sub-headings are, or null when one is not the other renamed: the same level, and
 * one's words hold the other's ("## Standing rules (agents keep asking these)", "## Standing rules")
 * or they share as much as a reworded line does.
 */
function headingScore(a: string, b: string): number | null {
  const level = (w: string) => /^#+/.exec(w)?.[0].length;
  if (!opensSection(a) || !opensSection(b) || level(a) !== level(b)) return null;
  const ta = tokens(a.replace(/^#+/, ''));
  const tb = tokens(b.replace(/^#+/, ''));
  const [small, big] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  const holds = small.size > 0 && [...small].every((t) => big.has(t));
  const score = overlap(ta, tb);
  return holds || score >= REWORD_MIN_OVERLAP ? score : null;
}

type Pair = { from: number; to: number; score: number };
/** One-to-one pairs, the closest first, of the candidates `score` accepts (null: no pair). */
function pairUp<A, B = A>(from: A[], to: B[], score: (a: A, b: B) => number | null): Pair[] {
  const all: Pair[] = [];
  from.forEach((a, i) => to.forEach((b, j) => {
    const s = score(a, b);
    if (s !== null) all.push({ from: i, to: j, score: s });
  }));
  all.sort((x, y) => y.score - x.score);
  const usedFrom = new Set<number>();
  const usedTo = new Set<number>();
  const out: Pair[] = [];
  for (const p of all) {
    if (usedFrom.has(p.from) || usedTo.has(p.to)) continue;
    usedFrom.add(p.from);
    usedTo.add(p.to);
    out.push(p);
  }
  return out;
}

type Keyed = Line & { key: string };
const keyOf = (l: Line) => `${l.author ?? ''}\u0000${l.section ?? ''}\u0000${l.word}`;

/**
 * The older lines read under the sub-headings they were renamed to, so an unchanged line under a
 * renamed heading counts as unchanged. A heading reads as renamed when its words match
 * (headingScore) or when at least half the lines under it stand unchanged under the new one. The heading line itself stays a change (it is reworded).
 */
function underRenamedHeadings(had: Keyed[], now: Keyed[]): { had: Keyed[]; renamed: Map<string, string> } {
  const nowHeads = new Set(now.filter((l) => opensSection(l.word)).map((l) => `${l.author ?? ''}\u0000${l.word}`));
  const hadHeads = new Set(had.filter((l) => opensSection(l.word)).map((l) => `${l.author ?? ''}\u0000${l.word}`));
  const gone = had.filter((l) => opensSection(l.word) && !nowHeads.has(`${l.author ?? ''}\u0000${l.word}`));
  const fresh = now.filter((l) => opensSection(l.word) && !hadHeads.has(`${l.author ?? ''}\u0000${l.word}`));
  if (!gone.length || !fresh.length) return { had, renamed: new Map() };
  // Paired by the heading's words, or by the lines under it: most of them kept word for word under the
  // new one (2026-12-09: "## How to Respond to Evan" renamed "## Responding" shares no word, and its
  // nine unchanged lines went to every session as new, and again as removed).
  const under = (ls: Keyed[], h: Keyed) => ls.filter((l) => l.section === h.word && (l.author ?? '') === (h.author ?? '')).map((l) => l.word);
  const linesScore = (a: Keyed, b: Keyed): number | null => {
    const was = under(had, a);
    if (!was.length) return null;
    const left = new Map<string, number>();
    for (const w of under(now, b)) left.set(w, (left.get(w) ?? 0) + 1);
    let same = 0;
    for (const w of was) { const n = left.get(w) ?? 0; if (n > 0) { left.set(w, n - 1); same++; } }
    // At least two kept lines: one shared line (a "- None yet.") says nothing about which part it is.
    return same >= 2 && same * 2 >= was.length ? same / was.length : null;
  };
  const pairs = pairUp(gone, fresh, (a, b) => {
    if (a.author !== b.author || /^#+/.exec(a.word)?.[0] !== /^#+/.exec(b.word)?.[0]) return null;
    const byWords = headingScore(a.word, b.word);
    // Lines shared outrank a weak word match: one scale, the closer evidence wins.
    const byLines = byWords === null || byWords < 1 ? linesScore(a, b) : null;
    return byWords === null ? byLines : Math.max(byWords, byLines ?? 0);
  });
  if (!pairs.length) return { had, renamed: new Map() };
  const renamed = new Map(pairs.map((p) => [`${gone[p.from].author ?? ''}\u0000${gone[p.from].word}`, fresh[p.to].word]));
  return {
    renamed,
    had: had.map((l) => {
      const to = l.section ? renamed.get(`${l.author ?? ''}\u0000${l.section}`) : undefined;
      if (!to) return l;
      const line: Line = { word: l.word, ...(l.author ? { author: l.author } : {}), section: to };
      return { ...line, key: keyOf(line) };
    }),
  };
}

/**
 * Lines added and removed between two versions, counted per part (a repeated line counts each
 * time). A removed line whose rewording was added is not removed: the new line says `reworded`.
 * Only when the pair is clear: no line kept in the same part reads as close to the new one, else
 * the old line is named as removed, so a kept one is never taken for the one replaced.
 */
function wordChanges(had: string[], now: string[], inForce?: ReadonlySet<string>): { added: Line[]; removed: Line[] } {
  const take = (from: Keyed[], against: Keyed[]): { lines: Line[]; kept: Line[] } => {
    const left = new Map<string, number>();
    for (const w of against) left.set(w.key, (left.get(w.key) ?? 0) + 1);
    const lines: Line[] = [];
    const kept: Line[] = [];
    for (const { key, ...line } of from) {
      const n = left.get(key) ?? 0;
      if (n > 0) { left.set(key, n - 1); kept.push(line); } else lines.push(line);
    }
    return { lines, kept };
  };
  const b = keyed(now);
  const { had: a, renamed } = underRenamedHeadings(keyed(had), b);
  const { lines: added, kept } = take(b, a);
  const { lines: removed } = take(inForce?.size ? a.filter((l) => !inForce.has(l.word)) : a, b);
  const samePart = (x: Line, y: Line) => x.author === y.author && x.section === y.section;
  const pairs = pairUp(removed, added, (r, x) => {
    if (!samePart(r, x) || opensAuthor(r.word) || opensAuthor(x.word)) return null;
    // A sub-heading renamed (underRenamedHeadings matched it the same way).
    if (opensSection(r.word) || opensSection(x.word)) {
      return headingScore(r.word, x.word) ?? (renamed.get(`${r.author ?? ''}\u0000${r.word}`) === x.word ? 1 : null);
    }
    // A long line is told as an edit, its "never" shown where it changed: a flip in one clause is no other rule.
    const long = r.word.length >= LONG_LINE_CHARS && x.word.length >= LONG_LINE_CHARS;
    if (!long && polarity(r.word) !== polarity(x.word)) return null;
    const tr = tokens(r.word);
    const tx = tokens(x.word);
    if (tr.size < REWORD_MIN_WORDS || tx.size < REWORD_MIN_WORDS) return null;
    const score = overlap(tr, tx);
    // A line long enough to be told as an edit that keeps its opening words is that rule reworded,
    // however much of its middle changed (a sentence of 300 characters in a line of 540).
    const close = (k: string, kt: ReadonlySet<string>) => overlap(kt, tx) >= REWORD_MIN_OVERLAP
      || (k.length >= EDIT_MIN_CHARS && x.word.length >= EDIT_MIN_CHARS && sameStart(k, x.word));
    if (!close(r.word, tr)) return null;
    // A kept line of the same part about as close to the new one: which line it replaces is unclear.
    if (kept.some((k) => samePart(k, x) && close(k.word, tokens(k.word)))) return null;
    return score;
  });
  const paired = new Set(pairs.map((p) => p.from));
  // A reworded line keeps the wording it replaces, to be told as the clauses that changed (lineEditText);
  // a renamed heading keeps the one it replaces, so the session knows which part it renames.
  const was = new Map(pairs.map((p) => [p.to, removed[p.from].word]));
  return {
    added: added.map((l, i) => (was.has(i) ? { ...l, reworded: true as const, was: was.get(i)! } : l)),
    removed: removed.filter((_, i) => !paired.has(i)),
  };
}

/** A long line's rewording is paired by its words alone: a "never" flipped in one of its sentences is no other rule. */
export const LONG_LINE_CHARS = 400;

/**
 * Each due line with the older wording the session holds of it, when one reads as it reworded
 * (REWORD_MIN_OVERLAP): a line it was told in full (`heldTexts`, tried first, since that is what it
 * holds now), else a line of its prompt under the same heading that the current instructions no
 * longer have. Each older wording serves one line, and is never a line still in force (`current`):
 * an edit of it would read as that rule gone.
 */
function withOlderWording(due: Changed[], heldTexts: readonly string[], oldPlain: Changed[], current: Parsed): Changed[] {
  const was = new Map<number, string>();
  const used = new Set<string>();
  const long = due.map((c, i) => ({ c, i })).filter(({ c }) => c.line.length >= EDIT_MIN_CHARS);
  // Told wordings first, newest first: the first one that reads as this line is what the session holds.
  for (const { c, i } of long) {
    // The newest that reads as this rule, a rewrite that kept its opening words included: an older one closer in words is no base.
    const held = heldTexts.find((t) => !used.has(t) && t !== c.line && !current.all.has(t) && sameRule(t, c.line));
    if (held === undefined) continue;
    used.add(held);
    // The told wording is the base even when the change is too big to tell as an edit: then it goes whole.
    if (lineEdit(held, c.line)) was.set(i, held);
    else was.set(i, '');
  }
  // Its prompt's wording only for a line no told wording matches.
  const rest = long.filter(({ i }) => !was.has(i));
  const candidates = oldPlain.filter((c) => c.line.length >= EDIT_MIN_CHARS / 2);
  if (rest.length && candidates.length) {
    const pairs = pairUp(rest, candidates, ({ c }, o) => {
      if (o.heading !== c.heading) return null;
      const score = overlap(tokens(c.line), tokens(o.line));
      return (score >= REWORD_MIN_OVERLAP || sameStart(o.line, c.line)) && lineEdit(o.line, c.line) ? score : null;
    });
    for (const p of pairs) was.set(rest[p.from].i, candidates[p.to].line);
  }
  return was.size ? due.map((c, i) => (was.get(i) ? { ...c, was: was.get(i)! } : c)) : due;
}

/** Two long lines are one rule in two wordings: REWORD_MIN_OVERLAP of their content words, or the same start. */
export function sameRule(a: string, b: string): boolean {
  return sameStart(a, b) || overlap(tokens(a), tokens(b)) >= REWORD_MIN_OVERLAP;
}
/** The same first 60 characters: a rule rewritten keeps its opening words (its name, "Your Threads (..."). */
const sameStart = (a: string, b: string) => a.length >= 60 && b.length >= 60 && a.slice(0, 60) === b.slice(0, 60);

/** Every line hash a session's record may name: the current and prompt lines (blocks' as tagged too) and its held texts. */
function knownHashes(current: Parsed, prompt: Parsed, heldTexts: readonly string[]): Set<string> {
  const cached = knownCache.get(current)?.get(prompt);
  const base = cached ?? new Set([...current.all, ...prompt.all, LEGACY_TAGS_NOTE,
    ...[...current.blocks.values(), ...prompt.blocks.values()].flatMap((b) => b.tagged)].map(hash));
  if (!cached) knownCache.set(current, (knownCache.get(current) ?? new WeakMap()).set(prompt, base));
  return heldTexts.length ? new Set([...base, ...heldTexts.map(hash)]) : base;
}
const knownCache = new WeakMap<Parsed, WeakMap<Parsed, Set<string>>>();

/** The hashes of every line of a parse, once per parse (it lives as long as instruction-text-cache.ts keeps it). */
export function lineHashesOf(parsed: Parsed): ReadonlySet<string> {
  let out = lineHashMemo.get(parsed);
  if (!out) lineHashMemo.set(parsed, out = new Set([...parsed.all].map(hash)));
  return out;
}
const lineHashMemo = new WeakMap<Parsed, Set<string>>();

/**
 * Current lines its prompt has that the session was told otherwise: a rule changed after the spawn,
 * was told, then changed back. The prompt says it, but the session holds the told wording.
 */
function reverted(current: Parsed, prompt: Parsed, heldTexts: readonly string[]): Changed[] {
  const stale = heldTexts.filter((t) => !current.all.has(t));
  if (!stale.length) return [];
  return current.plain.filter((c) => prompt.all.has(c.line) && c.line.length >= LONG_LINE_CHARS / 2
    && stale.some((t) => sameRule(t, c.line)));
}

/**
 * The lines of `now` that reword a line of `had` (whole lines, sub-headings included, as a
 * versioned block holds them): every one reaches every live session again (memory_write's answer).
 */
export function rewordedLines(had: string[], now: string[]): string[] {
  return wordChanges(had, now).added.filter((l) => l.reworded && !opensSection(l.word)).map((l) => l.word);
}

/** A view that says the session was told its block is gone. */
export const isGoneMark = (v?: BlockView): v is BlockView => !!v && !v.words.length && !!v.gone;

/** A view told gone at `version` under any id, that no restatement answered yet. */
function goneByVersion(views: Record<string, BlockView>, version: string): BlockView | undefined {
  return Object.values(views).find((v) => isGoneMark(v) && v.version === version && !answeredGone(views, v));
}

/** `held` is the restatement that answered the told-gone mark `mark` (made after it). */
const answers = (held: BlockView, mark: BlockView) => !!held.words.length && held.version === mark.version && !!held.restoredAt
  && (!mark.at || Date.parse(held.restoredAt) > Date.parse(mark.at));

/**
 * Whether some other view restated a told-gone mark's block after it. A mark from before marks had
 * a time is answered by any other view of its version that holds the words: the restatement of
 * 2026-11-25 (before `restoredAt`) told the block under its kind and left the mark under "#0".
 */
export function answeredGone(views: Record<string, BlockView>, mark: BlockView): boolean {
  return Object.values(views).some((v) => v !== mark && (answers(v, mark) || (!mark.at && !!v.words.length && v.version === mark.version)));
}

/**
 * Two servers' views of one session's blocks (told-copies.ts), the newer's winning, except that a
 * told-gone mark stands against a view of the same version that did not answer it: the newer copy
 * may only carry what it held before the other server told the session the block was gone
 * (2026-11-25: the leader's copy, newer, still held "Language for other people" the host had told
 * gone, so the session was never told it still applied).
 */
export function mergeBlockViews(older: Record<string, BlockView>, newer: Record<string, BlockView>): Record<string, BlockView> {
  const out = { ...older, ...newer };
  for (const [id, o] of Object.entries(older)) {
    const n = newer[id];
    if (!n || o.version !== n.version) continue;
    if (isGoneMark(o) && !answers(n, o)) out[id] = o;
    else if (isGoneMark(n) && answers(o, n)) out[id] = o;
  }
  return out;
}

/** The block versions a session holds once `due` reached it. */
export function viewsAfter(views: Record<string, BlockView>, due: Due, at = new Date().toISOString()): Record<string, BlockView> {
  const out = { ...views };
  for (const c of due.blocks) {
    // A restatement answers every told-gone mark of its version made before it, under any id (answeredGone).
    out[c.block.id] = { version: c.block.version, words: c.block.words, form: c.block.form, ...(c.restored ? { restoredAt: at } : {}) };
  }
  for (const g of due.gone) out[g.id] = { version: g.from, words: [], gone: true, at };
  return out;
}

const short = (line: string) => (line.length > REMOVED_MAX_CHARS ? `${line.slice(0, REMOVED_MAX_CHARS - 3)}...` : line);
/**
 * A removed line as a list item (one that is a list item already stays one), with the parts it
 * was in. Shortened, unless its shortened form starts a line that is still there unchanged: the
 * cut would name that one too. A new line it starts is its rewording, and says so.
 */
const item = (kept: string[], added: string[] = []) => ({ word, author, section }: Line) => {
  const cut = short(word);
  const prefix = cut.slice(0, -3);
  const reworded = cut !== word && added.some((k) => k.startsWith(prefix));
  // A kept line with the same start: only the whole line says which one is gone.
  const shown = cut !== word && kept.some((k) => k.startsWith(prefix)) ? word : cut;
  const text = `${shown.startsWith('- ') ? shown : `- ${shown}`}${reworded ? ' (its new wording is above)' : ''}`;
  const where = [author, section].filter(Boolean).map((p) => `"${short(p!)}"`).join(' / ');
  return where ? `${text} (under ${where})` : text;
};

/**
 * The head of a block told as changes: it describes the block as before, and
 * says the lines below are only what changed. "They replace every earlier
 * version" is about a whole version; told as changes, the version is the lines
 * the session holds plus these.
 */
function deltaHead(c: BlockChange): string {
  const head = labelOnly(c) ?? c.block.head.replace(HEAD_RE, '').replace(LEGACY_HEAD_RE, '').trim()
    .replace(/They replace every earlier version and/, 'They replace')
    .replace(/\s*They replace every earlier version\.?/, '');
  const cut = c.block.words.find((w) => TRUNCATED_RE.test(w));
  // A reworded line told whole needs saying which line it replaces; one told as an edit names it.
  const reworded = c.added.some((l) => l.reworded && !opensSection(l.word) && !(l.was && lineEditText(l.was, l.word)));
  return `${head} Only what changed since the version you hold (${c.from}) is below, up to the next blank line, as version ${c.block.version}; `
    + `the rest stays in force${c.removed.length ? ' unless listed as removed' : ''}.`
    + (reworded ? ' A reworded line takes the place of your line in the same part that says the same thing in older words.' : '')
    + (cut ? ` Not every line of it fits here: ${cut.slice(1, -1).replace(/\.$/, '')}.` : '');
}

/**
 * Blocks whose head after its version only describes the block: told as changes, the session holds that
 * description already (the same form), so the head is named by its words up to the version
 * (2026-12-11: the user's profile repeated its 200-character description in every notice). A lead's
 * instructions keep their whole head: it says whose words win.
 */
const LABEL_ONLY_KINDS = new Set(['user-profile', 'task-threads', 'reply-language', 'outward-language', 'pure-leader']);
function labelOnly(c: BlockChange): string | null {
  if (!c.sameForm || !LABEL_ONLY_KINDS.has(c.block.id.split('#')[0])) return null;
  const at = c.block.head.indexOf(`(${c.block.version}`);
  const end = at < 0 ? -1 : c.block.head.indexOf(')', at);
  return end < 0 ? null : `${c.block.head.slice(0, end + 1)}:`;
}

/** Lines of a block, each under the parts it belongs to, so its scope and, for a lead, whose words it is stay. */
function withParts(added: Line[]): string {
  const lines: string[] = [];
  let author: string | undefined;
  let section: string | undefined;
  for (const l of added) {
    if (l.author && l.author !== author) { lines.push(l.author); section = undefined; }
    if (l.section && l.section !== section) lines.push(l.section);
    author = opensAuthor(l.word) ? l.word : l.author;
    section = opensAuthor(l.word) ? undefined : opensSection(l.word) ? l.word : l.section;
    lines.push(opensSection(l.word) && l.was ? `${l.word} (renamed from "${short(l.was)}")` : (l.was && lineEditText(l.was, l.word)) || l.word);
  }
  return lines.join('\n');
}

/** The line in front of a block told whole after the session was told it is gone. */
export function restoredLine(c: Pick<BlockChange, 'restored' | 'block'>): string {
  return c.restored?.same
    ? `An earlier notice said this part of your instructions (${c.block.version}) was gone. It was not: it still applies, every line of it, as below.`
    : 'An earlier notice said this part of your instructions was gone. It applies again, in this version:';
}

/** The labels a block told as changes puts above its lists (instruction-hook-parts.ts repeats them across a cut). */
export const CHANGE_LABELS = ['New:', 'Reworded:', 'Removed, no longer in force:'] as const;

/**
 * One block as told: whole (its head and every line), or its head as changes, the new and reworded
 * lines and the removed ones. No blank line inside: one ends the block.
 */
function blockText(c: BlockChange): string {
  if (c.whole) return `${c.restored ? `${restoredLine(c)}\n` : ''}${c.block.head}\n${c.block.words.join('\n')}`;
  const [NEW, REWORDED, REMOVED] = CHANGE_LABELS;
  const out = [deltaHead(c)];
  const fresh = c.added.filter((l) => !l.reworded);
  const reworded = c.added.filter((l) => l.reworded);
  if (fresh.length) out.push(`${NEW}\n${withParts(fresh)}`);
  if (reworded.length) out.push(`${REWORDED}\n${withParts(reworded)}`);
  if (c.removed.length) {
    const added = new Set(c.added.map((l) => l.word));
    out.push(`${REMOVED}\n${c.removed.map(item(c.block.words.filter((w) => !added.has(w)), [...added])).join('\n')}`);
  }
  return out.join('\n');
}

/**
 * The notice body below its opening sentence: lines in prompt order, each under its heading. Items
 * (a heading, a run of list rules, a paragraph rule, a block, a gone part) are kept apart by one
 * blank line and hold none inside, so a block reads to its end and a cut (instruction-hook-parts.ts)
 * knows where an item starts.
 */
export function renderDue(due: Due): string {
  const items: string[] = [];
  let heading: string | undefined;
  let list = false;
  const under = (h: string | undefined) => {
    if (h && h !== heading) { items.push(h); list = false; }
    heading = h;
  };
  for (const c of due.plain) {
    under(c.heading);
    const delta = c.was && lineEditText(c.was, c.line);
    if (delta) { items.push(delta); list = false; continue; }
    const isItem = c.line.startsWith('- ');
    if (isItem && list) items[items.length - 1] += `\n${c.line}`;
    else items.push(c.line);
    list = isItem;
  }
  for (const c of due.blocks) {
    under(c.block.heading);
    items.push(blockText(c));
    list = false;
  }
  for (const g of due.gone) {
    under(g.heading);
    items.push(`A part of your instructions (${g.from}) is gone; none of its lines apply any more:\n`
      + g.removed.map(item([])).join('\n'));
    list = false;
  }
  return items.join('\n\n').trim();
}
