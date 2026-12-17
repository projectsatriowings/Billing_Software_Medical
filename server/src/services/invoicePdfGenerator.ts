import { PDFDocument, StandardFonts, rgb, RGB } from 'pdf-lib';
import type { PrintableBill } from '../../../shared/bill.ts';
import { moneyInWords, fmtQty, bpToPct } from '../../../shared/money.ts';
import { stateName } from '../../../shared/states.ts';
import { qrMatrix, upiUri } from '../../../shared/qr.ts';
import { generatePharmacyBillPdf } from './pharmacyBillPdf.ts';

const money = (minor: number = 0) => (Number(minor || 0) / 100).toFixed(2);

const PAGE_WIDTH = 595.28; // Standard A4 width in pt (210mm)
const PAGE_HEIGHT = 841.89; // Standard A4 height in pt (297mm)
const MARGIN_X = 28;
const MARGIN_Y = 28;
const CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN_X; // 539.28
const CONTENT_HEIGHT = PAGE_HEIGHT - 2 * MARGIN_Y; // 785.89
const TOP_Y = PAGE_HEIGHT - MARGIN_Y; // 813.89
const BOTTOM_Y = MARGIN_Y; // 28.00

const BLACK = rgb(0, 0, 0);
const SHADED_GRAY = rgb(0.93, 0.93, 0.93);
const GRAY_BG = rgb(0.97, 0.97, 0.97);
const LIGHT_BORDER = rgb(0.8, 0.8, 0.8);
const DARK_GRAY = rgb(0.2, 0.2, 0.2);

/**
 * Sanitize string to standard printable ASCII characters for WinAnsi PDF encoding.
 */
function cleanAscii(str: string): string {
  if (!str) return '';
  return str
    .replace(/₹/g, 'Rs. ')
    .replace(/[–-]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E]/g, ' ');
}

/**
 * Truncate text to fit within specified maximum width in points.
 */
function fitText(text: string, font: any, size: number, maxWidth: number): string {
  if (!text) return '';
  const sanitized = cleanAscii(text);
  if (font.widthOfTextAtSize(sanitized, size) <= maxWidth) return sanitized;
  let cur = sanitized;
  while (cur.length > 0 && font.widthOfTextAtSize(cur + '...', size) > maxWidth) {
    cur = cur.slice(0, -1);
  }
  return cur ? cur + '...' : '';
}

/**
 * Wrap text into multiple lines within maxWidth.
 */
function wrapText(text: string, font: any, size: number, maxWidth: number): string[] {
  if (!text) return [];
  const clean = cleanAscii(text).trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let currentLine = '';

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word;
    if (font.widthOfTextAtSize(testLine, size) <= maxWidth) {
      currentLine = testLine;
    } else {
      if (currentLine) {
        lines.push(currentLine);
        currentLine = word;
      } else {
        let clipped = word;
        while (clipped.length > 0 && font.widthOfTextAtSize(clipped + '...', size) > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(clipped ? clipped + '...' : word);
        currentLine = '';
      }
    }
  }
  if (currentLine) {
    lines.push(currentLine);
  }
  return lines;
}

function drawRightText(page: any, text: string, font: any, size: number, rightX: number, y: number, color = BLACK) {
  const w = font.widthOfTextAtSize(text, size);
  page.drawText(text, { x: rightX - w, y, size, font, color });
}

function drawCenterText(page: any, text: string, font: any, size: number, centerX: number, y: number, color = BLACK) {
  const w = font.widthOfTextAtSize(text, size);
  page.drawText(text, { x: centerX - (w / 2), y, size, font, color });
}

/**
 * Generate a traditional A4 B2B Tax Invoice PDF matching the Indian GST standard layout.
 */
