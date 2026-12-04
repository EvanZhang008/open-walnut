/**
 * The editor build Walnut ships still takes every edit web/excalidraw-edits.ts makes (the list
 * wrap, the cache canvas reuse): each edit's text is in its file exactly once, and the edited
 * files say what the edit adds. An editor upgrade that changes a line fails here (and stops the
 * build) instead of dropping an edit quietly.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { applyEdits, editFile, editorDir, EDITOR_PACKAGE } from '../../web/excalidraw-edits';
import { LIST_WRAP_EDITS } from '../../web/excalidraw-list-wrap';
import { CANVAS_REUSE_EDITS } from '../../web/excalidraw-canvas-reuse';
import { WRAP_HOOK } from '../../web/src/components/drawing/text-lists';

const ALL = [...LIST_WRAP_EDITS, ...CANVAS_REUSE_EDITS];
const BUILDS = ['dist/dev/chunk-4FTI6OG3.js', 'dist/prod/chunk-K2UTITRG.js'];
const read = (file: string) => fs.readFileSync(path.join(editorDir(), file), 'utf8');
const edited = (file: string) => applyEdits(read(file), `/${EDITOR_PACKAGE}/${file}`, ALL)!;

describe('the pinned editor takes every edit', () => {
  it('is the pinned editor the edits were made for', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../web/package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(manifest.dependencies['@excalidraw/excalidraw']).toBe('0.18.1');
    const installed = JSON.parse(fs.readFileSync(path.join(editorDir(), 'package.json'), 'utf8')) as { version: string };
    expect(installed.version).toBe('0.18.1');
  });

  it.each(ALL.map((e, i) => [`${i} ${e.file}`, e] as const))('edit %s finds its text once', (_name, edit) => {
    const code = read(edit.file);
    const out = editFile(code, edit);
    expect('error' in out ? out.error : '').toBe('');
    if ('code' in out) expect(out.code.length - code.length).toBe(edit.to.length - edit.from.length);
  });

  it.each(BUILDS)('%s takes its edits together, in order', (file) => {
    expect(() => edited(file)).not.toThrow();
  });

  it('the list wrap asks its hook in both builds', () => {
    for (const file of BUILDS) expect(edited(file)).toContain(`globalThis.${WRAP_HOOK}(`);
  });

  it('a shape drawn again reuses its canvas in both builds: no cache entry dropped, no new canvas while one is held', () => {
    for (const file of BUILDS) {
      const code = edited(file);
      // The editor dropped a shape's cache entry (and with it the canvas) when its shape changed.
      expect(code).not.toMatch(/elementWithCanvasCache\.delete\(|Jo\.delete\(/);
      expect(code).toContain('walnutStale');
      // The generator takes the held canvas first, and a new one only when there is none.
      expect(code).toMatch(/__walnutReuse\s*\?\.\s*canvas\s*\?\?\s*document\.createElement\("canvas"\)/);
    }
    // Every canvas the generator makes, in the readable build: the shape's (reused) and the
    // arrow label's (only for an arrow with a label). A new canvas in it fails here.
    const dev = edited('dist/dev/chunk-4FTI6OG3.js');
    const start = dev.indexOf('var generateElementCanvas = ');
    const body = dev.slice(start, dev.indexOf('\nvar ', start + 1));
    const made = body.match(/document\.createElement\("canvas"\)/g) ?? [];
    expect(made.length).toBe(2);
    expect(body).toContain('isArrowElement(element) && boundTextElement ? (__walnutReuse');
  });

  it('refuses a build whose text changed or repeats', () => {
    expect(editFile('nothing here', ALL[0])).toHaveProperty('error');
    expect(editFile(`${ALL[0].from}\n${ALL[0].from}`, ALL[0])).toHaveProperty('error');
    expect(() => applyEdits('nothing here', `/${EDITOR_PACKAGE}/${CANVAS_REUSE_EDITS[0].file}`, CANVAS_REUSE_EDITS)).toThrow(/an editor upgrade/);
  });
});
