import fs from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as model from '../../../src/core/org/threads-model.js';
import { shownToHim, cardView } from '../../../src/core/org/thread-view.js';
import { withNewsOpening } from '../../../src/core/org/news-opens-card.js';
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js';
import { settleHeldThread } from '../../../src/core/org/held-thread-model.js';

const at = (n: number) => new Date(Date.UTC(2026, 10, 14, 6, n)).toISOString();
const by = 'task:lead' as const;
const base = (): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [{
  id: 'th-aaaaaa', title: 'Thread explanation', state: 'answered', reply: 'The explanation.', replyAt: at(2),
  createdAt: at(0), updatedAt: at(2), by,
  messages: [{ id: 'tm-aaaaaa', at: at(0), text: 'Explain threads?', via: 'chat', answer: { text: 'The explanation.', at: at(2) } }],
}] });
/** The ThreadError code a write is refused with, or undefined when it is written. */
const codeOf = (f: () => unknown): string | undefined => { try { f(); return undefined; } catch (e) { return e instanceof model.ThreadError ? e.code : String(e); } };
const reacted = () => model.fileMessage(base(), { threadId: 'th-aaaaaa', text: 'Another subject?', via: 'follow-up', at: at(3), messageId: 'tm-bbbbbb' });
/** His ok on another card, after the answer at 2: it shows he read what was said before it. */
const okElsewhere = (f: model.ThreadsFile) => {
  const other = model.fileMessage(f, { text: 'Which gate is it?', via: 'chat', at: at(2), newThreadId: 'th-bbbbbb' });
  return model.fileMessage(other.file, { threadId: 'th-bbbbbb', text: 'ok, got it', via: 'follow-up', at: at(3) });
};

