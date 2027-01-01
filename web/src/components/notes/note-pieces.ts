/**
 * A note's Markdown read, and its document written, piece by piece, with every piece that was read or
 * written before taken as it was. A save reads the note four times to check what it is about to write
 * (editor-keep-source.ts), and between two saves all but the edited piece is the same text.
 *
 * The result is that of reading or writing the whole at once, because a piece ends only where the
 * reading starts afresh:
 *   - the next line starts with a letter or `#` and stands below a blank line. No list, quote, table or
 *     paragraph goes on there, so markdown-it starts a new block at the top level, whatever was above;
 *   - but code whose fence is open and an HTML block that waits for its end go on: no cut there (`ends`);
 *   - nor where a tag is open: what follows would be inside it. The DOM parser itself is asked (`closes`);
 *   - link definitions hold for the whole note, so the pieces with a `[` are read with all of them.
 * A text with no such place is read as a whole, once.
 *
 * Writing starts afresh at a block with text of its own when the serializer has nothing left to do above it:
 * a list looks at the block above it, and where marked texts touch, the serializer moves the marks of all but
 * the last off the spaces and signs at their edges only while it writes the blocks below (`settled`).
 * tests/web/notes-roundtrip/note-pieces.test.ts holds both against the whole.
 */
import { createDocument, type Editor } from '@tiptap/core';
import { Fragment, type Node as Doc } from '@tiptap/pm/model';
import type { Token } from './source-blocks';

type References = Record<string, { href: string; title: string }>;
interface Piece {
  text: string;
  lines: number;
  tokens: Token[];
  /** The link definitions in it. */
  defines: References;
  /** The lines a block starts on with no tag open above it. */
  breaks: Set<number>;
  /** By its blocks and tags, nothing in it goes on in the text below. */
  ends: boolean;
  /** It has HTML, which only the DOM parser can tell the end of. */
  tags: boolean;
  /** What `closes` found. */
  closed?: boolean;
  /** Its blocks, once they were asked for. */
  blocks?: readonly Doc[];
}
/** Blocks written in one go; `settled`: nothing of them waits for the blocks below. */
interface Run { nodes: Doc[]; text: string; settled: boolean }
/** What of the serializer's state is read here. A mark that was closed waits in `inlines` for its edges to be trimmed. */
interface Writing { out: string; inlines: Array<{ start?: number; end?: number }> }
type Write = (state: Writing, ...rest: unknown[]) => void;
interface Read { pieces: Piece[]; doc?: Doc; tokens?: Token[] }

