/**
 * Rows that hold a wrapping title, read from the TypeScript AST and the stylesheets, for
 * title-row-grows-guard.test.ts.
 *
 * A title (`.wn-title`, text-fit.css) wraps onto as many lines as it needs, so the row that holds
 * it has to grow with it. Two ways a row does not:
 *
 *  - squeezed: the row has a floor height (`min-height` in px) and sits in a column flex box that
 *    can run out of room (it scrolls or clips, or has a height, a max-height or `min-height: 0`).
 *    A flex item with a floor loses its content-based minimum, so the box shrinks each row to the
 *    floor and the title's other lines are drawn over the next row. The row says `flex-shrink: 0`,
 *    or its box says it for every row (`.box > * { flex-shrink: 0 }`) and the row sets no flex of
 *    its own that shrinks (`flex: 1` on the row wins over the box's word).
 *  - fixed: the row has a `height` in px. It is `min-height`.
 *
 * A row here is one of the three nearest elements a title is drawn in: an element whose className
 * holds `wn-title`, then up the JSX. The walk goes through our own components: a title inside
 * `<DisclosureButton>` is in the button that component puts its `children` in, and from the root
 * of that component it goes on from where the component is used. A component that is not ours and
 * takes no className is looked through, as it draws no box (`<SortableContext>`). A row's box is
 * the next element up. A row that is what a component returns takes the box of each `<Component>`
 * that draws it, and a row a render helper returns (`const row = (t) => <button ...>`) the box of
 * each call of the helper; a row built anywhere else (pushed to a list, kept in a variable) has no
 * known box and is not judged. A row that scrolls its own content is left out: it is meant to
 * shrink.
 *
 * An element carries the classes its className always gives: the plain words of a string or a
 * template, a class list kept in a variable of the same function, the words both sides of a
 * condition share. A class it may or may not carry (`${open ? ' is-open' : ''}`) is not read. A
 * rule speaks of an element only when the element carries every class of the rule's subject
 * (`.menu.is-card { flex-direction: column }` says nothing of a plain `.menu`), one of each
 * `:is()` / `:where()` list it names.
 *
 * What it does not read: a rule's media query (a phone's floor counts on every screen), a floor
 * written with `var()` or `calc()`, and a class glued to an expression (`row${on ? '-on' : ''}`
 * reads as `row`).
 */
import ts from 'typescript';
import { scanCss, splitTopLevel } from './css-scan';

export type Fact = 'floor' | 'fixed' | 'noShrink' | 'shrinks' | 'rowsKeep' | 'column' | 'scrolls' | 'limited';
export interface RowFinding { kind: 'squeezed' | 'fixed'; row: string; box: string; file: string; line: number }

/** What a selector's subject (its last compound) needs of an element: every class of `all`, and one alternative of each `any` list. */
export interface Subject { all: string[]; any: string[][][] }

const classesIn = (s: string) => [...s.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]!);

/** The last compound of a complex selector. */
function lastCompound(selector: string): string {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(c)) start = i + 1;
  }
  return selector.slice(start);
}

/** Undefined when the subject is a pseudo-element or names no class. */
export function subjectOf(selector: string): Subject | undefined {
  let last = lastCompound(selector.trim());
  if (/::[a-z-]+/i.test(last)) return undefined;
  last = last.replace(/\[[^\]]*\]/g, '').replace(/:(?:not|has)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');
  const any: string[][][] = [];
  last = last.replace(/:(?:is|where)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g, (_m, inner: string) => {
    const alternatives = splitTopLevel(inner).map((a) => classesIn(lastCompound(a).replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '')));
    // An alternative with no class (`:is(button, a)`) holds for any element: the list asks nothing.
    if (alternatives.every((a) => a.length)) any.push(alternatives);
    return '';
  });
  const all = classesIn(last);
  return all.length || any.length ? { all, any } : undefined;
}

const px = (v: string) => (/^\d+(?:\.\d+)?px$/.test(v) ? Number.parseFloat(v) : 0);
/** `flex-shrink: 0`, `flex: none`, or a `flex` whose shrink factor (its second number) is 0. */
const neverShrinks = (prop: string, v: string) => (prop === 'flex-shrink' && v === '0') || (prop === 'flex' && (v === 'none' || /^[\d.]+\s+0(?:\s|$)/.test(v)));

