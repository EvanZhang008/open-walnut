/**
 * The class: the last save of a text goes out as its editor closes (an effect's cleanup), its
 * failure is swallowed, and nothing holds the words any more. With a restart every 15 minutes
 * (2026-12-23) that is a loss, not a corner case. Such a save goes through keepSaving
 * (web/src/api/keep-saving.ts) or a function built on it.
 *
 * Every effect cleanup in web/src that saves or flushes is listed here with how its text is kept.
 * A new one fails until it is classified:
 *   kept     : ends in keepSaving, itself or one call away
 *   local    : writes to this page's memory or browser storage, not over the network
 *   settings : a settings value through the settings autosave (its failure is still swallowed: not
 *              covered by this rule yet)
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../web/src');
const KNOWN: Record<string, 'kept' | 'local' | 'settings'> = {
  'hooks/useNoteContent.ts': 'kept',
  'hooks/useGlobalNotes.ts': 'kept',
  'hooks/useFieldContent.ts': 'kept',
  'components/sessions/SessionNotes.tsx': 'kept',
  'components/notes/MarkdownEditorPanel.tsx': 'kept',
  'components/chat/ChatInput.tsx': 'local',
  'components/chat/RichBlocks.tsx': 'local',
  'components/common/FileContentView.tsx': 'local',
  'components/common/preview-frame.ts': 'local',
  'components/common/use-file-reading-place.ts': 'local',
  'utils/flash-probe.ts': 'local',
  'components/settings/sections/SttSection.tsx': 'settings',
  'components/settings/sections/AdvancedSection.tsx': 'settings',
  'components/settings/inputs/useSettingsAutoSave.ts': 'settings',
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

/** The body of each `return () => { ... }` in `src`. */
function cleanups(src: string): string[] {
  return [...src.matchAll(/return \(\) => \{/g)].map((m) => {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; depth > 0 && i < src.length; i++) depth += src[i] === '{' ? 1 : src[i] === '}' ? -1 : 0;
    return src.slice(m.index + m[0].length, i);
  });
}

const SAVES = /\b(?:save|persist|flush|keepSaving|update(?:Session|Note|Description|Task))\w*(?:\.current)?(?:\?\.)?\(/;

describe('the last save of a text is kept until the server has it', () => {
  const files = sources(ROOT).map((f) => ({ f: path.relative(ROOT, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));

  it('every effect cleanup that saves is classified', () => {
    const saving = files.filter(({ src }) => cleanups(src).some((body) => SAVES.test(body))).map(({ f }) => f).sort();
    expect(saving).toEqual(Object.keys(KNOWN).sort());
  });

  it('a kept one uses keepSaving, or a save built on it', () => {
    for (const [f, how] of Object.entries(KNOWN)) {
      if (how === 'kept') expect(files.find((x) => x.f === f)!.src, f).toMatch(/\b(?:keepSaving|saveDepartedNote|flushRawNote)\(/);
    }
    expect(files.find((x) => x.f === 'components/notes/raw-note-flush.ts')!.src).toMatch(/keepSaving\(/);
    expect(files.find((x) => x.f === 'components/notes/departed-note-save.ts')!.src).toMatch(/keepSaving\(/);
  });

  it('a kept one swallows no failure of a save', () => {
    for (const [f, how] of Object.entries(KNOWN)) {
      if (how !== 'kept') continue;
      expect(files.find((x) => x.f === f)!.src, f).not.toMatch(/\b(?:save|update)\w*\([^;]*\)\s*\.catch\(\(\) => (?:\{\s*\}|undefined)\)/);
    }
  });
});
