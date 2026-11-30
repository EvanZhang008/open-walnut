/**
 * Ratchet: a built-in plugin may run on the machine that led before only when every outward write of
 * it is one counted send (plugins/placed-sends.ts, outward-send.ts withOutwardSend): there the sync
 * door refuses every account write, since it cannot ask the leader. Read from the source:
 *   - every built-in plugin (a manifest under src/integrations) has an entry in PLACED_SENDS;
 *   - every outward door function (doors.ts OUTWARD_DOORS) in a wired plugin's folder counts its
 *     write, and the calendar's three source writes each sit inside a counted send;
 *   - every write method of a wired sync plugin (private-tasks/sync-guard.ts SYNC_METHOD_DOORS)
 *     reaches its service only inside a counted send: each function it calls is a counting one, sits
 *     inside one, or is listed here as local with why;
 *   - the tracker's client writes are made only by the push a counted send runs.
 * A new plugin, a new door or a new write method that is not counted turns this red.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { codeOf, spanFrom } from '../leader/switch/clock-scan.js'
import { OUTWARD_DOORS } from '../../../src/core/leader/switch/doors.js'
import { SYNC_METHOD_DOORS } from '../../../src/core/private-tasks/sync-guard.js'
import { PLACED_SENDS, placedSendsWired } from '../../../src/core/plugins/placed-sends.js'

const SRC = path.resolve(__dirname, '../../../src')
const code = (rel: string) => codeOf(fs.readFileSync(path.join(SRC, rel), 'utf8'))

/** Calls a wired sync plugin's write method makes that reach no service, each with why. */
const LOCAL_CALLS: Record<string, Record<string, string>> = {
  jira: { isJiraPushSuccess: 'reads a push result' },
  'ms-todo': { registerDeletedMsIds: 'records the deleted id in Walnut, so a pull does not import it again' },
}

const builtins = fs.readdirSync(path.join(SRC, 'integrations'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(SRC, 'integrations', d.name, 'manifest.json')))
  .map((d) => ({ dir: d.name, id: (JSON.parse(fs.readFileSync(path.join(SRC, 'integrations', d.name, 'manifest.json'), 'utf8')) as { id: string }).id }))

/** The `(...)` spans of every call of `name` in `text` (a definition is no call). */
function callSpans(text: string, name: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = []
  for (const m of text.matchAll(new RegExp(`(?<![\\w.])${name}(?:<[^>()]*>)?\\(`, 'g'))) {
    if (/function\s*$/.test(text.slice(Math.max(0, m.index! - 12), m.index!))) continue
    const span = spanFrom(text, m.index! + m[0].length - 1)
    out.push({ from: span.from, to: span.from + span.text.length })
  }
  return out
}
const inside = (at: number, spans: Array<{ from: number; to: number }>) => spans.some((s) => at > s.from && at < s.to)

