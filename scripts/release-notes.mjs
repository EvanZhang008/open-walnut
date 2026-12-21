#!/usr/bin/env bun
/**
 * The notes of one release: its CHANGELOG.md section body, for the GitHub Release
 * the workflow opens after publishing. `bun scripts/release-notes.mjs 0.6.0`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** GitHub refuses a release whose notes are longer than this (HTTP 422, "body is too long"). */
export const RELEASE_BODY_LIMIT = 125_000

/**
 * Notes that fit a GitHub Release: whole lines up to `limit` characters (one less than
 * GitHub's, for the newline both writers end the file with), then one line saying how
 * many entries were left out. 0.6.51's notes, a week of commit subjects (1,393
 * entries, 128,369 characters), were refused after npm had already published it,
 * which left the tag without its Release, files, formula and Mac app.
 */
export function fitReleaseBody(text, limit = RELEASE_BODY_LIMIT - 1) {
  if (text.length <= limit) return text
  const lines = text.split('\n')
  const kept = []
  let size = 0
  let i = 0
  // Room for the closing line, whatever the count it names.
  const budget = limit - 200
  for (; i < lines.length && size + lines[i].length + 1 <= budget; i++) {
    kept.push(lines[i])
    size += lines[i].length + 1
  }
  const left = lines.slice(i).filter((l) => l.startsWith('- ')).length
  // Never end on a blank line or on a heading whose entries were all cut.
  while (kept.length && (!kept[kept.length - 1].trim() || kept[kept.length - 1].startsWith('#'))) kept.pop()
  const closing = `_...and ${left} more ${left === 1 ? 'entry' : 'entries'} not listed here; the commits between this version's tag and the previous one hold them all._`
  return kept.length ? `${kept.join('\n')}\n\n${closing}` : closing
}

/** The body under `## [version]`, up to the next `## [` heading; null when absent or empty. */
export function releaseNotes(text, version) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`))
  if (start < 0) return null
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## ['))
  if (end < 0) end = lines.length
  const body = lines.slice(start + 1, end).join('\n').trim()
  return body || null
}

function main() {
  const version = (process.argv[2] ?? '').replace(/^v/, '')
  if (!version) {
    process.stderr.write('usage: release-notes.mjs <version>\n')
    process.exit(2)
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const notes = releaseNotes(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version)
  process.stdout.write(`${notes ? fitReleaseBody(notes) : 'See CHANGELOG.md.'}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
