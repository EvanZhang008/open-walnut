/**
 * Does a Markdown text say what the note editor's own one does, block for block and line for line, where no editor
 * is at hand to load the two? Both are read by one parser, and what it found is compared: the kind of each block and
 * its text in order, the number or box of each list item and whether the list has space between its lines, what is
 * bold, slanted or a link. A line with no letters on it counts like any other, and one that is there twice is there twice. What the note editor shows nothing of may differ: a comment,
 * the marks a list is written with, the space in a table or a checklist, the way a paragraph is wrapped, blank lines
 * at the end of a code block.
 */
import { Lexer, type Token, type Tokens } from 'marked';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0', '#39': "'" };
const plain = (s: string): string => s.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, name: string) => ENTITIES[name]);
/** Tags the editor has a mark for; it shows the words in any other, and no tag. */
const TAGS: Record<string, string> = { b: 'b', strong: 'b', i: 'i', em: 'i', code: 'code' };
/** A task or a session by name: a tag in the note, a link in the editor, with the name it has by now. */
const REF = '\ufffc';
const withoutTags = (html: string): string => html.replace(/<!--[^]*?-->/g, '').replace(/<(?:task|session|project)-ref\b[^<>]*>/g, () => REF)
  .replace(/<br\s*\/?>/gi, '\u2028')
  .replace(/<(\/?)([a-z][a-z0-9-]*)(?:\s[^<>]*)?\/?>/gi, (_, end: string, name: string) => (TAGS[name.toLowerCase()] ? `<${end}${TAGS[name.toLowerCase()]}>` : ''));

function wordsIn(tokens: Token[]): string {
  return tokens.map((t): string => {
    const inner = (): string => wordsIn((t as Tokens.Generic).tokens ?? []);
    switch (t.type) {
      case 'strong': return `<b>${inner()}</b>`;
      case 'em': return `<i>${inner()}</i>`;
      case 'codespan': return `<code>${plain((t as Tokens.Codespan).text)}</code>`;
      case 'link': return /^\/(?:tasks|sessions)\b/.test((t as Tokens.Link).href) ? REF : `[${inner()}](${(t as Tokens.Link).href})`;
      case 'image': return `![${(t as Tokens.Image).text}](${(t as Tokens.Image).href})`;
      case 'br': return '\u2028';
      case 'html': return withoutTags(t.raw);
      case 'escape': return plain((t as Tokens.Escape).text);
      case 'del': return plain(t.raw);
      default: return (t as Tokens.Generic).tokens ? inner() : plain((t as Tokens.Generic).text ?? t.raw);
    }
  }).join('');
}
/** On one line, with a space that is kept left as it is. */
const line = (s: string): string => s.replace(/[ \t\r\n]+/g, ' ').replace(/ ?\u2028 ?/g, '\u2028').replace(/^ | $/g, '');

/** Two blank lines between list lines with the same mark: how the editor writes that another list begins. */
const ENDS_LIST = /\n[ \t]*\n[ \t]*\n[ \t]*$/;
function blocksOf(tokens: Token[], out: string[], editors: boolean): string[] {
  let above = ''; // the block above
  for (const t of tokens) {
    if (t.type === 'space' || (t.type === 'html' && withoutTags(t.raw).trim() === '')) continue; // blank lines, a comment
    if (t.type === 'list' && above === 'list') out.push('another list');
    above = t.type;
    switch (t.type) {
      case 'heading': out.push(`h${(t as Tokens.Heading).depth} ${line(wordsIn(t.tokens ?? []))}`); break;
      case 'code': out.push(`code ${(t as Tokens.Code).lang ?? ''}\n${(t as Tokens.Code).text.replace(/\n+$/, '')}`); break;
      case 'hr': out.push('rule'); break;
      case 'blockquote': out.push('quote'); blocksOf(t.tokens ?? [], out, editors); out.push('/quote'); break;
      case 'list': {
        const { items, ordered, start } = t as Tokens.List;
        for (let from = 0, to; from < items.length; from = to) {
          to = from + 1;
          // A line with a box and one without are two lists to the editor, whatever is between them.
          while (to < items.length && items[to].task === items[from].task && !(editors && ENDS_LIST.test(items[to - 1].raw))) to++;
          if (from) out.push('another list');
          const apart = !items[from].task && items.slice(from, to).some((item, i, all) => (i < all.length - 1 && /\n[ \t]*\n$/.test(item.raw)) || item.tokens.slice(0, -1).some((x) => x.type === 'space'));
          for (let i = from; i < to; i++) {
            out.push(`item ${ordered ? Number(start) + i : '-'} ${items[i].task ? `[${items[i].checked ? 'x' : ' '}]` : ''}${apart ? ' apart' : ''}`);
            blocksOf(items[i].tokens, out, editors);
            out.push('/item');
          }
        }
        break;
      }
      case 'table': {
        const { header, rows } = t as Tokens.Table;
        for (const row of [header, ...rows]) out.push(`row ${row.map((cell) => line(wordsIn(cell.tokens))).join(' | ')}`);
        break;
      }
      default: {
        const words = line(t.type === 'html' ? withoutTags(t.raw) : wordsIn([t]));
        if (words) out.push(`text ${words}`);
      }
    }
  }
  return out;
}

/** `editors`: a text in the editor's spelling. */
export function sameNote(text: string, editors: string): boolean {
  const said = (md: string, own: boolean): string => blocksOf(new Lexer({ gfm: true }).lex(md), [], own).join('\n');
  return text === editors || said(text, false) === said(editors, true);
}