/** What one declaration says of the element it styles. */
function factsOf(prop: string, v: string): Fact[] {
  const out: Fact[] = [];
  if (prop === 'min-height' && px(v) > 0) out.push('floor');
  if (prop === 'height' && px(v) > 1) out.push('fixed');
  if (neverShrinks(prop, v)) out.push('noShrink');
  // A flex of its own that may shrink: it wins over a box's `> * { flex-shrink: 0 }`.
  else if (prop === 'flex-shrink' || prop === 'flex') out.push('shrinks');
  if (prop === 'flex-direction' && v.startsWith('column')) out.push('column');
  if ((prop === 'overflow' || prop === 'overflow-y') && /\b(?:auto|scroll)\b/.test(v)) out.push('scrolls');
  // Less room than its rows need: it clips or scrolls, has a size of its own, or gave up its content minimum.
  if ((prop === 'overflow' || prop === 'overflow-y') && /\b(?:auto|scroll|hidden|clip)\b/.test(v)) out.push('limited');
  if ((prop === 'height' && v !== 'auto') || (prop === 'max-height' && v !== 'none') || (prop === 'min-height' && /^0(?:px)?$/.test(v))) out.push('limited');
  return out;
}

/** The stylesheets' facts, asked of an element by its class tokens. */
export class SheetFacts {
  private readonly byClass = new Map<string, { subject: Subject; fact: Fact }[]>();

  constructor(sheets: [string, string][]) {
    for (const [file, text] of sheets) {
      for (const d of scanCss(file, text)) {
        const v = d.value.replace(/\s*!important$/, '').trim();
        const facts = factsOf(d.prop, v);
        if (!facts.length) continue;
        for (const selector of d.selectors) {
          // `.box > *`: said of every row of the box.
          const rowsOf = /^(.*\S)\s*>\s*\*$/.exec(selector.trim());
          if (rowsOf) { if (facts.includes('noShrink')) this.add(subjectOf(rowsOf[1]!), 'rowsKeep'); continue; }
          for (const fact of facts) this.add(subjectOf(selector), fact);
        }
      }
    }
  }

  private add(subject: Subject | undefined, fact: Fact): void {
    if (!subject) return;
    for (const c of new Set([...subject.all, ...subject.any.flat(2)])) this.byClass.set(c, [...(this.byClass.get(c) ?? []), { subject, fact }]);
  }

  /** The classes (one per rule) that give an element with these tokens the fact. */
  which(tokens: string[], fact: Fact): string[] {
    const has = new Set(tokens);
    const out = new Set<string>();
    for (const t of tokens) {
      for (const rule of this.byClass.get(t) ?? []) {
        if (rule.fact !== fact || !rule.subject.all.every((c) => has.has(c))) continue;
        if (!rule.subject.any.every((list) => list.some((alt) => alt.every((c) => has.has(c))))) continue;
        out.add(rule.subject.all[0] ?? t);
      }
    }
    return [...out];
  }
}

type El = ts.JsxElement | ts.JsxSelfClosingElement;
const isEl = (n: ts.Node): n is El => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n);
const opening = (el: El) => (ts.isJsxElement(el) ? el.openingElement : el);
const tagName = (el: El) => opening(el).tagName.getText();
const isComponent = (el: El) => /^[A-Z]/.test(tagName(el));
const componentName = (el: El) => tagName(el).split('.').pop()!;

/** What a variable of an enclosing block was made from (`const className = [...]`). */
function madeFrom(from: ts.Node, name: string): ts.Expression | undefined {
  for (let p: ts.Node | undefined = from.parent; p; p = p.parent) {
    if (!ts.isBlock(p) && !ts.isSourceFile(p)) continue;
    const made = p.statements.flatMap((st) => (ts.isVariableStatement(st) ? [...st.declarationList.declarations] : []))
      .find((d) => ts.isIdentifier(d.name) && d.name.text === name && d.initializer);
    if (made) return made.initializer;
  }
  return undefined;
}

const words = (s: string) => s.split(/\s+/).filter((w) => /^[A-Za-z][\w-]*$/.test(w));
const both = (a: Set<string>, b: Set<string>) => new Set([...a].filter((c) => b.has(c)));

