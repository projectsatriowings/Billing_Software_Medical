import type { GoogleVisionOcrResult } from './googleVisionOcrService.ts';
import {
  detectTableColumns,
  parseInvoiceMetadata,
  parseLineItems,
  isValidProductRow,
} from './supplierInvoiceParser.ts';

export interface SupplierSummaryRow {
  id: string;
  name: string;
  gstin?: string | null;
  phone?: string | null;
}

export interface CatalogMatchRow {
  id: string;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  hsn?: string | null;
  unit?: string | null;
  costMinor?: number | null;
  priceMinor?: number | null;
  taxRateBp?: number | null;
  trackBatch?: boolean | null;
}

export interface ParsedPurchaseOcrItem {
  id: string;
  description: string;
  matchedItemId: string | null;
  matchedItemName: string | null;
  sku: string;
  hsn: string;
  unit: string;
  qty: number;
  unitCostRupees: number;
  discountRupees: number;
  gstRatePct: number;
  batchNo: string;
  expiry: string;
  lineTotalRupees: number;
  confidence: 'high' | 'medium' | 'low';
  uncertainFields: string[];
}

export interface ParsedPurchaseOcrPayload {
  provider: string;
  mimeType: string;
  pages: number;
  confidence: number | null;
  deduplicated?: boolean;
  rawText: string;
  supplier: {
    matchedSupplierId: string | null;
    matchedSupplierName: string | null;
    extractedName: string;
    extractedGstin: string;
    extractedPhone: string;
  };
  invoice: {
    invoiceNumber: string;
    invoiceDate: string;
    subtotalRupees: number | null;
    discountRupees: number | null;
    otherChargesRupees: number | null;
    cgstRupees: number | null;
    sgstRupees: number | null;
    igstRupees: number | null;
    totalRupees: number | null;
  };
  items: ParsedPurchaseOcrItem[];
  warnings: string[];
}

