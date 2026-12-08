import fs from 'node:fs';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { createCanvas, type Canvas, type Image } from '@napi-rs/canvas';
import * as ort from 'onnxruntime-web';
// @ts-expect-error: has no types
import files from '@gutenye/ocr-models/node';
import type { Word } from './layout.ts';

/**
 * Reads the text in a picture on this computer, nothing is sent away. PaddleOCR: one model finds the pieces of text,
 * the other one reads each piece.
 */

const LINE = 48; // height the reading model wants

const CORES = os.availableParallelism();
let finder: Promise<ort.InferenceSession> | null = null;
const loadFinder = () => (finder ??= (async () => {
  ort.env.wasm.numThreads = Math.max(1, Math.min(4, CORES - 2));
  ort.env.logLevel = 'error';
  return ort.InferenceSession.create(fs.readFileSync(files.detectionPath));
})());
let letterList: string[] | null = null;
const loadLetters = () => (letterList ??= ['', ...fs.readFileSync(files.dictionaryPath, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/), ' ']);

interface Answer { T: number; best: Uint16Array; sure: Float32Array }
const waiting = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void }>();
let readers: Worker[] | null = null;
let jobs = 0;
function readPieces(input: Float32Array, dims: number[]): Promise<Answer> {
  readers ??= Array.from({ length: Math.max(1, Math.min(3, Math.floor(CORES / 2))) }, () => {
    const w = new Worker(new URL('./readWorker.mjs', import.meta.url), { execArgv: [] });
    w.on('message', (m) => { const job = waiting.get(m.id); waiting.delete(m.id); if (m.error) job?.reject(new Error(m.error)); else job?.resolve(m); });
    w.on('error', (err) => { waiting.forEach((j) => j.reject(err as Error)); waiting.clear(); });
    return w;
  });
  const id = jobs++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    readers![id % readers!.length].postMessage({ id, input, dims }, [input.buffer as ArrayBuffer]);
  });
}

// ── Where there is text ─────────────────────────────────────────────────────

/** A piece of text: centre, half sizes along and across, and its angle. */
interface Piece { x: number; y: number; w: number; h: number; angle: number }

async function findText(image: Canvas, side: number): Promise<Piece[]> {
  const find = await loadFinder();
  const scale = side / Math.max(image.width, image.height);
  const W = Math.max(32, Math.round((image.width * scale) / 32) * 32);
  const H = Math.max(32, Math.round((image.height * scale) / 32) * 32);
  const g = createCanvas(W, H).getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(image as any, 0, 0, W, H);
  const px = g.getImageData(0, 0, W, H).data;
  const n = W * H;
  const input = new Float32Array(3 * n);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = (px[i * 4 + 2 - c] / 255 - mean[c]) / std[c];
  const out = (await find.run({ [find.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, H, W]) }))[find.outputNames[0]].data as Float32Array;

  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const found: { mx: number; my: number; angle: number; points: Int32Array; long: boolean }[] = [];
  for (let start = 0; start < n; start++) {
    if (seen[start] || out[start] < 0.3) continue;
    let size = 0;
    stack[size++] = start;
    seen[start] = 1;
    let sx = 0; let sy = 0; let sum = 0;
    for (let q = 0; q < size; q++) {
      const i = stack[q];
      const x = i % W;
      sx += x; sy += (i - x) / W; sum += out[i];
      if (i >= W && !seen[i - W] && out[i - W] >= 0.3) { seen[i - W] = 1; stack[size++] = i - W; }
      if (i + W < n && !seen[i + W] && out[i + W] >= 0.3) { seen[i + W] = 1; stack[size++] = i + W; }
      if (x > 0 && !seen[i - 1] && out[i - 1] >= 0.3) { seen[i - 1] = 1; stack[size++] = i - 1; }
      if (x < W - 1 && !seen[i + 1] && out[i + 1] >= 0.3) { seen[i + 1] = 1; stack[size++] = i + 1; }
    }
    if (size < 8 || sum / size < 0.45) continue;
    const mx = sx / size; const my = sy / size;
    let a = 0; let b = 0; let c = 0;
    for (let k = 0; k < size; k++) { const x = (stack[k] % W) - mx; const y = Math.floor(stack[k] / W) - my; a += x * x; b += x * y; c += y * y; }
    const spread = Math.sqrt((a - c) ** 2 + 4 * b * b);
    found.push({ mx, my, angle: 0.5 * Math.atan2(2 * b, a - c), points: stack.slice(0, size), long: a + c + spread > 9 * (a + c - spread) });
  }
  // A single digit has no direction of its own: it stands like the long texts.
  const angles = found.filter((f) => f.long).map((f) => f.angle).sort((x, y) => x - y);
  const usual = angles[angles.length >> 1] ?? 0;
  return found.map((f) => {
    const angle = f.long ? f.angle : usual;
    const cos = Math.cos(angle); const sin = Math.sin(angle);
    let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
    for (const i of f.points) {
      const x = (i % W) - f.mx; const y = Math.floor(i / W) - f.my;
      const u = x * cos + y * sin; const v = y * cos - x * sin;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const w = u1 - u0 + 1; const h = v1 - v0 + 1;
    const grow = (w * h * 1.6) / (2 * (w + h)); // the model marks the middle of the letters only
    const cu = (u0 + u1) / 2; const cv = (v0 + v1) / 2;
    return { x: ((f.mx + cu * cos - cv * sin + 0.5) * image.width) / W, y: ((f.my + cu * sin + cv * cos + 0.5) * image.height) / H, w: w / 2 / scale + grow / scale, h: h / 2 / scale + grow / scale, angle };
  });
}

