import { headerWords, NOT_A_PRODUCT, readExpiry, recogniseHeader, type ColumnTarget } from '../../../shared/supplierFile.ts';

/**
 * Turns words with their place on the page into the rows and columns they were printed in, so a PDF or a photo can be
 * read by the same code as an Excel file. Lines and columns are found by position only: many bills have no ruled lines.
 */

/** `conf` is how sure the reading is, 0 to 1. Text of a PDF is exact and has none. */
export interface Word { text: string; x0: number; x1: number; y0: number; y1: number; conf?: number }
export interface PageWords { width: number; height: number; words: Word[] }
/** Where a line of the sheet is on the page. */
export interface LinePlace { page: number; y0: number; y1: number }
/** A cell in a product row with nothing read in it. */
export interface EmptyCell extends LinePlace { row: number; col: number; x0: number; x1: number }
export interface Sheet {
  cells: string[][];
  /** Same size as `cells`. */
  conf: number[][];
  places: (LinePlace | null)[];
  /** Line number of the column names, -1 when there is no product table. */
  headerRow: number;
  products: number[];
  empty: EmptyCell[];
}

interface Line { words: Word[]; y0: number; y1: number; h: number }
interface Phrase { text: string; x0: number; x1: number }
interface Column { name: string; x0: number; x1: number; from: number; to: number }

const mid = (w: { x0: number; x1: number }) => (w.x0 + w.x1) / 2;
const midY = (w: { y0: number; y1: number }) => (w.y0 + w.y1) / 2;
const median = (n: number[]) => [...n].sort((a, b) => a - b)[n.length >> 1] ?? 0;
const overlap = (a: { x0: number; x1: number }, b: { x0: number; x1: number }) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
const isNumeric = (s: string) => /^[^a-z\d]*[\d.,/+%:-]*\d[\d.,/+%:-]*[^a-z\d]*$/i.test(s);

/** Words that stand on one line, also when the paper was slightly bent: each line is followed from left to right. */
export function groupLines(words: Word[]): Line[] {
  const lines: { words: Word[]; y: number; x1: number; h: number }[] = [];
  for (const w of [...words].sort((a, b) => a.x0 - b.x0)) {
    const h = w.y1 - w.y0;
    const y = midY(w);
    let best: (typeof lines)[number] | null = null;
    for (const l of lines) {
      if (Math.abs(l.y - y) > 0.5 * Math.min(Math.max(h, l.h), 1.6 * Math.min(h, l.h)) || w.x0 < l.x1 - 0.5 * h) continue;
      if (!best || Math.abs(l.y - y) < Math.abs(best.y - y)) best = l;
    }
    if (!best) { lines.push({ words: [w], y, x1: w.x1, h }); continue; }
    best.words.push(w);
    best.y = best.y * 0.4 + y * 0.6;
    best.x1 = Math.max(best.x1, w.x1);
    best.h = best.h * 0.6 + h * 0.4;
  }
  return lines.map((l) => ({ words: l.words, y0: median(l.words.map((w) => w.y0)), y1: median(l.words.map((w) => w.y1)), h: median(l.words.map((w) => w.y1 - w.y0)) })).sort((a, b) => midY(a) - midY(b));
}

/** Text that belongs together. Letters read from a picture stand a little further apart than the height says. */
function phrases(line: Line, gap = line.words[0]?.conf === undefined ? 0.75 : 1.05): Phrase[] {
  const out: Phrase[] = [];
  for (const w of line.words) {
    const last = out.at(-1);
    if (last && w.x0 - last.x1 < gap * line.h) { last.text += ` ${w.text}`; last.x1 = Math.max(last.x1, w.x1); } else out.push({ text: w.text, x0: w.x0, x1: w.x1 });
  }
  return out;
}

// ── Column names ────────────────────────────────────────────────────────────

const recognised = (text: string) => { const r = recogniseHeader(text); return r && r.score >= 60 ? r : null; };
const hasNullRule = (text: string) => /\b(amt|amount|value|val|total|net|no|sr|sl|sno)\b|^#?$/.test(headerWords(text));

