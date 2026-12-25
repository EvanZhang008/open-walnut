/**
 * The built-in "@" source for the user's notes vault (registry.ts).
 *
 *   search  ''  → the notes edited most recently
 *           q   → the Notes page's word search (its keystroke path; no meaning rescore)
 *   resolve     → title, vault path, last edit and the note's opening text, plus the op
 *                 that reads the rest (a session on another host cannot open the file)
 *
 * The ref is the vault-relative path, the same key note_read takes.
 */

import { registerMentionSource, type MentionSourceItem } from './registry.js'
import { noteHitLabel } from '../note-hit-label.js'

const EXCERPT_CHARS = 700

function plain(snippet: string): string {
  return snippet.replace(/<\/?mark>/g, '').replace(/\s+/g, ' ').trim()
}

/** A row leads with the note's file name; its folder and (when it differs) its own title follow. */
function labelled(relPath: string, title: string | undefined, ...rest: string[]): Pick<MentionSourceItem, 'title' | 'subtitle'> {
  const label = noteHitLabel({ path: relPath, title })
  return { title: label.name || relPath, subtitle: [label.folder, label.title, ...rest].filter(Boolean).join(' · ') }
}

function day(iso: string | undefined | null): string {
  return typeof iso === 'string' && iso.length >= 10 ? iso.slice(0, 10) : ''
}

async function recentNotes(limit: number): Promise<MentionSourceItem[]> {
  const { notesIndexReady } = await import('../../web/routes/notes-v2.js')
  await notesIndexReady()
  const { recentNotes: recent } = await import('../notes-index.js')
  const rows = await recent(limit)
  return rows.map((r) => ({
    ref: r.path,
    ...labelled(r.path, r.title, day(r.modified) && `edited ${day(r.modified)}`),
    kind: 'note',
  }))
}

let registered = false

/** Register the core sources once per process (idempotent; run.ts calls it). */
export function ensureCoreMentionSources(): void {
  if (registered) return
  registerMentionSource('core', {
    id: 'notes',
    label: 'Notes',
    keyword: 'notes',
    aliases: ['note'],
    kinds: ['note'],
    order: 10,
    lane: 'top',
    minChars: 0,
    timeoutMs: 3000,
    async search(q, { limit }) {
      if (!q) return recentNotes(limit)
      const { performNotesSearch } = await import('../../web/routes/notes-v2.js')
      // `string` is the keystroke path (double-digit ms); the picker looks notes up by name.
      const payload = await performNotesSearch({ q, limit, mode: 'string' })
      return payload.results.map((r) => ({
        ref: r.path,
        ...labelled(r.path, r.title, plain(r.snippet)),
        kind: 'note',
        // The file name and the note's own title both pick it precisely.
        keys: [r.path.replace(/\.md$/, '').split('/').pop() ?? '', r.title ?? ''].filter(Boolean),
      }))
    },
    async resolve(ref) {
      const { notesIndexReady } = await import('../../web/routes/notes-v2.js')
      await notesIndexReady()
      const { getNotesIndexDb } = await import('../notes-index.js')
      const db = getNotesIndexDb()
      if (!db) return null
      const row = db.prepare('SELECT title, path, body, modified FROM notes WHERE path = ?')
        .get(ref) as { title: string; path: string; body: string; modified: string } | undefined
      if (!row) return null
      const body = row.body.replace(/^---\n[\s\S]*?\n---\n/, '').trim()
      const points = [...body]
      const excerpt = points.length > EXCERPT_CHARS ? `${points.slice(0, EXCERPT_CHARS).join('')}…` : body
      return [
        // The card's head already says `Notes note "<title>" (ref notes:<path>)`.
        `A note in the user's notes vault at vault path ${row.path}${day(row.modified) ? `, edited ${day(row.modified)}` : ''}; read all of it with note_read path="${row.path}".`,
        excerpt ? `Opening text: ${excerpt}` : 'The note is empty.',
      ].join(' ')
    },
  })
  registered = true
}

/** Tests: let the next ensureCoreMentionSources() register again (after clearMentionSources). */
export function __resetCoreMentionSources(): void {
  registered = false
}
