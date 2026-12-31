/**
 * A note's Markdown read, and its document written, piece by piece, with every piece that was read or
 * written before taken as it was. A save reads the note four times to check what it is about to write
 * (editor-keep-source.ts), and between two saves all but the edited piece is the same text.
 *
 * The result is that of reading or writing the whole at once, because a piece ends only where the
 * reading starts afresh:
 *   - the next line starts with a letter or `#` and stands below a blank line. No list, quote, table or
 *     paragraph goes on there, so markdown-it starts a new block at the top level, whatever was above;
 *   - but code whose fence is open and an HTML block that waits for its end go on: a piece that ends in
 *     one is not cut there (`closed`);
 *   - nor is one that leaves a tag open: what follows would be inside it. The DOM parser itself is asked;
 *   - link definitions hold for the whole note, so the pieces with a `[` are read with all of them.
 * Writing starts afresh at every block with text of its own: only a list looks at the block above it.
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
  /** Nothing in it goes on in the text below. */
  closed: boolean;
  /** Its blocks, once they were asked for. */
  blocks?: readonly Doc[];
}
interface Run { nodes: Doc[]; text: string }
interface Read { pieces: Piece[]; refs: References | null; doc?: Doc; tokens?: Token[] }

/** About one line in this many that a piece could start with does start one: some 1,000 characters a piece. */
const APART = 8;
/** A line a piece may start with: below a blank line, with a letter or `#` first. */
const START = /(?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|\n|\r)(?=([\p{L}#][^\r\n]{0,63}))/gu;
/** Texts of more than one piece kept as they were read: a save reads four. */
const READS = 6;
const CHECKBOX = /^<input class="task-list-item-checkbox"/;

/** Told by its own words, so an edit elsewhere never moves where a piece starts. */
function starts(line: string): boolean {
  let hash = 0x811c9dc5;
  for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 0x01000193);
  return ((hash ^ (hash >>> 15)) >>> 0) % APART === 0;
}

class Pieces {
  private readonly known = new Map<string, Piece>();
  private size = 0;
  private readonly reads = new Map<string, Read>();
  /** What was written of the blocks from this one to the next that starts a piece: at the top of a note, and below another block. */
  private readonly written = { top: new WeakMap<Doc, Run>(), below: new WeakMap<Doc, Run>() };
  /** The definitions the text being read has elsewhere. */
  private refs: References | null = null;

  constructor(private readonly ed: Editor) {
    ed.storage.markdown.parser.parse(''); // it adds the editor's own rules to markdown-it
    this.md.core.ruler.before('block', 'note_references', (state: { env: { references?: References } }) => {
      if (this.refs) state.env.references = { ...this.refs };
    });
  }

  private get md() { return this.ed.storage.markdown.parser.md; }

  doc(text: string): Doc {
    const read = this.read(text);
    if (!read.doc) {
      const blocks = this.with(read.refs, () => read.pieces.map((p) => this.blocksOf(p)));
      read.doc = this.ed.schema.topNodeType.create(null, blocks.flat());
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
        if (pieces.slice(0, -1).some((p) => !p.closed)) pieces = [this.piece(text, '')];
      }
      read = { pieces, refs: pieces.length > 1 ? refs : null };
    }
    if (read.pieces.length > 1) {
      this.reads.set(text, read);
      if (this.reads.size > READS) this.reads.delete(this.reads.keys().next().value!);
    }
    return read;
  }

  private cut(text: string): Piece[] {
    const pieces: Piece[] = [];
    let from = 0, least = 0;
    for (const m of text.matchAll(START)) {
      const to = m.index + m[0].length;
      if (to < least || !starts(m[1]!)) continue;
      const piece = this.piece(text.slice(from, to), '');
      // One that goes on is tried again at twice its length, so a tag open to the end costs two readings, not one a line.
      if (!piece.closed) { least = from + 2 * piece.text.length; continue; }
      pieces.push(piece);
      from = to;
    }
    pieces.push(this.piece(text.slice(from), ''));
    // The least used go first.
    for (const [key, p] of this.known) {
      if (this.size <= 200_000 + 8 * text.length) break;
      this.known.delete(key);
      this.size -= p.text.length;
    }
    return pieces;
  }

  private piece(text: string, refs: string): Piece {
    const key = `${refs}\n${text}`;
    let piece = this.known.get(key);
    if (piece) this.known.delete(key);
    else {
      const env: { references?: References } = {};
      const tokens = this.md.parse(text, env) as Token[];
      const lines = text.split(/\r\n|\n|\r/).length - 1;
      piece = { text, lines, tokens, defines: refs ? {} : env.references ?? {}, closed: this.closes(text, tokens, lines) };
      this.size += text.length;
    }
    this.known.set(key, piece);
    return piece;
  }

  private closes(text: string, tokens: Token[], lines: number): boolean {
    let last: Token | null = null, shows = false, tags = false;
    for (const t of tokens) {
      if (t.level === 0 && t.map) { last = t; shows ||= t.type !== 'html_block'; }
      tags ||= t.type === 'html_block' || !!t.children?.some((c) => c.type === 'html_inline' && !CHECKBOX.test(c.content));
    }
    // With no block of its own (a comment alone) it would load as an empty paragraph.
    if (!shows) return false;
    // One that ended has the blank line below it left over.
    if ((last!.type === 'fence' || last!.type === 'html_block') && last!.map![1] >= lines) return false;
    if (!tags) return true;
    const body = new window.DOMParser().parseFromString(`<body>${this.md.render(text) as string}<wnut-end></wnut-end></body>`, 'text/html').body;
    return body.lastChild?.nodeName.toLowerCase() === 'wnut-end';
  }

  private blocksOf(p: Piece): readonly Doc[] {
    if (!p.blocks) {
      const html = this.ed.storage.markdown.parser.parse(p.text) as string;
      p.blocks = createDocument(html, this.ed.schema, this.ed.options.parseOptions).content.content;
    }
    return p.blocks;
  }

  private with<T>(refs: References | null, run: () => T): T {
    this.refs = refs;
    try { return run(); } finally { this.refs = null; }
  }

  /** The document in the editor's spelling. */
  spell(doc: Doc): string {
    const serialize = (nodes: readonly Doc[]): string => this.ed.storage.markdown.serializer.serialize(Fragment.from(nodes as Doc[])) as string;
    const runs: Doc[][] = [];
    doc.forEach((node) => {
      const text = node.isTextblock ? node.firstChild?.text : undefined;
      if (!runs.length || (text && starts(text.slice(0, 64)))) runs.push([node]); else runs[runs.length - 1]!.push(node);
    });
    let out = '';
    for (const nodes of runs) {
      // At the top of a note a mark is written another way than below a block.
      const top = nodes === runs[0], place = top ? this.written.top : this.written.below;
      let known = place.get(nodes[0]!);
      if (!known || known.nodes.length !== nodes.length || !known.nodes.every((n, k) => n === nodes[k])) {
        const text = top ? serialize(nodes) : serialize([this.ed.schema.nodes.horizontalRule!.create(), ...nodes]).slice('---\n\n'.length);
        place.set(nodes[0]!, known = { nodes, text });
      }
      if (top) { out = known.text; continue; }
      // Blocks that write nothing leave no blank line of their own: the whole tells where it goes.
      if (!known.text) return serialize(doc.content.content);
      out += (!out || out.endsWith('\n') ? '\n' : '\n\n') + known.text;
    }
    return out;
  }
}

const readers = new WeakMap<Editor, Pieces>();
export function piecesOf(ed: Editor): Pieces {
  let pieces = readers.get(ed);
  if (!pieces) readers.set(ed, pieces = new Pieces(ed));
  return pieces;
}
