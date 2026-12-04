import path from 'node:path';
import { createRequire } from 'node:module';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PageWords, Word } from './layout.ts';

export const MAX_PAGES = 25;
const ROOT = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
// Read from disk, not fetched. pdf.js wants forward slashes, also on Windows.
const dir = (name: string) => `${ROOT.split(path.sep).join('/')}/${name}/`;

export class BillError extends Error {}

export async function openPdf(data: Uint8Array) {
  try {
    const pdf = await pdfjs.getDocument({
      data, isEvalSupported: false, useSystemFonts: false, verbosity: 0,
      cMapUrl: dir('cmaps'), cMapPacked: true, standardFontDataUrl: dir('standard_fonts'), wasmUrl: dir('wasm'),
    }).promise;
    if (pdf.numPages > MAX_PAGES) throw new BillError(`This PDF has ${pdf.numPages} pages (max ${MAX_PAGES}). Upload the bill only.`);
    return pdf;
  } catch (err: any) {
    if (err instanceof BillError) throw err;
    throw new BillError(err?.name === 'PasswordException' ? 'This PDF has a password. Remove the password and try again.' : 'This PDF could not be opened. The file may be damaged.');
  }
}
export type Pdf = Awaited<ReturnType<typeof openPdf>>;

/** Rough width of a letter, to place the words of one long text. */
const letterWidth = (c: string) => (/[il.,:;'|!]/.test(c) ? 0.28 : /[ fjtrI()/-]/.test(c) ? 0.35 : /[mwMW%&@]/.test(c) ? 0.9 : /[A-Z]/.test(c) ? 0.68 : 0.55);

/** The words of a PDF that was made by billing software. A scanned page has none. */
export async function pdfWords(pdf: Pdf): Promise<PageWords[]> {
  const pages: PageWords[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const view = page.getViewport({ scale: 1 });
    const { items, styles } = await page.getTextContent();
    const words: Word[] = [];
    for (const item of items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const [a, b, , , x, y] = pdfjs.Util.transform(view.transform, item.transform);
      if (Math.abs(b) > Math.abs(a) * 0.1 || a <= 0) continue; // printed sideways: a watermark or a note in the margin
      const h = Math.hypot(item.transform[2], item.transform[3]) || item.height;
      const mono = /mono|courier/i.test(styles[item.fontName]?.fontFamily ?? '') || /^\S+( {2,}\S+)/.test(item.str);
      const size = (s: string) => (mono ? s.length : [...s].reduce((t, c) => t + letterWidth(c), 0));
      const unit = item.width / size(item.str);
      for (const m of item.str.matchAll(/\S+/g)) {
        const x0 = x + size(item.str.slice(0, m.index)) * unit;
        words.push({ text: m[0], x0, x1: x0 + size(m[0]) * unit, y0: y - h * 0.8, y1: y + h * 0.2 });
      }
    }
    pages.push({ width: view.width, height: view.height, words: joinLetters(words) });
    page.cleanup();
  }
  return pages;
}

/** Some software prints letter by letter, or everything twice to make it bold. */
function joinLetters(words: Word[]): Word[] {
  const out: Word[] = [];
  const sorted = [...words].sort((a, b) => Math.round(a.y1) - Math.round(b.y1) || a.x0 - b.x0);
  for (const w of sorted) {
    const h = w.y1 - w.y0;
    if (out.slice(-4).some((o) => o.text === w.text && Math.abs(o.x0 - w.x0) < 0.12 * h && Math.abs(o.y1 - w.y1) < 0.12 * h)) continue;
    const last = out.at(-1);
    const gap = last ? w.x0 - last.x1 : 1e9;
    if (last && Math.abs(last.y1 - w.y1) < 0.1 * h && gap < 0.09 * h && gap > -0.2 * h) { last.text += w.text; last.x1 = Math.max(last.x1, w.x1); } else out.push({ ...w });
  }
  return out;
}

/** A page as a picture, for reading a scanned PDF. */
export async function pdfPicture(pdf: Pdf, pageNo: number): Promise<Canvas> {
  const page = await pdf.getPage(pageNo);
  const one = page.getViewport({ scale: 1 });
  const view = page.getViewport({ scale: 2800 / Math.max(one.width, one.height) });
  const canvas = createCanvas(Math.round(view.width), Math.round(view.height));
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas as any, canvasContext: g as any, viewport: view }).promise;
  page.cleanup();
  return canvas;
}