export async function generateWholesaleInvoicePdf(bill: PrintableBill): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const wh = bill.wholesale || {};
  const t = bill.totals;
  const isInterstate = !bill.intra;

  const displayName = (
    wh.displayName ||
    (wh.legalName && wh.legalName !== bill.shop.name ? wh.legalName : '') ||
    bill.shop.name ||
    'WHOLESALE B2B TAX INVOICE'
  ).trim();
  const legalName = (wh.legalName || '').trim();
  const headOfficeAddress = (wh.address || bill.shop.address || '').trim();
  const phone = (wh.phone || bill.shop.phone || '').trim();
  const email = (wh.email || '').trim();
  const gstin = (wh.gstin || bill.shop.gstin || '').trim();

  const buyerName = bill.customer?.name || 'Cash Customer';
  const buyerContactPerson = wh.contactPerson || bill.customer?.contactPerson || '';
  const buyerAddress = wh.billingAddress || bill.customer?.address || '';
  const shippingAddress = wh.shippingAddress || bill.customer?.shippingAddress || buyerAddress;
  const buyerPhone = bill.customer?.phone || '';
  const buyerGstin = bill.customer?.gstin || '';
  const buyerStateCode = wh.customerStateCode || bill.customer?.stateCode || (buyerGstin && buyerGstin.length >= 2 ? buyerGstin.slice(0, 2) : '') || '';
  const buyerStateName = wh.customerState || bill.customer?.stateName || (buyerStateCode ? stateName(buyerStateCode) : '');

  // ── Outer Page Border ──
  page.drawRectangle({
    x: MARGIN_X,
    y: BOTTOM_Y,
    width: CONTENT_WIDTH,
    height: CONTENT_HEIGHT,
    borderColor: BLACK,
    borderWidth: 1,
  });

  // ── 1. Header Block (height ~84 pt) ──
  const headerHeight = 84;
  const headerBottomY = TOP_Y - headerHeight;
  page.drawLine({
    start: { x: MARGIN_X, y: headerBottomY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: headerBottomY },
    thickness: 1,
    color: BLACK,
  });

  // Left column: "TAX INVOICE" (width: 105 pt)
  const colLeftW = 105;
  page.drawLine({
    start: { x: MARGIN_X + colLeftW, y: headerBottomY },
    end: { x: MARGIN_X + colLeftW, y: TOP_Y },
    thickness: 1,
    color: BLACK,
  });
  page.drawText('TAX INVOICE', {
    x: MARGIN_X + 14,
    y: TOP_Y - 46,
    size: 11,
    font: fontBold,
    color: BLACK,
  });

  // Right column: Copy tags (width: 85 pt)
  const colRightW = 85;
  const colRightX = MARGIN_X + CONTENT_WIDTH - colRightW;
  page.drawLine({
    start: { x: colRightX, y: headerBottomY },
    end: { x: colRightX, y: TOP_Y },
    thickness: 1,
    color: BLACK,
  });
  page.drawText('Original', { x: colRightX + 18, y: TOP_Y - 22, size: 8, font: fontBold, color: BLACK });
  page.drawText('Duplicate', { x: colRightX + 18, y: TOP_Y - 36, size: 8, font: fontRegular, color: DARK_GRAY });
  page.drawText('Triplicate', { x: colRightX + 18, y: TOP_Y - 50, size: 8, font: fontRegular, color: DARK_GRAY });
  page.drawText('Page 1 of 1', { x: colRightX + 18, y: TOP_Y - 68, size: 7.5, font: fontRegular, color: DARK_GRAY });

  // Center column: Business Name & Details
  const centerW = CONTENT_WIDTH - colLeftW - colRightW;
  const centerX = MARGIN_X + colLeftW;

  let curY = TOP_Y - 20;
  const dispNameText = fitText(displayName, fontBold, 15, centerW - 16);
  const dispNameW = fontBold.widthOfTextAtSize(dispNameText, 15);
  page.drawText(dispNameText, {
    x: centerX + (centerW - dispNameW) / 2,
    y: curY,
    size: 15,
    font: fontBold,
    color: BLACK,
  });

  if (legalName && legalName !== displayName) {
    curY -= 12;
    const legText = fitText(`(M/s ${legalName})`, fontBold, 8, centerW - 16);
    const legW = fontBold.widthOfTextAtSize(legText, 8);
    page.drawText(legText, { x: centerX + (centerW - legW) / 2, y: curY, size: 8, font: fontBold, color: DARK_GRAY });
  }

  if (headOfficeAddress) {
    curY -= 11;
    const addrText = fitText(`HEAD OFFICE : ${headOfficeAddress}`, fontRegular, 7.5, centerW - 16);
    const addrW = fontRegular.widthOfTextAtSize(addrText, 7.5);
    page.drawText(addrText, { x: centerX + (centerW - addrW) / 2, y: curY, size: 7.5, font: fontRegular, color: DARK_GRAY });
  }

  curY -= 11;
  const contactText = fitText(`PHONE : ${phone || '-'}${email ? `  Email : ${email}` : ''}`, fontRegular, 7.5, centerW - 16);
  const contactW = fontRegular.widthOfTextAtSize(contactText, 7.5);
  page.drawText(contactText, { x: centerX + (centerW - contactW) / 2, y: curY, size: 7.5, font: fontRegular, color: DARK_GRAY });

  curY -= 12;
  const gstinText = `GSTIN  ${gstin || 'Unregistered'}`;
  const gstinW = fontBold.widthOfTextAtSize(gstinText, 8.5);
  page.drawText(gstinText, { x: centerX + (centerW - gstinW) / 2, y: curY, size: 8.5, font: fontBold, color: BLACK });

  // ── 2. Buyer & Meta Block (height ~76 pt) ──
  const buyerBlockHeight = 76;
  const buyerBottomY = headerBottomY - buyerBlockHeight;
  page.drawLine({
    start: { x: MARGIN_X, y: buyerBottomY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: buyerBottomY },
    thickness: 1,
    color: BLACK,
  });

  const buyerW = 275;
  const metaX = MARGIN_X + buyerW;
  page.drawLine({
    start: { x: metaX, y: buyerBottomY },
    end: { x: metaX, y: headerBottomY },
    thickness: 1,
    color: BLACK,
  });

  // Buyer Info (Left)
  let bY = headerBottomY - 14;
  page.drawText(fitText(`M/S,  ${buyerName}`, fontBold, 9.5, buyerW - 16), {
    x: MARGIN_X + 8,
    y: bY,
    size: 9.5,
    font: fontBold,
    color: BLACK,
  });

  bY -= 11;
  if (buyerContactPerson) {
    page.drawText(fitText(`Attn: ${buyerContactPerson}`, fontBold, 8, buyerW - 16), {
      x: MARGIN_X + 8,
      y: bY,
      size: 8,
      font: fontBold,
      color: DARK_GRAY,
    });
    bY -= 10;
  }

  const addrDisp = buyerAddress || 'Address not configured';
  page.drawText(fitText(addrDisp, fontRegular, 8, buyerW - 16), {
    x: MARGIN_X + 8,
    y: bY,
    size: 8,
    font: fontRegular,
    color: DARK_GRAY,
  });

  if (shippingAddress && shippingAddress !== buyerAddress) {
    bY -= 10;
    page.drawText(fitText(`Ship To: ${shippingAddress}`, fontRegular, 7.5, buyerW - 16), {
      x: MARGIN_X + 8,
      y: bY,
      size: 7.5,
      font: fontRegular,
      color: DARK_GRAY,
    });
  }

  bY -= 11;
  page.drawText(fitText(`Phone : ${buyerPhone || '-'}`, fontRegular, 8, buyerW - 16), {
    x: MARGIN_X + 8,
    y: bY,
    size: 8,
    font: fontRegular,
    color: BLACK,
  });

  bY -= 12;
  page.drawText(`GST NO. : ${buyerGstin || 'Unregistered'}`, {
    x: MARGIN_X + 8,
    y: bY,
    size: 8,
    font: fontBold,
    color: BLACK,
  });
  if (buyerStateName || buyerStateCode) {
    const stLabel = `${buyerStateName || ''}${buyerStateCode ? ` - ${buyerStateCode}` : ''}`;
    const stW = fontBold.widthOfTextAtSize(stLabel, 8);
    page.drawText(stLabel, {
      x: metaX - 8 - stW,
      y: bY,
      size: 8,
      font: fontBold,
      color: BLACK,
    });
  }

  // Invoice Meta Table (Right)
  const metaW = CONTENT_WIDTH - buyerW;
  const rowH = buyerBlockHeight / 4; // 19 pt per row
  const metaDividerX = metaX + metaW / 2;

  // Row 1 divider
  page.drawLine({
    start: { x: metaX, y: headerBottomY - rowH },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: headerBottomY - rowH },
    thickness: 0.5,
    color: BLACK,
  });
  // Row 1 vertical mid line
  page.drawLine({
    start: { x: metaDividerX, y: headerBottomY - rowH },
    end: { x: metaDividerX, y: headerBottomY },
    thickness: 0.5,
    color: BLACK,
  });
  page.drawText(`Invoice No :  ${bill.number}`, { x: metaX + 6, y: headerBottomY - 13, size: 8, font: fontBold, color: BLACK });
  page.drawText(`Date :  ${bill.dateText.split(',')[0] || bill.dateText}`, { x: metaDividerX + 6, y: headerBottomY - 13, size: 8, font: fontBold, color: BLACK });

  // Row 2: Place of Supply
  page.drawLine({
    start: { x: metaX, y: headerBottomY - rowH * 2 },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: headerBottomY - rowH * 2 },
    thickness: 0.5,
    color: BLACK,
  });
  const posText = buyerStateName ? `${buyerStateName}${buyerStateCode ? ` (${buyerStateCode})` : ''}` : 'As per Delivery Address';
  page.drawText(`Place of Supply :  ${posText}`, { x: metaX + 6, y: headerBottomY - rowH - 13, size: 8, font: fontRegular, color: BLACK });

  // Row 3: Reverse Charge & Payment Terms
  page.drawLine({
    start: { x: metaX, y: headerBottomY - rowH * 3 },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: headerBottomY - rowH * 3 },
    thickness: 0.5,
    color: BLACK,
  });
  page.drawLine({
    start: { x: metaDividerX, y: headerBottomY - rowH * 3 },
    end: { x: metaDividerX, y: headerBottomY - rowH * 2 },
    thickness: 0.5,
    color: BLACK,
  });
  page.drawText('Reverse Charge : No', { x: metaX + 6, y: headerBottomY - rowH * 2 - 13, size: 8, font: fontRegular, color: BLACK });
  page.drawText(fitText(`Payment Terms :  ${wh.paymentTerms || 'NEFT / RTGS'}`, fontRegular, 8, metaW / 2 - 10), {
    x: metaDividerX + 6,
    y: headerBottomY - rowH * 2 - 13,
    size: 8,
    font: fontRegular,
    color: BLACK,
  });

  // Row 4: Supply Type
  const supplyTypeText = isInterstate ? 'Supply Type :  Inter-State B2B Supply (IGST)' : 'Supply Type :  Intra-State B2B Supply (CGST + SGST)';
  page.drawText(supplyTypeText, { x: metaX + 6, y: headerBottomY - rowH * 3 - 13, size: 8, font: fontBold, color: BLACK });

  // ── 3. Product Items Table ──
  // Columns: SR.NO(28) | DESCRIPTION(192) | HSN CODE(58) | GST RATE(45) | QUANTITY(45) | RATE(60) | PER(36) | AMOUNT(75.28)
  const cols = [
    { label: 'SR.NO', w: 28, align: 'center' },
    { label: 'DESCRIPTION', w: 192, align: 'left' },
    { label: 'HSN CODE', w: 58, align: 'center' },
    { label: 'GST RATE', w: 45, align: 'center' },
    { label: 'QUANTITY', w: 45, align: 'center' },
    { label: 'RATE', w: 60, align: 'right' },
    { label: 'PER', w: 36, align: 'center' },
    { label: 'AMOUNT', w: 75.28, align: 'right' },
  ];

  const tableTopY = buyerBottomY;
  const thHeight = 18;
  const thBottomY = tableTopY - thHeight;

  // Header background fill
  page.drawRectangle({
    x: MARGIN_X,
    y: thBottomY,
    width: CONTENT_WIDTH,
    height: thHeight,
    color: GRAY_BG,
  });
  page.drawLine({
    start: { x: MARGIN_X, y: thBottomY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: thBottomY },
    thickness: 1,
    color: BLACK,
  });

  // Draw table header text
  let curColX = MARGIN_X;
  for (const c of cols) {
    const textW = fontBold.widthOfTextAtSize(c.label, 7.5);
    let tx = curColX + 4;
    if (c.align === 'center') tx = curColX + (c.w - textW) / 2;
    else if (c.align === 'right') tx = curColX + c.w - textW - 4;
    page.drawText(c.label, { x: tx, y: tableTopY - 12, size: 7.5, font: fontBold, color: BLACK });
    curColX += c.w;
  }

  // Draw lines
  let totalQtyMilli = 0;
  let primaryUnit = 'Pcs';
  const itemRowH = 16;
  const minRows = 8;
  const rowCount = Math.max(minRows, bill.lines.length);
  const itemsTableHeight = thHeight + rowCount * itemRowH + 18; // 18 for total row
  const tableBottomY = tableTopY - itemsTableHeight;

  // Draw vertical column separators
  let xAcc = MARGIN_X;
  for (let i = 0; i < cols.length - 1; i++) {
    xAcc += cols[i].w;
    page.drawLine({
      start: { x: xAcc, y: tableBottomY },
      end: { x: xAcc, y: tableTopY },
      thickness: 0.5,
      color: BLACK,
    });
  }

  // Draw line items
  for (let i = 0; i < rowCount; i++) {
    const rowY = thBottomY - (i + 1) * itemRowH;
    const l = bill.lines[i];

    if (l) {
      totalQtyMilli += l.qtyMilli;
      const u = l.unit || 'Pcs';
      if (i === 0) primaryUnit = u;
      const amount = (l.taxableMinor + l.cgstMinor + l.sgstMinor + l.igstMinor) / 100;
      const gstRateStr = `${bpToPct(l.taxRateBp)}%`;

      // SR NO
      const srStr = String(i + 1);
      const srW = fontRegular.widthOfTextAtSize(srStr, 8);
      page.drawText(srStr, { x: MARGIN_X + (cols[0].w - srW) / 2, y: rowY + 5, size: 8, font: fontRegular, color: BLACK });

      // DESCRIPTION
      const descX = MARGIN_X + cols[0].w + 4;
      const descText = fitText(l.name, fontBold, 8, cols[1].w - 8);
      page.drawText(descText, { x: descX, y: rowY + 5, size: 8, font: fontBold, color: BLACK });

      // HSN
      const hsnX = MARGIN_X + cols[0].w + cols[1].w;
      const hsnStr = l.hsn || '-';
      const hsnW = fontRegular.widthOfTextAtSize(hsnStr, 8);
      page.drawText(hsnStr, { x: hsnX + (cols[2].w - hsnW) / 2, y: rowY + 5, size: 8, font: fontRegular, color: BLACK });

      // GST RATE
      const gstX = hsnX + cols[2].w;
      const gstW = fontRegular.widthOfTextAtSize(gstRateStr, 8);
      page.drawText(gstRateStr, { x: gstX + (cols[3].w - gstW) / 2, y: rowY + 5, size: 8, font: fontRegular, color: BLACK });

      // QUANTITY
      const qtyX = gstX + cols[3].w;
      const qtyStr = fmtQty(l.qtyMilli);
      const qtyW = fontRegular.widthOfTextAtSize(qtyStr, 8);
      page.drawText(qtyStr, { x: qtyX + (cols[4].w - qtyW) / 2, y: rowY + 5, size: 8, font: fontRegular, color: BLACK });

      // RATE
      const rateX = qtyX + cols[4].w;
      const rateStr = money(l.priceMinor);
      const rateW = fontRegular.widthOfTextAtSize(rateStr, 8);
      page.drawText(rateStr, { x: rateX + cols[5].w - rateW - 4, y: rowY + 5, size: 8, font: fontRegular, color: BLACK });

      // PER
      const perX = rateX + cols[5].w;
      const perW = fontRegular.widthOfTextAtSize(u, 8);
      page.drawText(u, { x: perX + (cols[6].w - perW) / 2, y: rowY + 5, size: 8, font: fontRegular, color: BLACK });

      // AMOUNT
      const amtX = perX + cols[6].w;
      const amtStr = amount.toFixed(2);
      const amtW = fontRegular.widthOfTextAtSize(amtStr, 8);
      page.drawText(amtStr, { x: amtX + cols[7].w - amtW - 4, y: rowY + 5, size: 8, font: fontRegular, color: BLACK });
    }
  }

  // Items Table Subtotal Row
  const totalRowY = tableBottomY;
  page.drawLine({
    start: { x: MARGIN_X, y: totalRowY + 18 },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: totalRowY + 18 },
    thickness: 1,
    color: BLACK,
  });
  page.drawLine({
    start: { x: MARGIN_X, y: totalRowY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: totalRowY },
    thickness: 1,
    color: BLACK,
  });

  // Total label under HSN
  const totalLblX = MARGIN_X + cols[0].w + cols[1].w + cols[2].w + cols[3].w - 38;
  page.drawText('Total :-', { x: totalLblX, y: totalRowY + 6, size: 8.5, font: fontBold, color: BLACK });

  // Qty total
  const qtyTotX = MARGIN_X + cols[0].w + cols[1].w + cols[2].w + cols[3].w;
  const qtyTotStr = fmtQty(totalQtyMilli);
  const qtyTotW = fontBold.widthOfTextAtSize(qtyTotStr, 8.5);
  page.drawText(qtyTotStr, { x: qtyTotX + (cols[4].w - qtyTotW) / 2, y: totalRowY + 6, size: 8.5, font: fontBold, color: BLACK });

  // Subtotal amount
  const subTotStr = money(t.subtotalMinor);
  const subTotW = fontBold.widthOfTextAtSize(subTotStr, 8.5);
  page.drawText(subTotStr, {
    x: MARGIN_X + CONTENT_WIDTH - subTotW - 4,
    y: totalRowY + 6,
    size: 8.5,
    font: fontBold,
    color: BLACK,
  });

  // ── 4. Words & Totals Block (height ~75 pt) ──
  const totalsBlockHeight = 75;
  const totalsBottomY = tableBottomY - totalsBlockHeight;
  page.drawLine({
    start: { x: MARGIN_X, y: totalsBottomY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: totalsBottomY },
    thickness: 1,
    color: BLACK,
  });

  const wordsColW = 310;
  const totX = MARGIN_X + wordsColW;
  page.drawLine({
    start: { x: totX, y: totalsBottomY },
    end: { x: totX, y: tableBottomY },
    thickness: 1,
    color: BLACK,
  });

  // Words (Left)
  let wY = tableBottomY - 14;
  page.drawText('Total Amount in Words :', { x: MARGIN_X + 8, y: wY, size: 8.5, font: fontBold, color: DARK_GRAY });
  wY -= 13;
  const wordsText = fitText(`Rs. ${moneyInWords(t.totalMinor)} Only`, fontBold, 9.5, wordsColW - 16);
  page.drawText(wordsText, { x: MARGIN_X + 8, y: wY, size: 9.5, font: fontBold, color: BLACK });

  wY -= 14;
  page.drawLine({
    start: { x: MARGIN_X + 8, y: wY + 6 },
    end: { x: totX - 8, y: wY + 6 },
    thickness: 0.5,
    color: LIGHT_BORDER,
  });
  page.drawText(
    fitText(
      'Certified that the particulars given in this tax invoice are true and correct, and the amount indicated',
      fontRegular,
      6.8,
      wordsColW - 16
    ),
    { x: MARGIN_X + 8, y: wY - 4, size: 6.8, font: fontRegular, color: DARK_GRAY }
  );
  page.drawText(
    fitText('represents the price actually charged.', fontRegular, 6.8, wordsColW - 16),
    { x: MARGIN_X + 8, y: wY - 13, size: 6.8, font: fontRegular, color: DARK_GRAY }
  );

  // Totals Table (Right)
  const totW = CONTENT_WIDTH - wordsColW;
  let totRowY = tableBottomY - 13;

  const drawTotalLine = (label: string, valStr: string, isBold = false) => {
    page.drawText(label, { x: totX + 8, y: totRowY, size: 8, font: isBold ? fontBold : fontRegular, color: BLACK });
    const vW = (isBold ? fontBold : fontRegular).widthOfTextAtSize(valStr, 8);
    page.drawText(valStr, { x: MARGIN_X + CONTENT_WIDTH - vW - 8, y: totRowY, size: 8, font: isBold ? fontBold : fontRegular, color: BLACK });
    totRowY -= 12;
  };

  if (t.discountMinor > 0) {
    drawTotalLine('DISCOUNT', `-Rs. ${money(t.discountMinor)}`);
  }
  drawTotalLine('Taxable Amount', money(t.taxableMinor));

  if (isInterstate) {
    drawTotalLine('IGST', money(t.igstMinor));
  } else {
    drawTotalLine('CGST', money(t.cgstMinor));
    drawTotalLine('SGST', money(t.sgstMinor));
  }

  if (t.roundOffMinor !== 0) {
    drawTotalLine('Round Off', `${t.roundOffMinor > 0 ? '+' : ''}${money(t.roundOffMinor)}`);
  }

  // Grand Total Bottom Strip (height 20 pt)
  const grandTotalStripY = totalsBottomY;
  page.drawLine({
    start: { x: totX, y: grandTotalStripY + 20 },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: grandTotalStripY + 20 },
    thickness: 1,
    color: BLACK,
  });

  const grandQtyStr = `Total :-  ${fmtQty(totalQtyMilli)} ${primaryUnit}`;
  page.drawText(grandQtyStr, { x: totX + 8, y: grandTotalStripY + 6, size: 9, font: fontBold, color: BLACK });

  const grandAmtStr = `RS.  ${money(t.totalMinor)}`;
  const grandAmtW = fontBold.widthOfTextAtSize(grandAmtStr, 11);
  page.drawText(grandAmtStr, {
    x: MARGIN_X + CONTENT_WIDTH - grandAmtW - 8,
    y: grandTotalStripY + 6,
    size: 11,
    font: fontBold,
    color: BLACK,
  });

  // ── 5. HSN Summary Table (height ~46 pt) ──
  const hsnBlockHeight = 46;
  const hsnBottomY = totalsBottomY - hsnBlockHeight;
  page.drawLine({
    start: { x: MARGIN_X, y: hsnBottomY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: hsnBottomY },
    thickness: 1,
    color: BLACK,
  });

  // Group by HSN
  const hsnMap = new Map<string, { hsn: string; qtyMilli: number; taxableMinor: number; taxRateBp: number; taxMinor: number }>();
  for (const l of bill.lines) {
    const code = l.hsn || 'NON-GST';
    const entry = hsnMap.get(code) || { hsn: code, qtyMilli: 0, taxableMinor: 0, taxRateBp: l.taxRateBp, taxMinor: 0 };
    entry.qtyMilli += l.qtyMilli;
    entry.taxableMinor += l.taxableMinor;
    entry.taxMinor += l.cgstMinor + l.sgstMinor + l.igstMinor;
    hsnMap.set(code, entry);
  }

  const hsnCols = [
    { label: 'HSN CODE', w: 110, align: 'center' },
    { label: 'Quantity', w: 75, align: 'center' },
    { label: 'Taxable Amount', w: 115, align: 'right' },
    { label: isInterstate ? 'IGST Rate' : 'GST Rate', w: 85, align: 'center' },
    { label: 'Tax Amount', w: 154.28, align: 'right' },
  ];

  // HSN Table Header
  const hsnThY = totalsBottomY - 14;
  page.drawRectangle({
    x: MARGIN_X,
    y: hsnThY,
    width: CONTENT_WIDTH,
    height: 14,
    color: GRAY_BG,
  });
  page.drawLine({
    start: { x: MARGIN_X, y: hsnThY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: hsnThY },
    thickness: 0.5,
    color: BLACK,
  });

  let hX = MARGIN_X;
  for (const c of hsnCols) {
    const tW = fontBold.widthOfTextAtSize(c.label, 7);
    let tx = hX + 4;
    if (c.align === 'center') tx = hX + (c.w - tW) / 2;
    else if (c.align === 'right') tx = hX + c.w - tW - 6;
    page.drawText(c.label, { x: tx, y: totalsBottomY - 10, size: 7, font: fontBold, color: BLACK });
    hX += c.w;
  }

  // Draw HSN rows (first 1-2 rows)
  let curHsnY = hsnThY - 12;
  for (const h of hsnMap.values()) {
    page.drawText(h.hsn, {
      x: MARGIN_X + (hsnCols[0].w - fontRegular.widthOfTextAtSize(h.hsn, 7.5)) / 2,
      y: curHsnY,
      size: 7.5,
      font: fontRegular,
      color: BLACK,
    });
    const qStr = fmtQty(h.qtyMilli);
    page.drawText(qStr, {
      x: MARGIN_X + hsnCols[0].w + (hsnCols[1].w - fontRegular.widthOfTextAtSize(qStr, 7.5)) / 2,
      y: curHsnY,
      size: 7.5,
      font: fontRegular,
      color: BLACK,
    });
    const taxAmtStr = money(h.taxableMinor);
    const taxAmtW = fontRegular.widthOfTextAtSize(taxAmtStr, 7.5);
    page.drawText(taxAmtStr, {
      x: MARGIN_X + hsnCols[0].w + hsnCols[1].w + hsnCols[2].w - taxAmtW - 6,
      y: curHsnY,
      size: 7.5,
      font: fontRegular,
      color: BLACK,
    });
    const rateStr = `${bpToPct(h.taxRateBp)}%`;
    const rateW = fontRegular.widthOfTextAtSize(rateStr, 7.5);
    page.drawText(rateStr, {
      x: MARGIN_X + hsnCols[0].w + hsnCols[1].w + hsnCols[2].w + (hsnCols[3].w - rateW) / 2,
      y: curHsnY,
      size: 7.5,
      font: fontRegular,
      color: BLACK,
    });
    const taxValStr = money(h.taxMinor);
    const taxValW = fontRegular.widthOfTextAtSize(taxValStr, 7.5);
    page.drawText(taxValStr, {
      x: MARGIN_X + CONTENT_WIDTH - taxValW - 6,
      y: curHsnY,
      size: 7.5,
      font: fontRegular,
      color: BLACK,
    });
    curHsnY -= 11;
    break; // Top row
  }

  // HSN Total row
  page.drawLine({
    start: { x: MARGIN_X, y: hsnBottomY + 12 },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: hsnBottomY + 12 },
    thickness: 0.5,
    color: BLACK,
  });
  page.drawText('Total :', { x: MARGIN_X + hsnCols[0].w - 32, y: hsnBottomY + 3.5, size: 7.5, font: fontBold, color: BLACK });
  const totHsnQty = fmtQty(totalQtyMilli);
  page.drawText(totHsnQty, {
    x: MARGIN_X + hsnCols[0].w + (hsnCols[1].w - fontBold.widthOfTextAtSize(totHsnQty, 7.5)) / 2,
    y: hsnBottomY + 3.5,
    size: 7.5,
    font: fontBold,
    color: BLACK,
  });
  const totTaxableStr = money(t.taxableMinor);
  page.drawText(totTaxableStr, {
    x: MARGIN_X + hsnCols[0].w + hsnCols[1].w + hsnCols[2].w - fontBold.widthOfTextAtSize(totTaxableStr, 7.5) - 6,
    y: hsnBottomY + 3.5,
    size: 7.5,
    font: fontBold,
    color: BLACK,
  });
  const totTaxStr = money(t.cgstMinor + t.sgstMinor + t.igstMinor);
  page.drawText(totTaxStr, {
    x: MARGIN_X + CONTENT_WIDTH - fontBold.widthOfTextAtSize(totTaxStr, 7.5) - 6,
    y: hsnBottomY + 3.5,
    size: 7.5,
    font: fontBold,
    color: BLACK,
  });

  // HSN vertical column dividers
  let hsnColAcc = MARGIN_X;
  for (let i = 0; i < hsnCols.length - 1; i++) {
    hsnColAcc += hsnCols[i].w;
    page.drawLine({
      start: { x: hsnColAcc, y: hsnBottomY },
      end: { x: hsnColAcc, y: totalsBottomY },
      thickness: 0.5,
      color: BLACK,
    });
  }

  // ── 6. Footer Terms & Signatures Block ──
  const footerTermsW = 310;
  const termsList = [
    "(1) Payments to be made by payee's A/c. Cheque, Draft or NEFT/RTGS.",
    '(2) Goods once sold and/or delivered will in no circumstances be taken back.',
    '(3) Any complaint for goods should be made within 7 days.',
    '(4) Interest @ 24% per annum will be charged after due date of the bill.',
    '(5) Subject to Chennai Jurisdiction.',
  ];

  page.drawText('TERMS & CONDITION -:', {
    x: MARGIN_X + 8,
    y: hsnBottomY - 12,
    size: 7,
    font: fontBold,
    color: BLACK,
  });

  let termY = hsnBottomY - 21;
  for (const term of termsList) {
    page.drawText(fitText(term, fontRegular, 6.2, footerTermsW - 16), {
      x: MARGIN_X + 8,
      y: termY,
      size: 6.2,
      font: fontRegular,
      color: DARK_GRAY,
    });
    termY -= 8;
  }

  page.drawText("Receiver's Signature", {
    x: MARGIN_X + 8,
    y: BOTTOM_Y + 8,
    size: 8,
    font: fontBold,
    color: BLACK,
  });

  // E. & O. E. (Center)
  page.drawText('E. & O. E.', {
    x: MARGIN_X + 325,
    y: BOTTOM_Y + 8,
    size: 8.5,
    font: fontBold,
    color: DARK_GRAY,
  });

  // Authorised Signatory (Right)
  const sigForText = fitText(`For -: ${displayName}`, fontBold, 9.5, 170);
  const sigForW = fontBold.widthOfTextAtSize(sigForText, 9.5);
  page.drawText(sigForText, {
    x: MARGIN_X + CONTENT_WIDTH - sigForW - 12,
    y: hsnBottomY - 14,
    size: 9.5,
    font: fontBold,
    color: BLACK,
  });

  const sigAuthText = 'Authorised Signatory';
  const sigAuthW = fontBold.widthOfTextAtSize(sigAuthText, 8.5);
  page.drawText(sigAuthText, {
    x: MARGIN_X + CONTENT_WIDTH - sigAuthW - 12,
    y: BOTTOM_Y + 8,
    size: 8.5,
    font: fontBold,
    color: BLACK,
  });

  const pdfBytes = await doc.save();
  return Buffer.from(pdfBytes);
}

