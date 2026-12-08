import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { readBillDetails, type KnownSupplier } from '../../../shared/supplierFile.ts';
import type { BillFile, BillReading } from '../../../shared/billReading.ts';
import { cleanPictureSheet } from './check.ts';
import { buildSheet, type PageWords } from './layout.ts';
import { readCells, readPicture, toCanvas } from './ocr.ts';
import { BillError, openPdf, pdfPicture, pdfWords, type Pdf } from './pdf.ts';

const MAX_PICTURES = 10;
const VIEW_SIDE = 1800;

async function toView(image: Canvas): Promise<string> {
  const s = Math.min(1, VIEW_SIDE / Math.max(image.width, image.height));
  const c = createCanvas(Math.round(image.width * s), Math.round(image.height * s));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(image as any, 0, 0, c.width, c.height);
  return `data:image/jpeg;base64,${(await c.encode('jpeg', 68)).toString('base64')}`;
}

async function openPhoto(f: BillFile): Promise<Canvas> {
  try {
    const image = await loadImage(Buffer.from(f.data));
    if (image.width * image.height > 120e6) throw new Error('too large');
    return toCanvas(image);
  } catch {
    throw new BillError(`"${f.name}" could not be opened as a picture. Please use a JPG or PNG photo.`);
  }
}

/** Reads a bill from one PDF or from photos of its pages. */
export async function readBill(files: BillFile[], suppliers: KnownSupplier[], onProgress: (text: string, part: number) => void): Promise<BillReading> {
  const billOf = (above: string[][]) => readBillDetails(above, suppliers);
  const isPdf = (f: BillFile) => Buffer.from(f.data.subarray(0, 1024)).includes('%PDF-');
  let pdf: Pdf | null = null;
  let pages: PageWords[] = [];
  // Pages that have to be read from a picture.
  let scans: { page: number; open: () => Promise<Canvas> }[];
  if (files.some(isPdf)) {
    if (files.length > 1) throw new BillError('Please upload one PDF at a time.');
    onProgress('Reading PDF…', 0);
    const doc = pdf = await openPdf(new Uint8Array(files[0].data));
    pages = await pdfWords(doc);
    const scan = (page: number) => ({ page, open: () => pdfPicture(doc, page + 1) });
    scans = pages.flatMap((p, i) => (p.words.length < 12 ? [scan(i)] : []));
    if (scans.length < pages.length) {
      const sheet = buildSheet(pages, { billOf });
      // A page without text in a normal bill is an empty page or an advertisement. Text without a table: letters that only look right when printed.
      if (sheet.products.length > 0) return { source: 'pdf', sheet: sheet.cells, notes: sheet.notes, doubts: [], places: [], pages: [] };
      scans = pages.map((_, i) => scan(i));
    }
  } else {
    scans = files.map((f, page) => ({ page, open: () => openPhoto(f) }));
  }
  if (scans.length > MAX_PICTURES) throw new BillError(`This file has ${scans.length} scanned pages (max ${MAX_PICTURES}). Please upload it in parts.`);

  const images: Canvas[] = [];
  const cut: number[] = [];
  for (const s of scans) {
    const label = scans.length === 1 ? 'Reading the picture…' : `Reading page ${s.page + 1} of ${scans.length}…`;
    onProgress(label, s.page / scans.length);
    const { image, words, cutOff } = await readPicture(await s.open(), (part) => onProgress(label, (s.page + part) / scans.length));
    images[s.page] = image;
    if (cutOff) cut.push(s.page + 1);
    pages[s.page] = { width: image.width, height: image.height, words };
  }
  await pdf?.loadingTask.destroy();
  if (pages.every((p) => p.words.length < 5)) throw new BillError('No text was found in the picture. Take the photo again: from above, close enough, in good light.');
  const sheet = buildSheet(pages, { billOf });
  if (sheet.products.length === 0) throw new BillError(sheet.headerRow < 0
    ? 'The line with the column names (Product, Batch, Exp, Qty, Rate…) was not found. Take the photo again so that the whole bill is in it and the text is sharp.'
    : 'No products could be read below the column names. Take the photo again, closer and in good light.');

  onProgress('Checking the values…', 0.97);
  for (const image of images) {
    const page = images.indexOf(image);
    const cells = sheet.empty.filter((c) => c.page === page);
    const again = await readCells(image, cells);
    again.forEach((w, i) => { if (w && w.conf! > 0.55) { sheet.cells[cells[i].row][cells[i].col] = w.text; sheet.conf[cells[i].row][cells[i].col] = w.conf!; } });
  }
  const { doubts, notes } = cleanPictureSheet(sheet);
  return {
    source: 'picture', sheet: sheet.cells, notes: [...sheet.notes, ...(cut.length > 0 ? [`Part of the bill is outside the photo${scans.length > 1 ? ` (page ${cut.join(', ')})` : ''}: take it again with the whole bill in it.`] : []), ...notes], doubts,
    places: sheet.places.map((p) => p && { page: p.page, y0: p.y0 / pages[p.page].height, y1: p.y1 / pages[p.page].height }),
    pages: await Promise.all(images.map(toView)),
  };
}
