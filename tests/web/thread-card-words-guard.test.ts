/**
 * A thread card's words, of every kind, read whole and read their links short (2026-11-22, UI
 * audit on the user's own Threads: a Needs you card's long body with two multi-line local paths
 * pushed its options and its reply box off the first screen). The words stay whole: the user's own
 * rule (2026-11-20: "the threa over here shoud show all , not just 2 line only the one show on
 * top"); what shortens a long card is its paths and addresses read as short names. The class this
 * guards is a card part that renders words its own way, so the members are enumerated from the
 * source: every component file of the Threads cards under web/src/components/org/ (a new one is
 * checked the day it lands).
 *
 *  1. Every block of agent or user words on a card reads a long path or address as a short name
 *     (`shortLinks` on each AgentText and RichMarkdown; utils/short-link-labels.ts).
 *  2. A card's own words (its summary, Walnut's stand-in, a held ask's question and reply) go
 *     through CardWords (thread-card-text.tsx), which never cuts them: no line clamp, no fold, no
 *     max height. No other element takes the summary's class or test id. With the experiment
 *     threads_reply_is_card on (2026-12-01, the user's pick of the two-titles card, whose
 *     description is the node's whole reply) that description is drawn by ThreadReplyDescription
 *     (thread-reply-card.tsx) alone, mounted by OrgThreads.tsx only behind that switch: whole on an
 *     open card (2026-12-04, the user: no fold, the card shows everything by itself); only the card
 *     above a chat keeps it in a box of about 12 lines with Show all, styled by
 *     thread-reply-card.css alone (tests/web/thread-card-whole-text.test.ts). The earlier note the
 *     reply keeps (the view's summary.earlier) sits UNDER that box, outside it, never cut, at every
 *     mount (review round 1b: inside the box a long part hid it behind Show all).
 *  3. One fold where folds exist (the ask card outside threads, and above a chat a thread's answers
 *     and his own words): common/TextFold.tsx, Show more / Show less; nothing else measures a cut
 *     by hand.
 *  4. The ask card inside a thread card (a thread of a task below, a held ask) has no line clamp.
 *  5. A card's summary (the node's own, a held ask's, a card from below) draws a picture's path as
 *     the picture, as the chat does (`pictures` on its AgentText; 2026-11-23).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = path.resolve(__dirname, '../../web/src');
const ORG = path.join(WEB, 'components/org');
const read = (p: string) => fs.readFileSync(p, 'utf8');

/** Every component file of a Threads card: the org folder's *Thread* / *thread-* TSX files. */
function cardFiles(): string[] {
  return fs.readdirSync(ORG)
    .filter((f) => f.endsWith('.tsx') && /thread/i.test(f))
    .map((f) => path.join(ORG, f));
}

/** Each JSX opening tag of `name` in `src`, whole (to its closing `>` at depth 0). */
function tags(src: string, name: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const re = new RegExp(`<${name}\\b`, 'g');
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 0;
    let i = m.index + 1;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0 && src[i - 1] !== '=') break;
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, text: src.slice(m.index, i + 1) });
  }
  return out;
}

/** Every TSX file under `dir`. */
function walkTsx(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walkTsx(p) : e.name.endsWith('.tsx') ? [p] : []
  })
}

/**
 * Whether the JSX at `at` sits inside a `{replyCard && ...}` expression: some `{replyCard &&` before it
 * whose matching `}` closes after it (braces counted: JSX text may hold an apostrophe, so no string is
 * skipped; the attributes and templates in between keep their braces balanced).
 */
