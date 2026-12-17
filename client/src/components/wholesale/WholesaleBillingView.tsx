// Wholesale (B2B) billing for a medical distributor: sell to licensed pharmacies, batch by batch.
// Flow: pick the buyer (GSTIN, D.L. No., dues, credit) -> order details -> add medicines (batch, expiry, qty, free,
// MRP, rate, disc %, GST %) -> payment -> save. The sale is saved only in the wholesale tables and prints its own
// A4 wholesale bill. Figures here follow the server's arithmetic, so the screen and the bill always agree.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  FileText,
  MessageCircle,
  Package,
  Plus,
  Printer,
  Search,
  Trash2,
  UserPlus,
  Warehouse,
  X,
} from 'lucide-react';
import {
  amountToIndianWords,
  detectInterstate,
  extractStateCode,
  formatPaise,
  getIndianStateName,
  INDIAN_GST_STATES,
} from '../../../../shared/wholesaleCalculations.ts';
import {
  buildWholesaleWhatsAppUrl,
  createWholesaleCustomer,
  createWholesaleInvoice,
  downloadWholesaleBillPdf,
  fetchWholesaleCustomers,
  fetchWholesaleProducts,
  printWholesaleBill,
  type WholesaleBatchDTO,
  type WholesaleCustomerDTO,
  type WholesaleInvoiceDTO,
  type WholesaleProductDTO,
  type WholesaleShopProfileDTO,
} from './wholesaleApi.ts';
import './wholesale.css';
import './wholesaleBilling.css';

interface Props {
  selectedBranchScope?: string;
  onNavigateToInvoices?: () => void;
}

type PayMode = 'cash' | 'upi' | 'cheque' | 'bank' | 'credit';

interface Line {
  key: string;
  itemId: string;
  name: string;
  company: string;
  pack: string;
  hsn: string;
  unit: string;
  trackStock: boolean;
  stockMilli: number;
  batches: WholesaleBatchDTO[];
  /** '' = take from the batch that expires first. */
  batchNo: string;
  qty: string;
  free: string;
  mrpMinor: number;
  rate: string;
  disc: string;
  gstBp: number;
}