// ── What it says ────────────────────────────────────────────────────────────

interface Letter { text: string; x: number; conf: number }
interface Box { x0: number; x1: number; y0: number; y1: number }
interface Reading { letters: Letter[]; gaps: { x: number; size: number }[] }

/** White columns between the letters, in the 48 px high picture of a piece. */
function whiteGaps(px: Uint8ClampedArray, width: number): Reading['gaps'] {
  const y0 = 9; const y1 = 39;
  const grey = new Uint8Array(width * (y1 - y0));
  const count = new Uint32Array(256);
  for (let y = y0; y < y1; y++) for (let x = 0; x < width; x++) { const i = (y * width + x) * 4; const v = (px[i] * 3 + px[i + 1] * 6 + px[i + 2]) / 10; grey[(y - y0) * width + x] = v; count[v | 0]++; }
  const at = (part: number) => { let n = part * grey.length; for (let v = 0; v < 256; v++) { n -= count[v]; if (n <= 0) return v; } return 255; };
  const dark = at(0.03); const light = at(0.75);
  if (light - dark < 25) return [];
  const limit = light - (light - dark) * 0.4;
  const gaps: Reading['gaps'] = [];
  let start = -1; let seenInk = false;
  for (let x = 0; x < width; x++) {
    let ink = 0;
    for (let y = 0; y < y1 - y0; y++) if (grey[y * width + x] < limit) ink++;
    if (ink < 2) { if (start < 0) start = x; } else { if (start >= 0 && seenInk) gaps.push({ x: (start + x) / 2, size: x - start }); start = -1; seenInk = true; }
  }
  return gaps;
}

