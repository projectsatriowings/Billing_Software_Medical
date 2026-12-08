import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ImageAnnotatorClient } from '@google-cloud/vision';
import { PDFParse } from 'pdf-parse';
import { env } from '../env.ts';
import { bad, HttpError } from '../http.ts';

export interface GoogleVisionOcrResult {
  provider: 'google_cloud_vision' | 'pdf_text';
  mimeType: string;
  pages: number;
  confidence: number | null;
  rawText: string;
  layoutLines: string[];
  deduplicated?: boolean;
}

const MAX_OCR_BYTES = 10 * 1024 * 1024; // 10 MB
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 40;

const ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/bmp',
  'image/tiff',
  'image/x-tiff',
  'application/pdf',
]);

const EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.pdf': 'application/pdf',
};

interface CacheEntry {
  expiresAt: number;
  result: GoogleVisionOcrResult;
}

const ocrCache = new Map<string, CacheEntry>();

export function clearOcrCacheForTest(): void {
  ocrCache.clear();
}

export function resolveGoogleCredentialsPath(): string | null {
  const configured = String(env.googleApplicationCredentials || process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  const candidates = [
    ...(configured
      ? [
          configured,
          path.resolve(process.cwd(), configured),
          path.resolve(process.cwd(), '..', configured),
        ]
      : []),
    path.resolve(process.cwd(), 'server/credentials/google-vision-ocr.json'),
    path.resolve(process.cwd(), 'credentials/google-vision-ocr.json'),
    path.resolve(process.cwd(), 'google-vision-ocr.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore invalid stat attempts
    }
  }
  return null;
}

export function getGoogleVisionConfigStatus(): {
  configured: boolean;
  credentialsPath: string | null;
  reason?: string;
} {
  const filePath = resolveGoogleCredentialsPath();
  if (!filePath) {
    return {
      configured: false,
      credentialsPath: null,
      reason: 'Google Cloud Vision Service Account JSON file not found. Place it at server/credentials/google-vision-ocr.json or set GOOGLE_APPLICATION_CREDENTIALS in .env.',
    };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const projectId = String(parsed?.project_id || '');
    const privateKey = String(parsed?.private_key || '');
    const clientEmail = String(parsed?.client_email || '');
    if (
      !projectId ||
      projectId === 'your-gcp-project-id' ||
      !privateKey ||
      privateKey.includes('...\n') ||
      !privateKey.includes('BEGIN PRIVATE KEY') ||
      !clientEmail ||
      clientEmail.includes('your-gcp-project-id')
    ) {
      return {
        configured: false,
        credentialsPath: filePath,
        reason: 'Google Cloud Vision JSON contains placeholder values (your-gcp-project-id). Replace it with your real GCP Service Account JSON key.',
      };
    }
    return { configured: true, credentialsPath: filePath };
  } catch (err: any) {
    return {
      configured: false,
      credentialsPath: filePath,
      reason: `Invalid Google Cloud Vision JSON file: ${err?.message || String(err)}`,
    };
  }
}

export function validateOcrFile(buffer: Buffer, fileName: string, mimeType?: string): string {
  if (!buffer || buffer.byteLength === 0) {
    throw bad('Uploaded file is empty (0 bytes).', 'EMPTY_FILE');
  }
  if (buffer.byteLength > MAX_OCR_BYTES) {
    throw bad('Uploaded file exceeds 10 MB maximum size.', 'FILE_TOO_LARGE');
  }

  const ext = path.extname(String(fileName || '')).toLowerCase();
  const normalizedMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  const resolvedMime = normalizedMime || EXT_TO_MIME[ext] || '';

  if (!ALLOWED_MIMES.has(resolvedMime) && !EXT_TO_MIME[ext]) {
    throw bad(
      'Unsupported file format. Upload a JPEG, PNG, WEBP, BMP, TIFF, or PDF invoice.',
      'UNSUPPORTED_FILE_TYPE',
    );
  }
  return resolvedMime || EXT_TO_MIME[ext];
}

export function decodeBase64Upload(
  fileData: string,
  fileName: string,
  mimeType?: string,
): { buffer: Buffer; mimeType: string } {
  const trimmed = String(fileData || '').trim();
  if (!trimmed) {
    throw bad('File data is required.', 'VALIDATION', { field: 'fileData' });
  }

  let detectedMime = mimeType;
  const dataUrlMatch = trimmed.match(/^data:([^;]+);base64,/i);
  if (dataUrlMatch && dataUrlMatch[1] && !detectedMime) {
    detectedMime = dataUrlMatch[1];
  }
  const cleanBase64 = trimmed.replace(/^data:[^;]+;base64,/i, '');
  let buffer: Buffer;
  try {
    buffer = Buffer.from(cleanBase64, 'base64');
  } catch {
    throw bad('Invalid base64 file data.', 'INVALID_FILE_DATA');
  }

  const resolvedMime = validateOcrFile(buffer, fileName, detectedMime);
  return { buffer, mimeType: resolvedMime };
}

export function buildLayoutLinesFromVisionPages(pages: any[]): string[] {
  if (!Array.isArray(pages) || pages.length === 0) return [];
  const allLines: string[] = [];

  for (const page of pages) {
    const words: Array<{ text: string; x: number; y: number; h: number }> = [];
    for (const block of page?.blocks || []) {
      for (const para of block?.paragraphs || []) {
        for (const word of para?.words || []) {
          const text = (word?.symbols || []).map((s: any) => s?.text || '').join('');
          if (!text) continue;
          const verts = word?.boundingBox?.vertices || [];
          const xs = verts.map((v: any) => Number(v?.x || 0));
          const ys = verts.map((v: any) => Number(v?.y || 0));
          const minX = xs.length ? Math.min(...xs) : 0;
          const minY = ys.length ? Math.min(...ys) : 0;
          const maxY = ys.length ? Math.max(...ys) : minY + 12;
          words.push({ text, x: minX, y: minY, h: Math.max(8, maxY - minY) });
        }
      }
    }

    if (words.length === 0) continue;
    words.sort((a, b) => a.y - b.y || a.x - b.x);

    const rows: Array<{ avgY: number; avgH: number; items: typeof words }> = [];
    for (const w of words) {
      let placed = false;
      for (const row of rows) {
        if (Math.abs(w.y - row.avgY) <= Math.max(10, row.avgH * 0.6)) {
          row.items.push(w);
          const n = row.items.length;
          row.avgY = (row.avgY * (n - 1) + w.y) / n;
          row.avgH = (row.avgH * (n - 1) + w.h) / n;
          placed = true;
          break;
        }
      }
      if (!placed) {
        rows.push({ avgY: w.y, avgH: w.h, items: [w] });
      }
    }

    rows.sort((a, b) => a.avgY - b.avgY);
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      let line = '';
      let prevEndX: number | null = null;
      for (const w of row.items) {
        const estimatedWidth = w.text.length * Math.max(5, w.h * 0.48);
        if (prevEndX !== null) {
          const gap = w.x - prevEndX;
          line += gap > w.h * 1.4 ? '  ' : ' ';
        }
        line += w.text;
        prevEndX = w.x + estimatedWidth;
      }
      if (line.trim()) allLines.push(line.trim());
    }
  }

  return allLines;
}