/** Splits a line of column names. "QTY FREE PRODUCT NAME" may have the same small space everywhere, so names and the values below decide too. */
function splitHeader(line: Line, body: Line[]): Phrase[] {
  const w = line.words;
  const under = (a: { x0: number; x1: number }) => (body.length === 0 ? 0 : body.filter((l) => l.words.some((b) => overlap(a, b) > 0)).length / body.length);
  const joins = w.slice(1).map((right, i) => {
    const left = w[i];
    const gap = right.x0 - left.x1;
    if (gap > 1.6 * line.h) return -Infinity;
    const at = (left.x1 + right.x0) / 2;
    const covered = body.length === 0 ? 0 : body.filter((l) => l.words.some((b) => b.x0 < at && b.x1 > at)).length / body.length;
    const apart = covered < 0.1 && under(left) > 0.3 && under(right) > 0.3;
    return (gap < 0.5 * line.h ? 0.5 : 0) + (covered > 0.3 ? 0.8 : 0) - (apart ? 0.8 : 0);
  });
  const best: { score: number; from: number; used: Set<ColumnTarget> }[] = [{ score: 0, from: 0, used: new Set() }];
  for (let end = 1; end <= w.length; end++) {
    best[end] = { score: -Infinity, from: end - 1, used: new Set() };
    let bonus = 0;
    for (let from = end - 1; from >= Math.max(0, end - 5); from--) {
      if (from < end - 1) bonus += joins[from];
      if (bonus === -Infinity) break;
      const text = w.slice(from, end).map((x) => x.text).join(' ');
      const r = recognised(text);
      const before = best[from];
      const own = r ? (before.used.has(r.target) ? 0.1 : r.score / 100) : hasNullRule(text) ? 0.4 : 0;
      const score = before.score + own - 0.5 + bonus;
      if (score > best[end].score) best[end] = { score, from, used: r ? new Set([...before.used, r.target]) : before.used };
    }
  }
  const out: Phrase[] = [];
  for (let end = w.length; end > 0; end = best[end].from) {
    const part = w.slice(best[end].from, end);
    out.unshift({ text: part.map((x) => x.text).join(' '), x0: part[0].x0, x1: Math.max(...part.map((x) => x.x1)) });
  }
  return out;
}

/** "Batch" above "No." is one column; "CGST" above "%" and "Amt" are two. */
function joinNames(top: Phrase[], bottom: Phrase[], h: number): Phrase[] {
  const below = top.map(() => [] as Phrase[]);
  const out: Phrase[] = [];
  const above = new Map<Phrase, number[]>();
  for (const b of bottom) {
    let over = top.flatMap((t, i) => (overlap(t, b) > 0.25 * Math.min(t.x1 - t.x0, b.x1 - b.x0) ? [i] : []));
    if (over.length === 0 && !recognised(b.text) && b.text.length <= 6) {
      const near = top.map((t, i) => ({ i, d: -overlap(t, b) })).sort((x, y) => x.d - y.d)[0];
      if (near && near.d < 3 * h) over = [near.i];
    }
    if (over.length === 0) out.push(b);
    above.set(b, over);
    over.forEach((i) => below[i].push(b));
  }
  top.forEach((t, i) => {
    const own = below[i];
    if (own.length <= 1) out.push(own.length === 0 ? t : { text: `${t.text} ${own[0].text}`, x0: above.get(own[0])!.length > 1 ? t.x0 : Math.min(t.x0, own[0].x0), x1: above.get(own[0])!.length > 1 ? t.x1 : Math.max(t.x1, own[0].x1) });
    else own.forEach((b) => out.push({ ...b, text: `${t.text} ${b.text}` }));
  });
  return out.sort((a, b) => a.x0 - b.x0);
}

