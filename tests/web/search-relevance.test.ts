import { describe, expect, it } from 'vitest';
import {
  arrangeSearchResults,
  foldWidth,
  INLINE_COMPLETED_HITS,
  queryTerms,
  serverRowShowsQuery,
  taskMatchesLiterally,
  taskMatchesCeoName,
} from '../../web/src/components/tasks/search-relevance';
import { foldWidth as serverFoldWidth } from '../../src/lib/hybrid-search/tokenizer';

// Full-width "SeedList" and "iOS 18" (U+3000 is the ideographic space), test data, escaped.
const FW_SEEDLIST = '\uff33\uff45\uff45\uff44\uff2c\uff49\uff53\uff54';
const FW_IOS_18 = '\uff49\uff2f\uff33\u3000\uff11\uff18';

const row = (id: string) => ({ id });

describe('taskMatchesLiterally', () => {
  it('finds the CEO by its current and legacy role names before the server answers', () => {
    for (const title of ['CEO', 'Main', 'My coordinator']) {
      for (const query of ['ceo', 'main', String.fromCodePoint(0xff43, 0xff45, 0xff4f)]) {
        expect(taskMatchesLiterally({ title, org_role: 'main' }, query)).toBe(true);
        expect(taskMatchesCeoName({ title, org_role: 'main' }, query)).toBe(true);
      }
    }
    for (const query of ['cei', 'ceo notes', 'main review', 'coordinator']) {
      expect(taskMatchesCeoName({ title: 'CEO', org_role: 'main' }, query)).toBe(false);
    }
    expect(taskMatchesCeoName({ title: 'Main', org_role: 'lead' }, 'main')).toBe(false);
    expect(taskMatchesCeoName({ title: 'CEO' }, 'ceo')).toBe(false);
  });
  it('matches a substring of the title, project or a tag, case-insensitively', () => {
    expect(taskMatchesLiterally({ title: 'Shelf Label QX2 review' }, 'qx2')).toBe(true);
    expect(taskMatchesLiterally({ title: 'Plain', project: 'Marina QX2' }, 'qx2')).toBe(true);
    expect(taskMatchesLiterally({ title: 'Plain', tags: ['ops', 'QX2-gate'] }, 'qx2')).toBe(true);
    expect(taskMatchesLiterally({ title: 'Plain', project: 'Marina', tags: ['ops'] }, 'qx2')).toBe(false);
  });
  it('reads a query typed in full-width mode as the ASCII the server reads', () => {
    expect(taskMatchesLiterally({ title: 'SeedList poster print' }, FW_SEEDLIST.toLowerCase())).toBe(true);
  });
});

describe('foldWidth', () => {
  it('is the twin of the server query fold, character for character', () => {
    const chars: string[] = [];
    for (let c = 0x20; c <= 0x7e; c++) chars.push(String.fromCharCode(c));
    for (let c = 0x3000; c <= 0x3003; c++) chars.push(String.fromCharCode(c));
    for (let c = 0xff00; c <= 0xff65; c++) chars.push(String.fromCharCode(c));
    for (const ch of chars) expect(foldWidth(ch)).toBe(serverFoldWidth(ch));
    expect(foldWidth(FW_IOS_18)).toBe('iOS 18');
  });
});

describe('queryTerms', () => {
  it('splits on whitespace, lowercases, and drops one-character noise', () => {
    expect(queryTerms('  Dock  Gate a ')).toEqual(['dock', 'gate']);
    expect(queryTerms('QX2')).toEqual(['qx2']);
  });
  it('folds full-width input first', () => {
    expect(queryTerms(FW_IOS_18)).toEqual(['ios', '18']);
  });
  it('keeps short terms when nothing else is left (and CJK stays one term)', () => {
    expect(queryTerms('a b')).toEqual(['a', 'b']);
    // A CJK query has no spaces: it stays one term (test data, escaped).
    expect(queryTerms('\u6e2f\u53e3\u8c03\u5ea6')).toEqual(['\u6e2f\u53e3\u8c03\u5ea6']);
    expect(queryTerms('   ')).toEqual([]);
  });
});