export function mapVisionError(err: any): HttpError {
  if (err instanceof HttpError) return err;
  const msg = String(err?.message || err || 'Google Vision OCR failed');
  const lower = msg.toLowerCase();
  if (
    lower.includes('could not load the default credentials') ||
    lower.includes('enoent') ||
    lower.includes('not configured')
  ) {
    return new HttpError(
      503,
      'Google Cloud Vision credentials are not configured on this server.',
      'OCR_NOT_CONFIGURED',
    );
  }
  if (
    lower.includes('unauthenticated') ||
    lower.includes('permission_denied') ||
    lower.includes('invalid_grant') ||
    lower.includes('invalid authentication') ||
    lower.includes('api key')
  ) {
    return new HttpError(
      503,
      'Google Cloud Vision credentials were rejected. Check your Service Account JSON key.',
      'OCR_INVALID_CREDENTIALS',
    );
  }
  return new HttpError(400, `OCR processing failed: ${msg}`, 'OCR_FAILED');
}

function getAverageConfidence(pages: any[]): number | null {
  let sum = 0;
  let count = 0;
  for (const page of pages || []) {
    if (typeof page?.confidence === 'number') {
      sum += page.confidence;
      count++;
    } else {
      for (const b of page?.blocks || []) {
        if (typeof b?.confidence === 'number') {
          sum += b.confidence;
          count++;
        }
      }
    }
  }
  if (count === 0) return null;
  return Math.round((sum / count) * 100) / 100;
}

