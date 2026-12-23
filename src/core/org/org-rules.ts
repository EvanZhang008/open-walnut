/**
 * ORG rules and ORG memory (2026-12-11, the user: "a ORG Rule and ORG Memory feature which basically
 * allow each org, or can be global, ... global CEO level or each VP or each director level's max 20
 * rule each just 1-3 sentence", after an investigation gave him two wrong causes read from source code
 * before a third read the actual run's records).
 *
 * Each org node keeps one short list of rules (what every session under it must do) and one of memory
 * (what the org learned, each with where it is shown): the CEO's reach every session, a VP's the
 * sessions of the projects it leads, a Director's the tasks below it. At most ORG_RULES_MAX of each, each
 * one to ORG_RULE_SENTENCES_MAX sentences and ORG_RULE_CHARS_MAX characters, held by the server at
 * every write (org-rules-store.ts); never rewritten, merged or compacted by Walnut. Team guidance
 * (reflection/records.ts) is the other list a session reads: lessons the reflection writes itself.
 *
 * The file is Markdown the user may read and edit as a note (`org-rules.md` in the node's artifacts
 * folder). Who wrote an item and when rides in an HTML comment after it, never shown to a session.
 *
 * Pure: shared with the web through `@open-walnut/org-tree`.
 */

export const ORG_RULES_MAX = 20;
export const ORG_RULE_SENTENCES_MAX = 3;
export const ORG_RULE_CHARS_MAX = 400;
export const ORG_RULE_SOURCE_MAX = 300;
/** Past this many characters the ORG rules hint only names a list of memories; rules are always whole (org-rules-hint.ts). The Org page names it too. */
export const ORG_RULES_HINT_ROOM = 9000;

export type OrgRuleKind = 'rule' | 'memory';
export const ORG_RULE_KINDS: readonly OrgRuleKind[] = ['rule', 'memory'];

/** The layer a node is: the CEO's reaches every session, a VP's its projects', a Director's its team's. */
export type OrgRuleLevel = 'ceo' | 'vp' | 'director';

export interface OrgRuleItem {
  text: string;
  /** Where it is shown: a path or a URL (memory mostly). */
  source?: string;
  /** When it was written (ISO time; a hand-written file may give a date alone). */
  at?: string;
  /** Who wrote it, as the user reads it: "you", "the Growth VP", `the task "..."`. */
  by?: string;
}

export interface OrgRulesDoc {
  rules: OrgRuleItem[];
  memory: OrgRuleItem[];
}

const HEADS: Record<OrgRuleKind, string> = { rule: 'Rules', memory: 'Memory' };
export const orgRuleList = (doc: OrgRulesDoc, kind: OrgRuleKind): OrgRuleItem[] => (kind === 'rule' ? doc.rules : doc.memory);

// "- text", "1. text" at the line's start; an optional "  <!-- {json} -->" after it.
const ITEM_RE = /^(?:[-*]|\d+[.)])\s+(.+?)\s*(?:<!--\s*(\{.*\})\s*-->)?\s*$/;
// An indented line under an item (a wrapped line, a sub-bullet) is more of that item's words.
const MORE_RE = /^\s+(?:[-*]\s+|\d+[.)]\s+)?(.+?)\s*$/;
const SOURCE_RE = /\s*\(source: ([^()]+)\)$/;

