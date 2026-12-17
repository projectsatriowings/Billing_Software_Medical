// PDF of the wholesale (B2B) pharma invoice: the same A4 sheet as the printed page (shared/wholesaleBill.ts).
import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage } from 'pdf-lib';
import { wholesaleBillModel, wholesaleColumns, type WholesaleBillInput } from '../../../shared/wholesaleBill.ts';
import { qrMatrix, upiUri } from '../../../shared/qr.ts';

const BLACK = rgb(0, 0, 0);
const GREY = rgb(0.2, 0.2, 0.2);
const SHADE = rgb(0.913, 0.913, 0.913);
const DOT = rgb(0.6, 0.6, 0.6);
const MM = 72 / 25.4;
const PW = 595.28;
const PH = 841.89;
const MARGIN = 8 * MM;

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

interface Ctx { page: PDFPage; reg: PDFFont; bold: PDFFont }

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

export async function generateWholesaleBillPdf(bill: WholesaleBillInput): Promise<Buffer> {
  const m = wholesaleBillModel(bill);
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const X0 = MARGIN;
  const W = PW - 2 * MARGIN;
  const X1 = X0 + W;
  const TOP = PH - MARGIN;
  const BOTTOM = MARGIN;

  let logo: Awaited<ReturnType<typeof doc.embedPng>> | null = null;
  const dataUrl = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(m.shop.logoUrl);
  if (dataUrl) {
    try {
      const bytes = Buffer.from(dataUrl[2], 'base64');
      logo = /png/i.test(dataUrl[1]) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    } catch { logo = null; }
  }

  const cols = wholesaleColumns();
  const colX: number[] = [];
  let acc = X0;
  for (const c of cols) { colX.push(acc); acc += (c.w / 100) * W; }
  colX.push(X1);
  const nameCol = cols.findIndex((c) => c.key === 'name');

  const BODY = 7;
  const SMALL = 6.1;

  const rows = m.lines.map((l) => {
    const nameLines = wrap(l.name, bold, BODY, colX[nameCol + 1] - colX[nameCol] - 5, 2);
    // A line sold from two batches lists each batch (and its expiry) on its own line.
    const multi = { batch: l.batch.split(/,\s*/).slice(0, 4), expiry: l.expiry.split(/,\s*/).slice(0, 4) };
    const nameH = nameLines.length * 8.2 + (l.company ? 7.2 : 0);
    const h = 4 + Math.max(nameH, multi.batch.length * 8.2) + 2;
    return { l, nameLines, multi, h };
  });

  // Summary + footer block, drawn once on the last page.
  const rightW = W * 0.34;
  const termsW = W * 0.5;
  const termLines = m.terms.flatMap((t, i) => wrap(`${i + 1}. ${t}`, reg, 6.1, termsW - 16, 2));
  const paidRows = m.paid.length + m.outstanding.length;
  const totalsH = m.totals.length * 10 + 8 + 20 + paidRows * 9 + (m.outstanding.length ? 6 : 0) + 6;
  const taxAll = [...m.taxRows, ...(m.taxTotal ? [m.taxTotal] : [])];
  const taxH = taxAll.length ? (taxAll.length + 1) * 9.5 + 4 : 0;
  const qrOn = m.showQr && Boolean(bill.shop.upiId);
  const leftH = 16 + taxH + Math.max(qrOn ? 54 : 0, 26) + 4;
  const summaryH = Math.max(totalsH, leftH);
  const footerH = Math.max(14 + termLines.length * 7.8, 58);
  const stripH = 12;
  const tailH = summaryH + footerH + stripH;

  const headerH = 66;
  const buyerLines = 1 + m.buyer.lines.length + 2 + (m.buyer.phone ? 1 : 0) + (m.buyer.state ? 1 : 0);
  const detailLines = (m.buyer.shipTo ? 1 : 0) + Math.max(0, m.details.length - 2);
  const partyH = 16 + Math.max(buyerLines, detailLines + 1) * 9;
  const thH = 13;

  const pages: PDFPage[] = [];
  let ri = 0;
  while (ri < rows.length || pages.length === 0) {
    const page = doc.addPage([PW, PH]);
    pages.push(page);
    const c: Ctx = { page, reg, bold };
    let y = TOP;

    // Header: logo | seller | title + number/date
    const docW = W * 0.3;
    const docX = X1 - docW;
    page.drawRectangle({ x: docX, y: y - 20, width: docW, height: 20, color: SHADE });
    const logoW = 70;
    const logoCx = X0 + logoW / 2;
    const logoCy = y - headerH / 2;
    if (logo) {
      const s = Math.min((logoW - 10) / logo.width, (headerH - 10) / logo.height);
      page.drawImage(logo, { x: logoCx - (logo.width * s) / 2, y: logoCy - (logo.height * s) / 2, width: logo.width * s, height: logo.height * s });
    } else {
      page.drawCircle({ x: logoCx, y: logoCy, size: 21, borderColor: BLACK, borderWidth: 1.2 });
      text(c, m.shop.initials, logoCx, logoCy - 5, 14, { bold: true, align: 'c' });
    }
    vline(c, X0 + logoW, y, y - headerH, 0.9);
    const sx = X0 + logoW + 8;
    const shopMax = docX - sx - 6;
    text(c, fit(m.shop.name, bold, 13, shopMax), sx, y - 16, 13, { bold: true });
    let hy = y - 26;
    for (const ln of wrap(m.shop.address, reg, 6.8, shopMax, 2)) { text(c, ln, sx, hy, 6.8); hy -= 8.3; }
    if (m.shop.contact) { text(c, fit(m.shop.contact, reg, 6.8, shopMax), sx, hy, 6.8); hy -= 8.3; }
    const meta = [m.shop.gstin ? `GSTIN: ${m.shop.gstin}` : '', `D.L. No: ${m.shop.licence || '-'}`, m.shop.state ? `State: ${m.shop.state}` : ''].filter(Boolean).join('    ');
    text(c, fit(meta, bold, 6.6, shopMax), sx, hy, 6.6, { bold: true });

    text(c, `${m.title}${pages.length > 1 ? '  (contd.)' : ''}`, docX + docW / 2, y - 10, 9, { bold: true, align: 'c' });
    if (m.copyLabel) text(c, m.copyLabel.toUpperCase(), docX + docW / 2, y - 17.5, 5.6, { bold: true, align: 'c' });
    hline(c, docX, X1, y - 20, 0.6);
    const d0 = m.details[0];
    const d1 = m.details[1];
    text(c, d0.label, docX + 7, y - 35, 6.9, { color: GREY });
    text(c, d0.value, X1 - 7, y - 35, 9.5, { bold: true, align: 'r' });
    text(c, d1.label, docX + 7, y - 49, 6.9, { color: GREY });
    text(c, fit(d1.value, bold, 7, docW - 45), X1 - 7, y - 49, 7, { bold: true, align: 'r' });
    vline(c, docX, y, y - headerH, 0.9);
    y -= headerH;
    hline(c, X0, X1, y, 0.9);

    // Bill To | Invoice details
    const half = X0 + W / 2;
    let by = y - 9;
    text(c, 'BILL TO', X0 + 8, by, 6, { bold: true, color: GREY });
    by -= 10;
    text(c, fit(m.buyer.name, bold, 9, W / 2 - 16), X0 + 8, by, 9, { bold: true });
    by -= 9;
    for (const ln of m.buyer.lines) { text(c, fit(ln, reg, 6.8, W / 2 - 16), X0 + 8, by, 6.8); by -= 9; }
    const kvL = (label: string, value: string, x: number, yy: number, lw: number, max: number) => {
      text(c, label, x + 8, yy, 6.7, { color: GREY });
      text(c, fit(value, bold, 6.9, max), x + 8 + lw, yy, 6.9, { bold: true });
    };
    kvL('GSTIN', m.buyer.gstin || 'Unregistered', X0, by, 50, W / 2 - 70); by -= 9;
    kvL('D.L. No.', m.buyer.licence || '-', X0, by, 50, W / 2 - 70); by -= 9;
    if (m.buyer.phone) { kvL('Phone', m.buyer.phone, X0, by, 50, W / 2 - 70); by -= 9; }
    if (m.buyer.state) { kvL('State', m.buyer.state, X0, by, 50, W / 2 - 70); by -= 9; }
    let dy = y - 9;
    text(c, m.buyer.shipTo ? 'SHIP TO / DETAILS' : 'INVOICE DETAILS', half + 8, dy, 6, { bold: true, color: GREY });
    dy -= 10;
    if (m.buyer.shipTo) { text(c, fit(m.buyer.shipTo, reg, 6.8, W / 2 - 16), half + 8, dy, 6.8); dy -= 9; }
    for (const d of m.details.slice(2)) { kvL(d.label, d.value, half, dy, 70, W / 2 - 90); dy -= 9; }
    vline(c, half, y, y - partyH, 0.6);
    y -= partyH;
    hline(c, X0, X1, y, 0.9);

    // Table head
    page.drawRectangle({ x: X0, y: y - thH, width: W, height: thH, color: SHADE });
    cols.forEach((col, i) => {
      const cx = col.align === 'l' ? colX[i] + 2.5 : col.align === 'r' ? colX[i + 1] - 2.5 : (colX[i] + colX[i + 1]) / 2;
      text(c, col.label.toUpperCase(), cx, y - 9, 6, { bold: true, align: col.align });
    });
    const tableTop = y;
    y -= thH;
    hline(c, X0, X1, y, 0.6);

    const rowsLeft = rows.length - ri;
    const avail = y - BOTTOM;
    const restH = rows.slice(ri).reduce((s2, r) => s2 + r.h, 0);
    let count = 0;
    let isLast = false;
    if (restH + tailH <= avail) {
      count = rowsLeft;
      isLast = true;
    } else {
      let used = 0;
      while (count < rowsLeft && (used + rows[ri + count].h + 16 <= avail || count === 0)) {
        used += rows[ri + count].h;
        count++;
      }
    }
    for (let k = 0; k < count; k++) {
      const r = rows[ri + k];
      const ty = y - 9.3;
      cols.forEach((col, i) => {
        if (col.key === 'name') {
          r.nameLines.forEach((ln, jx) => text(c, ln, colX[i] + 2.5, ty - jx * 8.2, BODY, { bold: true }));
          if (r.l.company) text(c, fit(r.l.company, reg, SMALL, colX[i + 1] - colX[i] - 5), colX[i] + 2.5, ty - r.nameLines.length * 8.2 + 0.8, SMALL, { color: GREY });
          return;
        }
        const max = colX[i + 1] - colX[i] - 4;
        const cx = col.align === 'l' ? colX[i] + 2.5 : col.align === 'r' ? colX[i + 1] - 2.5 : (colX[i] + colX[i + 1]) / 2;
        if ((col.key === 'batch' || col.key === 'expiry') && r.multi[col.key].length > 1) {
          r.multi[col.key].forEach((v, jx) => text(c, fit(v, reg, BODY, max), cx, ty - jx * 8.2, BODY, { align: col.align }));
          return;
        }
        const v = String(r.l[col.key]);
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
    for (let i = 1; i < cols.length; i++) vline(c, colX[i], tableTop, tableBottom, 0.6);

    if (!lastPage) {
      hline(c, X0, X1, BOTTOM + 12, 0.9);
      text(c, 'Continued on next page...', X1 - 8, BOTTOM + 4, 6.8, { bold: true, align: 'r' });
      page.drawRectangle({ x: X0, y: BOTTOM, width: W, height: TOP - BOTTOM, borderColor: BLACK, borderWidth: 1 });
      if (ri >= rows.length) {
        const p2 = doc.addPage([PW, PH]);
        pages.push(p2);
        const c2: Ctx = { page: p2, reg, bold };
        drawTail(c2, TOP - 14);
        p2.drawRectangle({ x: X0, y: TOP - 14 - tailH, width: W, height: tailH + 14, borderColor: BLACK, borderWidth: 1 });
        text(c2, `${bill.number} (contd.)`, X0 + 8, TOP - 10, 7, { bold: true });
        hline(c2, X0, X1, TOP - 14, 0.9);
      }
      continue;
    }

    drawTail(c, BOTTOM + tailH);
    page.drawRectangle({ x: X0, y: BOTTOM, width: W, height: TOP - BOTTOM, borderColor: BLACK, borderWidth: 1 });
  }

  function drawTail(c: Ctx, top: number) {
    const rx = X1 - rightW;
    let y = top;
    hline(c, X0, X1, y, 0.9);
    vline(c, rx, y, y - summaryH, 0.9);

    // Left: counts, GST summary, QR, amount in words
    let ly = y - 10;
    text(c, `Items: ${m.itemCount}    Qty: ${m.qtyText}${m.freeText ? `    Free: ${m.freeText}` : ''}`, X0 + 8, ly, 7, { bold: true });
    ly -= 6;
    if (taxAll.length) {
      const heads = m.intra ? ['GST', 'Taxable', 'CGST', 'SGST', 'Total Tax'] : ['GST', 'Taxable', 'IGST', 'Total Tax'];
      const tw = Math.min(W - rightW - 20, 300);
      const cw = tw / heads.length;
      const th = (taxAll.length + 1) * 9.5;
      c.page.drawRectangle({ x: X0 + 8, y: ly - 9.5, width: tw, height: 9.5, color: SHADE });
      c.page.drawRectangle({ x: X0 + 8, y: ly - th, width: tw, height: th, borderColor: BLACK, borderWidth: 0.6 });
      heads.forEach((h, i) => text(c, h, i === 0 ? X0 + 8 + cw / 2 : X0 + 8 + cw * (i + 1) - 4, ly - 7, 6.2, { bold: true, align: i === 0 ? 'c' : 'r' }));
      for (let i = 1; i < heads.length; i++) vline(c, X0 + 8 + cw * i, ly, ly - th, 0.5);
      taxAll.forEach((r, jx) => {
        const yy = ly - 9.5 * (jx + 1);
        hline(c, X0 + 8, X0 + 8 + tw, yy, 0.5);
        const vals = m.intra ? [r.rate, r.taxable, r.cgst, r.sgst, r.tax] : [r.rate, r.taxable, r.igst, r.tax];
        const isTot = r === m.taxTotal;
        vals.forEach((v, i) => text(c, v, i === 0 ? X0 + 8 + cw / 2 : X0 + 8 + cw * (i + 1) - 4, yy - 7, 6.4, { bold: isTot, align: i === 0 ? 'c' : 'r' }));
      });
      ly -= th + 4;
    }
    let wx = X0 + 8;
    if (qrOn) {
      const mat = qrMatrix(upiUri({ vpa: bill.shop.upiId!, name: bill.shop.name, amountMinor: bill.totals.balanceMinor, note: `Bill ${bill.number}` }));
      const size = 44;
      const cell = size / mat.length;
      mat.forEach((row, yy) => row.forEach((on, xx) => {
        if (on) c.page.drawRectangle({ x: wx + xx * cell, y: ly - 2 - (yy + 1) * cell, width: cell, height: cell, color: BLACK });
      }));
      text(c, 'SCAN TO PAY', wx + size / 2, ly - size - 8, 5.6, { bold: true, align: 'c' });
      wx += size + 10;
    }
    text(c, 'Amount in words:', wx, ly - 8, 6.9, { color: GREY });
    wrap(m.words, bold, 7, rx - wx - 10, 2).forEach((ln, i) => text(c, ln, wx, ly - 17 - i * 8.5, 7, { bold: true }));

    // Right: totals, net amount, paid / balance, outstanding
    let ty = y - 10;
    for (const r of m.totals) {
      text(c, r.label, rx + 8, ty, 7.1);
      text(c, r.value, X1 - 8, ty, 7.1, { align: 'r' });
      ty -= 10;
    }
    const netY = ty - 16;
    c.page.drawRectangle({ x: rx, y: netY, width: rightW, height: 18, color: SHADE });
    hline(c, rx, X1, netY + 18, 0.9);
    hline(c, rx, X1, netY, 0.9);
    text(c, m.netLabel, rx + 8, netY + 5.5, 10, { bold: true });
    text(c, `Rs. ${m.net}`, X1 - 8, netY + 5.5, 10.5, { bold: true, align: 'r' });
    let py = netY - 9;
    for (const r of m.paid) {
      text(c, r.label, rx + 8, py, 6.9);
      text(c, r.value, X1 - 8, py, 6.9, { bold: true, align: 'r' });
      py -= 9;
    }
    if (m.outstanding.length) {
      py -= 1;
      hline(c, rx, X1, py + 7, 0.6);
      py -= 3;
      for (const r of m.outstanding) {
        text(c, r.label, rx + 8, py, 6.8, { bold: r.strong });
        text(c, r.value, X1 - 8, py, 6.8, { bold: true, align: 'r' });
        py -= 9;
      }
    }

    // Terms | receiver | authorised signatory
    y -= summaryH;
    hline(c, X0, X1, y, 0.9);
    const s1 = X0 + termsW;
    const s2 = s1 + (W - termsW) * 0.48;
    vline(c, s1, y, y - footerH, 0.9);
    vline(c, s2, y, y - footerH, 0.9);
    text(c, 'Terms & Conditions  -  E&OE', X0 + 8, y - 9, 6.6, { bold: true });
    termLines.forEach((ln, i) => text(c, ln, X0 + 10, y - 17.5 - i * 7.8, 6.1));
    const sign = (x1: number, x2: number, head: string, foot: string) => {
      const mid = (x1 + x2) / 2;
      wrap(head, bold, 6.5, x2 - x1 - 12, 2).forEach((ln, i) => text(c, ln, mid, y - 10 - i * 8, 6.5, { bold: true, align: 'c' }));
      hline(c, x1 + (x2 - x1) * 0.1, x2 - (x2 - x1) * 0.1, y - footerH + 12, 0.6);
      text(c, foot, mid, y - footerH + 4, 6.4, { align: 'c' });
    };
    sign(s1, s2, 'Received the goods in good condition', "Receiver's Signature & Seal");
    sign(s2, X1, `For ${m.shop.name}`, 'Authorised Signatory');

    y -= footerH;
    hline(c, X0, X1, y, 0.6);
    text(c, fit(`${m.billedBy ? `Prepared by ${m.billedBy}  -  ` : ''}Printed ${m.printedAt}`, reg, 6.4, W * 0.6), X0 + 8, y - 8.5, 6.4);
    text(c, 'This is a computer generated invoice.', X1 - 8, y - 8.5, 6.4, { align: 'r' });
  }

  if (m.cancelled) {
    for (const p of pages) {
      p.drawText('CANCELLED', { x: PW * 0.24, y: PH * 0.42, size: 56, font: bold, color: rgb(0.75, 0.75, 0.75), opacity: 0.5, rotate: degrees(18) });
    }
  }

  return Buffer.from(await doc.save());
}
