/**
 * The page the line anchor's unit tests run on (line-anchor-door-in-chase.test.ts,
 * line-anchor-settled.test.ts): reader-anchor-model.ts's chat, with the text layout the line anchor
 * reads. Each paragraph of that chat is one line, so a Range over its text is the paragraph's box,
 * and the TreeWalker honours its filter as the DOM does (linkedom's ignores it).
 */
import { installPage } from './reader-anchor-model';

class LineRange {
  node: Node | null = null;
  setStart(n: Node) { this.node = n; }
  setEnd() {}
  selectNodeContents(n: Node) { this.node = n; }
  getClientRects() { return [this.getBoundingClientRect()]; }
  getBoundingClientRect() { return (this.node!.parentElement as HTMLElement).getBoundingClientRect(); }
}

const NodeFilter = { SHOW_ELEMENT: 0x1, SHOW_TEXT: 0x4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
type Filter = { acceptNode(n: Node): number };
function treeWalker(root: Node, show: number, filter?: Filter) {
  const out: Node[] = [];
  const visit = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      const shown = (c.nodeType === 1 && show & NodeFilter.SHOW_ELEMENT) || (c.nodeType === 3 && show & NodeFilter.SHOW_TEXT);
      const verdict = !shown ? NodeFilter.FILTER_SKIP : filter ? filter.acceptNode(c) : NodeFilter.FILTER_ACCEPT;
      if (verdict === NodeFilter.FILTER_ACCEPT) out.push(c);
      if (verdict !== NodeFilter.FILTER_REJECT) visit(c);
    }
  };
  visit(root);
  let i = 0;
  return { nextNode: () => out[i++] ?? null };
}

/** Where `b` is from `a` in the document, as the DOM answers it (linkedom answers "preceding" for
 *  a text node and any other node, wherever it is). */
function position(this: Node, b: Node): number {
  if (this === b) return 0;
  const chain = (n: Node) => { const out: Node[] = []; for (let x: Node | null = n; x; x = x.parentNode) out.unshift(x); return out; };
  const ca = chain(this);
  const cb = chain(b);
  if (ca[0] !== cb[0]) return 0x01 | 0x20;
  let i = 0;
  while (i < ca.length && i < cb.length && ca[i] === cb[i]) i++;
  if (i === ca.length) return 0x10 | 0x04; // b inside this: contained by, following
  if (i === cb.length) return 0x08 | 0x02; // this inside b: contains, preceding
  const kids = Array.from(ca[i - 1]!.childNodes);
  return kids.indexOf(ca[i] as ChildNode) < kids.indexOf(cb[i] as ChildNode) ? 0x04 : 0x02;
}

/** installPage, and the text layout the line anchor reads. */
export function installLineAnchorPage(): void {
  installPage();
  const w = window as unknown as { Node: typeof Node };
  Object.assign(w.Node.prototype, { compareDocumentPosition: position });
  Object.assign(globalThis, { Node: Object.assign(w.Node, { DOCUMENT_POSITION_PRECEDING: 0x02, DOCUMENT_POSITION_FOLLOWING: 0x04 }), NodeFilter });
  Object.assign(document, { createRange: () => new LineRange(), createTreeWalker: treeWalker });
}