/**
 * Generate a Pharmacy Thermal Receipt PDF (dynamic height black-and-white slip).
 */
export async function generateRetailInvoicePdf(bill: PrintableBill): Promise<Buffer> {
  const doc = await PDFDocument.create();

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const t = bill.totals;
  const shopName = cleanAscii(bill.shop.name || 'Pharmacy').toUpperCase();
  const address = cleanAscii(bill.shop.address || '');
  const phone = cleanAscii(bill.shop.phone || '');
  const email = cleanAscii(bill.shop.email || '');
  const drugLic = cleanAscii(bill.shop.drugLicenceNo || '');
  const gstin = cleanAscii(bill.shop.gstin || '');

  const isCn = bill.kind === 'credit_note';
  const totalTax = (t.cgstMinor || 0) + (t.sgstMinor || 0) + (t.igstMinor || 0);
  const badgeText = isCn ? 'CREDIT NOTE' : (bill.shop.gstEnabled !== false && (totalTax > 0 || gstin) ? 'TAX INVOICE' : 'BILL OF SUPPLY');
  const counterField = bill.customFields?.find((f) => f.label.toLowerCase().includes('counter'));
  const posCounter = cleanAscii(bill.counterName || counterField?.value || '-');

  const receiptW = 280;
  const padX = 10;
  const leftX = padX;
  const rightX = receiptW - padX;

  const addrLines = address ? wrapText(address, fontRegular, 7.5, receiptW - 24) : [];

  const contactParts: string[] = [];
  if (phone) contactParts.push(`Ph: ${phone}`);
  if (email) contactParts.push(email);
  const contactText = contactParts.join(' | ');

  const regParts: string[] = [];
  if (drugLic) regParts.push(`DL: ${drugLic}`);
  if (bill.shop.gstEnabled !== false && gstin) regParts.push(`GSTIN: ${gstin}`);
  const regText = regParts.join(' | ');

  const rawCustName = cleanAscii(bill.customer?.name || '');
  const rxMatch = rawCustName.match(/\[Prescribed by:\s*([^\]]+)\]/i);
  const cleanCustName = rawCustName.replace(/\s*\[Prescribed by:[^\]]*\]/gi, '').trim();
  const custGender = cleanAscii(bill.customer?.gender || '');
  const custPhone = cleanAscii(bill.customer?.phone || '');
  const custAddress = cleanAscii(bill.customer?.address || '');
  const doctorName = cleanAscii(bill.customer?.doctorName || (rxMatch ? rxMatch[1].trim() : '') || '');
  const rxNo = cleanAscii(bill.customer?.prescriptionNo || '');
  const patientLabel = cleanCustName
    ? `${cleanCustName}${custGender ? ` (${custGender.toUpperCase()})` : ''}`
    : (custPhone ? 'Walk-in Patient' : '-');

  interface PreparedLine {
    line1: string;
    line2: string;
    metaText: string;
    qtyStr: string;
    rateStr: string;
    amtStr: string;
  }
  const preparedLines: PreparedLine[] = [];
  for (const l of bill.lines) {
    const rawName = cleanAscii(l.name || 'Medicine');
    const nameLines = wrapText(rawName, fontRegular, 8, 125);
    const line1 = nameLines[0] || rawName;
    const line2 = nameLines.slice(1).join(' ');
    const meta: string[] = [];
    if (l.pack || l.unit) meta.push(`Pk:${cleanAscii(l.pack || l.unit || '')}`);
    if (l.batchNo) meta.push(`B:${cleanAscii(l.batchNo)}`);
    if (l.expiry) meta.push(`Exp:${cleanAscii(l.expiry)}`);
    if (l.discountMinor > 0) meta.push(`Dis:-Rs.${money(l.discountMinor)}`);
    const qtyStr = fmtQty(l.qtyMilli);
    const rateStr = money(l.priceMinor);
    const amtStr = money(l.totalMinor);
    preparedLines.push({ line1, line2, metaText: meta.join(' | '), qtyStr, rateStr, amtStr });
  }

  const totalQty = bill.lines.reduce((acc, l) => acc + (l.qtyMilli / 1000), 0);

  let h = 20;
  h += 15;
  h += addrLines.length * 10;
  if (contactText) h += 11;
  if (regText) h += 11;
  h += 10;
  h += 16; // Badge
  h += 12; // Invoice No & Date
  h += 11; // POS / Counter
  h += 12; // Patient & Phone
  if (custAddress) h += 10;
  if (doctorName || rxNo) h += 11;
  h += 10;
  h += 14 + 7; // Table header
  for (const pl of preparedLines) {
    h += 13;
    if (pl.line2) h += 10;
    if (pl.metaText) h += 9;
  }
  h += 10 + 12 + 8; // Summary
  h += 11; // Subtotal
  if (t.discountMinor > 0) h += 11;
  if (bill.shop.gstEnabled !== false && totalTax > 0) h += 11;
  if (t.roundOffMinor !== 0) h += 11;
  h += 9 + 18; // To Pay
  if (bill.payments && bill.payments.length > 0) h += 12;
  if (bill.tender && bill.tender.changeReturnedMinor > 0) h += 11;
  h += 24; // Paid/Due & Status
  h += 32; // Footer

  const pageHeight = Math.ceil(h);
  const page = doc.addPage([receiptW, pageHeight]);

  page.drawRectangle({
    x: 4,
    y: 4,
    width: receiptW - 8,
    height: pageHeight - 8,
    borderColor: BLACK,
    borderWidth: 1,
  });

  let ry = pageHeight - 20;
  const shopNameW = fontBold.widthOfTextAtSize(shopName, 12);
  if (shopNameW > receiptW - 24) {
    drawCenterText(page, fitText(shopName, fontBold, 10.5, receiptW - 24), fontBold, 10.5, receiptW / 2, ry, BLACK);
  } else {
    drawCenterText(page, shopName, fontBold, 12, receiptW / 2, ry, BLACK);
  }
  ry -= 13;

  for (const aLine of addrLines) {
    drawCenterText(page, aLine, fontRegular, 7.5, receiptW / 2, ry, DARK_GRAY);
    ry -= 10;
  }
  if (contactText) {
    drawCenterText(page, fitText(contactText, fontRegular, 7.2, receiptW - 20), fontRegular, 7.2, receiptW / 2, ry, DARK_GRAY);
    ry -= 10;
  }
  if (regText) {
    drawCenterText(page, fitText(regText, fontBold, 7.2, receiptW - 20), fontBold, 7.2, receiptW / 2, ry, BLACK);
    ry -= 11;
  }

  page.drawLine({ start: { x: leftX, y: ry }, end: { x: rightX, y: ry }, thickness: 0.5, color: BLACK });
  ry -= 12;

  const bTextW = fontBold.widthOfTextAtSize(badgeText, 8);
  const bBoxW = bTextW + 16;
  page.drawRectangle({
    x: (receiptW - bBoxW) / 2,
    y: ry - 2,
    width: bBoxW,
    height: 12,
    borderColor: BLACK,
    borderWidth: 0.75,
  });
  drawCenterText(page, badgeText, fontBold, 8, receiptW / 2, ry + 1.5, BLACK);
  ry -= 14;

  page.drawText(`Invoice No: ${bill.number}`, { x: leftX, y: ry, size: 8, font: fontBold, color: BLACK });
  drawRightText(page, cleanAscii(bill.dateText), fontRegular, 7.5, rightX, ry, BLACK);
  ry -= 11;

  page.drawText(`POS: ${posCounter}`, { x: leftX, y: ry, size: 7.5, font: fontRegular, color: DARK_GRAY });
  if (bill.linkedNumber) {
    drawRightText(page, `Against: #${cleanAscii(bill.linkedNumber)}`, fontRegular, 7.5, rightX, ry, DARK_GRAY);
  }
  ry -= 11;

  page.drawText(fitText(`Patient: ${patientLabel}`, fontBold, 7.5, 165), { x: leftX, y: ry, size: 7.5, font: fontBold, color: BLACK });
  if (custPhone) drawRightText(page, custPhone, fontRegular, 7.5, rightX, ry, BLACK);
  ry -= 11;

  if (custAddress) {
    page.drawText(fitText(`Addr: ${custAddress}`, fontRegular, 7, rightX - leftX), { x: leftX, y: ry, size: 7, font: fontRegular, color: DARK_GRAY });
    ry -= 10;
  }
  if (doctorName || rxNo) {
    page.drawText(fitText(`Doctor: ${doctorName || '-'}`, fontRegular, 7.2, 165), { x: leftX, y: ry, size: 7.2, font: fontRegular, color: DARK_GRAY });
    if (rxNo) drawRightText(page, `Rx: ${rxNo}`, fontRegular, 7.2, rightX, ry, DARK_GRAY);
    ry -= 11;
  }

  page.drawLine({ start: { x: leftX, y: ry }, end: { x: rightX, y: ry }, thickness: 0.5, color: BLACK });
  ry -= 11;

  page.drawText('DESCRIPTION', { x: leftX, y: ry, size: 7.5, font: fontBold, color: BLACK });
  page.drawText('QTY', { x: 142, y: ry, size: 7.5, font: fontBold, color: BLACK });
  drawRightText(page, 'RATE', fontBold, 7.5, 215, ry, BLACK);
  drawRightText(page, 'AMT', fontBold, 7.5, rightX, ry, BLACK);
  ry -= 4;
  page.drawLine({ start: { x: leftX, y: ry }, end: { x: rightX, y: ry }, thickness: 0.5, color: BLACK });
  ry -= 11;

  for (const pl of preparedLines) {
    page.drawText(pl.line1, { x: leftX, y: ry, size: 7.5, font: fontRegular, color: BLACK });
    page.drawText(pl.qtyStr, { x: 142, y: ry, size: 7.5, font: fontRegular, color: BLACK });
    drawRightText(page, pl.rateStr, fontRegular, 7.5, 215, ry, BLACK);
    drawRightText(page, pl.amtStr, fontRegular, 7.5, rightX, ry, BLACK);
    ry -= 10;

    if (pl.line2) {
      page.drawText(pl.line2, { x: leftX + 4, y: ry, size: 7, font: fontRegular, color: DARK_GRAY });
      ry -= 9;
    }
    if (pl.metaText) {
      page.drawText(fitText(pl.metaText, fontRegular, 6.5, rightX - leftX - 4), { x: leftX + 4, y: ry, size: 6.5, font: fontRegular, color: DARK_GRAY });
      ry -= 8;
    }
    ry -= 2;
  }

  page.drawLine({ start: { x: leftX, y: ry }, end: { x: rightX, y: ry }, thickness: 0.5, color: BLACK });
  ry -= 11;

  const qtyStr = totalQty % 1 === 0 ? totalQty.toFixed(0) : totalQty.toFixed(2);
  page.drawText(`Products: ${bill.lines.length}`, { x: leftX, y: ry, size: 7.5, font: fontRegular, color: BLACK });
  drawRightText(page, `Total Qty: ${qtyStr}`, fontRegular, 7.5, rightX, ry, BLACK);
  ry -= 4;
  page.drawLine({ start: { x: leftX, y: ry }, end: { x: rightX, y: ry }, thickness: 0.5, color: BLACK });
  ry -= 11;

  page.drawText('Subtotal', { x: leftX, y: ry, size: 7.5, font: fontRegular, color: BLACK });
  drawRightText(page, money(t.subtotalMinor), fontRegular, 7.5, rightX, ry, BLACK);
  ry -= 11;

  if (t.discountMinor > 0) {
    page.drawText('Discount', { x: leftX, y: ry, size: 7.5, font: fontRegular, color: BLACK });
    drawRightText(page, `-Rs. ${money(t.discountMinor)}`, fontRegular, 7.5, rightX, ry, BLACK);
    ry -= 11;
  }
  if (bill.shop.gstEnabled !== false && totalTax > 0) {
    page.drawText('Tax (GST)', { x: leftX, y: ry, size: 7.5, font: fontRegular, color: BLACK });
    drawRightText(page, money(totalTax), fontRegular, 7.5, rightX, ry, BLACK);
    ry -= 11;
  }
  if (t.roundOffMinor !== 0) {
    const sign = t.roundOffMinor > 0 ? '+' : '-';
    page.drawText('Round Off', { x: leftX, y: ry, size: 7.5, font: fontRegular, color: BLACK });
    drawRightText(page, `${sign}Rs. ${money(Math.abs(t.roundOffMinor))}`, fontRegular, 7.5, rightX, ry, BLACK);
    ry -= 11;
  }

  ry += 2;
  page.drawLine({ start: { x: leftX, y: ry }, end: { x: rightX, y: ry }, thickness: 1.2, color: BLACK });
  ry -= 13;

  page.drawText('TO PAY', { x: leftX, y: ry, size: 10, font: fontBold, color: BLACK });
  drawRightText(page, `Rs. ${money(t.totalMinor)}`, fontBold, 11, rightX, ry, BLACK);
  ry -= 14;

  if (bill.payments && bill.payments.length > 0) {
    const payStr = bill.payments.map((p) => `${cleanAscii(p.method).toUpperCase()}: Rs. ${money(p.amountMinor)}`).join(' | ');
    page.drawText(fitText(payStr, fontRegular, 7.5, receiptW - 20), { x: leftX, y: ry, size: 7.5, font: fontRegular, color: DARK_GRAY });
    ry -= 11;
  }
  if (bill.tender && bill.tender.changeReturnedMinor > 0) {
    page.drawText(`Change Returned: Rs. ${money(bill.tender.changeReturnedMinor)}`, { x: leftX, y: ry, size: 7.5, font: fontBold, color: BLACK });
    ry -= 11;
  }

  page.drawText('Paid / Due', { x: leftX, y: ry, size: 7.5, font: fontRegular, color: BLACK });
  drawRightText(page, `Rs. ${money(t.paidMinor)} / Rs. ${money(t.balanceMinor)}`, fontBold, 7.5, rightX, ry, BLACK);
  ry -= 11;

  const statusText = bill.totals.paymentStatus
    ? cleanAscii(bill.totals.paymentStatus).toUpperCase()
    : (t.balanceMinor <= 0 ? 'PAID' : (t.paidMinor > 0 ? 'PARTIAL' : 'UNPAID'));
  page.drawText(`Status: ${statusText}`, { x: leftX, y: ry, size: 8, font: fontBold, color: BLACK });
  ry -= 12;

  page.drawLine({ start: { x: leftX, y: ry }, end: { x: rightX, y: ry }, thickness: 0.5, color: BLACK });
  ry -= 11;

  drawCenterText(page, 'Thank you. Get well soon.', fontRegular, 8, receiptW / 2, ry, DARK_GRAY);
  ry -= 10;
  drawCenterText(page, 'E. & O. E.', fontRegular, 6.5, receiptW / 2, ry, DARK_GRAY);

  const pdfBytes = await doc.save();
  return Buffer.from(pdfBytes);
}