/** The classes a className expression always gives. */
function sureClasses(e: ts.Expression | undefined, hops = 3): Set<string> {
  if (!e) return new Set();
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return sureClasses(e.expression, hops);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return new Set(words(e.text));
  if (ts.isTemplateExpression(e)) return new Set([...words(e.head.text), ...e.templateSpans.flatMap((sp) => [...sureClasses(sp.expression, hops), ...words(sp.literal.text)])]);
  if (ts.isConditionalExpression(e)) return both(sureClasses(e.whenTrue, hops), sureClasses(e.whenFalse, hops));
  if (ts.isBinaryExpression(e)) return e.operatorToken.kind === ts.SyntaxKind.PlusToken ? new Set([...sureClasses(e.left, hops), ...sureClasses(e.right, hops)]) : new Set();
  if (ts.isArrayLiteralExpression(e)) return new Set(e.elements.flatMap((x) => [...sureClasses(x, hops)]));
  // `[...].filter(Boolean).join(' ')` gives what its list does; `cx('row', open && 'is-open')` what its plain arguments do.
  if (ts.isCallExpression(e)) return ts.isPropertyAccessExpression(e.expression) ? sureClasses(e.expression.expression, hops) : new Set(e.arguments.flatMap((x) => [...sureClasses(x, hops)]));
  if (ts.isIdentifier(e) && hops > 0) return sureClasses(madeFrom(e, e.text), hops - 1);
  return new Set();
}

function classValue(el: El): ts.Expression | undefined {
  const init = opening(el).attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'className')?.initializer;
  return init && ts.isJsxExpression(init) ? init.expression : init;
}
const tokenCache = new WeakMap<El, string[]>();
function classTokens(el: El): string[] {
  let tokens = tokenCache.get(el);
  if (!tokens) { tokens = [...sureClasses(classValue(el))]; tokenCache.set(el, tokens); }
  return tokens;
}
/** A title: `wn-title` anywhere in its className, or in the variable that holds it. */
function isTitle(el: El): boolean {
  const value = classValue(el);
  if (!value) return false;
  if (/\bwn-title\b/.test(value.getText())) return true;
  return ts.isIdentifier(value) && /\bwn-title\b/.test(madeFrom(value, value.text)?.getText() ?? '');
}

type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
const isFn = (n: ts.Node): n is Fn => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n);

/** A function's name: its own, or the variable it is kept in (`const Row = () =>`, `const Row = memo(() =>`). */
function nameOf(fn: ts.Node): string | undefined {
  if ((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) && fn.name) return fn.name.text;
  let holder: ts.Node = fn.parent;
  while (ts.isCallExpression(holder) || ts.isParenthesizedExpression(holder)) holder = holder.parent;
  return ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? holder.name.text : undefined;
}

/**
 * The name of the function that returns a node as (the root of) its result: a component
 * (`function Row`, `const Row = (...) =>`, `memo(function Row`) or a render helper (`const row =
 * (t) => ...`). Undefined for a node built anywhere else (pushed to a list, kept in a variable,
 * returned by an unnamed callback): where that is drawn is not known.
 */
function returnedBy(n: ts.Node): string | undefined {
  for (let c = n, p = n.parent; p; c = p, p = p.parent) {
    if (ts.isParenthesizedExpression(p) || ts.isConditionalExpression(p) || ts.isJsxFragment(p)) continue;
    if (ts.isJsxExpression(p) && ts.isJsxFragment(p.parent)) continue;
    if (ts.isBinaryExpression(p) && p.right === c) continue;
    if (ts.isArrowFunction(p) && p.body === c) return nameOf(p);
    if (ts.isReturnStatement(p)) { const fn = ts.findAncestor(p, isFn); return fn && nameOf(fn); }
    return undefined;
  }
  return undefined;
}

/** An element, and the uses of our components the walk went through to reach it (the innermost last). */
interface At { el: ts.JsxElement; through: ts.JsxElement[] }

