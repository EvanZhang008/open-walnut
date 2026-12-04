/**
 * The main Walnut's words in Settings > Remote Hosts and on the old machine's standby page name the main agent by its
 * shown name, the CEO, never by the retired "Main" (tests/web/quick-question-name-guard.test.ts holds the app-wide
 * patterns; this one holds every visible "Main" of the leader's own copy, so a new sentence like "it runs Main" fails
 * here). "Main Walnut" is the name of the leader itself and stays.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '../..');

function files(dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    return entry.isDirectory() ? files(rel) : /\.(ts|tsx)$/.test(entry.name) ? [rel] : [];
  });
}

/** Where the leader's visible words are made: the page's components and models, and the server's own pages and views. */
const SOURCES = [
  ...files('web/src/components/settings/sections/leader'),
  'src/core/leader/switch/standby-page.ts',
  'src/core/leader/switch/standby-switch.ts',
  'src/core/leader/switch/hosts-view.ts',
  'src/core/leader/switch/watch-view.ts',
  'src/core/leader/switch/switch-plan.ts',
];

describe('the leader copy names the CEO', () => {
  it('no string of the leader copy says Main except as the main Walnut', () => {
    const found: string[] = [];
    for (const file of SOURCES) {
      const text = readFileSync(path.join(root, file), 'utf8');
      if (!/\bMain\b/.test(text)) continue;
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node: ts.Node): void => {
        const words = ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
        if (words && /\bMain\b(?! Walnut)/.test(node.text)) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} ${node.text.trim().slice(0, 80)}`);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(found, 'Say "the CEO" for the main agent; "Main Walnut" is the leader').toEqual([]);
  });
});