export async function extractTextWithGoogleVision(
  buffer: Buffer,
  fileName: string,
  mimeType?: string,
): Promise<GoogleVisionOcrResult> {
  const resolvedMime = validateOcrFile(buffer, fileName, mimeType);
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');

  const cached = ocrCache.get(hash);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.result, deduplicated: true };
  }
  if (cached) ocrCache.delete(hash);

  const status = getGoogleVisionConfigStatus();
  if (!status.configured || !status.credentialsPath) {
    throw new HttpError(
      503,
      status.reason || 'Google Cloud Vision Service Account JSON key is not configured (GOOGLE_APPLICATION_CREDENTIALS).',
      'OCR_NOT_CONFIGURED',
    );
  }
  const keyFilename = status.credentialsPath;

  try {
    const client = new ImageAnnotatorClient({ keyFilename });
    let result: GoogleVisionOcrResult;

    if (resolvedMime === 'application/pdf') {
      // Check selectable PDF text first, fall back to Vision PDF OCR when scanned
      let pdfText = '';
      let pdfPages = 1;
      try {
        const parser = new PDFParse({ data: buffer });
        const parsed = await parser.getText();
        pdfText = String(parsed?.text || '').trim();
        pdfPages = Number(parsed?.total || parsed?.pages?.length || 1);
      } catch {
        // Proceed with Vision PDF batchAnnotateFiles
      }

      if (pdfText.replace(/\s+/g, '').length >= 60) {
        const lines = pdfText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        result = {
          provider: 'pdf_text',
          mimeType: resolvedMime,
          pages: pdfPages,
          confidence: 0.99,
          rawText: pdfText,
          layoutLines: lines,
        };
      } else {
        const [batchRes] = await client.batchAnnotateFiles({
          requests: [
            {
              inputConfig: {
                content: buffer,
                mimeType: 'application/pdf',
              },
              features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
              pages: [1, 2, 3, 4, 5],
            },
          ],
        });
        const responses = batchRes?.responses?.[0]?.responses || [];
        const pages = responses.flatMap((r: any) => r?.fullTextAnnotation?.pages || []);
        const rawText = responses
          .map((r: any) => r?.fullTextAnnotation?.text || '')
          .filter(Boolean)
          .join('\n')
          .trim();
        const layoutLines = buildLayoutLinesFromVisionPages(pages);
        const combinedText = layoutLines.length > 0 ? layoutLines.join('\n') : rawText;

        if (!combinedText.trim()) {
          throw bad('No readable text detected in PDF invoice.', 'OCR_EMPTY');
        }
        result = {
          provider: 'google_cloud_vision',
          mimeType: resolvedMime,
          pages: Math.max(1, pages.length || responses.length),
          confidence: getAverageConfidence(pages),
          rawText: combinedText,
          layoutLines: layoutLines.length > 0 ? layoutLines : combinedText.split(/\r?\n/),
        };
      }
    } else {
      const [visionRes] = await client.documentTextDetection({
        image: { content: buffer },
      });
      const annotation = visionRes?.fullTextAnnotation;
      const pages = annotation?.pages || [];
      const layoutLines = buildLayoutLinesFromVisionPages(pages);
      const rawText = String(annotation?.text || '').trim();
      const combinedText = layoutLines.length > 0 ? layoutLines.join('\n') : rawText;

      if (!combinedText.trim()) {
        throw bad(
          'No readable text detected in the uploaded image. Try a sharper photo.',
          'OCR_EMPTY',
        );
      }

      result = {
        provider: 'google_cloud_vision',
        mimeType: resolvedMime,
        pages: Math.max(1, pages.length),
        confidence: getAverageConfidence(pages),
        rawText: combinedText,
        layoutLines: layoutLines.length > 0 ? layoutLines : combinedText.split(/\r?\n/),
      };
    }

    if (ocrCache.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = ocrCache.keys().next().value;
      if (oldestKey) ocrCache.delete(oldestKey);
    }
    ocrCache.set(hash, { expiresAt: Date.now() + CACHE_TTL_MS, result });

    return result;
  } catch (err) {
    throw mapVisionError(err);
  }
}
