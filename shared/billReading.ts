/** A supplier's bill read from a PDF or a photo: the same lines and columns an Excel file would have. */
export interface BillReading {
  /** `pdf`: the exact text of the file. `picture`: read from a photo or scan, so it can have mistakes. */
  source: 'pdf' | 'picture';
  sheet: string[][];
  notes: string[];
  /** Cells of `sheet` to compare with the bill. */
  doubts: { row: number; col: number; reason: string }[];
  /** Where each line of `sheet` is in the pictures, as a part of their height. */
  places: ({ page: number; y0: number; y1: number } | null)[];
  /** The pictures, straightened. */
  pages: string[];
}

export interface BillFile { name: string; data: Uint8Array }

export type BillJob =
  | { state: 'reading'; text: string; part: number }
  | { state: 'done'; reading: BillReading }
  | { state: 'failed'; error: string };

export const MAX_BILL_FILES = 10;
/** All files together, so the upload stays below the size limit of the server. */
export const MAX_BILL_BYTES = 16 * 1024 * 1024;
