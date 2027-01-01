/**
 * Text saved as its editor closes, while the server restarts (2026-12-23): it is sent again until
 * the server is back, and nothing older or foreign takes its place meanwhile.
 *
 * The real hooks (useSessionNote, useFieldContent, useNoteContent, useChat) over linkedom; the
 * server is a fake that is down until `up`. Timers are faked: a plain restart is 10 s. The raw
 * view's cases mount the real MarkdownEditorPanel and RawMarkdownView, with a stand-in for the
 * rendered editor and for CodeMirror's drawn view (its state and transactions are the real ones).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { ApiError } from '../../web/src/api/api-error';
import { computeContentHashClient } from '../../web/src/utils/content-hash';
import { threeWayMerge } from '@open-walnut/three-way-merge';

const server = vi.hoisted(() => ({
  up: true,
  notes: new Map<string, string>(),
  created: new Map<string, string>(),
  sessionNotes: new Map<string, string>(),
  history: [] as Array<Record<string, unknown>>,
  events: new Map<string, (data: unknown) => void>(),
  /** The next create lands and its answer is lost. */
  loseCreate: false,
  /** The next save of a session note or a task's field lands and its answer is lost. */
  loseAnswer: false,
  /** Runs as each save of a note reaches the server: another writer who comes first every time. */
  beforeSave: null as null | ((path: string) => void),
  /** A status every save of a note is refused with, and how many reached the server. */
  answers: 0,
  saves: 0,
  /** Saves of a note wait for this. */
  hang: null as null | Promise<void>,
  /** How long a read of a note takes. */
  readMs: 0,
  /** The raw view on screen, and the rendered editors, newest last. */
  raw: null as null | { state: { doc: { toString(): string; length: number } }; dispatch: (spec: unknown) => void },
  editors: [] as Array<{ md: string; type: (md: string) => void }>,
  rpc: null as null | ((method: string, payload: { sendId?: string }) => Promise<unknown>),
}));
const hashOf = (s: string) => `h:${s}`;
const refused = async (status: number) => new (await import('../../web/src/api/api-error')).ApiError(status, `refused ${status}`);
const answer = () => { if (!server.up) throw new TypeError('Failed to fetch'); };

/** The server's version check of a session note and a task's field (src/core/text-version.ts); a text never written here is not judged. */
const judge = (now: string | undefined, next: string, expected: string | undefined) => {
  if (now === undefined || now === next || !expected || computeContentHashClient(now) === expected) return;
  throw new ApiError(409, 'changed elsewhere', { code: 'conflict', currentHash: computeContentHashClient(now), serverContent: now });
};

vi.mock('@/api/notes-v2', () => ({
  fetchNoteContent: async (p: string) => {
    if (server.readMs) await new Promise((r) => setTimeout(r, server.readMs));
    answer();
    const content = server.notes.get(p) ?? server.created.get(p);
    if (content == null) throw await refused(404);
    return { content, updatedAt: '2026-12-23T00:00:00.000Z', contentHash: hashOf(content) };
  },
  saveNoteContent: async (p: string, content: string, expected?: string) => {
    answer();
    server.beforeSave?.(p);
    const now = server.notes.get(p);
    if (server.hang) await server.hang;
    if (server.answers) throw await refused(server.answers);
    server.saves++;
    if (now?.includes('walnut_locked: 1')) throw await refused(423);
    if (expected && now == null) throw await refused(410);
    if (expected && hashOf(now!) !== expected) throw await refused(409);
    server.notes.set(p, content);
    return { updatedAt: '2026-12-23T00:00:01.000Z', contentHash: hashOf(content) };
  },
  noteSaveLanded: async () => { answer(); return { landed: false }; },
  createNote: async (p: string, content: string) => {
    answer();
    if (server.notes.has(p) || server.created.has(p)) throw await refused(409);
    server.created.set(p, `---\nid: made\n---\n${content}`);
    if (server.loseCreate) { server.loseCreate = false; throw new TypeError('Failed to fetch'); }
    return { path: p, contentHash: hashOf(content), updatedAt: '' };
  },
}));
vi.mock('@/api/notes', () => ({
  GLOBAL_NOTES_DOC_KEY: 'note\u0000global-notes',
  fetchGlobalNotes: async () => {
    if (server.readMs) await new Promise((r) => setTimeout(r, server.readMs));
    answer(); const content = server.notes.get('global-notes.md') ?? ''; return { content, contentHash: hashOf(content) }; },
  saveGlobalNotes: async (content: string, expected?: string) => {
    answer();
    server.beforeSave?.('global-notes.md');
    if (expected && hashOf(server.notes.get('global-notes.md') ?? '') !== expected) throw await refused(409);
    server.notes.set('global-notes.md', content); return { contentHash: hashOf(content) }; },
}));
vi.mock('@/api/sessions', () => ({
  updateSession: async (id: string, u: { human_note: string; expectedHash?: string }) => {
    answer();
    judge(server.sessionNotes.get(id), u.human_note, u.expectedHash);
    server.sessionNotes.set(id, u.human_note);
    if (server.loseAnswer) { server.loseAnswer = false; throw new TypeError('Failed to fetch'); }
    return {};
  },
}));
vi.mock('@/api/chat', () => ({
  fetchChatHistory: async () => { answer(); return { messages: server.history, pagination: { hasMore: false } }; },
  fetchChatStats: async () => ({}),
  clearChatHistory: async () => ({}),
  isToolResultError: () => false,
}));
vi.mock('@/api/image-upload', () => ({ buildImageRefsPayload: async () => ({}) }));
vi.mock('@/api/paste-spill', () => ({ spillOversizedText: async (t: string) => t }));
vi.mock('@/contexts/notifications', () => ({ useNotificationActions: () => ({ notify: () => {} }) }));
vi.mock('@/contexts/notifications/system-notice', () => ({ postSystemNotice: () => {} }));
vi.mock('@/utils/page-visibility', () => ({ runWhenVisible: (_k: string, fn: () => void) => fn() }));
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { server.events.set(name, fn); } }));
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {}, offEvent: () => {}, sendRpc: (method: string, payload: { sendId?: string }) => server.rpc!(method, payload) } }));
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
vi.mock('@/api/leader-presence', () => ({ leaderErrorMessage: () => null, leaderText: (t: string) => t }));
vi.mock('@/utils/markdown', () => ({ entityRefsToMarkdownLinks: (s: string) => s }));
vi.mock('@/components/notes/notes-content-preprocess', () => ({ normalizeForEditor: (s: string) => s }));
vi.mock('@/components/notes/editor-keep-source', async () => {
  const { settleRawText, waitingRawText } = await import('../../web/src/components/notes/unsaved-words');
  return { markdownKeepingSource: (ed: { md: string }, _seed: unknown, body?: string) => { if (body === undefined) settleRawText(ed as never); return body ?? ed.md; }, untouchedMarkdown: (_ed: unknown, seed: string) => seed, readable: (s: string) => s, setSource: () => {}, sourceOf: (_ed: unknown, written: string | null) => written, quickMarkdown: (ed: { md: string }) => ed.md, readAhead: () => {}, leavingMarkdown: (ed: { md: string }) => waitingRawText(ed as never) ?? ed.md, loadsAs: () => false, loadDocument: (_ed: unknown, body: string) => body };
});
// A stand-in editor's document is its text.
vi.mock('@/components/notes/outside-steps', () => ({ outsideSteps: (_s: unknown, body: string) => { const tr = { body, setMeta: () => tr }; return tr; } }));
vi.mock('@/hooks/usePhoneLayout', () => ({ isPhoneLayout: () => false, usePhoneLayout: () => false }));
vi.mock('@/stores/notes-corpus-store', () => ({ notesListCorpus: { recheck: () => {} }, renewListAfterScan: () => {}, useNotesListCorpus: () => [], useNoteTagsCorpus: () => [] }));
vi.mock('../../web/src/components/notes/NotesFormatToolbar', () => ({ NotesFormatToolbar: () => null }));
vi.mock('../../web/src/components/notes/BacklinksPanel', () => ({ BacklinksPanel: () => null }));
vi.mock('../../web/src/components/notes/NotesEditor', async () => {
  const { useEffect, useState } = await import('../../web/node_modules/react/index.js');
  type Props = { content: string; onDirty: (ed: unknown) => void; onEditorReady?: (ed: unknown) => void };
  const build = (md: string) => {
    const gone: Array<() => void> = [];
    const ed = {
      md, own: false, isDestroyed: false, props: null as unknown as Props,
      on: (_e: string, fn: () => void) => { gone.push(fn); },
      storage: { markdown: { getMarkdown: () => { if (ed.isDestroyed) throw new Error('destroyed'); return ed.md; } } },
      state: {}, view: { dispatch: (tr: { body: string }) => { ed.md = tr.body; } },
      commands: {
        setContent: (text: string, o: { emitUpdate: boolean }) => { ed.md = text; if (o.emitUpdate) { ed.own = true; ed.props.onDirty(ed); } },
      },
      type: (text: string) => ed.commands.setContent(text, { emitUpdate: true }),
      destroy: () => { gone.forEach((fn) => fn()); ed.isDestroyed = true; },
    };
    server.editors.push(ed);
    return ed;
  };
  return {
    NOTES_PLACEHOLDER: '',
    NotesEditor: (props: Props) => {
      const [ed] = useState(() => build(props.content));
      ed.props = props;
      useEffect(() => { ed.props.onEditorReady?.(ed); return () => { ed.props.onEditorReady?.(null); }; }, [ed]);
      // The real one skips the content change its own edit caused.
      useEffect(() => { if (ed.own) ed.own = false; else ed.md = props.content; }, [ed, props.content]);
      useEffect(() => () => { setTimeout(ed.destroy, 1); }, [ed]); // tiptap destroys a tick after the unmount
      return null;
    },
  };
});
vi.mock('@/utils/cm-search', () => ({ cmSearchExtension: () => [] }));
vi.mock('@/utils/cm-no-drag-edit', () => ({ cmNoDragEdits: () => [] }));
vi.mock('../../web/node_modules/@codemirror/view/dist/index.js', async (orig) => {
  const real = await orig<typeof import('../../web/node_modules/@codemirror/view/dist/index.js')>();
  type State = InstanceType<typeof real.EditorView>['state'];
  class View {
    static theme = () => [];
    static lineWrapping = [];
    static updateListener = real.EditorView.updateListener;
    state: State;
    constructor(o: { state: State }) { this.state = o.state; server.raw = this as never; }
    dispatch(spec: Parameters<State['update']>[0]) {
      const tr = this.state.update(spec);
      this.state = tr.state;
      for (const tell of this.state.facet(real.EditorView.updateListener)) tell({ docChanged: tr.docChanged, transactions: [tr], state: tr.state } as never);
    }
    focus() {}
    destroy() {}
  }
  return { ...real, EditorView: View };
});
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }));
vi.mock('../../web/src/components/common/LinkifiedText', () => ({ LinkifiedText: () => null }));
vi.mock('../../web/src/components/common/CollapsibleUrlEditor', () => ({ CollapsibleUrlEditor: () => null }));

const locked = vi.hoisted(() => ({ text: '', hash: 'h0', saves: 0, Refused: class extends Error { status = 409; code = 'conflict'; } }));
vi.mock('@/api/locked-notes', () => ({ lockedNotesApi: {
  read: async (path: string) => ({ content: locked.text, contentHash: locked.hash, updatedAt: 'now', path }),
  save: async (path: string, text: string, expected: string) => {
    if (expected !== locked.hash) throw new locked.Refused('stale');
    locked.text = text; locked.hash = `mine${++locked.saves}`;
    return { contentHash: locked.hash, updatedAt: 'now', path };
  },
} }));
vi.mock('@/api/vault', () => ({ VaultApiError: locked.Refused, isLockedError: () => false, onVaultSessionChange: () => () => {}, vaultSession: () => 'open' }));
vi.mock('@/api/vault-live', () => ({}));
vi.mock('@/components/passwords/with-passwords-unlock', () => ({ withPasswordsUnlock: (_sub: string, run: () => unknown) => run() }));

const { useSessionNote } = await import('../../web/src/components/sessions/SessionNotes');
const { useFieldContent } = await import('../../web/src/hooks/useFieldContent');
const { useLockedNoteEditor } = await import('../../web/src/components/notes/useLockedNoteEditor');
const { watchComposing } = await import('../../web/src/utils/until-composed');
const { useNoteContent } = await import('../../web/src/hooks/useNoteContent');
const { useGlobalNotes } = await import('../../web/src/hooks/useGlobalNotes');
const { useChat } = await import('../../web/src/hooks/useChat');
const { moveUnsavedText, saveDepartedNote, saveLeftText } = await import('../../web/src/components/notes/departed-note-save');
const { MarkdownEditorPanel } = await import('../../web/src/components/notes/MarkdownEditorPanel');
const { flushRawNote } = await import('../../web/src/components/notes/raw-note-flush');
const { forgetHeld, heldDraft, holdDepartedText, setHeld } = await import('../../web/src/hooks/useNoteGone');
const { KEEP_SAVING_LIMIT_MS, keepSaving } = await import('../../web/src/api/keep-saving');
const { WriteSuperseded } = await import('../../web/src/api/write-retry');
const { listUnsavedWork } = await import('../../web/src/utils/unsaved-work');
const { copiesLeft, copiesSettled, newPageForTests, setCopiesAdapterForTests } = await import('../../web/src/components/notes/unsaved-copies');
const { recoverUnsavedNotes, resetRecoverForTests } = await import('../../web/src/components/notes/recover-unsaved');
const { clearNoteContentCache, putCachedNote } = await import('../../web/src/stores/note-content-cache');

const RESTART_MS = 10_000;
const doc = () => (globalThis as unknown as { document: Document }).document;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** Mount a hook; `show` renders it with new arguments. */
function mount<A extends unknown[], R>(hook: (...args: A) => R) {
  const root = createRoot(doc().createElement('div'));
  const out = { current: null as unknown as R };
  const Probe = ({ args }: { args: A }) => { out.current = hook(...args); return null; };
  return {
    out,
    show: async (...args: A) => { await act(async () => { root.render(createElement(Probe as never, { args } as never)); }); await wait(0); },
    close: () => act(async () => { root.unmount(); }),
  };
}
const editor = (md: string) => ({ md, isDestroyed: false, on: () => {} });
/** A live editor the merge can show its text in. */
const liveEditor = (md: string) => {
  const ed = {
    md, isDestroyed: false, on: () => {},
    storage: { markdown: { getMarkdown: () => ed.md } },
    state: {},
    view: { dispatch: (tr: { body: string }) => { ed.md = tr.body; } },
  };
  return ed;
};

beforeAll(() => {
  const { document, window } = parseHTML('<!doctype html><html><body></body></html>');
  // Focus and visibility reloads of the notes hooks listen here; nothing fires them.
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  Object.assign(globalThis, { document, window, IS_REACT_ACT_ENVIRONMENT: true });
  watchComposing(document as unknown as Document);
});
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(server, { beforeSave: null, answers: 0, saves: 0, hang: null, up: true, history: [], rpc: null, loseCreate: false, loseAnswer: false, readMs: 0, raw: null, editors: [] });
  for (const m of [server.notes, server.created, server.sessionNotes]) m.clear();
  clearNoteContentCache();
});
afterEach(() => { vi.useRealTimers(); });

