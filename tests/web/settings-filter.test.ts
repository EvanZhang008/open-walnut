import { describe, expect, it, vi } from 'vitest'
vi.mock('@/components/common/AgentText', () => ({ AgentText: () => null }))
import {
  filterEntries,
  rowsShown,
  PAGE_LINK_KEYWORDS,
  primaryHit,
  truncateHint,
  HINT_MAX,
  type FilterEntry,
} from '../../web/src/components/settings/settings-filter.js'
import { CORE_PANE_IDS, corePaneFilterEntry } from '../../web/src/components/settings/settings-routing.js'
import { EXPERIMENTAL_ROWS } from '../../web/src/components/settings/sections/ExperimentalSection.js'

// Nav order: the Manage page links and the Apps link first, then every core pane in registry order.
const PAGE_LINKS: FilterEntry[] = ['agents', 'skills', 'commands', 'memory'].map((id) => ({
  key: `link:${id}`,
  kind: 'link',
  label: id[0].toUpperCase() + id.slice(1),
  keywords: PAGE_LINK_KEYWORDS[id],
}))
const ENTRIES: FilterEntry[] = [...PAGE_LINKS, ...CORE_PANE_IDS.map(corePaneFilterEntry)]

const keys = (q: string) => filterEntries(ENTRIES, q).map((h) => h.key)
const hit = (q: string, key: string) => filterEntries(ENTRIES, q).find((h) => h.key === key)

