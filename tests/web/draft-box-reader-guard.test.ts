/**
 * A box reads its words through ONE reader, and every send entry of a thread card goes through a
 * composer that settles its draft with the store.
 *
 * 2026-12-03: a thread card left in the frame of its Follow up and was drawn again a frame later
 * while the send was on its way; its new box read the stored draft raw (the send keeps its words
 * stored until it settles, so a reload keeps them) and showed the words that were already sent,
 * and nothing told it when the send was accepted. The rule (web/src/utils/drafts.ts):
 *  - the words a box shows for a key come from `shownDraft`, which leaves out a send's words;
 *  - an accepted send settles with `settleSentDraft` (its stored copy goes unless typed again, and
 *    every box of the key hears it), a refused one with `draftSentBack` (every box shows it again).
 *
 * Read off the source by what each call does (tests/web/helpers/draft-source.ts): every read of a
 * draft key's stored words in web/src other than shownDraft, per file and key expression, is listed
 * below with why it is no box's read; a new one fails until it reads through `shownDraft` or says why
 * it does not. That finder sees a key the file names as a draft; one handed in under a neutral name
 * from another file is not seen, and the behaviour tests (sent-draft-every-box,
 * refused-words-stored) hold the rule for the composer and useDraft.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { draftReads, tally, webSources } from './helpers/draft-source';

const ROOT = path.resolve(__dirname, '../../web/src');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(p);
  }
  return out;
}

/**
 * Why a read is no box's read:
 *  - store: the draft store itself (readDraftJson, shownDraft, its own records).
 *  - compare: a write's dedupe, or "is this stored already" after a refusal: nothing is shown from it.
 *  - check: asks whether the key holds words at all (a page kept as a draft, a list opened).
 *  - claim: a reload's unsaved-work check, reporting what storage holds.
 *  - seed: writes a box's first words when it holds none (the box then reads them as usual).
 *  - form: a form's or record's JSON draft (writeDraftJson): no send takes it, so no sent copy hides.
 *  - record: a list or record of its own under a draft-prefixed key, never a box's words.
 */
type Why = 'store' | 'compare' | 'check' | 'claim' | 'seed' | 'form' | 'record';
const RAW_READS: Record<string, Record<string, { calls: number; why: Why }>> = {
  'utils/drafts.ts': { key: { calls: 4, why: 'store' }, from: { calls: 1, why: 'store' }, into: { calls: 1, why: 'store' }, FAILED_KEY: { calls: 1, why: 'store' } },
  'utils/draft-mirror.ts': { META_KEY: { calls: 1, why: 'store' } },
  'components/chat/ChatInput.tsx': { key: { calls: 3, why: 'compare' }, 'n.key': { calls: 1, why: 'compare' }, sentKey: { calls: 1, why: 'compare' } },
  'hooks/useDraft.ts': { kk: { calls: 3, why: 'compare' }, key: { calls: 1, why: 'claim' } },
  'hooks/useGivenBack.ts': { 'listKey(sessionId)': { calls: 1, why: 'record' } },
  'hooks/useThreadStack.ts': {
    'composerDraftKey(sessionId, d.pageKey, argsRef.current.tree)': { calls: 1, why: 'check' },
    'composerDraftKey(sid, pageKey, t)': { calls: 1, why: 'check' },
    key: { calls: 1, why: 'check' },
  },
  'utils/thread-stack-persist.ts': { 'askDraftsKey(sessionId)': { calls: 1, why: 'record' }, key: { calls: 2, why: 'record' } },
  'components/chat/island-store.ts': { key: { calls: 1, why: 'form' }, k: { calls: 1, why: 'form' } },
  'components/sessions/draft-column-persist.ts': {
    'draftComposerKey(id)': { calls: 1, why: 'check' }, attachKey: { calls: 1, why: 'check' },
    'draftColumnKey(id)': { calls: 1, why: 'record' }, 'draftColumnKey(d.id)': { calls: 1, why: 'record' },
  },
  'components/routines/RoutinesView.tsx': { "draftKey('routine-ask', 'new')": { calls: 1, why: 'check' } },
  'components/settings/sections/cloud/CloudConfigureForm.tsx': { keptKey: { calls: 2, why: 'form' } },
  'components/settings/sections/PluginConfigCards.tsx': {
    'pluginDraftKey(p.id)': { calls: 1, why: 'form' }, 'pluginDraftKey(pluginId)': { calls: 1, why: 'form' },
    'pluginDraftKey(plugin.id)': { calls: 1, why: 'form' }, key: { calls: 1, why: 'claim' },
  },
  'components/tasks/TasksPageTable.tsx': { sentKey: { calls: 1, why: 'seed' } },
  // gatherCardDraft: words an earlier version left under a box's or the decision's key, into the card's only while it holds none.
  // wordsBackFrom: what the card's words were begun for, a JSON record, before they go back to the decision's own field.
  'components/org/thread-box-draft.ts': { into: { calls: 1, why: 'seed' }, to: { calls: 1, why: 'form' }, k: { calls: 1, why: 'record' }, at: { calls: 1, why: 'record' }, on: { calls: 1, why: 'record' }, 'begunKey(draft)': { calls: 1, why: 'record' } },
  // That the words of a draft did not go, and why, beside it: a JSON record, never his words.
  // What a page that ended left on its way: the draft its words are, hidden from its box till the server answers.
  'components/org/kept-press.ts': { key: { calls: 2, why: 'claim' } },
  'components/org/not-sent.ts': { 'beside(draft)': { calls: 1, why: 'record' } },
  // The pictures of a pick he took back, put into the kept list of that question's field before what it holds.
  'components/org/pick-undo.tsx': { key: { calls: 1, why: 'record' } },
  // The card field's lock beside its draft (card-field-target.ts FieldLock), both kinds of card: a JSON record, never his words.
  'components/org/card-field-lock.ts': { 'cardTargetKey(id)': { calls: 2, why: 'form' }, to: { calls: 1, why: 'form' } },
  // Which question stood as he began "Reply to thread...", beside its draft: a JSON record, never his words.
  'components/org/thread-light-reply.tsx': { 'forKey(draft)': { calls: 1, why: 'record' } },
  // What he had before him as he began a reply, beside its draft: a JSON record, never his words.
  'components/org/words-begun.ts': { 'seenKey(draft)': { calls: 2, why: 'record' }, 'asksKey(draft)': { calls: 1, why: 'record' }, key: { calls: 1, why: 'record' } },
  'components/tasks/QuickTaskComposer.tsx': { QUICK_TASK_DRAFT: { calls: 1, why: 'form' } },
  'components/board/BoardReplyDock.tsx': { draftKey: { calls: 2, why: 'seed' }, baseKey: { calls: 1, why: 'seed' } },
  'pages/MainPage.tsx': { 'draftComposerKey(leftmostDraft.id)': { calls: 1, why: 'check' } },
  'popout/PopoutSession.tsx': { 'draftComposerKey(fork.id)': { calls: 1, why: 'check' } },
};