describe('serverRowShowsQuery', () => {
  it('is evidence when every term appears in the title or the snippet', () => {
    expect(serverRowShowsQuery({ title: 'Nightly job', snippet: '...then QX2 waits for the gate...' }, ['qx2'])).toBe(true);
    expect(serverRowShowsQuery({ title: 'Dock gate review', snippet: '' }, ['dock', 'gate'])).toBe(true);
    expect(serverRowShowsQuery({ title: 'Dock', snippet: '...the gate opened...' }, ['dock', 'gate'])).toBe(true);
  });
  it('is not evidence for a look-alike', () => {
    // A semantic neighbour: shares letters and a digit, never the typed token.
    expect(serverRowShowsQuery({ title: 'QX v2 oven timer readiness', snippet: 'QX v2 oven timer readiness' }, ['qx2'])).toBe(false);
    expect(serverRowShowsQuery({ title: 'Dock only', snippet: '' }, ['dock', 'gate'])).toBe(false);
    expect(serverRowShowsQuery({}, ['qx2'])).toBe(false);
    expect(serverRowShowsQuery({ title: 'anything' }, [])).toBe(false);
  });
  it('treats an identifier hit as evidence whatever its text', () => {
    for (const matchField of ['id', 'session_id', 'commit_sha', 'external_url', 'org_name']) {
      expect(serverRowShowsQuery({ title: 'Unrelated', matchField }, ['abc123'])).toBe(true);
    }
    expect(serverRowShowsQuery({ title: 'Unrelated', matchField: 'child' }, ['abc123'])).toBe(false);
  });
  it('a name typed as one word shows in a row that writes it as two', () => {
    // The server matches this row for "seedlist sync"; it must not fold into Related.
    const row = { title: 'Garden Timer · CRON - Seed List bed sync', snippet: '' };
    expect(serverRowShowsQuery(row, ['seedlist', 'sync'])).toBe(true);
    expect(serverRowShowsQuery({ title: 'seed-list rollout' }, ['seedlist'])).toBe(true);
    // Two typed words already pass against the one-word spelling.
    expect(serverRowShowsQuery({ title: 'SeedList rollout' }, ['seed', 'list'])).toBe(true);
    expect(serverRowShowsQuery({ title: 'Seed inspection', snippet: '...the list...' }, ['seedlist'])).toBe(false);
  });
  it('a version typed with other separators shows (the server matches it)', () => {
    // Without this, a completed match counts as "not showing" the query and hides behind the Done chip.
    expect(serverRowShowsQuery({ title: 'Lighthouse 4.8 upgrade: does the lamp size change' }, ['lighthouse-4-8'])).toBe(true);
    expect(serverRowShowsQuery({ title: 'Release 2026/07/01 notes' }, ['2026-07-01'])).toBe(true);
    expect(serverRowShowsQuery({ title: 'Lighthouse 4.7 upgrade' }, ['lighthouse-4-8'])).toBe(false);
  });
  it('full server-side coverage is evidence even when the snippet cannot show every term', () => {
    // The note can contain "cron job" while the ~80-char snippet has no room for "job".
    const row = { title: 'Garden Timer · CRON - Seed List bed sync', snippet: '...the daily sync of the list...' };
    const terms = ['seedlist', 'sync', 'cron', 'job'];
    expect(serverRowShowsQuery({ ...row, coveredTermHits: 4 }, terms)).toBe(true);
    // Partial coverage is still not evidence on its own.
    expect(serverRowShowsQuery({ ...row, coveredTermHits: 3 }, terms)).toBe(false);
    expect(serverRowShowsQuery(row, terms)).toBe(false);
  });
});