function nameScore(names: Phrase[]): number {
  const found = new Map<ColumnTarget, number>();
  for (const n of names) { const r = recognised(n.text); if (r) found.set(r.target, Math.max(found.get(r.target) ?? 0, r.score)); }
  return found.size < 3 ? 0 : [...found.values()].reduce((s, v) => s + v / 100, 0) + (found.has('productName') ? 1 : 0);
}

const looksLikeValues = (l: Line) => l.words.length >= 4 && l.words.filter((w) => isNumeric(w.text)).length >= 3;

function findNames(lines: Line[]): { from: number; to: number; names: Phrase[] } | null {
  let best: { from: number; to: number; names: Phrase[]; score: number } | null = null;
  const split = new Map<number, Phrase[]>();
  const of = (i: number) => {
    if (!split.has(i)) split.set(i, splitHeader(lines[i], lines.slice(i + 1, i + 60).filter(looksLikeValues).slice(0, 25)));
    return split.get(i)!;
  };
  // "Invoice No: 12  Date: ..." above the table names fields too, but not columns.
  const plain = (l: Line) => !l.words.some((w) => w.text.includes(':') || isNumeric(w.text) || w.text.replace(/[^0-9]/g, '').length > 1);
  const extra = (i: number, next: number) => {
    const l = lines[i];
    return l && plain(l) && plain(lines[next]) && Math.abs(midY(l) - midY(lines[next])) < 1.7 * Math.max(l.h, lines[next].h);
  };
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].words.length < 2 || lines[i].words.filter((w) => isNumeric(w.text)).length > 1) continue;
    for (let from = i; from >= Math.max(0, i - 2); from--) {
      if (from < i && !extra(from, from + 1)) break;
      if (from < i && of(from).length === 1 && of(from)[0].text.split(' ').length > 2) break; // a title
      for (let to = i; to <= i + 2; to++) {
        if (to > i && !extra(to, to - 1)) break;
        let names = of(from);
        for (let k = from + 1; k <= to; k++) names = joinNames(names, of(k), lines[k].h);
        const score = nameScore(names) - 0.15 * (to - from);
        if (score > 2 && (!best || score > best.score + 0.01)) best = { from, to, names, score };
      }
    }
  }
  return best;
}

/** The border between two columns is where the most rows have nothing printed. */
function columnsOf(names: Phrase[], body: Line[], width: number): Column[] {
  const borders = names.slice(1).map((right, i) => {
    const left = names[i];
    const a = mid(left);
    const b = mid(right);
    const steps = Math.max(20, Math.round((b - a) / (width / 2000)));
    const at = (k: number) => a + ((b - a) * k) / steps;
    const cost = Array.from({ length: steps + 1 }, (_, k) => {
      const x = at(k);
      return body.filter((l) => l.words.some((w) => w.x0 <= x && w.x1 >= x)).length + (x <= left.x1 || x >= right.x0 ? Math.max(0.6, body.length * 0.15) : 0);
    });
    const low = Math.min(...cost);
    // Values that start below their column name: the border is just before them, also when a name before it is cut off there.
    const h = median(body.map((l) => l.h));
    const lined = (f: (w: Word) => number, part = 0.5) => body.length >= 3 && body.filter((l) => l.words.some((w) => Math.abs(f(w)) < 0.45 * h)).length >= body.length * part;
    if (lined((w) => w.x0 - right.x0, 0.7)) {
      const close = cost.map((c, k) => ({ c, x: at(k) })).filter((p) => p.x > right.x0 - 1.1 * h && p.x < right.x0 - 0.08 * h).sort((p, q) => p.c - q.c || q.x - p.x)[0];
      if (close && close.c <= low + Math.max(1, body.length * 0.12)) return close.x;
    }
    const runs: { x: number; size: number }[] = [];
    for (let k = 0, start = -1; k <= steps + 1; k++) {
      if (k <= steps && cost[k] === low) { if (start < 0) start = k; } else if (start >= 0) { runs.push({ x: at((start + k - 1) / 2), size: k - start }); start = -1; }
    }
    const widest = Math.max(...runs.map((r) => r.size));
    const wide = runs.filter((r) => r.size >= widest * 0.6);
    if (wide.length > 1) {
      // Several gaps as wide: the space between two words of all names is not the border.
      if (lined((w) => w.x0 - right.x0)) return wide.sort((p, q) => Math.abs(p.x - right.x0) - Math.abs(q.x - right.x0))[0].x;
      if (lined((w) => w.x1 - left.x1)) return wide.sort((p, q) => Math.abs(p.x - left.x1) - Math.abs(q.x - left.x1))[0].x;
    }
    return runs.sort((p, q) => q.size - p.size)[0].x;
  });
  return names.map((n, i) => ({ name: n.text, x0: n.x0, x1: n.x1, from: i === 0 ? -Infinity : borders[i - 1], to: i === names.length - 1 ? Infinity : borders[i] }));
}