describe('a box reads its words through shownDraft', () => {
  it('every other read of a draft key\'s stored words is listed, with why it is no box\'s read', () => {
    const listed = Object.fromEntries(Object.entries(RAW_READS).map(([f, keys]) => [f, Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.calls]))]));
    expect(tally(draftReads(webSources())), 'a box reads its stored words with shownDraft (utils/drafts.ts); any other read is listed in RAW_READS with why').toEqual(listed);
  });

  it('the finder sees the reads it must (a read of each kind it is meant to catch)', () => {
    const found = draftReads([{ rel: 'x.tsx', src: [
      'const a = localStorage.getItem(draftKey);',
      'const k = draftKeyRef.current; const b = localStorage.getItem(k);',
      'const c = readDraftJson<Rec>(anyName);',
      'const d = store.getItem(sessionDraftKey(id));',
      'const e = rawLocalStorage.get(composerDraftKey(id));',
      'const f = localStorage.getItem(LS_TAB_KEY);',
      'const g = shownDraft(draftKey);',
    ].join('\n') }]);
    expect(found.map((c) => c.key)).toEqual(['draftKey', 'k', 'anyName', 'sessionDraftKey(id)', 'composerDraftKey(id)']);
  });

  it('a box reads its words through shownDraft: the composer, useDraft and the store\'s change news', () => {
    for (const rel of ['components/chat/ChatInput.tsx', 'hooks/useDraft.ts']) expect(read(rel), rel).toMatch(/\bshownDraft\(/);
    // The plugin box (walnut.ui.useDraft) is useDraft.
    expect(read('plugins/use-draft.ts')).toMatch(/\buseDraft\(/);
  });
});

describe('every send entry of a thread card settles its draft with the store', () => {
  // The thread card's files: every one that takes words through the card's one path out (useLeaveCard.ts).
  const cardFiles = walk(path.join(ROOT, 'components/org'))
    .map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }))
    .filter(({ rel, src }) => rel.endsWith('.tsx') && /\buseLeaveCard\(|\bCardLeave\b|\bleave\??\.(?:words|answer)\(/.test(src));

  it('finds the card files (Follow up, a reply on a card waiting on him, a choice, a letter answer)', () => {
    const names = cardFiles.map((f) => f.rel);
    for (const f of ['components/org/thread-card-answer.tsx', 'components/org/ThreadChoiceAnswer.tsx', 'components/org/ThreadLetterAnswer.tsx', 'components/org/OrgThreads.tsx', 'components/org/PoppedThreadCard.tsx']) {
      expect(names).toContain(f);
    }
  });

  it('no card file draws a box of its own: its words go through ReplyComposer (or OrgInlineAnswer, which uses it)', () => {
    for (const { rel, src } of cardFiles) {
      expect(src, `${rel}: a raw text box`).not.toMatch(/<textarea\b|contentEditable|<input\b(?![^>]*type="(?:checkbox|radio|file)")/);
      expect(src, `${rel}: a box with its own draft hook settles nothing for the boxes beside it`).not.toMatch(/\buseDraft\(/);
    }
    const inline = read('components/org/OrgInlineAnswer.tsx');
    expect(inline).not.toMatch(/<textarea\b|contentEditable|\buseDraft\(/);
    expect(inline).toMatch(/<ReplyComposer\b/);
  });

  it('ReplyComposer is ChatInput under the card\'s key, and ChatInput settles every send with the store', () => {
    const reply = read('components/chat/ReplyComposer.tsx');
    expect(reply).toMatch(/<ChatInput\b[\s\S]*?draftKey=\{draftKey\}/);
    const chat = read('components/chat/ChatInput.tsx');
    // Begun, accepted, refused: every box of the key hears it (the behaviour is in sent-draft-every-box
    // and refused-words-stored).
    for (const call of ['draftTaking', 'settleSentDraft', 'draftSentBack', 'onDraftSendNews']) expect(chat, `ChatInput calls ${call}`).toMatch(new RegExp(`\\b${call}\\(`));
    expect(read('hooks/useDraft.ts')).toMatch(/\bonDraftSendNews\(/);
  });
});
