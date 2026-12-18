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

/**
 * <img> elements that need no end of their own: each by its `src` as written in the source, and
 * why it cannot draw broken. One with another `src` (a served address in place of held bytes) is
 * a new element, and fails.
 */
const EXEMPT: Record<string, { srcs: string[]; why: string }> = {
  'web/src/components/chat/ChatMessage.tsx': { srcs: ['{b64Src}', '{b64Src}', '{b64Src}'], why: 'pictures held in the page as data: addresses' },
  'web/src/components/chat/ComposerAttachmentStrip.tsx': { srcs: ['{a.image.data ? `data:${a.image.mediaType};base64,${a.image.data}` : a.image.url}'], why: 'a picture being attached: its bytes, or the upload this page just made' },
  'web/src/components/chat/camera/CameraDock.tsx': { srcs: ['{heldCover}'], why: 'the cover of a video the page holds' },
  'web/src/components/org/OrgAvatar.tsx': { srcs: ['{pick.src}'], why: 'an avatar drawn from a data: address' },
  'web/src/components/org/OrgAvatarDialog.tsx': { srcs: ['{shown}', '{svgDataUri(presetSvg(id)!)}', '{svgDataUri(svg)}'], why: 'avatars drawn from data: addresses' },
  'web/src/components/sessions/DraftSessionPanel.tsx': { srcs: ['"/walnut-icon.png"'], why: 'the app\'s own icon' },
  'web/src/components/sessions/SessionBrowserCard.tsx': { srcs: ['{picture.image}'], why: 'the tab picture the server sent as a data: address' },
  'web/src/components/sessions/SessionBrowserReplay.tsx': { srcs: ['{src}', '{picture}'], why: 'the replay pictures the server sent as data: addresses' },
  'web/src/components/sessions/SessionChatHistory.tsx': { srcs: ['{src}'], why: 'a picture just sent, still held as its bytes' },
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

/** Where the JSX expression or string that opens at `from` ends (the index of its closing `}` or quote). */
function valueEnd(src: string, from: number): number {
  if (src[from] === '"') return src.indexOf('"', from + 1)
  let depth = 0
  for (let i = from; i < src.length; i++) {
    const c = src[i]
    // (A string or template inside the expression may hold a brace or a `>`.)
    if (c === '\'' || c === '"' || c === '`') { i = src.indexOf(c, i + 1); if (i < 0) return src.length; continue }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i
  }
  return src.length
}

/** The <img> elements of a source file that have neither an onError nor a box that says so: each one's line and `src` as written. */
function bareImgs(src: string): Array<{ line: number; src: string }> {
  const out: Array<{ line: number; src: string }> = []
  for (const m of src.matchAll(/<img\b/g)) {
    const at = m.index!
    const lineStart = src.lastIndexOf('\n', at) + 1
    // (A comment that names the element is not one.)
    if (/^\s*(\/\/|\*|\/\*)/.test(src.slice(lineStart, at))) continue
    // The tag ends at the first `>` outside its attribute values.
    let end = at + 4
    for (; end < src.length && src[end] !== '>'; end++) {
      if (src[end] === '{' || src[end] === '"') end = valueEnd(src, end)
    }
    const tag = src.slice(at, end + 1)
    const srcAt = tag.search(/\bsrc=/)
    const written = srcAt < 0 ? '' : tag.slice(srcAt + 4, valueEnd(tag, srcAt + 4) + 1)
    // Its box: the element that opens right before it has the class `picture-item`.
    const boxed = /className="(?:[^"]*\s)?picture-item(?:\s[^"]*)?"[^<]*>\s*$/.test(src.slice(Math.max(0, at - 300), at))
    if (!/\bonError=/.test(tag) && !boxed) out.push({ line: src.slice(0, at).split('\n').length, src: written })
  }
  return out
}

describe('a picture that does not load never draws broken', () => {
  it('every <img> where a message\'s pictures are drawn has an onError, a box that says so, or a stated reason', () => {
    const found: Record<string, Array<{ line: number; src: string }>> = {}
    for (const file of FOLDERS.flatMap(tsxFiles)) {
      const bare = bareImgs(read(file))
      if (bare.length) found[file] = bare
    }
    const wrong = [...new Set([...Object.keys(found), ...Object.keys(EXEMPT)])]
      .filter((f) => JSON.stringify((found[f] ?? []).map((i) => i.src)) !== JSON.stringify(EXEMPT[f]?.srcs ?? []))
      .map((f) => `${f}: <img> with no end: ${(found[f] ?? []).map((i) => `line ${i.line} src=${i.src}`).join('; ') || 'none'}; listed: ${(EXEMPT[f]?.srcs ?? []).join('; ') || 'none'}`)
    expect(wrong, 'Give the new <img> an onError, put it in a `picture-item` box, or list its src in EXEMPT with the reason it cannot fail').toEqual([])
  })

  it('the reader of the source tells a boxed picture, an onError and a bare one apart', () => {
    const bare = (jsx: string) => bareImgs(jsx).map((i) => i.src)
    expect(bare('<span className="picture-item picture-item-bare"><img src={a.url} /></span>')).toEqual([])
    expect(bare('<span className="x picture-item">\n  <img src={a.url} alt={a > b ? "x" : "y"} />\n</span>')).toEqual([])
    expect(bare('<img src={a.url} onError={hide} />')).toEqual([])
    expect(bare('<span className="not-picture-item"><img src={a.url} /></span>')).toEqual(['{a.url}'])
    expect(bare('<div><img alt={x > 1 ? "a" : "b"} src="/icon.png" />\n<b onError={x} /></div>')).toEqual(['"/icon.png"'])
    expect(bare('// an <img src={x}> in a comment\n')).toEqual([])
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
    // The picture is hidden in both kinds of box, and each says so (whatever else the rules hold).
    expect(css).toMatch(/\.inline-image-block\[data-picture-failed\] > img\.inline-image, \.picture-item\[data-picture-failed\] > img \{[^}]*display: none;/)
    expect(css).toMatch(/\.inline-image-block\[data-picture-failed\]::before, \.picture-item\[data-picture-failed\]::before \{[^}]*content: 'Picture not available';/)
  })
})