function normStr(val?: string | null): string {
  return String(val || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normalizePhoneTail(phone?: string | null): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function extractPhoneFromText(text: string): string {
  const match = text.match(/(?:\+91[\s-]?)?([6-9][0-9]{9})\b/);
  return match ? match[1] : '';
}

function normalizeDateIso(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    const yr = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${yr}-${month}-${day}`;
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

function extractOptionalMoney(text: string, regex: RegExp): number | null {
  const m = text.match(regex);
  if (!m) return null;
  const raw = m[1] || m[2] || '';
  const n = parseFloat(raw.replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function matchSupplier(
  suppliers: SupplierSummaryRow[],
  gstin: string,
  name: string,
  phone: string,
): SupplierSummaryRow | null {
  if (!suppliers.length) return null;

  if (gstin) {
    const normG = gstin.trim().toUpperCase();
    const byGstin = suppliers.find((s) => String(s.gstin || '').trim().toUpperCase() === normG);
    if (byGstin) return byGstin;
  }

  const tail = normalizePhoneTail(phone);
  if (tail.length === 10) {
    const byPhone = suppliers.find((s) => normalizePhoneTail(s.phone) === tail);
    if (byPhone) return byPhone;
  }

  const normExtracted = normStr(name);
  if (normExtracted.length >= 4) {
    const exact = suppliers.find((s) => normStr(s.name) === normExtracted);
    if (exact) return exact;
    const partial = suppliers.find((s) => {
      const ns = normStr(s.name);
      return ns.length >= 4 && (ns.includes(normExtracted) || normExtracted.includes(ns));
    });
    if (partial) return partial;
  }

  return null;
}

function matchCatalogItem(
  rawName: string,
  rawHsn: string,
  catalog: CatalogMatchRow[],
): CatalogMatchRow | null {
  if (!catalog.length) return null;
  const nName = normStr(rawName);
  if (nName) {
    const exactName = catalog.find((c) => normStr(c.name) === nName);
    if (exactName) return exactName;

    const bySkuOrBarcode = catalog.find((c) => {
      const sku = normStr(c.sku);
      const barcode = normStr(c.barcode);
      return (sku && nName.includes(sku)) || (barcode && nName.includes(barcode));
    });
    if (bySkuOrBarcode) return bySkuOrBarcode;

    const tokenMatches = catalog.filter((c) => {
      const nc = normStr(c.name);
      return nc.length >= 5 && (nc.includes(nName) || nName.includes(nc));
    });
    if (tokenMatches.length === 1) return tokenMatches[0];
  }
  if (rawHsn) {
    const hsnMatches = catalog.filter((c) => String(c.hsn || '').trim() === rawHsn.trim());
    if (hsnMatches.length === 1 && nName.length < 4) {
      return hsnMatches[0];
    }
  }
  return null;
}

export function parsePurchaseInvoiceOcr(
  ocrResult: GoogleVisionOcrResult,
  suppliers: SupplierSummaryRow[],
  catalogItems: CatalogMatchRow[],
): ParsedPurchaseOcrPayload {
  const rawText = ocrResult.rawText || '';
  const metadata = parseInvoiceMetadata(rawText);
  const extractedPhone = extractPhoneFromText(rawText);

  const matchedSupp = matchSupplier(
    suppliers,
    metadata.supplierGstin || '',
    metadata.supplierName || '',
    extractedPhone,
  );

  const lines = (ocrResult.layoutLines && ocrResult.layoutLines.length > 0)
    ? ocrResult.layoutLines
    : rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const { headers, columnMap, dataLines } = detectTableColumns(lines);
  let extractedItems = parseLineItems(dataLines, columnMap, headers).filter(isValidProductRow);

  // Fallback pass using all lines if header detection missed items
  if (extractedItems.length === 0 && lines.length > 0) {
    extractedItems = parseLineItems(lines, {}, []).filter(isValidProductRow);
  }

  const parsedItems: ParsedPurchaseOcrItem[] = extractedItems.map((row, idx) => {
    const matched = matchCatalogItem(row.name, row.hsn, catalogItems);
    const qtyNum = parseFloat(String(row.openingStock || row.rawQty || '1').replace(/[^0-9.]/g, '')) || 1;
    const costNum = parseFloat(String(row.costPrice || row.rawRate || '0').replace(/[^0-9.]/g, '')) || 0;
    const discNum = parseFloat(String(row.rawDiscount || '0').replace(/[^0-9.]/g, '')) || 0;
    const gstNum = parseFloat(String(row.gstRate || '').replace(/[^0-9.]/g, ''));
    const fallbackGst = matched?.taxRateBp ? Number(matched.taxRateBp) / 100 : 0;
    const resolvedGstPct = Number.isFinite(gstNum) ? gstNum : fallbackGst;

    const lineTotal =
      parseFloat(String(row.rawTotal || '').replace(/[^0-9.]/g, '')) ||
      Math.round((qtyNum * costNum - discNum) * 100) / 100;

    // Prefer extracted table Batch / Expiry columns, otherwise parse inline tokens from name
    const batchMatch = row.name.match(/\bB(?:ATCH)?[:.\s-]*([A-Z0-9-]{3,16})/i);
    const expMatch = row.name.match(/\b(?:EXP|EX)[:.\s-]*((?:0[1-9]|1[0-2])[/\-](?:20)?[2-9][0-9])/i);

    const uncertainFields: string[] = [];
    if (!matched) uncertainFields.push('item_match');
    if (costNum <= 0) uncertainFields.push('unit_cost');
    if (qtyNum <= 0) uncertainFields.push('qty');

    const confidence: 'high' | 'medium' | 'low' =
      matched && costNum > 0 && qtyNum > 0 ? 'high' : costNum > 0 ? 'medium' : 'low';

    return {
      id: row.id || `ocr-line-${idx + 1}`,
      description: row.name,
      matchedItemId: matched?.id || null,
      matchedItemName: matched?.name || null,
      sku: row.mfgCode || row.barcode || matched?.sku || '',
      hsn: row.hsn || matched?.hsn || '',
      unit: (matched?.unit || row.uom || 'pcs').toLowerCase(),
      qty: qtyNum,
      unitCostRupees: Math.round(costNum * 100) / 100,
      discountRupees: Math.round(discNum * 100) / 100,
      gstRatePct: resolvedGstPct,
      batchNo: row.batchNo || batchMatch?.[1] || '',
      expiry: row.expiry || expMatch?.[1] || '',
      lineTotalRupees: Math.round(lineTotal * 100) / 100,
      confidence,
      uncertainFields,
    };
  });

  const discountRupees = extractOptionalMoney(
    rawText,
    /(?:total\s+discount|overall\s+discount|trade\s+discount|discount)\s*[:=\-₹Rs.\s]*([0-9,]+(?:\.[0-9]{1,2})?)/i,
  );
  const otherChargesRupees = extractOptionalMoney(
    rawText,
    /(?:freight|shipping|transport|delivery|packing|other)\s*(?:charges?)?\s*[:=\-₹Rs.\s]*([0-9,]+(?:\.[0-9]{1,2})?)/i,
  );

  const warnings: string[] = [];
  if (!matchedSupp) {
    warnings.push('Could not auto-match supplier in your directory. Select the supplier before saving.');
  }
  if (parsedItems.length === 0) {
    warnings.push('No structured product rows were detected. Review raw OCR text or add rows manually.');
  } else {
    const unmatchedCount = parsedItems.filter((i) => !i.matchedItemId).length;
    if (unmatchedCount > 0) {
      warnings.push(`${unmatchedCount} extracted item(s) could not be matched to catalog and require mapping.`);
    }
  }
  if (metadata.discrepancyWarning) {
    warnings.push(metadata.discrepancyWarning);
  }

  return {
    provider: ocrResult.provider,
    mimeType: ocrResult.mimeType,
    pages: ocrResult.pages,
    confidence: ocrResult.confidence,
    deduplicated: ocrResult.deduplicated,
    rawText,
    supplier: {
      matchedSupplierId: matchedSupp?.id || null,
      matchedSupplierName: matchedSupp?.name || null,
      extractedName: metadata.supplierName || '',
      extractedGstin: metadata.supplierGstin || '',
      extractedPhone,
    },
    invoice: {
      invoiceNumber: metadata.invoiceNumber || '',
      invoiceDate: normalizeDateIso(metadata.invoiceDate),
      subtotalRupees: metadata.subtotalAmount ?? null,
      discountRupees,
      otherChargesRupees,
      cgstRupees: metadata.cgstAmount ?? null,
      sgstRupees: metadata.sgstAmount ?? null,
      igstRupees: metadata.igstAmount ?? null,
      totalRupees: metadata.totalAmount ?? null,
    },
    items: parsedItems,
    warnings,
  };
}