/** Every title row in `files` that cannot grow with its title, by what the stylesheets say. */
export function titleRowFindings(files: [string, string][], sheet: SheetFacts, depth = 3): RowFinding[] {
  // Where each component is drawn (its name -> the JSX elements that use it), where it is written
  // (its name -> its functions), and each call of a function by its name, file by file (a render
  // helper is called in the file that defines it).
  const uses = new Map<string, ts.Node[]>();
  const defs = new Map<string, Fn[]>();
  const calls = new Map<ts.SourceFile, Map<string, ts.Node[]>>();
  const titles: { el: El; file: string; sf: ts.SourceFile }[] = [];
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => { map.set(key, [...(map.get(key) ?? []), value]); };
  for (const [file, text] of files) {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const called = new Map<string, ts.Node[]>();
    calls.set(sf, called);
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) push(called, n.expression.text, n);
      // A helper handed to a list by its name is called there: `items.map(renderRow)`.
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(?:map|flatMap)$/.test(n.expression.name.text) && n.arguments[0] && ts.isIdentifier(n.arguments[0])) push(called, n.arguments[0].text, n);
      if (isFn(n)) { const name = nameOf(n); if (name && /^[A-Z]/.test(name)) push(defs, name, n); }
      if (isEl(n)) {
        if (isComponent(n)) push(uses, componentName(n), n);
        if (isTitle(n)) titles.push({ el: n, file, sf });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  /** Where one of our components puts its children; undefined when it draws no element around them, or is not ours. */
  const slots = new Map<string, At | undefined>();
  const childrenBox = (name: string): At | undefined => {
    if (slots.has(name)) return slots.get(name);
    slots.set(name, undefined); // while it is being found: a component that draws itself asks nothing
    for (const fn of defs.get(name) ?? []) {
      let slot: ts.Node | undefined;
      const find = (n: ts.Node) => {
        if (slot) return;
        if (ts.isJsxExpression(n) && n.expression && /(?:^|[^\w.])(?:\w+\.)?children$/.test(n.expression.getText())) { slot = n; return; }
        ts.forEachChild(n, find);
      };
      find(fn);
      const box = slot && up(slot, []);
      if (box) { slots.set(name, box); break; }
    }
    return slots.get(name);
  };
  /** The element a node is drawn in. */
  function up(n: ts.Node, through: ts.JsxElement[]): At | undefined {
    for (let p = n.parent; p; p = p.parent) {
      if (!ts.isJsxElement(p)) continue;
      if (!isComponent(p)) return { el: p, through };
      const inside = childrenBox(componentName(p));
      if (inside) return { el: inside.el, through: [...through, p, ...inside.through] };
      if (classValue(p)) return { el: p, through };
    }
    // The root of a component the walk came through: on from where that component is used.
    const use = through[through.length - 1];
    return use ? up(use, through.slice(0, -1)) : undefined;
  }
  const which = (el: El, fact: Fact) => sheet.which(classTokens(el), fact);
  /** The boxes a row is drawn in: where it stands, or where every use of the component or helper that returns it stands. */
  const boxesOf = (n: ts.Node, through: ts.JsxElement[], hops = 4, seen = new Set<ts.Node>()): ts.JsxElement[] => {
    if (seen.has(n)) return [];
    seen.add(n);
    const parent = up(n, through);
    if (parent) return [parent.el];
    const name = returnedBy(n);
    if (!name || hops === 0) return [];
    const drawn = /^[A-Z]/.test(name) ? uses.get(name) : calls.get(n.getSourceFile())?.get(name);
    return (drawn ?? []).flatMap((use) => boxesOf(use, [], hops - 1, seen));
  };
  const out = new Map<string, RowFinding>();
  for (const { el, file, sf } of titles) {
    const line = sf.getLineAndCharacterOfPosition(el.getStart()).line + 1;
    let at = up(el, []);
    for (let d = 0; at && d < depth; d++, at = up(at.el, at.through)) {
      const row = at.el;
      if (which(row, 'scrolls').length) continue;
      for (const c of which(row, 'fixed')) out.set(`fixed ${c}`, { kind: 'fixed', row: c, box: '', file, line });
      const floors = which(row, 'floor');
      if (!floors.length || which(row, 'noShrink').length) continue;
      for (const box of boxesOf(row, at.through)) {
        const column = which(box, 'column');
        if (!column.length || !which(box, 'limited').length) continue;
        if (which(box, 'rowsKeep').length && !which(row, 'shrinks').length) continue;
        for (const c of floors) out.set(`squeezed ${c} ${column[0]}`, { kind: 'squeezed', row: c, box: column[0]!, file, line });
      }
    }
  }
  return [...out.values()].sort((a, b) => `${a.kind} ${a.row} ${a.box}`.localeCompare(`${b.kind} ${b.row} ${b.box}`));
}