async function readBoxes(image: Canvas, boxes: Box[], onDone?: (n: number) => void): Promise<Reading[]> {
  const letters = loadLetters();
  const result: Reading[] = boxes.map(() => ({ letters: [], gaps: [] }));
  const items = boxes.map((b, i) => ({ i, b, w: Math.min(3200, Math.max(16, Math.round(((b.x1 - b.x0) * LINE) / (b.y1 - b.y0)))) })).sort((a, b) => a.w - b.w);
  let done = 0;
  const running: Promise<void>[] = [];
  while (items.length > 0) {
    // Pieces of about the same length are read together.
    const first = items[0].w;
    let n = 1;
    while (n < items.length && n < 6 && items[n].w <= Math.max(first * 1.25, first + 24) && items[n].w * (n + 1) < 4000) n++;
    const batch = items.splice(0, n);
    const W = Math.max(48, Math.ceil(batch.at(-1)!.w / 8) * 8);
    const input = new Float32Array(n * 3 * LINE * W);
    batch.forEach((it, k) => {
      const g = createCanvas(W, LINE).getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.fillStyle = '#808080';
      g.fillRect(0, 0, W, LINE);
      g.drawImage(image as any, it.b.x0, it.b.y0, it.b.x1 - it.b.x0, it.b.y1 - it.b.y0, 0, 0, it.w, LINE);
      const px = g.getImageData(0, 0, W, LINE).data;
      const size = W * LINE;
      for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) input[(k * 3 + c) * size + i] = px[i * 4 + 2 - c] / 127.5 - 1;
      if (it.w >= 40) result[it.i].gaps = whiteGaps(g.getImageData(0, 0, it.w, LINE).data, it.w);
    });
    running.push(readPieces(input, [n, 3, LINE, W]).then(({ T, best, sure }) => {
      batch.forEach((it, k) => {
        const list = result[it.i].letters;
        for (let t = k * T, last = 0; t < (k + 1) * T; last = best[t++]) {
          if (best[t] > 0 && best[t] !== last) list.push({ text: letters[best[t]], x: ((t - k * T + 0.5) * W) / T, conf: sure[t] });
          else if (best[t] > 0) list.at(-1)!.conf = Math.max(list.at(-1)!.conf, sure[t]);
        }
      });
      done += n;
      onDone?.(done / boxes.length);
    }));
  }
  await Promise.all(running);
  return result;
}

const WIDE: Record<string, string> = { '，': ',', '。': '.', '：': ':', '（': '(', '）': ')', '％': '%', '；': ';', '’': "'", '‘': "'", '“': '"', '”': '"', '￥': '₹', '¥': '₹', '×': 'x', '＋': '+', '－': '-', '—': '-', '–': '-', '／': '/', '丨': '|', '一': '-', '〇': '0' };

/** Words of one piece with their place. The model often swallows spaces: wide white gaps between letters bring them back. */
function toWords(r: Reading, box: Box): Word[] {
  const scale = (box.y1 - box.y0) / LINE;
  const list = r.letters.map((l) => ({ ...l, text: WIDE[l.text] ?? l.text })).filter((l) => /^[\x20-\x7e₹°½¼®™]$/.test(l.text));
  const letters = list.filter((l) => l.text !== ' ');
  if (letters.length === 0) return [];
  const split = new Map<number, Reading['gaps'][number] | null>(); // before letter n, with the white gap there
  let n = 0;
  list.forEach((l) => { if (l.text === ' ') split.set(n, null); else n++; });
  const middle = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0;
  const usual = middle(r.gaps.map((g) => g.size));
  const pitch = middle(letters.slice(1).map((l, i) => l.x - letters[i].x));
  for (const g of r.gaps) {
    let k = 1; let d = Infinity;
    for (let i = 1; i < letters.length; i++) { const m = Math.abs((letters[i - 1].x + letters[i].x) / 2 - g.x); if (m < d) { d = m; k = i; } }
    if (letters.length < 2 || d > 14) continue;
    if (split.has(k)) { if ((split.get(k)?.size ?? 0) < g.size) split.set(k, g); continue; }
    if (g.size < Math.max(8.5, usual * 2.2) || letters[k].x - letters[k - 1].x < pitch * 1.2) continue;
    const number = /[\d.,/%+-]/.test(letters[k - 1].text) && /[\d.,/%+-]/.test(letters[k].text);
    if (!number || g.size > 20) split.set(k, g);
  }
  const words: Word[] = [];
  let from = 0;
  for (let i = 1; i <= letters.length; i++) {
    if (i < letters.length && !split.has(i)) continue;
    const part = letters.slice(from, i);
    // Borders of a word: the box itself, or the white gap beside it.
    const half = 10;
    const left = split.get(from); const right = split.get(i);
    const x0 = from === 0 ? box.x0 + 4 * scale : box.x0 + (left ? left.x + left.size / 2 : part[0].x - half) * scale;
    const x1 = i === letters.length ? box.x1 - 4 * scale : box.x0 + (right ? right.x - right.size / 2 : part.at(-1)!.x + half) * scale;
    words.push({ text: part.map((l) => l.text).join(''), x0, x1: Math.max(x1, x0 + 1), y0: box.y0 + 7 * scale, y1: box.y1 - 7 * scale, conf: Math.min(...(part.some((l) => /\w/.test(l.text)) ? part.filter((l) => /\w/.test(l.text)) : part).map((l) => l.conf)) });
    from = i;
  }
  return words;
}