describe('arrangeSearchResults', () => {
  // A row id reads: l = literal (quick lane) / s = server only; o = open / d = done;
  // a trailing x = no evidence of the query; digits after "d" = completion day; a "p"
  // = the query sits deep in a long title.
  const facts = {
    isOpen: (t: { id: string }) => t.id[1] === 'o',
    isLiteral: (t: { id: string }) => t.id.startsWith('l'),
    showsQuery: (t: { id: string }) => !t.id.endsWith('x'),
    titlePosition: (t: { id: string }) => (t.id.includes('p') ? 90 : 0),
    completedAt: (t: { id: string }) => (t.id[1] === 'd' ? `2026-09-${t.id.slice(2, 4)}` : undefined),
  };
  const ids = (list: { id: string }[]) => list.map((t) => t.id);
  const ranked = ['ld05', 'lo1', 'sd07', 'so2', 'sd08x', 'so3x', 'lo4'].map(row);

  it('keeps the exact CEO role hit first among dense literal and completed matches', () => {
    for (const query of ['ceo', 'main']) {
      const ceo = { id: 'coordinator', title: 'CEO', org_role: 'main', done: false };
      const noisy = Array.from({ length: 60 }, (_, i) => ({ id: String(i), title: `${query} notes ${i}`, org_role: '', done: i % 2 === 0 }));
      const metadata = [...noisy, ceo].filter(t => taskMatchesLiterally(t, query))
        .sort((a, b) => Number(taskMatchesCeoName(b, query)) - Number(taskMatchesCeoName(a, query)));
      for (const includeDone of [false, true]) {
        const split = arrangeSearchResults(metadata, {
          isOpen: t => !t.done,
          isLiteral: t => taskMatchesLiterally(t, query),
          showsQuery: () => true,
          titlePosition: t => t.title.toLowerCase().indexOf(query),
          completedAt: () => undefined,
        }, includeDone);
        expect(split.primary[0].id).toBe(ceo.id);
        expect(split.primary.filter(t => t.id === ceo.id)).toHaveLength(1);
        expect(split.primary.length + split.completed.length).toBe(61);
      }
    }
  });

  it('shows open literal hits, then completed title hits, then open server hits; folds the rest', () => {
    const { primary, completed, related, looseDone } = arrangeSearchResults(ranked, facts, false);
    expect(ids(primary)).toEqual(['lo1', 'lo4', 'ld05', 'so2']);
    expect(ids(completed)).toEqual(['sd07']);
    expect(ids(related)).toEqual(['so3x']);
    expect(looseDone).toBe(1);
  });

  it('keeps the most recently completed title hits inline and folds the older ones', () => {
    const many = ['lo1', 'ld01', 'ld09', 'ld03', 'ld12', 'ld07'].map(row);
    const { primary, completed } = arrangeSearchResults(many, facts, false);
    expect(INLINE_COMPLETED_HITS).toBe(3);
    expect(ids(primary)).toEqual(['lo1', 'ld12', 'ld09', 'ld07']);
    expect(ids(completed)).toEqual(['ld03', 'ld01']);
  });

  it('ranks a completed title that starts with the query above a long one that merely contains it', () => {
    // Auto-completed imports can have a whole pasted prompt as their title; they must not crowd out short titles.
    const noisy = ['ld20p', 'ld21p', 'ld22p', 'ld02', 'ld01'].map(row);
    const { primary, completed } = arrangeSearchResults(noisy, facts, false);
    expect(ids(primary)).toEqual(['ld02', 'ld01', 'ld22p']);
    expect(ids(completed)).toEqual(['ld21p', 'ld20p']);
  });

  it('never moves a literal row when server hits arrive', () => {
    const quick = ids(arrangeSearchResults(ranked.filter((t) => t.id.startsWith('l')), facts, false).primary);
    const settled = ids(arrangeSearchResults(ranked, facts, false).primary);
    expect(quick).toEqual(['lo1', 'lo4', 'ld05']);
    expect(settled.slice(0, quick.length)).toEqual(quick);
  });

  it('with the Done chip on, keeps pure rank order and sends every loose hit to related', () => {
    const { primary, completed, related, looseDone } = arrangeSearchResults(ranked, facts, true);
    expect(ids(primary)).toEqual(['ld05', 'lo1', 'sd07', 'so2', 'lo4']);
    expect(completed).toEqual([]);
    expect(ids(related)).toEqual(['sd08x', 'so3x']);
    expect(looseDone).toBe(1);
  });

  it('shows the first non-empty fold directly when nothing else is left', () => {
    const onlyDone = arrangeSearchResults(['sd07', 'so3x'].map(row), facts, false);
    expect(ids(onlyDone.primary)).toEqual(['sd07']);
    expect(ids(onlyDone.related)).toEqual(['so3x']);
    const onlyLoose = arrangeSearchResults(['so3x', 'so5x', 'sd08x'].map(row), facts, false);
    expect(ids(onlyLoose.primary)).toEqual(['so3x', 'so5x']);
    expect(onlyLoose.related).toEqual([]);
    expect(onlyLoose.looseDone).toBe(1);
  });
});
