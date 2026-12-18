/**
 * A picture that does not load never draws as the browser's broken picture mark beside its file
 * name (2026-12-18: a picture the user sent four days before drew that way on his thread card,
 * and so did his attachments in the chat). Every <img> where a message's pictures are drawn has
 * one of three ends: its own `onError`, a box that says "Picture not available" in its place
 * (`picture-item`, or the block of rendered text; utils/missed-pictures.ts notePictureFailed and
 * globals.css), or a line in EXEMPT below saying why it cannot fail.
 *
 * A new <img> in these folders with none of them fails here. The rule itself is
 * tests/web/missed-pictures.test.ts; the browser half is
 * tests/e2e/browser/missed-picture-asked-again.spec.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** Where a message's pictures are drawn: the chats, the thread cards, the letters. */
const FOLDERS = ['web/src/components/sessions', 'web/src/components/chat', 'web/src/components/org', 'web/src/components/inbox']

/** <img> elements that need no end of their own: how many in the file, and why none can draw broken. */
const EXEMPT: Record<string, { count: number; why: string }> = {
  'web/src/components/chat/ChatMessage.tsx': { count: 3, why: 'pictures held in the page as data: addresses' },
  'web/src/components/chat/ComposerAttachmentStrip.tsx': { count: 1, why: 'a picture being attached: its bytes, or the upload this page just made' },
  'web/src/components/chat/camera/CameraDock.tsx': { count: 1, why: 'the cover of a video the page holds' },
  'web/src/components/org/OrgAvatar.tsx': { count: 1, why: 'an avatar drawn from a data: address' },
  'web/src/components/org/OrgAvatarDialog.tsx': { count: 3, why: 'avatars drawn from data: addresses' },
  'web/src/components/sessions/DraftSessionPanel.tsx': { count: 1, why: 'the app\'s own icon' },
  'web/src/components/sessions/SessionBrowserCard.tsx': { count: 1, why: 'the tab picture the server sent as a data: address' },
  'web/src/components/sessions/SessionBrowserReplay.tsx': { count: 2, why: 'the replay pictures the server sent as data: addresses' },
  'web/src/components/sessions/SessionChatHistory.tsx': { count: 1, why: 'a picture just sent, still held as its bytes' },
}

function tsxFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...tsxFiles(rel))
    else if (e.name.endsWith('.tsx') && !e.name.includes('.test.')) out.push(rel)
  }
  return out
}

/** The <img> elements of a source file that have neither an onError nor a box that says so: their line numbers. */
function bareImgs(src: string): number[] {
  const lines: number[] = []
  for (const m of src.matchAll(/<img\b/g)) {
    const at = m.index!
    const lineStart = src.lastIndexOf('\n', at) + 1
    // (A comment that names the element is not one.)
    if (/^\s*(\/\/|\*|\/\*)/.test(src.slice(lineStart, at))) continue
    let depth = 0
    let end = at
    for (; end < src.length; end++) {
      const c = src[end]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0 && src[end - 1] !== '=') break
    }
    const tag = src.slice(at, end + 1)
    // Its box: the element that opens right before it carries `picture-item`.
    const boxed = /picture-item[^<]*>\s*$/.test(src.slice(Math.max(0, at - 200), at))
    if (!tag.includes('onError') && !boxed) lines.push(src.slice(0, at).split('\n').length)
  }
  return lines
}

describe('a picture that does not load never draws broken', () => {
  it('every <img> where a message\'s pictures are drawn has an onError, a box that says so, or a stated reason', () => {
    const found: Record<string, number[]> = {}
    for (const file of FOLDERS.flatMap(tsxFiles)) {
      const bare = bareImgs(read(file))
      if (bare.length) found[file] = bare
    }
    const wrong = [...new Set([...Object.keys(found), ...Object.keys(EXEMPT)])]
      .filter((f) => (found[f]?.length ?? 0) !== (EXEMPT[f]?.count ?? 0))
      .map((f) => `${f}: ${found[f]?.length ?? 0} <img> with no end (lines ${(found[f] ?? []).join(', ') || 'none'}), ${EXEMPT[f]?.count ?? 0} expected`)
    expect(wrong, 'Give the new <img> an onError, put it in a `picture-item` box, or add it to EXEMPT with the reason it cannot fail').toEqual([])
  })

  it('rendered text draws a served picture only inside its block', () => {
    const md = read('web/src/utils/markdown.ts')
    // One builder of the tag, used by the block alone: no other path writes a bare picture into the text.
    expect(md.match(/class="inline-image"/g)).toHaveLength(1)
    const uses = [...md.matchAll(/renderImageTag\(/g)].map((m) => md.slice(md.lastIndexOf('\n', m.index!) + 1, md.indexOf('\n', m.index!)))
    expect(uses).toHaveLength(2)
    expect(uses[0]).toContain('export function renderImageTag(')
    expect(uses[1]).toContain('<span class="inline-image-block">${renderImageTag(imgPath)}')
  })

  it('the page marks the box of every failed picture, and the box hides the picture and says so', () => {
    const watch = read('web/src/utils/missed-pictures.ts')
    expect(watch).toMatch(/addEventListener\('error',[^\n]*notePictureFailed\(e\.target\)[^\n]*, true\)/)
    expect(watch).toMatch(/addEventListener\('load',[^\n]*notePictureLoaded\(e\.target\)[^\n]*, true\)/)
    const css = read('web/src/styles/globals.css').replace(/\s+/g, ' ')
    expect(css).toContain('.inline-image-block[data-picture-failed] > img, .picture-item[data-picture-failed] > img { display: none; }')
    expect(css).toContain(".inline-image-block[data-picture-failed]::before, .picture-item[data-picture-failed]::before { content: 'Picture not available';")
  })
})