/** The two lists of an org-rules.md. Walnut writes the whole file: anything outside its two lists is not kept by a write. */
export function parseOrgRules(text: string): OrgRulesDoc {
  const doc: OrgRulesDoc = { rules: [], memory: [] };
  let at: OrgRuleKind | null = null;
  // How far the section's items are indented (its first bullet's): a bullet as far in is an item, one
  // further in (a sub-bullet) or a plain indented line (a wrapped one) is more of the item above.
  let itemIndent: number | null = null;
  for (const raw of text.split('\n')) {
    const head = /^#{2,3}\s+(.+?)\s*$/.exec(raw);
    if (head) {
      const name = head[1]!.toLowerCase();
      at = name.startsWith('rule') ? 'rule' : name.startsWith('memor') ? 'memory' : null;
      itemIndent = null;
      continue;
    }
    if (!at || !raw.trim()) continue;
    const list = orgRuleList(doc, at);
    const last = list[list.length - 1];
    const indent = raw.length - raw.trimStart().length;
    const bullet = ITEM_RE.exec(raw.trimStart());
    const m = bullet && (itemIndent === null || indent <= itemIndent) ? bullet : null;
    if (!m) {
      const more = MORE_RE.exec(raw);
      if (more && last && !last.source && !last.at && !last.by) last.text = tidyRuleText(`${last.text} ${more[1]!}`);
      continue;
    }
    if (itemIndent === null) itemIndent = indent;
    const words = tidyRuleText(m[1]!);
    const src = SOURCE_RE.exec(words);
    const item: OrgRuleItem = src ? { text: tidyRuleText(words.slice(0, src.index)), source: tidyRuleText(src[1]!) } : { text: words };
    if (m[2]) {
      try {
        const meta = JSON.parse(m[2]) as Record<string, unknown>;
        if (typeof meta.at === 'string') item.at = meta.at;
        if (typeof meta.by === 'string') item.by = meta.by;
      } catch { /* a hand-edited comment: the item stands without it */ }
    }
    if (item.text) list.push(item);
  }
  return doc;
}

const itemRow = (i: OrgRuleItem): string => {
  const meta = i.at || i.by ? `  <!-- ${JSON.stringify({ ...(i.at ? { at: i.at } : {}), ...(i.by ? { by: i.by } : {}) })} -->` : '';
  return `- ${i.text}${i.source ? ` (source: ${i.source})` : ''}${meta}`;
};

export function renderOrgRules(nodeName: string, doc: OrgRulesDoc): string {
  const out = [
    `# ORG rules and memory: ${nodeName}`,
    '',
    `Every session under ${nodeName} reads these at its start and after a compaction. At most ${ORG_RULES_MAX} of each, each 1 to ${ORG_RULE_SENTENCES_MAX} sentences.`,
  ];
  for (const kind of ORG_RULE_KINDS) out.push('', `## ${HEADS[kind]}`, ...orgRuleList(doc, kind).map(itemRow));
  return `${out.join('\n')}\n`;
}