// ── Rows ────────────────────────────────────────────────────────────────────

const TEXT_TARGETS: (ColumnTarget | undefined)[] = ['productName', 'company', 'batchNo', 'stockLocation'];
const lineText = (l: Line) => phrases(l).map((p) => p.text).join('  ');

interface PageRows { above: Line[]; columns: Column[]; names: LinePlace | null; rows: ({ line: Line; cells: Word[][]; product: true } | { line: Line; text: string; product: false })[] }

function readRows(page: PageWords, pageNo: number, before: Column[] | null): PageRows | null {
  const lines = groupLines(page.words);
  const head = findNames(lines);
  if (!head && !before) return null;
  const bodyLines = head ? lines.slice(head.to + 1) : lines;
  const columns = head ? columnsOf(head.names, bodyLines.filter(looksLikeValues).slice(0, 60), page.width) : before!;
  const targets = columns.map((c) => recognised(c.name)?.target);
  const nameAt = targets.indexOf('productName');

  const split = bodyLines.map((line) => {
    const cells: Word[][] = columns.map(() => []);
    for (const w of line.words) cells[Math.max(0, columns.findIndex((c) => mid(w) < c.to))].push(w);
    const text = cells.map((c) => c.map((w) => w.text).join(' '));
    const values = text.filter((t, i) => t && i !== nameAt && targets[i] !== 'company');
    const numbers = values.filter((t) => isNumeric(t.replace(/\s/g, '')) || readExpiry(t) !== null).length;
    const named = nameAt < 0 || /[a-z]{2}/i.test(text[nameAt]);
    return { line, cells, text, numbers, named, values: values.length };
  });
  const isRow: boolean[] = [];
  let ended = !head;
  split.forEach((s, i) => {
    const all = lineText(s.line);
    if (NOT_A_PRODUCT.test(all) || /\b(sub|grand|net)\s*-?\s*total\b/i.test(all)) { if (isRow.some(Boolean)) ended = true; isRow[i] = false; return; }
    // Below the totals only what is surely a product: a list may go on, but mostly tax tables and bank details follow.
    const sure = s.named && s.numbers >= 3 && targets.some((t, k) => (t === 'expiry' && readExpiry(s.text[k]) !== null) || (t === 'batchNo' && /\d/.test(s.text[k]))) && s.text.filter(Boolean).length >= Math.min(5, columns.length * 0.6);
    // "Items: 8  Gross: 6756.30" is not a product.
    const labels = s.line.words.filter((w) => /[a-z]:/i.test(w.text) || w.text === ':').length;
    isRow[i] = labels >= 2 ? false : ended ? sure : s.numbers >= 2 && s.numbers >= s.values * 0.4 && (s.named || s.numbers >= 4);
  });

  // The rest of a long name is printed on its own line, above or below the values.
  const joined = new Set<number>();
  const first = isRow.indexOf(true);
  // Values on the first line of each name, or in the middle?
  const onTop = nameAt >= 0 && split.every((s, i) => !isRow[i] || s.named) && !split.slice(0, Math.max(0, first)).some((s) => s.text[nameAt] && s.text.filter(Boolean).length === 1);
  split.forEach((s, i) => {
    if (isRow[i]) return;
    const used = s.cells.flatMap((c, k) => (c.length ? [k] : []));
    const crosses = phrases(s.line).some((p) => columns.some((c) => c.to < Infinity && p.x0 < c.to - s.line.h && p.x1 > c.to + s.line.h));
    // The name of a row that has none, only printed or read a little higher or lower.
    const same = split.findIndex((r, k) => isRow[k] && !r.named && Math.abs(midY(r.line) - midY(s.line)) < 0.8 * s.line.h);
    if (same >= 0 && s.named && used.every((k) => split[same].cells[k].length === 0 || k === nameAt)) { joined.add(i); s.cells.forEach((c, k) => split[same].cells[k].push(...c)); return; }
    if (crosses || used.length === 0 || !used.every((k) => TEXT_TARGETS.includes(targets[k])) || NOT_A_PRODUCT.test(lineText(s.line))) return;
    const near = split.flatMap((r, k) => (isRow[k] ? [{ k, d: Math.abs(midY(r.line) - midY(s.line)), up: k < i }] : [])).sort((a, b) => a.d - b.d);
    if (near.length === 0) return;
    const h = Math.max(s.line.h, 1);
    // As near to the row above as to the one below: it belongs to the one above.
    const own = near.find((n) => n.up && (onTop || n.d < near[0].d * 1.15)) ?? near[0];
    const step = joined.has(i - 1) || joined.has(i - 2) ? 5 : 2.1;
    if (own.d > step * h) return;
    joined.add(i);
    s.cells.forEach((c, k) => split[own.k].cells[k].push(...c));
  });

  const rows: PageRows['rows'] = split.flatMap<PageRows['rows'][number]>((s, i) => (joined.has(i) ? [] : isRow[i] ? [{ line: s.line, cells: s.cells, product: true }] : [{ line: s.line, text: lineText(s.line), product: false }]));
  if (!head && !rows.some((r) => r.product)) return null;
  return { above: head ? lines.slice(0, head.from) : [], columns, names: head ? { page: pageNo, y0: lines[head.from].y0, y1: lines[head.to].y1 } : null, rows };
}