/**
 * Generate a Pharmacy A4 Invoice PDF matching the clean bordered pharmacy reference layout.
 */
export async function generatePharmacyA4InvoicePdf(bill: PrintableBill, paper?: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const t = bill.totals;
  const totalTax = (t.cgstMinor || 0) + (t.sgstMinor || 0) + (t.igstMinor || 0);
  const docType = bill.kind === 'credit_note'
    ? 'CREDIT NOTE'
    : (bill.shop.gstEnabled !== false && (totalTax > 0 || bill.shop.gstin) ? 'TAX INVOICE' : 'BILL OF SUPPLY');

  const rawCust = cleanAscii(bill.customer?.name || '');
  const rxMatch = rawCust.match(/\[Prescribed by:\s*([^\]]+)\]/i);
  const cleanCust = rawCust.replace(/\s*\[Prescribed by:[^\]]*\]/gi, '').trim();
  const custGender = cleanAscii(bill.customer?.gender || '');
  const patientLabel = cleanCust
    ? `${cleanCust}${custGender ? ` ( ${custGender.toUpperCase()} )` : ''}`
    : (bill.customer?.phone ? 'Walk-in Patient' : '-');
  const doctorName = cleanAscii(bill.customer?.doctorName || (rxMatch ? rxMatch[1].trim() : '') || '-');
  const rxNo = cleanAscii(bill.customer?.prescriptionNo || '');
  const patientAddr = cleanAscii(bill.customer?.address || '-');
  const patientPhone = cleanAscii(bill.customer?.phone || '-');
  const counterField = bill.customFields?.find((f) => f.label.toLowerCase().includes('counter'));
  const posText = cleanAscii([bill.counterName || counterField?.value || '', bill.placeState || ''].filter(Boolean).join(' - '));

  const cols = [
    { label: '', w: 16, align: 'center' },
    { label: 'DESCRIPTION', w: 98, align: 'left' },
    { label: 'PACK', w: 30, align: 'left' },
    { label: 'COMP', w: 42, align: 'left' },
    { label: 'SCH', w: 22, align: 'center' },
    { label: 'RACK', w: 28, align: 'left' },
    { label: 'HSN', w: 38, align: 'right' },
    { label: 'BATCH', w: 46, align: 'left' },
    { label: 'EXP', w: 32, align: 'center' },
    { label: 'QTY', w: 24, align: 'center' },
    { label: 'MRP', w: 40, align: 'right' },
    { label: 'RATE', w: 40, align: 'right' },
    { label: 'DIS %', w: 32, align: 'right' },
    { label: 'AMT', w: 51.28, align: 'right' },
  ];

  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const headerH = 86;
  const bottomBoxH = 128;
  const footerStripH = 18;
  const minItemAreaH = paper === 'a5' ? Math.max(112, bill.lines.length * 12 + 12) : Math.max(150, bill.lines.length * 12 + 12);
  const boxH = Math.min(CONTENT_HEIGHT, headerH + 16 + minItemAreaH + bottomBoxH + footerStripH);
  const boxBottomY = Math.max(BOTTOM_Y, TOP_Y - boxH);

  // Shaded fills (#EDEDED) matching pharmacy reference design
  const c1W = 86;
  const c2W = 225;
  const c3X = MARGIN_X + c1W + c2W;
  const c3W = CONTENT_WIDTH - c1W - c2W;
  const headerBotY = TOP_Y - headerH;
  const thY = headerBotY - 16;

  page.drawRectangle({ x: MARGIN_X, y: TOP_Y - 18, width: c1W, height: 18, color: SHADED_GRAY });
  page.drawRectangle({ x: c3X, y: TOP_Y - 18, width: c3W, height: 18, color: SHADED_GRAY });
  page.drawRectangle({ x: MARGIN_X, y: thY, width: CONTENT_WIDTH, height: 16, color: SHADED_GRAY });

  // Outer border
  page.drawRectangle({ x: MARGIN_X, y: boxBottomY, width: CONTENT_WIDTH, height: TOP_Y - boxBottomY, borderColor: BLACK, borderWidth: 1.2 });

  // ── Header ──
  page.drawLine({ start: { x: MARGIN_X, y: headerBotY }, end: { x: MARGIN_X + CONTENT_WIDTH, y: headerBotY }, thickness: 1, color: BLACK });
  page.drawLine({ start: { x: MARGIN_X + c1W, y: headerBotY }, end: { x: MARGIN_X + c1W, y: TOP_Y }, thickness: 0.75, color: BLACK });
  page.drawLine({ start: { x: c3X, y: headerBotY }, end: { x: c3X, y: TOP_Y }, thickness: 0.75, color: BLACK });

  // Col 1: Doc Type + Cross Icon
  page.drawLine({ start: { x: MARGIN_X, y: TOP_Y - 18 }, end: { x: MARGIN_X + c1W, y: TOP_Y - 18 }, thickness: 0.75, color: BLACK });
  drawCenterText(page, docType, fontBold, 8, MARGIN_X + c1W / 2, TOP_Y - 12, BLACK);
  page.drawRectangle({ x: MARGIN_X + 27, y: headerBotY + 18, width: 32, height: 32, borderColor: BLACK, borderWidth: 1 });
  page.drawRectangle({ x: MARGIN_X + 40, y: headerBotY + 24, width: 6, height: 20, color: BLACK });
  page.drawRectangle({ x: MARGIN_X + 33, y: headerBotY + 31, width: 20, height: 6, color: BLACK });

  // Col 2: Pharmacy Details
  const sX = MARGIN_X + c1W + 6;
  page.drawText(fitText(cleanAscii(bill.shop.name || 'PHARMACY').toUpperCase(), fontBold, 10, c2W - 12), { x: sX, y: TOP_Y - 13, size: 10, font: fontBold, color: BLACK });
  const addrWrap = wrapText(cleanAscii(bill.shop.address || '-'), fontRegular, 7, c2W - 12).slice(0, 2);
  let sy = TOP_Y - 23;
  for (const al of addrWrap) {
    page.drawText(al, { x: sX, y: sy, size: 7, font: fontRegular, color: DARK_GRAY });
    sy -= 8.5;
  }
  const shopMetaRows: [string, string][] = [
    ['CONTACT', cleanAscii(bill.shop.phone || '-')],
    ['DRUG LIC', cleanAscii(bill.shop.drugLicenceNo || bill.shop.drugLicenseNo || '-')],
    ['GST NO', cleanAscii(bill.shop.gstin || '-')],
  ];
  let my = headerBotY + (shopMetaRows.length - 1) * 9.5 + 8;
  for (const [k, v] of shopMetaRows) {
    page.drawText(k, { x: sX, y: my, size: 6.8, font: fontRegular, color: DARK_GRAY });
    page.drawText(fitText(v, fontBold, 7, c2W - 56), { x: sX + 44, y: my, size: 7, font: fontBold, color: BLACK });
    my -= 10.5;
  }

  // Col 3: Invoice + Patient
  page.drawLine({ start: { x: c3X, y: TOP_Y - 18 }, end: { x: MARGIN_X + CONTENT_WIDTH, y: TOP_Y - 18 }, thickness: 0.75, color: BLACK });
  page.drawText(fitText(cleanAscii(bill.number), fontBold, 9.5, 115), { x: c3X + 6, y: TOP_Y - 12.5, size: 9.5, font: fontBold, color: BLACK });
  drawRightText(page, fitText(cleanAscii(bill.dateText), fontRegular, 8, c3W - 115), fontRegular, 8, MARGIN_X + CONTENT_WIDTH - 6, TOP_Y - 12, BLACK);

  const pRows: [string, string][] = [
    ['PATIENT', patientLabel],
    ['CONTACT', `${patientPhone}${posText ? `   POS: ${posText}` : ''}`],
  ];
  let py = TOP_Y - 34;
  for (const [k, v] of pRows) {
    page.drawText(k, { x: c3X + 6, y: py, size: 7, font: fontRegular, color: DARK_GRAY });
    page.drawText(fitText(v, fontBold, 7.5, c3W - 58), { x: c3X + 50, y: py, size: 7.5, font: fontBold, color: BLACK });
    py -= 16;
  }

  // ── Table Header ──
  page.drawLine({ start: { x: MARGIN_X, y: thY }, end: { x: MARGIN_X + CONTENT_WIDTH, y: thY }, thickness: 1, color: BLACK });
  let tx = MARGIN_X;
  for (const col of cols) {
    if (col.label) {
      const lw = fontBold.widthOfTextAtSize(col.label, 6.5);
      const cx = col.align === 'center' ? tx + (col.w - lw) / 2 : col.align === 'right' ? tx + col.w - lw - 2 : tx + 2;
      page.drawText(col.label, { x: cx, y: headerBotY - 11, size: 6.5, font: fontBold, color: BLACK });
    }
    tx += col.w;
  }

  const tableBotY = boxBottomY + footerStripH + bottomBoxH;

  let curY = thY - 12;
  let totalQty = 0;
  bill.lines.forEach((l, idx) => {
    totalQty += l.qtyMilli / 1000;
    if (curY < tableBotY + 8) return;
    const lineMrp = (l.mrpMinor && l.mrpMinor > 0) ? l.mrpMinor : l.priceMinor;
    const gross = Math.round((l.priceMinor * l.qtyMilli) / 1000);
    const disPct = l.discountMinor > 0 && gross > 0
      ? `${((l.discountMinor / gross) * 100).toFixed(1).replace(/\.0$/, '')}%`
      : '-';

    const vals = [
      String(idx + 1),
      cleanAscii(l.name || ''),
      cleanAscii(l.pack || l.unit || '-'),
      cleanAscii(l.company || '-'),
      cleanAscii(l.schedule || '-'),
      cleanAscii(l.rack || '-'),
      cleanAscii(l.hsn || '-'),
      cleanAscii(l.batchNo || '-'),
      cleanAscii(l.expiry || '-'),
      fmtQty(l.qtyMilli),
      money(lineMrp),
      money(l.priceMinor),
      disPct,
      money(l.totalMinor),
    ];

    let rx = MARGIN_X;
    vals.forEach((val, ci) => {
      const col = cols[ci];
      const txt = fitText(val, fontRegular, 6.8, col.w - 4);
      const tw = fontRegular.widthOfTextAtSize(txt, 6.8);
      const px = col.align === 'center' ? rx + (col.w - tw) / 2 : col.align === 'right' ? rx + col.w - tw - 2 : rx + 2;
      page.drawText(txt, { x: px, y: curY, size: 6.8, font: fontRegular, color: BLACK });
      rx += col.w;
    });
    curY -= 12;
  });

  // Table vertical grid lines
  let gx = MARGIN_X;
  for (let i = 0; i < cols.length - 1; i++) {
    gx += cols[i].w;
    page.drawLine({ start: { x: gx, y: tableBotY }, end: { x: gx, y: headerBotY }, thickness: 0.5, color: BLACK });
  }

  // ── Bottom Summary Grid ──
  const footerTopY = boxBottomY + footerStripH;
  page.drawLine({ start: { x: MARGIN_X, y: tableBotY }, end: { x: MARGIN_X + CONTENT_WIDTH, y: tableBotY }, thickness: 1, color: BLACK });
  page.drawLine({ start: { x: MARGIN_X, y: footerTopY }, end: { x: MARGIN_X + CONTENT_WIDTH, y: footerTopY }, thickness: 1, color: BLACK });

  const b1W = 166;
  const b2W = 166;
  const b3W = 76;
  const b1X = MARGIN_X + b1W;
  const b2X = b1X + b2W;
  const b3X = b2X + b3W;
  page.drawLine({ start: { x: b1X, y: footerTopY }, end: { x: b1X, y: tableBotY }, thickness: 0.75, color: BLACK });
  page.drawLine({ start: { x: b2X, y: footerTopY }, end: { x: b2X, y: tableBotY }, thickness: 0.75, color: BLACK });
  page.drawLine({ start: { x: b3X, y: footerTopY }, end: { x: b3X, y: tableBotY }, thickness: 0.75, color: BLACK });

  // Col 1: Remarks & qty
  page.drawText('REMARKS', { x: MARGIN_X + 6, y: tableBotY - 12, size: 7.5, font: fontBold, color: BLACK });
  drawRightText(page, 'E&OE', fontBold, 7.5, b1X - 6, tableBotY - 12, BLACK);
  const remLines = wrapText(cleanAscii(bill.remarks || bill.note || '-'), fontRegular, 7.2, b1W - 12).slice(0, 4);
  remLines.forEach((rl, idx) => {
    page.drawText(rl, { x: MARGIN_X + 6, y: tableBotY - 25 - idx * 9, size: 7.2, font: fontRegular, color: BLACK });
  });
  const totQtyTxt = totalQty % 1 === 0 ? String(totalQty) : totalQty.toFixed(2);
  page.drawText(`PRODUCTS: ${bill.lines.length}, TOTAL QTY: ${totQtyTxt}`, { x: MARGIN_X + 6, y: footerTopY + 7, size: 7.2, font: fontBold, color: BLACK });

  // Col 2: Scan to Pay UPI QR only (when UPI ID is configured)
  const bd = bill.shop.bankDetails;
  const upiVal = cleanAscii(bd?.upiId || bill.shop.upiId || '');
  if (upiVal) {
    try {
      const mat = qrMatrix(upiUri({ vpa: upiVal, name: cleanAscii(bill.shop.name || 'Pharmacy'), amountMinor: t.totalMinor, note: `Bill ${bill.number}` }), 'M');
      const qrBoxSize = 68;
      const cellSize = qrBoxSize / mat.length;
      const qrStartX = b1X + (b2W - qrBoxSize) / 2;
      const qrTopY = tableBotY - 18;
      for (let r = 0; r < mat.length; r++) {
        for (let c = 0; c < mat[r].length; c++) {
          if (mat[r][c]) {
            page.drawRectangle({
              x: qrStartX + c * cellSize,
              y: qrTopY - (r + 1) * cellSize,
              width: cellSize,
              height: cellSize,
              color: BLACK,
            });
          }
        }
      }
      drawCenterText(page, 'SCAN TO PAY', fontBold, 8, b1X + b2W / 2, qrTopY - qrBoxSize - 13, BLACK);
    } catch {
      drawCenterText(page, 'SCAN TO PAY', fontBold, 8, b1X + b2W / 2, footerTopY + bottomBoxH / 2, BLACK);
    }
  }

  // Col 3: Auth Sign
  page.drawLine({ start: { x: b2X, y: footerTopY + 22 }, end: { x: b3X, y: footerTopY + 22 }, thickness: 0.5, color: BLACK });
  drawCenterText(page, 'AUTH SIGN', fontBold, 7.5, b2X + b3W / 2, footerTopY + 8, BLACK);

  // Col 4: Totals Summary
  const totRight = MARGIN_X + CONTENT_WIDTH - 6;
  const totLeft = b3X + 6;
  const b4W = MARGIN_X + CONTENT_WIDTH - b3X;
  let ty = tableBotY - 13;
  const drawTotLine = (label: string, val: string, bold = false) => {
    page.drawText(label, { x: totLeft, y: ty, size: bold ? 8.5 : 7.5, font: bold ? fontBold : fontRegular, color: BLACK });
    drawRightText(page, val, bold ? fontBold : fontRegular, bold ? 8.5 : 7.5, totRight, ty, BLACK);
    ty -= 12.5;
  };
  drawTotLine('SUBTOTAL', money(t.subtotalMinor));
  if (t.discountMinor > 0) drawTotLine('DISCOUNT', `-${money(t.discountMinor)}`);
  if (bill.shop.gstEnabled !== false && totalTax > 0) drawTotLine('TAX (GST)', money(totalTax));
  drawTotLine('ROUND OFF', `${t.roundOffMinor >= 0 ? '' : '-'}${money(Math.abs(t.roundOffMinor))}`);
  const toPayTop = ty + 8;
  const toPayBot = ty - 9;
  page.drawRectangle({ x: b3X + 0.5, y: toPayBot, width: b4W - 1, height: toPayTop - toPayBot, color: SHADED_GRAY });
  page.drawLine({ start: { x: b3X, y: toPayTop }, end: { x: MARGIN_X + CONTENT_WIDTH, y: toPayTop }, thickness: 1, color: BLACK });
  ty -= 3;
  drawTotLine('TO PAY', `Rs ${money(t.totalMinor)}`, true);
  page.drawLine({ start: { x: b3X, y: toPayBot }, end: { x: MARGIN_X + CONTENT_WIDTH, y: toPayBot }, thickness: 0.75, color: BLACK });
  ty -= 2;
  drawTotLine('PAID / DUE', `${money(t.paidMinor)} / ${money(t.balanceMinor)}`, false);
  const payStat = cleanAscii(bill.totals.paymentStatus || (t.balanceMinor <= 0 ? 'PAID' : (t.paidMinor > 0 ? 'PARTIAL' : 'UNPAID'))).toUpperCase();
  drawTotLine('STATUS', payStat, true);

  // ── Footer Strip ──
  page.drawText('ORIGINAL / DUPLICATE / TRIPLICATE', { x: MARGIN_X + 6, y: boxBottomY + 6, size: 7, font: fontRegular, color: BLACK });
  const madeBy = bill.cashierName ? `MADE BY ${cleanAscii(bill.cashierName).toUpperCase()} at ` : 'PRINTED ';
  drawCenterText(page, `${madeBy}${cleanAscii(bill.printedAtText || bill.dateText)}`, fontRegular, 7, MARGIN_X + CONTENT_WIDTH / 2, boxBottomY + 6, BLACK);
  drawRightText(page, 'MADE FROM ATRIOWINGS SOFTWARE', fontRegular, 7, MARGIN_X + CONTENT_WIDTH - 6, boxBottomY + 6, BLACK);

  const pdfBytes = await doc.save();
  return Buffer.from(pdfBytes);
}

export async function generateInvoicePdf(bill: PrintableBill, paper?: string, text: { terms?: string; footer?: string } = {}): Promise<Buffer> {
  const isWholesale =
    bill.invoiceType === 'wholesale' ||
    (!bill.invoiceType && (bill.wholesale?.invoiceType === 'wholesale'));

  if (isWholesale) {
    return generateWholesaleInvoicePdf(bill);
  }
  if (bill.kind === 'sale') {
    return generatePharmacyBillPdf(bill, text, paper === 'a4' ? 'a4' : 'a5');
  }
  return generatePharmacyA4InvoicePdf(bill, 'a5');
}
