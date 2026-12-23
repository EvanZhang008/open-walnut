// Ends the test browser on a debug port by asking it (Browser.close). usage: node end.mjs <port>
import { connect } from './cdp.mjs'
const b = await connect(Number(process.argv[2]))
await b.close()
console.log('closed')
process.exit(0)
