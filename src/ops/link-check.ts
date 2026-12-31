/**
 * link_check: which code reviews, tickets or pull requests a text for the user names with
 * no link to open them (src/lib/missing-links.ts). A session may call it on a draft. It runs in the
 * caller's own process and asks only GitHub, whether a linked commit exists (github-commit-check.ts).
 */
import { z } from 'zod'
import { defineOp } from './registry.js'
import { findMissingLinks, missingLinksNote } from '../lib/missing-links.js'
import { deadCommitLinksNote, findDeadCommitLinks } from '../lib/github-commit-check.js'

defineOp({
  name: 'link_check',
  title: 'Check a text for the user for ids with no link',
  description: 'Read-only, runs locally (it asks GitHub whether a linked commit exists). Lists the code reviews (CR-...), '
    + 'tickets and pull requests that text written for the user names with no full URL to open them, and the GitHub '
    + 'commit links in it that open nothing, with the note saying what to fix. Everything a thread, '
    + 'letter or question names must be a link, so the reader can open it with one click.',
  input: {
    text: z.string().max(200000).optional().describe('The text to check (Markdown or HTML)'),
    // Accepted and answered with nothing, for the AskUserQuestion hook of a session started by an older version: such a session keeps sending it until it is respawned (its next compaction does it).
    hook_input: z.record(z.string(), z.unknown()).optional().describe('Sent by an older AskUserQuestion hook; the answer is then empty'),
  },
  handler: async (args) => {
    if (args.hook_input) return {}
    const text = String(args.text ?? '')
    const missing = findMissingLinks(text)
    const dead = await findDeadCommitLinks(text)
    const fix = 'Fix it before it goes to the user.'
    const notes = [missingLinksNote(missing, 'This text', fix), deadCommitLinksNote(dead, 'This text', fix)].filter(Boolean)
    return { missing, dead_commit_links: dead, note: notes.length ? notes.join(' ') : null }
  },
  // A hook's call prints what a harness reads as it is.
  answer: { kind: 'content', whole_for: (args) => args.hook_input !== undefined },
  tags: { readonly: true, remote: 'allow' },
})