describe('Find a setting matcher', () => {
  it('finds every pane that talks about models', () => {
    expect(keys('model')).toEqual(expect.arrayContaining(['advanced', 'tasks']))
    // F22: the hint names the row.
    expect(hit('model', 'advanced')?.hint).toBe('Api model')
  })

  it('shows the row label for an anchored or row keyword', () => {
    expect(hit('default engine', 'sessions')?.hint).toBe('Default engine')
    expect(hit('default engine', 'sessions')?.anchor).toBe('default-engine-select') // F20
    const name = hit('your name', 'general')
    expect(name?.hint).toBe('Your name')
    expect(name?.anchor).toBe('settings-name')
  })

  it('counts folded sections under their owner pane', () => {
    // The Cloud companion is a sub-page of Phones & Cloud now, with its own nav row.
    expect(primaryHit(filterEntries(ENTRIES, 'cloud companion'))?.key).toBe('cloud')
    expect(primaryHit(filterEntries(ENTRIES, 'tailscale'))?.key).toBe('devices-tailscale')
    expect(primaryHit(filterEntries(ENTRIES, 'browser link'))?.key).toBe('devices-browser')
    expect(primaryHit(filterEntries(ENTRIES, 'focus tiers'))?.key).toBe('tasks')
    expect(hit('focus tiers', 'tasks')?.hint).toBe('Focus Tiers')
    expect(primaryHit(filterEntries(ENTRIES, 'use an api'))?.key).toBe('advanced')
  })

  it('opens Sessions for agent: a word-start keyword beats mid-word, panes beat page links', () => {
    const hits = filterEntries(ENTRIES, 'agent')
    expect(hits.map((h) => h.key)).toContain('link:agents')
    expect(hits[0].key).toBe('link:agents') // label prefix ranks first ...
    expect(primaryHit(hits)?.key).toBe('sessions') // ... but Enter stays in Settings
    expect(hit('agent', 'sessions')?.wordStart).toBe(true)
  })

  it('finds triage in Tasks and Inbox Triage', () => {
    expect(keys('triage')).toEqual(expect.arrayContaining(['tasks', 'triage']))
    expect(primaryHit(filterEntries(ENTRIES, 'triage'))?.key).toBe('triage')
    expect(hit('triage', 'triage')?.hint).toBeNull()
    expect(hit('triage', 'triage')?.labelRanges).toEqual([[6, 12]])
  })

  it('finds notify in Tasks', () => {
    expect(keys('notify')).toContain('tasks')
  })

  it('has no Apps link to find: a plugin is never in Settings (the nav points a search to Apps)', () => {
    expect(keys('slack')).not.toContain('link:apps')
    expect(keys('plugin')).not.toContain('link:apps')
  })

  it('finds idle in Sessions only, with its row label', () => {
    expect(keys('idle')).toEqual(['sessions'])
    expect(hit('idle', 'sessions')?.hint).toBe('Idle timeout')
    expect(hit('idle', 'sessions')?.anchor).toBe('idle-timeout')
  })

  it('needs every term and ignores case and extra spaces', () => {
    expect(keys('  IDLE   Timeout ')).toEqual(['sessions'])
    expect(keys('idle zzzq')).toEqual([])
    expect(keys('zzzq')).toEqual([])
    expect(keys('   ')).toEqual([])
  })

  it('N17: a folded title that only mentions a term never outranks the pane that owns it', () => {
    // "Use an API instead of Claude Code" is folded under Advanced; Claude Code lives in Sessions.
    expect(primaryHit(filterEntries(ENTRIES, 'claude code'))?.key).toBe('sessions')
    expect(primaryHit(filterEntries(ENTRIES, 'claude'))?.key).toBe('sessions')
    // ... but a query that starts the folded title still opens its pane first.
    expect(primaryHit(filterEntries(ENTRIES, 'use an api'))?.key).toBe('advanced')
    expect(hit('instead', 'advanced')?.hint).toContain('instead')
  })

  it('F22: word-start keywords beat mid-word labels; hints name rows; wifi and slack are found', () => {
    expect(primaryHit(filterEntries(ENTRIES, 'port'))?.key).toBe('advanced')
    expect(hit('port', 'advanced')?.hint).toBe('Port') // N17: the row's real label
    expect(keys('slack')).toContain('triage')
    // Wi-Fi is its own way's tab (2026-11-21): its pairing and its browser sign-in live there.
    expect(keys('wifi')).toContain('devices-wifi')
    expect(hit('qr', 'devices-wifi')?.hint).toBe('Pair the Walnut app')
    expect(hit('sign-in code', 'devices-wifi')?.hint).toBe('Sign in a browser')
    expect(hit('theme', 'general')?.hint).toBe('Appearance')
    // Pairing lives on each way's tab (2026-11-18): "qr" finds the Cloud companion's and Tailscale's.
    expect(hit('qr', 'cloud')?.hint).toBe('Pair the Walnut app')
    expect(hit('qr', 'devices-tailscale')?.hint).toBe('Pair the Walnut app')
  })

  it('keeps nav order inside one rank level', () => {
    const hits = filterEntries(ENTRIES, 'model').filter((h) => h.level === 2 && h.wordStart && !h.exact)
    const order = hits.map((h) => h.order)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('caps hint text at 32 characters with three dots', () => {
    const long = 'Scheduled copies of your Walnut data to an S3 bucket.'
    const cut = truncateHint(long, long.indexOf('bucket'))
    expect(cut.length).toBeLessThanOrEqual(HINT_MAX)
    expect(cut).toMatch(/^\.\.\./)
    expect(cut).not.toMatch(/[\u2026\u2013\u2014]/)
    expect(truncateHint('short')).toBe('short')
  })

  it('uses a description snippet when only the description matches', () => {
    const d = hit('bucket', 'backup')
    expect(d?.level).toBe(2) // `bucket` is a keyword too
    // "Amazon" is only in Backup's description ("... Google Drive or Amazon S3, and restore.").
    const snippet = hit('amazon', 'backup')
    expect(snippet?.level).toBe(3)
    expect(snippet?.hint).toContain('Amazon S3')
    expect((snippet?.hint ?? '').length).toBeLessThanOrEqual(HINT_MAX)
  })

  it('2026-12-20 QA: "thread" finds one pane, Experimental, and its hit lands on the Threads row', () => {
    expect(keys('thread')).toEqual(['experimental'])
    expect(keys('threads')).toEqual(['experimental'])
    expect(hit('thread', 'experimental')?.hint).toBe('Threads')
    expect(hit('thread', 'experimental')?.anchor).toBe('experimental-threads')
  })

  it('every Experimental row: a search by its name lands on that row', () => {
    expect(EXPERIMENTAL_ROWS.length).toBeGreaterThan(40)
    for (const { rowLabel, anchor } of EXPERIMENTAL_ROWS) {
      const found = hit(rowLabel, 'experimental')
      expect(found?.anchor, rowLabel).toBe(anchor)
      expect(found?.hint, rowLabel).toBeTruthy()
    }
  })

  it('Enter opens a page link named by the word over a pane that only has it in a row or description', () => {
    expect(primaryHit(filterEntries(ENTRIES, 'memory'))?.key).toBe('link:memory')
    // A word inside a link's name ("and" in Commands) never takes Enter out of Settings.
    expect(primaryHit(filterEntries(ENTRIES, 'and'))?.kind).toBe('pane')
  })

  it('a row name never takes a word from the pane that has it as a keyword', () => {
    // Rows rank at description level: "calendars" stays Calendar's, "messages" Inbox Triage's.
    for (const entry of ENTRIES.filter((e) => e.key !== 'experimental')) {
      for (const kw of entry.keywords ?? []) {
        const word = typeof kw === 'string' ? kw : kw.word
        expect(primaryHit(filterEntries(ENTRIES, word))?.key, `${entry.key}: ${word}`).not.toBe('experimental')
      }
    }
  })

  it('a few words of a row name land on the row that holds them as written', () => {
    expect(hit('glass edges', 'experimental')?.anchor).toBe('experimental-chat_glass_edges')
    expect(hit('glass edges', 'experimental')?.hint).toBe('Glass edges in session chats')
    expect(hit('reply language', 'experimental')?.anchor).toBe('experimental-reply_language_gate')
    // The Sessions row of the same name still opens first.
    expect(primaryHit(filterEntries(ENTRIES, 'reply language'))?.key).toBe('sessions')
  })

  describe('rowsShown: the rows a query leaves drawn in a pane, by the nav\'s rules', () => {
    const experimental = ENTRIES.find((e) => e.key === 'experimental')!
    const ids = (q: string) => { const shown = rowsShown(experimental, q); return shown && [...shown].sort() }

    it('"thread" leaves only the rows of Experimental that are about threads', () => {
      expect(ids('thread')).toEqual(['experimental-artifacts_shown', 'experimental-threads'])
      expect(ids('  THREADS ')).toEqual(['experimental-artifacts_shown', 'experimental-threads'])
      // A word the pane's name holds next to a row's word: still the row.
      expect(ids('experimental threads')).toEqual(['experimental-artifacts_shown', 'experimental-threads'])
    })

    it.each(['', '   ', 'zzzq', 'glass zzzq', 'exper', 'experiment', 'experimental', 'developer'])(
      'draws every row for %j: no words, words the nav finds nothing for, or the pane by its own name or keyword', (q) => {
        expect(rowsShown(experimental, q)).toBeNull()
      })

    it('the rows holding the most of the words, a row drawn under another coming with it', () => {
      expect(ids('every experiment')).toEqual(['experimental-every_experiment'])
      expect(ids('glass edges')).toEqual(['experimental-chat_glass_edges'])
      // The parent matches: the switch under it comes too.
      expect(ids('hidden parts')).toEqual(['experimental-chat_hidden_parts', 'hidden-parts-engine', 'hidden-parts-unseen'])
      // The switch under it matches: it is drawn with the row it sits under.
      expect(ids("engine's own")).toEqual(['experimental-chat_hidden_parts', 'hidden-parts-engine', 'hidden-parts-unseen'])
      expect(ids('model does not see')).toEqual(['experimental-chat_hidden_parts', 'hidden-parts-engine', 'hidden-parts-unseen'])
    })

    it('needs a pane with rows', () => {
      expect(rowsShown(null, 'thread')).toBeNull()
      expect(rowsShown(ENTRIES.find((e) => e.key === 'sessions'), 'reply language')).toBeNull()
      const rows = [
        { rowLabel: 'Glass edges in session chats', anchor: 'a' },
        { rowLabel: 'Session chats keep the line you read', anchor: 'b' },
        { rowLabel: 'Glass toolbar', anchor: 'c' },
        { rowLabel: 'Lines under it', anchor: 'c', rowId: 'c-sub' },
      ]
      const pane: FilterEntry = { key: 'p', kind: 'pane', label: 'Pane', rows }
      expect([...rowsShown(pane, 'session chats')!].sort()).toEqual(['a', 'b'])
      expect([...rowsShown(pane, 'glass chats')!]).toEqual(['a'])
      expect([...rowsShown(pane, 'glass toolbar')!].sort()).toEqual(['c', 'c-sub'])
    })
  })
})
