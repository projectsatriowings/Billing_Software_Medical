// PDF of the retail pharmacy bill: the same sheet as the printed page (shared/pharmacyBill.ts), on A5 landscape or A4 portrait.
import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage } from 'pdf-lib';
import type { PrintableBill } from '../../../shared/bill.ts';
import { pharmacyBillModel, pharmacyColumns, type PharmacyBillModel, type PharmacyPaper } from '../../../shared/pharmacyBill.ts';
import { qrMatrix, upiUri } from '../../../shared/qr.ts';

const BLACK = rgb(0, 0, 0);
const GREY = rgb(0.2, 0.2, 0.2);
const SHADE = rgb(0.913, 0.913, 0.913);
const DOT = rgb(0.6, 0.6, 0.6);
const MM = 72 / 25.4;

const PAGES: Record<PharmacyPaper, { w: number; h: number; margin: number }> = {
  a5: { w: 595.28, h: 419.53, margin: 5 * MM },
  a4: { w: 595.28, h: 841.89, margin: 8 * MM },
};

/** pdf-lib's standard fonts only know WinAnsi characters. */
function ascii(s: string): string {
  return String(s ?? '')
    .replace(/₹/g, 'Rs. ')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function fit(text: string, font: PDFFont, size: number, max: number): string {
  let s = ascii(text);
  if (font.widthOfTextAtSize(s, size) <= max) return s;
  while (s.length > 1 && font.widthOfTextAtSize(`${s}...`, size) > max) s = s.slice(0, -1);
  return `${s}...`;
}

function wrap(text: string, font: PDFFont, size: number, max: number, maxLines = 2): string[] {
  const words = ascii(text).split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= max) { cur = next; continue; }
    if (cur) out.push(cur);
    cur = w;
  }
  if (cur) out.push(cur);
  if (out.length > maxLines) {
    const kept = out.slice(0, maxLines);
    kept[maxLines - 1] = fit(out.slice(maxLines - 1).join(' '), font, size, max);
    return kept;
  }
  return out.map((l) => fit(l, font, size, max));
}

interface Ctx {
  page: PDFPage;
  reg: PDFFont;
  bold: PDFFont;
}

function text(c: Ctx, s: string, x: number, y: number, size: number, opts: { bold?: boolean; align?: 'l' | 'c' | 'r'; color?: ReturnType<typeof rgb> } = {}) {
  const font = opts.bold ? c.bold : c.reg;
  const t = ascii(s);
  const w = font.widthOfTextAtSize(t, size);
  const dx = opts.align === 'r' ? -w : opts.align === 'c' ? -w / 2 : 0;
  c.page.drawText(t, { x: x + dx, y, size, font, color: opts.color ?? BLACK });
}
const hline = (c: Ctx, x1: number, x2: number, y: number, t = 0.7, color = BLACK) =>
  c.page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: t, color });
const vline = (c: Ctx, x: number, y1: number, y2: number, t = 0.7) =>
  c.page.drawLine({ start: { x, y: y1 }, end: { x, y: y2 }, thickness: t, color: BLACK });