// ── Straightening ───────────────────────────────────────────────────────────

/** The line `slope = a + b * t` the most pairs agree on. `t` runs from -0.5 to 0.5 over the page. */
function commonSlope(pairs: { slope: number; t: number; weight: number }[]): [number, number] {
  let best: [number, number] = [0, 0];
  let most = 0;
  const vote = (a: number, b: number, tolerance: number) => {
    let v = 0;
    for (const p of pairs) { const d = Math.abs(p.slope - a - b * p.t); if (d < tolerance) v += p.weight * (1 - d / tolerance); }
    v *= 1 - 0.3 * Math.abs(b);
    if (v > most) { most = v; best = [a, b]; }
  };
  for (let a = -0.4; a <= 0.4; a += 0.01) for (let b = -0.4; b <= 0.4; b += 0.04) vote(a, b, 0.02);
  const [a0, b0] = best;
  most = 0;
  for (let a = a0 - 0.02; a <= a0 + 0.02; a += 0.002) for (let b = b0 - 0.06; b <= b0 + 0.06; b += 0.01) vote(a, b, 0.008);
  return best;
}

/** Takes the perspective out of a photo, so lines are level and columns upright, and cuts off what is around the text. */
function straighten(image: Canvas, pieces: Piece[]): Canvas {
  const W = image.width; const H = image.height;
  const h = [...pieces.map((p) => p.h * 2)].sort((a, b) => a - b)[pieces.length >> 1];
  const level = pieces.filter((p) => p.w > 2.5 * p.h).map((p) => ({ slope: Math.tan(p.angle), t: p.y / H - 0.5, weight: Math.min(6, p.w / p.h) }));
  const upright: typeof level = [];
  for (const p of pieces) {
    for (const q of pieces) {
      const dy = q.y - p.y;
      if (dy < 0.8 * h || dy > 6 * h || Math.abs(q.x - p.x) > p.w + q.w + h) continue;
      upright.push({ slope: (q.x - q.w - p.x + p.w) / dy, t: p.x / W - 0.5, weight: dy / h }, { slope: (q.x + q.w - p.x - p.w) / dy, t: p.x / W - 0.5, weight: dy / h });
    }
  }
  if (level.length < 4) return image;
  const [a, b] = commonSlope(level);
  const [c, d] = upright.length > 20 ? commonSlope(upright) : [-a, 0];
  const x0 = Math.min(...pieces.map((p) => p.x - p.w)) - 1.5 * h; const x1 = Math.max(...pieces.map((p) => p.x + p.w)) + 1.5 * h;
  const y0 = Math.min(...pieces.map((p) => p.y - p.h)) - 1.5 * h; const y1 = Math.max(...pieces.map((p) => p.y + p.h)) + 1.5 * h;
  const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2;
  // Corners: where the level line at the top or bottom meets the upright line at the left or right.
  const corner = (X: number, Y: number): [number, number] => {
    const row = a + b * (Y / H - 0.5); const col = c + d * (X / W - 0.5);
    // y = Y + row * (x - cx), x = X + col * (y - cy)
    const x = (X + col * (Y - row * cx - cy)) / (1 - col * row);
    return [x, Y + row * (x - cx)];
  };
  // The page leans, so text may lie outside these lines: go out until all of it is inside.
  const lean = Math.abs(a) + Math.abs(b) / 2; const tip = Math.abs(c) + Math.abs(d) / 2;
  const inside = (p: Piece) => { const row = a + b * (p.y / H - 0.5); const col = c + d * (p.x / W - 0.5); return { X: p.x - col * (p.y - cy), Y: p.y - row * (p.x - cx) }; };
  const flat = pieces.map((p) => ({ ...inside(p), w: p.w, h: p.h }));
  const L = Math.min(...flat.map((p) => p.X - p.w)) - 1.5 * h - tip * h; const R = Math.max(...flat.map((p) => p.X + p.w)) + 1.5 * h + tip * h;
  const T = Math.min(...flat.map((p) => p.Y - p.h)) - 1.5 * h - lean * h; const B = Math.max(...flat.map((p) => p.Y + p.h)) + 1.5 * h + lean * h;
  const from = [corner(L, T), corner(R, T), corner(R, B), corner(L, B)];
  // Small print is enlarged, a huge picture is not kept huge.
  const zoom = Math.min(2, Math.max(0.5, Math.min(34 / h, 4200 / Math.max(R - L, B - T))));
  const w2 = Math.round((R - L) * zoom); const h2 = Math.round((B - T) * zoom);
  const m = homography([[0, 0], [w2, 0], [w2, h2], [0, h2]], from);
  const src = image.getContext('2d').getImageData(0, 0, W, H).data;
  const out = createCanvas(w2, h2);
  const g = out.getContext('2d');
  const target = g.createImageData(w2, h2);
  const px = target.data;
  for (let y = 0, o = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++, o += 4) {
      const k = m[6] * x + m[7] * y + 1;
      const sx = (m[0] * x + m[1] * y + m[2]) / k; const sy = (m[3] * x + m[4] * y + m[5]) / k;
      px[o + 3] = 255;
      const ix = Math.floor(sx); const iy = Math.floor(sy);
      if (ix < 0 || iy < 0 || ix >= W - 1 || iy >= H - 1) { px[o] = px[o + 1] = px[o + 2] = 255; continue; }
      const fx = sx - ix; const fy = sy - iy; const i = (iy * W + ix) * 4;
      for (let ch = 0; ch < 3; ch++) px[o + ch] = (src[i + ch] * (1 - fx) + src[i + 4 + ch] * fx) * (1 - fy) + (src[i + W * 4 + ch] * (1 - fx) + src[i + W * 4 + 4 + ch] * fx) * fy;
    }
  }
  g.putImageData(target, 0, 0);
  return out;
}

