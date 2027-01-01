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

const DOCX = Buffer.from('UEsDBBQAAAAIAAAAIVzMVIwQ4AAAAJwBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbH2Qy07DMBBFf8XyFsUTukAIJekCyhJYlA+w7Eli4Zc8bil/z6QtXaDC0r6PM7rd+hC82GMhl2Ivb1UrBUaTrItTL9+3z829XA/d9isjCbZG6uVca34AIDNj0KRSxsjKmErQlZ9lgqzNh54QVm17BybFirE2demQQ/eEo975KjYH/j5hC3qS4vFkXFi91Dl7Z3RlHfbR/qI0Z4Li5NFDs8t0wwYJVwmL8jfgnHvlHYqzKN50qS86sAs+U7Fgk9kFTqr/a67cmcbRGbzkl7ZckkEiHjh4dVGCdvHnfjjOPXwDUEsDBBQAAAAIAAAAIVypDM87oQAAABYBAAALAAAAX3JlbHMvLnJlbHONzzsOwjAMBuCrRN6pWwaEUNMuCIkVlQNEiZtGNA8l4XV7MjBQxMBo+/dnue0fdmY3isl4x6GpamDkpFfGaQ7n4bDaQt+1J5pFLok0mZBYWXGJw5Rz2CEmOZEVqfKBXJmMPlqRSxk1BiEvQhOu63qD8dOApcmOikNsgA3PQP/IfhyNpL2XV0su/zjwlSiyiJoyh7uPCtW7XRUWsGtx8WD3AlBLAwQUAAAACAAAACFc362B1aoAAADsAAAAEQAAAHdvcmQvZG9jdW1lbnQueG1sRY5BDsIgEEWvQthbqomNIaXd6daFHoDCWJuUgQAt6ultaaKb9zN5Pz9Tty8zkhl8GCwKui9KSgCV1QP2gt5v592Jtk2duLZqMoCRLH0MPAn6jNFxxoJ6gpGhsA5wcQ/rjYzL6XuWrNfOWwUhLHNmZIeyrJiRA9J1srP6vaZb4TOuOcKHJD7LUdBjRVlTs5+JzUV6DUjUOHXEDDhFCKuPWyvTZW7r7P958wVQSwECFAMUAAAACAAAACFczFSMEOAAAACcAQAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIAAAAIVypDM87oQAAABYBAAALAAAAAAAAAAAAAACAAREBAABfcmVscy8ucmVsc1BLAQIUAxQAAAAIAAAAIVzfrYHVqgAAAOwAAAARAAAAAAAAAAAAAACAAdsBAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAwADALkAAAC0AgAAAAA=', 'base64')
const XLSX = Buffer.from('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', 'base64')
const HTML = '<!doctype html><meta name="viewport" content="width=device-width"><h1>Garden club page</h1>'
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

/** @returns true when it answered. */
export function answerFiles(p, req, res, url) {
  if (req.method !== 'GET') return false
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); return true }
  if (p === '/api/v1/files/locate') {
    const ref = url.searchParams.get('ref') ?? ''
    const older = nameOf(ref) === 'for-older-app.pdf'
    return json({ path: older ? `${ref}.view.html` : ref, found: true })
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