describe('keepSaving', () => {
  it('outlasts a restart, counts as unsaved work meanwhile, and gives way to a newer text', async () => {
    server.up = false;
    const landed: string[] = [];
    const save = (t: string) => keepSaving('k', t, 'here', async () => { answer(); landed.push(t); });
    const old = save('old').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    const newer = save('new');
    expect(listUnsavedWork(doc(), null, 'reload').map((u) => u.where)).toContain('here');
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    server.up = true;
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await newer;
    expect(await old).toBeInstanceOf(WriteSuperseded);
    expect(landed).toEqual(['new']);
    expect(listUnsavedWork(doc(), null, 'reload')).toEqual([]);
  });

  it('a computer asleep past the limit never sends its old text', async () => {
    server.up = false;
    let landed = false;
    const saving = keepSaving('k', 'old', 'here', async () => { answer(); landed = true; }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    vi.setSystemTime(Date.now() + 60 * 60_000); // the clock moved on, the timers did not
    server.up = true;
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    expect(await saving).toBeInstanceOf(TypeError);
    expect(landed).toBe(false);
  });

  it('holds a reload no longer than the limit, even for a save that never settles', async () => {
    void keepSaving('hung', 't', 'here', () => new Promise(() => {}));
    expect(listUnsavedWork(doc(), null, 'reload')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(KEEP_SAVING_LIMIT_MS);
    expect(listUnsavedWork(doc(), null, 'reload')).toEqual([]);
  });

  it('stops on an answer: a refusal is the caller\'s to handle', async () => {
    let tries = 0;
    await expect(keepSaving('k', 't', 'here', async () => { tries++; throw await refused(404); })).rejects.toThrow('refused 404');
    expect(tries).toBe(1);
  });
});

describe('text saved as its editor closes during a restart', () => {
  it('a session note closed inside its autosave delay lands, and shows again before it does', async () => {
    const first = mount(useSessionNote);
    await first.show('s1', 'old');
    await act(async () => { first.out.current.handleChange('typed'); });
    server.up = false;
    await first.close();
    const again = mount(useSessionNote);
    await again.show('s1', 'old');
    expect(again.out.current.note).toBe('typed');
    await wait(RESTART_MS);
    server.up = true;
    await wait(RESTART_MS);
    expect(server.sessionNotes.get('s1')).toBe('typed');
    await again.close();
  });

  it('a field lands, and a late answer never touches the field shown since', async () => {
    const saved = new Map<string, string>();
    const saveOf = (k: string) => async (body: string) => { answer(); saved.set(k, body); };
    const saves = { a: saveOf('a'), b: saveOf('b') };
    const field = mount((k: 'a' | 'b') => useFieldContent(k, `${k} text`, saves[k]));
    await field.show('a');
    server.up = false;
    await act(async () => { field.out.current.onEditorUpdate(editor('a typed') as never); });
    await wait(600);
    await field.show('b');
    server.up = true;
    await wait(RESTART_MS);
    expect(saved.get('a')).toBe('a typed');
    expect(field.out.current.content).toBe('b text');
    await field.close();
  });

  for (const how of ['the page closed', 'another note opened'] as const) {
    it(`a note lands when ${how}`, async () => {
      server.notes.set('a.md', 'a\n');
      server.notes.set('b.md', 'b\n');
      const note = mount((p: string) => useNoteContent(p));
      await note.show('a.md');
      await note.show('b.md');
      await note.show('a.md');
      server.up = false;
      await act(async () => { note.out.current.onEditorUpdate(editor('a typed\n') as never); });
      if (how === 'the page closed') await note.close(); else await note.show('b.md');
      await wait(RESTART_MS);
      server.up = true;
      await wait(RESTART_MS);
      expect(server.notes.get('a.md')).toBe('a typed\n');
      if (how !== 'the page closed') await note.close();
    });
  }

  it('a note whose save was already out when it was left lands too', async () => {
    server.notes.set('a.md', 'a\n');
    const note = mount((p: string) => useNoteContent(p));
    await note.show('a.md');
    let refuse!: (e: Error) => void;
    const spy = vi.spyOn(await import('@/api/notes-v2'), 'saveNoteContent').mockImplementationOnce(() => new Promise((_r, reject) => { refuse = reject; }));
    await act(async () => { note.out.current.onEditorUpdate(editor('a typed\n') as never); });
    await wait(600);
    await note.show('b.md');
    await act(async () => { refuse(new TypeError('Failed to fetch')); });
    await wait(1_000);
    expect(server.notes.get('a.md')).toBe('a typed\n');
    spy.mockRestore();
    await note.close();
  });

  it('the home notes panel closed while its save was failing lands, and shows the text meanwhile', async () => {
    server.notes.set('global-notes.md', 'old\n');
    const panel = mount(useGlobalNotes);
    await panel.show();
    const destroyed: Array<() => void> = [];
    const ed = { md: 'typed\n', isDestroyed: false, on: (_e: string, fn: () => void) => { destroyed.push(fn); } };
    server.up = false;
    await act(async () => { panel.out.current.onEditorUpdate(ed as never); });
    await act(async () => { destroyed.forEach((fn) => fn()); ed.isDestroyed = true; });
    await wait(RESTART_MS);
    expect(panel.out.current.content).toBe('typed\n');
    server.up = true;
    await wait(RESTART_MS);
    expect(server.notes.get('global-notes.md')).toBe('typed\n');
    await panel.close();
  });

  it('a note changed elsewhere meanwhile is merged, and kept beside it when it cannot be', async () => {
    const base = 'one\n\ntwo\n\nthree\n';
    server.notes.set('n.md', 'one\n\ntwo\n\nthree, theirs\n');
    await saveDepartedNote('n.md', { text: 'one, mine\n\ntwo\n\nthree\n', base, hash: hashOf(base) });
    expect(server.notes.get('n.md')).toBe('one, mine\n\ntwo\n\nthree, theirs\n');
    server.notes.set('n.md', 'one, theirs\n\ntwo\n\nthree\n');
    await saveDepartedNote('n.md', { text: 'one, mine\n\ntwo\n\nthree\n', base, hash: hashOf(base) });
    expect(server.notes.get('n.md')).toBe('one, theirs\n\ntwo\n\nthree\n');
    expect(server.created.get('n (restored).md')).toContain('one, mine\n\ntwo\n\nthree\n');
  });

  it('a note given its id by the first save is the same text: no copy beside it', async () => {
    server.notes.set('n.md', '---\nid: n1\n---\nmine\n');
    await saveDepartedNote('n.md', { text: 'mine\n', base: 'old\n', hash: hashOf('old\n') });
    await saveDepartedNote('n.md', { text: 'mine, more\n', base: 'old\n', hash: hashOf('old\n') }, [{ text: 'mine\n', landed: 'mine\n' }]);
    expect(server.notes.get('n.md')).toBe('---\nid: n1\n---\nmine, more\n');
    expect(server.created.size).toBe(0);
  });

  it('a create whose answer is lost leaves one copy and no hold', async () => {
    server.notes.set('n.md', 'theirs\n');
    server.loseCreate = true;
    const saving = saveDepartedNote('n.md', { text: 'mine\n', base: 'old\n', hash: hashOf('old\n') });
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await saving;
    expect([...server.created.keys()]).toEqual(['n (restored).md']);
  });

  it('another note\'s save still out is not taken for an earlier save of this one', async () => {
    server.notes.set('a.md', 'a\n');
    server.notes.set('b.md', 'b\n');
    const note = mount((p: string) => useNoteContent(p));
    await note.show('a.md');
    const spy = vi.spyOn(await import('@/api/notes-v2'), 'saveNoteContent').mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { note.out.current.onEditorUpdate(editor('same words\n') as never); });
    await wait(600); // a.md's save is out, and never answers
    await note.show('b.md');
    await act(async () => { note.out.current.onEditorUpdate(editor('b typed\n') as never); });
    await wait(600); // b.md's own timer fired and found that save out
    server.notes.set('b.md', 'same words\n'); // someone else's edit, which happens to read like a.md
    await note.show('a.md');
    await wait(0);
    expect(server.notes.get('b.md')).toBe('same words\n');
    expect(server.created.get('b (restored).md')).toContain('b typed\n');
    spy.mockRestore();
    await note.close();
  });

  it('two texts held for one note are both kept: the newer shown, the older beside it', async () => {
    server.notes.set('h.md', 'theirs\n');
    holdDepartedText('h.md', { md: 'first\n', base: null, hash: null, stillThere: true });
    holdDepartedText('h.md', { md: 'second\n', base: null, hash: null, stillThere: true });
    const note = mount((p: string) => useNoteContent(p));
    await note.show('h.md');
    expect(note.out.current.content).toBe('second\n');
    await act(async () => { note.out.current.applyExternalChange(); });
    await wait(RESTART_MS);
    expect([...server.created.values()].map((t) => t.split('---\n').at(-1)).sort()).toEqual(['first\n', 'second\n']);
    expect(server.notes.get('h.md')).toBe('theirs\n');
    await note.close();
  });

  it('raw text whose note changed between the read and the save is held, never written over it', async () => {
    const writes: Array<string | undefined> = [];
    const io = {
      splitFrontmatter: true,
      read: async () => ({ content: '---\nid: r1\n---\nold\n', contentHash: 'h1' }),
      save: async (_id: string, _content: string, hash?: string) => { writes.push(hash); if (hash) throw await refused(409); },
    };
    await flushRawNote(io, 'r.md', 'typed\n');
    expect(writes, 'the one save that named the hash').toEqual(['h1']);
    server.notes.set('r.md', 'newer\n');
    const note = mount((p: string) => useNoteContent(p));
    await note.show('r.md');
    expect(note.out.current.content).toBe('typed\n');
    expect(note.out.current.pendingExternal).toMatchObject({ stillThere: true });
    await note.close();
  });

  it('a note never answered within the limit is held, and shown when it is opened again', async () => {
    server.notes.set('a.md', 'a\n');
    const note = mount((p: string) => useNoteContent(p));
    await note.show('a.md');
    server.up = false;
    await act(async () => { note.out.current.onEditorUpdate(editor('a typed\n') as never); });
    await note.close();
    await wait(KEEP_SAVING_LIMIT_MS);
    server.up = true;
    server.notes.set('a.md', 'a, newer\n');
    const again = mount((p: string) => useNoteContent(p));
    await again.show('a.md');
    expect(again.out.current.content).toBe('a typed\n');
    expect(again.out.current.pendingExternal).toMatchObject({ kind: 'deleted', stillThere: true });
    await wait(KEEP_SAVING_LIMIT_MS);
    expect(server.notes.get('a.md'), 'nothing is written over the newer text by itself').toBe('a, newer\n');
    await again.close();
  });
});

describe('a note left right after typing, or changed elsewhere meanwhile', () => {
  /** A page showing one note in the real panel; null is no note open. */
  async function openPage(path: string, view: 'raw' | 'rendered') {
    const box = doc().createElement('div');
    doc().body.appendChild(box);
    const root = createRoot(box);
    let note!: ReturnType<typeof useNoteContent>;
    const io = { splitFrontmatter: true, read: async (p: string) => ({ content: server.notes.get(p) ?? '' }), save: async () => { throw await refused(500); } };
    const Page = ({ p }: { p: string | null }) => {
      note = useNoteContent(p);
      return p ? createElement(MarkdownEditorPanel as never, {
        content: note.content, onEditorUpdate: note.onEditorUpdate, saveStatus: note.saveStatus, docId: p, remountKey: note.remountKey,
        pendingExternal: note.pendingExternal, showRawToggle: true, showFormatToolbar: true, rawFlushIO: io,
      } as never) : null;
    };
    const show = async (p: string | null) => { await act(async () => { root.render(createElement(Page as never, { p } as never)); }); await wait(server.readMs); };
    await show(path);
    if (view === 'raw') await act(async () => { box.querySelector('.notes-raw-toggle-btn')!.dispatchEvent(new (globalThis as unknown as { window: { Event: typeof Event } }).window.Event('click', { bubbles: true })); });
    return {
      show,
      /** The page's tab points at `p` now, in the tick that says so (retargetTab). */
      point: (p: string) => { root.render(createElement(Page as never, { p } as never)); },
      note: () => note,
      /** What the person sees. */
      text: () => (view === 'raw' ? server.raw!.state.doc.toString() : server.editors.at(-1)!.md),
      /** The whole text replaced by hand, in the view that is open. */
      type: (text: string) => act(async () => {
        if (view === 'raw') server.raw!.dispatch({ changes: { from: 0, to: server.raw!.state.doc.length, insert: text } });
        else server.editors.at(-1)!.type(text);
      }),
      close: () => act(async () => { root.unmount(); }),
    };
  }
  const changedElsewhere = (p: string, text: string) => {
    server.notes.set(p, text);
    return act(async () => { server.events.get('notes:updated')!({ source: `notes/${p.replace(/\.md$/, '')}`, contentHash: hashOf(text) }); });
  };

  for (const view of ['raw', 'rendered'] as const) {
    for (const how of ['another note opened', 'its tab closed, the last one', 'the page closed'] as const) {
      it(`${view}: ${how} at once: the text lands`, async () => {
        server.notes.set('left.md', 'old\n');
        server.notes.set('other.md', 'other\n');
        const page = await openPage('other.md', view);
        await page.show('left.md');
        await page.type('typed\n');
        if (how === 'the page closed') await page.close(); else await page.show(how === 'another note opened' ? 'other.md' : null);
        await wait(5_000);
        expect(Object.fromEntries(server.notes)).toEqual({ 'left.md': 'typed\n', 'other.md': 'other\n' });
        if (how !== 'the page closed') await page.close();
      });
    }

    it(`${view}: the page closed at once, the same line changed elsewhere: both texts are kept`, async () => {
      server.notes.set('left.md', 'old\n');
      const page = await openPage('left.md', view);
      server.notes.set('left.md', 'theirs\n');
      await page.type('typed\n');
      await page.close();
      await wait(5_000);
      expect(server.notes.get('left.md')).toBe('theirs\n');
      expect(server.created.get('left (restored).md')).toContain('typed\n');
    });

    it(`${view}: left while its conflict banner shows: held, shown again, and nothing goes over the other text`, async () => {
      const p = `conflict-${view}.md`;
      server.notes.set(p, 'old\n');
      server.notes.set('other.md', 'other\n');
      const page = await openPage('other.md', view);
      await page.show(p);
      server.notes.set(p, 'theirs\n');
      await page.type('typed\n');
      await wait(3_000);
      expect(page.note().pendingExternal).toMatchObject({ kind: 'conflict' });
      await changedElsewhere(p, 'theirs, more\n');
      await wait(3_000);
      expect(page.text(), 'a later change does not take the text away').toBe('typed\n');
      server.readMs = 200;
      await page.show('other.md');
      await page.show(p);
      await wait(5_000);
      expect(page.text()).toBe('typed\n');
      expect(page.note().pendingExternal).toMatchObject({ kind: 'deleted', stillThere: true });
      expect(server.notes.get(p)).toBe('theirs, more\n');
      await page.close();
    });
  }

  it('raw: a note opened from the cache, changed on disk since, shows the new text and saves nothing', async () => {
    server.notes.set('seed.md', 'old\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('seed.md', 'raw');
    await page.show('other.md');
    server.notes.set('seed.md', 'theirs\n');
    server.readMs = 200;
    await page.show('seed.md');
    await wait(5_000);
    expect(page.text()).toBe('theirs\n');
    expect(server.notes.get('seed.md')).toBe('theirs\n');
    await page.close();
  });

  it('raw: typed on without a pause, or the page goes: the source as it stands is kept, and typing on is not put into the editor for that', async () => {
    const was = globalThis.localStorage;
    const kept = new Map<string, string>();
    Object.assign(globalThis, { localStorage: {
      get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null,
      getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); },
    } });
    const copies = () => [...kept]
        .filter(([k]) => k.startsWith('walnut-unsaved-notes-leaving:')).map(([, v]) => JSON.parse(v) as { path: string; md: string })
        .filter((c) => c.path === 'source.md').map((c) => c.md);
    try {
      server.notes.set('source.md', 'old\n');
      const page = await openPage('source.md', 'raw');
      let text = 'old ';
      for (let i = 0; i < 12; i++) { text += i % 10; await page.type(`${text}\n`); await wait(100); }
      expect(copies()).toEqual(['old 0123456789\n']); // no IndexedDB here, so the copy is in localStorage
      expect(server.editors.at(-1)!.md).toBe('old\n');
      server.up = false;
      await page.type(`${text} end\n`);
      await act(async () => { const { window: w } = globalThis as unknown as { window: Window & { Event: typeof Event } }; w.dispatchEvent(new w.Event('pagehide')); });
      expect(copies()).toEqual([`${text} end\n`]);
      server.up = true;
      await wait(5_000);
      expect(server.notes.get('source.md')).toBe(`${text} end\n`);
      expect(copies(), 'saved: no copy').toEqual([]);
      await page.close();
    } finally { Object.assign(globalThis, { localStorage: was }); }
  });

  it('raw: another line changed elsewhere in the middle of the typing: both are in the note', async () => {
    server.notes.set('mid.md', 'one\n\ntwo\n\nthree\n');
    const page = await openPage('mid.md', 'raw');
    await page.type('one\n\ntwo\n\nthree ty\n');
    await changedElsewhere('mid.md', 'one, theirs\n\ntwo\n\nthree\n');
    await wait(100);
    await page.type('one\n\ntwo\n\nthree typed\n');
    await wait(5_000);
    expect(server.notes.get('mid.md')).toBe('one, theirs\n\ntwo\n\nthree typed\n');
    expect(page.text()).toBe('one, theirs\n\ntwo\n\nthree typed\n');
    await page.close();
  });

  // ── The rule of web/src/components/notes/unsaved-words.ts, from every side another version comes in ──

  for (const view of ['raw', 'rendered'] as const) {
    it(`${view}: a key typed while a change from elsewhere is being read: both are in the note`, async () => {
      const p = `read-${view}.md`;
      server.notes.set(p, 'one\n\ntwo\n\nthree\n');
      const page = await openPage(p, view);
      server.readMs = 200;
      await changedElsewhere(p, 'one, theirs\n\ntwo\n\nthree\n');
      await wait(50);
      await page.type('one\n\ntwo\n\nthree typed\n');
      await wait(5_000);
      expect(server.notes.get(p)).toBe('one, theirs\n\ntwo\n\nthree typed\n');
      expect(page.text()).toBe('one, theirs\n\ntwo\n\nthree typed\n');
      await page.close();
    });

    it(`${view}: a key typed while a refused save reads the note: both are in the note`, async () => {
      const p = `refused-${view}.md`;
      server.notes.set(p, 'one\n\ntwo\n\nthree\n');
      const page = await openPage(p, view);
      server.notes.set(p, 'one, theirs\n\ntwo\n\nthree\n');
      server.readMs = 200;
      await page.type('one\n\ntwo\n\nthree ty\n');
      await wait(600); // its save went out at 500 ms and was refused; the read answers at 700
      expect(page.text()).toBe('one\n\ntwo\n\nthree ty\n');
      await page.type('one\n\ntwo\n\nthree typed\n');
      await wait(5_000);
      expect(server.notes.get(p)).toBe('one, theirs\n\ntwo\n\nthree typed\n');
      expect(page.text()).toBe('one, theirs\n\ntwo\n\nthree typed\n');
      await page.close();
    });

    it(`${view}: "Load latest" puts the words there at the press in a note of their own, and leaves a key typed since`, async () => {
      const p = `latest-${view}.md`;
      server.notes.set(p, 'old\n');
      const page = await openPage(p, view);
      server.notes.set(p, 'theirs\n');
      await page.type('typed\n');
      await wait(3_000);
      server.readMs = 200;
      await act(async () => { page.note().applyExternalChange(); });
      await page.type('typed, and more\n');
      await wait(3_000);
      expect(page.text()).toBe('typed, and more\n');
      expect(page.note().pendingExternal).toMatchObject({ kind: 'conflict' });
      await page.type('typed, and the last\n');
      await act(async () => { page.note().applyExternalChange(); });
      await wait(3_000);
      expect(page.text()).toBe('theirs\n');
      expect(server.notes.get(p)).toBe('theirs\n');
      expect(server.created.get(`latest-${view} (restored).md`)).toContain('typed\n');
      expect(server.created.get(`latest-${view} (restored 2).md`)).toContain('typed, and the last\n');
      expect(page.note().pendingExternal).toMatchObject({ kind: 'kept', message: `latest-${view} (restored 2).md` });
      await page.close();
    });

    it(`${view}: "Load latest" that cannot keep the words leaves them in the editor and says why`, async () => {
      const p = `nokeep-${view}.md`;
      server.notes.set(p, 'old\n');
      const page = await openPage(p, view);
      server.notes.set(p, 'theirs\n');
      await page.type('typed\n');
      await wait(3_000);
      server.up = false;
      await act(async () => { page.note().applyExternalChange(); });
      await wait(3_000);
      expect(page.text()).toBe('typed\n');
      expect(page.note().pendingExternal).toMatchObject({ kind: 'conflict', message: 'Failed to fetch' });
      server.up = true;
      await act(async () => { page.note().applyExternalChange(); });
      await wait(3_000);
      expect(page.text()).toBe('theirs\n');
      expect(server.created.get(`nokeep-${view} (restored).md`)).toContain('typed\n');
      await page.close();
    });

    it(`${view}: "Load latest" on a note locked meanwhile puts no plain text of it in another note`, async () => {
      const p = `lockd-${view}.md`;
      server.notes.set(p, 'old\n');
      const page = await openPage(p, view);
      server.notes.set(p, 'theirs\n');
      await page.type('secret\n');
      await wait(3_000);
      expect(page.note().pendingExternal).toMatchObject({ kind: 'conflict' });
      server.notes.set(p, '---\nwalnut_locked: 1\n---\nsealed\n');
      await act(async () => { page.note().applyExternalChange(); });
      await wait(3_000);
      expect([...server.created.keys()].filter((at) => at.startsWith('lockd'))).toEqual([]);
      const { takeUnsavedEdit } = await import('../../web/src/components/notes/locked-note-saves');
      expect(takeUnsavedEdit(p)?.text).toBe('secret\n');
      await page.close();
    });

    it(`${view}: "Load latest" pressed right after a key keeps that key's words and shows the latest`, async () => {
      const p = `quick-${view}.md`;
      server.notes.set(p, 'old\n');
      const page = await openPage(p, view);
      server.notes.set(p, 'theirs\n');
      await page.type('typed\n');
      await wait(3_000);
      await page.type('typed on\n');
      await act(async () => { page.note().applyExternalChange(); });
      await wait(3_000);
      expect(page.text()).toBe('theirs\n');
      expect(server.created.get(`quick-${view} (restored).md`)).toContain('typed on\n');
      expect(page.note().pendingExternal).toMatchObject({ kind: 'kept' });
      await page.close();
    });

    it(`${view}: a server that fails after a merge is asked again at the usual pace`, async () => {
      const p = `storm-${view}.md`;
      server.notes.set(p, 'one\n\ntwo\n');
      const page = await openPage(p, view);
      server.notes.set(p, 'one, theirs\n\ntwo\n');
      let n = 0;
      server.beforeSave = () => { if (++n > 1) server.up = false; };
      await page.type('one\n\ntwo typed\n');
      await wait(600);
      server.answers = 500;
      let asked = 0;
      server.beforeSave = () => { asked++; };
      await wait(5_000);
      expect(asked).toBeLessThan(12);
      server.answers = 0;
      server.up = true;
      await wait(3_000);
      expect(server.notes.get(p)).toBe('one, theirs\n\ntwo typed\n');
      await page.close();
    });

    it(`${view}: another writer first at eight saves in a row, never on the same line: no conflict, and the words land`, async () => {
      const p = `busy-${view}.md`;
      server.notes.set(p, 'one\n\ntwo\n\nthree\n');
      const page = await openPage(p, view);
      let n = 0;
      server.beforeSave = (at) => { if (at === p && n < 8) server.notes.set(p, server.notes.get(p)!.replace(/^one.*/, `one ${++n}`)); };
      await page.type('one\n\ntwo\n\nthree typed\n');
      const seen = new Set<string>();
      for (let i = 0; i < 40; i++) { await wait(500); seen.add(page.note().pendingExternal?.kind ?? 'none'); }
      expect(server.notes.get(p)).toBe('one 8\n\ntwo\n\nthree typed\n');
      expect(page.text()).toBe('one 8\n\ntwo\n\nthree typed\n');
      expect([...seen]).toEqual(['none']);
      await page.close();
    });
  }

  for (const view of ['raw', 'rendered'] as const) {
    for (const what of ['the words an earlier page left', 'the note from the cache'] as const) {
      it(`${view}: a note still being read shows ${what} and is typed in: the read that answers late takes no letter away`, async () => {
        const p = `late-${view}-${what.length}.md`;
        const base = '---\nid: n1\n---\none\n\ntwo\n\nthree\n';
        const left = what === 'the words an earlier page left';
        server.notes.set(p, base.replace('two', 'two, theirs'));
        server.notes.set('other.md', 'other\n');
        const page = await openPage('other.md', view);
        server.readMs = 2_000;
        await act(async () => { page.point(p); });
        if (left) saveLeftText(p, { text: base.replace('one', 'one, mine'), base, hash: hashOf(base) }, []);
        else putCachedNote(p, { content: base, updatedAt: '', contentHash: hashOf(base) });
        await act(async () => { page.point(p); });
        const at = left ? 'one, mine' : 'one';
        expect(page.text()).toBe(`${at}\n\ntwo\n\nthree\n`);
        await page.type(`${at}\n\ntwo\n\nthree ty\n`);
        await wait(1_000); // its first save went out before the read answered
        await page.type(`${at}\n\ntwo\n\nthree typed\n`);
        await wait(10_000);
        expect(page.text()).toBe(`${at}\n\ntwo, theirs\n\nthree typed\n`);
        expect(server.notes.get(p)).toBe(`---\nid: n1\n---\n${at}\n\ntwo, theirs\n\nthree typed\n`);
        expect([page.note().pendingExternal, [...server.created.keys()]]).toEqual([null, []]);
        await page.close();
      });
    }
  }

  it('a note opened again after another writer changed it: its text of the visit before is not shown to type in', async () => {
    server.notes.set('back.md', '---\nid: n1\n---\none\n\ntwo\n');
    server.notes.set('slow.md', 'slow\n');
    const page = await openPage('back.md', 'rendered');
    server.readMs = 2_000;
    await act(async () => { page.point('slow.md'); });
    server.notes.set('back.md', '---\nid: n1\n---\none, theirs\n\ntwo\n');
    clearNoteContentCache();
    await act(async () => { page.point('back.md'); });
    expect([page.note().content, page.note().loading]).toEqual([null, true]);
    await wait(2_000);
    await page.type(page.text().replace('two', 'two typed'));
    await wait(5_000);
    expect(server.notes.get('back.md')).toBe('---\nid: n1\n---\none, theirs\n\ntwo typed\n');
    await page.close();
  });

  it('a note renamed while it is first read, with words an earlier page left: read at its new path, nothing goes over the other writer', async () => {
    const base = '---\nid: n1\n---\none\n\ntwo\n\nthree\n';
    const theirs = base.replace('two', 'two, theirs');
    server.notes.set('before.md', theirs);
    server.notes.set('other.md', 'other\n');
    const page = await openPage('other.md', 'rendered');
    server.readMs = 2_000;
    await act(async () => { page.point('before.md'); });
    saveLeftText('before.md', { text: base.replace('one', 'one, mine'), base, hash: hashOf(base) }, []);
    await act(async () => {
      await page.note().renameOpenNote('before.md', 'after.md', async () => { server.notes.delete('before.md'); server.notes.set('after.md', theirs); }, (to) => page.point(to), true);
    });
    await page.type(page.text().replace('three', 'three typed'));
    await wait(15_000);
    expect(page.text()).toBe('one, mine\n\ntwo, theirs\n\nthree typed\n');
    expect([Object.fromEntries(server.notes), [...server.created.keys()]]).toEqual([{ 'other.md': 'other\n', 'after.md': '---\nid: n1\n---\none, mine\n\ntwo, theirs\n\nthree typed\n' }, []]);
    await page.close();
  });

  it('words an earlier page left in a note deleted since: the read that finds no note does not take them away', async () => {
    server.notes.set('other.md', 'other\n');
    const page = await openPage('other.md', 'rendered');
    server.readMs = 1_000;
    await act(async () => { page.point('dead.md'); });
    server.hang = new Promise((r) => { setTimeout(r, 3_000); });
    saveLeftText('dead.md', { text: 'mine\n', base: 'old\n', hash: hashOf('old\n') }, []);
    await act(async () => { page.point('dead.md'); });
    await wait(2_000);
    expect([page.text(), page.note().missing]).toEqual(['mine\n', false]);
    await wait(5_000);
    expect([page.text(), page.note().pendingExternal?.kind]).toEqual(['mine\n', 'deleted']);
    forgetHeld('dead.md');
    await page.close();
  });

  it('left in a restart, opened again and typed in: the words of both visits land, once', async () => {
    server.notes.set('again.md', 'one\n\ntwo\n\nthree\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('again.md', 'rendered');
    server.up = false;
    await page.type('one FIRST\n\ntwo\n\nthree\n');
    await page.show('other.md');
    await page.show('again.md');
    expect(page.text(), 'the text on its way, not the older note').toBe('one FIRST\n\ntwo\n\nthree\n');
    await wait(KEEP_SAVING_LIMIT_MS - 1_000);
    await page.type(page.text().replace('three', 'three second'));
    await wait(3_000);
    server.up = true;
    await wait(5_000);
    expect(server.notes.get('again.md')).toBe('one FIRST\n\ntwo\n\nthree second\n');
    await changedElsewhere('again.md', 'one FIRST\n\ntwo agent\n\nthree second\n');
    await wait(5_000);
    expect(page.text()).toBe('one FIRST\n\ntwo agent\n\nthree second\n');
    expect(page.note().pendingExternal).toBeNull();
    await wait(KEEP_SAVING_LIMIT_MS);
    expect([...server.created.keys()], 'the first visit\'s save sent nothing more').toEqual([]);
    await page.close();
  });

  it('left in a restart and opened again: shown until it lands, then the note as it is, and nothing is typed over', async () => {
    server.notes.set('look.md', 'one\n\ntwo\n\nthree\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('look.md', 'rendered');
    server.up = false;
    await page.type('one, mine\n\ntwo\n\nthree\n');
    await page.show('other.md');
    await page.show('look.md');
    server.notes.set('look.md', 'one\n\ntwo\n\nthree, theirs\n');
    server.up = true;
    await wait(RESTART_MS);
    expect(server.notes.get('look.md')).toBe('one, mine\n\ntwo\n\nthree, theirs\n');
    expect(page.text()).toBe('one, mine\n\ntwo\n\nthree, theirs\n');
    await page.close();
  });

  for (const [what, held, want, beside] of [
    ['another line', 'one FIRST\n\ntwo\n\nthree\n', 'one FIRST\n\ntwo\n\nthree typed\n', null],
    ['the same line', 'one\n\ntwo\n\nthree FIRST\n', 'one\n\ntwo\n\nthree typed\n', 'beside (restored).md'],
  ] as const) {
    it(`a text of ${what} held while the note is open and typed in is not dropped`, async () => {
      const p = 'beside.md';
      const base = 'one\n\ntwo\n\nthree\n';
      server.notes.set(p, base);
      const page = await openPage(p, 'rendered');
      await page.type('one\n\ntwo\n\nthree typed\n');
      holdDepartedText(p, { md: held, base, hash: hashOf(base), stillThere: true }); // another view of the note could not save it
      await wait(5_000);
      expect(server.notes.get(p)).toBe(want);
      if (beside) {
        expect(server.created.get(beside)).toContain(held);
        expect(page.note().pendingExternal).toMatchObject({ kind: 'kept', message: beside });
      } else expect(page.text()).toBe(want);
      await page.close();
    });
  }

  it('held text merges with a change from elsewhere that leaves its lines alone, and its banner goes', async () => {
    const base = 'one\n\ntwo\n\nthree\n';
    server.notes.set('hold.md', base);
    holdDepartedText('hold.md', { md: 'one\n\ntwo\n\nthree, mine\n', base, hash: hashOf(base), stillThere: true });
    const page = await openPage('hold.md', 'rendered');
    expect(page.note().pendingExternal).toMatchObject({ kind: 'deleted' });
    await changedElsewhere('hold.md', 'one, theirs\n\ntwo\n\nthree\n');
    await wait(5_000);
    expect(server.notes.get('hold.md')).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
    expect(page.text()).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
    expect(page.note().pendingExternal).toBeNull();
    await page.close();
  });

  it('held text whose version is unknown is never written over the note, whatever is typed', async () => {
    server.notes.set('unread.md', 'newer\n');
    holdDepartedText('unread.md', { md: 'mine\n', base: null, hash: null, stillThere: true });
    const page = await openPage('unread.md', 'rendered');
    await changedElsewhere('unread.md', 'newest from the agent\n');
    await page.type('mine!\n');
    await wait(5_000);
    expect(server.notes.get('unread.md')).toBe('newest from the agent\n');
    expect(page.text()).toBe('mine!\n');
    await act(async () => { page.note().applyExternalChange(); });
    await wait(5_000);
    expect(server.notes.get('unread.md')).toBe('newest from the agent\n');
    expect(server.created.get('unread (restored).md')).toContain('mine!\n');
    await page.close();
  });

  /** The move of a note renamed in the tree, as NotesPage does it for the open one. */
  const moveInTree = (page: Awaited<ReturnType<typeof openPage>>, from: string, to: string, ms: number) => {
    let done!: Promise<unknown>;
    const run = act(async () => {
      done = page.note().renameOpenNote(from, to, async () => {
        await new Promise((r) => setTimeout(r, ms));
        answer();
        server.notes.set(to, server.notes.get(from)!);
        server.notes.delete(from);
      }, (at) => page.point(at), true).catch((e: unknown) => e);
    });
    return { run, done: () => done };
  };

  it('typed before and during a move from the tree: the words are in the note at its new path, the old one is gone', async () => {
    server.notes.set('move.md', 'old\n');
    const page = await openPage('move.md', 'rendered');
    await page.type('typed\n');
    await wait(550); // its save is out or just answered
    await page.type('typed and more\n');
    const move = moveInTree(page, 'move.md', 'moved.md', 5_000);
    await move.run;
    await page.type('typed and more words\n');
    await wait(5_000);
    expect(await move.done()).toBe('moved');
    await wait(5_000);
    expect(server.notes.get('moved.md')).toBe('typed and more words\n');
    expect(page.text()).toBe('typed and more words\n');
    expect(server.notes.has('move.md')).toBe(false);
    await page.close();
  });

  for (const [what, theirs, want] of [
    ['another line', 'one, theirs\n\ntwo\n\nthree\n', 'one, theirs\n\ntwo\n\nthree typed\n'],
    ['the same line', 'one\n\ntwo\n\nthree, theirs\n', 'one\n\ntwo\n\nthree, theirs\n'],
  ] as const) {
    it(`moved from the tree right after typing, ${what} changed elsewhere: neither text is lost`, async () => {
      server.notes.set('m1.md', 'one\n\ntwo\n\nthree\n');
      const page = await openPage('m1.md', 'rendered');
      server.notes.set('m1.md', theirs);
      await page.type('one\n\ntwo\n\nthree typed\n');
      const move = moveInTree(page, 'm1.md', 'm2.md', 0);
      await move.run;
      await wait(10);
      await move.done();
      await wait(5_000);
      expect(server.notes.get('m2.md')).toBe(want);
      expect(page.text()).toContain('three typed');
      expect(page.note().pendingExternal?.kind ?? null).toBe(what === 'the same line' ? 'conflict' : null);
      await page.close();
    });
  }

  it('a move from the tree in a restart fails: the words stay and are saved where the note is', async () => {
    server.notes.set('stay.md', 'old\n');
    const page = await openPage('stay.md', 'rendered');
    await page.type('typed\n');
    server.up = false;
    const move = moveInTree(page, 'stay.md', 'gone.md', 0);
    await move.run;
    await page.type('typed and more\n');
    await wait(4_000);
    expect(await move.done()).toBeInstanceOf(TypeError);
    server.up = true;
    await wait(5_000);
    expect(Object.fromEntries(server.notes)).toEqual({ 'stay.md': 'typed and more\n' });
    await page.close();
  });

  it('a delete saves the last words first; one that cannot is refused and gives the words back, and words typed while it is out are held', async () => {
    server.notes.set('doomed.md', 'old\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('doomed.md', 'rendered');
    await page.type('typed\n');
    server.up = false;
    let why: unknown;
    await act(async () => { why = await page.note().beforeDelete('doomed.md').catch((e: unknown) => e); });
    expect(String(why)).toContain('Not deleted: the last words typed');
    expect(page.text()).toBe('typed\n');
    await page.type('typed and more\n');
    server.up = true;
    await wait(5_000);
    expect(server.notes.get('doomed.md')).toBe('typed and more\n');
    let pass!: Awaited<ReturnType<ReturnType<typeof useNoteContent>['beforeDelete']>>;
    await act(async () => { pass = await page.note().beforeDelete('doomed.md'); });
    await page.type('typed and more words\n');
    await wait(3_000);
    await act(async () => { pass.undo(); }); // the delete could not reach the server
    await wait(5_000);
    expect(server.notes.get('doomed.md')).toBe('typed and more words\n');
    await page.type('typed and the end\n');
    await act(async () => { pass = await page.note().beforeDelete('doomed.md'); });
    expect(server.notes.get('doomed.md'), 'the last words are in its history').toBe('typed and the end\n');
    server.notes.delete('doomed.md');
    await page.type('typed after\n');
    await wait(1_000);
    let kept = false;
    await act(async () => { kept = pass.done(); });
    expect(kept, 'its tab stays').toBe(true);
    expect(page.note().pendingExternal).toMatchObject({ kind: 'deleted', path: 'doomed.md' });
    await page.show('other.md');
    await wait(5_000);
    expect(server.notes.has('doomed.md')).toBe(false);
    expect(server.created.size).toBe(0);
    await page.show('doomed.md');
    expect(page.text()).toBe('typed after\n');
    forgetHeld('doomed.md');
    await page.close();
  });

  it('a delete that meets a change from elsewhere merges it first, and is refused when it cannot', async () => {
    server.notes.set('d1.md', 'one\n\ntwo\n\nthree\n');
    const page = await openPage('d1.md', 'rendered');
    await page.type('one\n\ntwo\n\nthree, mine\n');
    server.notes.set('d1.md', 'one, theirs\n\ntwo\n\nthree\n');
    await act(async () => { (await page.note().beforeDelete('d1.md')).undo(); });
    expect(server.notes.get('d1.md')).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
    await page.type('one, mine\n\ntwo\n\nthree, mine\n');
    server.notes.set('d1.md', 'one, theirs again\n\ntwo\n\nthree, mine\n');
    let why: unknown;
    await act(async () => { why = await page.note().beforeDelete('d1.md').catch((e: unknown) => e); });
    expect(String(why)).toContain('Not deleted');
    await wait(5_000);
    expect(page.text()).toBe('one, mine\n\ntwo\n\nthree, mine\n');
    expect(page.note().pendingExternal).toMatchObject({ kind: 'conflict' });
    // The banner is up: the words are in the editor alone, so a second press is refused too.
    await act(async () => { why = await page.note().beforeDelete('d1.md').catch((e: unknown) => e); });
    expect(String(why)).toContain('words that are not saved');
    await act(async () => { page.note().applyExternalChange(); });
    await wait(1_000);
    await act(async () => { await page.note().beforeDelete('d1.md'); });
    await page.close();
  });

  for (const how of ['another note opened', 'the page left']) {
    for (const end of ['fails', 'lands', 'gets no answer']) {
      it(`a delete waiting for a save that ${end}, words typed on, then ${how}: they are in the note before it goes, or it stays`, async () => {
        server.notes.set('w.md', 'old\n');
        server.notes.set('other.md', 'other\n');
        const page = await openPage('w.md', 'rendered');
        await page.type('one\n');
        let answerIt = () => {};
        const spy = vi.spyOn(await import('@/api/notes-v2'), 'saveNoteContent').mockImplementationOnce(async (p, text) => {
          await new Promise<void>((r) => { answerIt = r; });
          if (end === 'fails') throw new TypeError('Failed to fetch');
          server.notes.set(p, text);
          return { updatedAt: '', contentHash: hashOf(text) };
        });
        let result: unknown = null;
        await act(async () => { void page.note().beforeDelete('w.md').then(() => { result = server.notes.get('w.md'); }, (e: unknown) => { result = e; }); });
        await page.type('one two\n');
        if (how === 'another note opened') await page.show('other.md'); else await page.close();
        await wait(100);
        expect(result, 'it waits').toBeNull();
        if (end === 'gets no answer') {
          await wait(9_000);
          expect(String(result)).toContain('Not deleted');
        }
        await act(async () => { answerIt(); });
        await wait(5_000);
        if (end !== 'gets no answer') expect(result, 'the note as it is deleted').toBe('one two\n');
        expect(server.notes.get('w.md')).toBe('one two\n');
        expect(heldDraft('w.md')).toBeUndefined();
        spy.mockRestore();
        if (how === 'another note opened') await page.close();
      });
    }
  }

  it('words typed while the delete itself is out, then another note opened: held, and the deleted note is not brought back', async () => {
    server.notes.set('w2.md', 'old\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('w2.md', 'rendered');
    let pass!: Awaited<ReturnType<ReturnType<typeof useNoteContent>['beforeDelete']>>;
    await act(async () => { pass = await page.note().beforeDelete('w2.md'); });
    await page.type('late\n');
    server.notes.delete('w2.md');
    await page.show('other.md');
    await wait(2_000);
    expect(pass.done()).toBe(true);
    expect(server.notes.has('w2.md')).toBe(false);
    expect(heldDraft('w2.md')).toMatchObject({ md: 'late\n' });
    forgetHeld('w2.md');
    await page.close();
  });

  it('another note opened while the delete is out, then this one again and typed in: the words are held, and its tab stays', async () => {
    server.notes.set('w3.md', 'old\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('w3.md', 'rendered');
    let pass!: Awaited<ReturnType<ReturnType<typeof useNoteContent>['beforeDelete']>>;
    await act(async () => { pass = await page.note().beforeDelete('w3.md'); });
    await page.show('other.md');
    await page.show('w3.md');
    await page.type('late\n');
    server.notes.delete('w3.md');
    let kept = false;
    await act(async () => { kept = pass.done(); });
    expect(kept).toBe(true);
    await wait(60_000);
    expect(server.notes.has('w3.md')).toBe(false);
    expect(heldDraft('w3.md')).toMatchObject({ md: 'late\n' });
    forgetHeld('w3.md');
    await page.close();
  });

  it('a refused delete names the note', async () => {
    server.notes.set('folder/Cause.md', 'old\n');
    const page = await openPage('folder/Cause.md', 'rendered');
    await page.type('typed\n');
    server.up = false;
    let why: unknown;
    await act(async () => { why = await page.note().beforeDelete('folder/Cause.md').catch((e: unknown) => e); });
    expect(String(why)).toContain('\u201cCause\u201d');
    server.up = true;
    await wait(2_000);
    await page.close();
  });

  it('a delete never hangs: a save that gets no answer refuses it within seconds', async () => {
    server.notes.set('d2.md', 'old\n');
    const page = await openPage('d2.md', 'rendered');
    await page.type('typed\n');
    const spy = vi.spyOn(await import('@/api/notes-v2'), 'saveNoteContent').mockImplementationOnce(() => new Promise(() => {}));
    let why: unknown = null;
    await act(async () => { void page.note().beforeDelete('d2.md').catch((e: unknown) => { why = e; }); });
    await wait(9_000);
    expect(String(why)).toContain('Not deleted');
    spy.mockRestore();
    await wait(1_000);
    expect(server.notes.get('d2.md')).toBe('typed\n');
    await page.close();
  });

  it('a delete of a note left with its words on their way waits for them, and is refused when they are held', async () => {
    server.notes.set('d3.md', 'old\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('d3.md', 'rendered');
    server.up = false;
    await page.type('typed\n');
    await page.show('other.md');
    let why: unknown = null;
    await act(async () => { void page.note().beforeDelete('d3.md').catch((e: unknown) => { why = e; }); });
    await wait(9_000);
    expect(String(why)).toContain('Not deleted');
    await wait(KEEP_SAVING_LIMIT_MS);
    expect(heldDraft('d3.md')).toMatchObject({ md: 'typed\n' });
    await act(async () => { why = await page.note().beforeDelete('d3.md').catch((e: unknown) => e); });
    expect(String(why)).toContain('words that are not saved');
    forgetHeld('d3.md');
    server.up = true;
    await act(async () => { await page.note().beforeDelete('d3.md'); });
    await page.close();
  });

  it('a note renamed while its words are on their way: they land at the new path', async () => {
    server.notes.set('w1.md', 'old\n');
    server.notes.set('other.md', 'other\n');
    const page = await openPage('w1.md', 'rendered');
    await page.type('typed\n');
    server.up = false;
    await page.show('other.md');
    await wait(1_000);
    server.notes.set('w2.md', 'old\n');
    server.notes.delete('w1.md');
    moveUnsavedText('w1.md', 'w2.md');
    server.up = true;
    await wait(RESTART_MS);
    expect(Object.fromEntries(server.notes)).toEqual({ 'other.md': 'other\n', 'w2.md': 'typed\n' });
    await page.close();
  });

  it('raw text with no editor to go through is merged with a note that changed since it was typed on', async () => {
    server.notes.set('cold.md', '---\nid: c1\n---\none, theirs\n\ntwo\n\nthree\n');
    const io = {
      splitFrontmatter: true,
      read: async (p: string) => ({ content: server.notes.get(p)!, contentHash: hashOf(server.notes.get(p)!) }),
      save: async (p: string, content: string) => { server.notes.set(p, content); },
    };
    await flushRawNote(io, 'cold.md', 'one\n\ntwo\n\nthree, mine\n', 'one\n\ntwo\n\nthree\n');
    expect(server.notes.get('cold.md')).toBe('---\nid: c1\n---\none, theirs\n\ntwo\n\nthree, mine\n');
    await flushRawNote(io, 'cold.md', 'one, mine\n\ntwo\n\nthree\n', 'one\n\ntwo\n\nthree\n');
    expect(server.notes.get('cold.md'), 'the same line: held').toBe('---\nid: c1\n---\none, theirs\n\ntwo\n\nthree, mine\n');
    expect(heldDraft('cold.md')).toMatchObject({ md: '---\nid: c1\n---\none, mine\n\ntwo\n\nthree\n', hash: null });
  });
});

describe('the scratchpad, a field and a session note changed elsewhere while text in them is unsaved', () => {
  const G = 'global-notes.md';
  const scratchpad = async (disk: string) => {
    server.notes.set(G, disk);
    const pad = mount(useGlobalNotes);
    await pad.show();
    const ed = liveEditor(disk);
    return { pad, ed, type: async (text: string) => { ed.md = text; await act(async () => { pad.out.current.onEditorUpdate(ed as never); }); } };
  };

  it('scratchpad: another line changed: both are in the note', async () => {
    const { pad, ed, type } = await scratchpad('one\n\ntwo\n\nthree\n');
    server.notes.set(G, 'one, theirs\n\ntwo\n\nthree\n');
    await type('one\n\ntwo\n\nthree, mine\n');
    await wait(5_000);
    expect(server.notes.get(G)).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
    expect(ed.md).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
    expect(pad.out.current.pendingExternal).toBeNull();
    await pad.close();
  });

  it('scratchpad: another writer first at eight saves in a row, never on the same line: not held, and the words land', async () => {
    const { pad, ed, type } = await scratchpad('one\n\ntwo\n\nthree\n');
    let n = 0;
    server.beforeSave = () => { if (n < 8) server.notes.set(G, server.notes.get(G)!.replace(/^one.*/, `one ${++n}`)); };
    await type('one\n\ntwo\n\nthree, mine\n');
    for (let i = 0; i < 40; i++) { await wait(500); expect(pad.out.current.pendingExternal).toBeNull(); }
    expect(server.notes.get(G)).toBe('one 8\n\ntwo\n\nthree, mine\n');
    expect(ed.md).toBe('one 8\n\ntwo\n\nthree, mine\n');
    await pad.close();
  });

  it('scratchpad: the same line changed: held with its banner, over a reopening too, and saved beside on a press', async () => {
    const { pad, type } = await scratchpad('old\n');
    server.notes.set(G, 'theirs\n');
    await type('mine\n');
    await wait(5_000);
    expect(pad.out.current.content).toBe('mine\n');
    expect(pad.out.current.pendingExternal).toMatchObject({ kind: 'deleted', stillThere: true });
    server.notes.set(G, 'theirs, more\n');
    await act(async () => { server.events.get('notes:updated')!({ source: 'notes/global-notes', contentHash: hashOf('theirs, more\n') }); });
    await type('mine, more\n');
    await wait(5_000);
    expect(server.notes.get(G), 'nothing is sent by itself').toBe('theirs, more\n');
    await pad.close();
    const again = mount(useGlobalNotes);
    await again.show();
    expect(again.out.current.content).toBe('mine, more\n');
    await act(async () => { again.out.current.applyExternalChange(); });
    await wait(5_000);
    expect(server.notes.get(G)).toBe('theirs, more\n');
    expect(server.created.get('global-notes (restored).md')).toContain('mine, more\n');
    expect(again.out.current.content).toBe('theirs, more\n');
    expect(again.out.current.pendingExternal).toMatchObject({ kind: 'kept', message: 'global-notes (restored).md' });
    await again.close();
  });

  for (const [what, order] of [['before', 'closed first'], ['after', 'open first']] as const) {
    it(`scratchpad: closed in a restart, opened again and typed in, the closed text's save answered ${what} the new one: the newest text is the note`, async () => {
      server.notes.set(G, 'old\n');
      const panel = mount(useGlobalNotes);
      await panel.show();
      const make = (md: string) => {
        const gone: Array<() => void> = [];
        const ed = { ...liveEditor(md), on: (_e: string, fn: () => void) => { gone.push(fn); }, close: () => { gone.forEach((f) => f()); ed.isDestroyed = true; } };
        return ed;
      };
      const first = make('typed\n');
      server.up = false;
      await act(async () => { panel.out.current.onEditorUpdate(first as never); });
      await act(async () => { first.close(); });
      await wait(2_000);
      expect(panel.out.current.content, 'opened again, it shows the text on its way').toBe('typed\n');
      if (order === 'closed first') server.notes.set(G, 'typed\n'); // that save got through and its answer was lost
      const second = make('typed, and more\n');
      await act(async () => { panel.out.current.onEditorUpdate(second as never); });
      await wait(11_000);
      server.up = true;
      await wait(30_000);
      expect(server.notes.get(G)).toBe('typed, and more\n');
      expect(panel.out.current.pendingExternal).toBeNull();
      expect([...server.created.keys()], 'no stray copy').toEqual([]);
      await panel.close();
    });
  }

  it('scratchpad: a key typed while a change from elsewhere is being read: both are in the note', async () => {
    const { pad, ed, type } = await scratchpad('one\n\ntwo\n\nthree\n');
    server.notes.set(G, 'one, theirs\n\ntwo\n\nthree\n');
    server.readMs = 200;
    await act(async () => { server.events.get('notes:updated')!({ source: 'notes/global-notes', contentHash: hashOf(server.notes.get(G)!) }); });
    await wait(50);
    await type('one\n\ntwo\n\nthree, mine\n');
    await wait(5_000);
    expect(server.notes.get(G)).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
    expect(ed.md).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
    await pad.close();
  });

  /** A field over `disk`, saved with a hash (a memory file) or without one (a task's note). */
  const openField = async (key: string, disk: { text: string }, hashed: boolean) => {
    const save = async (body: string, expected?: string) => {
      answer();
      if (hashed && expected !== hashOf(disk.text)) throw await refused(409);
      disk.text = body;
      return hashed ? { contentHash: hashOf(body) } : {};
    };
    let asked = false;
    const field = mount((text: string) => useFieldContent(key, text, save, hashed ? { contentHash: hashOf(text), onConflict: () => { asked = true; } } : {}));
    const refresh = () => field.show(disk.text);
    /** The page reads the field again when a save of it was refused. */
    const settle = async (ms: number) => { await wait(ms); if (asked) { asked = false; await refresh(); await wait(ms); } };
    await refresh();
    const ed = liveEditor(disk.text);
    return { field, ed, refresh, settle, type: async (text: string) => { ed.md = text; await act(async () => { field.out.current.onEditorUpdate(ed as never); }); } };
  };

  for (const hashed of [true, false]) {
    const kind = hashed ? 'a memory file' : 'a task note';

    it(`${kind}: another line changed: both are kept`, async () => {
      const disk = { text: 'one\n\ntwo\n\nthree\n' };
      const { field, ed, refresh, settle, type } = await openField(`merge-${hashed}`, disk, hashed);
      await type('one\n\ntwo\n\nthree, mine\n');
      disk.text = 'one, theirs\n\ntwo\n\nthree\n';
      if (!hashed) await refresh(); // its change is heard of; a memory file meets it at the save
      await settle(5_000);
      expect(disk.text).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
      expect(ed.md).toBe('one, theirs\n\ntwo\n\nthree, mine\n');
      await field.close();
    });

    it(`${kind}: the same line changed: held with its banner, over a reopening too, nothing goes over the other text`, async () => {
      const disk = { text: 'old\n' };
      const key = `held-${hashed}`;
      const { field, refresh, settle, type } = await openField(key, disk, hashed);
      await type('mine\n');
      disk.text = 'theirs\n';
      if (!hashed) await refresh();
      await settle(5_000);
      expect(field.out.current.content).toBe('mine\n');
      expect(field.out.current.pendingExternal).toMatchObject({ kind: 'conflict', path: key });
      await type('mine, more\n');
      await field.close();
      await wait(5_000);
      expect(disk.text).toBe('theirs\n');
      const again = await openField(key, disk, hashed);
      expect(again.field.out.current.content).toBe('mine, more\n');
      expect(again.field.out.current.pendingExternal).toMatchObject({ kind: 'conflict' });
      await act(async () => { again.field.out.current.applyExternalChange(); });
      expect(again.field.out.current.content).toBe('theirs\n');
      await again.field.close();
      expect(disk.text).toBe('theirs\n');
    });
  }

  it('a field closed at once whose save is refused: held, and there when it is opened again', async () => {
    const disk = { text: 'old\n' };
    const { field, type } = await openField('closed', disk, true);
    disk.text = 'theirs\n';
    await type('mine\n');
    await field.close();
    await wait(5_000);
    expect(disk.text).toBe('theirs\n');
    const again = await openField('closed', disk, true);
    expect(again.field.out.current.content).toBe('mine\n');
    await act(async () => { again.field.out.current.applyExternalChange(); });
    await again.field.close();
  });

  it('typing on over its own saves and their echoes is no change from elsewhere', async () => {
    const disk = { text: 'old\n' };
    const { field, refresh, type } = await openField('echo', disk, false);
    await type('old, one\n');
    await wait(600);
    await type('old, one, two\n');
    await refresh();
    await wait(5_000);
    expect(disk.text).toBe('old, one, two\n');
    expect(field.out.current.pendingExternal).toBeNull();
    await field.close();
  });

  for (const [what, theirs, want] of [
    ['another line', 'one, theirs\n\ntwo\n\nthree', 'one, theirs\n\ntwo\n\nthree, mine'],
    ['the same line', 'one\n\ntwo\n\nthree, theirs', 'one\n\ntwo\n\nthree, mine\n\none\n\ntwo\n\nthree, theirs'],
  ] as const) {
    it(`a session note: ${what} changed: both texts are kept`, async () => {
      const note = mount(useSessionNote);
      await note.show('sx', 'one\n\ntwo\n\nthree');
      await act(async () => { note.out.current.handleChange('one\n\ntwo\n\nthree, mine'); });
      await note.show('sx', theirs);
      expect(note.out.current.note).toBe(want);
      await wait(5_000);
      expect(server.sessionNotes.get('sx')).toBe(want);
      await note.close();
    });
  }

  it('a session note never answered after it closed is there when it is opened again', async () => {
    const note = mount(useSessionNote);
    await note.show('sy', 'old');
    await act(async () => { note.out.current.handleChange('typed'); });
    server.up = false;
    await note.close();
    await wait(KEEP_SAVING_LIMIT_MS);
    server.up = true;
    const again = mount(useSessionNote);
    await again.show('sy', 'old');
    expect(again.out.current.note).toBe('typed');
    await wait(5_000);
    expect(server.sessionNotes.get('sy')).toBe('typed');
    await again.close();
  });
});

describe('a save already sent never goes over what another writer wrote meanwhile', () => {
  const lines = (a: string, c: string) => `${a}\n\ntwo\n\n${c}`;

  /** A task's field as TaskFieldEditor wires it: the page hears of a change only when `refresh` is called. */
  const openTaskField = async (key: string, disk: { text: string }) => {
    const save = async (body: string, expected?: string) => {
      answer();
      judge(disk.text, body, expected);
      disk.text = body;
      if (server.loseAnswer) { server.loseAnswer = false; throw new TypeError('Failed to fetch'); }
      return { contentHash: computeContentHashClient(body) };
    };
    const field = mount((text: string) => useFieldContent(key, text, save, { contentHash: computeContentHashClient(text) }));
    await field.show(disk.text);
    const ed = liveEditor(disk.text);
    return { field, ed, refresh: () => field.show(disk.text), type: async (text: string) => { ed.md = text; await act(async () => { field.out.current.onEditorUpdate(ed as never); }); } };
  };

  for (const closed of [true, false]) {
    it(`a session note ${closed ? 'closed' : 'open'} in a restart, changed by an agent before it is sent again: both are kept`, async () => {
      server.sessionNotes.set('v1', lines('one', 'three'));
      const note = mount(useSessionNote);
      await note.show('v1', lines('one', 'three'));
      server.up = false;
      await act(async () => { note.out.current.handleChange(lines('one', 'three, mine')); });
      if (closed) await note.close(); else await wait(1_500);
      server.sessionNotes.set('v1', lines('one, agent', 'three'));
      server.up = true;
      await wait(30_000);
      expect(server.sessionNotes.get('v1')).toBe(lines('one, agent', 'three, mine'));
      if (!closed) { expect(note.out.current.note).toBe(lines('one, agent', 'three, mine')); await note.close(); }
    });

    it(`a task field ${closed ? 'closed' : 'open'} in a restart, changed by an agent before it is sent again: both are kept`, async () => {
      const disk = { text: lines('one', 'three') };
      const { field, ed, type } = await openTaskField(`v-${closed}`, disk);
      server.up = false;
      await type(lines('one', 'three, mine'));
      if (closed) await field.close(); else await wait(1_500);
      disk.text = lines('one, agent', 'three');
      server.up = true;
      await wait(30_000);
      expect(disk.text).toBe(lines('one, agent', 'three, mine'));
      if (!closed) { expect(ed.md).toBe(disk.text); await field.close(); }
    });
  }

  // The landed text already has the closed editor's words: merged again from the version before them, they came twice.
  it.each([
    ['the line above a new one', 'beta', 'beta\nmine', 'beta changed\nagent'],
    ['the line under a new first one', 'delta\neta', 'mine\ndelta\neta', 'delta agent\neta'],
    ['a line, and a second merge would conflict', 'gam\ngam\ngam\ngam', 'gam\ngam mine\ngam\ngam\nlast', 'gam\ngam\ngam\ngam\nagent'],
    ['a line far away', 'a\n\nb\n\nc', 'a mine\n\nb\n\nc', 'a\n\nb\n\nc agent'],
  ])('closed in a restart while an agent changes %s: the save lands merged once, and nothing is held', async (what, base, mine, agent) => {
    const merge = threeWayMerge(base, mine, agent);
    expect(merge.ok).toBe(true);
    const id = `once ${what}`;
    server.sessionNotes.set(id, base);
    const note = mount(useSessionNote);
    await note.show(id, base);
    const disk = { text: base };
    const { field, ed, type } = await openTaskField(id, disk);
    server.up = false;
    await act(async () => { note.out.current.handleChange(mine); });
    await type(mine);
    await note.close();
    await field.close();
    ed.isDestroyed = true;
    server.sessionNotes.set(id, agent);
    disk.text = agent;
    server.up = true;
    await wait(60_000);
    expect({ note: server.sessionNotes.get(id), field: disk.text }).toEqual({ note: merge.merged, field: merge.merged });
    expect([heldDraft(`session-note:${id}`), heldDraft(`field:${id}`)]).toEqual([undefined, undefined]);
  });

  it('a session note: the same line changed by an agent: the other text goes under what is typed', async () => {
    server.sessionNotes.set('v2', 'agent');
    const note = mount(useSessionNote);
    await note.show('v2', 'old');
    await act(async () => { note.out.current.handleChange('mine'); });
    await wait(10_000);
    expect(server.sessionNotes.get('v2')).toBe('mine\n\nagent');
    expect(note.out.current).toMatchObject({ note: 'mine\n\nagent', saveStatus: 'idle' });
    await note.close();
  });

  it('a session note closed on the same line an agent changed: the agent\'s text stays, the typed one is held and offered back', async () => {
    server.sessionNotes.set('v3', 'agent');
    const note = mount(useSessionNote);
    await note.show('v3', 'old');
    await act(async () => { note.out.current.handleChange('mine'); });
    await note.close();
    await wait(5_000);
    expect(server.sessionNotes.get('v3')).toBe('agent');
    const again = mount(useSessionNote);
    await again.show('v3', 'agent');
    expect(again.out.current.note).toBe('mine\n\nagent');
    await wait(5_000);
    expect(server.sessionNotes.get('v3')).toBe('mine\n\nagent');
    await again.close();
  });

  it('a task field: the same line changed by an agent: held with its banner, which the next key keeps and "Load latest" ends', async () => {
    const disk = { text: 'old' };
    const { field, ed, type, refresh } = await openTaskField('v-same', disk);
    disk.text = 'agent';
    await type('mine');
    await wait(5_000);
    expect(field.out.current.pendingExternal).toMatchObject({ kind: 'conflict' });
    await type('mine, more'); // the page has not heard of the agent's text yet
    await wait(5_000);
    expect(field.out.current.pendingExternal).toMatchObject({ kind: 'conflict' });
    expect(disk.text).toBe('agent');
    await act(async () => { field.out.current.applyExternalChange(); });
    expect(ed.md).toBe('agent');
    expect([...server.created].find(([at]) => at.startsWith('Kept text/'))?.[1], 'what it took out has a note of its own').toContain('mine, more');
    expect(field.out.current.pendingExternal).toMatchObject({ kind: 'kept' });
    await refresh();
    await type('agent, and mine');
    await wait(5_000);
    expect(disk.text).toBe('agent, and mine');
    await field.close();
  });

  it('a task field: "Load latest" that cannot keep the text leaves both texts where they are', async () => {
    const disk = { text: 'old' };
    const { field, ed, type } = await openTaskField('v-nokeep', disk);
    disk.text = 'agent';
    await type('mine');
    await wait(5_000);
    server.up = false;
    await act(async () => { field.out.current.applyExternalChange(); });
    await wait(1_000);
    server.up = true;
    await wait(5_000);
    expect(disk.text).toBe('agent');
    expect(ed.md).toBe('mine');
    expect(field.out.current.pendingExternal).toMatchObject({ kind: 'conflict', message: 'Failed to fetch' });
    await field.close();
  });

  for (const next of ['nothing', 'more']) {
    it(`a save that landed and lost its answer is no conflict with itself (typed since: ${next})`, async () => {
      server.sessionNotes.set('v4', 'old');
      const disk = { text: 'old' };
      const note = mount(useSessionNote);
      await note.show('v4', 'old');
      const f = await openTaskField(`v-lost-${next}`, disk);
      server.loseAnswer = true;
      await act(async () => { note.out.current.handleChange('typed'); });
      await wait(1_050);
      server.loseAnswer = true;
      await f.type('typed');
      await wait(550);
      expect([server.sessionNotes.get('v4'), disk.text]).toEqual(['typed', 'typed']);
      const want = next === 'more' ? 'typed on' : 'typed';
      if (next === 'more') {
        await act(async () => { note.out.current.handleChange(want); });
        await f.type(want);
      }
      await note.close();
      await f.field.close();
      await wait(30_000);
      expect([server.sessionNotes.get('v4'), disk.text]).toEqual([want, want]);
      expect([heldDraft('session-note:v4'), heldDraft(`field:v-lost-${next}`)]).toEqual([undefined, undefined]);
    });
  }

  it('a save out while the next one is typed: the older one refused after it says nothing, and never goes over it', async () => {
    const disk = { text: 'old' };
    const late: Array<() => void> = [];
    let slow = true;
    const save = async (body: string, expected?: string) => {
      if (slow) { slow = false; await new Promise<void>((r) => { late.push(r); }); }
      judge(disk.text, body, expected);
      disk.text = body;
      return { contentHash: computeContentHashClient(body) };
    };
    const field = mount((text: string) => useFieldContent('v-slow', text, save, { contentHash: computeContentHashClient(text) }));
    await field.show('old');
    const ed = liveEditor('old');
    const type = async (t: string) => { ed.md = t; await act(async () => { field.out.current.onEditorUpdate(ed as never); }); await wait(600); };
    await type('one');
    await type('one two');
    expect(disk.text).toBe('one two');
    await act(async () => { late[0]!(); });
    await wait(5_000);
    expect(disk.text).toBe('one two');
    expect(field.out.current).toMatchObject({ content: 'one two', saveStatus: 'saved', pendingExternal: null });
    await field.close();
  });

  it('two saves of a field out at once settle on Saved', async () => {
    const disk = { text: 'old' };
    const gates: Array<() => void> = [];
    const save = async (body: string, expected?: string) => {
      await new Promise<void>((r) => { gates.push(r); });
      judge(disk.text, body, expected);
      disk.text = body;
      return { contentHash: computeContentHashClient(body) };
    };
    const field = mount(() => useFieldContent('v-two', 'old', save, { contentHash: computeContentHashClient('old') }));
    await field.show();
    const ed = liveEditor('old');
    for (const text of ['one', 'one two']) {
      ed.md = text;
      await act(async () => { field.out.current.onEditorUpdate(ed as never); });
      await wait(600);
    }
    for (let i = 0; i < 6; i++) { await act(async () => { gates.shift()?.(); }); await wait(700); }
    expect(disk.text).toBe('one two');
    expect(field.out.current.saveStatus).toBe('saved');
    await field.close();
  });

  for (const next of ['a key', 'Done', 'the panel closing']) {
    it(`a session note: ${next} between a refused save and the merged text on screen keeps the agent's words`, async () => {
      server.sessionNotes.set('v5', lines('one', 'three'));
      const note = mount(useSessionNote);
      await note.show('v5', lines('one', 'three'));
      await act(async () => { note.out.current.handleChange(lines('one', 'three, mine')); });
      server.sessionNotes.set('v5', lines('one, agent', 'three'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000); // refused; nothing is drawn before this act ends
        if (next === 'a key') note.out.current.handleChange(lines('one', 'three, mine!'));
        if (next === 'Done') note.out.current.finish();
        if (next === 'the panel closing') void note.close();
      });
      await wait(5_000);
      expect(server.sessionNotes.get('v5')).toBe(lines('one, agent', next === 'a key' ? 'three, mine!' : 'three, mine'));
      if (next !== 'the panel closing') await note.close();
    });
  }

  it('a session note and a field closed in an outage, opened again and typed on, meet an agent\'s text once: no line twice', async () => {
    const disk = { text: '' };
    server.sessionNotes.set('v6', '');
    server.up = false;
    const first = mount(useSessionNote);
    await first.show('v6', '');
    await act(async () => { first.out.current.handleChange('hello'); });
    await first.close();
    const f1 = await openTaskField('v-twice', disk);
    await f1.type('hello');
    await f1.field.close();
    const again = mount(useSessionNote);
    await again.show('v6', '');
    const f2 = await openTaskField('v-twice', disk);
    expect([again.out.current.note, f2.field.out.current.content]).toEqual(['hello', 'hello']);
    await act(async () => { again.out.current.handleChange('hello world'); });
    await f2.type('hello world');
    server.sessionNotes.set('v6', 'agent');
    disk.text = 'agent';
    server.up = true;
    await wait(30_000);
    const all = server.sessionNotes.get('v6')!;
    expect([all.split('hello').length, all.split('agent').length]).toEqual([2, 2]);
    expect(disk.text).not.toMatch(/hello[^]*hello/);
    expect(f2.field.out.current.content).toContain('hello world');
    await again.close();
    await f2.field.close();
    forgetHeld('field:v-twice');
  });

  it('an older version read late, after the merge with it landed, takes nothing out of what is typed since', async () => {
    const disk = { text: lines('one', 'three') };
    const { field, type } = await openTaskField('v-late', disk);
    const agent = lines('one, agent', 'three');
    disk.text = agent;
    await type(lines('one', 'three, mine'));
    await wait(1_000);
    expect(disk.text).toBe(lines('one, agent', 'three, mine'));
    await type(lines('one, agent', 'three, mine, more'));
    await field.show(agent);
    await wait(5_000);
    expect(disk.text).toBe(lines('one, agent', 'three, mine, more'));
    expect(field.out.current.pendingExternal).toBeNull();
    await field.close();

    server.sessionNotes.set('v-late', agent);
    const note = mount(useSessionNote);
    await note.show('v-late', lines('one', 'three'));
    await act(async () => { note.out.current.handleChange(lines('one', 'three, mine')); });
    await wait(3_000);
    expect(server.sessionNotes.get('v-late')).toBe(lines('one, agent', 'three, mine'));
    await act(async () => { note.out.current.handleChange(lines('one, agent', 'three, mine, more')); });
    await note.show('v-late', agent);
    await wait(5_000);
    expect(server.sessionNotes.get('v-late')).toBe(lines('one, agent', 'three, mine, more'));
    await note.close();
  });
});

describe('text from elsewhere reaches the open field\'s editor', () => {
  /** Fields in the real panel; `at` is the one shown. */
  const fieldPage = async (key: string, disks: Record<string, string>) => {
    const box = doc().createElement('div');
    doc().body.appendChild(box);
    const root = createRoot(box);
    let field!: ReturnType<typeof useFieldContent>;
    const saves: string[] = [];
    const saveOf = Object.fromEntries(Object.keys(disks).map((k) => [k, async (body: string) => { answer(); saves.push(body); disks[k] = body; return {}; }]));
    const Page = ({ k, text }: { k: string; text: string }) => {
      field = useFieldContent(k, text, saveOf[k]!);
      return createElement(MarkdownEditorPanel as never, { content: field.content, onEditorUpdate: field.onEditorUpdate, saveStatus: field.saveStatus, docId: k, pendingExternal: field.pendingExternal } as never);
    };
    const show = async (k: string) => { await act(async () => { root.render(createElement(Page as never, { k, text: disks[k] } as never)); }); await wait(0); };
    await show(key);
    return {
      show, saves,
      field: () => field,
      text: () => server.editors.at(-1)!.md,
      type: (t: string) => act(async () => { server.editors.at(-1)!.type(t); }),
      close: () => act(async () => { root.unmount(); }),
    };
  };

  it('a key typed and undone, then the field changed elsewhere: shown, not saved by that, and the next key keeps both', async () => {
    const disks = { undone: 'one\n\ntwo\n\nthree\n' };
    const page = await fieldPage('undone', disks);
    await page.type('one\n\ntwo\n\nthreex\n');
    await wait(100);
    await page.type('one\n\ntwo\n\nthree\n');
    await wait(2_000);
    disks.undone = 'one, agent\n\ntwo\n\nthree\n';
    await page.show('undone');
    expect(page.text()).toBe('one, agent\n\ntwo\n\nthree\n');
    await wait(2_000);
    expect(page.saves, 'showing it is not typing').toEqual([]);
    // The same text comes round twice, and the state has it already the second time.
    await page.type('one, agent\n\ntwo\n\nthreex\n');
    await page.type('one, agent\n\ntwo\n\nthree\n');
    await wait(2_000);
    disks.undone = 'one, agent again\n\ntwo\n\nthree\n';
    await page.show('undone');
    await page.type(page.text().replace('three', 'three mine'));
    await wait(2_000);
    expect(disks.undone).toBe('one, agent again\n\ntwo\n\nthree mine\n');
    await page.close();
  });

  it('"Load latest" within half a second of a key shows the latest, and the next key keeps it', async () => {
    const disks = { latest: 'old\n' };
    const page = await fieldPage('latest', disks);
    await page.type('mine\n');
    disks.latest = 'theirs\n';
    await page.show('latest');
    await wait(2_000);
    expect(page.field().pendingExternal).toMatchObject({ kind: 'conflict' });
    await page.type('mine!\n');
    await wait(100);
    await act(async () => { page.field().applyExternalChange(); });
    expect(page.text()).toBe('theirs\n');
    await wait(2_000);
    expect(page.saves).toEqual([]);
    await page.type('theirs+\n');
    await wait(2_000);
    expect(disks.latest).toBe('theirs+\n');
    await page.close();
  });

  it.each(['the banner is up', '"Load latest" was pressed'])('a save waiting for its next try is not sent once %s', async (when) => {
    const key = `retry ${when}`;
    const disks = { [key]: 'old\n' };
    const page = await fieldPage(key, disks);
    server.up = false;
    await page.type('mine\n');
    await wait(1_500);
    server.up = true;
    disks[key] = 'theirs\n';
    await page.show(key);
    expect(page.field().pendingExternal).toMatchObject({ kind: 'conflict' });
    if (when !== 'the banner is up') await act(async () => { page.field().applyExternalChange(); });
    await wait(40_000);
    expect(page.saves).toEqual([]);
    expect(disks[key]).toBe('theirs\n');
    expect(page.text()).toBe(when === 'the banner is up' ? 'mine\n' : 'theirs\n');
    await page.close();
  });

  it('another field opened: its text never goes into the editor of the one before', async () => {
    const disks = { left: 'left text\n', next: 'next text\n' };
    const page = await fieldPage('left', disks);
    await page.type('left typed\n');
    const before = server.editors.at(-1)!;
    await page.show('next');
    expect(before.md).toBe('left typed\n');
    expect(page.text()).toBe('next text\n');
    await wait(2_000);
    expect(disks).toEqual({ left: 'left typed\n', next: 'next text\n' });
    await page.close();
  });

  it('a field closed in an outage, opened again and typed in: the text held when the first save gave up is let go once the newer one lands', async () => {
    const disks = { gaveup: 'old\n' };
    const page = await fieldPage('gaveup', disks);
    await page.type('first\n');
    server.up = false;
    await page.close();
    await wait(1_000);
    const again = await fieldPage('gaveup', disks);
    expect(again.text()).toBe('first\n');
    await wait(KEEP_SAVING_LIMIT_MS + 1_000);
    expect(heldDraft('field:gaveup')).toMatchObject({ md: 'first\n' });
    server.up = true;
    await again.type('first and more\n');
    await wait(2_000);
    expect(disks.gaveup).toBe('first and more\n');
    expect(heldDraft('field:gaveup')).toBeUndefined();
    await again.close();
  });

  it('a save lets go of its own field\'s earlier text only: words held from another view stay', async () => {
    const disks = { other: 'old\n' };
    const page = await fieldPage('other', disks);
    await page.type('mine\n');
    setHeld('field:other', { md: 'words of another view\n', base: 'old\n', hash: null, stillThere: true });
    await wait(2_000);
    expect(disks.other).toBe('mine\n');
    expect(heldDraft('field:other')).toMatchObject({ md: 'words of another view\n' });
    forgetHeld('field:other');
    await page.close();
  });

  it('a session note closed in an outage, opened again and typed in: the older held text is let go too', async () => {
    const first = mount(useSessionNote);
    await first.show('sz', 'old');
    await act(async () => { first.out.current.handleChange('first'); });
    server.up = false;
    await first.close();
    await wait(1_000);
    const again = mount(useSessionNote);
    await again.show('sz', 'old');
    expect(again.out.current.note).toBe('first');
    await wait(KEEP_SAVING_LIMIT_MS + 1_000);
    expect(heldDraft('session-note:sz')).toMatchObject({ md: 'first' });
    server.up = true;
    await act(async () => { again.out.current.handleChange('first and more'); });
    await wait(3_000);
    expect(server.sessionNotes.get('sz')).toBe('first and more');
    expect(heldDraft('session-note:sz')).toBeUndefined();
    await again.close();
  });

  it('scratchpad: a text another view could not save is shown in an editor typed in before', async () => {
    const G = 'global-notes.md';
    server.notes.set(G, 'old\n');
    const pad = mount(useGlobalNotes);
    await pad.show();
    const ed = {
      md: 'old\n', isDestroyed: false, on: () => {}, storage: { markdown: { getMarkdown: () => ed.md } },
      state: {},
      view: { dispatch: (tr: { body: string }) => { ed.md = tr.body; } },
    };
    await act(async () => { pad.out.current.onEditorUpdate(ed as never); }); // a key typed and undone
    await wait(2_000);
    holdDepartedText(G, { md: 'held\n', base: 'old\n', hash: hashOf('old\n'), stillThere: true });
    server.notes.set(G, 'theirs\n');
    await act(async () => { server.events.get('notes:updated')!({ source: 'notes/global-notes', contentHash: hashOf('theirs\n') }); });
    await wait(2_000);
    expect(pad.out.current.pendingExternal).toMatchObject({ kind: 'deleted' });
    expect(ed.md).toBe('held\n');
    expect(server.notes.get(G)).toBe('theirs\n');
    forgetHeld(G);
    await pad.close();
  });
});

describe('nothing from elsewhere is written under a word being composed by an input method', () => {
  const say = (type: string) => { const e = new (globalThis as unknown as { window: { Event: typeof Event } }).window.Event(type, { bubbles: true }); doc().body.dispatchEvent(e); };
  const both = 'one, theirs\n\nwo m\n';

  it('a note: a save that met another writer waits for the word, then merges and lands', async () => {
    server.notes.set('ime.md', 'one\n\ntwo\n');
    const note = mount(useNoteContent);
    await note.show('ime.md');
    const ed = liveEditor('one\n\ntwo\n');
    server.notes.set('ime.md', 'one, theirs\n\ntwo\n');
    say('compositionstart');
    ed.md = 'one\n\nwo m\n';
    await act(async () => { note.out.current.onEditorUpdate(ed as never); });
    await wait(5_000);
    expect(ed.md).toBe('one\n\nwo m\n');
    ed.md = 'one\n\npicked\n';
    say('compositionend');
    await act(async () => { note.out.current.onEditorUpdate(ed as never); });
    await wait(3_000);
    expect(server.notes.get('ime.md')).toBe('one, theirs\n\npicked\n');
    expect(ed.md).toBe('one, theirs\n\npicked\n');
    await note.close();
  });

  it('the scratchpad waits too', async () => {
    server.notes.set('global-notes.md', 'one\n\ntwo\n');
    const pad = mount(useGlobalNotes);
    await pad.show();
    const ed = liveEditor('one\n\ntwo\n');
    const type = async (text: string) => { ed.md = text; await act(async () => { pad.out.current.onEditorUpdate(ed as never); }); };
    server.notes.set('global-notes.md', 'one, theirs\n\ntwo\n');
    say('compositionstart');
    await type('one\n\nwo m\n');
    await wait(5_000);
    expect(ed.md).toBe('one\n\nwo m\n');
    say('compositionend');
    await wait(3_000);
    expect(ed.md).toBe(both);
    expect(server.notes.get('global-notes.md')).toBe(both);
    await pad.close();
  });

  it('a task field waits, both for a change the page hears of and for one a save meets', async () => {
    const disk = { text: 'one\n\ntwo' };
    const save = async (body: string, expected?: string) => { judge(disk.text, body, expected); disk.text = body; return { contentHash: computeContentHashClient(body) }; };
    const field = mount((text: string) => useFieldContent('ime', text, save, { contentHash: computeContentHashClient(text) }));
    await field.show(disk.text);
    const ed = liveEditor(disk.text);
    disk.text = 'one, theirs\n\ntwo';
    say('compositionstart');
    ed.md = 'one\n\nwo m';
    await act(async () => { field.out.current.onEditorUpdate(ed as never); });
    await wait(5_000);
    await field.show(disk.text);
    await wait(1_000);
    expect(ed.md).toBe('one\n\nwo m');
    say('compositionend');
    await wait(3_000);
    expect(ed.md).toBe(both.trim());
    expect(disk.text).toBe(both.trim());
    await field.close();
  });

  it.each([['one\n\npicked'], ['one\n\nwo men']])('a task field does not take its own earlier saves for news (%j)', async (picked) => {
    const disk = { text: 'one\n\ntwo' };
    const save = async (body: string, expected?: string) => {
      await new Promise((r) => setTimeout(r, 150));
      judge(disk.text, body, expected); disk.text = body; return { contentHash: computeContentHashClient(body) };
    };
    const field = mount((text: string) => useFieldContent('ime3', text, save, { contentHash: computeContentHashClient(text) }));
    await field.show(disk.text);
    const ed = liveEditor(disk.text);
    const written = vi.spyOn(ed.view, 'dispatch');
    const type = async (text: string) => { ed.md = text; await act(async () => { field.out.current.onEditorUpdate(ed as never); }); };
    say('compositionstart');
    await type('one\n\nwo');
    await wait(550);
    await field.show('one\n\nwo'); // heard of before its answer
    await wait(300);
    await type('one\n\nwo men');
    await wait(900);
    await field.show('one\n\nwo men'); // heard of after its answer
    expect(written).not.toHaveBeenCalled();
    if (picked !== ed.md) await type(picked);
    say('compositionend');
    for (let i = 0; i < 20; i++) await wait(100);
    expect(field.out.current.pendingExternal).toBeNull();
    expect(ed.md).toBe(picked);
    expect(disk.text).toBe(picked);
    await field.close();
  });

  it.each([['heard of first', true], ['met by a save', false]])('a session note waits, the change %s', async (_how, heard) => {
    const id = `ime-${heard}`;
    server.sessionNotes.set(id, 'one\n\ntwo\n\nthree');
    const note = mount(useSessionNote);
    await note.show(id, 'one\n\ntwo\n\nthree');
    const type = (text: string) => act(async () => { note.out.current.handleChange(text); });
    say('compositionstart');
    await type('one\n\nwo m\n\nthree');
    server.sessionNotes.set(id, 'one, first\n\ntwo\n\nthree');
    if (heard) await note.show(id, 'one, first\n\ntwo\n\nthree');
    server.sessionNotes.set(id, 'one, first\n\ntwo\n\nthree, second'); // only a save tells of it
    await wait(4_000);
    expect(note.out.current.note).toBe('one\n\nwo m\n\nthree');
    await type('one\n\npicked\n\nthree');
    say('compositionend');
    for (let i = 0; i < 60; i++) await wait(100);
    expect(server.sessionNotes.get(id)).toBe('one, first\n\npicked\n\nthree, second');
    expect(note.out.current.note).toBe('one, first\n\npicked\n\nthree, second');
    await note.close();
  });

  it('a locked note, saved in the pause of a word, waits with the change it hears of', async () => {
    Object.assign(locked, { text: 'one\n\ntwo\n', hash: 'h0', saves: 0 });
    const note = mount(useLockedNoteEditor);
    await note.show('secret.md');
    await act(async () => { await note.out.current.show(); });
    const ed = liveEditor('one\n\ntwo\n');
    const type = async (text: string) => { ed.md = text; await act(async () => { note.out.current.onEditorUpdate(ed as never); }); };
    say('compositionstart');
    await type('one\n\nwo m\n');
    await wait(2_000);
    expect(locked.saves).toBe(1);
    Object.assign(locked, { text: both, hash: 'h2' });
    await act(async () => { server.events.get('notes:updated')!({ source: 'notes/secret', contentHash: 'h2' }); });
    await wait(1_000);
    expect(ed.md).toBe('one\n\nwo m\n');
    ed.md = 'one\n\npicked\n';
    say('compositionend');
    await type(ed.md);
    await wait(3_000);
    expect(ed.md).toBe('one, theirs\n\npicked\n');
    expect(locked.text).toBe(ed.md);
    await note.close();
  });

  it('a task field takes in only the newest of two versions that came meanwhile', async () => {
    const v0 = 'one\n\ntwo\n\nthree';
    const v1 = 'one, first\n\ntwo\n\nthree';
    const v2 = 'one, first\n\ntwo\n\nthree, second';
    const disk = { text: v0 };
    const save = async (body: string, expected?: string) => {
      await new Promise((r) => setTimeout(r, 150));
      judge(disk.text, body, expected); disk.text = body; return { contentHash: computeContentHashClient(body) };
    };
    const field = mount((text: string) => useFieldContent('ime2', text, save, { contentHash: computeContentHashClient(text) }));
    await field.show(v0);
    const ed = liveEditor(v0);
    const type = async (text: string) => { ed.md = text; await act(async () => { field.out.current.onEditorUpdate(ed as never); }); };
    say('compositionstart');
    await type('one\n\nwo m\n\nthree');
    disk.text = v1;
    await field.show(v1);
    disk.text = v2; // only a refused save tells of it
    await wait(3_000);
    expect(ed.md).toBe('one\n\nwo m\n\nthree');
    ed.md = 'one\n\npicked\n\nthree';
    say('compositionend');
    await type(ed.md);
    for (let i = 0; i < 50; i++) await wait(100); // short steps: one long one runs the two in another order
    expect(disk.text).toBe('one, first\n\npicked\n\nthree, second');
    expect(ed.md).toBe(disk.text);
    await field.close();
  });
});

describe('the page goes with words unsaved (a crash, a closed window): the next one brings them back', () => {
  const disk = new Map<string, import('../../web/src/components/notes/unsaved-copies').UnsavedCopy>();
  beforeEach(() => {
    disk.clear();
    newPageForTests();
    resetRecoverForTests();
    setCopiesAdapterForTests({
      get: async (k) => disk.get(k) ?? null,
      put: async (k, r) => { disk.set(k, r); },
      delete: async (k) => { disk.delete(k); },
      keysWithPrefix: async (prefix) => [...disk.keys()].filter((k) => k.startsWith(prefix)),
      agesOldestFirst: async () => [...disk].map(([key, r]) => ({ key, updatedAt: r.updatedAt })),
    });
  });
  const G = 'global-notes.md';
  /** Open the note at `path`, type `md`, and let the page go without a word: no unmount, no flush. */
  async function typedAndGone(path: string, before: string, md: string, meanwhile: () => void) {
    server.notes.set(path, before);
    const note = mount(useNoteContent);
    await note.show(path);
    const ed = liveEditor(before);
    meanwhile();
    ed.md = md;
    await act(async () => { note.out.current.onEditorUpdate(ed as never); });
    await wait(3_000);
    await copiesSettled();
    newPageForTests();
    forgetHeld(path);
    clearNoteContentCache();
    // The old page's own timers stop with it.
    vi.clearAllTimers();
  }
  const nextPage = async () => {
    const told: string[] = [];
    const done = recoverUnsavedNotes((r) => told.push(r.beside));
    await wait(10_000);
    await done;
    await copiesSettled();
    return told;
  };

  it('a save the server never answered: the words are in the note', async () => {
    await typedAndGone('gone.md', 'one\n\ntwo\n', 'one\n\ntwo typed\n', () => { server.up = false; });
    server.up = true;
    server.notes.set('gone.md', 'one, theirs\n\ntwo\n');
    expect(await nextPage()).toEqual([]);
    expect(server.notes.get('gone.md')).toBe('one, theirs\n\ntwo typed\n');
    expect(disk.size, 'nothing is left to bring back again').toBe(0);
  });

  it('a conflict nobody settled: the words are beside the note, and the person is told where', async () => {
    await typedAndGone('fight.md', 'old\n', 'typed\n', () => { server.notes.set('fight.md', 'theirs\n'); });
    expect(await nextPage()).toEqual(['fight (restored).md']);
    expect(server.notes.get('fight.md')).toBe('theirs\n');
    expect(server.created.get('fight (restored).md')).toContain('typed\n');
    expect(disk.size).toBe(0);
  });

  it('a note deleted meanwhile: the words are in a note of their own', async () => {
    await typedAndGone('cut.md', 'old\n', 'typed\n', () => { server.notes.set('cut.md', 'theirs\n'); });
    server.notes.delete('cut.md');
    expect(await nextPage()).toEqual(['cut (restored).md']);
    expect(server.created.get('cut (restored).md')).toContain('typed\n');
    expect(server.notes.has('cut.md'), 'the deleted note stays deleted').toBe(false);
  });

  it('the scratchpad, held over the same line: the words are beside it', async () => {
    server.notes.set(G, 'old\n');
    const pad = mount(useGlobalNotes);
    await pad.show();
    const ed = liveEditor('old\n');
    server.notes.set(G, 'theirs\n');
    ed.md = 'mine\n';
    await act(async () => { pad.out.current.onEditorUpdate(ed as never); });
    await wait(3_000);
    await copiesSettled();
    newPageForTests();
    forgetHeld(G);
    vi.clearAllTimers();
    expect(await nextPage()).toEqual(['global-notes (restored).md']);
    expect(server.created.get('global-notes (restored).md')).toContain('mine\n');
  });

  /** The task field of the page that is on now, over `disk`. */
  const openField = async (key: string, disk: { text: string }) => {
    const save = async (body: string, expected?: string) => {
      answer();
      judge(disk.text, body, expected);
      disk.text = body;
      return { contentHash: computeContentHashClient(body) };
    };
    const field = mount((text: string) => useFieldContent(key, text, save, { contentHash: computeContentHashClient(text) }));
    await field.show(disk.text);
    const ed = liveEditor(disk.text);
    return { field, ed, refresh: () => field.show(disk.text), type: async (text: string) => { ed.md = text; await act(async () => { field.out.current.onEditorUpdate(ed as never); }); } };
  };
  /** A copy a page that is gone left. */
  const left = (path: string, words: { md: string; base: string | null; hash: string | null; older?: string[] }) =>
    disk.set('gonepage x', { key: 'gonepage x', path, updatedAt: 1, ...words });

  it('a new note whose file was never read: its words go into the file made for it, never into another note of its name', async () => {
    for (const hash of [null, 'unread']) {
      server.notes.set('Untitled.md', '---\nid: made\n---\n');
      left('Untitled.md', { md: 'first words\n', base: '', hash });
      expect(await nextPage()).toEqual([]);
      expect(server.notes.get('Untitled.md')).toContain('first words\n');
      resetRecoverForTests();
      server.notes.set('Untitled.md', 'theirs\n');
      left('Untitled.md', { md: 'first words\n', base: '', hash });
      expect(await nextPage()).toEqual(['Untitled (restored).md']);
      expect(server.notes.get('Untitled.md')).toBe('theirs\n');
      expect(server.created.get('Untitled (restored).md')).toContain('first words\n');
      resetRecoverForTests();
      server.created.clear();
    }
  });

  it('two texts of one note: both come back', async () => {
    server.notes.set('both.md', 'now\n');
    left('both.md', { md: 'newest\n', base: 'old\n', hash: hashOf('old\n'), older: ['older\n'] });
    expect((await nextPage()).sort()).toEqual(['both (restored 2).md', 'both (restored).md']);
    expect([...server.created.values()].join()).toContain('newest\n');
    expect([...server.created.values()].join()).toContain('older\n');
    expect(disk.size).toBe(0);
  });

  it('two texts of a field that is not open: the newest shows when it opens, the older has a note', async () => {
    left('field:f1', { md: 'mine', base: 'old', hash: null, older: ['earlier'] });
    expect(await nextPage()).toEqual(['Kept text/f1 (restored).md']);
    expect(server.created.get('Kept text/f1 (restored).md')).toContain('earlier');
    const f1 = { text: 'old' };
    const { field } = await openField('f1', f1);
    await wait(3_000);
    expect(f1.text).toBe('mine');
    await field.close();
  });

  it('a field open as its text comes back shows it, and saves it merged', async () => {
    const f2 = { text: 'one, agent\n\ntwo' };
    const { field, ed, type } = await openField('f2', f2);
    left('field:f2', { md: 'one\n\ntwo, mine', base: 'one\n\ntwo', hash: computeContentHashClient('one\n\ntwo') });
    expect(await nextPage()).toEqual([]);
    expect(f2.text).toBe('one, agent\n\ntwo, mine');
    await type(`${f2.text}, more`);
    await wait(3_000);
    expect(f2.text).toBe('one, agent\n\ntwo, mine, more');
    expect(ed.md).toBe(f2.text);
    await field.close();
  });

  it('a field being typed in as its text comes back: that text has a note of its own', async () => {
    const f3 = { text: 'old' };
    const { field, type } = await openField('f3', f3);
    server.up = false;
    await type('typed now');
    left('field:f3', { md: 'left behind', base: 'old', hash: null });
    const going = nextPage();
    server.up = true;
    expect(await going).toEqual(['Kept text/f3 (restored).md']);
    expect(server.created.get('Kept text/f3 (restored).md')).toContain('left behind');
    await wait(5_000);
    expect(f3.text).toBe('typed now');
    await field.close();
  });

  it('a session note open as its text comes back shows it, and saves it', async () => {
    server.sessionNotes.set('s9', 'one\n\ntwo');
    const note = mount(useSessionNote);
    await note.show('s9', 'one\n\ntwo');
    left('session-note:s9', { md: 'one\n\ntwo, mine', base: 'one\n\ntwo', hash: null });
    expect(await nextPage()).toEqual([]);
    expect(note.out.current.note).toBe('one\n\ntwo, mine');
    expect(server.sessionNotes.get('s9')).toBe('one\n\ntwo, mine');
    await note.close();
  });

  it('words merged into the note and then deleted again leave no copy', async () => {
    server.notes.set('undone.md', 'one\n\ntwo\n');
    const note = mount(useNoteContent);
    await note.show('undone.md');
    const ed = liveEditor('one\n\ntwo\n');
    server.notes.set('undone.md', 'one, theirs\n\ntwo\n');
    server.beforeSave = () => { server.beforeSave = null; server.answers = 0; };
    ed.md = 'one\n\ntwo typed\n';
    await act(async () => { note.out.current.onEditorUpdate(ed as never); });
    await wait(501);
    ed.md = 'one, theirs\n\ntwo\n';
    await act(async () => { note.out.current.onEditorUpdate(ed as never); });
    await wait(3_000);
    await copiesSettled();
    expect(server.notes.get('undone.md')).toBe('one, theirs\n\ntwo\n');
    expect(disk.size).toBe(0);
    await note.close();
  });

  it('a save nobody answered yet has a copy', async () => {
    server.notes.set('slow.md', 'old\n');
    const note = mount(useNoteContent);
    await note.show('slow.md');
    const ed = liveEditor('old\n');
    let land!: () => void;
    server.hang = new Promise<void>((r) => { land = r; });
    ed.md = 'typed\n';
    await act(async () => { note.out.current.onEditorUpdate(ed as never); });
    await wait(2_000);
    await copiesSettled();
    expect([...disk.values()].map((c) => c.md)).toEqual(['typed\n']);
    server.hang = null;
    land();
    await wait(1_000);
    await copiesSettled();
    expect(server.notes.get('slow.md')).toBe('typed\n');
    expect(disk.size).toBe(0);
    await note.close();
  });

  it('a note left while its save is out: no copy is written once the words went on without it', async () => {
    for (const [p, locks] of [['leave.md', false], ['leave-locked.md', true]] as const) {
      server.notes.set(p, 'old\n');
      const note = mount(useNoteContent);
      await note.show(p);
      const ed = liveEditor('old\n');
      let land!: () => void;
      server.hang = new Promise<void>((r) => { land = r; });
      ed.md = 'typed\n';
      await act(async () => { note.out.current.onEditorUpdate(ed as never); });
      await wait(700);
      await note.close();
      await wait(3_000);
      if (locks) server.notes.set(p, '---\nwalnut_locked: 1\n---\nsealed\n');
      server.hang = null;
      land();
      await wait(5_000);
      await copiesSettled();
      expect([...disk.values()].map((c) => c.md), p).toEqual([]);
      if (!locks) expect(server.notes.get(p)).toBe('typed\n');
    }
  });

  it('a session note the server does not take has a copy, also when its text just came back', async () => {
    server.sessionNotes.set('s10', 'one');
    const note = mount(useSessionNote);
    await note.show('s10', undefined);
    left('session-note:s10', { md: 'one, mine', base: 'one', hash: null });
    server.up = false;
    expect(await nextPage()).toEqual([]);
    expect([...disk.values()].map((c) => c.md), 'the session is still being read').toEqual(['one, mine']);
    await note.show('s10', 'one');
    await wait(40_000);
    await copiesSettled();
    expect(note.out.current.note).toBe('one, mine');
    expect([...disk.values()].map((c) => c.md)).toEqual(['one, mine']);
    server.up = true;
    await wait(30_000);
    await copiesSettled();
    expect(server.sessionNotes.get('s10')).toBe('one, mine');
    expect(disk.size).toBe(0);
    await act(async () => { note.out.current.handleChange('one, mine, more'); });
    server.up = false;
    await wait(3_000);
    await copiesSettled();
    expect([...disk.values()].map((c) => c.md)).toEqual(['one, mine, more']);
    server.up = true;
    await wait(30_000);
    await copiesSettled();
    expect(disk.size).toBe(0);
    await note.close();
  });

  it('a session that has no note yet: its text that comes back shows, and is saved', async () => {
    const note = mount((sid: string, read: boolean) => useSessionNote(sid, undefined, undefined, read));
    await note.show('s11', false);
    left('session-note:s11', { md: 'first words', base: '', hash: null });
    expect(await nextPage()).toEqual([]);
    await note.show('s11', true);
    await wait(5_000);
    expect(note.out.current.note).toBe('first words');
    expect(server.sessionNotes.get('s11')).toBe('first words');
    await copiesSettled();
    expect(disk.size).toBe(0);
    await note.close();
  });

  it('a session note typed back to what is saved leaves no copy as it closes', async () => {
    server.sessionNotes.set('s12', 'one');
    const note = mount(useSessionNote);
    await note.show('s12', 'one');
    server.up = false;
    await act(async () => { note.out.current.handleChange('one, typed'); });
    await wait(130_000);
    await copiesSettled();
    expect(disk.size).toBe(1);
    server.up = true;
    await act(async () => { note.out.current.handleChange('one'); });
    await act(async () => { note.out.current.finish(); });
    await note.close();
    await wait(3_000);
    await copiesSettled();
    expect(disk.size).toBe(0);
  });

  it('a text held for a session note is kept when another one is held after it', async () => {
    server.sessionNotes.set('s13', 'one');
    const note = mount(useSessionNote);
    await note.show('s13', undefined);
    holdDepartedText('session-note:s13', { md: 'earlier words', base: 'one', hash: null });
    server.up = false;
    await act(async () => { note.out.current.handleChange('other words'); });
    await note.close();
    await wait(130_000);
    expect(heldDraft('session-note:s13')).toMatchObject({ md: 'other words', older: ['earlier words'] });
    forgetHeld('session-note:s13');
  });

  it('a note locked meanwhile: no plain text of it goes into another note, or stays in storage', async () => {
    server.notes.set('sec.md', '---\nwalnut_locked: 1\n---\nsealed\n');
    left('sec.md', { md: 'secret typed\n', base: 'secret\n', hash: hashOf('secret\n'), older: ['secret older\n'] });
    expect(await nextPage()).toEqual([]);
    expect([...server.created.keys()]).toEqual([]);
    expect(disk.size).toBe(0);
    const { takeUnsavedEdit } = await import('../../web/src/components/notes/locked-note-saves');
    const waits = takeUnsavedEdit('sec.md')!.text;
    expect(waits).toContain('secret typed');
  });

  it('a save that landed leaves no copy, and a page that is alive keeps its own', async () => {
    server.notes.set('fine.md', 'old\n');
    const note = mount(useNoteContent);
    await note.show('fine.md');
    const ed = liveEditor('old\n');
    server.up = false;
    ed.md = 'typed\n';
    await act(async () => { note.out.current.onEditorUpdate(ed as never); });
    await wait(2_000);
    await copiesSettled();
    expect([...disk.values()].map((c) => c.md)).toEqual(['typed\n']);
    expect(await copiesLeft(), 'its own is no page\'s that is gone').toEqual([]);
    server.up = true;
    await wait(2_000);
    await copiesSettled();
    expect(server.notes.get('fine.md')).toBe('typed\n');
    expect(disk.size).toBe(0);
    await note.close();
  });
});

describe('an agent chat message cut by a restart', () => {
  const row = (content: string) => ({ tag: 'ai', role: 'user', content, displayText: content, timestamp: new Date().toISOString() });
  const open = async () => {
    const chat = mount(() => useChat('note-agent', 'c1'));
    await chat.show();
    let cut!: () => void;
    server.rpc = () => new Promise((_r, reject) => { cut = () => reject(new Error('WebSocket disconnected')); });
    return { chat, cut: () => cut() };
  };
  const words = (chat: { out: { current: ReturnType<typeof useChat> } }) => chat.out.current.messages.map((m) => m.content);

  it('the server never had it: it fails, so its box gets the words back, and the list still shows it', async () => {
    const { chat, cut } = await open();
    let outcome: Promise<string>;
    await act(async () => { outcome = chat.out.current.sendMessage('hello'); });
    server.up = false;
    await act(async () => { cut(); });
    server.up = true;
    await act(async () => { server.events.get('_ws:reconnected')!({}); });
    expect(words(chat)).toEqual(['hello']);
    await wait(RESTART_MS);
    expect(await outcome!).toBe('failed');
    expect(chat.out.current.messages[0]!.failed).toBeTruthy();
    await chat.close();
  });

  it('the server wrote it down before the cut: it is sent, once, and not given back', async () => {
    const { chat, cut } = await open();
    let outcome: Promise<string>;
    await act(async () => { outcome = chat.out.current.sendMessage('hello'); });
    server.history = [row('hello')];
    await act(async () => { cut(); server.events.get('_ws:reconnected')!({}); });
    await wait(RESTART_MS);
    expect(await outcome!).toBe('sent');
    expect(words(chat)).toEqual(['hello']);
    await chat.close();
  });

  it('is sent as soon as the server wrote it down, while the answer is still coming', async () => {
    const { chat } = await open();
    let sent!: { sendId?: string };
    server.rpc = (_m, payload) => { sent = payload; return new Promise(() => {}); };
    let outcome: string | undefined;
    await act(async () => { void chat.out.current.sendMessage('hello').then((o) => { outcome = o; }); });
    expect(outcome, 'the box keeps the words until then').toBeUndefined();
    await act(async () => { server.events.get('chat:accepted')!({ sendId: 'another window\'s' }); });
    expect(outcome).toBeUndefined();
    await act(async () => { server.events.get('chat:accepted')!({ sendId: sent.sendId }); });
    expect(outcome).toBe('sent');
    expect(chat.out.current.isStreaming).toBe(true);
    await chat.close();
  });

  it('a restart longer than usual still finds the message the server has', async () => {
    const { chat, cut } = await open();
    let outcome: Promise<string>;
    await act(async () => { outcome = chat.out.current.sendMessage('hello'); });
    server.history = [row('hello')];
    server.up = false;
    await act(async () => { cut(); });
    await wait(60_000);
    server.up = true;
    await wait(15_000);
    expect(await outcome!).toBe('sent');
    await chat.close();
  });

  it('a cut message the server has is sent, though the next one was written down after it', async () => {
    const { chat, cut } = await open();
    let outcome: Promise<string>;
    await act(async () => { outcome = chat.out.current.sendMessage('first'); });
    server.history = [row('first'), row('second')]; // a server that never says `chat:accepted`
    await act(async () => { cut(); });
    await wait(RESTART_MS);
    expect(await outcome!).toBe('sent');
    await chat.close();
  });

  it('the same words sent twice within seconds: the second, cut, is not taken for the first', async () => {
    const { chat, cut } = await open();
    const waiting = server.rpc;
    server.rpc = async () => ({});
    await act(async () => { await chat.out.current.sendMessage('yes'); });
    server.rpc = waiting;
    server.history = [row('yes')];
    let outcome: Promise<string>;
    await act(async () => { outcome = chat.out.current.sendMessage('yes'); });
    await act(async () => { cut(); server.events.get('_ws:reconnected')!({}); });
    expect(await outcome!).toBe('failed');
    expect(words(chat)).toEqual(['yes', 'yes']);
    await chat.close();
  });

  it('a message queued behind the cut turn stays on screen through the reconnect', async () => {
    const { chat } = await open();
    await act(async () => { void chat.out.current.sendMessage('first'); });
    await act(async () => { void chat.out.current.sendMessage('second'); });
    server.history = [row('first')];
    await act(async () => { server.events.get('_ws:reconnected')!({}); });
    await wait(0);
    expect(words(chat)).toEqual(['first', 'second']);
    await chat.close();
  });
});
