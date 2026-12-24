import ts from 'typescript';

/**
 * The code without its comments, read by the TypeScript parser: a `/*` or `//` inside a string, a
 * template, a regex or JSX text (a route such as '/apps/:appId/*', an apostrophe in a label) opens
 * none. Strings and templates stay (a stylesheet held in a template is code that makes boxes).
 */
export function stripComments(raw: string, file = 'x.tsx'): string {
  const src = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, false, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const ranges = new Map<number, number>();
  const add = (rs: readonly ts.CommentRange[] | undefined) => { for (const r of rs ?? []) ranges.set(r.pos, r.end); };
  const visit = (node: ts.Node) => {
    add(ts.getLeadingCommentRanges(raw, node.pos));
    add(ts.getTrailingCommentRanges(raw, node.end));
    node.forEachChild(visit);
  };
  visit(src);
  add(ts.getLeadingCommentRanges(raw, src.endOfFileToken.pos));
  let out = '';
  let at = 0;
  for (const [pos, end] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (pos < at) continue;
    out += raw.slice(at, pos) + raw.slice(pos, end).replace(/[^\n]/g, ' ');
    at = end;
  }
  return out + raw.slice(at);
}
