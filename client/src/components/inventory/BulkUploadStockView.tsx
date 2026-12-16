import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Camera, Check, ChevronRight, CircleCheck, Download, FileSpreadsheet, FileText, Info, Search, SquarePen, Trash2, Upload } from 'lucide-react';
import { checkStockImport, fetchStockImportCatalog, fetchStockImportStyles, saveStockImport } from '../../api.ts';
import {
  computeDefaultLoosePriceText, CREATE_NEW, dueDateError, groupBills, initialMapping, MAX_IMPORT_ROWS, MAX_ROWS_MESSAGE, packQuestion, parseDay, parseExpiry, parsePack, ProductMatcher, SAMPLE_FILE_NAME, sampleCsv, formatExpiry, splitQty, stockRowValues, validateImportRow,
  type CatalogProduct, type ImportBill, type ProductMatch, type RowErrors, type StockField, type StockRow,
} from '../../../../shared/stockImport.ts';
import { detectCategory, mergeCategory, MEDICAL_CATEGORIES } from '../../../../shared/medicalCategories.ts';
import { applySavedStyle, buildRows, needsCheck, productRows, readWorkbook, toSavedStyle, type ColumnTarget, type FixedValues, type Layout, type StockTable } from '../../../../shared/supplierFile.ts';
import type { BillReading } from '../../../../shared/billReading.ts';
import { readStockFile } from '../../utils/readStockFile.ts';
import { isBillFile, readBillFiles } from '../../utils/readBillFile.ts';
import { BillPicture } from './BillPicture.tsx';
import { ColumnCheck } from './ColumnCheck.tsx';
import { ConfirmModal } from '../common/ConfirmModal.tsx';
import type { Category, Party } from '../../api.ts';
import { categoryOptions, SearchSelect, type SelectOption } from './ProductSettingsModals.tsx';
import './ProductSettings.css';
import './BulkUploadStock.css';

interface Props {
  suppliers: Party[];
  categories: Category[];
  showToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
  /** Called after a successful import, with the number of products added. */
  onImported: (count: number) => void;
}

interface MappedRow {
  rowNo: number;
  csv: StockRow;
  matches: ProductMatch[];
  /** Product id, CREATE_NEW, or '' while the user still has to choose. */
  target: string;
  data: StockRow;
  /** The user chose the category: a later change of the name does not replace it. */
  categoryChosen?: boolean;
  /** Values the file did not have, taken from the chosen product. */
  auto?: Partial<Record<(typeof FROM_PRODUCT)[number] | 'saleRate' | 'loosePrice', string>>;
  /** Read from a picture: its line in the bill, and the values to compare with it. */
  line?: number;
  doubts?: Doubts;
  /** Strip size of the chosen product, and the size the user said is correct. */
  savedPack?: number | null;
  packChecked?: string;
  /** True when the user manually edited the per-unit loose price instead of using Sale Rate / Pack. */
  loosePriceManual?: boolean;
}
type Doubts = Partial<Record<StockField, string>>;
const FROM_PRODUCT = ['hsn', 'gstRate', 'pack'] as const;
/** A file and how its columns are read. */
interface StockFile { fileName: string; table: StockTable; layout: Layout; fixed: FixedValues; /** From a PDF or photos. */ reading?: BillReading }
interface Session { file: StockFile; importId: string; fileName: string; rowCount: number; confirmDuplicate: boolean; bill: ImportBill; products: CatalogProduct[]; rows: MappedRow[] }

const FIELD_OF: Partial<Record<ColumnTarget, StockField>> = { purchaseDiscount: 'purchaseRate', cgst: 'gstRate', sgst: 'gstRate', igst: 'gstRate' };
const isPicture = (f: StockFile) => f.reading?.source === 'picture';

/** For each product of a bill that was read from a picture: its line, and the values that were not clear. */
function pictureRows({ table, layout, reading }: StockFile): { line: number; doubts: Doubts }[] {
  if (reading?.source !== 'picture') return [];
  const first = reading.sheet.length - table.data.length;
  const fields = new Map(Object.entries(layout).map(([t, col]) => [col as number, FIELD_OF[t as ColumnTarget] ?? (t as StockField)]));
  return productRows(table, layout).rows.map((r) => {
    const line = first + table.data.indexOf(r);
    const doubts: Doubts = {};
    for (const d of reading.doubts) if (d.row === line && fields.has(d.col)) doubts[fields.get(d.col)!] ??= d.reason;
    return { line, doubts };
  });
}

const PAGE_SIZE = 25;
const localIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => localIso(new Date());
const rowErrors = (row: StockRow) => validateImportRow(row, todayIso());
const productLabel = (p: CatalogProduct) => (p.company ? `${p.name} (${p.company})` : p.name);

/** "Oct-25", "10/2025" and "31/10/2025" are all shown as 10/25, and "10's" as 10. Anything else stays as typed. */
function forEditing(csv: StockRow): StockRow {
  const iso = parseExpiry(csv.expiry);
  const pack = parsePack(csv.pack);
  const packStr = pack === null ? csv.pack : String(pack);
  const short = formatExpiry(iso);
  return { ...csv, expiry: iso && parseExpiry(short) === iso ? short : csv.expiry, pack: packStr, saleRate: '', loosePrice: '' };
}

const WAYS = [
  { title: 'PDF', Icon: FileText, text: 'The bill you got by email or WhatsApp. Scanned PDFs work too.', button: 'Upload PDF', label: 'PDF file', accept: '.pdf,application/pdf', multiple: false },
  { title: 'Excel', Icon: FileSpreadsheet, text: 'Excel or CSV from your supplier or from your old software.', button: 'Upload Excel', label: 'Stock file', accept: '.csv,.xlsx,.xls,.xlsm,.xlsb,.ods,.tsv,.txt', multiple: false },
  { title: 'Invoice Image', Icon: Camera, text: 'A clear photo of the printed bill. For a bill with several pages choose all photos together.', button: 'Upload Image', label: 'Bill photos', accept: 'image/*', multiple: true },
];

