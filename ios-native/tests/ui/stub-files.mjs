// Files for the UI stub: a chat message that names a few made-up files, and the routes that serve
// them (field names from src/web/routes/files-v1.ts). AnyFileUITests taps each one.
//
// `for-older-app.pdf` is answered the way the server answers an app build with no PDF viewer: as a
// page (src/web/routes/pdf-page.ts), so the test sees what such a build shows.
const DIR = '/Users/someone/club'

/** One page with big words on it, over 2 MB: the size a companion used to refuse. */
function pdf() {
  const text = 'BT /F1 40 Tf 60 600 Td (Garden club plan) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${3 * 1024 * 1024} >>\nstream\n${' '.repeat(3 * 1024 * 1024)}\nendstream`,
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** A zip with its parts stored as they are, so what these files say can be read here. */
function zip(parts) {
  const u16 = (n) => [n & 255, (n >>> 8) & 255]
  const u32 = (n) => [...u16(n & 0xffff), ...u16(n >>> 16)]
  const crc = (bytes) => {
    let c = ~0
    for (const byte of bytes) {
      c ^= byte
      for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    }
    return ~c >>> 0
  }
  const files = []
  const central = []
  let at = 0
  for (const [path, text] of Object.entries(parts)) {
    const name = Buffer.from(path)
    const body = Buffer.from(text)
    // Version, flags, method (stored), time, date (2026-01-01), checksum, sizes, name length, no extra field.
    const about = [...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0x5c21), ...u32(crc(body)),
      ...u32(body.length), ...u32(body.length), ...u16(name.length), ...u16(0)]
    files.push(Buffer.from([...u32(0x04034b50), ...about]), name, body)
    central.push(Buffer.from([...u32(0x02014b50), ...u16(20), ...about, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(at)]), name)
    at += 30 + name.length + body.length
  }
  const list = Buffer.concat(central)
  const count = u16(central.length / 2)
  const end = Buffer.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...count, ...count, ...u32(list.length), ...u32(at), ...u16(0)])
  return Buffer.concat([...files, list, end])
}

const DOCX = zip({
  '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml': '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:sz w:val="56"/></w:rPr><w:t>Garden club minutes</w:t></w:r></w:p></w:body></w:document>',
})
/** 40 rows, so the sheet fills the screen. */
const SEEDS = ['Tomato seeds', 'Bean seeds', 'Carrot seeds', 'Pea seeds', 'Squash seeds']
const ROWS = Array.from({ length: 40 }, (_, i) =>
  `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>${SEEDS[i % 5]}</t></is></c><c r="B${i + 1}"><v>${i + 12}</v></c></row>`)
const XLSX = zip({
  '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Seeds" sheetId="1" r:id="r1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${ROWS.join('')}</sheetData></worksheet>`,
})
const HTML = '<!doctype html><meta name="viewport" content="width=device-width"><h1>Garden club page</h1>'

/** Two seconds of silence. */
function wav() {
  const samples = Buffer.alloc(2 * 8000 * 2)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length, 4); head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(8000, 24); head.writeUInt32LE(16000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34)
  head.write('data', 36); head.writeUInt32LE(samples.length, 40)
  return Buffer.concat([head, samples])
}

/** Notes whose one line is a file: what the note is called, and what it says. */
const NOTES = {
  'Oven bell': '[the bell](_attachment/bell.wav)',
  'Club plan': '![[_attachment/plan.pdf]]',
  'Watering list': '[[todo.txt]]',
}
const NOTE_FILES = { 'bell.wav': { type: 'audio/wav', bytes: wav() } }

const FILES = {
  'plan.pdf': { type: 'application/pdf', bytes: pdf() },
  'for-older-app.pdf': { type: 'application/pdf', bytes: pdf() },
  'minutes.docx': { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: DOCX },
  'seeds.xlsx': { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: XLSX },
  'photos.zip': { type: 'application/octet-stream', bytes: DOCX },
  'sensor.bin': { type: 'application/octet-stream', bytes: Buffer.from([0, 1, 2, 3, 0, 255, 254, 0]) },
  'readings.rec9': { type: 'application/octet-stream', bytes: Buffer.from([0, 9, 8, 7, 0, 255, 254, 0]) },
  'todo.txt': { type: 'text/plain; charset=utf-8', bytes: Buffer.from('water the beds\n') },
  'page.html': { type: 'text/html; charset=utf-8', bytes: Buffer.from(HTML) },
}

/** The assistant message that names them all, one to a line. */
export const filesMessage = () => `The files:\n\n${Object.keys(FILES).map((name) => `- ${DIR}/${name}`).join('\n')}`

const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1)

/** @param withNotes the notes that name files are listed too (after `/__stub/files`). @returns true when it answered. */
export function answerFiles(p, req, res, url, withNotes = false) {
  if (req.method !== 'GET') return false
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); return true }
  if (p === '/api/v1/files/locate') {
    const ref = url.searchParams.get('ref') ?? ''
    const older = nameOf(ref) === 'for-older-app.pdf'
    return json({ path: older ? `${ref}.view.html` : ref, found: true })
  }
  if (withNotes && p === '/api/v1/notes') {
    return json({ tree: Object.keys(NOTES).map((name) => ({ name: `${name}.md`, path: `${name}.md`, type: 'file', kind: 'note' })) })
  }
  const note = withNotes && p.startsWith('/api/v1/notes/content/') ? nameOf(decodeURIComponent(p)).replace(/\.md$/, '') : ''
  if (NOTES[note]) return json({ content: `${NOTES[note]}\n`, contentHash: `hash-${note}`, updatedAt: '2026-01-01T00:00:00.000Z' })
  if (withNotes && p === '/api/v1/notes/attachment') {
    const name = nameOf(url.searchParams.get('path') ?? '')
    const file = NOTE_FILES[name] ?? FILES[name]
    if (!file || !url.searchParams.get('note')) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"code":"not_found","message":"Attachment not found"}}'); return true }
    res.writeHead(200, { 'content-type': file.type, 'content-length': file.bytes.length })
    res.end(file.bytes)
    return true
  }
  const byPath = p.startsWith('/api/v1/file-raw/')
  if (!byPath && p !== '/api/v1/file-content') return false
  const asked = byPath ? decodeURIComponent(p) : url.searchParams.get('path') ?? ''
  const file = FILES[nameOf(asked).replace(/\.pdf\.view\.html$/, '.pdf')]
  if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('File not found'); return true }
  if (byPath || url.searchParams.get('raw') === '1') {
    // As the real route: an unknown type keeps its bytes only as a download.
    const asText = file.type === 'application/octet-stream' && url.searchParams.get('download') !== '1'
    const bytes = asText ? Buffer.from(file.bytes.toString('utf8')) : file.bytes
    res.writeHead(200, { 'content-type': asText ? 'text/plain; charset=utf-8' : file.type, 'content-length': bytes.length })
    res.end(bytes)
    return true
  }
  const binary = !/^text\//.test(file.type)
  return json({
    content: binary ? null : file.bytes.toString('utf8'), size: file.bytes.length, truncated: false, binary,
    extension: nameOf(asked).split('.').pop(),
  })
}
