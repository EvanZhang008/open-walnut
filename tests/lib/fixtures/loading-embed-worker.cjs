/**
 * Embed-worker stand-in for a model that takes time to load (same message protocol as the real
 * worker). Knobs ride in the model id ("fake/loading:{json}"):
 *  - markerFile: records "spawn" when a worker process starts and "exit" when it ends;
 *  - loadFile: the first job waits until this file exists (a load the test ends when it chooses;
 *    absent, the load never ends);
 *  - crashOnLoad: the process exits with an error on its first job (a load that crashes);
 *  - modelLoadFails: every job is answered with the real worker's model-load error (stage 'load'),
 *    and the process stays up, as the real one does without a model.
 * A text containing "bad" is answered with an embed error of its own (no stage). Every job after
 * the load answers at once.
 */
const workerData = JSON.parse(process.env.HYBRID_SEARCH_EMBED_WORKER_CONFIG || '{}');
const send = (msg) => { if (process.connected) process.send(msg, undefined, undefined, () => {}); };
const fs = require('node:fs');
const DIMS = 4;
const modelId = (workerData && workerData.modelId) || '';
const opts = modelId.startsWith('fake/loading:') ? JSON.parse(modelId.slice('fake/loading:'.length)) : {};

const mark = (line) => { if (opts.markerFile) fs.appendFileSync(opts.markerFile, line + '\n'); };
mark('spawn');
process.on('exit', () => mark('exit'));

let loaded = false;
const queue = [];
function answer({ id, texts }) {
  const buf = new Int8Array(texts.length * DIMS);
  for (let i = 0; i < texts.length; i++) buf[i * DIMS] = 127;
  send({ id, buf: buf.buffer, dims: DIMS, recall: [] });
}
function load() {
  if (opts.loadFile && fs.existsSync(opts.loadFile)) {
    loaded = true;
    for (const job of queue.splice(0)) answer(job);
    return;
  }
  setTimeout(load, 10);
}

process.on('message', (msg) => {
  if (msg && msg.stop) process.exit(0);
  if (msg && msg.rescore) { send({ id: msg.id, error: 'no vectors here' }); return; }
  if (opts.crashOnLoad) process.exit(3);
  if (opts.modelLoadFails) { send({ id: msg.id, error: 'could not load the model', stage: 'load' }); return; }
  if (loaded && msg.texts.some((t) => t.includes('bad'))) { send({ id: msg.id, error: 'this text did not embed' }); return; }
  if (loaded) { answer(msg); return; }
  queue.push(msg);
  if (queue.length === 1) load();
});