const UploadWay: React.FC<(typeof WAYS)[number] & { disabled: boolean; onFiles: (files: File[]) => void }> = ({ title, Icon, text, button, label, accept, multiple, disabled, onFiles }) => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="bs-way">
      <Icon className="bs-step-icon" strokeWidth={1.3} aria-hidden="true" />
      <h3>{title}</h3>
      <p>{text}</p>
      <button type="button" className="btn btn-primary" disabled={disabled} onClick={() => input.current?.click()}><Upload size={16} aria-hidden="true" /> {button}</button>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        aria-label={label}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = ''; // so the corrected file can be chosen again
          if (files.length > 0) onFiles(files);
        }}
      />
    </div>
  );
};

export const BusyPill: React.FC<{ text: string }> = ({ text }) =>
  createPortal(
    <div className="bs-busy"><div className="bs-pill" role="status"><span className="bs-spinner" aria-hidden="true" />{text}</div></div>,
    document.body,
  );

export const BulkUploadStockView: React.FC<Props> = ({ suppliers, categories, showToast, onImported }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [checking, setChecking] = useState<StockFile | null>(null);
  const [duplicate, setDuplicate] = useState<{ rows: StockRow[]; file: StockFile; message: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const downloadSample = () => {
    const url = URL.createObjectURL(new Blob([sampleCsv()], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = SAMPLE_FILE_NAME;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  /** One file, or several photos of one bill. What is in it counts, not which button was used. */
  const chooseFiles = async (files: File[]) => {
    setFileError(null);
    setBusy('Reading file…');
    try {
      const bills = files.filter(isBillFile);
      if (files.length > 1 && bills.length < files.length) { setFileError('Please upload one Excel file at a time.'); return; }
      let reading: BillReading | undefined;
      if (bills.length > 0) {
        const done = await readBillFiles(files, (t) => { if (alive.current) setBusy(t); }, () => alive.current);
        if (!done) return;
        reading = done;
      }
      const fileName = files.length > 1 ? `${files[0].name} and ${files.length - 1} more` : files[0].name || 'photo.jpg';
      const found = readWorkbook(reading ? [reading.sheet] : readStockFile(await files[0].arrayBuffer(), fileName));
      if ('error' in found) { setFileError(found.error); return; }
      const { table } = found;
      // A style that was imported before is read the same way again. Without the list it is worked out anew.
      const { styles } = await fetchStockImportStyles().catch(() => ({ styles: [] }));
      const known = applySavedStyle(table, styles);
      const stockFile: StockFile = { fileName, table, layout: known ?? table.layout, fixed: {}, reading };
      if (known || !needsCheck(table)) await openFile(stockFile);
      else setChecking(stockFile);
    } catch (err: any) {
      setFileError(err?.message || 'The file could not be read. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const openFile = async (file: StockFile) => {
    setFileError(null);
    const rows = buildRows(file.table, file.layout, file.fixed, suppliers);
    if (rows.length > MAX_IMPORT_ROWS) { setFileError(MAX_ROWS_MESSAGE); return; }
    setBusy('Checking file…');
    try {
      const { previous } = await checkStockImport(file.fileName, rows.length);
      if (!previous) { await startMapping(rows, file, false); return; }
      const when = new Date(previous.importedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
      setDuplicate({ rows, file, message: `"${file.fileName}" with ${rows.length} rows was already imported on ${when}${previous.userName ? ` by ${previous.userName}` : ''} (${previous.saved} products). Importing it again will add the same stock a second time.` });
    } catch (err: any) {
      setFileError(err?.message || 'The file could not be checked. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const startMapping = async (csvRows: StockRow[], file: StockFile, confirmDuplicate: boolean) => {
    const pages = Math.ceil(csvRows.length / PAGE_SIZE);
    setBusy(`Loading 1 of ${pages} pages`);
    try {
      const { products } = await fetchStockImportCatalog();
      const matcher = new ProductMatcher(products);
      const picture = pictureRows(file);
      const rows: MappedRow[] = [];
      for (let page = 0; page < pages; page++) {
        if (!alive.current) return;
        setBusy(`Loading ${page + 1} of ${pages} pages`);
        await new Promise((r) => setTimeout(r)); // let the screen show the progress
        for (const csv of csvRows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
          const matches = matcher.match(csv.productName, csv.company);
          rows.push({ rowNo: rows.length + 1, csv, matches, target: initialMapping(matches), data: forEditing(csv), loosePriceManual: false, ...picture[rows.length] });
        }
      }
      setChecking(null);
      setSession({ file, importId: crypto.randomUUID?.() ?? `imp-${Date.now()}-${Math.random().toString(36).slice(2)}`, fileName: file.fileName, rowCount: csvRows.length, confirmDuplicate, bill: { type: 'invoice', hasGst: true, dueDate: '' }, products, rows });
      setStep(1);
    } catch (err: any) {
      setFileError(err?.message || 'Your products could not be loaded. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const cancel = () => { setSession(null); setChecking(null); setStep(1); setFileError(null); };

  const toStep2 = () => {
    setSession((s) => {
      if (!s) return s;
      const byId = new Map(s.products.map((p) => [p.id, p]));
      return {
        ...s,
        rows: s.rows.map((r) => {
          const product = byId.get(r.target);
          const mapped = product?.name;
          // A mapped row is saved under the existing product's name.
          const productName = mapped ?? (s.products.some((p) => p.name === r.data.productName && p.name !== r.csv.productName) ? r.csv.productName : r.data.productName);
          const found = detectCategory(productName)?.path ?? detectCategory(r.csv.productName)?.path ?? '';
          // An existing product keeps its own category; only what is missing is filled in.
          const category = product ? mergeCategory(product.category ?? null, found) : r.categoryChosen ? r.data.category : found;
          const data = { ...r.data, productName, category };
          const auto: MappedRow['auto'] = {};
          for (const f of FROM_PRODUCT) {
            if (r.csv[f].trim()) continue;
            const none = f === 'pack' ? '1' : '';
            const value = { hsn: product?.hsn, gstRate: product?.gstRate, pack: product?.unitsPerPack }[f];
            auto[f] = value ? String(value) : none;
            // Not when the user typed something else in the meantime.
            if (data[f] === (r.auto?.[f] ?? none)) data[f] = auto[f]!;
          }
          // Restock fetches old product Sale Rate & Loose Price; New Product keeps both empty.
          const oldSaleRate = product && product.priceMinor && product.priceMinor > 0
            ? String(Number((product.priceMinor / 100).toFixed(2)))
            : '';
          const oldLoosePrice = product && product.loosePriceMinor != null && product.loosePriceMinor > 0
            ? (product.loosePriceMinor / 100).toFixed(2)
            : (oldSaleRate ? computeDefaultLoosePriceText(oldSaleRate, data.pack) : '');
          auto.saleRate = oldSaleRate;
          auto.loosePrice = oldLoosePrice;
          if (data.saleRate === (r.auto?.saleRate ?? '')) data.saleRate = auto.saleRate;
          if (!r.loosePriceManual && data.loosePrice === (r.auto?.loosePrice ?? '')) data.loosePrice = auto.loosePrice;
          if (!r.loosePriceManual && !data.loosePrice?.trim() && data.saleRate.trim()) {
            data.loosePrice = computeDefaultLoosePriceText(data.saleRate, data.pack);
          }
          return { ...r, data, auto, savedPack: product?.unitsPerPack ?? null, packChecked: (product?.unitsPerPack ?? null) === (r.savedPack ?? null) ? r.packChecked : undefined };
        }),
      };
    });
    setStep(2);
  };

  const save = async () => {
    if (!session || busy) return;
    const total = session.rows.length;
    setBusy(`Saving 1 of ${total} items`);
    try {
      const saved = await saveStockImport(
        {
          importId: session.importId, fileName: session.fileName, rowCount: session.rowCount, confirmDuplicate: session.confirmDuplicate, bill: session.bill, style: toSavedStyle(session.file.table, session.file.layout),
          rows: session.rows.map((r) => ({ rowNo: r.rowNo, target: r.target, data: r.data })),
        },
        (n) => setBusy(`Saving ${Math.min(n + 1, total)} of ${total} items`),
      );
      onImported(saved);
    } catch (err: any) {
      showToast(err?.message || 'The import could not be saved. Nothing was added.', 'error');
      setSaveError(err?.message || 'The import could not be saved. Nothing was added.');
    } finally {
      if (alive.current) setBusy(null);
    }
  };
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => setSaveError(null), [session, step]);

  const duplicateDialog = (
    <ConfirmModal
      isOpen={Boolean(duplicate)}
      title="This file was already imported"
      message={duplicate?.message}
      confirmText="Import Again"
      cancelText="Cancel"
      variant="warning"
      onCancel={() => setDuplicate(null)}
      onConfirm={() => {
        const d = duplicate!;
        setDuplicate(null);
        startMapping(d.rows, d.file, true);
      }}
    />
  );

  if (checking) {
    return (
      <div className="card bs-page bs-wide">
        {isPicture(checking) && <BillPicture reading={checking.reading!} line={Math.max(0, checking.reading!.sheet.length - checking.table.data.length - 1)} />}
        <ColumnCheck {...checking} error={fileError} onCancel={() => { setChecking(null); setFileError(null); }} onContinue={(layout, fixed) => openFile({ ...checking, layout, fixed })} />
        {busy && <BusyPill text={busy} />}
        {duplicateDialog}
      </div>
    );
  }

  if (!session) {
    return (
      <div className="card bs-page">
        <h2 className="ps-title">Bulk Upload Stock Data</h2>
        <p className="ps-subtitle">Bulk Upload Stock Using PDF, Excel or Invoice Image</p>
        <div className="bs-ways">
          {WAYS.map((w) => <UploadWay key={w.title} {...w} disabled={Boolean(busy)} onFiles={chooseFiles} />)}
        </div>
        <p className="bs-any-file">
          <span><strong>Any supplier's bill works as it is.</strong> The columns can be in any order and have other names; what is missing is filled or asked. You check everything before it is added.</span>
          <span><strong>No bill?</strong> Type your list into our sample file and upload it with Upload Excel. <button type="button" className="btn btn-secondary" onClick={downloadSample}><Download size={16} aria-hidden="true" /> Download sample csv</button></span>
        </p>
        {fileError && <p className="ps-error bs-file-error" role="alert">{fileError}</p>}
        {busy && <BusyPill text={busy} />}
        {duplicateDialog}
      </div>
    );
  }

  return (
    <div className="card bs-page bs-wide">
      {step === 1 ? (
        <MappingStep session={session} onColumns={() => setChecking(session.file)} onCancel={cancel} onContinue={toStep2} onMap={(rowNo, target) => setSession((s) => s && { ...s, rows: s.rows.map((r) => (r.rowNo === rowNo ? { ...r, target } : r)) })} />
      ) : (
        <VerifyStep
          rows={session.rows}
          bill={session.bill}
          suppliers={suppliers}
          categories={categories}
          products={session.products}
          onBill={(patch) => setSession((s) => s && { ...s, bill: { ...s.bill, ...patch } })}
          onFillRows={(field, value) => setSession((s) => s && { ...s, rows: s.rows.map((r) => (r.data[field] === value ? r : { ...r, data: { ...r.data, [field]: value } })) })}
          saveError={saveError}
          onBack={() => setStep(1)}
          onCancel={cancel}
          onSave={save}
          onEdit={(rowNo, field, value) => setSession((s) => s && { ...s, rows: s.rows.map((r) => {
            if (r.rowNo !== rowNo) return r;
            const data = { ...r.data, [field]: value };
            if (r.doubts?.[field]) r = { ...r, doubts: { ...r.doubts, [field]: undefined } };
            if (field === 'category') return { ...r, data, categoryChosen: true };
            if (field === 'productName' && !r.categoryChosen) data.category = detectCategory(value)?.path ?? '';
            if (field === 'loosePrice') return { ...r, data, loosePriceManual: value.trim() !== '' };
            if ((field === 'saleRate' || field === 'pack') && !r.loosePriceManual) {
              data.loosePrice = computeDefaultLoosePriceText(data.saleRate, data.pack);
            }
            return { ...r, data };
          }) })}
          reading={isPicture(session.file) ? session.file.reading : undefined}
          onChecked={(rowNo) => setSession((s) => s && { ...s, rows: s.rows.map((r) => (r.rowNo === rowNo ? { ...r, doubts: undefined, packChecked: r.data.pack } : r)) })}
          onDelete={(rowNo) => setSession((s) => s && { ...s, rows: s.rows.filter((r) => r.rowNo !== rowNo) })}
        />
      )}
      {busy && <BusyPill text={busy} />}
    </div>
  );
};

const StepHead: React.FC<{ step: 1 | 2; onBack?: () => void; children: React.ReactNode }> = ({ step, onBack, children }) => (
  <div className="ps-head bs-head">
    <div className="bs-head-title">
      {onBack && <button type="button" className="ps-icon-btn" onClick={onBack} title="Back to Step 1" aria-label="Back to Step 1"><ArrowLeft size={18} /></button>}
      <div>
        <h2 className="ps-title">Upload Stock (Step {step} of 2)</h2>
        <p className="ps-subtitle">Bulk Upload Stock Using PDF, Excel or Invoice Image</p>
      </div>
    </div>
    <div className="ps-head-actions">{children}</div>
  </div>
);

const formatLastPurchased = (iso?: string | null) => {
  if (!iso) return '-';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB');
};

const InventoryInfoBadge: React.FC<{ product: CatalogProduct }> = ({ product }) => {
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  const open = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 236;
    const left = Math.min(Math.max(12, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 12);
    const showAbove = rect.bottom + 130 > window.innerHeight;
    setCoords({ top: showAbove ? rect.top - 8 : rect.bottom + 8, left });
  };
  const close = () => setCoords(null);

  const pack = product.unitsPerPack || 1;
  const qty = splitQty(product.stockMilli ?? 0, pack);
  const stockText = `${qty.packs} packs${qty.units ? ` ${qty.units} units` : ''}`;
  const showAbove = coords && btnRef.current ? coords.top < btnRef.current.getBoundingClientRect().top : false;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="bs-info-btn"
        aria-label={`Inventory details for ${product.name}`}
        onMouseEnter={open}
        onMouseLeave={close}
        onFocus={open}
        onBlur={close}
      >
        <Info size={14} strokeWidth={2.4} aria-hidden="true" />
      </button>
      {coords && createPortal(
        <div
          className="bs-info-popover"
          role="tooltip"
          style={{
            top: coords.top,
            left: coords.left,
            transform: showAbove ? 'translateY(-100%)' : undefined,
          }}
        >
          <div className="bs-info-title">{product.name}</div>
          <div className="bs-info-grid">
            <span>Current Stock</span>
            <strong className={(product.stockMilli ?? 0) > 0 ? 'in' : 'out'}>{stockText}</strong>
            <span>Expiry Date</span>
            <strong>{formatExpiry(product.expiry ?? null)}</strong>
            <span>Last Purchased</span>
            <strong>{formatLastPurchased(product.lastPurchasedDate)}</strong>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};

/** What was worked out and not simply copied from the file. */
function readNotes({ fileName, table, layout, reading }: StockFile): string[] {
  const { skipped } = productRows(table, layout);
  return [
    `Read from ${fileName}.`,
    layout.saleRate === undefined ? 'Sale Rate and Loose Price start empty — please enter them before saving.' : '',
    layout.purchaseDiscount !== undefined ? `The discount in "${table.headers[layout.purchaseDiscount]}" is taken off the rate.` : '',
    ...(reading?.source === 'pdf' ? reading.notes : []),
    skipped.length > 0 ? `${skipped.length} ${skipped.length === 1 ? 'line that is not a product was' : 'lines that are not products were'} skipped.` : '',
  ].filter(Boolean);
}

const PictureNotice: React.FC<{ reading: BillReading }> = ({ reading }) => (
  <p className="bs-notice">
    <strong>Read from a picture: please compare it with your bill.</strong> {reading.notes.join(' ')}
  </p>
);

// ── Step 1 of 2: product mapping ────────────────────────────────────────────

const MappingStep: React.FC<{ session: Session; onColumns: () => void; onMap: (rowNo: number, target: string) => void; onCancel: () => void; onContinue: () => void }> = ({ session, onColumns, onMap, onCancel, onContinue }) => {
  const { rows, products } = session;
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const options = useMemo<SelectOption[]>(() => products.map((p) => ({ value: p.id, label: productLabel(p) })), [products]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const open = rows.filter((r) => !r.target);
  const scrollRef = useRef<HTMLDivElement>(null);
  const goTo = (p: number) => { setPage(p); scrollRef.current?.scrollTo({ top: 0 }); };
  const [active, setActive] = useState<MappedRow | null>(null);
  const picture = isPicture(session.file) ? session.file.reading! : null;

  return (
    <>
      <StepHead step={1}>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel Import</button>
        <button type="button" className="btn btn-primary" disabled={open.length > 0} onClick={onContinue}>Continue to Step 2 <ChevronRight size={16} aria-hidden="true" /></button>
      </StepHead>
      <p className="bs-read">
        {readNotes(session.file).join(' ')} <button type="button" className="ps-link" onClick={onColumns}>Check columns</button>
      </p>
      {picture && <><PictureNotice reading={picture} /><BillPicture reading={picture} line={active?.line ?? null} /></>}
      {open.length > 0 && (
        <p className="bs-notice" role="status">
          {open.length} {open.length === 1 ? 'row needs' : 'rows need'} your choice: pick a product or Create New Product.{' '}
          <button type="button" className="ps-link" onClick={() => goTo(Math.floor(rows.indexOf(open[0]) / PAGE_SIZE))}>Go to row {open[0].rowNo}</button>
        </p>
      )}
      <div className="bs-scroll" ref={scrollRef}>
        <table className="data-table bs-table bs-map">
          <thead><tr><th>#</th><th>PRODUCT NAME FROM {session.file.reading ? 'BILL' : 'CSV FILE'}</th><th>PACK</th><th>SUGGESTED PRODUCT MAPPING</th><th>ALTERNATIVE SUGGESTIONS FOR MAPPING</th></tr></thead>
          <tbody>
            {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((r) => {
              const chips = r.matches.map((m) => m.product);
              const chosen = byId.get(r.target);
              if (chosen && !chips.includes(chosen)) chips.unshift(chosen); // found with the search box
              return (
                <tr key={r.rowNo} className={r.target ? '' : 'bs-open'} onClick={picture ? () => setActive(r) : undefined} onFocus={picture ? () => setActive(r) : undefined}>
                  <td>{r.rowNo}</td>
                  <td className="bs-csv-name"><strong>{r.csv.productName || '(no name)'}</strong>{r.csv.company && <span> / {r.csv.company}</span>}</td>
                  <td>{r.csv.pack || '1'}</td>
                  <td className="bs-search-cell">
                    <div className="bs-map-wrap">
                      <div className="bs-search-box">
                        <SearchSelect id={`bs-map-${r.rowNo}`} value={chosen ? r.target : ''} options={options} placeholder={r.target === CREATE_NEW ? 'Create New Product' : 'Search product'} onChange={(v) => { if (v || chosen) onMap(r.rowNo, v); }} />
                        <Search size={15} aria-hidden="true" />
                      </div>
                      {chosen && <InventoryInfoBadge product={chosen} />}
                    </div>
                  </td>
                  <td>
                    <div className="bs-chips" role="radiogroup" aria-label={`Mapping for row ${r.rowNo}`}>
                      {[...chips.map((p) => ({ id: p.id, label: p.name, title: productLabel(p) })), { id: CREATE_NEW, label: 'Create New Product', title: 'Add this as a new product in Step 2' }].map((c) => (
                        <button key={c.id} type="button" role="radio" aria-checked={r.target === c.id} title={c.title} className={`bs-chip ${r.target === c.id ? 'on' : ''} ${c.id === CREATE_NEW ? 'new' : ''}`} onClick={() => onMap(r.rowNo, c.id)}>
                          {c.label}{r.target === c.id && <CircleCheck size={15} aria-hidden="true" />}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="bs-foot">
        <span>{rows.length} products</span>
        <span className="bs-pager">
          <button type="button" className="ps-link" disabled={page === 0} onClick={() => goTo(page - 1)}>Prev</button>
          Page {page + 1} of {pages}
          <button type="button" className="ps-link" disabled={page >= pages - 1} onClick={() => goTo(page + 1)}>Next</button>
        </span>
      </div>
    </>
  );
};

// ── Step 2 of 2: preview, edit and verify ───────────────────────────────────

/** Columns in screen order. `prefix` is shown inside the box. */
const CELLS: { field: StockField; width: number; prefix?: string; placeholder?: string; numeric?: boolean }[] = [
  { field: 'productName', width: 140 }, { field: 'category', width: 150 }, { field: 'hsn', width: 96 }, { field: 'batchNo', width: 78 }, { field: 'expiry', width: 84, placeholder: 'MM/YY' },
  { field: 'pack', width: 58, prefix: '1 x' }, { field: 'packsQty', width: 58, numeric: true, placeholder: '0' }, { field: 'unitsQty', width: 58, numeric: true, placeholder: '0' },
  { field: 'mrp', width: 74, prefix: '₹', numeric: true }, { field: 'purchaseRate', width: 74, prefix: '₹', numeric: true }, { field: 'saleRate', width: 74, prefix: '₹', numeric: true, placeholder: '0.00' },
  { field: 'loosePrice', width: 82, prefix: '₹', numeric: true, placeholder: '0.00' },
  { field: 'gstRate', width: 44, numeric: true }, { field: 'supplierName', width: 108 }, { field: 'invoiceNo', width: 78 }, { field: 'invoiceDate', width: 94, placeholder: 'DD/MM/YYYY' },
];
const MORE: { field: StockField; label: string }[] = [
  { field: 'company', label: 'Company' }, { field: 'stockLocation', label: 'Stock Location' }, { field: 'discount', label: 'Item Discount' }, { field: 'pmbiCode', label: 'PMBI Drug Code' },
];

/** Values the user should look at before saving, with the reason. */
function doubtsOf(r: MappedRow): [StockField, string][] {
  const pack = r.packChecked === r.data.pack ? null : packQuestion(r.data, r.savedPack);
  return Object.entries({ ...r.doubts, ...(pack ? { pack } : {}) }).filter(([, reason]) => reason) as [StockField, string][];
}

const CellInput: React.FC<{ row: MappedRow; field: StockField; label: string; error?: string; doubt?: string; tone?: string; prefix?: string; placeholder?: string; numeric?: boolean; readOnly?: boolean; onEdit: (rowNo: number, field: StockField, value: string) => void }> = ({ row, field, label, error, doubt, tone = '', prefix, placeholder, numeric, readOnly, onEdit }) => (
  <span className={`bs-cell ${error ? 'bad' : doubt ? 'doubt' : ''} ${tone}`}>
    {prefix && <i aria-hidden="true">{prefix}</i>}
    <input
      value={row.data[field] ?? ''}
      readOnly={readOnly}
      placeholder={placeholder}
      inputMode={numeric ? 'decimal' : undefined}
      aria-label={`${label}, row ${row.rowNo}`}
      aria-invalid={Boolean(error)}
      title={error ?? doubt ?? (readOnly ? `${row.data[field]} (existing product)` : field === 'pack' && row.savedPack && row.auto?.pack === row.data.pack ? `${row.data.pack} in one strip or pack, from your saved product. Compare it with the strip.` : row.data[field])}
      onChange={(e) => onEdit(row.rowNo, field, e.target.value)}
    />
  </span>
);

const VerifyRow = memo<{ row: MappedRow; showErrors: boolean; categoryList: SelectOption[]; keepsCategory: boolean; onEdit: (rowNo: number, field: StockField, value: string) => void; onAskDelete: (row: MappedRow) => void; onActive?: (row: MappedRow) => void; onChecked: (rowNo: number) => void }>(({ row, showErrors, categoryList, keepsCategory, onEdit, onAskDelete, onActive, onChecked }) => {
  const allErrors: RowErrors = rowErrors(row.data);
  const errors: RowErrors = showErrors ? allErrors : {};
  const expiryIso = allErrors.expiry ? null : parseExpiry(row.data.expiry);
  const expiryTone = !expiryIso ? '' : expiryIso < todayIso() ? 'expired' : expiryIso <= localIso(new Date(Date.now() + EXPIRING_DAYS * 86400_000)) ? 'expiring' : '';
  const messages = Object.values(errors);
  const doubts = doubtsOf(row);
  const doubt = new Map(doubts);
  const [expanded, setExpanded] = useState(false);
  const ref = useRef<HTMLTableRowElement>(null);
  const showMore = expanded || MORE.some((m) => errors[m.field] || doubt.has(m.field));
  const mapped = row.target !== CREATE_NEW;
  const packNum = Math.max(1, parseInt(row.data.pack || '1', 10) || 1);
  const qtyPacks = Number(row.data.packsQty || 0) || 0;
  const looseUnits = Number(row.data.unitsQty || 0) || 0;
  const totalUnits = Math.round(qtyPacks * packNum + looseUnits);
  const startEdit = () => {
    setExpanded((v) => !v);
    if (!expanded) ref.current?.querySelector<HTMLInputElement>('.bad input, input:not([readonly])')?.focus();
  };

  return (
    <>
      <tr ref={ref} id={`bs-row-${row.rowNo}`} className={`${messages.length ? 'bs-bad-row' : ''} ${expanded ? 'bs-editing' : ''}`} onClick={onActive && (() => onActive(row))} onFocus={onActive && (() => onActive(row))}>
        <td>{row.rowNo}</td>
        {CELLS.map((c, i) => (
          <React.Fragment key={c.field}>
            {c.field === 'category' && !keepsCategory ? (
              <td className={`bs-cat ${row.data.category ? '' : 'empty'}`}>
                <SearchSelect id={`bs-cat-${row.rowNo}`} label={`CATEGORY, row ${row.rowNo}`} value={row.data.category} options={categoryList} placeholder="Choose category" onChange={(v) => { if (v !== row.data.category) onEdit(row.rowNo, 'category', v); }} />
              </td>
            ) : <td><CellInput row={row} {...c} label={VERIFY_HEADS[i]} error={errors[c.field]} doubt={doubt.get(c.field)} tone={c.field === 'expiry' ? expiryTone : ''} readOnly={(c.field === 'productName' && mapped) || c.field === 'category'} onEdit={onEdit} /></td>}
            {c.field === 'unitsQty' && (
              <td title={`${qtyPacks} × ${packNum} + ${looseUnits} loose = ${totalUnits} total units`}>
                <span className="bs-cell" style={{ background: '#F4F0F4', justifyContent: 'center', fontWeight: 700, color: '#49364A', fontSize: '0.78rem' }}>
                  {totalUnits} {totalUnits === 1 ? 'unit' : 'units'}
                </span>
              </td>
            )}
          </React.Fragment>
        ))}
        <td className="bs-actions">
          <button type="button" className="ps-icon-btn" aria-expanded={showMore} title="Edit row" aria-label={`Edit row ${row.rowNo}`} onClick={startEdit}><SquarePen size={16} /></button>
          <button type="button" className="ps-icon-btn bs-delete" title="Remove from import" aria-label={`Delete row ${row.rowNo}`} onClick={() => onAskDelete(row)}><Trash2 size={16} /></button>
        </td>
      </tr>
      {(showMore || messages.length > 0 || doubts.length > 0) && (
        <tr className={`bs-more ${messages.length ? 'bs-bad-row' : ''}`} onClick={onActive && (() => onActive(row))} onFocus={onActive && (() => onActive(row))}>
          <td />
          <td colSpan={CELLS.length + 2}>
            {showMore && (
              <div className="bs-more-fields">
                {MORE.map((m) => <label key={m.field}><span>{m.label}</span><CellInput row={row} field={m.field} label={m.label} error={errors[m.field]} doubt={doubt.get(m.field)} onEdit={onEdit} /></label>)}
              </div>
            )}
            {messages.length > 0 && <span className="bs-row-error">Row {row.rowNo}: {messages.join('. ')}</span>}
            {doubts.length > 0 && (
              <span className="bs-row-doubt">
                {[...new Set(doubts.map(([, reason]) => reason))].join('. ')}.{' '}
                <button type="button" className="ps-link" onClick={() => onChecked(row.rowNo)}><Check size={13} aria-hidden="true" /> Row {row.rowNo} is correct</button>
              </span>
            )}
          </td>
        </tr>
      )}
    </>
  );
});

const EXPIRING_DAYS = 90;

/** The value every row has, or null when they differ. */
const shared = (rows: MappedRow[], field: StockField) => (rows.every((r) => r.data[field] === rows[0].data[field]) ? rows[0].data[field] : null);

type BillField = 'supplierName' | 'invoiceNo' | 'invoiceDate';

/**
 * Purchase details of the whole upload. Distributor, invoice number and date live on the rows below: what is
 * entered here is written to every row, and a file with several bills keeps its own values until then.
 */
const PurchaseDetails: React.FC<{ rows: MappedRow[]; showErrors: boolean; bill: ImportBill; suppliers: Party[]; onBill: (patch: Partial<ImportBill>) => void; onFillRows: (field: BillField, value: string) => void }> = ({ rows, showErrors, bill, suppliers, onBill, onFillRows }) => {
  const supplier = shared(rows, 'supplierName');
  const invoiceNo = shared(rows, 'invoiceNo');
  const invoiceDate = shared(rows, 'invoiceDate');
  const invoiceIso = invoiceDate ? parseDay(invoiceDate) : null;
  // Written to the rows when the field is left, so 500 rows are not redrawn for every letter.
  const [draftNo, setDraftNo] = useState<string | null>(null);
  const options = useMemo<SelectOption[]>(() => suppliers.map((s) => ({ value: s.name, label: s.name })).sort((a, b) => a.label.localeCompare(b.label)), [suppliers]);
  const isNew = Boolean(supplier?.trim()) && !suppliers.some((s) => s.name.trim().toLowerCase() === supplier!.trim().toLowerCase());
  const missing = (f: BillField) => showErrors && rows.some((r) => !r.data[f].trim());
  const several = (f: BillField) => `${new Set(rows.map((r) => r.data[f].trim().toLowerCase())).size} in the file. Typing here changes all rows.`;
  const dates = rows.map((r) => parseDay(r.data.invoiceDate));
  const dueError = showErrors ? dueDateError(bill, dates) : null;
  const credit = bill.dueDate && invoiceIso && !dueError ? Math.round((Date.parse(bill.dueDate) - Date.parse(invoiceIso)) / 86400_000) : null;

  const choice = <T,>(name: string, label: string, hint: string, value: T, options2: [T, string][], set: (v: T) => void) => (
    <fieldset className="bs-choice">
      <legend title={hint}>{label}<b>*</b></legend>
      {options2.map(([v, text]) => (
        <label key={text} className={value === v ? 'on' : ''}><input type="radio" name={name} checked={value === v} onChange={() => set(v)} />{text}</label>
      ))}
    </fieldset>
  );
  const head = (id: string, label: string, required: boolean, bad = false) => (
    <div className="bs-bill-head"><label htmlFor={id}>{label}{required && <b>*</b>}</label>{required && <span className={bad ? 'bad' : ''}>*Required</span>}</div>
  );

  return (
    <section className="bs-bill" aria-label="Purchase details">
      {choice<ImportBill['type']>('bs-type', 'PURCHASE TYPE', 'Invoice is recorded in Purchases as an unpaid bill. Delivery Challan only adds the stock.', bill.type, [['invoice', 'Invoice'], ['challan', 'Delivery Challan']], (type) => onBill({ type }))}
      {choice('bs-gst', 'BILL HAS GST COLUMN?', 'Yes: GST is added on top of the rate. No: the rate is what you pay.', bill.hasGst, [[true, 'Yes'], [false, 'No']], (hasGst) => onBill({ hasGst }))}
      <div className="bs-bill-wide">
        {head('bs-distributor', 'DISTRIBUTOR', true, missing('supplierName'))}
        <SearchSelect id="bs-distributor" value={supplier ?? ''} options={options} placeholder={supplier === null ? 'Several distributors' : 'Type or Press Space'} onChange={(v) => { if (v.trim() || supplier !== null) onFillRows('supplierName', v.trim()); }} allowCustom />
        {supplier === null ? <small>{several('supplierName')}</small> : isNew && bill.type === 'invoice' ? <small>New distributor: will be added to Suppliers</small> : null}
      </div>
      <div>
        {head('bs-invoice', 'INVOICE NO', true, missing('invoiceNo'))}
        <input
          id="bs-invoice"
          className="form-input"
          maxLength={60}
          placeholder={invoiceNo === null ? 'Several invoices' : 'Enter invoice no'}
          value={draftNo ?? invoiceNo ?? ''}
          onChange={(e) => setDraftNo(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={() => {
            if (draftNo !== null && (draftNo.trim() || invoiceNo !== null)) onFillRows('invoiceNo', draftNo.trim());
            setDraftNo(null);
          }}
        />
        {invoiceNo === null && <small>{several('invoiceNo')}</small>}
      </div>
      <div>
        {head('bs-date', 'INVOICE DATE', true, missing('invoiceDate'))}
        <input id="bs-date" type="date" className="form-input" max={todayIso()} value={invoiceIso ?? ''} onChange={(e) => { if (e.target.value) onFillRows('invoiceDate', e.target.value.split('-').reverse().join('/')); }} />
        {invoiceDate === null && <small>{several('invoiceDate')}</small>}
      </div>
      <div>
        {head('bs-due', 'PAYMENT DUE DATE', false)}
        <input id="bs-due" type="date" className="form-input" min={invoiceIso ?? undefined} disabled={bill.type === 'challan'} value={bill.dueDate} onChange={(e) => onBill({ dueDate: e.target.value })} />
        {dueError ? <small className="bad">{dueError}</small> : credit !== null ? <small>Credit Period: <b>{credit} days</b></small> : null}
      </div>
      <div className="bs-legend"><span><i className="expired" />EXPIRED</span><span title={`Expires within ${EXPIRING_DAYS} days`}><i className="expiring" />EXPIRING</span></div>
    </section>
  );
};

const VERIFY_HEADS = ['PRODUCT NAME', 'CATEGORY', 'HSN', 'BATCH', 'EXPIRY', 'PACK', 'QTY', 'LOOSE UNITS', 'MRP', 'RATE', 'SALE RATE', 'LOOSE PRICE (₹)', 'GST %', 'DISTRIBUTOR NAME', 'INVOICE NO', 'INVOICE DATE'];
const VERIFY_TIPS: Record<string, string> = {
  QTY: 'Number of packs/strips',
  'LOOSE UNITS': 'Extra loose tablets/units outside full packs (leave 0 if none)',
  'TOTAL UNITS': 'Total units added to stock = QTY × Pack + Loose Units',
  'LOOSE PRICE (₹)': 'Price per loose tablet/capsule (initially Sale Rate / Units per Pack)',
};

const VerifyStep: React.FC<{
  rows: MappedRow[]; bill: ImportBill; suppliers: Party[]; categories: Category[]; products: CatalogProduct[]; onBill: (patch: Partial<ImportBill>) => void; onFillRows: (field: BillField, value: string) => void; saveError: string | null; onBack: () => void; onCancel: () => void; onSave: () => void;
  onEdit: (rowNo: number, field: StockField, value: string) => void; onDelete: (rowNo: number) => void; reading?: BillReading; onChecked: (rowNo: number) => void;
}> = ({ rows, bill, suppliers, categories, products, onBill, onFillRows, saveError, onBack, onCancel, onSave, onEdit, onDelete, reading, onChecked }) => {
  const [active, setActive] = useState<MappedRow | null>(null);
  const [unchecked, setUnchecked] = useState(false);
  const doubtful = useMemo(() => rows.filter((r) => doubtsOf(r).length > 0), [rows]);
  const packsOpen = useMemo(() => doubtful.filter((r) => doubtsOf(r).some(([f]) => f === 'pack')).length, [doubtful]);
  const checkedRef = useRef(onChecked);
  checkedRef.current = onChecked;
  const checked = useCallback((rowNo: number) => checkedRef.current(rowNo), []);
  const goToRow = (r: MappedRow, cell: string) => {
    const tr = document.getElementById(`bs-row-${r.rowNo}`);
    tr?.scrollIntoView({ block: 'center' });
    tr?.querySelector<HTMLInputElement>(cell)?.focus({ preventScroll: true });
    setActive(r);
  };
  const [tried, setTried] = useState(false);
  const [deleting, setDeleting] = useState<MappedRow | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // The shop's categories, plus the medical ones it does not have yet (they are created when a row uses them).
  const categoryList = useMemo<SelectOption[]>(() => {
    const own = categoryOptions(categories).map((o) => o.label);
    const standard = MEDICAL_CATEGORIES.flatMap((c) => [c.name, ...c.subs.map((s) => `${c.name} / ${s}`)]);
    const seen = new Set<string>();
    return [...own, ...standard].filter((l) => !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase())).sort((a, b) => a.localeCompare(b)).map((l) => ({ value: l, label: l }));
  }, [categories]);
  const withCategory = useMemo(() => new Set(products.filter((p) => p.category).map((p) => p.id)), [products]);
  const noCategory = rows.filter((r) => !r.data.category);
  const bad = useMemo(() => rows.filter((r) => Object.keys(rowErrors(r.data)).length > 0), [rows]);
  const dueError = useMemo(() => dueDateError(bill, rows.map((r) => parseDay(r.data.invoiceDate))), [bill, rows]);
  const bills = useMemo(() => (bad.length === 0 ? groupBills(rows.map((r) => stockRowValues(r.data)), bill.hasGst) : []), [bad, rows, bill.hasGst]);
  const billTotal = `₹${(bills.reduce((s, g) => s + g.calc.totalMinor, 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  // Stable callbacks, so typing in one row does not redraw the other 499.
  const editRef = useRef(onEdit);
  editRef.current = onEdit;
  const edit = useCallback((rowNo: number, field: StockField, value: string) => editRef.current(rowNo, field, value), []);
  const askDelete = useCallback((row: MappedRow) => setDeleting(row), []);
  const closeDelete = useCallback(() => setDeleting(null), []);
  const closeCancel = useCallback(() => setCancelling(false), []);

  return (
    <>
      <StepHead step={2} onBack={onBack}>
        <button type="button" className="btn btn-secondary" onClick={() => setCancelling(true)}>Cancel Import</button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={rows.length === 0}
          onClick={() => {
            setTried(true);
            if (bad.length > 0) {
              setTimeout(() => goToRow(bad[0], '.bad input'), 0);
              return;
            }
            if (dueError) return;
            if (doubtful.length > 0) setUnchecked(true);
            else onSave();
          }}
        >
          Add to Stock
        </button>
      </StepHead>
      {rows.length > 0 && <PurchaseDetails rows={rows} showErrors={tried} bill={bill} suppliers={suppliers} onBill={onBill} onFillRows={onFillRows} />}
      {saveError && <p className="ps-error" role="alert">{saveError}</p>}
      {reading && <><PictureNotice reading={reading} /><BillPicture reading={reading} line={active?.line ?? null} /></>}
      <div className="bs-scroll">
        <table className="data-table bs-table bs-verify">
          <colgroup>
            <col style={{ width: 34 }} />
            {CELLS.map((c) => (
              <React.Fragment key={c.field}>
                <col style={{ width: c.width }} />
                {c.field === 'unitsQty' && <col style={{ width: 82 }} />}
              </React.Fragment>
            ))}
            <col style={{ width: 74 }} />
          </colgroup>
          <thead>
            <tr>
              <th>#</th>
              {VERIFY_HEADS.map((h, idx) => (
                <React.Fragment key={h}>
                  <th title={VERIFY_TIPS[h]}>{h}</th>
                  {CELLS[idx]?.field === 'unitsQty' && <th title={VERIFY_TIPS['TOTAL UNITS']}>TOTAL UNITS</th>}
                </React.Fragment>
              ))}
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>{rows.map((r) => <VerifyRow key={r.rowNo} row={r} showErrors={tried} categoryList={categoryList} keepsCategory={withCategory.has(r.target)} onEdit={edit} onAskDelete={askDelete} onActive={reading && setActive} onChecked={checked} />)}</tbody>
        </table>
      </div>
      <div className="bs-foot">
        <span>
          {rows.length} products
          {doubtful.length > 0 && <> · <button type="button" className="ps-link bs-no-cat" onClick={() => goToRow(doubtful[0], '.doubt input')}>{doubtful.length} {doubtful.length === 1 ? 'row' : 'rows'} to check</button></>}
          {noCategory.length > 0 && <> · <button type="button" className="ps-link bs-no-cat" onClick={() => { const el = document.getElementById(`bs-cat-${noCategory[0].rowNo}`); el?.scrollIntoView({ block: 'center' }); el?.focus({ preventScroll: true }); }}>{noCategory.length} without category</button></>}
        </span>
        {tried && bad.length > 0 ? (
          <span className="bs-row-error" role="status">
            {bad.length} {bad.length === 1 ? 'row has' : 'rows have'} errors. Fix or delete {bad.length === 1 ? 'it' : 'them'} to add the stock.{' '}
            <button type="button" className="ps-link" onClick={() => goToRow(bad[0], '.bad input')}>Go to row {bad[0].rowNo}</button>
          </span>
        ) : (
          <span>
            {rows.length === 0 ? 'No rows left to import' : bill.type === 'challan' ? `Stock worth ${billTotal}. No bill will be recorded.` : (
              <>Will be recorded as {bills.length === 1 ? '1 unpaid bill' : `${bills.length} unpaid bills`} in Purchases: <strong>{billTotal}</strong></>
            )}
          </span>
        )}
      </div>
      <ConfirmModal isOpen={Boolean(deleting)} title="Remove this row?" message={`Row ${deleting?.rowNo}, "${deleting?.data.productName || 'no name'}", will not be imported. Your file is not changed.`} confirmText="Remove" variant="danger" onCancel={closeDelete} onConfirm={() => { onDelete(deleting!.rowNo); setDeleting(null); }} />
      <ConfirmModal isOpen={unchecked} title="Some values are not checked" message={`${doubtful.length} ${doubtful.length === 1 ? 'row has' : 'rows have'} yellow values to check first${packsOpen > 0 ? `, ${packsOpen} with the strip size (PACK)` : ''}. A wrong value makes the stock or the price wrong.`} confirmText="Add Anyway" cancelText="Check Them" variant="warning" onCancel={() => { setUnchecked(false); goToRow(doubtful[0], '.doubt input'); }} onConfirm={() => { setUnchecked(false); onSave(); }} />
      <ConfirmModal isOpen={cancelling} title="Cancel this import?" message="Nothing has been saved. The file and your changes on this screen will be discarded." confirmText="Cancel Import" cancelText="Keep Editing" variant="warning" onCancel={closeCancel} onConfirm={onCancel} />
    </>
  );
};