const GST_RATES = [0, 500, 1200, 1800, 2800];
const todayYmd = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const addDays = (ymd: string, days: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const num = (s: string) => {
  const v = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(v) && v > 0 ? v : 0;
};
const qtyText = (milli: number) => {
  const v = milli / 1000;
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
};
/** "2027-03-31" -> "03/27". */
const expShort = (e: string | null | undefined) => {
  const m = /^(\d{4})-(\d{1,2})/.exec(String(e ?? ''));
  return m ? `${m[2].padStart(2, '0')}/${m[1].slice(2)}` : String(e ?? '') || '-';
};
const daysTo = (e: string | null | undefined) => {
  if (!e || !/^\d{4}-\d{2}/.test(e)) return null;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(e) ? e : `${e.slice(0, 7)}-28`;
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${todayYmd()}T00:00:00Z`)) / 86_400_000);
};

/** Usable batches (stock left, not expired), earliest expiry first. */
const liveBatches = (l: Pick<Line, 'batches'>) => l.batches.filter((b) => !b.expired && b.stockMilli > 0);
const chosenBatch = (l: Line): WholesaleBatchDTO | null =>
  l.batchNo ? l.batches.find((b) => (b.batchNo ?? '') === l.batchNo) ?? null : liveBatches(l)[0] ?? null;
const lineLimitMilli = (l: Line) => {
  if (!l.trackStock) return Number.POSITIVE_INFINITY;
  if (l.batchNo) return chosenBatch(l)?.stockMilli ?? 0;
  const live = liveBatches(l);
  return live.length ? live.reduce((s, b) => s + b.stockMilli, 0) : Math.max(0, l.stockMilli);
};

/** The server's arithmetic: line disc %, bill discount shared by value, GST per line, total rounded to the rupee. */
function computeBill(lines: Line[], billDiscMinor: number, interstate: boolean) {
  const rows = lines.map((l) => {
    const qtyMilli = Math.round(num(l.qty) * 1000);
    const priceMinor = Math.round(num(l.rate) * 100);
    const discBp = Math.min(10000, Math.round(num(l.disc) * 100));
    const gross = Math.round((qtyMilli * priceMinor) / 1000);
    const disc = Math.min(gross, Math.round((gross * discBp) / 10000));
    return { gross, disc, pre: Math.max(0, gross - disc), bp: l.gstBp };
  });
  const preSum = rows.reduce((s, r) => s + r.pre, 0);
  const billDisc = Math.min(preSum, Math.max(0, billDiscMinor));
  let left = billDisc;
  let taxable = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  const lineTotals: number[] = [];
  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  rows.forEach((r, i) => {
    const share = billDisc > 0 && preSum > 0 ? (i === rows.length - 1 ? left : Math.min(left, Math.round((billDisc * r.pre) / preSum))) : 0;
    left -= share;
    const t = Math.max(0, r.pre - share);
    let c = 0;
    let s = 0;
    let g = 0;
    if (interstate) g = Math.round((t * r.bp) / 10000);
    else {
      const half = Math.floor(r.bp / 2);
      c = Math.round((t * half) / 10000);
      s = Math.round((t * (r.bp - half)) / 10000);
    }
    taxable += t; cgst += c; sgst += s; igst += g;
    lineTotals.push(t + c + s + g);
    const e = byRate.get(r.bp) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    e.taxable += t; e.cgst += c; e.sgst += s; e.igst += g;
    byRate.set(r.bp, e);
  });
  const raw = taxable + cgst + sgst + igst;
  const total = Math.round(raw / 100) * 100;
  return {
    gross: rows.reduce((s, r) => s + r.gross, 0),
    lineDisc: rows.reduce((s, r) => s + r.disc, 0),
    billDisc,
    taxable, cgst, sgst, igst,
    total,
    lineTotals,
    byRate: [...byRate.entries()].sort((a, b) => a[0] - b[0]),
  };
}

const emptyBuyer = {
  companyName: '', contactPerson: '', phone: '', email: '', gstin: '', drugLicenceNo: '', stateCode: '',
  billingAddress: '', shippingAddress: '', creditLimitRupees: '', creditDays: '',
};

export const WholesaleBillingView: React.FC<Props> = ({ selectedBranchScope, onNavigateToInvoices }) => {
  const [customers, setCustomers] = useState<WholesaleCustomerDTO[]>([]);
  const [products, setProducts] = useState<WholesaleProductDTO[]>([]);
  const [branchInfo, setBranchInfo] = useState({ branchId: 'MAIN', branchCode: 'MAIN', branchName: 'Main Branch' });
  const [shopProfile, setShopProfile] = useState<WholesaleShopProfileDTO | null>(null);
  const [loading, setLoading] = useState(true);

  // Buyer
  const [buyerId, setBuyerId] = useState('');
  const [buyerQuery, setBuyerQuery] = useState('');
  const [buyerOpen, setBuyerOpen] = useState(false);
  const [buyerHi, setBuyerHi] = useState(0);

  // Order
  const [orderRef, setOrderRef] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dueTouched, setDueTouched] = useState(false);
  const [shipTo, setShipTo] = useState('');
  const [notes, setNotes] = useState('');

  // Items
  const [lines, setLines] = useState<Line[]>([]);
  const [prodQuery, setProdQuery] = useState('');
  const [prodOpen, setProdOpen] = useState(false);
  const [prodHi, setProdHi] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const qtyRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [focusKey, setFocusKey] = useState<string | null>(null);

  // Payment
  const [billDisc, setBillDisc] = useState('');
  const [payMode, setPayMode] = useState<PayMode>('credit');
  const [paidInput, setPaidInput] = useState('');
  const [payRef, setPayRef] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showBuyerForm, setShowBuyerForm] = useState(false);
  const [buyerForm, setBuyerForm] = useState(emptyBuyer);
  const [buyerSaving, setBuyerSaving] = useState(false);
  const [buyerErr, setBuyerErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ invoice: WholesaleInvoiceDTO; buyer: string } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const branchParam = selectedBranchScope && selectedBranchScope.toLowerCase() !== 'all' ? selectedBranchScope : undefined;
      const [custRes, prodRes] = await Promise.all([fetchWholesaleCustomers(), fetchWholesaleProducts('', branchParam)]);
      setCustomers(custRes.customers || []);
      setShopProfile(custRes.shopProfile || null);
      setProducts(prodRes.products || []);
      if (prodRes.branch) setBranchInfo(prodRes.branch);
    } catch (err: any) {
      setError(err?.message || 'Could not load wholesale data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedBranchScope]);

  const buyer = useMemo(() => customers.find((c) => c.id === buyerId) || null, [customers, buyerId]);

  const buyerMatches = useMemo(() => {
    const q = buyerQuery.trim().toLowerCase();
    const list = !q
      ? customers
      : customers.filter((c) =>
        [c.name, c.companyName, c.contactPerson, c.phone, c.gstin, c.drugLicenceNo].some((v) => v && String(v).toLowerCase().includes(q)));
    return list.slice(0, 30);
  }, [customers, buyerQuery]);

  const prodMatches = useMemo(() => {
    const q = prodQuery.trim().toLowerCase();
    if (!q) return products.slice(0, 15);
    return products
      .filter((p) => [p.name, p.sku, p.barcode, p.company, p.hsn].some((v) => v && String(v).toLowerCase().includes(q)))
      .slice(0, 25);
  }, [products, prodQuery]);

  const interstate = useMemo(
    () => detectInterstate(shopProfile?.gstin, buyer?.gstin, buyer?.stateCode, shopProfile?.stateCode || '33'),
    [shopProfile, buyer],
  );
  const bill = useMemo(() => computeBill(lines, Math.round(num(billDisc) * 100), interstate), [lines, billDisc, interstate]);

  const paidMinor = payMode === 'credit'
    ? 0
    : paidInput.trim() === '' ? bill.total : Math.min(bill.total, Math.round(num(paidInput) * 100));
  const balanceMinor = Math.max(0, bill.total - paidMinor);

  const credit = useMemo(() => {
    if (!buyer) return null;
    const limit = buyer.creditLimitMinor || 0;
    const dues = buyer.unpaidInvoicesMinor || 0;
    const available = Math.max(0, limit - dues);
    return { limit, dues, available, exceeded: limit > 0 && balanceMinor > available };
  }, [buyer, balanceMinor]);

  // Due date follows the buyer's credit days until it is changed by hand.
  useEffect(() => {
    if (dueTouched) return;
    const days = buyer?.creditDays || 0;
    setDueDate(days > 0 ? addDays(todayYmd(), days) : '');
  }, [buyer, dueTouched]);

  // F2: medicine search. Ctrl+S / F10: save.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') { e.preventDefault(); searchRef.current?.focus(); setProdOpen(true); }
      if (e.key === 'F10' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's')) { e.preventDefault(); void save(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (focusKey && qtyRefs.current[focusKey]) {
      qtyRefs.current[focusKey]!.focus();
      qtyRefs.current[focusKey]!.select();
      setFocusKey(null);
    }
  }, [focusKey, lines]);

  const pickBuyer = (c: WholesaleCustomerDTO) => {
    setBuyerId(c.id);
    setBuyerQuery('');
    setBuyerOpen(false);
    setShipTo(c.shippingAddress && c.shippingAddress !== c.billingAddress ? c.shippingAddress : '');
    setDueTouched(false);
    setError(null);
    if (c.creditLimitMinor > 0 && c.unpaidInvoicesMinor >= c.creditLimitMinor) setPayMode('cash');
    setTimeout(() => searchRef.current?.focus(), 0);
  };

  const addProduct = (p: WholesaleProductDTO) => {
    const batches = (p.batches ?? []).slice();
    const live = batches.filter((b) => !b.expired && b.stockMilli > 0);
    if (p.trackStock && p.currentStockMilli <= 0 && live.length === 0) {
      setError(`"${p.name}" has no stock in ${branchInfo.branchName}.`);
      return;
    }
    if (p.trackStock && batches.length > 0 && live.length === 0) {
      setError(`Every batch of "${p.name}" in stock has expired. Expired medicines cannot be sold.`);
      return;
    }
    setError(null);
    const key = `${p.id}-${Date.now().toString(36)}`;
    const first = live[0] ?? null;
    const minQty = Math.max(1, (p.minWholesaleQtyMilli || 1000) / 1000);
    setLines((prev) => [
      ...prev,
      {
        key,
        itemId: p.id,
        name: p.name,
        company: p.company || '',
        pack: p.pack || '',
        hsn: p.hsn || '',
        unit: p.unit || 'pcs',
        trackStock: p.trackStock,
        stockMilli: p.currentStockMilli,
        batches,
        batchNo: '',
        qty: String(minQty),
        free: '',
        mrpMinor: first?.mrpMinor || p.mrpMinor || p.retailPriceMinor || 0,
        rate: ((p.wholesalePriceMinor || p.retailPriceMinor || 0) / 100).toFixed(2),
        disc: '',
        gstBp: p.taxRateBp || 0,
      },
    ]);
    setProdQuery('');
    setProdOpen(false);
    setProdHi(0);
    setFocusKey(key);
  };

  const patchLine = (key: string, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l) => {
      if (l.key !== key) return l;
      const next = { ...l, ...patch };
      if (patch.batchNo !== undefined) {
        const b = chosenBatch(next);
        if (b?.mrpMinor) next.mrpMinor = b.mrpMinor;
      }
      return next;
    }));

  const lineIssue = (l: Line): string | null => {
    const out = Math.round((num(l.qty) + num(l.free)) * 1000);
    if (num(l.qty) <= 0) return 'Enter quantity';
    const limit = lineLimitMilli(l);
    if (out > limit) return `Only ${qtyText(limit)} in stock${l.batchNo ? ' in this batch' : ''}`;
    return null;
  };

  const issues = lines.map(lineIssue);
  const canSave = Boolean(buyer) && lines.length > 0 && issues.every((x) => !x) && !credit?.exceeded && !saving;

  const resetBill = () => {
    setLines([]);
    setBillDisc('');
    setPaidInput('');
    setPayRef('');
    setOrderRef('');
    setNotes('');
    setDueTouched(false);
  };

  async function save() {
    if (!canSave || !buyer) {
      if (!buyer) setError('Select the buyer first.');
      else if (lines.length === 0) setError('Add at least one medicine.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await createWholesaleInvoice({
        wholesaleCustomerId: buyer.id,
        branchId: branchInfo.branchId,
        shippingAddress: shipTo.trim() || undefined,
        billDiscountMinor: Math.round(num(billDisc) * 100),
        notes: notes.trim() || undefined,
        orderRef: orderRef.trim() || undefined,
        dueDate: balanceMinor > 0 && dueDate ? dueDate : undefined,
        lines: lines.map((l) => {
          const b = l.batchNo ? chosenBatch(l) : null;
          return {
            itemId: l.itemId,
            qtyMilli: Math.round(num(l.qty) * 1000),
            freeQtyMilli: Math.round(num(l.free) * 1000),
            priceMinor: Math.round(num(l.rate) * 100),
            discountBp: Math.min(10000, Math.round(num(l.disc) * 100)),
            taxRateBp: l.gstBp,
            batchNo: b ? b.batchNo : null,
            expiry: b ? b.expiry : null,
          };
        }),
        payment: { mode: payMode, amountMinor: paidMinor, reference: payRef.trim() || undefined },
      });
      setDone({ invoice: res.invoice, buyer: buyer.companyName || buyer.name });
      resetBill();
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Could not save the wholesale bill.');
    } finally {
      setSaving(false);
    }
  }

  const saveBuyer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBuyerErr(null);
    const f = buyerForm;
    if (!f.companyName.trim()) return setBuyerErr('Firm / pharmacy name is required.');
    if (f.gstin.trim() && f.gstin.trim().length !== 15) return setBuyerErr('GSTIN must be 15 characters.');
    setBuyerSaving(true);
    try {
      const res = await createWholesaleCustomer({
        companyName: f.companyName.trim(),
        name: f.companyName.trim(),
        contactPerson: f.contactPerson.trim() || undefined,
        phone: f.phone.trim() || undefined,
        email: f.email.trim() || undefined,
        gstin: f.gstin.trim().toUpperCase() || undefined,
        stateCode: f.stateCode || undefined,
        drugLicenceNo: f.drugLicenceNo.trim() || undefined,
        creditDays: f.creditDays.trim() ? Math.max(0, Math.round(num(f.creditDays))) : undefined,
        billingAddress: f.billingAddress.trim() || undefined,
        shippingAddress: f.shippingAddress.trim() || f.billingAddress.trim() || undefined,
        creditLimitMinor: Math.round(num(f.creditLimitRupees) * 100),
      });
      setCustomers((prev) => [res.customer, ...prev]);
      setShowBuyerForm(false);
      setBuyerForm(emptyBuyer);
      pickBuyer(res.customer);
    } catch (err: any) {
      setBuyerErr(err?.message || 'Could not save the buyer.');
    } finally {
      setBuyerSaving(false);
    }
  };

  const gstinState = extractStateCode(buyerForm.gstin.trim().toUpperCase(), null);
  const shopState = shopProfile?.stateCode || '33';

  return (
    <div className="wsb">
      {/* Title bar */}
      <header className="wsb-top">
        <div className="wsb-top-title">
          <span className="wsb-top-icon"><Warehouse size={20} /></span>
          <div>
            <h2>Wholesale Billing</h2>
            <span>Sell to pharmacies and clinics · batch-wise stock · GST tax invoice</span>
          </div>
        </div>
        <div className="wsb-top-actions">
          <span className="wsb-chip"><Building2 size={13} /> {branchInfo.branchName}</span>
          <span className="wsb-chip">{shopProfile?.gstin ? `GSTIN ${shopProfile.gstin}` : `State ${getIndianStateName(shopState)}`}</span>
          {shopProfile && !shopProfile.drugLicenceNo && (
            <span className="wsb-chip warn" title="Add the Drug Licence No. in Settings so it prints on the bill">
              <AlertTriangle size={13} /> No D.L. No. in settings
            </span>
          )}
          {onNavigateToInvoices && (
            <button type="button" className="wsb-btn" onClick={onNavigateToInvoices}>
              <FileText size={14} /> Invoices &amp; Ledger
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="wsb-alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Close"><X size={14} /></button>
        </div>
      )}

      {/* Buyer + order */}
      <div className="wsb-head">
        <section className="wsb-card wsb-buyer">
          <div className="wsb-card-h">
            <span>Bill To (Buyer)</span>
            <button type="button" className="wsb-link" onClick={() => { setBuyerErr(null); setShowBuyerForm(true); }}>
              <UserPlus size={14} /> New buyer
            </button>
          </div>
          {!buyer ? (
            <div className="wsb-pick">
              <Search size={16} />
              <input
                autoFocus
                value={buyerQuery}
                placeholder={loading ? 'Loading buyers…' : 'Search pharmacy by name, phone, GSTIN or D.L. No.'}
                onChange={(e) => { setBuyerQuery(e.target.value); setBuyerOpen(true); setBuyerHi(0); }}
                onFocus={() => setBuyerOpen(true)}
                onBlur={() => setTimeout(() => setBuyerOpen(false), 150)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setBuyerHi((h) => Math.min(buyerMatches.length - 1, h + 1)); }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setBuyerHi((h) => Math.max(0, h - 1)); }
                  if (e.key === 'Enter' && buyerMatches[buyerHi]) { e.preventDefault(); pickBuyer(buyerMatches[buyerHi]); }
                }}
              />
              {buyerOpen && (
                <div className="wsb-drop">
                  {buyerMatches.length === 0 ? (
                    <div className="wsb-drop-empty">
                      No buyer found.{' '}
                      <button type="button" className="wsb-link" onMouseDown={() => { setBuyerForm({ ...emptyBuyer, companyName: buyerQuery }); setShowBuyerForm(true); }}>
                        Add “{buyerQuery || 'new buyer'}”
                      </button>
                    </div>
                  ) : buyerMatches.map((c, i) => (
                    <button
                      type="button"
                      key={c.id}
                      className={`wsb-drop-row${i === buyerHi ? ' hi' : ''}`}
                      onMouseDown={() => pickBuyer(c)}
                      onMouseEnter={() => setBuyerHi(i)}
                    >
                      <div>
                        <b>{c.companyName || c.name}</b>
                        <small>{[c.phone, c.gstin || 'Unregistered', c.drugLicenceNo ? `DL ${c.drugLicenceNo}` : ''].filter(Boolean).join(' · ')}</small>
                      </div>
                      {c.unpaidInvoicesMinor > 0 && <span className="wsb-due">Due {formatPaise(c.unpaidInvoicesMinor)}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="wsb-buyer-body">
              <div className="wsb-buyer-name">
                <div>
                  <b>{buyer.companyName || buyer.name}</b>
                  {buyer.contactPerson && <small>{buyer.contactPerson}{buyer.phone ? ` · ${buyer.phone}` : ''}</small>}
                  {!buyer.contactPerson && buyer.phone && <small>{buyer.phone}</small>}
                </div>
                <button type="button" className="wsb-btn sm" onClick={() => { setBuyerId(''); setTimeout(() => setBuyerOpen(true), 0); }}>Change</button>
              </div>
              <div className="wsb-kv">
                <span>GSTIN</span><b>{buyer.gstin || 'Unregistered'}</b>
                <span>D.L. No.</span><b className={buyer.drugLicenceNo ? '' : 'warn'}>{buyer.drugLicenceNo || 'Not added'}</b>
                <span>State</span><b>{getIndianStateName(buyer.stateCode || shopState)} · {interstate ? 'IGST' : 'CGST + SGST'}</b>
                {buyer.billingAddress && <><span>Address</span><b className="wrap">{buyer.billingAddress}</b></>}
              </div>
              <div className="wsb-credit">
                <div><span>Outstanding</span><b className={credit && credit.dues > 0 ? 'due' : ''}>{formatPaise(credit?.dues || 0)}</b></div>
                <div><span>Credit limit</span><b>{credit?.limit ? formatPaise(credit.limit) : 'No limit'}</b></div>
                <div><span>Available</span><b>{credit?.limit ? formatPaise(credit.available) : '—'}</b></div>
                <div><span>Credit days</span><b>{buyer.creditDays ? `${buyer.creditDays} days` : '—'}</b></div>
              </div>
            </div>
          )}
        </section>

        <section className="wsb-card wsb-order">
          <div className="wsb-card-h"><span>Order Details</span></div>
          <div className="wsb-form">
            <label>Bill date<input value={new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })} readOnly /></label>
            <label>Order / PO ref.<input value={orderRef} maxLength={60} placeholder="Buyer's order no." onChange={(e) => setOrderRef(e.target.value)} /></label>
            <label>Due date<input type="date" value={dueDate} min={todayYmd()} onChange={(e) => { setDueTouched(true); setDueDate(e.target.value); }} /></label>
            <label className="full">Ship to (if different)<input value={shipTo} maxLength={400} placeholder="Same as billing address" onChange={(e) => setShipTo(e.target.value)} /></label>
          </div>
        </section>
      </div>

      {/* Items */}
      <section className="wsb-card wsb-items">
        <div className="wsb-add">
          <div className="wsb-pick big">
            <Search size={17} />
            <input
              ref={searchRef}
              value={prodQuery}
              placeholder="Add medicine — type name, company, SKU or scan barcode"
              onChange={(e) => { setProdQuery(e.target.value); setProdOpen(true); setProdHi(0); }}
              onFocus={() => setProdOpen(true)}
              onBlur={() => setTimeout(() => setProdOpen(false), 150)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setProdHi((h) => Math.min(prodMatches.length - 1, h + 1)); }
                if (e.key === 'ArrowUp') { e.preventDefault(); setProdHi((h) => Math.max(0, h - 1)); }
                if (e.key === 'Enter' && prodMatches[prodHi]) { e.preventDefault(); addProduct(prodMatches[prodHi]); }
                if (e.key === 'Escape') setProdOpen(false);
              }}
            />
            <kbd>F2</kbd>
            {prodOpen && (
              <div className="wsb-drop wide">
                <div className="wsb-drop-head"><span>Medicine</span><span>Pack</span><span>Stock</span><span>Near expiry</span><span>MRP</span><span>Rate</span></div>
                {prodMatches.length === 0 ? (
                  <div className="wsb-drop-empty">No medicine found in {branchInfo.branchName}.</div>
                ) : prodMatches.map((p, i) => {
                  const live = (p.batches ?? []).filter((b) => !b.expired && b.stockMilli > 0);
                  const hasBatches = (p.batches ?? []).length > 0;
                  const sellable = hasBatches ? live.reduce((sum, b) => sum + b.stockMilli, 0) : p.currentStockMilli;
                  const expiredMilli = (p.batches ?? []).filter((b) => b.expired).reduce((sum, b) => sum + b.stockMilli, 0);
                  const out = p.trackStock && sellable <= 0;
                  return (
                    <button
                      type="button"
                      key={p.id}
                      className={`wsb-drop-row prod${i === prodHi ? ' hi' : ''}${out ? ' out' : ''}`}
                      onMouseDown={() => addProduct(p)}
                      onMouseEnter={() => setProdHi(i)}
                    >
                      <div><b>{p.name}</b><small>{p.company || p.category || ''}</small></div>
                      <span>{p.pack || '-'}</span>
                      <span className={out ? 'neg' : ''} title={expiredMilli > 0 ? `${qtyText(expiredMilli)} more is expired` : ''}>{p.trackStock ? qtyText(Math.max(0, sellable)) : '∞'}</span>
                      <span>{live[0] ? `${live[0].batchNo || '-'} · ${expShort(live[0].expiry)}` : '-'}</span>
                      <span>{formatPaise(live[0]?.mrpMinor || p.mrpMinor || p.retailPriceMinor)}</span>
                      <span>{formatPaise(p.wholesalePriceMinor)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <span className="wsb-count">{lines.length} item{lines.length === 1 ? '' : 's'}</span>
        </div>

        <div className="wsb-grid-wrap">
          <table className="wsb-grid">
            <thead>
              <tr>
                <th className="c">#</th>
                <th>Medicine</th>
                <th>Batch</th>
                <th className="c">Exp</th>
                <th className="r">Qty</th>
                <th className="r">Free</th>
                <th className="r">MRP</th>
                <th className="r">Rate</th>
                <th className="r">Disc %</th>
                <th className="c">GST %</th>
                <th className="r">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr className="empty">
                  <td colSpan={12}>
                    <Package size={28} />
                    <div>{buyer ? 'Press F2 and add medicines to this bill.' : 'Choose the buyer, then add medicines with F2.'}</div>
                  </td>
                </tr>
              ) : lines.map((l, i) => {
                const b = chosenBatch(l);
                const days = daysTo(b?.expiry);
                const issue = issues[i];
                return (
                  <tr key={l.key} className={issue ? 'bad' : ''}>
                    <td className="c muted">{i + 1}</td>
                    <td className="med">
                      <b>{l.name}</b>
                      <small>{[l.company, l.pack, l.hsn ? `HSN ${l.hsn}` : ''].filter(Boolean).join(' · ')}</small>
                      {issue && <em>{issue}</em>}
                    </td>
                    <td>
                      {l.batches.length > 0 ? (
                        <select value={l.batchNo} onChange={(e) => patchLine(l.key, { batchNo: e.target.value })}>
                          <option value="">Auto (first expiry)</option>
                          {l.batches.filter((x) => x.stockMilli > 0).map((x) => (
                            <option key={`${x.batchNo}-${x.expiry}`} value={x.batchNo ?? ''} disabled={x.expired || !x.batchNo}>
                              {x.batchNo || '(no batch)'} · {expShort(x.expiry)} · {qtyText(x.stockMilli)}{x.expired ? ' · EXPIRED' : ''}
                            </option>
                          ))}
                        </select>
                      ) : <span className="muted">{l.trackStock ? '-' : 'Not tracked'}</span>}
                    </td>
                    <td className={`c${days != null && days < 90 ? ' near' : ''}`} title={days != null ? `${days} days left` : ''}>{expShort(b?.expiry)}</td>
                    <td className="r">
                      <input
                        ref={(el) => { qtyRefs.current[l.key] = el; }}
                        className="num"
                        inputMode="decimal"
                        value={l.qty}
                        onChange={(e) => patchLine(l.key, { qty: e.target.value.replace(/[^\d.]/g, '') })}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); searchRef.current?.focus(); setProdOpen(true); } }}
                      />
                    </td>
                    <td className="r"><input className="num" inputMode="decimal" placeholder="0" value={l.free} onChange={(e) => patchLine(l.key, { free: e.target.value.replace(/[^\d.]/g, '') })} /></td>
                    <td className="r muted">{l.mrpMinor ? formatPaise(l.mrpMinor).replace('₹', '') : '-'}</td>
                    <td className="r"><input className="num w" inputMode="decimal" value={l.rate} onChange={(e) => patchLine(l.key, { rate: e.target.value.replace(/[^\d.]/g, '') })} /></td>
                    <td className="r"><input className="num s" inputMode="decimal" placeholder="0" value={l.disc} onChange={(e) => patchLine(l.key, { disc: e.target.value.replace(/[^\d.]/g, '') })} /></td>
                    <td className="c">
                      <select className="gst" value={l.gstBp} onChange={(e) => patchLine(l.key, { gstBp: Number(e.target.value) })}>
                        {[...new Set([...GST_RATES, l.gstBp])].sort((a, z) => a - z).map((bp) => <option key={bp} value={bp}>{bp / 100}%</option>)}
                      </select>
                    </td>
                    <td className="r amt">{formatPaise(bill.lineTotals[i] || 0)}</td>
                    <td className="c">
                      <button type="button" className="wsb-icon" title="Remove" onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}>
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Summary + payment */}
      <div className="wsb-foot">
        <section className="wsb-card wsb-gst">
          <div className="wsb-card-h"><span>GST Summary</span><small>{interstate ? 'Inter-state · IGST' : 'Same state · CGST + SGST'}</small></div>
          <table className="wsb-mini">
            <thead><tr><th>GST</th><th className="r">Taxable</th>{interstate ? <th className="r">IGST</th> : <><th className="r">CGST</th><th className="r">SGST</th></>}</tr></thead>
            <tbody>
              {bill.byRate.length === 0 ? <tr><td colSpan={4} className="muted">—</td></tr> : bill.byRate.map(([bp, e]) => (
                <tr key={bp}>
                  <td>{bp / 100}%</td>
                  <td className="r">{formatPaise(e.taxable)}</td>
                  {interstate ? <td className="r">{formatPaise(e.igst)}</td> : <><td className="r">{formatPaise(e.cgst)}</td><td className="r">{formatPaise(e.sgst)}</td></>}
                </tr>
              ))}
            </tbody>
          </table>
          <label className="wsb-notes">Note on bill<input value={notes} maxLength={400} placeholder="Optional (transport, LR no., remarks)" onChange={(e) => setNotes(e.target.value)} /></label>
        </section>

        <section className="wsb-card wsb-pay">
          <div className="wsb-card-h"><span>Payment</span></div>
          <div className="wsb-modes">
            {(['credit', 'cash', 'upi', 'cheque', 'bank'] as PayMode[]).map((m) => (
              <button type="button" key={m} className={payMode === m ? 'on' : ''} onClick={() => { setPayMode(m); setPaidInput(''); }}>
                {m === 'credit' ? 'Credit' : m === 'upi' ? 'UPI' : m === 'bank' ? 'Bank / NEFT' : m[0].toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>
          {payMode !== 'credit' && (
            <div className="wsb-form two">
              <label>Amount received<input inputMode="decimal" value={paidInput} placeholder={(bill.total / 100).toFixed(2)} onChange={(e) => setPaidInput(e.target.value.replace(/[^\d.]/g, ''))} /></label>
              <label>{payMode === 'cheque' ? 'Cheque no.' : payMode === 'cash' ? 'Reference' : 'Txn / UTR no.'}<input value={payRef} maxLength={100} onChange={(e) => setPayRef(e.target.value)} /></label>
            </div>
          )}
          {balanceMinor > 0 && bill.total > 0 && (
            <div className={`wsb-note${credit?.exceeded ? ' bad' : ''}`}>
              {credit?.exceeded
                ? <>Credit limit crossed: available {formatPaise(credit.available)}, this bill needs {formatPaise(balanceMinor)}. Take payment or raise the limit.</>
                : <>{formatPaise(balanceMinor)} goes to the buyer's dues{dueDate ? `, due on ${new Date(`${dueDate}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}.</>}
            </div>
          )}
        </section>

        <section className="wsb-card wsb-totals">
          <div className="wsb-trow"><span>Gross</span><b>{formatPaise(bill.gross)}</b></div>
          {bill.lineDisc > 0 && <div className="wsb-trow"><span>Item discount</span><b>-{formatPaise(bill.lineDisc)}</b></div>}
          <div className="wsb-trow"><span>Bill discount (₹)</span><input inputMode="decimal" value={billDisc} placeholder="0" onChange={(e) => setBillDisc(e.target.value.replace(/[^\d.]/g, ''))} /></div>
          <div className="wsb-trow"><span>Taxable value</span><b>{formatPaise(bill.taxable)}</b></div>
          {interstate
            ? <div className="wsb-trow"><span>IGST</span><b>{formatPaise(bill.igst)}</b></div>
            : <div className="wsb-trow"><span>CGST + SGST</span><b>{formatPaise(bill.cgst + bill.sgst)}</b></div>}
          <div className="wsb-net"><span>Net Amount</span><b>{formatPaise(bill.total)}</b></div>
          <div className="wsb-words">{bill.total > 0 ? amountToIndianWords(bill.total / 100) : ''}</div>
          <button type="button" className="wsb-save" disabled={!canSave} onClick={() => void save()}>
            {saving ? 'Saving…' : <><CheckCircle2 size={17} /> Save Bill <kbd>F10</kbd></>}
          </button>
          {lines.length > 0 && <button type="button" className="wsb-link danger" onClick={resetBill}>Clear bill</button>}
        </section>
      </div>

      {/* New buyer */}
      {showBuyerForm && (
        <div className="ws-modal-backdrop" onClick={() => setShowBuyerForm(false)}>
          <form className="ws-modal-card wide wsb-modal" onClick={(e) => e.stopPropagation()} onSubmit={saveBuyer}>
            <div className="wsb-modal-h">
              <h3><UserPlus size={18} /> New wholesale buyer</h3>
              <button type="button" className="wsb-icon" onClick={() => setShowBuyerForm(false)}><X size={18} /></button>
            </div>
            {buyerErr && <div className="wsb-alert"><AlertTriangle size={15} /><span>{buyerErr}</span></div>}
            <div className="wsb-form three">
              <label className="span2">Firm / pharmacy name *<input autoFocus value={buyerForm.companyName} onChange={(e) => setBuyerForm({ ...buyerForm, companyName: e.target.value })} /></label>
              <label>Contact person<input value={buyerForm.contactPerson} onChange={(e) => setBuyerForm({ ...buyerForm, contactPerson: e.target.value })} /></label>
              <label>Phone<input value={buyerForm.phone} inputMode="tel" onChange={(e) => setBuyerForm({ ...buyerForm, phone: e.target.value })} /></label>
              <label>GSTIN<input value={buyerForm.gstin} maxLength={15} placeholder="15 characters" onChange={(e) => setBuyerForm({ ...buyerForm, gstin: e.target.value.toUpperCase() })} /></label>
              <label>Drug Licence No.<input value={buyerForm.drugLicenceNo} placeholder="Form 20 / 21" onChange={(e) => setBuyerForm({ ...buyerForm, drugLicenceNo: e.target.value })} /></label>
              <label>State
                <select value={gstinState || buyerForm.stateCode || shopState} disabled={Boolean(gstinState)} onChange={(e) => setBuyerForm({ ...buyerForm, stateCode: e.target.value })}>
                  {Object.entries(INDIAN_GST_STATES).map(([code, name]) => <option key={code} value={code}>{code} · {name}</option>)}
                </select>
              </label>
              <label>Credit limit (₹)<input inputMode="decimal" value={buyerForm.creditLimitRupees} placeholder="0 = no limit" onChange={(e) => setBuyerForm({ ...buyerForm, creditLimitRupees: e.target.value.replace(/[^\d.]/g, '') })} /></label>
              <label>Credit days<input inputMode="numeric" value={buyerForm.creditDays} placeholder="e.g. 30" onChange={(e) => setBuyerForm({ ...buyerForm, creditDays: e.target.value.replace(/\D/g, '') })} /></label>
              <label className="span3">Billing address<input value={buyerForm.billingAddress} onChange={(e) => setBuyerForm({ ...buyerForm, billingAddress: e.target.value })} /></label>
              <label className="span2">Shipping address<input value={buyerForm.shippingAddress} placeholder="Same as billing" onChange={(e) => setBuyerForm({ ...buyerForm, shippingAddress: e.target.value })} /></label>
              <label>Email<input type="email" value={buyerForm.email} onChange={(e) => setBuyerForm({ ...buyerForm, email: e.target.value })} /></label>
            </div>
            <div className="wsb-modal-f">
              <button type="button" className="wsb-btn" onClick={() => setShowBuyerForm(false)}>Cancel</button>
              <button type="submit" className="wsb-btn primary" disabled={buyerSaving}><Plus size={15} /> {buyerSaving ? 'Saving…' : 'Save buyer'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Saved */}
      {done && (
        <div className="ws-modal-backdrop" onClick={() => setDone(null)}>
          <div className="ws-modal-card wsb-modal wsb-done" onClick={(e) => e.stopPropagation()}>
            <CheckCircle2 size={44} className="ok" />
            <h3>Bill {done.invoice.number} saved</h3>
            <p>{done.buyer} · {formatPaise(done.invoice.totalMinor)}{done.invoice.balanceMinor > 0 ? ` · ${formatPaise(done.invoice.balanceMinor)} on credit` : ' · Paid'}</p>
            <div className="wsb-done-actions">
              <button type="button" className="wsb-btn primary" onClick={() => printWholesaleBill(done.invoice.id)}><Printer size={15} /> Print Bill (A4)</button>
              <button type="button" className="wsb-btn" onClick={() => downloadWholesaleBillPdf(done.invoice.id)}><Download size={15} /> Download PDF</button>
              <a className="wsb-btn" href={buildWholesaleWhatsAppUrl(done.invoice, shopProfile?.name)} target="_blank" rel="noreferrer"><MessageCircle size={15} /> WhatsApp</a>
            </div>
            <div className="wsb-done-actions">
              <button type="button" className="wsb-btn" onClick={() => { setDone(null); setBuyerId(''); }}>New bill · new buyer</button>
              <button type="button" className="wsb-btn" onClick={() => { setDone(null); setTimeout(() => searchRef.current?.focus(), 0); }}>New bill · same buyer</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default WholesaleBillingView;