/** The body (`{ ... }`) of a function or method named `fn` in `text`, or null. */
function bodyOf(text: string, fn: string): string | null {
  const m = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?(?:function\\s+)?${fn}\\s*(?:<[^>()]*>)?\\(`).exec(text)
  if (!m) return null
  const params = spanFrom(text, m.index + m[0].length - 1)
  return spanFrom(text, params.from + params.text.length, '{', '}').text
}

/** The methods of the sync object a plugin registers: `name -> body`. */
function syncMethods(text: string): Map<string, string> {
  const at = text.search(/const sync: IntegrationSync = \{/)
  expect(at, 'no sync object found: update this ratchet').toBeGreaterThan(-1)
  const block = spanFrom(text, at + 'const sync: IntegrationSync = '.length, '{', '}').text
  const out = new Map<string, string>()
  for (const m of block.matchAll(/^ {4}(?:async )?(\w+)\(/gm)) {
    const params = spanFrom(block, m.index! + m[0].length - 1)
    out.set(m[1]!, spanFrom(block, params.from + params.text.length, '{', '}').text)
  }
  return out
}

/**
 * Door functions of a wired plugin that write nothing themselves: the mail approvals only hold a
 * draft back before the send, which sends.ts execute counts under the draft's idempotency key.
 */
const PRECHECKS: Record<string, string> = {
  'integrations/mail/approvals.ts#consoleSend': 'it approves the draft; sends.ts execute begins the counted op before anything is sent',
  'integrations/mail/approvals.ts#mintAndSend': 'it approves the draft; sends.ts execute begins the counted op before anything is sent',
  // The body reader reads this one's multi-line return type as its body: its write site is pinned by the mail test below.
  'integrations/mail/service.ts#markReadMany': 'its write is pinned inside a counted send by the mail test below',
  'integrations/mail/mail-filter-moves.ts#move': 'a private method the body reader does not find: its write is pinned inside a counted send by the mail test below',
}

describe('which built-in plugins may run on another machine (placed-sends.ts)', () => {
  it('every built-in plugin has an entry, and no entry names a plugin that is gone', () => {
    expect(builtins.map((b) => b.id).sort()).toEqual(Object.keys(PLACED_SENDS).sort())
  })

  it('says nothing for a wired plugin or one the person installed, and why for one that is not wired', () => {
    for (const id of Object.keys(PLACED_SENDS)) expect(placedSendsWired(id), id).toBeNull()
    expect(Object.values(PLACED_SENDS).every((w) => w.wired)).toBe(true)
    expect(placedSendsWired('acme-notes')).toBeNull()
  })

  it('every outward door function in a wired plugin\'s folder counts its write', () => {
    const wiredDirs = builtins.filter((b) => PLACED_SENDS[b.id]?.wired).map((b) => `integrations/${b.dir}/`)
    const rows = OUTWARD_DOORS.filter((d) => wiredDirs.some((dir) => d.file.startsWith(dir)))
    expect(rows.length, 'the calendar\'s doors are found').toBeGreaterThanOrEqual(3)
    for (const door of rows) {
      if (PRECHECKS[`${door.file}#${door.fn}`]) continue
      const body = bodyOf(code(door.file), door.fn)
      expect(body, `${door.file} ${door.fn}`).not.toBeNull()
      // A mail's send counts under its own op id (begun with beginOutwardSend); every other write is a counted send.
      expect(body, `${door.file} ${door.fn} writes to an account outside a counted send`).toMatch(/\bwithOutwardSend\(|\bbeginOutwardSend\(/)
    }
  })

  it('the calendar\'s source writes each sit inside a counted send', () => {
    const text = code('integrations/calendar/service.ts')
    const spans = callSpans(text, 'withOutwardSend')
    const writes = [...text.matchAll(/source\.(createEvent|updateEvent|deleteEvent)\(/g)]
    expect(writes).toHaveLength(3)
    for (const w of writes) expect(inside(w.index!, spans), `${w[1]} outside a counted send`).toBe(true)
  })

  it('every write method of a wired sync plugin reaches its service only inside a counted send', () => {
    const syncPlugins = builtins.filter((b) => PLACED_SENDS[b.id]?.wired && /registerSync\(/.test(code(`integrations/${b.dir}/index.ts`))
      && /const sync: IntegrationSync = \{/.test(code(`integrations/${b.dir}/index.ts`)))
    expect(syncPlugins.map((b) => b.id).sort()).toEqual(['jira', 'ms-todo'])
    for (const b of syncPlugins) {
      const dir = path.join(SRC, 'integrations', b.dir)
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => `integrations/${b.dir}/${f}`)
      const index = code(`integrations/${b.dir}/index.ts`)
      // A counting function: one of the plugin's own whose body runs withOutwardSend.
      const counting = new Set<string>()
      for (const f of files) {
        const text = code(f)
        for (const m of text.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)/g)) {
          if (/\bwithOutwardSend\(/.test(bodyOf(text, m[1]!) ?? '')) counting.add(m[1]!)
        }
      }
      // ...under the name the index imports it by from the plugin's own folder (`msTodoSend as counted`).
      for (const m of index.matchAll(/import \{([^}]+)\} from '\.\/[\w-]+\.js'/g)) {
        for (const spec of m[1]!.split(',')) {
          const [imported, local] = spec.trim().split(/\s+as\s+/)
          if (imported && local && counting.has(imported)) counting.add(local)
        }
      }
      expect(counting.size, `${b.id} has no counting function`).toBeGreaterThan(0)
      for (const [method, body] of syncMethods(index)) {
        if (SYNC_METHOD_DOORS[method as keyof typeof SYNC_METHOD_DOORS] !== 'write') continue
        const spans = [...counting].flatMap((n) => callSpans(body, n))
        const imported = [...body.matchAll(/const \{([^}]+)\} = await import\(/g)]
          .flatMap((m) => m[1]!.split(',').map((s) => s.trim().split(/\s*:\s*/).pop()!).filter(Boolean))
        for (const name of imported) {
          if (counting.has(name) || LOCAL_CALLS[b.id]?.[name]) continue
          for (const call of callSpans(body, name)) {
            expect(inside(call.from, spans), `${b.id}.${method} calls ${name} outside a counted send`).toBe(true)
          }
        }
      }
    }
  })

  it('the mail plugin\'s writes to the mail server each sit inside a counted send, and its connection is a read session', () => {
    const SITES: Array<[file: string, call: RegExp, around: string]> = [
      ['integrations/mail/service.ts', /spec\.markRead!\(/g, 'withOutwardSend'],
      ['integrations/mail/service.ts', /spec\.markReadMany!\(/g, 'withOutwardSend'],
      ['integrations/mail/invites.ts', /spec\.respondToInvite!\(/g, 'withOutwardSend'],
      ['integrations/mail/mail-filter-moves.ts', /\bcall\(rows/g, 'withOutwardSend'],
      ['integrations/mail/unsubscribe.ts', /this\.runRung\(rung/g, 'withOutwardSend'],
      // The send itself: begun under its idempotency key, run in the approved scope of that count.
      ['integrations/mail/sends.ts', /\.provider\(send\.account_id\)\.send\(/g, 'runApprovedSend'],
      // The IMAP session: the connection is let through as a read session, every change rides a counted send above.
      ['integrations/mail-imap/client.ts', /\bclient\.connect\(\)/g, 'asAccountConnection'],
    ]
    for (const [file, call, around] of SITES) {
      const text = code(file)
      const spans = callSpans(text, around)
      const found = [...text.matchAll(call)]
      expect(found.length, `${file}: ${call} is no longer found: update this ratchet`).toBeGreaterThan(0)
      for (const m of found) expect(inside(m.index!, spans), `${file}: ${m[0]} outside ${around}`).toBe(true)
    }
  })

  // Review 2026-11-30 (finding 16): the sites above are pinned by name, so a NEW provider method that writes (a flag, a draft)
  // would pass unseen. Every method a mail provider offers is classified here: a new one fails until it is read or counted.
  it('every method of a mail provider is classified as a read or as a counted write', () => {
    const READS = new Set([
      'watch', 'listUnread', 'unreadIds', 'inviteDetails', 'getAttachment', 'listAccounts', 'accountCapabilities', 'fetchListHeaders',
      'categoryHints', 'search', 'listMailboxes', 'poll', 'health', 'getBody', 'getEnvelopes', 'removeAccount',
    ])
    const WRITES = new Set(['markRead', 'markReadMany', 'respondToInvite', 'moveMany', 'archiveMany', 'send'])
    // Offered by the type but called nowhere: a first call must be pinned above, so it fails until it is moved to WRITES.
    const UNCALLED_WRITES = ['setFlag', 'saveDraft']
    const source = ts.createSourceFile('types.ts', fs.readFileSync(path.join(SRC, 'integrations/mail/types.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
    const names: string[] = []
    source.forEachChild((n) => {
      if (ts.isInterfaceDeclaration(n) && n.name.text === 'MailProviderSpec') {
        for (const m of n.members) if ((ts.isMethodSignature(m) || ts.isPropertySignature(m)) && ts.isIdentifier(m.name) && (ts.isMethodSignature(m) || (m.type && ts.isFunctionTypeNode(m.type)))) names.push(m.name.text)
      }
    })
    expect(names.length, 'MailProviderSpec has no methods found: update this ratchet').toBeGreaterThan(8)
    for (const name of UNCALLED_WRITES) {
      for (const f of fs.readdirSync(path.join(SRC, 'integrations/mail'), { recursive: true }).map(String).filter((x) => x.endsWith('.ts'))) {
        expect(code(`integrations/mail/${f}`), `${f} calls ${name}: pin it inside a counted send and move it to WRITES`).not.toMatch(new RegExp(`\\.${name}\\?*\\.?\\(`))
      }
    }
    const unclassified = names.filter((name) => !(READS.has(name) || WRITES.has(name) || UNCALLED_WRITES.includes(name)))
    expect(unclassified, 'new MailProviderSpec methods: classify each as a read or as a counted write (and pin its call sites above)').toEqual([])
  })

  it('the local plugin, which writes to no account, reaches nothing: its sync is all no-ops', () => {
    const local = code('integrations/local/index.ts')
    expect(local).toMatch(/const noopSync: IntegrationSync = \{/)
    expect(local).not.toMatch(/\bimport\(|\bfetch\(|\brequest\(|\bawait\b/)
  })

  it('the tracker\'s client writes are made only by the push its counted send runs', () => {
    const sync = code('integrations/jira/sync.ts')
    const push = bodyOf(sync, 'pushTaskToJira')!
    for (const w of ['createIssue', 'updateIssue', 'addComment', 'updateComment', 'doTransition']) {
      const all = sync.match(new RegExp(`client\\.${w}\\(`, 'g'))?.length ?? 0
      const inPush = push.match(new RegExp(`client\\.${w}\\(`, 'g'))?.length ?? 0
      expect(all, `client.${w}`).toBe(inPush)
      expect(all, `client.${w} is no longer called: update this ratchet`).toBeGreaterThan(0)
    }
    const spans = callSpans(sync, 'withOutwardSend')
    const calls = callSpans(sync, 'pushTaskToJira')
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(inside(c.from, spans), 'pushTaskToJira outside a counted send').toBe(true)
    for (const f of fs.readdirSync(path.join(SRC, 'integrations', 'jira')).filter((x) => x.endsWith('.ts') && x !== 'sync.ts' && x !== 'jira-client.ts')) {
      expect(code(`integrations/jira/${f}`), `${f} writes to the tracker itself`).not.toMatch(/\.(createIssue|updateIssue|addComment|updateComment|doTransition)\(/)
    }
  })
})
