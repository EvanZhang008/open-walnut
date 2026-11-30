/**
 * The editor build Walnut ships still takes the list wrap (web/excalidraw-list-wrap.ts): each of
 * its files holds the one wrapText line the plugin edits, exactly once, and the edited line asks
 * the hook. An editor upgrade that changes the line fails here (and stops the build) instead of
 * dropping the hanging indent of list items quietly.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EDITS, editFile, editorDir } from '../../web/excalidraw-list-wrap';
import { WRAP_HOOK } from '../../web/src/components/drawing/text-lists';

describe('the editor takes the list wrap', () => {
  it('is the pinned editor the edits were made for', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../web/package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(manifest.dependencies['@excalidraw/excalidraw']).toBe('0.18.1');
    const installed = JSON.parse(fs.readFileSync(path.join(editorDir(), 'package.json'), 'utf8')) as { version: string };
    expect(installed.version).toBe('0.18.1');
  });

  it.each(EDITS.map((e) => [e.file, e] as const))('%s holds its wrapText line once, and the edit asks the hook', (_file, edit) => {
    const code = fs.readFileSync(path.join(editorDir(), edit.file), 'utf8');
    const out = editFile(code, edit);
    expect('error' in out ? out.error : '').toBe('');
    if ('code' in out) {
      expect(out.code).toContain(`globalThis.${WRAP_HOOK}(`);
      expect(out.code.length - code.length).toBe(edit.to.length - edit.from.length);
    }
  });

  it('refuses a build whose line changed', () => {
    expect(editFile('nothing here', EDITS[0])).toHaveProperty('error');
    expect(editFile(`${EDITS[0].from}\n${EDITS[0].from}`, EDITS[0])).toHaveProperty('error');
  });
});
