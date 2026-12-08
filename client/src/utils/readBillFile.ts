import { readBillStatus, startBillReading } from '../api.ts';
import { MAX_BILL_BYTES, MAX_BILL_FILES, type BillReading } from '../../../shared/billReading.ts';

/** Enough to read small print, and small enough to send. */
const MAX_SIDE = 3600;

export const isBillFile = (f: File) => /\.(pdf|jpe?g|png|webp|heic|heif|bmp|gif|avif|jfif)$/i.test(f.name) || /^image\/|\/pdf$/.test(f.type);
const isPdf = (f: File) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

/** A photo as the browser shows it: upright, as JPEG. */
async function photo(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * s);
    canvas.height = Math.round(img.naturalHeight * s);
    const g = canvas.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.88));
    if (!blob) throw new Error();
    return blob;
  } catch {
    throw new Error(`"${file.name}" could not be opened as a picture. Please use a JPG or PNG photo.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const base64 = (b: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(new Error('The file could not be read.'));
  r.readAsDataURL(b);
});

/** One PDF, or the photos of one bill in the order of its pages. Throws a message for the user. */
export async function readBillFiles(files: File[], onProgress: (text: string) => void, isOpen: () => boolean): Promise<BillReading | null> {
  if (files.length > MAX_BILL_FILES) throw new Error(`Please choose up to ${MAX_BILL_FILES} photos.`);
  if (files.some(isPdf) && files.length > 1) throw new Error('Please upload one PDF at a time.');
  const ready: { name: string; blob: Blob }[] = [];
  for (const f of files) ready.push({ name: f.name || 'photo.jpg', blob: isPdf(f) ? f : await photo(f) });
  if (ready.reduce((s, f) => s + f.blob.size, 0) > MAX_BILL_BYTES) throw new Error('This is too large (max 16 MB). Choose fewer photos or a smaller PDF.');
  const { id } = await startBillReading(await Promise.all(ready.map(async (f) => ({ name: f.name.slice(0, 255), data: await base64(f.blob) }))));
  let missed = 0;
  while (isOpen()) {
    await new Promise((r) => setTimeout(r, 500));
    let job;
    try { job = await readBillStatus(id); missed = 0; } catch (err) { if (++missed >= 5) throw err; continue; }
    if (job.state === 'done') return job.reading;
    if (job.state === 'failed') throw new Error(job.error);
    onProgress(job.part > 0 ? `${job.text} ${Math.round(job.part * 100)}%` : job.text);
  }
  return null;
}
