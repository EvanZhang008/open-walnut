/**
 * What Walnut restates to a session right after a compaction, laid out over its hooks. Pure.
 *
 * 2026-12-23: the main compaction hook was one text cut at what a hook may add (open-items.ts
 * HOOK_CONTEXT_MAX), and the ORG rules stood at its end: a session got "CEO, rules:" and then
 * "(Cut here ...)", none of the rules, while the hints behind the cut were already recorded as told, so
 * the messages of the next hour brought none. So:
 *   - the restatement is a list of sections, the rules ahead of the background;
 *   - a session with hooks for it (MORE_HOOK_PARTS, compact-open-items-hook.ts) gets the sections over
 *     several hooks, each section whole in one of them unless it alone is longer than a hook;
 *   - what still has no room is named, with the call that reads it all;
 *   - only what the hooks really gave, whole, is told (open-items.ts `delivered`): the rest is due again
 *     with the next message.
 */

/**
 * How many hooks beside the main one carry what it has no room for: about 43 KB with it, room for the
 * ORG rules of three layers at their limits (org/org-rules.ts) beside the role's and the team's. One
 * with nothing to carry prints nothing.
 */
export const MORE_HOOK_PARTS = 4;
/** Background may fill this many hooks and no more: the others are only for rules, so a long team list costs no context there. */
export const BACKGROUND_PARTS = 3;
/** The most a hook may name (the op's and the route's bound). */
export const MORE_HOOK_PARTS_MAX = 8;

export interface RestatedSection {
  /** What it holds, in a few words: named when it has no room, or stands in another hook. */
  name: string;
  text: string;
  /** A rule to follow: given before anything else takes the room. */
  rule?: boolean;
  /** What the session can look up again: it never takes a hook past BACKGROUND_PARTS. */
  background?: true;
}

export interface LaidOut {
  /** One text per hook, the main one's first. Always one or more. */
  parts: string[];
  /** The sections, or the rest of one, no hook had room for. */
  left: string[];
  /** The texts the hooks give to their last word, in one of them or over several. */
  whole: ReadonlySet<string>;
}

/** Room for the two lines Walnut adds: which part this is and what the others hold (OTHERS_MAX), and every section left out by name (LEFT_MAX). */
const FRAME_ROOM = 1_900;
const OTHERS_MAX = 300;
const LEFT_MAX = 1_000;
const NAME_MAX = 60;
/** Less room than this is not worth the start of a section. */
const START_MIN = 600;

const frameLen = (blocks: readonly string[]): number => blocks.reduce((n, b) => n + b.length + 2, 0);

/** `text` up to `room`, ended at a line. */
function startOf(text: string, room: number): string {
  const end = text.lastIndexOf('\n', room);
  return text.slice(0, end > room / 2 ? end : room);
}

/**
 * The sections over at most `maxParts` texts of `max` characters, the rules first, each kind in
 * its order. A section goes whole into the first part with room for it, so a long one never pushes a short one out.
 */
export function layOutRestatement(sections: readonly RestatedSection[], opts: { max: number; maxParts: number; readAll: string }): LaidOut {
  // A name can be anything a person set in Settings: a long one must not push a part past `max`.
  const given = sections.filter((s) => s.text).map((s) => (s.name.length > NAME_MAX ? { ...s, name: `${s.name.slice(0, NAME_MAX)}\u2026` } : s));
  const joined = given.map((s) => s.text).join('\n\n');
  if (joined.length <= opts.max) return { parts: [joined], left: [], whole: new Set(given.map((s) => s.text)) };
  const room = opts.max - FRAME_ROOM;
  const bins: Array<{ blocks: string[]; names: string[] }> = [{ blocks: [], names: [] }];
  const free = (i: number): number => room - frameLen(bins[i].blocks);
  const put = (i: number, name: string, text: string): void => { bins[i].blocks.push(text); bins[i].names.push(name); };
  const left: string[] = [];
  const cut = new Set<string>();
  const partsFor = (s: RestatedSection): number => (s.background ? Math.min(opts.maxParts, BACKGROUND_PARTS) : opts.maxParts);
  /** One longer than a hook, or with no hook left for it whole: in pieces, over the room there is. */
  const spread = (s: RestatedSection): void => {
    let rest = s.text;
    for (let i = 0; rest && i < partsFor(s); i++) {
      if (i === bins.length) bins.push({ blocks: [], names: [] });
      const lead = rest === s.text ? '' : `(${s.name}, continued)\n`;
      const space = free(i) - lead.length - 2;
      if (rest.length > space && space < START_MIN) continue;
      const piece = rest.length <= space ? rest : startOf(rest, space);
      put(i, rest === s.text ? s.name : `${s.name} (continued)`, lead + piece);
      rest = rest.slice(piece.length).replace(/^\n+/, '');
    }
    if (rest) cut.add(s.text);
    if (rest) left.push(rest === s.text ? `${s.name} (${rest.length} characters)` : `the rest of ${s.name} (${rest.length} characters)`);
  };
  // The rules take their room first, all of them, then what is not background, then the background: a long list of teams never stands where a rule had none.
  for (const list of [given.filter((s) => s.rule), given.filter((s) => !s.rule && !s.background), given.filter((s) => !s.rule && s.background)]) {
    const later: RestatedSection[] = [];
    for (const s of list) {
      const at = bins.findIndex((_, i) => i < partsFor(s) && s.text.length + 2 <= free(i));
      if (at >= 0) put(at, s.name, s.text);
      else if (s.text.length + 2 <= room && bins.length < partsFor(s)) { bins.push({ blocks: [], names: [] }); put(bins.length - 1, s.name, s.text); }
      else later.push(s);
    }
    // In their order: a rule that comes first is never without a word while a later one stands there.
    for (const s of later) spread(s);
  }
  const n = bins.length;
  const short = (names: readonly string[], max: number): string => {
    let out = '';
    for (const [i, name] of names.entries()) {
      if (out && out.length + name.length + 2 > max) return `${out}; and ${names.length - i} more`;
      out = out ? `${out}; ${name}` : name;
    }
    return out;
  };
  const missing = left.length ? `(Not here, no room in these hooks: ${short(left, LEFT_MAX)}. Read it before you act on it: ${opts.readAll} (an answer too long to show is saved to a file it names: read that file whole))` : '';
  const parts = bins.map((b, i) => [
    n === 1 ? '' : i === 0
      ? `Walnut restates this in ${n} parts, given beside each other. The other ${n === 2 ? 'part holds' : 'parts hold'}: ${short([...new Set(bins.slice(1).flatMap((x) => x.names))], OTHERS_MAX)}. One you do not see: ${opts.readAll}`
      : `Walnut's restatement after the compaction, part ${i + 1} of ${n}. One you do not see: ${opts.readAll}`,
    ...b.blocks,
    i === 0 ? missing : '',
  ].filter(Boolean).join('\n\n'));
  return { parts, left, whole: new Set(given.map((s) => s.text).filter((t) => !cut.has(t))) };
}
