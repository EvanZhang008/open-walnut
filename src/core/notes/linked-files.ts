/**
 * Files a note links to that Notes does not show itself: recordings, video, plain text, data, archives.
 *
 * They are only ever READ, through the attachment route, when a note names one. The tree does not
 * list them and a replica's copy does not carry them (both go by ATTACHMENT_EXTS, core/notes-tree.ts),
 * so a folder of recordings adds nothing to either. Each is answered as a download: a saved web page
 * never runs on this origin.
 */
export const LINKED_FILE_MIME: Readonly<Record<string, string>> = {
  m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', aiff: 'audio/aiff', caf: 'audio/x-caf',
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime',
  txt: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', srt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8', tsv: 'text/tab-separated-values; charset=utf-8',
  json: 'application/json', html: 'application/octet-stream', htm: 'application/octet-stream',
  zip: 'application/zip', epub: 'application/epub+zip', rtf: 'application/rtf',
  pages: 'application/octet-stream', numbers: 'application/octet-stream',
  // No `key`: a Keynote file and a private key share that ending.
}

export function linkedFileMime(name: string): string | undefined {
  const dot = name.lastIndexOf('.')
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
  return Object.hasOwn(LINKED_FILE_MIME, ext) ? LINKED_FILE_MIME[ext] : undefined
}