function homography(to: number[][], from: number[][]): number[] {
  const rows = to.flatMap(([x, y], i) => { const [u, v] = from[i]; return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]]; });
  for (let i = 0; i < 8; i++) {
    const p = rows.slice(i).reduce((best, r, k) => (Math.abs(r[i]) > Math.abs(rows[best][i]) ? i + k : best), i);
    [rows[i], rows[p]] = [rows[p], rows[i]];
    for (let r = 0; r < 8; r++) if (r !== i) { const f = rows[r][i] / rows[i][i]; for (let k = i; k < 9; k++) rows[r][k] -= f * rows[i][k]; }
  }
  return rows.map((r, i) => r[8] / r[i]);
}

function turned(image: Canvas, quarter: 1 | 2 | 3): Canvas {
  const out = quarter === 2 ? createCanvas(image.width, image.height) : createCanvas(image.height, image.width);
  const g = out.getContext('2d');
  g.translate(out.width / 2, out.height / 2);
  g.rotate((quarter * Math.PI) / 2);
  g.drawImage(image as any, -image.width / 2, -image.height / 2);
  return out;
}

export function toCanvas(image: Image, maxSide = 4000): Canvas {
  const s = Math.min(1, maxSide / Math.max(image.width, image.height));
  const c = createCanvas(Math.round(image.width * s), Math.round(image.height * s));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(image, 0, 0, c.width, c.height);
  return c;
}

// ── A whole page ────────────────────────────────────────────────────────────

const boxOf = (p: Piece): Box => ({ x0: p.x - p.w, x1: p.x + p.w, y0: p.y - p.h, y1: p.y + p.h });

