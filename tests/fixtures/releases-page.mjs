/**
 * A releases page shaped like GitHub's, for a test that changes it: RELEASES_PAGE names a file with the newest
 * version, then one line for each asset that is up (`v1.2.3/Walnut-arm64.dmg`). Prints its address, then runs
 * the command it was given with that address as WALNUT_UPDATE_FEED_URL, and ends with it.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'

const server = http.createServer((req, res) => {
  const [newest, ...files] = fs.readFileSync(process.env.RELEASES_PAGE, 'utf8').split('\n')
  if (req.url === '/releases/latest') return res.writeHead(302, { Location: `/releases/tag/v${newest}` }).end()
  const up = files.includes(req.url.replace('/releases/download/', ''))
  // A moment, as the network has: a check is still running when the test presses.
  setTimeout(() => res.writeHead(up ? 200 : 404).end(up && req.method !== 'HEAD' ? 'dmg' : ''), 100)
})
server.listen(0, '127.0.0.1', () => {
  const env = { ...process.env, WALNUT_UPDATE_FEED_URL: `http://127.0.0.1:${server.address().port}/releases` }
  spawn(process.argv[2], process.argv.slice(3), { env, stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 1))
})
