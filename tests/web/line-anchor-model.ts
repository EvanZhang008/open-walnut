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

/** installPage, and the text layout the line anchor reads. */
export function installLineAnchorPage(): void {
  installPage();
  const w = window as unknown as { Node: typeof Node };
  Object.assign(globalThis, { Node: w.Node, NodeFilter });
  Object.assign(document, { createRange: () => new LineRange(), createTreeWalker: treeWalker });
}
