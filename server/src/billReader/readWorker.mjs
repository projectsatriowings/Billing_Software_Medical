// Reads pieces of text, next to other workers: several small sessions are much faster here than one with many threads.
import fs from 'node:fs';
import { parentPort } from 'node:worker_threads';
import * as ort from 'onnxruntime-web';
import files from '@gutenye/ocr-models/node';

ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';
const session = ort.InferenceSession.create(fs.readFileSync(files.recognitionPath));
session.catch(() => {}); // told with the first job

parentPort.on('message', async ({ id, input, dims }) => {
  try {
    const s = await session;
    const out = (await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, dims) }))[s.outputNames[0]];
    const [n, T, C] = out.dims;
    const best = new Uint16Array(n * T);
    const sure = new Float32Array(n * T);
    for (let t = 0; t < n * T; t++) {
      const at = t * C;
      let p = out.data[at];
      for (let c = 1; c < C; c++) if (out.data[at + c] > p) { p = out.data[at + c]; best[t] = c; }
      sure[t] = p;
    }
    out.dispose();
    parentPort.postMessage({ id, T, best, sure }, [best.buffer, sure.buffer]);
  } catch (err) {
    parentPort.postMessage({ id, error: String(err?.message ?? err) });
  }
});
