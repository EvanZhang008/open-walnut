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
  'hooks/useDraft.ts': 'local',
  'hooks/useQueuedEditRescue.ts': 'local',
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
      if (how === 'kept') expect(files.find((x) => x.f === f)!.src, f).toMatch(/\b(?:keepSaving|keepSavingOver|saveLeftText|flushRawNote)\(/);
    }
    expect(files.find((x) => x.f === 'components/notes/raw-note-flush.ts')!.src).toMatch(/keepSaving\(/);
    expect(files.find((x) => x.f === 'components/notes/departed-note-save.ts')!.src).toMatch(/keepSaving\(/);
  });

  // The rule of components/notes/unsaved-words.ts: another version of an open note comes in through
  // `takeIn` alone, which merges unsaved words into it. A new line that takes a version's hash is a
  // new way to lose them: send it through takeIn, or list it here with why nothing is unsaved then.
  it('an open note takes a newer version in one place', () => {
    const takes = (f: string) => [...files.find((x) => x.f === f)!.src.matchAll(/\bcontentHashRef\.current (?:\?\?)?= ([^;]+);/g)].map((m) => m[1]).sort();
    expect(takes('hooks/useNoteContent.ts')).toEqual([
      'UNREAD_HASH', // a note being made has someone's text: its save is refused, so merged
      'UNREAD_HASH', // a new note, and someone made it meanwhile: the same
      'UNREAD_HASH', // a note being made that may be there, by a read that was refused: the same
      'UNREAD_HASH', // a note being made whose first read failed half way: the same
      'contentHash', // the load of a note just opened
      'draft.hash ?? UNREAD_HASH', // held text shown, with its own version
      'left.hash', // text on its way shown, with its own version
      'left.hash', // the same taken back by a key: it may have become known since which version that is
      'left.hash', // the same, once the server said what became of a save of the page that is gone
      'null', 'null', // another note opens; a note that is not there
      'null', // a note being made goes to another name: what was said of the note that has this one is not of it
      'r.contentHash', // the file just made for a new note, read back empty: what is typed stays in the editor
      'r.contentHash', // the save before a delete
      'saved.contentHash', // this editor's own save
      'theirs.contentHash', // takeIn
    ]);
    expect(takes('hooks/useGlobalNotes.ts')).toEqual([
      'newHash', // this editor's own save
      't.hash', // text held or on its way shown, with its own version
      'theirs.contentHash', // takeIn
    ]);
  });

  // The shared editor skips one change of its `content` after an edit of the person's (NotesEditor
  // isSourceRef). Text from anywhere else that only went into the state was therefore taken as the base
  // of the next save and never shown, and the next key saved the old text over it. It goes through the
  // hook's one function that puts it in the live editor too.
  it('text from outside the editor is shown in the live editor, not only in the state', () => {
    for (const [f, show, own] of [
      ['hooks/useNoteContent.ts', 'showBody', ['editorMd']], // what this editor's save just wrote
      ['hooks/useGlobalNotes.ts', 'showBody', ['md', 'md', 'md', 'md']], // as above; held as typed; the closed editor's own text, twice
      ['hooks/useFieldContent.ts', 'show', ['md']], // what this editor's save just wrote
    ] as const) {
      const src = files.find((x) => x.f === f)!.src;
      const helper = new RegExp(`const ${show} = \\((?:body|text): [^)]*\\)(?:: void)? => \\{\\n(?:.*\\n)*?  \\};\\n`).exec(src)?.[0] ?? '';
      expect(helper, `${f}: ${show}`).toMatch(/showInEditor\(\w+, \w+\);\n    setContent\(\w+\);/);
      const rest = src.replace(helper, '').split('\n').filter((l) => !/^\s*(?:\/\/|\*)/.test(l)).join('\n');
      const states = [...rest.matchAll(/\bsetContent\(([^;]*)\);/g)].map((m) => m[1]).filter((a) => a !== 'null').sort();
      expect(states, `${f}: pass outside text to ${show}; list only the editor's own text here`).toEqual([...own]);
    }
  });

  // A save that names no version goes over whatever another writer (an agent, another window) wrote since
  // the text was read, and nobody is told. Every save of a person's text names the text it was made from:
  // a hash as an argument of the save, or `expectedHash` in the body it sends.
  it('a save of a person\'s text names the version it was made from', () => {
    const code = files.map(({ f, src }) => ({ f, src: src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '') }));
    const args = (src: string, from: number): string => {
      let depth = 1;
      let i = from;
      for (; depth > 0 && i < src.length; i++) depth += '({['.includes(src[i]!) ? 1 : ')}]'.includes(src[i]!) ? -1 : 0;
      return src.slice(from, i - 1);
    };
    const calls = (re: RegExp) => code.flatMap(({ f, src }) => [...src.matchAll(re)].map((m) => ({ f, args: args(src, m.index + m[0].length) })));
    // The saves an editor makes, and the two hooks and the sender that carry them.
    const saves = calls(/(?<!function |\.)\b(?:saveNoteContent|saveGlobalNotes|saveMemory|saveGlobalMemory|saveUserMemory|saveTaskText|useFieldContent|keepSavingOver)(?:<[^(]*>)?\(/g)
      .filter(({ args: a }) => !/^\s*\w+: /.test(a)); // a declaration
    expect(saves.length).toBeGreaterThan(12);
    expect(saves.filter(({ args: a }) => !/hash/i.test(a)), 'pass the hash of the text the edit was made from').toEqual([]);
    // A session's note is a field of its patch, and a new text route is a PUT or PATCH of `content`.
    const bodies = [...calls(/\bupdateSession\(/g).filter(({ args: a }) => /\bhuman_note\b/.test(a)), ...calls(/\bapi(?:Put|Patch)(?:<[^(]*>)?\(/g).filter(({ args: a }) => /\{ content\b/.test(a))];
    expect(bodies.length).toBeGreaterThan(4);
    expect(bodies.filter(({ args: a }) => !/\bexpectedHash\b/.test(a)), 'send expectedHash (src/core/text-version.ts)').toEqual([]);
    // keepSaving itself knows no version: only these use it, each with the hash in the save it is given.
    expect([...new Set(calls(/\bkeepSaving(?:<[^(]*>)?\(/g).map(({ f }) => f))].sort(), 'use keepSavingOver').toEqual([
      'api/keep-saving.ts', 'components/notes/departed-note-save.ts', 'components/notes/raw-note-flush.ts',
    ]);
  });

  // The server's side of the same class: an app names the version, so every route that saves one of these
  // texts hands it on. 2026-12-24: the /api/v1 routes the phone uses took none, and wrote over an agent's text.
  it('every route that saves one of these texts takes the version', () => {
    const dir = path.resolve(ROOT, '../../src/web/routes');
    const saves = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).flatMap((f) => {
      const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
      return [...src.matchAll(/\b(updateNote|updateDescription|updateSummary|patchSession|compareAndSetNote)\((?!\))(.*)$/gm)].map((m) => ({ f, call: m[1]!, args: m[2]! }));
    });
    expect(saves.length).toBeGreaterThan(8);
    // A session patch goes whole (its body, or the patch with its version), and the core judges it.
    const unversioned = saves.filter(({ args }) => !/\bexpectedHash\b|\bversioned\b|\breq\.body\b/.test(args));
    expect(unversioned, 'pass expectedHash (src/core/text-version.ts) and answer its 409 with serverContent').toEqual([]);
    // A patch kept for the Mac names the note it was made from (src/core/sessions/kept-session-patch.ts).
    const kept = ['../routes/session-lifecycle-v1.ts', '../../core/session-channel/companion-host-ops.ts']
      .flatMap((f) => [...fs.readFileSync(path.resolve(dir, f), 'utf8').matchAll(/\bkeepSessionPatch\((.*)$/gm)].map((m) => m[1]!));
    expect(kept.length).toBe(2);
    expect(kept.filter((a) => !/\bexpectedHash\b/.test(a))).toEqual([]);
  });

  it('a kept one swallows no failure of a save', () => {
    for (const [f, how] of Object.entries(KNOWN)) {
      if (how !== 'kept') continue;
      expect(files.find((x) => x.f === f)!.src, f).not.toMatch(/\b(?:save|update)\w*\([^;]*\)\s*\.catch\(\(\) => (?:\{\s*\}|undefined)\)/);
    }
  });
});