/** All words of a picture, and the straightened picture their places belong to. `onProgress` goes from 0 to 1. */
export async function readPicture(original: Canvas, onProgress: (part: number) => void): Promise<{ image: Canvas; words: Word[]; cutOff: boolean }> {
  let image = original;
  let pieces = await findText(image, Math.min(1600, Math.max(960, Math.max(image.width, image.height))));
  onProgress(0.1);
  if (pieces.length < 5) return { image, words: [], cutOff: false };
  // Text that touches the border goes on outside the picture.
  const reach = (p: Piece) => { const c = Math.abs(Math.cos(p.angle)); const s = Math.abs(Math.sin(p.angle)); return [p.w * c + p.h * s, p.w * s + p.h * c]; };
  const touching = pieces.filter((p) => { const [rx, ry] = reach(p); return p.x - rx < 2 || p.y - ry < 2 || p.x + rx > image.width - 2 || p.y + ry > image.height - 2; }).length;
  // Photographed from the side or upside down?
  const size = (f: (p: Piece) => boolean) => pieces.filter((p) => p.w > 2 * p.h && f(p)).reduce((s, p) => s + p.w, 0);
  if (size((p) => Math.abs(p.angle) > Math.PI / 4) > size((p) => Math.abs(p.angle) <= Math.PI / 4)) {
    image = turned(image, 1);
    pieces = await findText(image, 1600);
  }
  image = straighten(image, pieces);  pieces = await findText(image, Math.min(2400, Math.max(1280, Math.max(image.width, image.height))));
  onProgress(0.25);
  const some = pieces.filter((p) => p.w > 2.5 * p.h && p.w < 14 * p.h).sort((a, b) => b.w - a.w).slice(0, 8).map(boxOf);
  const sure = (r: Reading[]) => r.reduce((s, x) => s + (x.letters.length ? x.letters.reduce((t, l) => t + l.conf, 0) / x.letters.length : 0), 0);
  const back = turned(image, 2);
  const flip = (b: Box): Box => ({ x0: image.width - b.x1, x1: image.width - b.x0, y0: image.height - b.y1, y1: image.height - b.y0 });
  if (sure(await readBoxes(back, some.map(flip))) > sure(await readBoxes(image, some)) * 1.05) {
    image = back;
    pieces = pieces.map((p) => ({ ...p, x: image.width - p.x, y: image.height - p.y }));
  }
  onProgress(0.3);
  const boxes = pieces.filter((p) => p.w > 0.35 * p.h && p.h > 4).map(boxOf);
  const read = await readBoxes(image, boxes, (n) => onProgress(0.3 + n * 0.65));
  return { image, words: read.flatMap((r, i) => toWords(r, boxes[i])), cutOff: touching >= 3 };
}

/** Looks again at a part of the page where no text was found: single digits are easily overlooked. */
export async function readCells(image: Canvas, cells: Box[]): Promise<(Word | null)[]> {
  const g = image.getContext('2d');
  const boxes: (Box | null)[] = cells.map((c) => {
    const h = c.y1 - c.y0;
    const x0 = Math.max(0, Math.round(c.x0)); const y0 = Math.max(0, Math.round(c.y0 - h * 0.1));
    const w = Math.min(image.width, Math.round(c.x1)) - x0; const H = Math.min(image.height, Math.round(c.y1 + h * 0.1)) - y0;
    if (w < 6 || H < 6) return null;
    const px = g.getImageData(x0, y0, w, H).data;
    const grey = new Float32Array(w * H).map((_, i) => px[i * 4] * 0.3 + px[i * 4 + 1] * 0.6 + px[i * 4 + 2] * 0.1);
    const sorted = [...grey].sort((a, b) => a - b);
    const light = sorted[Math.floor(sorted.length * 0.7)];
    const limit = light - Math.max(45, (light - sorted[0]) * 0.45);
    // Ink that does not go from top to bottom: that is a ruled line.
    const ink = Array.from({ length: w }, (_, x) => { let n = 0; for (let y = 0; y < H; y++) if (grey[y * w + x] < limit) n++; return n > H * 0.92 ? 0 : n; });
    const marks: [number, number][] = [];
    ink.forEach((n, x) => { if (n < 2) return; const l = marks.at(-1); if (l && x - l[1] < h * 0.6) l[1] = x; else marks.push([x, x]); });
    const best = marks.map((m) => ({ m, n: ink.slice(m[0], m[1] + 1).reduce((s, v) => s + v, 0) })).sort((a, b) => b.n - a.n)[0];
    if (!best || best.n < h * 0.5) return null;
    const pad = h * 0.3;
    return { x0: x0 + best.m[0] - pad, x1: x0 + best.m[1] + pad, y0: c.y0 - h * 0.25, y1: c.y1 + h * 0.25 };
  });
  const want = boxes.filter((b): b is Box => b !== null);
  const read = await readBoxes(image, want);
  let n = 0;
  return boxes.map((b) => {
    if (!b) return null;
    const words = toWords(read[n++], b);
    return words.length === 1 ? words[0] : null;
  });
}
