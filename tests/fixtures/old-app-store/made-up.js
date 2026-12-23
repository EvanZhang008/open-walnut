/**
 * What the made-up old app holds: read by fill.html in WebKit on a Mac, by the unit test that
 * compares the export with it, and by the Electron spec. Nobody's words are in it.
 */
const LONG = 'A long reply, line after line. \u4e2d\u6587 \ud83e\udd9e\n'.repeat(1700)

export const LOCAL = [
  ['draft:session:aaaa-1111', 'Please look at the log first'],
  ['draft:session:bbbb-2222', LONG],
  ['draft:session:cccc-3333', '\u8349\u7a3f\uff1a\u660e\u5929\u518d\u53d1 \ud83d\ude80\u200d "quoted" \\ \u0000 end'],
  ['draft:question:aaaa-1111:q1', 'half of a pair: \ud83d'],
  ['draft:routine-form:new', JSON.stringify({ name: 'Morning check', words: 'Look at the \u5929\u6c14' })],
  ['draft:ask-pages:aaaa-1111', JSON.stringify([{ pageKey: 'pending:1', parentKey: '', parentMsgId: 'm1', title: 'First' }])],
  ['side-thread-draft:aaaa-1111', 'a side question'],
  ['walnut-drafts-meta', JSON.stringify({ 'draft:session:aaaa-1111': 1000, 'draft:session:bbbb-2222': 2000, 'draft:session:cccc-3333': 3000, 'draft:session:sent-0000': 4000 })],
  ['walnut.attachments:draft:session:aaaa-1111', JSON.stringify([{ id: 'f1', kind: 'file', name: 'plan.txt', size: 3, status: 'done', path: '/tmp/plan.txt' }])],
  ['open-walnut-diff-review:aaaa-1111', JSON.stringify([{ id: 1, filePath: 'a.ts', anchorKey: 'k', changeKeys: ['k'], loc: 'a.ts:1', code: 'x', comment: 'rename this' }])],
  ['walnut-drawing:tab1:board', JSON.stringify({ elements: [1, 2, 3] })],
  ['open-walnut-theme', 'dark'],
  ['', 'an empty key'],
  ['draft:empty', ''],
]

const at = Date.UTC(2026, 11, 1)
export const DATABASES = [
  {
    name: 'walnut-file-drafts', version: 1, store: 'drafts', options: undefined, index: ['updatedAt', 'updatedAt'],
    records: [
      ['local /home/someone/notes.md', { host: null, path: '/home/someone/notes.md', text: `# Notes\n${LONG.slice(0, 4000)}`, baseHash: 'abc', updatedAt: at }],
      ['devbox /srv/\u6587\u4ef6.txt', { host: 'devbox', path: '/srv/\u6587\u4ef6.txt', text: 'unsaved \ud83d\ude00', baseHash: 'def', updatedAt: at + 1 }],
    ],
  },
  {
    name: 'made-up-kept-files', version: 3, store: 'files', options: { keyPath: 'id', autoIncrement: true }, index: undefined,
    records: [
      [7, {
        id: 7,
        file: new File([Uint8Array.from({ length: 5000 }, (_, i) => (i * 31) % 256)], '\u56fe.png', { type: 'image/png', lastModified: at }),
        blob: new Blob(['some words \u4e2d'], { type: 'text/plain' }),
        bytes: Uint8Array.of(0, 1, 254, 255).buffer, view: Float64Array.of(1.5, -0, Infinity), when: new Date(at),
        map: new Map([['a', { b: undefined }], [2, new Set([1n, null])]]), odd: [NaN, -0, 1e300, true, /a\/b/giu],
      }],
    ],
  },
  // A copy of what the server holds: it is made again, not moved.
  { name: 'walnut-history-cache', version: 1, store: 'history', options: undefined, index: undefined, records: [['s1', { rows: ['cached'] }]] },
]
