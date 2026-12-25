/**
 * A modal dialog takes the keyboard when it opens and gives it back when it closes.
 *
 * 2026-12-25, the UI audit, a probe of dialogs on the browser tests' own page: the routine form
 * opened with the keyboard still on the key behind it; a picture opened large left it on the page,
 * where ten Tabs walked the chat under the picture; and three dialogs of three closed with the
 * keyboard on nothing. Fifty dialogs share `useModalOverlay` (Escape and the scroll lock), so the
 * keyboard is part of that hook now: into the dialog that opened, back to what had it on close, and
 * Tab kept inside while it is open (the walk of utils/dialog-tab.ts, which `useDialogFocus` calls too).
 *
 * What this reads:
 * 1. The two decisions of the hook, on plain objects (no DOM): where the keyboard goes on open
 *    and where it goes on close. The hook itself, mounted in a page: modal-keyboard-render.test.ts.
 * 2. Every component in web/src that draws a modal (`aria-modal` that is not the word "false")
 *    calls one of the two hooks. A new modal that brings its own keys fails here. The ones that
 *    still do are listed; the list only gets shorter.
 * 3. Every component that calls `useModalOverlay` marks its panel (`aria-modal`), or the hook
 *    finds no panel to give the keyboard to. The ones that do not yet are listed the same way.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { modalFocusBack, modalFocusTarget } from '../../web/src/hooks/useModalOverlay';

const WEB_SRC = path.resolve(__dirname, '../../web/src');

interface FakeEl { tagName: string; type?: string; isContentEditable?: boolean; isConnected: boolean; kids: FakeEl[]; contains(o: unknown): boolean }
function el(tagName: string, extra: Partial<FakeEl> = {}, kids: FakeEl[] = []): FakeEl {
  const me: FakeEl = {
    tagName, isConnected: true, kids,
    contains: (o) => o === me || kids.some((k) => k.contains(o)),
    ...extra,
  };
  return me;
}
const asEl = (e: FakeEl | null) => e as unknown as Element | null;

describe('where the keyboard goes when a dialog opens', () => {
  const field = el('INPUT', { type: 'text' });
  const under = el('DIV', {}, [field]);
  const ownField = el('INPUT', { type: 'text' });
  const opened = el('DIV', {}, [ownField]);
  const none = new Set<unknown>();

  it('into the dialog that opened, from the key that opened it or from nothing', () => {
    expect(modalFocusTarget(asEl(el('BUTTON')), [opened], none)).toBe(opened);
    expect(modalFocusTarget(asEl(el('BODY')), [opened], none)).toBe(opened);
    expect(modalFocusTarget(null, [opened], none)).toBe(opened);
  });

  it('out of a dialog under it: a dialog opened from a dialog takes the keyboard', () => {
    expect(modalFocusTarget(asEl(field), [under, opened], new Set([under]))).toBe(opened);
    expect(modalFocusTarget(asEl(under), [under, opened], new Set([under]))).toBe(opened);
  });

  it('out of a field of the page: the person opened a dialog, their keys go to it', () => {
    expect(modalFocusTarget(asEl(el('TEXTAREA')), [opened], none)).toBe(opened);
    expect(modalFocusTarget(asEl(el('DIV', { isContentEditable: true })), [opened], none)).toBe(opened);
  });

  it('stays where it is when the dialog that opened already holds it', () => {
    expect(modalFocusTarget(asEl(ownField), [under, opened], new Set([under]))).toBeNull();
    expect(modalFocusTarget(asEl(opened), [opened], none)).toBeNull();
  });

  it('goes nowhere when the dialog that opened marks no panel: never into one that was there before', () => {
    expect(modalFocusTarget(asEl(el('BUTTON')), [], none)).toBeNull();
    expect(modalFocusTarget(asEl(el('BUTTON')), [under], new Set([under]))).toBeNull();
    expect(modalFocusTarget(asEl(el('BODY')), [under], new Set([under]))).toBeNull();
  });
});

describe('where the keyboard goes when a dialog closes', () => {
  const body = el('BODY');
  const opener = el('BUTTON');

  it('back to what had it, when the close left it on nothing', () => {
    expect(modalFocusBack(body, body, opener)).toBe(opener);
    expect(modalFocusBack(null, body, opener)).toBe(opener);
    expect(modalFocusBack(el('BUTTON', { isConnected: false }), body, opener)).toBe(opener);
  });

  it('nowhere when the close put it somewhere on purpose', () => {
    expect(modalFocusBack(el('INPUT', { type: 'text' }), body, opener)).toBeNull();
  });

  it('nowhere when what had it is gone, or was nothing', () => {
    expect(modalFocusBack(body, body, el('BUTTON', { isConnected: false }))).toBeNull();
    expect(modalFocusBack(body, body, null)).toBeNull();
    expect(modalFocusBack(body, body, body)).toBeNull();
  });
});

/** Modals that still bring their own keys: `file` (from web/src) and what it does today. */
const TO_CONVERT: Record<string, string> = {
  'components/chat/AskWalnutDrawer.tsx': 'the Ask Walnut drawer: its own Escape and search field',
  'components/common/PhoneConfirmSheet.tsx': 'the phone\'s confirm sheet: its own keys',
  'components/inbox/ItemTaskSelector.tsx': 'the letter\'s task chooser: a popover layer (useOverlayLayer) named a modal',
  'components/layout/Sidebar.tsx': 'the phone\'s navigation drawer: modal only on a phone, its own Escape',
  'components/org/OrgNodeEditor.tsx': 'the Org chart\'s node form: its own key handler on the form',
  'components/tasks/HomeBoardSheet.tsx': 'the Home board sheet: its own keys',
  'components/tasks/QuickTaskComposer.tsx': 'the quick task composer: its own field and Escape',
};

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tsxFiles(full));
    else if (e.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/** `file` of every component that draws a modal without one of the two hooks. */
export function modalsWithOwnKeys(files: [string, string][]): string[] {
  const out: string[] = [];
  for (const [rel, text] of files) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const modal = [...code.matchAll(/aria-modal\s*=\s*(\{[^}]*\}|"[^"]*"|'[^']*')/g)].some((m) => !/^["']false["']$/.test(m[1]));
    if (!modal) continue;
    if (/\buse(?:ModalOverlay|DialogFocus)\(/.test(code)) continue;
    out.push(rel);
  }
  return out.sort();
}