// A period that ends no sentence: "e.g.", "i.e.", "vs.", initials ("U.S.", "a.m."); a number ("1.5") or a
// path ("x.md") has no space after its dot. A single letter ("plan B.") and "etc." do end one.
const NOT_AN_END = /(?:\b(?:e\.g|i\.e|vs|cf|approx|incl|mr|ms|mrs|dr)\.|(?:^|[\s(])(?:[A-Za-z]\.){2,})["'”’)\]]*$/i;

/** How many sentences a text holds: an end mark (. ! ? and their CJK forms), closing quotes or brackets after
 *  it, closes one; a tail without one counts too. */
export function sentenceCount(text: string): number {
  const pieces = text.trim().split(/(?<=[.!?]["'”’)\]]*)\s+|(?<=[。！？．])/);
  let n = 0;
  let open = false;
  for (const p of pieces) {
    const piece = p.trim();
    if (!piece) continue;
    if (!open) n++;
    // An abbreviation's period carries the sentence on into the next piece.
    open = NOT_AN_END.test(piece);
  }
  return n;
}

/** One line, single spaces: an item is one row of the file. */
export const tidyRuleText = (text: string): string => text.replace(/\s+/g, ' ').trim();

const keyOf = (text: string): string => tidyRuleText(text).toLowerCase().replace(/[.!?。！？]+$/, '');

export type OrgRuleProblemCode = 'empty' | 'too_long' | 'too_many_sentences' | 'source_too_long' | 'bad_source' | 'bad_text' | 'duplicate' | 'full';
export interface OrgRuleProblem { code: OrgRuleProblemCode; message: string }

const noun = (kind: OrgRuleKind): string => (kind === 'rule' ? 'rule' : 'memory');

/** Why `text` cannot be item `index` (or a new one when index is undefined) of `kind` in `doc`; null when it can. */
export function orgRuleProblem(doc: OrgRulesDoc, kind: OrgRuleKind, text: string, source: string | undefined, index?: number): OrgRuleProblem | null {
  const t = tidyRuleText(text);
  if (!t) return { code: 'empty', message: `A ${noun(kind)} needs its words.` };
  if (t.length > ORG_RULE_CHARS_MAX) return { code: 'too_long', message: `A ${noun(kind)} is at most ${ORG_RULE_CHARS_MAX} characters; this one is ${t.length}. Say it shorter.` };
  const n = sentenceCount(t);
  if (n > ORG_RULE_SENTENCES_MAX) return { code: 'too_many_sentences', message: `A ${noun(kind)} is 1 to ${ORG_RULE_SENTENCES_MAX} sentences; this one is ${n}. Say it in ${ORG_RULE_SENTENCES_MAX} or fewer.` };
  // A rule says what to do; a memory keeps its proof. A rule's source would only make every session read more.
  if (kind === 'rule' && source !== undefined && tidyRuleText(source)) return { code: 'bad_source', message: 'A rule has no source: give the proof with a memory instead.' };
  if (source !== undefined) {
    const s = tidyRuleText(source);
    if (s.length > ORG_RULE_SOURCE_MAX) return { code: 'source_too_long', message: `A source is at most ${ORG_RULE_SOURCE_MAX} characters: a path or a URL.` };
    // The file keeps it as "(source: ...)": a bracket would end it early.
    if (/[()]/.test(s)) return { code: 'bad_source', message: 'A source is a path or a URL without brackets.' };
  }
  // The file keeps who wrote an item in a trailing "<!-- {...} -->": a comment mark in the words or the
  // source would be read back as that, and cut them.
  if (/<!--|-->/.test(t) || (source !== undefined && /<!--|-->/.test(source))) return { code: 'bad_text', message: 'Leave out "<!--" and "-->": the file keeps its own notes in them.' };
  // The file keeps a source as a trailing "(source: ...)": in the words it would be read back as one.
  if (/\(source:/i.test(t)) return { code: 'bad_source', message: 'Give the source in its own field (source), not in the words.' };
  const list = orgRuleList(doc, kind);
  const key = keyOf(t);
  const same = list.findIndex((i, j) => j !== index && keyOf(i.text) === key);
  if (same >= 0) return { code: 'duplicate', message: `${HEADS[kind]} ${same + 1} already says this.` };
  if (index === undefined && list.length >= ORG_RULES_MAX) {
    return { code: 'full', message: `This node already holds ${ORG_RULES_MAX} ${kind === 'rule' ? 'rules' : 'memories'}, the most it may. Fold this into one of them (edit) or delete one first.` };
  }
  return null;
}

/**
 * The items a session reads: the first ORG_RULES_MAX of a list, each within its lengths (a hand-edited file
 * may hold more, or longer ones: those count in `over`, and a long one is cut).
 */
export function readableItems(list: readonly OrgRuleItem[]): { items: OrgRuleItem[]; over: number } {
  const kept = list.slice(0, ORG_RULES_MAX);
  let over = list.length - kept.length;
  const items = kept.map((i) => {
    const longText = i.text.length > ORG_RULE_CHARS_MAX;
    const longSource = (i.source?.length ?? 0) > ORG_RULE_SOURCE_MAX;
    if (!longText && !longSource) return i;
    over++;
    return { ...i, ...(longText ? { text: `${i.text.slice(0, ORG_RULE_CHARS_MAX)}...` } : {}), ...(longSource ? { source: i.source!.slice(0, ORG_RULE_SOURCE_MAX) } : {}) };
  });
  return { items, over };
}

export const orgRulesEmpty = (doc: OrgRulesDoc): boolean => !doc.rules.length && !doc.memory.length;
