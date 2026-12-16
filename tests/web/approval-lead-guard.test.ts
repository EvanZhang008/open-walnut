/**
 * Every place that answers an approval says, above its Approve and Deny, what the dialog leads
 * with: Walnut's summary (and the request's own line under it), or the asker's line and why, whole,
 * never behind a Details click (2026-11-14, the user: "Broi..... I need the summary AI write" and
 * "summayr一直都显示不需要点detail detail只是xommend detail啥的").
 *
 * 2026-12-01: Home's card, the dialog and a thread's card led with the summary, but the browser
 * panel's Ask card, its Tasks view and a task's Action needed card still led with the request's
 * raw line, the summary nowhere. The places are found from the source: on the web, every
 * `<ApprovalButtons>` (the one way a page answers: decideApproval is called nowhere else), each
 * checked where it stands, the JSX around it and the function that draws it; on the phone, every
 * view that answers through the ApprovalCenter. A new one that leads with anything else fails here.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(__dirname, '../..');

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(next); continue; }
      if (ext.test(e.name) && !/\.test\./.test(e.name)) out.push(next);
    }
  };
  walk(dir);
  return out.sort();
}

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** What leads with the summary: the one writer (leadLines) or a component built on it. */
const LEADS = /\bleadLines\(|<ApprovalLeadText\b|<ApprovalBody\b|\bapprovalAskWords\(/;

type Fn = { name: string; text: string };
type Place = { file: string; line: number; who: string; box: string; fn?: Fn; fns: Fn[] };

const isFn = (n: ts.Node): n is ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction =>
  ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n);

/** A function's name: its own, or the variable it is given to (`const X = memo(function X…)`, `const X = () =>`). */
function nameOf(n: ts.Node, sf: ts.SourceFile): string {
  if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) && n.name) return n.name.getText(sf);
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (ts.isVariableDeclaration(p)) return p.name.getText(sf);
  return '';
}

/** Every `<ApprovalButtons a={X} />` of one file: X, the JSX element or fragment around it, the function drawing it. */
function placesIn(file: string): Place[] {
  const src = read(file);
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fns: Fn[] = [];
  const out: Place[] = [];
  const visit = (n: ts.Node) => {
    if (isFn(n)) { const name = nameOf(n, sf); if (name) fns.push({ name, text: n.getText(sf) }); }
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === 'ApprovalButtons') {
      const a = n.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'a') as ts.JsxAttribute | undefined;
      const who = a?.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression?.getText(sf) ?? '' : '';
      let box: ts.Node | undefined = ts.isJsxOpeningElement(n) ? n.parent.parent : n.parent;
      while (box && !ts.isJsxElement(box) && !ts.isJsxFragment(box)) box = box.parent;
      let fn: ts.Node | undefined = n.parent;
      while (fn && !isFn(fn)) fn = fn.parent;
      out.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, who, box: box?.getText(sf) ?? '', ...(fn ? { fn: { name: nameOf(fn, sf), text: fn.getText(sf) } } : {}), fns });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The place draws what `re` finds: its function does, or a function of the file that draws it does. */
function draws(p: Place, re: RegExp): boolean {
  if (!p.fn) return false;
  if (re.test(p.fn.text)) return true;
  const name = p.fn.name;
  return !!name && p.fns.some((f) => f.name !== name && new RegExp(`<${name}\\b`).test(f.text) && re.test(f.text));
}
const leads = (p: Place) => draws(p, LEADS);

/** What says an ask's task is its host's own word (approval-marks.tsx HostWordLine), itself or through a body that draws it. */
const HOST_WORD = /<HostWordLine\b|<ApprovalBody\b|<ApprovalContextRows\b/;
/** Places with Approve that do not say it yet (docs/reference/approvals.md "The card says it": not built yet). */
const HOST_WORD_NOT_BUILT = ['web/src/components/actions/ActionNeeded.tsx', 'web/src/popout/ExtApprovals.tsx', 'web/src/popout/PopoutExtTasks.tsx'];

describe('every place with Approve leads with the summary', () => {
  const web = files('web/src', /\.tsx?$/);

  it('on the web, a page answers only through ApprovalButtons (and its "stop asking me" twin)', () => {
    const answers = /\b(?:decideApproval|approveAndStopAsking|answerApproval)\(/;
    const callers = web.filter((f) => answers.test(read(f)) && !/^web\/src\/(?:components\/approvals\/(?:approvals-store|ApprovalPrompts)\.tsx?|api\/approvals\.ts)$/.test(f));
    expect(callers, 'a page that answers an approval without ApprovalButtons').toEqual([]);
    // In ApprovalPrompts only the buttons themselves answer.
    const sf = ts.createSourceFile('p.tsx', read('web/src/components/approvals/ApprovalPrompts.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const where: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && answers.test(`${n.expression.getText(sf)}(`)) {
        let fn: ts.Node | undefined = n.parent;
        while (fn && !isFn(fn) || (fn && !nameOf(fn, sf))) fn = fn!.parent;
        where.push(fn ? nameOf(fn, sf) : '');
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect([...new Set(where)].sort()).toEqual(['ApprovalButtons', 'StopAsking']);
  });

  it('on the web, each Approve leads with the summary, with no raw request line beside it', () => {
    const places = web.filter((f) => f.endsWith('.tsx') && /<ApprovalButtons\b/.test(read(f))).flatMap(placesIn);
    // Home's card (whole, and made smaller to its line), the dialog and a thread's card
    // (ApprovalBody), the browser panel and its popup, its Tasks view, a task's Action needed card.
    expect(places.length).toBeGreaterThanOrEqual(5);
    expect(places.filter((p) => !p.who), 'an Approve whose request is not named').toEqual([]);
    const without = places.filter((p) => !leads(p)).map((p) => `${p.file}:${p.line}`);
    expect(without, 'an Approve that does not lead with the summary').toEqual([]);
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const raw = places.filter((p) => new RegExp(`\\{\\s*${esc(p.who)}\\.what\\s*\\}`).test(p.box)).map((p) => `${p.file}:${p.line}`);
    expect(raw, 'an Approve with the request\'s raw line drawn beside it').toEqual([]);
  });

  it('on the web, each Approve says when its task is its host\'s word, but the places not built yet', () => {
    // 2026-12-15, the design he agreed to: the line under who asks wherever Approve stands; a
    // task's Action needed card and the browser panel are left for later, named here.
    const places = web.filter((f) => f.endsWith('.tsx') && /<ApprovalButtons\b/.test(read(f))).flatMap(placesIn);
    const without = [...new Set(places.filter((p) => !draws(p, HOST_WORD)).map((p) => p.file))].sort();
    expect(without, 'an Approve that does not say its task is its host\'s word').toEqual([...HOST_WORD_NOT_BUILT].sort());
  });

  it('on the phone: each view that answers says the lead and the lines under it', () => {
    const answering = files('ios-native/Walnut/Views', /\.swift$/).filter((f) => /\bcenter\.answer\(|ApprovalCenter\.shared\.answer\(/.test(read(f)));
    // The approval sheet and a thread's card.
    expect(answering.length).toBeGreaterThanOrEqual(2);
    const without = answering.filter((f) => { const s = read(f); return !/\.lead\b/.test(s) || !/\bunderLead\b|\blead\.why\b/.test(s); });
    expect(without, 'a phone view with Approve that does not lead with the summary').toEqual([]);
    // A task's Action needed line opens the sheet (Review): it says the sheet's lead too.
    expect(read('ios-native/Walnut/Views/Tasks/ActionNeededView.swift')).toMatch(/ActionNeededModel\.lineWords\(item, approval:/);
  });
});