/**
 * Callers of `useModalOverlay` whose panel carries no `aria-modal`: the hook finds no panel there,
 * so the keyboard stays where it was when they open and Tab can leave them (as before 2026-12-25).
 * `file` and what it draws.
 */
const NO_PANEL_MARK: Record<string, string> = {
  'components/common/FileViewer.tsx': 'the file viewer',
  'components/common/SttDiffModal.tsx': 'the dictation compare view',
  'components/sessions/BackgroundTasksPanel.tsx': 'a session\'s background tasks panel',
  'components/sessions/SessionPanel.tsx': 'a session\'s plan view',
  'components/sessions/SessionRawView.tsx': 'a session\'s raw view',
  'components/sessions/SessionTerminal.tsx': 'a session\'s terminal',
  'components/sessions/WorkflowTranscriptModal.tsx': 'a workflow\'s transcript view',
  'components/tasks/TaskDetailModal.tsx': 'the task detail view',
};

/** `file` of every component that calls `useModalOverlay` and marks no panel for it. */
export function overlaysWithoutPanel(files: [string, string][]): string[] {
  const out: string[] = [];
  for (const [rel, text] of files) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (!/\buseModalOverlay\(/.test(code)) continue;
    const marked = [...code.matchAll(/aria-modal\s*=\s*(\{[^}]*\}|"[^"]*"|'[^']*')/g)].some((m) => !/^["']false["']$/.test(m[1]));
    if (marked || /\buseDialogFocus\(/.test(code)) continue;
    out.push(rel);
  }
  return out.sort();
}

describe('every modal gets its keyboard from the shared hooks', () => {
  it('the scan finds a modal with its own keys, and passes one that calls a hook', () => {
    expect(modalsWithOwnKeys([['a.tsx', '<div role="dialog" aria-modal="true" />']])).toEqual(['a.tsx']);
    expect(modalsWithOwnKeys([['a.tsx', '<div aria-modal={open ? true : undefined} />']])).toEqual(['a.tsx']);
    expect(modalsWithOwnKeys([['a.tsx', '<div role="dialog" aria-modal="false" />']])).toEqual([]);
    expect(modalsWithOwnKeys([['a.tsx', 'useModalOverlay(onClose);\n<div aria-modal="true" />']])).toEqual([]);
    expect(modalsWithOwnKeys([['a.tsx', 'useDialogFocus(panel, "x");\n<div aria-modal="true" />']])).toEqual([]);
    expect(modalsWithOwnKeys([['a.tsx', '// useModalOverlay(onClose)\n<div aria-modal="true" />']])).toEqual(['a.tsx']);
  });

  it('no modal outside the list brings its own keys, and the list names only modals that still do', () => {
    const files = tsxFiles(WEB_SRC).map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string]);
    expect(files.length).toBeGreaterThan(400);
    expect(modalsWithOwnKeys(files)).toEqual(Object.keys(TO_CONVERT).sort());
  });

  it('the second scan finds a caller that marks no panel, and passes one that does', () => {
    expect(overlaysWithoutPanel([['a.tsx', 'useModalOverlay(onClose);\n<div className="x" />']])).toEqual(['a.tsx']);
    expect(overlaysWithoutPanel([['a.tsx', 'useModalOverlay(onClose);\n<div aria-modal="false" />']])).toEqual(['a.tsx']);
    expect(overlaysWithoutPanel([['a.tsx', 'useModalOverlay(onClose);\n<div aria-modal="true" />']])).toEqual([]);
    expect(overlaysWithoutPanel([['a.tsx', 'useModalOverlay(onClose);\nuseDialogFocus(panel, "x");']])).toEqual([]);
    expect(overlaysWithoutPanel([['a.tsx', '<div aria-modal="true" />']])).toEqual([]);
  });

  it('no caller of the hook outside the list is without a panel mark, and the list names only ones that still are', () => {
    const files = tsxFiles(WEB_SRC).map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string]);
    expect(overlaysWithoutPanel(files)).toEqual(Object.keys(NO_PANEL_MARK).sort());
  });
});