function behindReplyCard(src: string, at: number): boolean {
  // `{replyCard && ...}`, or its branch after the boxes' (threads_card_boxes): `{boxed ? <ThreadCardBoxes/> : replyCard && ...}`,
  // a card waiting on his decision drawing its boxes through CardDecisionBoxes first (`decisionKind ? <CardDecisionBoxes/> : <ThreadCardBoxes/>`),
  // or every boxed card drawing them through CardDecisionBoxes alone (`boxed ? <CardDecisionBoxes/> : replyCard && ...`, 2026-12-17).
  for (const m of src.slice(0, at).matchAll(/\{(?:boxed(?: && card)?\s*\?\s*\(?\s*(?:\/\/[^\n]*\n\s*)?(?:(?:decisionKind\s*\?\s*<CardDecisionBoxes\b[\s\S]*?:\s*)?<ThreadCardBoxes\b|<CardDecisionBoxes\b)[\s\S]*?:\s*)?replyCard &&/g)) {
    let depth = 0
    for (let i = m.index!; i < src.length; i++) {
      const c = src[i]
      if (c === '{') depth++
      else if (c === '}' && --depth === 0) { if (i > at) return true; break }
    }
  }
  return false
}

describe('thread card words', () => {
  it('finds the card files it guards', () => {
    const names = cardFiles().map((f) => path.basename(f));
    for (const f of ['OrgThreads.tsx', 'PoppedThreadCard.tsx', 'thread-card-text.tsx', 'ThreadKnown.tsx']) expect(names).toContain(f);
  });

  it('every block of words on a card reads its long links short', () => {
    const missing: string[] = [];
    for (const file of cardFiles()) {
      const src = read(file);
      for (const name of ['AgentText', 'RichMarkdown']) {
        for (const t of tags(src, name)) {
          if (!/\bshortLinks\b/.test(t.text)) missing.push(`${path.basename(file)}:${t.line} <${name}> without shortLinks`);
        }
      }
    }
    expect(missing, 'A card shows a long local path or URL as a short name (utils/short-link-labels.ts): add shortLinks').toEqual([]);
  });

  it("a card's own words are cut only by CardWords", () => {
    const strays: string[] = [];
    for (const file of cardFiles()) {
      const lines = read(file).split('\n');
      lines.forEach((line, i) => {
        const code = line.trimStart();
        if (code.startsWith('//') || code.startsWith('*') || code.startsWith('{/*')) return;
        const own = path.basename(file) === 'thread-card-text.tsx' && /function CardWords|className=\{`org-thread-summary\$/.test(line);
        if (own) return;
        if (/className=\{?["'`][^"'`]*\borg-thread-summary\b/.test(line)) strays.push(`${path.basename(file)}:${i + 1} takes the summary's class`);
        if (/testId="org-thread-(?:reply|held-question)"/.test(line) && !/<CardWords\b/.test(line)) strays.push(`${path.basename(file)}:${i + 1} names a card body outside CardWords`);
      });
    }
    expect(strays, "Render a card's words with CardWords (thread-card-text.tsx): it shows them whole").toEqual([]);
    const text = read(path.join(ORG, 'thread-card-text.tsx'));
    const fn = text.slice(text.indexOf('export function CardWords'), text.indexOf('\n}\n', text.indexOf('export function CardWords')));
    expect(fn).toMatch(/className=\{`org-thread-summary/);
    expect(fn, 'CardWords never folds or clamps').not.toMatch(/TextFold|useTextFold|wn-fold|clamp|maxHeight|org-thread-fold/);
    // Nor does any stylesheet cut the summary on a card.
    for (const f of fs.readdirSync(path.join(WEB, 'styles')).filter((x) => x.endsWith('.css'))) {
      for (const rule of read(path.join(WEB, 'styles', f)).split('}')) {
        const [sel, body = ''] = rule.split('{');
        if (!/\.org-thread-summary\b/.test(sel) || /top-thread|session-top/.test(sel)) continue;
        expect(body, `${f}: ${sel.trim()} cuts a card's words`).not.toMatch(/line-clamp:\s*\d|max-height|text-overflow:\s*ellipsis/);
      }
    }
  });

  // 2026-11-23, the user, on a Done card whose summary ended with three picture paths drawn as links:
  // "why picture is not render in the thread?". A compact AgentText draws no picture unless told.
  it("a card's summary draws its pictures, as the chat does", () => {
    const bodies: string[] = [];
    const missing: string[] = [];
    for (const file of cardFiles()) {
      const src = read(file);
      for (const t of tags(src, 'AgentText')) {
        // The summary (CardWords "org-thread-reply", the node's own or a held ask's) and the summary
        // of a card from below (its detail).
        const line = src.split('\n')[t.line - 1] ?? '';
        if (!/testId="org-thread-reply"/.test(line) && !/testId="org-thread-popped-summary"/.test(t.text)) continue;
        bodies.push(`${path.basename(file)}:${t.line}`);
        if (!/\bpictures\b/.test(t.text)) missing.push(`${path.basename(file)}:${t.line}`);
      }
    }
    expect(bodies.length, 'the scan found no card summary: the matcher broke').toBeGreaterThanOrEqual(3);
    expect(missing, "A card's summary draws a picture's path as the picture: pass `pictures` to AgentText").toEqual([]);
    expect(read(path.join(WEB, 'components/common/AgentText.tsx'))).toMatch(/inlineImages: drawsPictures/);
  });

  it('one fold: the shared TextFold, Show more / Show less', () => {
    const fold = read(path.join(WEB, 'components/common/TextFold.tsx'));
    expect(fold).toContain("more: 'Show more'");
    expect(fold).toContain("less: 'Show less'");
    expect(read(path.join(WEB, 'components/actions/AskCard.tsx'))).toMatch(/useTextFold\(/);
    for (const file of [...cardFiles(), path.join(WEB, 'components/actions/AskCard.tsx')]) {
      const src = read(file);
      expect(src, `${path.basename(file)} measures a cut itself: use common/TextFold.tsx`).not.toMatch(/\buseCutOff\b/);
      expect(src, `${path.basename(file)} writes its own fold words`).not.toMatch(/\?\s*'(?:Collapse|Less)'\s*:\s*'(?:Expand|More)'/);
    }
  });

  it('the ask card inside a thread card shows its question and why whole', () => {
    const css = read(path.join(WEB, 'styles/org-threads.css'));
    expect(css).toMatch(/\.org-thread :is\(\.ask-card-question, \.ask-card-detail\) \{ display: block; -webkit-line-clamp: unset; line-clamp: none; \}/);
    const cut = css.split('\n').filter((l) => /^\.org-thread\b[^{]*ask-card-(?:question|detail)[^{]*\{[^}]*line-clamp:\s*\d/.test(l));
    expect(cut).toEqual([]);
  });

  it("the one clamp on a card's words is the reply box above a chat, behind threads_reply_is_card only", () => {
    // Only its component draws the box.
    const drawers = cardFiles().filter((f) => /\borg-thread-desc\b/.test(read(f))).map((f) => path.basename(f))
    expect(drawers).toEqual(['thread-reply-card.tsx'])
    const box = read(path.join(ORG, 'thread-reply-card.tsx'))
    expect(box).toMatch(/export function ThreadReplyDescription/)
    expect(box, 'above a chat it opens with Show all (N more lines), from the one fold').toMatch(/FOLD_LABELS\.all\(/)
    // Only its stylesheet cuts it.
    for (const f of fs.readdirSync(path.join(WEB, 'styles')).filter((x) => x.endsWith('.css'))) {
      for (const rule of read(path.join(WEB, 'styles', f)).split('}')) {
        const [sel, body = ''] = rule.split('{')
        if (!/\.org-thread-desc\b/.test(sel) || !/max-height|line-clamp:\s*\d/.test(body)) continue
        expect(f, `${sel.trim()} cuts the reply box outside its own stylesheet`).toBe('thread-reply-card.css')
        // Only the folding box (the card above a chat) is cut: an open card's description is whole.
        expect(sel, `${sel.trim()} cuts an open card's description`).toMatch(/\[data-text-fold\]/)
      }
    }
    // And only behind its switch: every mount in OrgThreads sits under `replyCard &&`, read from the experiment.
    const org = read(path.join(ORG, 'OrgThreads.tsx'))
    expect(org).toMatch(/const replyCard = replyIsCardIn\(useExperimentalFlags\(\)\)/)
    // The card's body (thread-reply-body.tsx: entries or the description) is its one mount there.
    const mounts = org.split('\n').filter((l) => /<ThreadReplyBody\b/.test(l))
    expect(mounts.length).toBeGreaterThan(0)
    // Every mount in the web, in any file: each sits inside a `{replyCard && ...}` expression of its
    // file (the switch in force there), and only a file that reads replyCard may mount it at all. The
    // card's entries (phase 2, thread-reply-entries.tsx) draw one box each: that file is a reply-card
    // part itself, its component mounted only behind the switch (below).
    const ENTRIES_FILE = 'components/org/thread-reply-entries.tsx'
    // The body (review round 2, S9) is a reply-card part too: it mounts the box and the entries, and
    // is mounted only behind the switch, by every card (the node's own, a thread of a task below).
    const BODY_FILE = 'components/org/thread-reply-body.tsx'
    const mountsOf = (name: string) => walkTsx(WEB).flatMap((file) => {
      const src = read(file)
      return [...src.matchAll(new RegExp(`<${name}\\b`, 'g'))].map((m) => ({ file: path.relative(WEB, file), src, at: m.index! }))
    })
    // A row's words, stored or being written (card-live-words.tsx RowWords), are the reply box too.
    const WORDS_FILE = 'components/org/card-live-words.tsx'
    const boxes = [...mountsOf('ThreadReplyDescription'), ...mountsOf('RowWords')]
    expect(boxes.map((m) => m.file), 'the scan found no mount: the matcher broke').toContain(BODY_FILE)
    expect(boxes.map((m) => m.file)).toContain(ENTRIES_FILE)
    // The boxes (threads_card_boxes) are a reply-card part too: mounted only where `boxed` is on, which
    // is the switch and replyCard both (thread-card-boxes-guard.test.ts checks every card kind).
    const BOXES_FILE = 'components/org/thread-card-boxes.tsx'
    expect(boxes.map((m) => m.file)).toContain(BOXES_FILE)
    // What a decision said before it was put again (EarlierVersions.tsx) is a part of the boxes: only a box mounts it.
    const VERSIONS_FILE = 'components/org/EarlierVersions.tsx'
    expect([...new Set(mountsOf('EarlierVersions').map((m) => m.file))].sort()).toEqual(['components/org/RequestCard.tsx', BOXES_FILE])
    const parts = new Set([ENTRIES_FILE, BODY_FILE, BOXES_FILE, WORDS_FILE, VERSIONS_FILE])
    const mountsIn = [...boxes, ...mountsOf('ThreadReplyEntries'), ...mountsOf('ThreadReplyBody')].filter((m) => !parts.has(m.file))
    expect(mountsIn.map((m) => m.file), 'the body is mounted by the card').toContain('components/org/OrgThreads.tsx')
    expect(mountsIn.map((m) => m.file), 'and by a thread of a task below').toContain('components/org/PoppedThreadCard.tsx')
    // The rule itself, on made-up sources: inside the expression, after it, and with no switch at all.
    const mount = '<ThreadReplyDescription text={d} />'
    for (const [src, ok] of [[`{replyCard && d ? (<>${mount}</>) : null}`, true], [`{boxed ? (<ThreadCardBoxes a={{ b }} />) : replyCard && d ? (<>${mount}</>) : null}`, true], [`{boxed ? (\n  // c\n  <CardDecisionBoxes kind={k} a={<T b={c} />} />\n) : replyCard && d ? (<>${mount}</>) : null}`, true], [`<li c={\`x\${boxed ? ' y' : ''}\`}>{boxed ? (\n  // c\n  <ThreadCardBoxes />) : replyCard && d ? (<>${mount}</>) : null}`, true], [`{boxed ? (\n  decisionKind\n    ? <CardDecisionBoxes k={d} />\n    : <ThreadCardBoxes />\n) : replyCard && d ? (<>${mount}</>) : null}`, true], [`{boxed ? (<ThreadCardBoxes>${mount}</ThreadCardBoxes>) : replyCard && <p />}`, false], [`{replyCard && <p />}\n${mount}`, false], [`{d && ${mount}}`, false]] as const) {
      expect(behindReplyCard(src, src.indexOf(mount)), src).toBe(ok)
    }
    const loose = mountsIn.filter(({ src, at }) => !behindReplyCard(src, at)).map(({ file, src, at }) => `${file}:${src.slice(0, at).split('\n').length}`)
    expect(loose, 'mount the reply box only inside `{replyCard && ...}`, replyCard being the threads_reply_is_card switch in force').toEqual([])
    const unread = [...new Set(mountsIn.map((m) => m.file))].filter((f) => !/const replyCard = /.test(read(path.join(WEB, f))))
    expect(unread, 'a file that mounts the reply box reads the switch into replyCard').toEqual([])
  })

  it("one component draws the card's entries, at every surface the card is drawn on", () => {
    // Only it draws the entries' list.
    const drawers = walkTsx(WEB).filter((f) => /className="[^"]*\borg-thread-entries\b/.test(read(f))).map((f) => path.relative(WEB, f))
    expect(drawers).toEqual(['components/org/thread-reply-entries.tsx'])
    // Mounted once, in the thread card every surface draws through (OrgThreads.tsx ThreadItem: the
    // Threads view, Threads only and the card above the chat), from the card view's own entries.
    // Through the one body (thread-reply-body.tsx), which every card mounts.
    expect(tags(read(path.join(ORG, 'thread-reply-body.tsx')), 'ThreadReplyEntries')).toHaveLength(1)
    const org = read(path.join(ORG, 'OrgThreads.tsx'))
    const mounts = tags(org, 'ThreadReplyBody')
    expect(mounts).toHaveLength(1)
    expect(mounts[0]!.text).toMatch(/entries=\{entries\}/)
    // The entries it draws are the card view's own (thread-card-ack.ts cardDrawn, the one rule the card's Acknowledge reads too).
    expect(org).toMatch(/cardDrawn\(rowCard, /)
    expect(read(path.join(ORG, 'thread-card-ack.ts'))).toMatch(/card\.entries/)
    expect(read(path.join(ORG, 'TopThread.tsx')), 'the card above the chat draws through ThreadItem').toMatch(/<ThreadItem\b/)
    expect(read(path.join(WEB, 'components/sessions/ThreadsOnlyView.tsx')), 'Threads only draws the Threads view itself').toMatch(/<OrgThreads\b/)
    // Its own Acknowledge goes through the card's one leave path (useLeaveCard.ts), naming its answer.
    const entries = read(path.join(ORG, 'thread-reply-entries.tsx'))
    expect(entries).toMatch(/leave\.patch\(ackAnswersPatch\(\[ackSeenOfEntry\(e\)\]\), ackSeenOfEntry\(e\)\.id\)/)
    expect(entries).not.toMatch(/state\.update\(|patchOrgThread\(/)
  })

  it('what the card said before an answer (the earlier note, an older description) folds under the answer\'s footer, at every mount, never cut (U3)', () => {
    const box = read(path.join(ORG, 'thread-reply-card.tsx'))
    const fold = read(path.join(ORG, 'thread-previous-summary.tsx'))
    const fnOf = (name: string) => { const at = box.indexOf(`export function ${name}`); return box.slice(at, box.indexOf('\n}\n', at)) }
    // The reply box draws no note: never between an answer and its footer.
    expect(fnOf('ThreadReplyDescription')).not.toMatch(/org-thread-earlier/)
    // One fold draws both, closed by default, under its own named line.
    expect(fold).toMatch(/export function PreviousSummary\(/)
    expect(fold).toMatch(/useState\(false\)/)
    expect(fold).toMatch(/>Previous summary<\/DisclosureButton>/)
    expect(fold).toMatch(/open && note &&[\s\S]*className="org-thread-earlier"/)
    // Its head is the server's own label (thread-reply-view.ts EARLIER_LABEL), never words of its own.
    expect(read(path.join(ORG, 'thread-reply-card-model.ts'))).toMatch(/earlierHeadFor\(/)
    expect(box).not.toMatch(/Earlier on this card/)
    // An entry draws it after its footer (the meta line), never before.
    const entries = read(path.join(ORG, 'thread-reply-entries.tsx'))
    // (the entry's own footer: the one in the same <li>, before the fold)
    const prev = entries.indexOf('<PreviousSummary main={e.text}')
    const meta = entries.lastIndexOf('className="org-thread-entry-meta"', prev)
    expect(prev).toBeGreaterThan(0)
    expect(meta, 'an entry draws its previous summary after its footer').toBeGreaterThan(entries.lastIndexOf('<li', prev))
    expect(entries).toMatch(/previous: e\.previous/)
    expect(entries).toMatch(/earlier: e\.earlier/)
    // Every file that mounts the reply box for an answer or a description mounts the fold too.
    for (const file of walkTsx(WEB)) {
      const src = read(file)
      if (file.endsWith('thread-reply-card.tsx') || !(tags(src, 'ThreadReplyDescription').length || tags(src, 'RowWords').length)) continue
      // A row's words, stored or being written (threads_card_stream): the row that mounts RowWords draws its fold.
      if (file.endsWith('card-live-words.tsx')) continue
      // The words a decision said before, opened under it: they are the older text themselves.
      if (file.endsWith('EarlierVersions.tsx')) continue
      // A card drawn as boxes (threads_card_boxes, the approved design of 2026-12-05): a box draws his
      // messages, one answer, its keys and its time line; the summary a newer one replaced is the node's
      // earlier update behind the card's Earlier (2026-12-05, one reply is one thing, point 7), never in a box.
      if (file.endsWith('thread-card-boxes.tsx')) {
        expect(src).not.toMatch(/<PreviousSummary\b|<DisclosureButton[^>]*>\s*Previous summary/)
        expect(src).not.toMatch(/org-thread-previous|Earlier summary/)
        // (Unread, the one unread dot follows that head line, never a word: 2026-12-06.)
        expect(src).toMatch(/b\.history\) return EARLIER_UPDATE_HEAD/)
        continue
      }
      expect(src, `${path.relative(WEB, file)} mounts the reply box without the previous summary`).toMatch(/<PreviousSummary\b/)
    }
    // No stylesheet cuts it.
    for (const f of fs.readdirSync(path.join(WEB, 'styles')).filter((x) => x.endsWith('.css'))) {
      for (const rule of read(path.join(WEB, 'styles', f)).split('}')) {
        const [sel, body = ''] = rule.split('{')
        if (!/\.org-thread-earlier\b/.test(sel)) continue
        expect(body, `${f}: ${sel.trim()} cuts the earlier note`).not.toMatch(/line-clamp:\s*\d|max-height|text-overflow:\s*ellipsis|overflow:\s*hidden/)
      }
    }
  })
});