export async function generatePharmacyBillPdf(bill: PrintableBill, tpl: { terms?: string; footer?: string }, paper: PharmacyPaper): Promise<Buffer> {
  const m = pharmacyBillModel(bill, { terms: tpl.terms ?? '', footer: tpl.footer ?? '' });
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const P = PAGES[paper];
  const X0 = P.margin;
  const W = P.w - 2 * P.margin;
  const X1 = X0 + W;
  const TOP = P.h - P.margin;
  const BOTTOM = P.margin;

  // Logo, if the shop has one we can embed (PNG / JPEG data URL).
  let logo: Awaited<ReturnType<typeof doc.embedPng>> | null = null;
  const dataUrl = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(m.shop.logoUrl);
  if (dataUrl) {
    try {
      const bytes = Buffer.from(dataUrl[2], 'base64');
      logo = /png/i.test(dataUrl[1]) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    } catch { logo = null; }
  }

  const cols = pharmacyColumns(m.isTaxInvoice);
  const colX: number[] = [];
  let acc = X0;
  for (const c of cols) { colX.push(acc); acc += (c.w / 100) * W; }
  colX.push(X1);
  const nameCol = cols.findIndex((c) => c.key === 'name');

  const BODY = 7.4;
  const SMALL = 6.4;

  // ── Measure rows ──
  const rows = m.lines.map((l) => {
    const nameW = colX[nameCol + 1] - colX[nameCol] - 6 - (l.schedule ? 14 : 0);
    const nameLines = wrap(l.name, bold, BODY, nameW, 2);
    const h = 4 + nameLines.length * 8.6 + (l.company ? 7.4 : 0) + 2;
    return { l, nameLines, h };
  });

  // ── Measure the summary + footer block (drawn once, on the last page) ──
  const termLines = m.terms.flatMap((t, i) => wrap(`${i + 1}. ${t}`, reg, 6.3, W * 0.66 - 16, 2));
  const totalsH = m.totals.length * 10 + 6 + 18 + 22;
  const taxH = m.taxRows.length ? (m.taxRows.length + 1 + (m.taxTotal ? 1 : 0)) * 9.5 + 4 : 0;
  const qrH = m.upiForQr && bill.shop.upiId ? 52 : 0;
  const leftH = 14 + taxH + Math.max(qrH, 24) + 4;
  const summaryH = Math.max(totalsH, leftH);
  const footerH = Math.max(12 + termLines.length * 8, paper === 'a4' ? 48 : 38);
  const stripH = 12;
  const tailH = summaryH + footerH + stripH;

  const headerH = paper === 'a4' ? 60 : 54;
  const patientH = m.patient.address ? 33 : 24;
  const thH = 13;

  const pages: PDFPage[] = [];
  let ri = 0;
  while (ri < rows.length || pages.length === 0) {
    const page = doc.addPage([P.w, P.h]);
    pages.push(page);
    const c: Ctx = { page, reg, bold };
    let y = TOP;

    // Header
    const docW = W * 0.31;
    const docX = X1 - docW;
    page.drawRectangle({ x: docX, y: y - 15, width: docW, height: 15, color: SHADE });
    // Logo box: its own cell on the left. Shop initials in a circle when there is no logo.
    const logoW = paper === 'a4' ? 70 : 60;
    const logoCx = X0 + logoW / 2;
    const logoCy = y - headerH / 2;
    if (logo) {
      const boxW = logoW - 10;
      const boxH = headerH - 10;
      const s = Math.min(boxW / logo.width, boxH / logo.height);
      page.drawImage(logo, { x: logoCx - (logo.width * s) / 2, y: logoCy - (logo.height * s) / 2, width: logo.width * s, height: logo.height * s });
    } else {
      const r = paper === 'a4' ? 21 : 19;
      page.drawCircle({ x: logoCx, y: logoCy, size: r, borderColor: rgb(0, 0, 0), borderWidth: 1.2 });
      const fs = paper === 'a4' ? 14 : 13;
      text(c, m.shop.initials, logoCx, logoCy - fs * 0.35, fs, { bold: true, align: 'c' });
    }
    vline(c, X0 + logoW, y, y - headerH, 0.9);
    const sx = X0 + logoW + 8;
    const shopMax = docX - sx - 6;
    text(c, fit(m.shop.name, bold, paper === 'a4' ? 13 : 12, shopMax), sx, y - 15, paper === 'a4' ? 13 : 12, { bold: true });
    let hy = y - 25;
    if (m.shop.address) { text(c, fit(m.shop.address, reg, 6.9, shopMax), sx, hy, 6.9); hy -= 8.5; }
    if (m.shop.contact) { text(c, fit(m.shop.contact, reg, 6.9, shopMax), sx, hy, 6.9); hy -= 8.5; }
    const meta = `D.L. No: ${m.shop.licence || '-'}${m.shop.gstin ? `     GSTIN: ${m.shop.gstin}` : ''}`;
    text(c, fit(meta, bold, 6.7, shopMax), sx, hy, 6.7, { bold: true });

    text(c, `${m.title}${pages.length > 1 ? '  (contd.)' : ''}`, docX + docW / 2, y - 11, 8.4, { bold: true, align: 'c' });
    text(c, 'Bill No.', docX + 7, y - 30, 7, { color: GREY });
    text(c, m.number, X1 - 7, y - 30, 9, { bold: true, align: 'r' });
    text(c, 'Date', docX + 7, y - 42, 7, { color: GREY });
    text(c, fit(m.date, bold, 7, docW - 40), X1 - 7, y - 42, 7, { bold: true, align: 'r' });
    hline(c, docX, X1, y - 15, 0.6);
    vline(c, docX, y, y - headerH, 0.9);
    y -= headerH;
    hline(c, X0, X1, y, 0.9);

    // Patient strip
    const half = X0 + W / 2;
    const prow = (label: string, value: string, x: number, yy: number, max: number) => {
      text(c, label, x + 8, yy, 6.9, { color: GREY });
      text(c, fit(value, bold, 7.1, max), x + 56, yy, 7.1, { bold: true });
    };
    prow('Patient', m.patient.name, X0, y - 9, W / 2 - 66);
    prow('Mobile', m.patient.phone || '-', X0, y - 18, W / 2 - 66);
    if (m.patient.address) prow('Address', m.patient.address, X0, y - 27, W / 2 - 66);
    prow('Doctor', m.patient.doctor || '-', half, y - 9, W / 2 - 66);
    prow('Rx No.', m.patient.rxNo || '-', half, y - 18, W / 2 - 66);
    vline(c, half, y, y - patientH, 0.6);
    y -= patientH;
    hline(c, X0, X1, y, 0.9);

    // Table head
    page.drawRectangle({ x: X0, y: y - thH, width: W, height: thH, color: SHADE });
    cols.forEach((col, i) => {
      const cx = col.align === 'l' ? colX[i] + 3 : col.align === 'r' ? colX[i + 1] - 3 : (colX[i] + colX[i + 1]) / 2;
      text(c, col.label.toUpperCase(), cx, y - 9, 6.4, { bold: true, align: col.align });
    });
    const tableTop = y;
    y -= thH;
    hline(c, X0, X1, y, 0.6);

    // Rows that fit on this page; the last page keeps room for the summary and footer.
    const rowsLeft = rows.length - ri;
    const avail = y - BOTTOM;
    const restH = rows.slice(ri).reduce((s2, r) => s2 + r.h, 0);
    let count = 0;
    let used = 0;
    let isLast = false;
    if (restH + tailH <= avail) {
      // Everything left, and the totals, fit on this page.
      count = rowsLeft;
      used = restH;
      isLast = true;
    } else {
      // Fill this page with rows, keeping a strip for "Continued on next page".
      while (count < rowsLeft && (used + rows[ri + count].h + 16 <= avail || count === 0)) {
        used += rows[ri + count].h;
        count++;
      }
    }
    for (let k = 0; k < count; k++) {
      const r = rows[ri + k];
      let ty = y - 9.5;
      cols.forEach((col, i) => {
        if (col.key === 'name') {
          r.nameLines.forEach((ln, j) => text(c, ln, colX[i] + 3, ty - j * 8.6, BODY, { bold: true }));
          if (r.l.schedule) {
            const lastW = bold.widthOfTextAtSize(r.nameLines[r.nameLines.length - 1] || '', BODY);
            const bx = colX[i] + 3 + lastW + 4;
            const by = ty - (r.nameLines.length - 1) * 8.6 - 1.5;
            const sw = bold.widthOfTextAtSize(r.l.schedule, 5.6) + 5;
            page.drawRectangle({ x: bx, y: by, width: sw, height: 7.6, borderColor: BLACK, borderWidth: 0.6 });
            text(c, r.l.schedule, bx + sw / 2, by + 2, 5.6, { bold: true, align: 'c' });
          }
          if (r.l.company) text(c, fit(r.l.company, reg, SMALL, colX[i + 1] - colX[i] - 6), colX[i] + 3, ty - r.nameLines.length * 8.6 + 0.6, SMALL, { color: GREY });
          return;
        }
        const v = String(r.l[col.key]);
        const max = colX[i + 1] - colX[i] - 5;
        const cx = col.align === 'l' ? colX[i] + 3 : col.align === 'r' ? colX[i + 1] - 3 : (colX[i] + colX[i + 1]) / 2;
        text(c, fit(v, col.key === 'amount' ? bold : reg, BODY, max), cx, ty, BODY, { bold: col.key === 'amount', align: col.align });
      });
      y -= r.h;
      if (k < count - 1 || !isLast) {
        for (let dx = X0; dx < X1; dx += 3) hline(c, dx, Math.min(dx + 1.2, X1), y, 0.4, DOT);
      }
    }
    ri += count;

    const lastPage = ri >= rows.length && isLast;
    const tableBottom = lastPage ? BOTTOM + tailH : BOTTOM + 12;
    // Column lines run down to the summary, so the sheet reads as one table.
    for (let i = 1; i < cols.length; i++) vline(c, colX[i], tableTop, tableBottom, 0.6);

    if (!lastPage) {
      hline(c, X0, X1, BOTTOM + 12, 0.9);
      text(c, 'Continued on next page...', X1 - 8, BOTTOM + 4, 6.8, { bold: true, align: 'r' });
      page.drawRectangle({ x: X0, y: BOTTOM, width: W, height: TOP - BOTTOM, borderColor: BLACK, borderWidth: 1 });
      if (ri >= rows.length) {
        // Every row is drawn but the summary did not fit: it goes on a page of its own.
        const p2 = doc.addPage([P.w, P.h]);
        pages.push(p2);
        drawTail({ page: p2, reg, bold }, TOP - 14);
        p2.drawRectangle({ x: X0, y: TOP - 14 - tailH, width: W, height: tailH + 14, borderColor: BLACK, borderWidth: 1 });
        text({ page: p2, reg, bold }, `${m.number} (contd.)`, X0 + 8, TOP - 10, 7, { bold: true });
        hline({ page: p2, reg, bold }, X0, X1, TOP - 14, 0.9);
      }
      continue;
    }

    drawTail(c, BOTTOM + tailH);
    page.drawRectangle({ x: X0, y: BOTTOM, width: W, height: TOP - BOTTOM, borderColor: BLACK, borderWidth: 1 });
  }

  // Summary, terms and signature, drawn downward from `top`.
  function drawTail(c: Ctx, top: number) {
    const rightW = W * 0.34;
    const rx = X1 - rightW;
    let y = top;
    hline(c, X0, X1, y, 0.9);
    vline(c, rx, y, y - summaryH, 0.9);

    // Left: count, GST summary, QR, amount in words
    let ly = y - 10;
    text(c, `Items: ${m.itemCount}`, X0 + 8, ly, 7, { bold: true });
    ly -= 6;
    if (m.taxRows.length) {
      const heads = m.intra ? ['GST', 'Taxable', 'CGST', 'SGST', 'Total Tax'] : ['GST', 'Taxable', 'IGST', 'Total Tax'];
      const tw = Math.min(W * 0.62 - 16, 300);
      const cw = tw / heads.length;
      const all = [...m.taxRows, ...(m.taxTotal ? [m.taxTotal] : [])];
      const th = (all.length + 1) * 9.5;
      c.page.drawRectangle({ x: X0 + 8, y: ly - 9.5, width: tw, height: 9.5, color: SHADE });
      c.page.drawRectangle({ x: X0 + 8, y: ly - th, width: tw, height: th, borderColor: BLACK, borderWidth: 0.6 });
      heads.forEach((h, i) => text(c, h, i === 0 ? X0 + 8 + cw / 2 : X0 + 8 + cw * (i + 1) - 4, ly - 7, 6.2, { bold: true, align: i === 0 ? 'c' : 'r' }));
      for (let i = 1; i < heads.length; i++) vline(c, X0 + 8 + cw * i, ly, ly - th, 0.5);
      all.forEach((r, j) => {
        const yy = ly - 9.5 * (j + 1);
        hline(c, X0 + 8, X0 + 8 + tw, yy, 0.5);
        const vals = m.intra ? [r.rate, r.taxable, r.cgst, r.sgst, r.tax] : [r.rate, r.taxable, r.igst, r.tax];
        const isTot = r === m.taxTotal;
        vals.forEach((v, i) => text(c, v, i === 0 ? X0 + 8 + cw / 2 : X0 + 8 + cw * (i + 1) - 4, yy - 7, 6.4, { bold: isTot, align: i === 0 ? 'c' : 'r' }));
      });
      ly -= th + 4;
    }
    let wx = X0 + 8;
    if (m.upiForQr && bill.shop.upiId) {
      const mat = qrMatrix(upiUri({ vpa: bill.shop.upiId, name: bill.shop.name, amountMinor: bill.totals.balanceMinor, note: `Bill ${bill.number}` }));
      const size = 42;
      const cell = size / mat.length;
      mat.forEach((row, yy) => row.forEach((on, xx) => {
        if (on) c.page.drawRectangle({ x: wx + xx * cell, y: ly - 2 - (yy + 1) * cell, width: cell, height: cell, color: BLACK });
      }));
      text(c, 'SCAN TO PAY', wx + size / 2, ly - size - 8, 5.6, { bold: true, align: 'c' });
      wx += size + 10;
    }
    text(c, 'Amount in words:', wx, ly - 8, 6.9, { color: GREY });
    wrap(m.words, bold, 7, rx - wx - 10, 2).forEach((ln, i) => text(c, ln, wx, ly - 17 - i * 8.5, 7, { bold: true }));
    if (m.savedText) text(c, `You saved Rs. ${m.savedText} on MRP`, wx, ly - 36, 7, { bold: true });

    // Right: totals, net payable, paid / balance
    let ty = y - 10;
    for (const r of m.totals) {
      text(c, r.label, rx + 8, ty, 7.1);
      text(c, r.value, X1 - 8, ty, 7.1, { align: 'r' });
      ty -= 10;
    }
    const netY = y - summaryH + 22;
    c.page.drawRectangle({ x: rx, y: netY, width: rightW, height: 18, color: SHADE });
    hline(c, rx, X1, netY + 18, 0.9);
    hline(c, rx, X1, netY, 0.9);
    text(c, 'NET PAYABLE', rx + 8, netY + 5.5, paper === 'a4' ? 10 : 9.5, { bold: true });
    text(c, `Rs. ${m.netPayable}`, X1 - 8, netY + 5.5, paper === 'a4' ? 10.5 : 10, { bold: true, align: 'r' });
    text(c, 'Paid', rx + 8, netY - 9, 6.9);
    text(c, m.paidText, X1 - 8, netY - 9, 6.9, { bold: true, align: 'r' });
    text(c, 'Balance', rx + 8, netY - 18, 6.9);
    text(c, m.balanceText, X1 - 8, netY - 18, 6.9, { bold: true, align: 'r' });

    // Terms and signature
    y -= summaryH;
    hline(c, X0, X1, y, 0.9);
    vline(c, rx, y, y - footerH, 0.9);
    text(c, 'Terms & Conditions  -  E&OE', X0 + 8, y - 9, 6.6, { bold: true });
    termLines.forEach((ln, i) => text(c, ln, X0 + 10, y - 17.5 - i * 8, 6.3));
    text(c, `For ${fit(m.shop.name, bold, 6.8, rightW - 30)}`, rx + rightW / 2, y - 10, 6.8, { bold: true, align: 'c' });
    hline(c, rx + rightW * 0.12, X1 - rightW * 0.12, y - footerH + 12, 0.6);
    text(c, 'Registered Pharmacist', rx + rightW / 2, y - footerH + 4, 6.6, { align: 'c' });

    y -= footerH;
    hline(c, X0, X1, y, 0.6);
    const by = `${m.billedBy ? `Billed by ${m.billedBy}  -  ` : ''}Printed ${m.printedAt}`;
    text(c, fit(by, reg, 6.4, W * 0.6), X0 + 8, y - 8.5, 6.4);
    text(c, fit(m.footer, bold, 6.6, W * 0.38), X1 - 8, y - 8.5, 6.6, { bold: true, align: 'r' });
  }

  if (m.cancelled) {
    for (const p of pages) {
      p.drawText('CANCELLED', { x: P.w * 0.27, y: P.h * 0.42, size: 46, font: bold, color: rgb(0.75, 0.75, 0.75), opacity: 0.5, rotate: degrees(18) });
    }
  }

  return Buffer.from(await doc.save());
}

export type { PharmacyBillModel };