/** Lines of a cell in reading order. */
function cellText(words: Word[], isCode: boolean): string {
  const lines = groupLines(words).map((l) => l.words.map((w) => w.text).join(' '));
  return lines.join(isCode ? '' : ' ').replace(/\s+/g, ' ').replace(/(\d) ?' ?S\b/gi, "$1'S").trim();
}

export interface SheetOptions {
  /** Number, date and distributor of the bill a page belongs to, from the lines above its table. */
  billOf?: (above: string[][]) => { invoiceNo: string; invoiceDate: string; supplierName: string };
}

export function buildSheet(pages: PageWords[], { billOf }: SheetOptions = {}): Sheet & { notes: string[] } {
  const out: Sheet & { notes: string[] } = { cells: [], conf: [], places: [], headerRow: -1, products: [], empty: [], notes: [] };
  const add = (cells: string[], conf: number[], place: LinePlace | null) => { out.cells.push(cells); out.conf.push(conf); out.places.push(place); };
  const placeOf = (page: number, l: Line): LinePlace => ({ page, y0: l.y0, y1: l.y1 });

  let columns: Column[] | null = null;
  const read: { page: number; rows: PageRows; map: number[]; bill: ReturnType<NonNullable<SheetOptions['billOf']>> | null; key: string[] }[] = [];
  let names: string[] = [];
  pages.forEach((page, no) => {
    const rows = readRows(page, no, columns);
    if (!rows) return;
    const own = rows.columns.map((c) => c.name);
    if (!columns) names = [...own];
    // The same column on every page, also when the last page leaves one out.
    const taken = new Set<number>();
    const map = own.map((n, i) => {
      const find = (f: (m: string) => boolean) => names.findIndex((m, k) => !taken.has(k) && f(m));
      const t = recognised(n)?.target;
      let k = find((m) => headerWords(m) === headerWords(n));
      if (k < 0 && t) k = find((m) => recognised(m)?.target === t);
      if (k < 0 && own.length === names.length && !taken.has(i)) k = i;
      if (k < 0) k = names.push(n) - 1;
      taken.add(k);
      return k;
    });
    columns = rows.columns;
    const above = rows.above.map((l) => phrases(l).map((p) => p.text));
    const bill = rows.names && billOf ? billOf(above) : null;
    const key = rows.rows.flatMap((r) => (r.product ? [r.cells.map((c) => c.map((w) => w.text).join('')).join('|').toLowerCase().replace(/[^a-z0-9|]/g, '')] : []));
    read.push({ page: no, rows, map, bill, key });
  });
  if (read.length === 0) {
    // No table was recognised. The lines are kept, so the message says what is wrong.
    pages.forEach((p, no) => groupLines(p.words).forEach((l) => { const c = phrases(l); add(c.map((x) => x.text), c.map(() => 1), placeOf(no, l)); }));
    return out;
  }

  // "Original", "Duplicate" and "Triplicate" in one file are one delivery.
  const same = (a: string[], b: string[]) => a.length > 0 && a.length === b.length && a.filter((k, i) => k === b[i]).length >= a.length * 0.6;
  const kept = read.filter((r, i) => !read.slice(0, i).some((e) => same(e.key, r.key)));
  if (kept.length < read.length) out.notes.push(`${read.length - kept.length} ${read.length - kept.length === 1 ? 'page is a copy' : 'pages are copies'} of the same bill and ${read.length - kept.length === 1 ? 'was' : 'were'} left out.`);

  // A page without its own number belongs to the bill before it.
  let current = kept[0].bill;
  const bills = kept.map((r) => { if (r.bill?.invoiceNo) current = r.bill; return current; });
  const several = new Set(bills.map((b) => b?.invoiceNo ?? '')).size > 1;
  if (several) out.notes.push(`The file has ${new Set(bills.map((b) => b?.invoiceNo)).size} bills.`);

  for (const r of read.filter((x) => x.page <= kept[0].page)) for (const l of r.rows.above) { const c = phrases(l); add(c.map((p) => p.text), c.map((p) => Math.min(...l.words.filter((w) => w.x0 >= p.x0 && w.x1 <= p.x1).map((w) => w.conf ?? 1), 1)), placeOf(r.page, l)); }
  const billNames = several ? ['Invoice No', 'Invoice Date', 'Distributor Name'] : [];
  out.headerRow = out.cells.length;
  add([...names, ...billNames], [...names, ...billNames].map(() => 1), kept[0].rows.names);
  const codes = names.map((n) => ['batchNo', 'hsn'].includes(recognised(n)?.target ?? ''));
  kept.forEach((r, n) => {
    for (const row of r.rows.rows) {
      const place = placeOf(r.page, row.line);
      if (!row.product) { add([row.text], [1], place); continue; }
      const cells = names.map(() => '');
      const conf = names.map(() => 1);
      const rowNo = out.cells.length;
      r.map.forEach((to, from) => {
        const words = row.cells[from];
        if (words.length > 0) { cells[to] = cellText(words, codes[to]); conf[to] = Math.min(...words.map((w) => w.conf ?? 1)); return; }
        const c = r.rows.columns[from];
        out.empty.push({ ...place, row: rowNo, col: to, x0: Math.max(c.from, c.x0 - 4 * row.line.h, 0), x1: Math.min(c.to, c.x1 + 4 * row.line.h) });
      });
      const b = bills[n];
      if (several) { cells.push(b?.invoiceNo ?? '', b?.invoiceDate ?? '', b?.supplierName ?? ''); conf.push(1, 1, 1); }
      out.products.push(rowNo);
      add(cells, conf, place);
    }
  });
  return out;
}
