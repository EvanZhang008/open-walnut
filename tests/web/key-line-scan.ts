/**
 * Keys that share a line but not a height, read from the TypeScript AST, for
 * key-line-height-guard.test.ts.
 *
 * The button family has two small sizes: 28 px (`.btn-sm`, and the icon key `.btn-icon`) and 24 px
 * (`.btn-icon.btn-sm`, and a text key with `.btn-sm.btn-dense`). A line of keys keeps one of them
 * (standard.md: a dense text key is 24 px "as the `.btn-icon.btn-sm` keys beside it, so the line
 * keeps one height"; the close key is 28 px "where the icon keys beside it in the same head are").
 *
 * What is read: the family keys that are children of one JSX element, through fragments,
 * conditions and `.map()` bodies. A key's size comes from its `className` when the size classes
 * are written in it as plain words (a size picked by a condition is not read), or from DRAWS for a
 * component that draws one key. Not read: the default 34 px key (a page's main key stands beside
 * 28 px tools by design: Mail's New message), `NoticeClose` (the notice's own cross, placed with
 * negative block margins, which never sizes its line), a key inside another component or a
 * wrapper, a key held in a variable (`{close}`) or drawn by a named function (`.map(renderKey)`),
 * and whether the children really share a line (a parent that stacks them is kept with why in the
 * guard).
 */
import ts from 'typescript';
import { MESSAGE_KEYS } from '../../web/src/components/org/message-keys';

export type KeySize = 'icon24' | 'icon28' | 'text24' | 'text28';
export interface MixedLine { line: number; parent: string; keys: string[]; why: string }

type El = ts.JsxElement | ts.JsxSelfClosingElement;
const opening = (el: El) => (ts.isJsxElement(el) ? el.openingElement : el);
const tagName = (el: El) => opening(el).tagName.getText();
const attr = (el: El, name: string) =>
  opening(el).attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);

const word = (cls: string, name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(cls);
const SIZE_WORD = /(?<![\w-])btn(?:-(?:icon|sm|dense|link|block|round))?(?![\w-])/;

/** The size a family key's classes give it, or undefined: not a key, or not one of the small sizes. */
export function keySize(cls: string): KeySize | undefined {
  if (!word(cls, 'btn') || word(cls, 'btn-link') || word(cls, 'btn-block') || word(cls, 'btn-round')) return undefined;
  const sm = word(cls, 'btn-sm');
  if (word(cls, 'btn-icon')) return sm ? 'icon24' : 'icon28';
  if (!sm) return undefined;
  return word(cls, 'btn-dense') ? 'text24' : 'text28';
}

/** The classes a `className` writes as plain words; undefined when a condition picks a size class. */
export function plainClasses(el: El): string | undefined {
  const v = attr(el, 'className')?.initializer;
  // A message's two keys take their look by name (web/src/components/org/message-keys.ts): read as the classes it says.
  const named = v && ts.isJsxExpression(v) ? /^MESSAGE_KEYS\.(\w+)$/.exec(v.expression?.getText() ?? '')?.[1] : undefined;
  if (named) return (MESSAGE_KEYS as Record<string, string>)[named];
  if (!v) return undefined;
  if (ts.isStringLiteral(v)) return v.text;
  const e = ts.isJsxExpression(v) ? v.expression : undefined;
  if (!e) return undefined;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (!ts.isTemplateExpression(e)) return undefined;
  if (e.templateSpans.some((s) => SIZE_WORD.test(s.expression.getText()))) return undefined;
  return e.head.text + e.templateSpans.map((s) => ` ${s.literal.text}`).join('');
}

/** A string prop's value: its words, or the text of its expression. */
function prop(el: El, name: string): string | undefined {
  const v = attr(el, name)?.initializer;
  if (!v) return undefined;
  return ts.isStringLiteral(v) ? v.text : v.expression?.getText();
}

/** The shared Copy key (CopyButton.tsx): small unless `small={false}`, an icon key with `kind="icon"`. */
function copyKey(el: El): KeySize | undefined {
  const kind = prop(el, 'kind') ?? 'default';
  const small = prop(el, 'small') !== 'false';
  if (kind === 'icon') return small ? 'icon24' : 'icon28';
  if (!small || !/^(?:default|primary|ghost)$/.test(kind)) return undefined;
  return keySize(`btn btn-sm ${plainClasses(el) ?? ''}`);
}

/**
 * Components that draw family keys of one known size (the guard checks each against its source).
 * CopyMessageButtons draws a message's two copy keys, MD and Rich.
 */
export const DRAWS: Record<string, (el: El) => KeySize | undefined> = {
  FitButton: (el) => (attr(el, 'iconOnly') && prop(el, 'iconOnly') !== 'false' ? 'icon28' : 'text28'),
  HeaderFitMore: () => 'icon28',
  CardBoxMenu: () => 'icon24',
  CopyButton: copyKey,
  CopyMessageButtons: () => 'text24',
};

function sizeOf(el: El): KeySize | undefined {
  const drawn = DRAWS[tagName(el)];
  if (drawn) return drawn(el);
  const cls = plainClasses(el);
  return cls === undefined ? undefined : keySize(cls);
}

/** The elements a child expression may draw: itself, or what its fragment, condition or map holds. */
function drawn(n: ts.Node, out: El[]): void {
  if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) { out.push(n); return; }
  if (ts.isJsxFragment(n)) { n.children.forEach((k) => drawn(k, out)); return; }
  if (ts.isJsxExpression(n)) { if (n.expression) drawn(n.expression, out); return; }
  if (ts.isParenthesizedExpression(n)) { drawn(n.expression, out); return; }
  if (ts.isBinaryExpression(n)) {
    // `a && <X/>` draws the right side; `a || <X/>` and `a ?? <X/>` may draw either.
    if (n.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) drawn(n.left, out);
    drawn(n.right, out);
    return;
  }
  if (ts.isConditionalExpression(n)) { drawn(n.whenTrue, out); drawn(n.whenFalse, out); return; }
  if (ts.isCallExpression(n)) {
    for (const a of n.arguments) if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) drawn(a.body, out);
    // `list.map(...).filter(Boolean)`: the call the chain starts from holds the elements.
    if (ts.isPropertyAccessExpression(n.expression)) drawn(n.expression.expression, out);
    return;
  }
  if (ts.isBlock(n)) returns(n, out);
}

