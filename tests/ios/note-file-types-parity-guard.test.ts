/**
 * A type the phone makes a link of in a note must be one the server sends, or the tap ends in an
 * error; a type the server sends must be a link on the phone, or the file cannot be opened there.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { LINKED_FILE_MIME } from '../../src/core/notes/linked-files.js'
import { ATTACHMENT_EXTS } from '../../src/core/notes-tree.js'

describe('the files a note links to', () => {
  it('are the same types on the phone and on the server', () => {
    const swift = fs.readFileSync(path.join(process.cwd(), 'ios-native/Walnut/Markdown/NoteFileReference.swift'), 'utf8')
    const list = swift.match(/served: Set<String> = \[([\s\S]*?)\n {4}\]/)?.[1] ?? ''
    const phone = [...list.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()
    const documents = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']
    for (const ext of documents) expect(ATTACHMENT_EXTS.has(ext), ext).toBe(true)
    expect(phone).toEqual([...documents, ...Object.keys(LINKED_FILE_MIME)].sort())
  })
})