describe('a reaction is durable news provenance, not a state', () => {
  it('automatically records what he saw and survives split, repeated reply and a state flip', () => {
    const r = reacted();
    expect(r.thread.known).toEqual({ through: 'tm-aaaaaa', at: at(3), by: 'human' });
    const s = model.splitThreadMessage(r.file, r.thread.id, r.message.id, by, at(4));
    expect(s.from.closed).toMatchObject({ how: 'acked', reacted: true });
    const u = model.updateThread(s.file, s.from.id, { state: 'answered', reply: 'The explanation.', title: 'Renamed', add_tasks: ['build'] }, by, at(5));
    expect(u.thread.replyAt).toBe(at(2));
    expect(shownToHim(u.thread)).toBe(false);
    const news = model.updateThread(u.file, u.thread.id, { reply: 'A new result.' }, by, at(6));
    expect(news.thread.closed).toBeUndefined();
    expect(shownToHim(news.thread)).toBe(true);
  });

  it('a late answer to an earlier message is still news, never consumed by a reaction', () => {
    const r = reacted();
    const late = { ...r.thread, state: 'answered' as const, messages: r.thread.messages.map((m, i) => i === 0 ? { ...m, answer: { text: 'A late result.', at: at(5) } } : m) };
    expect(shownToHim(late)).toBe(true);
    expect(cardView(late).unread.map((x) => x.answer?.text)).toEqual(['A late result.']);
  });

  it('a user reaction hides a watched card too (it stays on his Watching list), while an agent cannot unwatch it', () => {
    const watch = model.updateThread(base(), 'th-aaaaaa', { watch: true }, 'human', at(2));
    expect(() => model.updateThread(watch.file, watch.thread.id, { watch: false }, by, at(3))).toThrow(model.ThreadError);
    const reaction = model.fileMessage(watch.file, { threadId: watch.thread.id, text: 'One more question?', via: 'follow-up', at: at(3) });
    expect(reaction.thread.watched).toEqual({ at: at(2), by: 'human' });
    expect(shownToHim(reaction.thread, new Set(), Date.parse(at(4)))).toBe(false);
  });

  it('a retry neither reads new answers nor changes the original receipt', () => {
    const r = reacted();
    const again = model.fileMessage(r.file, { threadId: r.thread.id, text: r.message.text, via: 'follow-up', at: at(8), messageId: r.message.id });
    expect(again.duplicate).toBe(true);
    expect(again.file).toBe(r.file);
    expect(again.thread.reactedAt).toBe(at(3));
  });

  it('splitting a known answer keeps it known in its new subject', () => {
    const r = reacted();
    const s = model.splitThreadMessage(r.file, r.thread.id, 'tm-aaaaaa', by, at(4));
    const u = model.updateThread(s.file, s.thread.id, { state: 'answered' }, by, at(5));
    expect(shownToHim(u.thread)).toBe(false);
    expect(cardView(u.thread).unread).toEqual([]);
  });

  it('merging a known answer never makes it unread in the target', () => {
    const r = reacted();
    const target = model.fileMessage(r.file, { text: 'Other question?', via: 'chat', at: at(1), newThreadId: 'th-bbbbbb' });
    const merged = model.mergeThreads(target.file, r.thread.id, target.thread.id, by, at(4));
    const u = model.updateThread(merged.file, merged.thread.id, { state: 'answered' }, by, at(5));
    expect(shownToHim(u.thread)).toBe(false);
    expect(cardView(u.thread).unread).toEqual([]);
  });

  it('splitting a known answer into another thread keeps it known there; keepOpen keeps the source\'s reaction', () => {
    // splitMessageInto is splitThreadMessage then mergeThreads in one write (thread_split merge_into).
    const r = reacted();
    const target = model.fileMessage(r.file, { text: 'Other question?', via: 'chat', at: at(1), newThreadId: 'th-bbbbbb' });
    const s = model.splitMessageInto(target.file, r.thread.id, 'tm-aaaaaa', target.thread.id, by, at(4));
    const u = model.updateThread(s.file, s.thread.id, { state: 'answered' }, by, at(5));
    expect(shownToHim(u.thread)).toBe(false);
    expect(cardView(u.thread).unread).toEqual([]);
    // The source keeps only its answered, reacted message: by default it closes as acked; kept open, it stays read.
    const kept = model.splitMessageInto(target.file, r.thread.id, r.message.id, target.thread.id, by, at(4), 'en', { keepOpen: true });
    expect(kept.closedFrom).toBe(false);
    expect(kept.from.closed).toBeUndefined();
    expect(kept.from.known).toMatchObject({ through: 'tm-aaaaaa', by: 'human' });
    expect(cardView(kept.from).unread).toEqual([]);
  });

  it('moving and retrying a move keep the reaction on the receiving node', () => {
    const r = reacted();
    const out = model.moveThreadOut(r.file, r.thread.id, { task: 'other', title: 'Other' }, by, at(4));
    const incoming = model.moveThreadIn(model.emptyThreads('other'), out.thread, { task: 'lead', title: 'Lead' }, by, at(5));
    const flipped = model.updateThread(incoming.file, incoming.thread.id, { state: 'answered' }, by, at(6));
    const retry = model.moveThreadIn(flipped.file, out.thread, { task: 'lead', title: 'Lead' }, by, at(7));
    expect(shownToHim(retry.thread)).toBe(false);
    expect(retry.thread.reactedAt).toBe(at(3));
  });

  it('automatic answers and turn-end marks cannot manufacture news', () => {
    const r = reacted();
    const same = model.setAnswers(r.file, new Map([['tm-aaaaaa', { text: 'The explanation.', at: at(2) }]]));
    expect(shownToHim(same.file.threads[0], new Set(), Date.parse(at(4)))).toBe(false);
    const marked = model.markRechecked(same.file, new Map([['th-aaaaaa', { since: at(2), at: at(6), why: 'reply' as const }]]));
    // Nor the mark of a wip nobody works on (thread-wip-left.ts).
    const wip = model.markWipTold(marked, new Map([['th-aaaaaa', { on: 'tm-aaaaaa', at: at(6) }]]));
    expect(shownToHim(wip.threads[0], new Set(), Date.parse(at(7)))).toBe(false);
    expect(wip.threads[0].updatedAt).toBe(marked.threads[0].updatedAt);
    const flipped = model.updateThread(marked, 'th-aaaaaa', { state: 'answered' }, by, at(7));
    expect(shownToHim(flipped.thread)).toBe(false);
  });

  it('a late automatic answer reopens only a system reaction-close', () => {
    const r = reacted();
    const s = model.splitThreadMessage(r.file, r.thread.id, r.message.id, by, at(4));
    const missing = { ...s.file, threads: s.file.threads.map((t) => t.id === s.from.id ? { ...t, messages: t.messages.map(({ answer, ...m }) => m) } : t) };
    const late = model.setAnswers(missing, new Map([['tm-aaaaaa', { text: 'A new late answer.', at: at(5) }]]));
    // As the store's one write step leaves it: the answer filed as a reply, and news for him opening the card (news-opens-card.ts).
    const filed = withNewsOpening(missing, withRequests(missing, late.file, { node: 'lead', marks: FIRST_MARKS, at: at(5) }).file, at(5));
    const u = model.updateThread(filed, s.from.id, { state: 'answered' }, by, at(6));
    expect(u.thread.closed).toBeUndefined();
    expect(shownToHim(u.thread)).toBe(true);
  });

  it('needs is news but still requires an agent to name a valid user kind', () => {
    const r = reacted();
    expect(() => model.updateThread(r.file, r.thread.id, { state: 'needs' }, by, at(5))).toThrow(model.ThreadError);
    const u = model.updateThread(r.file, r.thread.id, { state: 'needs', reply: 'The daily digest can arrive at 7am or at 9am; I recommend 7am, before his first meeting.', user_kind: 'user_info', user_kind_why: 'Only the user has this preference.' }, by, at(5));
    expect(shownToHim(u.thread)).toBe(true);
  });

  it('an agent known prefix stays a prefix across split and does not consume a later answer', () => {
    const file = base();
    delete file.threads[0].reply;
    delete file.threads[0].replyAt;
    file.threads[0].messages.push({ id: 'tm-bbbbbb', at: at(1), text: 'Second ask?', via: 'chat', answer: { text: 'Second answer.', at: at(4) } });
    const reactedElsewhere = okElsewhere(file);
    const known = model.updateThread(reactedElsewhere.file, 'th-aaaaaa', { known: 'all' }, by, at(5));
    expect(known.thread.known?.through).toBe('tm-aaaaaa');
    const split = model.splitThreadMessage(known.file, known.thread.id, 'tm-aaaaaa', by, at(6));
    expect(shownToHim(split.from)).toBe(true);
    expect(cardView(split.from).unread.map((x) => x.answer?.text)).toEqual(['Second answer.']);
  });

  it('an agent known bookkeeping write never reads a summary posted after the actual reaction', () => {
    const r = model.fileMessage(base(), { threadId: 'th-aaaaaa', text: 'ok, thanks', via: 'follow-up', at: at(3) });
    const news = model.updateThread(r.file, r.thread.id, { reply: 'Posted after the reaction.' }, by, at(4));
    const mark = model.updateThread(news.file, r.thread.id, { known: 'all' }, by, at(5));
    expect(mark.thread.reactedAt).toBe(at(3));
    expect(shownToHim(mark.thread)).toBe(true);
  });

  it('an agent known prefix based on another subject never reads this summary', () => {
    // A summary in words of its own: one that is the answer the mark read is that answer, read once (summaryHost).
    const own = base();
    own.threads[0].reply = 'The explanation, written as the summary.';
    const r = okElsewhere(own);
    const marked = model.updateThread(r.file, 'th-aaaaaa', { known: 'all' }, by, at(5));
    expect(marked.thread.reactedAt).toBeUndefined();
    expect(shownToHim(marked.thread)).toBe(true);
  });

  it('a human acknowledgement of a system-close makes that close explicit', () => {
    const r = reacted();
    const split = model.splitThreadMessage(r.file, r.thread.id, r.message.id, by, at(4));
    const acked = model.updateThread(split.file, split.from.id, { close: 'acked' }, 'human', at(5));
    expect(acked.thread.closed?.reacted).toBeUndefined();
    // A node's later news on a thread he closed himself is refused outright (thread-closed-by.ts closedByHim): it never opens, nor changes his card.
    expect(codeOf(() => model.updateThread(acked.file, acked.thread.id, { reply: 'Later news.' }, by, at(6)))).toBe('thread_closed');
    // Nor does an explicit reopen get past it.
    expect(codeOf(() => model.updateThread(acked.file, acked.thread.id, { reopen: true, reply: 'Later news.' }, by, at(6)))).toBe('thread_closed');
  });

  it('a split he made himself closes its source for him, and the node\'s later news opens it again', () => {
    const r = reacted();
    const split = model.splitThreadMessage(r.file, r.thread.id, r.message.id, 'human', at(4));
    expect(split.from.closed).toMatchObject({ how: 'acked', by: 'human', reacted: true });
    const news = model.updateThread(split.file, split.from.id, { reply: 'A new result.' }, by, at(6));
    expect(news.thread.closed).toBeUndefined();
    expect(shownToHim(news.thread)).toBe(true);
  });

  it('a choice he answered closes its thread for him, and the node\'s result on it opens it again', () => {
    const asked = base();
    asked.threads[0] = { ...asked.threads[0], state: 'needs', letter: {}, messages: asked.threads[0].messages.map((m) => ({ ...m, readAt: at(3) })) } as unknown as model.OrgThread;
    const answered = settleHeldThread(asked, 'th-aaaaaa', 'letter', { kind: 'his', words: 'Take the early mix.' }, at(4))!;
    expect(answered.thread.closed).toMatchObject({ how: 'acked', by: 'human', reacted: true });
    const result = model.updateThread(answered.file, 'th-aaaaaa', { reply: 'The early mix is sown in both beds.' }, by, at(6));
    expect(result.thread.closed).toBeUndefined();
    expect(shownToHim(result.thread)).toBe(true);
  });

  it('a thread he dropped, or closed on his word, takes no reopen from a node', () => {
    for (const closed of [{ how: 'dropped', at: at(3), by: 'human' }, { how: 'acked', at: at(3), by, onHisWord: true }] as const) {
      const f = base();
      f.threads[0] = { ...f.threads[0], closed: { ...closed } };
      expect(codeOf(() => model.updateThread(f, 'th-aaaaaa', { reopen: true, reply: 'Later news.' }, by, at(6))), closed.how).toBe('thread_closed');
      expect(codeOf(() => model.updateThread(f, 'th-aaaaaa', { reopen: true }, by, at(6))), closed.how).toBe('thread_closed');
    }
  });

  it('move catch-up carries a reaction even when no message was added', () => {
    const original = base();
    const incoming = model.moveThreadIn(model.emptyThreads('other'), original.threads[0], { task: 'lead', title: 'Lead' }, by, at(2));
    const read = model.updateThread(original, 'th-aaaaaa', { known: 'all' }, 'human', at(3));
    const caughtUp = model.addMovedMessages(incoming.file, read.thread, at(4));
    expect(cardView(caughtUp.threads[0]).unread).toEqual([]);
    expect(shownToHim(caughtUp.threads[0])).toBe(false);
  });

  it('an explicit acknowledgement never opens automatically on later words', () => {
    const closed = model.updateThread(base(), 'th-aaaaaa', { close: 'acked' }, 'human', at(3));
    // Refused outright (thread-closed-by.ts closedByHim): the card stays closed by him, as he left it.
    expect(codeOf(() => model.updateThread(closed.file, closed.thread.id, { reply: 'Later answer.' }, by, at(4)))).toBe('thread_closed');
  });

  it('silence never lets an agent hide answers with known', () => {
    expect(() => model.updateThread(base(), 'th-aaaaaa', { known: 'all' }, by, at(3))).toThrow(model.ThreadError);
  });

  it('every registered state and metadata patch leaves read words hidden unless it needs the user', () => {
    const r = reacted();
    const s = model.splitThreadMessage(r.file, r.thread.id, r.message.id, by, at(4));
    for (const state of model.THREAD_STATES) {
      for (const patch of [{ title: 'Renamed' }, { ask: 'Same subject' }, { tasks: ['build'] }, { add_tasks: ['check'] }, { reply: 'The explanation.' }, { reopen: true }]) {
        const updated = model.updateThread(s.file, s.from.id, { ...patch, state }, 'human', at(6));
        expect(shownToHim(updated.thread, new Set(), Date.parse(at(180))), JSON.stringify({ state, patch })).toBe(state === 'needs');
      }
    }
    const normalized = model.normalizeThreads(s.file, 'lead');
    const told = model.markClosesTold(normalized, [s.from.id]);
    expect(shownToHim(told.threads.find((t) => t.id === s.from.id)!)).toBe(false);
  });

  it('ratchets every exported model mutation into the reviewed inventory', () => {
    // A new write path must be classified and covered, not silently bypass the receipt rules.
    // The model's own functions, and those it exports from a module of its own (`export { ... } from`):
    // moved out of the file, a write path is still the model's.
    const read = (f: string) => fs.readFileSync(new URL(`../../../src/core/org/${f}`, import.meta.url), 'utf8');
    const source = read('threads-model.ts');
    const files: Array<{ name: string; only?: Set<string> }> = [{ name: 'threads-model.ts' }];
    for (const m of source.matchAll(/^export \{([^}]*)\} from '\.\/([\w-]+)\.js';/gm)) {
      files.push({ name: `${m[2]}.ts`, only: new Set(m[1].split(',').map((x) => x.trim().replace(/^type\s+/, '')).filter(Boolean)) });
    }
    const writes = files.flatMap(({ name, only }) => {
      const parsed = ts.createSourceFile(name, read(name), ts.ScriptTarget.Latest, true);
      return parsed.statements.filter(ts.isFunctionDeclaration)
        .filter((fn) => fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) && (!only || only.has(fn.name!.text))
          && /ThreadsFile|OrgThread\[\]/.test([...fn.parameters.map((p) => p.type?.getText(parsed) ?? ''), fn.type?.getText(parsed) ?? ''].join(' ')))
        .map((fn) => fn.name!.text);
    });
    expect(writes.sort()).toEqual([
      // keepMergedIds writes `was` alone (thread-merged-ids.test.ts: nothing else of the thread moves).
      // credentialFreeTitles writes titles alone (a code or a password masked: credential-text.ts).
      // sentToSession writes a message's sid alone (the session his relayed reply went to).
      // closeQuoteOf writes nothing: where the words a close quoted are, for the close updateThread writes (ThreadClosed.quoted).
      // markWipTold writes `wipTold` alone (its node was told that nobody works on it: no clock moves, checked above).
      // markSnoozesEnded writes `snoozed.ended` alone (Walnut dealt with a snooze whose time came: no clock, word or read mark moves).
      // putSnoozes writes `snoozed` alone (a wait with no time gets one: no word, state or read mark moves).
      // withHisWordsFrom files a copy of his message, at the time he wrote it, under the thread his words close or combine (another node's write): as carryHisWords.
      // withHisMessage is that copy alone, also for the words the agent said answer a decision there (answer-said.ts): his message in its place by time, no read mark or clock.
      'addMovedMessages', 'carryHisWords', 'closeQuoteOf', 'credentialFreeTitles', 'emptyThreads', 'enteredNeeds', 'fileMessage', 'keepMergedIds', 'lastReactionAt', 'lastUserAt', 'linesNow', 'markClosesTold',
      'markRechecked', 'markSnoozesEnded', 'markWipTold', 'mergeThreads', 'moveThreadIn', 'moveThreadOut', 'normalizeThreads', 'openThread', 'putSnoozes',
      'reactedSince', 'relocateThreadOut', 'sentToSession', 'setAnswers', 'sortedThreads', 'splitMessageInto', 'splitThreadMessage',
      'stampLegacyReplyAt', 'sweepClosed', 'threadIdNow', 'updateThread', 'withHisMessage', 'withHisWordsFrom',
    ].sort());
  });
});