/** Every `return` of a function body, at any depth, never those of a function inside it. */
function returns(n: ts.Node, out: El[]): void {
  ts.forEachChild(n, (c) => {
    if (ts.isReturnStatement(c)) { if (c.expression) drawn(c.expression, out); return; }
    if (ts.isFunctionLike(c)) return;
    returns(c, out);
  });
}

const MIXES: [KeySize, KeySize, string][] = [
  ['text28', 'icon24', 'a 28 px text key beside 24 px icon keys: give the text key `btn-dense`, or the icon keys 28 px (no `btn-sm`)'],
  ['icon28', 'icon24', 'icon keys of 28 and 24 px: one size for the line (`btn-sm` on all of them or on none)'],
  ['text24', 'text28', 'a dense 24 px text key beside a 28 px one: `btn-dense` on both or on neither'],
  ['text24', 'icon28', 'a dense 24 px text key beside 28 px icon keys: `btn-sm` on the icon keys, or no `btn-dense`'],
];

/** Every JSX element of a file whose own children are family keys of different small sizes. */
export function mixedLines(text: string, fileName = 'x.tsx'): MixedLine[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: MixedLine[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n)) {
      const children: El[] = [];
      n.children.forEach((k) => drawn(k, children));
      const keys = children.map((k) => ({ tag: tagName(k), size: sizeOf(k) })).filter((k): k is { tag: string; size: KeySize } => k.size !== undefined);
      const sizes = new Set(keys.map((k) => k.size));
      const why = MIXES.filter(([a, b]) => sizes.has(a) && sizes.has(b)).map(([, , w]) => w);
      if (why.length) {
        out.push({
          line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
          parent: (plainClasses(n) ?? tagName(n)).split(/\s+/)[0] || tagName(n),
          keys: keys.map((k) => `${k.tag} ${k.size}`),
          why: why.join('; '),
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** How many sized keys a file's lines hold, so the guard can tell the scan reads the tree. */
export function sizedKeys(text: string, fileName = 'x.tsx'): number {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let n = 0;
  const visit = (node: ts.Node) => {
    if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && sizeOf(node)) n++;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return n;
}