/** About one line in this many that a piece could start with does start one: some 1,000 characters a piece. */
const APART = 8;
/** A line a piece may start with: below a blank line, with a letter or `#` first. */
const START = /(?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|\n|\r)(?=([\p{L}#][^\r\n]{0,63}))/gu;
/** Texts of more than one piece kept as they were read: a save reads four. */
const READS = 6;
const CHECKBOX = /^<input class="task-list-item-checkbox"/;
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-z][^\s>/]*)(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const VOID = /^(?:area|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
/** The first letters of a text, which tell it from another. */
const headOf = (text: string): string => text.slice(0, 64);

/** Told by its own words, so an edit elsewhere never moves where a piece starts. */
function starts(line: string): boolean {
  let hash = 0x811c9dc5;
  for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 0x01000193);
  return ((hash ^ (hash >>> 15)) >>> 0) % APART === 0;
}

const linesIn = (text: string): number => text.split(/\r\n|\n|\r/).length - 1;

class Pieces {
  private readonly known = new Map<string, Piece>();
  private size = 0;
  private readonly reads = new Map<string, Read>();
  /** What was written of the blocks from this one to the next that starts a piece: at the top of a note, and below another block. */
  private readonly written = { top: new WeakMap<Doc, Run>(), below: new WeakMap<Doc, Run>() };
  /** The definitions the text being read has elsewhere. */
  private refs: References | null = null;
  /** The heads of texts that had no place to cut: they are not tried in parts again. */
  private readonly endless = new Set<string>();
  /** The editor's parser, given the HTML of tokens that are read already. */
  private readonly parser: { parse(text: string): string };
  private html = '';
  /** The editor's serializer, which tells its state. */
  private readonly serializer: { serialize(content: Fragment): string };
  private state: Writing | null = null;

  constructor(private readonly ed: Editor) {
    ed.storage.markdown.parser.parse(''); // it adds the editor's own rules to markdown-it
    this.md.core.ruler.before('block', 'note_references', (state: { env: { references?: References } }) => {
      if (this.refs) state.env.references = { ...this.refs };
    });
    const { parser, serializer } = ed.storage.markdown;
    this.parser = Object.create(parser, { md: { value: Object.create(parser.md, { render: { value: () => this.html } }) } }) as typeof parser;
    const { nodes, marks } = serializer as unknown as { nodes: Record<string, Write>; marks: object };
    const told = Object.fromEntries(Object.entries(nodes).map(([name, write]): [string, Write] => [name, (state, ...rest) => { this.state = state; write(state, ...rest); }]));
    this.serializer = Object.create(serializer, { nodes: { value: told }, marks: { value: marks } }) as typeof serializer;
  }

  private get md() { return this.ed.storage.markdown.parser.md; }

  doc(text: string): Doc {
    const read = this.read(text);
    if (!read.doc) {
      read.doc = this.ed.schema.topNodeType.create(null, read.pieces.flatMap((p) => this.blocksOf(p)));
    }
    return read.doc;
  }

  tokens(text: string): Token[] {
    const read = this.read(text);
    if (!read.tokens) {
      let above = 0;
      read.tokens = read.pieces.flatMap((p) => {
        const at = above;
        above += p.lines;
        return at ? p.tokens.map((t): Token => (t.map ? Object.assign(Object.create(Object.getPrototypeOf(t) as object), t, { map: [t.map[0] + at, t.map[1] + at] }) as Token : t)) : p.tokens;
      });
    }
    return read.tokens;
  }

  /** Reads `text` and writes it and `doc` a few blocks at a time, so that a save soon after has little left to do. */
  *ahead(text: string, doc: Doc): Generator<void, void> {
    yield* this.cutting(text);
    for (const p of this.read(text).pieces) { this.blocksOf(p); yield; }
    for (const { type, content: { content } } of [this.doc(text), doc]) {
      for (let to = 20; to < content.length + 20; to += 20) { this.spell(type.create(null, content.slice(0, to))); yield; }
    }
  }

  private read(text: string): Read {
    let read = this.reads.get(text);
    if (read) this.reads.delete(text);
    else {
      let pieces = this.cut(text), refs: References | null = null;
      // The first definition of a name counts.
      for (const p of pieces) for (const name in p.defines) (refs ??= {})[name] ??= p.defines[name]!;
      if (refs && pieces.length > 1) {
        const own = JSON.stringify(refs);
        pieces = this.with(refs, () => pieces.map((p) => (p.text.includes('[') ? this.piece(p.text, own) : p)));
        // A definition can take a tag for a part of a link: then the pieces are not what they were cut as.
        if (pieces.slice(0, -1).some((p) => !this.closes(p))) pieces = [this.piece(text, '')];
      }
      read = { pieces };
    }
    if (read.pieces.length > 1) {
      this.reads.set(text, read);
      if (this.reads.size > READS) this.reads.delete(this.reads.keys().next().value!);
    }
    return read;
  }

  private cut(text: string): Piece[] {
    const work = this.cutting(text);
    for (;;) { const step = work.next(); if (step.done) return step.value; }
  }

  private *cutting(text: string): Generator<void, Piece[]> {
    const places = [...text.matchAll(START)].filter((m) => starts(m[1]!)).map((m) => m.index + m[0].length);
    const pieces: Piece[] = [];
    for (let from = 0, to: number; from < text.length || !pieces.length; from = to) {
      to = this.endOf(text, from, places.filter((p) => p > from)) ?? text.length;
      pieces.push(this.piece(text.slice(from, to), ''));
      yield;
    }
    // The least used go first.
    for (const [key, p] of this.known) {
      if (this.size <= 200_000 + 8 * text.length) break;
      this.known.delete(key);
      this.size -= p.text.length;
    }
    return pieces;
  }

  /** Which of `places` the piece from `from` ends at; undefined: it goes on to the end of the text. */
  private endOf(text: string, from: number, places: number[]): number | undefined {
    if (!places.length) return undefined;
    const head = headOf(text.slice(from)), long = text.length - from;
    const ends = (to: number): boolean => this.closes(this.piece(text.slice(from, to), ''));
    if (!this.endless.has(head)) {
      // What goes on is tried again at twice its length, while the tries together stay shorter than the text.
      for (let i = 0, least = 0; i < places.length && (!i || (places[i]! - from) * 3 < long); i++) {
        if (places[i]! - from < least) continue;
        if (ends(places[i]!)) return places[i];
        least = (places[i]! - from) * 2;
      }
    }
    const { breaks } = this.piece(text.slice(from), '');
    let line = 0, at = from;
    for (const to of places) {
      line += linesIn(text.slice(at, to));
      at = to;
      if (!breaks.has(line)) continue;
      if (!ends(to)) break;
      this.endless.delete(head);
      return to;
    }
    if (this.endless.size > 100) this.endless.clear();
    this.endless.add(head);
    return undefined;
  }

  private piece(text: string, refs: string): Piece {
    const key = `${refs}\n${text}`;
    let piece = this.known.get(key);
    if (piece) this.known.delete(key);
    else {
      const env: { references?: References } = {};
      const tokens = this.md.parse(text, env) as Token[];
      piece = { text, tokens, defines: refs ? {} : env.references ?? {}, ...this.openIn(tokens, linesIn(text)) };
      this.size += text.length;
    }
    this.known.set(key, piece);
    return piece;
  }

  private openIn(tokens: Token[], lines: number): Pick<Piece, 'lines' | 'breaks' | 'ends' | 'tags'> {
    const breaks = new Set<number>(), open: string[] = [];
    let last: Token | null = null, shows = false, tags = false;
    for (const t of tokens) {
      if (t.level === 0 && t.map) {
        // With no block of its own above (a comment alone) a piece would load as an empty paragraph.
        if (shows && !open.length) breaks.add(t.map[0]);
        last = t;
        shows ||= t.type !== 'html_block';
      }
      for (const html of t.type === 'html_block' ? [t] : t.children?.filter((c) => c.type === 'html_inline' && !CHECKBOX.test(c.content)) ?? []) {
        tags = true;
        for (const [, end, name] of html.content.matchAll(TAG)) {
          if (!name || VOID.test(name)) continue;
          if (!end) { open.push(name.toLowerCase()); continue; }
          const at = open.lastIndexOf(name.toLowerCase());
          if (at >= 0) open.length = at;
        }
      }
    }
    // One that ended has the blank line below it left over.
    const goesOn = (last?.type === 'fence' || last?.type === 'html_block') && last.map![1] >= lines;
    return { lines, breaks, tags, ends: shows && !open.length && !goesOn };
  }

  private closes(p: Piece): boolean {
    if (!p.ends || !p.tags) return p.ends;
    return p.closed ??= new window.DOMParser().parseFromString(`<body>${this.htmlOf(p)}<wnut-end></wnut-end></body>`, 'text/html').body.lastChild?.nodeName.toLowerCase() === 'wnut-end';
  }

  private htmlOf(p: Piece): string {
    const { renderer, options } = this.md as unknown as { renderer: { render(tokens: Token[], options: object, env: object): string }; options: object };
    return renderer.render(p.tokens, options, {});
  }

  private blocksOf(p: Piece): readonly Doc[] {
    if (!p.blocks) {
      this.html = this.htmlOf(p);
      p.blocks = createDocument(this.parser.parse(p.text), this.ed.schema, this.ed.options.parseOptions).content.content;
    }
    return p.blocks;
  }

  private with<T>(refs: References | null, run: () => T): T {
    this.refs = refs;
    try { return run(); } finally { this.refs = null; }
  }

  /** The document in the editor's spelling. */
  spell(doc: Doc): string {
    const blocks = doc.content.content, end = blocks.length;
    const mayStart = (i: number): boolean => { const text = blocks[i]!.isTextblock ? blocks[i]!.firstChild?.text : undefined; return !!text && starts(headOf(text)); };
    // At the top of a note a mark is written another way than below a block.
    const place = (i: number): WeakMap<Doc, Run> => (i ? this.written.below : this.written.top);
    const known = (i: number): Run | undefined => {
      const run = place(i).get(blocks[i]!), next = i + (run?.nodes.length ?? 0);
      return run?.nodes.every((n, k) => n === blocks[i + k]) && (next === end || (run.settled && mayStart(next))) ? run : undefined;
    };
    let out = '', i = 0;
    const add = (run: Run): void => {
      // Blocks that write nothing leave no blank line of their own.
      if (run.text) out += (!i ? '' : !out || out.endsWith('\n') ? '\n' : '\n\n') + run.text;
      i += run.nodes.length;
    };
    while (i < end) {
      const run = known(i);
      if (run) add(run); else this.write(blocks, i, mayStart, (nodes, text, settled) => { const made = { nodes, text, settled }; place(i).set(nodes[0]!, made); add(made); return i < end && !known(i); });
    }
    return out;
  }

  /**
   * Writes the blocks from `first` on as the serializer writes the whole note, and gives what it wrote to `put`
   * in runs, each ending where the next can start, until `put` says that what follows is written already.
   */
  private write(blocks: readonly Doc[], first: number, mayStart: (i: number) => boolean, put: (nodes: Doc[], text: string, settled: boolean) => boolean): void {
    // A block that is not the first of the note is written below another one.
    const above = first ? [this.ed.schema.nodes.horizontalRule!.create()] : [];
    const content = Fragment.from([...above, ...blocks.slice(first)]);
    content.forEach = (visit) => {
      for (const node of above) visit(node, 0, 0);
      let from = first, at = above.length ? this.state!.out.length + 2 : 0;
      const settled = (): boolean => !this.state!.inlines.some((mark) => mark.start && mark.end);
      for (let i = first; i < blocks.length; i++) {
        if (i > from && this.state!.out.length > at && mayStart(i) && settled()) {
          const { out } = this.state!;
          if (!put(blocks.slice(from, i), out.slice(at), true)) return;
          from = i;
          at = out.length + (out.endsWith('\n') ? 1 : 2);
        }
        visit(blocks[i]!, 0, i - first + above.length);
      }
      put(blocks.slice(from), this.state!.out.slice(at), settled());
    };
    try { this.serializer.serialize(content); } finally { this.state = null; }
  }
}

const readers = new WeakMap<Editor, Pieces>();
export function piecesOf(ed: Editor): Pieces {
  let pieces = readers.get(ed);
  if (!pieces) readers.set(ed, pieces = new Pieces(ed));
  return pieces;
}
